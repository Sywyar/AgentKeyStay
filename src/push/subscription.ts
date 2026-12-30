import { decode, encode } from "../core/encoding.ts";

// The Worker sends requests to these addresses, so only push services of known browsers are allowed.
const HOSTS = [
  "fcm.googleapis.com", // Chrome and other Chromium browsers
  "updates.push.services.mozilla.com", // Firefox
];
// Apple and Microsoft document the whole subdomain and use several hosts.
const DOMAINS = [
  ".push.apple.com", // Safari, and every browser on iPhone and iPad
  ".notify.windows.com", // Edge on Windows
];

const P = 0xffffffff00000001000000000000000000000000ffffffffffffffffffffffffn;
const B = 0x5ac635d8aa3a93e7b3ebbd55769886bc651d06b0cc53b0f63bce3c3e27d2604bn;

/** Checked here because WebCrypto can only do it asynchronously. */
function onCurve(point: Uint8Array): boolean {
  const number = (from: number) =>
    point.subarray(from, from + 32).reduce((value, byte) => (value << 8n) | BigInt(byte), 0n);
  const x = number(1);
  const y = number(33);
  return x < P && y < P && (y * y - (x * x * x - 3n * x + B)) % P === 0n;
}

/** Takes what PushSubscription.toJSON() returns: {endpoint, keys: {p256dh, auth}}. */
export function validSubscription(input: unknown): { endpoint: string; p256dh: string; auth: string } | null {
  const { endpoint, keys } = (input ?? {}) as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } | null };
  if (typeof endpoint !== "string" || endpoint.length > 2048 || !URL.canParse(endpoint)) return null;
  const url = new URL(endpoint);
  if (url.protocol !== "https:" || url.port || url.username || url.password) return null;
  if (!HOSTS.includes(url.hostname) && !DOMAINS.some((domain) => url.hostname.endsWith(domain))) return null;

  const point = decode(keys?.p256dh);
  const auth = decode(keys?.auth);
  if (point?.length !== 65 || point[0] !== 4 || !onCurve(point) || auth?.length !== 16) return null;
  return { endpoint: url.href, p256dh: encode(point), auth: encode(auth) };
}
