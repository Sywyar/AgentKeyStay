// What a notification says. It must not name a repository, branch or computer: it may show on a lock screen.
import { LIMITS } from "../core/types.ts";
import type { Language, Notice } from "../core/types.ts";

const minutes = LIMITS.requestLifetime / 60;

export const TEXTS: Record<Language, Record<Notice["kind"], { title: string; body: string }>> = {
  zh: {
    request: { title: "有一个申请在等你", body: `打开查看详情，${minutes} 分钟内有效。` },
    unpaired: { title: "一个未配对的环境在申请", body: `打开后先核对配对码，${minutes} 分钟内有效。` },
    pairing: { title: "有一台电脑在等待配对", body: `打开查看详情，${minutes} 分钟内有效。` },
    alert: { title: "有一项变更需要你看一下", body: "打开管理页查看详情。" },
    test: { title: "这是一条测试通知", body: "以后有申请时，会在这里提醒你。" },
  },
  en: {
    request: { title: "A request is waiting for you", body: `Open it to see the details. It is valid for ${minutes} minutes.` },
    unpaired: { title: "An unpaired environment is asking", body: `Open it and compare the pairing code first. It is valid for ${minutes} minutes.` },
    pairing: { title: "A computer is waiting to be paired", body: `Open it to see the details. It is valid for ${minutes} minutes.` },
    alert: { title: "Something changed", body: "Open the management page to check." },
    test: { title: "This is a test notification", body: "You will be reminded here when a request is waiting." },
  },
};

function target(notice: Notice): { path: string; tag: string } {
  if (notice.kind === "request" || notice.kind === "unpaired") return { path: "/r/" + notice.requestId, tag: "request-" + notice.requestId };
  if (notice.kind === "pairing") return { path: "/p/" + notice.pairingId, tag: "pairing-" + notice.pairingId };
  return { path: "/manage", tag: notice.kind };
}

/** Seconds a push service may keep the message for a device that is offline. */
export function timeToLive(notice: Notice, now: number): number {
  if (notice.kind === "alert") return 7 * 86400;
  if (notice.kind === "test") return 300;
  return notice.expiresAt - now;
}

/**
 * Declarative Web Push (https://w3c.github.io/push-api/#declarative-push-message). Browsers that know the
 * format show it themselves, in others sw.js does. No "data": Safari would have to wake up to handle it.
 */
export function message(notice: Notice, language: Language, origin: string): { tag: string; json: string } {
  const { path, tag } = target(notice);
  const notification = {
    ...TEXTS[language][notice.kind],
    lang: language === "zh" ? "zh-CN" : "en",
    dir: "ltr",
    navigate: new URL(path, origin).href, // Safari refuses a relative address
    tag,
    renotify: true,
  };
  return { tag, json: JSON.stringify({ web_push: 8030, notification }) };
}
