// Shared contract between the core, the HTTP API, notifications and the pages.
// Times are Unix seconds. Identifiers are 128-bit random values in base64url.

export type Env = {
  DB: D1Database;
  /** Public origin, for example https://keys.example.com. Also fixes the passkey RP ID. */
  ORIGIN: string;
  /** 32 random bytes in base64url. Authenticates every stored record. */
  RECORD_KEY: string;
  /** SHA-256 of the one-time setup code in base64url. Absent once setup is closed. */
  SETUP_DIGEST?: string;
  /** End of the setup window, Unix seconds as text. */
  SETUP_EXPIRES?: string;
  /** VAPID P-256 private key as a JWK string. Notifications are off when absent. */
  PUSH_KEY?: string;
  /** Ed25519 private key. The runtime refuses to export it. */
  SIGNING_KEY?: CryptoKey;
  /** The matching public key, 32 bytes in base64url. */
  SIGNING_PUBLIC_KEY?: string;
  /** Name of this service in Cloudflare, for commands that are shown. Services from before 0.1.3 do not have it. */
  NAME?: string;
  /** Author and committer of every commit that gets signed. */
  SIGNER_NAME?: string;
  SIGNER_EMAIL?: string;
  /** 32 random bytes in base64url. Encrypts the private key of the GitHub App, the keys of Android apps and handoffs. */
  VAULT_KEY?: string;
  /** "off" stops all approvals and signing, whatever the database says. */
  SIGNING?: string;
  /** Up to 0.1.2, the terminal added the key of one Android app here: RSA, for RSASSA-PKCS1-v1_5 with SHA-512. The runtime refuses to export it. */
  ANDROID_SIGNING_KEY?: CryptoKey;
  /** The matching certificate, DER in base64url. */
  ANDROID_CERTIFICATE?: string;
  /** Application ID, and the repository on GitHub (owner/name) that builds the app. */
  ANDROID_APP?: string;
  ANDROID_REPOSITORY?: string;
};

/** What a rule decides. A grant for a branch then covers many commits. */
export type Mode = "auto" | "ask" | "never";

/** Rule keys. */
export type Action = "branch" | "default_branch" | "temporary" | "initial" | "workflow" | "tag" | "package" | "handoff";

export type Permission = "sign" | "push" | "workflow" | "tag" | "package" | "handoff";

/** One build of an Android app, read from the package itself. */
export type AppBuild = {
  id: string;
  version: string;
  build: number;
  /** What the signature is for, base64url. */
  digest: string;
};

/** The checked content of a request. Built by a RequestKind, never copied from the client. */
export type Subject = {
  repository: string; // owner/name
  repositoryId: number;
  private: boolean;
  /** Empty for a handoff, which belongs to the repository. */
  branch: string;
  defaultBranch: boolean;
  /** Latest commit of the branch on GitHub, null for a new branch or an empty repository. */
  head: string | null;
  permissions: Permission[];
  /** For git.tag, and the tag that an android.package was built from. */
  tag?: string;
  /** Only for android.package. */
  app?: AppBuild;
  /** First line of the latest commit message, for display. */
  headTitle?: string;
};

export type RequestType = "git.branch" | "git.initial" | "git.tag" | "android.package" | "handoff";
export type RequestStatus = "pending" | "approved" | "rejected" | "expired";

export type AccessRequest = {
  id: string;
  type: RequestType;
  action: Action;
  subject: Subject;
  /** More repositories or branches that the same answer is for. */
  others?: Subject[];
  /** Lifetime of the grant after approval. */
  duration: number;
  /** Free text from the agent. Untrusted. */
  reason: string;
  /** Null for an environment that is not paired. */
  deviceId: string | null;
  /** The workflow run on GitHub that asks. GitHub has confirmed it, so it needs no pairing. */
  run?: string;
  /** Name of the paired computer, or the untrusted label sent by the client. */
  client: string;
  /** Pairing code such as "K7M-4XQ". */
  code: string;
  tokenDigest: string;
  status: RequestStatus;
  createdAt: number;
  expiresAt: number;
  decidedAt?: number;
};

export type Grant = {
  id: string; // same as the request
  type: RequestType;
  subject: Subject;
  others?: Subject[];
  deviceId: string | null;
  run?: string;
  client: string;
  tokenDigest: string;
  /** Commits, tags or packages signed so far. */
  signed: number;
  createdAt: number;
  expiresAt: number;
  endedAt?: number;
};

export type Pairing = {
  id: string;
  name: string; // suggested by the client, untrusted
  system: string; // for example "Windows 11", untrusted
  code: string;
  tokenDigest: string;
  status: RequestStatus;
  createdAt: number;
  expiresAt: number;
};

export type Device = {
  id: string;
  name: string;
  system: string;
  tokenDigest: string;
  createdAt: number;
  lastUsedAt: number;
};

export type Passkey = {
  id: string; // credential ID, base64url
  name: string;
  publicKey: string; // SPKI, base64url
  algorithm: -7 | -8 | -257;
  signCount: number;
  /** True when the passkey can be synced between devices. */
  synced: boolean;
  createdAt: number;
  lastUsedAt: number;
};

export type Modes = Partial<Record<Action, Mode>>;

/** A single record, so that a request reads one row and any number of repositories can change at once. */
export type Rules = {
  id: "main";
  /** For every repository, also those that are added later. Missing actions use the default. */
  modes: Modes;
  /** What the owner chose for some repositories, by their ID on GitHub. It counts more than `modes`. */
  repositories: Record<string, { name: string; modes: Modes }>;
};

