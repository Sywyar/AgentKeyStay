const text = JSON.parse(document.getElementById("text").textContent);
const $ = (selector, from = document) => from.querySelector(selector);
const $$ = (selector, from = document) => [...from.querySelectorAll(selector)];
const fill = (template, values) => template.replace(/\{(\w+)\}/g, (all, key) => values[key] ?? all);

class Problem extends Error {}

const bytes = (value) =>
  Uint8Array.from(atob(value.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const base64url = (buffer) =>
  btoa(String.fromCharCode(...new Uint8Array(buffer))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

// Server error codes that deserve their own explanation.
const messages = {
  changed: text.changed,
  conflict: text.changed,
  not_pending: text.changed,
  not_found: text.changed,
  device_removed: text.deviceRemoved,
  last_passkey: text.lastPasskey,
  unknown_passkey: text.unknownPasskey,
  sign_count: text.signCount,
  user_not_verified: text.notVerified,
  too_many_attempts: text.tooMany,
  push_failed: text.pushFailed,
  push_gone: text.pushGone,
  intent_expired: text.expired,
  intent_not_found: text.expired,
  no_session: text.signedOut,
  invalid_setup_code: text.setupCode,
  setup_closed: text.setupCode,
  invite_closed: text.inviteClosed,
  signing_paused: text.paused,
  signing_off: text.paused,
  invalid_state: text.githubExpired,
  state_expired: text.githubExpired,
  invalid_code: text.githubExpired,
  already_connected: text.githubConnected,
  unexpected_app: text.githubUnexpected,
  github_unavailable: text.githubDown,
  not_configured: text.notConfigured,
  invalid_key: text.invalidKey,
  app_exists: text.appExists,
  old_key_left: text.oldKeyLeft,
};

async function post(url, body = {}) {
  let response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      credentials: "same-origin",
    });
  } catch {
    throw new Problem(text.offline);
  }
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Problem(messages[result.error] ?? text.failed);
  return result;
}

async function passkey(operation) {
  try {
    const credential = await operation();
    if (!credential) throw new Problem(text.cancelled);
    return credential;
  } catch (error) {
    if (error instanceof Problem) throw error;
    if (error.name === "SecurityError") throw new Problem(text.wrongAddress);
    if (error.name === "InvalidStateError") throw Object.assign(new Problem(text.duplicate), { duplicate: true });
    // Browsers report a cancelled, timed-out or refused check the same way.
    throw new Problem(text.cancelled);
  }
}

async function confirm(intent) {
  const { id, publicKey } = await post("/api/intents", intent);
  const credential = await passkey(() =>
    navigator.credentials.get({ publicKey: { ...publicKey, challenge: bytes(publicKey.challenge) } }),
  );
  const { response } = credential;
  return post(`/api/intents/${id}/confirm`, {
    id: credential.id,
    clientDataJSON: base64url(response.clientDataJSON),
    authenticatorData: base64url(response.authenticatorData),
    signature: base64url(response.signature),
  });
}

async function register({ registrationId, publicKey }, url = "/api/passkeys") {
  const credential = await passkey(() =>
    navigator.credentials.create({
      publicKey: {
        ...publicKey,
        challenge: bytes(publicKey.challenge),
        user: { ...publicKey.user, id: bytes(publicKey.user.id) },
        excludeCredentials: publicKey.excludeCredentials.map((c) => ({ ...c, id: bytes(c.id) })),
      },
    }),
  );
  const { response } = credential;
  return post(url, {
    registrationId,
    id: credential.id,
    clientDataJSON: base64url(response.clientDataJSON),
    authenticatorData: base64url(response.getAuthenticatorData()),
    publicKey: base64url(response.getPublicKey()),
    publicKeyAlgorithm: response.getPublicKeyAlgorithm(),
  });
}

/** Runs one action at a time and reports next to the button that started it. */
let busy = false;
async function run(button, waiting, action) {
  if (busy) return;
  // Buttons in the page header have no status line of their own.
  const place = button.closest("fieldset, dialog, section, .tag-body, main") ?? document;
  const status = $(".status", place) ?? $(".status");
  const say = (message, bad = false) => {
    if (!status) return;
    status.textContent = message;
    status.classList.toggle("bad", bad);
  };
  busy = true;
  button.setAttribute("aria-disabled", "true");
  say(waiting);
  try {
    const done = await action();
    say(typeof done === "string" ? done : "");
    if (typeof done === "string") return;
    // Neither adds to the history. A tab with an earlier page in it could not close itself.
    if (button.dataset.go) return location.replace(button.dataset.go);
    history.replaceState({ decided: true }, "");
    location.reload();
  } catch (error) {
    say(error instanceof Problem ? error.message : text.failed, true);
  } finally {
    busy = false;
    button.removeAttribute("aria-disabled");
  }
}

