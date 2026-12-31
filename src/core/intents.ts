import { verifyAssertion, type Assertion } from "../webauthn/index.ts";
import { canonical, concat, decode, digest, encode, now, plainText, random, randomId, sha256, utf8 } from "./encoding.ts";
import { Refused } from "./errors.ts";
import { event } from "./events.ts";
import { acceptInvite, answerOf, findInvite } from "./invites.ts";
import { approvePairing, requirePending } from "./pairings.ts";
import { siteOrigin, startRegistration } from "./passkeys.ts";
import { commit, insert, list, read, remove, retry, store, unchanged, update } from "./records.ts";
import { approveRequest, requireApprovable } from "./requests.ts";
import { changeRules, describeRuleChange, loadRules, readRuleChange } from "./rules.ts";
import { newSession, type NewSession } from "./sessions.ts";
import { loadSettings, requireSigning, setPaused, switchedOff } from "./settings.ts";
import { LIMITS, type AccessRequest, type Change, type Env, type Intent, type Notice, type Pairing, type Passkey } from "./types.ts";

export type Outcome = {
  reply?: Record<string, unknown>;
  session?: NewSession;
  alert?: Extract<Notice, { kind: "alert" }>["event"];
};

type StoredIntent = {
  type: "intent";
  intent: Intent;
  nonce: string;
  /** Digest of what the owner is about to approve. */
  content: string;
  sessionId: string | null;
};

const withoutSession: Intent["kind"][] = ["sign_in", "request.approve", "device.pair"];

const isOpen = (intent: Intent, changes: Change[]): boolean =>
  intent.kind === "module" ? changes.some(({ kind, withoutSession }) => kind === intent.change && withoutSession) : withoutSession.includes(intent.kind);

function parseIntent(input: Record<string, unknown>, changes: Change[]): Intent {
  const text = (key: string, max = 2000) => {
    const value = input[key];
    if (typeof value !== "string" || !value || value.length > max) throw new Refused(400, "invalid_input");
    return value;
  };
  switch (input.kind) {
    case "sign_in":
    case "signing.resume":
      return { kind: input.kind };
    case "request.approve":
      return { kind: input.kind, requestId: text("requestId") };
    case "device.pair":
      return { kind: input.kind, pairingId: text("pairingId"), name: plainText(input.name, 60) };
    case "rule.set":
      return { kind: input.kind, ...readRuleChange(input) };
    case "passkey.add":
      return { kind: input.kind, name: plainText(input.name, 60) };
    case "passkey.accept":
      return { kind: input.kind, inviteId: text("inviteId"), name: plainText(input.name, 60) };
    case "passkey.remove":
      return { kind: input.kind, passkeyId: text("passkeyId") };
    default: {
      const change = changes.find(({ kind }) => kind === input.kind);
      if (!change) throw new Refused(400, "invalid_input");
      return { kind: "module", change: change.kind, input: Object.fromEntries(change.fields.map((name) => [name, text(name, change.maxLength)])) };
    }
  }
}

/**
 * Reads what an intent is about, refuses it when it makes no sense now, and returns the content to
 * bind together with the change. It runs once for the challenge and again for the answer.
 */