/** Without modes, the repositories follow the rules for all of them again. */
export type RuleChange = { repositories: "all"; modes: Modes } | { repositories: { id: string; name: string }[]; modes: Modes | null };

export type Settings = {
  id: "main";
  paused: boolean;
  pausedAt?: number;
  /** Requests from environments that are not paired send notifications too. Off unless the owner wants it. */
  notifyUnpaired?: boolean;
  /** What the owner chose instead of the defaults. */
  handoff?: Partial<HandoffLimits>;
};

/** The handoff of a repository that is used without a name. */
export const MAIN_HANDOFF = "main";

export type HandoffLimits = {
  /** How many handoffs one repository can have. */
  count: number;
  /** How many versions to keep of each. */
  versions: number;
  /** Days without use until a handoff is deleted, 0 for never. */
  days: number;
  /** The largest size in KB. */
  size: number;
};

export type PushSubscriptionRecord = {
  id: string;
  name: string; // for example "Edge on Windows"
  endpoint: string;
  p256dh: string;
  auth: string;
  language: Language;
  createdAt: number;
  lastSentAt?: number;
};

export type Language = "zh" | "en";

export type EventKind =
  | "request.approved" // detail.auto is true when a rule allowed it
  | "request.rejected"
  | "grant.revoked"
  | "grant.ended"
  | "commit.signed"
  | "tag.signed"
  | "package.signed"
  | "handoff.saved"
  | "handoff.removed"
  | "token.issued" // detail.access is read, push or workflow
  | "github.connected"
  | "github.disconnected"
  | "app.added"
  | "app.changed"
  | "app.removed"
  | "device.added"
  | "device.removed"
  | "passkey.added"
  | "passkey.removed"
  | "passkey.renamed"
  | "rule.changed"
  | "signing.paused"
  | "signing.resumed"
  | "push.added"
  | "push.removed"
  | "record.invalid"; // a stored record failed authentication

export type LogEvent = {
  id: number;
  at: number;
  kind: EventKind;
  /** Short facts for display: repository, branch, tag, commit, client, name, action, mode, auto. */
  detail: Record<string, string | number | boolean>;
};

/** Sensitive changes. Each one is shown, then confirmed with a fresh passkey check. */
export type Intent =
  | { kind: "sign_in" }
  | { kind: "request.approve"; requestId: string }
  | { kind: "device.pair"; pairingId: string; name: string }
  | ({ kind: "rule.set" } & RuleChange)
  | { kind: "passkey.add"; name: string }
  | { kind: "passkey.accept"; inviteId: string; name: string }
  | { kind: "passkey.remove"; passkeyId: string }
  | { kind: "signing.resume" }
  | { kind: "module"; change: string; input: Record<string, string> };

export const MODES: readonly Mode[] = ["auto", "ask", "never"];

/** What applies until the owner chooses something else. Any action can be given any mode. */
export const DEFAULTS: Record<Action, Mode> = {
  branch: "auto",
  default_branch: "ask",
  temporary: "ask",
  initial: "ask",
  workflow: "ask",
  tag: "ask",
  package: "ask",
  handoff: "auto",
};

export const LIMITS = {
  requestLifetime: 900, // a request waits 15 minutes
  intentLifetime: 300,
  sessionLifetime: 1800,
  inviteLifetime: 600, // the link for another device
  grantDefault: 3600,
  grantMax: 86400,
  targets: 10, // repositories in one request. Each takes three calls to GitHub, and the free plan allows 50 in all
  pendingUnpaired: 20, // open requests from environments that are not paired
  attempts: 20, // by one address in a minute, without a token or session
  unpairedTargets: 20, // repositories in a minute, in all requests from environments that are not paired
  unpairedNotices: 1, // notifications in a minute about such requests
  logRetention: 30 * 86400,
};

/**
 * A kind of request. The core knows nothing about Git or Android: it calls these and stores the result.
 * `resolve` checks the input with GitHub and returns facts the Worker read itself, at least one subject.
 */
export type RequestKind = {
  type: RequestType;
  resolve(input: Record<string, unknown>, env: Env): Promise<Subject[]>;
  /** The core turns this into a stricter action for an environment that is not paired. */
  action(subject: Subject): Action;
  /** The workflow run that asks, if GitHub has confirmed it. */
  run?: string;
};

/**
 * A change outside the core that needs the same passkey check, such as connecting GitHub.
 * `prepare` runs once for the challenge and again for the answer. `content` must not differ.
 */
export type Change = {
  kind: string;
  /** Text fields to take from the input, and the most characters in each of them. */
  fields: string[];
  maxLength?: number;
  /** It can arrive without a session, so `prepare` itself checks that the owner started it. */
  withoutSession?: true;
  prepare(input: Record<string, string>, env: Env): Promise<{ content: unknown; apply(): Promise<void> }>;
};

/** What the notification module offers. Implemented in src/push. */
export type Notice =
  | { kind: "request"; requestId: string; expiresAt: number }
  | { kind: "unpaired"; requestId: string; expiresAt: number }
  | { kind: "pairing"; pairingId: string; expiresAt: number }
  | { kind: "alert"; event: "device.added" | "passkey.added" | "rule.changed" | "record.invalid" }
  | { kind: "test" };

export type SendResult = { id: string; outcome: "sent" | "gone" | "failed"; status: number };

export type Notifier = {
  /** Sends to every subscription. Never throws. The caller removes those that are "gone". */
  send(notice: Notice, subscriptions: PushSubscriptionRecord[]): Promise<SendResult[]>;
};