function ask(button) {
  const dialog = $("#ask");
  if (!button.dataset.ask || !dialog) return Promise.resolve(true);
  $("h2", dialog).textContent = button.dataset.ask;
  $("[value=yes]", dialog).textContent = button.textContent;
  dialog.returnValue = "no";
  dialog.showModal();
  return new Promise((resolve) => {
    dialog.onclose = () => {
      // The event of an earlier dialog can arrive after this one has opened.
      if (!dialog.open) resolve(dialog.returnValue === "yes");
    };
  });
}

const system = () => {
  const ua = navigator.userAgent;
  if (/iPhone/.test(ua)) return "iPhone";
  if (/iPad/.test(ua) || (/Mac/.test(ua) && navigator.maxTouchPoints > 1)) return "iPad";
  return /Android/.exec(ua)?.[0] ?? (/Windows/.test(ua) ? "Windows" : /Mac/.test(ua) ? "Mac" : /Linux/.test(ua) ? "Linux" : "");
};
/** Android tells the model of a phone, such as Pixel 9. No browser tells the name or model of a computer. */
const model = async () => (await navigator.userAgentData?.getHighEntropyValues(["model"]).catch(() => null))?.model;
const deviceName = async () => {
  const ua = navigator.userAgent;
  const browser = /Edg/.test(ua) ? "Edge" : /Firefox|FxiOS/.test(ua) ? "Firefox" : /OPR/.test(ua) ? "Opera"
    : /SamsungBrowser/.test(ua) ? "Samsung Internet" : /Chrome|CriOS/.test(ua) ? "Chrome" : /Safari/.test(ua) ? "Safari" : "";
  const kind = system();
  const where = kind === "Android" ? (await model()) || kind : kind;
  return browser && where ? fill(text.device, { browser, system: where }) : where || browser || text.unknownDevice;
};
const nameFor = async (button) => {
  const input = document.getElementById(button.dataset.nameFrom);
  return input ? input.value.trim() || ("deviceName" in input.dataset ? await deviceName() : "") : undefined;
};

const show = (place, step) => {
  for (const one of $$("[data-step]", place)) one.hidden = one.dataset.step !== step;
};

/** Counts down to a time, unless the node gets another one or none. */
function countdown(node, end) {
  const { expires } = node.dataset;
  const tick = () => {
    if (node.dataset.expires !== expires) return;
    const left = Number(expires) - Math.floor(Date.now() / 1000);
    if (left < 0) return end();
    node.textContent = fill(node.dataset.template, { time: `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}` });
    setTimeout(tick, 1000);
  };
  tick();
}

/** Asks every two seconds until the state is a new one. When the connection fails, it goes on asking. */
async function follow(url, wanted, { token, still = () => true } = {}) {
  while (still()) {
    await new Promise((resolve) => setTimeout(resolve, 2000));
    try {
      const response = await fetch(url, { credentials: "same-origin", headers: token ? { Authorization: "Bearer " + token } : {} });
      const answer = await response.json();
      if (response.status === 404 || response.status === 401) return null;
      if (response.ok && answer.status === wanted) return answer;
    } catch {}
  }
  return null;
}

