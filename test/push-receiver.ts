import assert from "node:assert/strict";
import { createDecipheriv, createECDH, hkdfSync, randomBytes } from "node:crypto";

/**
 * A browser's side of RFC 8291 and RFC 8188, written from the standards with node:crypto.
 * It shares no code with the sender, so both would have to be wrong in the same way.
 */
export function receiver() {
  const ecdh = createECDH("prime256v1");
  const point = ecdh.generateKeys();
  const auth = randomBytes(16);

  function open(body: Uint8Array): string {
    const data = Buffer.from(body);
    const salt = data.subarray(0, 16);
    const recordSize = data.readUInt32BE(16);
    assert.equal(data[20], 65);
    const sender = data.subarray(21, 86);
    const sealed = data.subarray(86);
    assert.ok(sealed.length <= recordSize);
    const info = Buffer.concat([Buffer.from("WebPush: info\0"), point, sender]);
    const secret = Buffer.from(hkdfSync("sha256", ecdh.computeSecret(sender), auth, info, 32));
    const key = Buffer.from(hkdfSync("sha256", secret, salt, "Content-Encoding: aes128gcm\0", 16));
    const nonce = Buffer.from(hkdfSync("sha256", secret, salt, "Content-Encoding: nonce\0", 12));
    const decipher = createDecipheriv("aes-128-gcm", key, nonce);
    decipher.setAuthTag(sealed.subarray(-16));
    const text = Buffer.concat([decipher.update(sealed.subarray(0, -16)), decipher.final()]);
    assert.equal(text.at(-1), 2);
    return text.subarray(0, -1).toString();
  }

  return { point, p256dh: point.toString("base64url"), auth: auth.toString("base64url"), open };
}