async function prepare(
  env: Env, intent: Intent, sessionId: string | null, changes: Change[],
): Promise<{ content: unknown; apply(passkeyId: string): Promise<Outcome> }> {
  const missing = () => new Refused(404, "not_found");
  switch (intent.kind) {
    case "sign_in":
      return {
        content: null,
        async apply(passkeyId) {
          const { session, changes } = await newSession(env, passkeyId);
          await commit(env, [changes]);
          return { session };
        },
      };
    case "request.approve": {
      const request = await read<AccessRequest>(env, "request", intent.requestId);
      if (!request) throw missing();
      await requireSigning(env);
      await requireApprovable(env, request.value);
      return {
        content: request.value,
        async apply() {
          const grant = await approveRequest(env, request);
          return { reply: { grant: { expiresAt: grant.expiresAt } } };
        },
      };
    }
    case "device.pair": {
      const pairing = await read<Pairing>(env, "pairing", intent.pairingId);
      if (!pairing) throw missing();
      await requireSigning(env);
      requirePending(pairing.value);
      return {
        content: pairing.value,
        async apply() {
          const device = await approvePairing(env, pairing, intent.name || pairing.value.name || "Computer");
          return { reply: { deviceId: device.id }, alert: "device.added" };
        },
      };
    }
    case "rule.set": {
      const { found, rules } = await loadRules(env);
      return {
        content: rules,
        async apply() {
          const events = describeRuleChange(intent).map((detail) => event(env, "rule.changed", detail));
          if (!(await commit(env, [store(env, "rules", "main", found, changeRules(rules, intent)), ...events]))) throw new Refused(409, "conflict");
          return { alert: "rule.changed" };
        },
      };
    }
    case "passkey.add":
      return {
        content: null,
        apply: async () => ({ reply: { registration: await startRegistration(env, { setup: null, sessionId, name: intent.name }) } }),
      };
    case "passkey.accept": {
      const invite = await findInvite(env, intent.inviteId, sessionId);
      return {
        content: answerOf(invite),
        async apply() {
          await acceptInvite(env, invite, intent.name);
          return { alert: "passkey.added" };
        },
      };
    }
    case "passkey.remove": {
      const passkey = await read<Passkey>(env, "passkey", intent.passkeyId);
      if (!passkey) throw missing();
      const { name, publicKey } = passkey.value;
      return {
        // Without the counter, because this very passkey may be the one that answers.
        content: { name, publicKey },
        async apply() {
          await retry(async () => {
            const all = await list<Passkey>(env, "passkey");
            const target = all.find(({ id }) => id === intent.passkeyId);
            const other = all.find(({ id }) => id !== intent.passkeyId);
            if (!target) throw missing();
            if (!other) throw new Refused(409, "last_passkey");
            return (await commit(env, [unchanged(env, other), remove(env, target), event(env, "passkey.removed", { name })])) || null;
          });
          return {};
        },
      };
    }
    case "signing.resume":
      if (switchedOff(env)) throw new Refused(403, "signing_off");
      return {
        content: await loadSettings(env),
        async apply() {
          await setPaused(env, false);
          return {};
        },
      };
    case "module": {
      const change = changes.find(({ kind }) => kind === intent.change);
      if (!change) throw missing();
      const { content, apply } = await change.prepare(intent.input, env);
      return { content, apply: async () => (await apply(), {}) };
    }
  }
}

const contentDigest = (content: unknown) => digest(canonical(content));

const challengeFor = async ({ nonce, intent, content }: StoredIntent) =>
  encode(await sha256(concat(utf8("agentkeystay/v1"), Uint8Array.of(0), decode(nonce)!, await sha256(utf8(canonical({ intent, content }))))));

/** Starts a sensitive change and returns what the browser needs for the passkey check. */
export async function createIntent(env: Env, input: Record<string, unknown>, session: { id: string } | null, changes: Change[] = []) {
  const intent = parseIntent(input, changes);
  const open = isOpen(intent, changes);
  if (!open && !session) throw new Refused(401, "no_session");
  const sessionId = open ? null : session!.id;
  const { content } = await prepare(env, intent, sessionId, changes);
  const id = randomId();
  const stored: StoredIntent = { type: "intent", intent, nonce: encode(random(32)), content: await contentDigest(content), sessionId };
  await commit(env, [insert(env, "intent", id, stored, { expiresAt: now() + LIMITS.intentLifetime })]);
  return {
    id,
    publicKey: {
      challenge: await challengeFor(stored),
      rpId: new URL(siteOrigin(env)).hostname,
      timeout: LIMITS.intentLifetime * 1000,
      userVerification: "required",
    },
  };
}

/** Applies a sensitive change after checking the passkey's answer against the current content. */
export async function confirmIntent(
  env: Env, id: string, input: Assertion & { id?: unknown }, session: { id: string } | null, changes: Change[] = [],
): Promise<Outcome> {
  const stored = await read<StoredIntent>(env, "intent", id);
  if (stored?.value.type !== "intent") throw new Refused(404, "intent_not_found");
  if (stored.expiresAt! <= now()) throw new Refused(410, "intent_expired");
  const { intent, content, sessionId } = stored.value;
  if (sessionId !== null && sessionId !== session?.id) throw new Refused(401, "no_session");

  const prepared = await prepare(env, intent, sessionId, changes);
  if ((await contentDigest(prepared.content)) !== content) throw new Refused(409, "changed");

  const passkey = typeof input.id === "string" ? await read<Passkey>(env, "passkey", input.id) : null;
  if (!passkey) throw new Refused(403, "unknown_passkey");
  const expected = { origin: siteOrigin(env), challenge: await challengeFor(stored.value) };
  const { signCount } = await verifyAssertion(input, expected, passkey.value);

  // The answer is used up before it has any effect. A second use finds no intent or loses this race.
  const usedNow: Passkey = { ...passkey.value, signCount, lastUsedAt: now() };
  if (!(await commit(env, [remove(env, stored), update(env, passkey, usedNow)]))) throw new Refused(409, "conflict");
  return prepared.apply(passkey.id);
}