/** On the signed-in device: a link for the new one, then the code that both show. */
async function invite() {
  const dialog = $("#invite");
  const { id, link, qr, expiresAt } = await post("/api/invites");
  const left = $("[data-left]", dialog);
  // The window may have been closed and opened again in the meantime.
  const still = () => dialog.open && dialog.dataset.link === id;
  const end = () => still() && dialog.close();
  const picture = $(".qr", dialog);
  picture.toggleAttribute("hidden", !qr);
  if (qr) {
    picture.setAttribute("viewBox", `-4 -4 ${qr.size + 8} ${qr.size + 8}`);
    $("path", picture).setAttribute("d", qr.path);
  }
  $("#invite-link").textContent = link;
  // Sent while it is typed, so that the new device can use it from the start. The confirmation takes it along again.
  const name = $("#invite-name");
  let typing;
  name.value = "";
  name.oninput = () => {
    clearTimeout(typing);
    typing = setTimeout(() => still() && post(`/api/invites/${id}/name`, { name: name.value }).catch(() => {}), 300);
  };
  $("[data-copy]", dialog).textContent = text.copy;
  $(".status", dialog).textContent = "";
  show(dialog, "open");
  left.dataset.expires = expiresAt;
  dialog.dataset.link = id;
  dialog.showModal();
  if (matchMedia("(pointer: fine)").matches) name.focus(); // On a phone, the keyboard would cover the code.
  countdown(left, end);
  for (const button of $$("[data-dismiss]", dialog)) button.onclick = end;
  // However it is closed, the link ends with it.
  dialog.onclose = () => {
    if (still()) return; // The event of an earlier window can arrive after this one has opened.
    delete left.dataset.expires;
    post(`/api/invites/${id}/cancel`).catch(() => {});
  };
  follow(`/api/invites/${id}`, "waiting", { still }).then((answer) => {
    if (!answer) return end();
    if (!still()) return;
    $("[data-code]", dialog).textContent = answer.code;
    // A name of one's own says nothing about the device, so what it is stands next to the code.
    const device = $("[data-device]", dialog);
    device.textContent = answer.device;
    device.hidden = !answer.device || !name.value.trim();
    if (!name.value.trim()) name.value = answer.name;
    $("[data-accept]", dialog).dataset.intent = JSON.stringify({ kind: "passkey.accept", inviteId: id });
    show(dialog, "waiting");
  });
  return "";
}

/** On the new device: its own passkey, which counts once the other device has confirmed it. */
async function join() {
  const { id, code, token, expiresAt } = await post("/api/invites/start", { code: location.hash.slice(1), name: await deviceName() })
    .then((options) => register(options, "/api/invites/finish"))
    .catch((error) => {
      if (!error.duplicate) throw error;
      $("[data-sign-in-instead]").hidden = false;
      throw new Problem(text.hasPasskey);
    });
  $("[data-code]").textContent = code;
  show(document, "waiting");
  const left = $("[data-left]");
  left.dataset.expires = expiresAt;
  countdown(left, () => show(document, "closed"));
  follow(`/v1/invites/${id}`, "added", { token }).then(async (answer) => {
    if (!answer) return show(document, "closed");
    await post(`/api/invites/${id}/enter`, { token }).catch(() => {}); // Then the new passkey signs in as usual.
    location.replace("/manage");
  });
  return "";
}

function rename(button) {
  const dialog = $("#rename");
  const input = $("input", dialog);
  input.value = $("b", button).textContent;
  $(".status", dialog).textContent = "";
  dialog.showModal();
  input.select();
  $("[data-dismiss]", dialog).onclick = () => dialog.close();
  $("form", dialog).onsubmit = (event) => {
    event.preventDefault();
    run(event.submitter, text.sending, async () => void (await post("/api/passkeys/rename", { id: button.dataset.rename, name: input.value })));
  };
}

/** Adds the key of an Android app or changes one. The keystore is opened here, and only the chosen key is sent. */
function editApp(button) {
  const dialog = $("#app-key");
  const form = $("form", dialog);
  const { app, repository, file, password, key } = form.elements;
  const { id, repository: name, repositoryId, fingerprint } = JSON.parse(button.dataset.app);
  const save = $(".primary", dialog);
  const saveLabel = (save.dataset.label ??= save.textContent);
  let accepted; // The fingerprint of another key that the owner wants to change to.
  const place = (input) => input.closest("label");
  const clear = () => {
    form.reset();
    key.replaceChildren();
    $("[data-extra]", repository)?.remove();
    $(".status", dialog).textContent = "";
  };
  clear();
  $("h2", dialog).textContent = id ?? $("h2", dialog).dataset.title;
  app.value = id ?? "";
  place(app).hidden = !!id;
  $("[data-current]", dialog).hidden = !id;
  // Long, so it may continue on the next line, but not within a byte.
  $("[data-current] code", dialog).replaceChildren(...(fingerprint ?? "").split(/(?<=:)/).flatMap((byte) => [byte, document.createElement("wbr")]));
  if (id) {
    const known = [...repository.options].find((one) => (repositoryId ? one.value === String(repositoryId) : one.text.toLowerCase() === name.toLowerCase()));
    if (known) known.selected = true;
    else if (repositoryId) {
      const extra = new Option(name, repositoryId, true, true); // The app on GitHub cannot reach it any more.
      extra.dataset.extra = "";
      repository.append(extra);
    }
  }
  const before = repository.value;
  file.required = !repositoryId; // Otherwise the service keeps the key it has.
  const offer = () => {
    place(password).hidden = !file.files.length;
    password.required = file.files.length > 0;
    key.replaceChildren();
    place(key).hidden = true;
    accept();
  };
  const accept = (other) => {
    accepted = other;
    save.textContent = other ? text.replaceAnyway : saveLabel;
  };
  file.onchange = password.oninput = offer;
  key.onchange = () => accept();
  offer();
  dialog.onclose = clear;
  $("[data-dismiss]", dialog).onclick = () => dialog.close();
  form.onsubmit = (event) => {
    event.preventDefault();
    if (!file.files.length && repository.value === before) return dialog.close();
    run(event.submitter, text.working, async () => {
      const target = { app: app.value, repository: repository.selectedOptions[0].text, repositoryId: repository.value };
      if (!file.files.length) return void (await confirm({ kind: "android.move", ...target }));
      const { openKeystore } = await import(text.opener);
      const found = await openKeystore(new Uint8Array(await file.files[0].arrayBuffer()), password.value).catch(({ message }) => {
        throw new Problem(text.keystore[message] ?? text.failed);
      });
      if (found.length > 1 && !key.options.length) {
        key.append(...found.map((one, i) => new Option(one.name, i)));
        place(key).hidden = false;
        return text.chooseKey;
      }
      const chosen = found[Number(key.value)];
      if (id && chosen.fingerprint !== fingerprint && chosen.fingerprint !== accepted) {
        accept(chosen.fingerprint);
        throw new Problem(text.otherKey);
      }
      const certificate = base64url(chosen.certificate);
      // The service encrypts it first, so that what waits for the passkey is of no use to anyone.
      const { iv, body } = await post("/api/android/seal", { app: target.app, certificate, key: base64url(chosen.key) });
      await confirm({ kind: id ? "android.replace" : "android.add", ...target, certificate, iv, key: body });
    });
  };
  dialog.showModal();
}

document.addEventListener("click", async (event) => {
  const button = event.target.closest("button");
  if (!button) return;
  const { intent, post: url, body, done } = button.dataset;
  if (intent) {
    if (!(await ask(button))) return;
    run(button, text.working, async () => {
      const result = await confirm({ ...JSON.parse(intent), name: await nameFor(button) });
      if (result.registration) await register(result.registration);
    });
  } else if (url) {
    if (!(await ask(button))) return;
    run(button, text.sending, async () => {
      if ("signIn" in button.dataset) await confirm({ kind: "sign_in" });
      await post(url, body && JSON.parse(body));
      return done;
    });
  } else if ("setup" in button.dataset) {
    run(button, text.working, async () =>
      void (await register(await post("/api/setup/start", { code: location.hash.slice(1), name: await nameFor(button) }))),
    );
  } else if ("invite" in button.dataset) {
    run(button, text.sending, invite);
  } else if ("join" in button.dataset) {
    run(button, text.working, join);
  } else if ("rename" in button.dataset) {
    rename(button);
  } else if ("app" in button.dataset) {
    editApp(button);
  } else if ("connect" in button.dataset) {
    const { code = "", state = "" } = Object.fromEntries(new URLSearchParams(location.hash.slice(1)));
    run(button, text.working, async () => {
      if (!code || !state) throw new Problem(text.githubExpired);
      await confirm({ kind: "github.connect", code, state });
    });
  } else if (button.dataset.copy) {
    const source = document.getElementById(button.dataset.copy);
    try {
      await navigator.clipboard.writeText(source.textContent);
      button.textContent = text.copied;
    } catch {
      getSelection().selectAllChildren(source); // Clipboard access was refused. The text can be copied by hand.
    }
  }
});

// Switches and lists are saved at once. After a failure they show what is still in place.
const saved = new Map($$("[data-choice]").map((list) => [list, list.value]));
document.addEventListener("change", ({ target }) => {
  const { switch: url, choice, name } = target.dataset;
  if (!url && !choice) return;
  const back = () => {
    if (url) target.checked = !target.checked;
    else target.value = saved.get(target);
  };
  if (busy) return back();
  run(target, text.sending, async () => {
    await (url ? post(url, { on: target.checked }) : post(choice, { name, value: Number(target.value) })).catch((error) => {
      back();
      throw error;
    });
    saved.set(target, target.value);
    return "";
  });
});

// Rules for all repositories, or for the selected ones. Several changes are saved with one check.
const rules = $("[data-rules]");
if (rules) {
  const all = JSON.parse(rules.dataset.rules);
  const boxes = $$("[data-repository]");
  const groups = $$("[data-action]", rules);
  const [save, follow, search, every, title] = ["[data-save]", "[data-follow]", "[data-search]", "[data-all]", "[data-chosen]"].map((name) => $(name));
  const some = rules.dataset.for === "some";
  const chosen = () => boxes.filter((box) => box.checked).map((box) => ({ id: box.value, ...JSON.parse(box.dataset.repository) }));
  const saved = {};
  const changed = () => Object.fromEntries(groups.map((group) => [group.dataset.action, $("input:checked", group)?.value]).filter(([action, mode]) => mode && mode !== saved[action]));
  const offer = () => (save.hidden = Object.keys(changed()).length === 0);
  const shown = () => boxes.filter((box) => !box.closest("li").hidden);
  const show = () => {
    const list = some ? chosen() : [{ modes: {} }];
    for (const group of groups) {
      const { action } = group.dataset;
      // Where the selected repositories differ, nothing is marked, and nothing changes unless the owner chooses.
      const modes = new Set(list.map((one) => one.modes[action] ?? all[action]));
      saved[action] = modes.size === 1 ? [...modes][0] : null;
      for (const input of $$("input", group)) input.checked = input.value === saved[action];
      group.disabled = list.length === 0;
      if (some) $("[data-mixed]", group).hidden = modes.size < 2;
    }
    offer();
    if (!some) return;
    follow.hidden = !list.some((one) => Object.keys(one.modes).length);
    title.textContent = fill(title.dataset.template, { n: list.length });
    const visible = shown();
    const marked = visible.filter((box) => box.checked).length;
    every.checked = marked > 0 && marked === visible.length;
    every.indeterminate = marked > 0 && marked < visible.length;
  };
  const send = (button, modes) =>
    run(button, text.working, async () => {
      const repositories = some ? chosen().map(({ id, name }) => ({ id, name })) : "all";
      await confirm({ kind: "rule.set", repositories, modes });
    });
  rules.addEventListener("change", offer);
  save.addEventListener("click", () => send(save, changed()));
  follow?.addEventListener("click", () => send(follow, null));
  for (const box of boxes) box.addEventListener("change", show);
  every?.addEventListener("change", () => {
    for (const box of shown()) box.checked = every.checked;
    show();
  });
  search?.addEventListener("input", () => {
    const wanted = search.value.trim().toLowerCase();
    for (const box of boxes) box.closest("li").hidden = !JSON.parse(box.dataset.repository).name.toLowerCase().includes(wanted);
    show();
  });
  show();
}

// The form that creates the GitHub App sends one of two descriptions.
for (const box of $$("[data-manifest]"))
  box.addEventListener("change", () => {
    const field = $("[name=manifest]", box.closest("section"));
    [field.value, box.dataset.manifest] = [box.dataset.manifest, field.value];
  });
// GitHub also returns here after a change of repositories. Then there is nothing to finish.
if ($("[data-connect]") && !location.hash) location.replace("/manage/github");

// Some steps are done on GitHub, in another tab or in a terminal. Whoever comes back sees what is next.
const progress = $("[data-progress]");
if (progress) {
  let checking = false;
  const check = async () => {
    if (checking || busy || document.hidden) return;
    checking = true;
    try {
      const response = await fetch(location.pathname, { credentials: "same-origin" });
      const now = new DOMParser().parseFromString(await response.text(), "text/html");
      if (response.ok && !busy && $("[data-progress]", now)?.dataset.progress !== progress.dataset.progress) location.reload();
    } catch {
      // Not reachable at the moment. What is shown stays.
    } finally {
      checking = false;
    }
  };
  addEventListener("focus", check);
  document.addEventListener("visibilitychange", check);
}

// Times are sent as UTC and shown in local time.
const { lang } = document.documentElement;
const inWords = (options) => new Intl.DateTimeFormat(lang, options);
const [clock, near] = [inWords({ timeStyle: "short" }), new Intl.RelativeTimeFormat(lang, { numeric: "auto" })];
const midnight = (date) => new Date(date).setHours(0, 0, 0, 0);
for (const time of $$("time")) {
  const [date, today] = [new Date(time.dateTime), new Date()];
  const days = Math.round((midnight(date) - midnight(today)) / 864e5);
  const year = date.getFullYear() === today.getFullYear() ? {} : { year: "numeric" };
  time.textContent = days === 0 || days === -1
    ? near.format(days, "day") + (lang === "en" ? ", " : " ") + clock.format(date)
    : inWords({ ...year, month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(date);
  time.title = inWords({ dateStyle: "full", timeStyle: "short" }).format(date);
}
$(".tabs [aria-current]")?.scrollIntoView({ block: "nearest", inline: "center" });

for (const input of $$("[data-device-name]")) deviceName().then((name) => (input.value ||= name));

// Keep the one-time setup code when switching language. It never reaches the server in a URL.
for (const link of $$("[data-keep-hash]")) if (location.hash) link.hash = location.hash;

for (const node of $$("[data-expires]")) countdown(node, () => location.reload());

// After a decision nothing is left to do here, so the page closes itself unless someone clicks on it.
const end = $("[data-close]");
const { decided } = history.state ?? {};
if (decided) history.replaceState(null, "");
if (decided && end && history.length === 1 && !matchMedia("(display-mode: standalone)").matches) {
  const [line, stay] = end.children;
  const calm = line.textContent;
  const at = Date.now() + 15_000;
  const stop = () => {
    clearInterval(timer);
    line.textContent = calm;
    stay.hidden = true;
  };
  const tick = () => {
    const left = Math.ceil((at - Date.now()) / 1000);
    if (left > 0) return void (line.textContent = fill(end.dataset.template, { n: left }));
    stop();
    window.close(); // Where this is refused, the page still says that it can be closed.
  };
  const timer = setInterval(tick, 1000);
  tick();
  stay.hidden = false;
  document.addEventListener("click", stop, { once: true });
}

// Without passkeys, replace the buttons with a way out.
const usable = "PublicKeyCredential" in window && !!navigator.credentials?.get &&
  "getPublicKey" in (window.AuthenticatorAttestationResponse?.prototype ?? {});
if (!usable)
  for (const place of $$("[data-needs-passkey]")) {
    const inApp = /MicroMessenger|QQ\/|Weibo|DingTalk|Lark|Feishu|AlipayClient|FBAN|FBAV|Instagram|Line\/|; wv\)/.test(navigator.userAgent);
    const swap = document.createElement("div");
    swap.className = "swap";
    const title = document.createElement("h2");
    title.textContent = inApp ? text.inApp : text.noPasskey;
    const note = document.createElement("p");
    note.textContent = inApp ? text.inAppNote : text.noPasskeyNote;
    const actions = document.createElement("div");
    actions.className = "actions";
    const copy = document.createElement("button");
    copy.className = "button primary";
    copy.textContent = text.copy;
    copy.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(location.href);
        copy.textContent = text.copied;
      } catch {
        // Clipboard access needs a newer browser. Select the address instead.
        const field = document.createElement("input");
        field.readOnly = true;
        field.value = location.href;
        copy.replaceWith(field);
        field.select();
      }
    });
    actions.append(copy);
    swap.append(title, note, actions);
    place.replaceWith(swap);
  }

if ($("[data-setup], [data-join]") && !location.hash) {
  $("[data-needs-passkey]").hidden = true;
  $("[data-no-code]").hidden = false;
}
// A second scan may only change the part behind the #, which does not load the page again.
if ($("[data-join]")) addEventListener("hashchange", () => location.reload());

const push = $("[data-push=ready]");
if (push) {
  const { state, enable, disable, ownId } = await import(text.push);
  const name = await deviceName();
  const on = $("[data-push-on]", push);
  const off = $("[data-push-off]", push);
  const test = $("[data-push-test]", push);
  const listed = $$("[data-push-id]", push);
  const show = async () => {
    // The browser is not told when this device was removed from the list, so compare with it.
    const now = await state(listed.map((one) => one.dataset.pushId));
    $("[data-push-state]", push).textContent = text.pushState[now];
    $("[data-push-steps]", push).hidden = now !== "needs-home-screen";
    on.hidden = now !== "off";
    off.hidden = test.hidden = now !== "on";
    // This device has its own row, so the list only shows the others.
    for (const one of listed) one.hidden = now === "on" && one.dataset.pushId === ownId();
    test.dataset.post = `/api/push/${ownId()}/test`;
  };
  const reasons = { denied: text.pushDenied, dismissed: text.pushDenied, "push-unreachable": text.pushUnreachable, "signed-out": text.signedOut };
  // The browser only shows its permission prompt while the click is being handled.
  on.addEventListener("click", () =>
    run(on, text.sending, async () => {
      const result = await enable({ name, language: text.lang });
      if (!result.ok) {
        await show();
        throw new Problem(reasons[result.reason] ?? text.failed);
      }
    }),
  );
  off.addEventListener("click", () => run(off, text.sending, async () => void (await disable())));
  await show();
}
