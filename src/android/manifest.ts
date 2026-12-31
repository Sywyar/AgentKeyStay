// Reads the compiled manifest of an APK in the form that Android's build tools write. Anything unusual is refused:
// what the owner sees on the approval page must be what a phone would read.
import { check, viewOf } from "./apk.ts";

export type Manifest = { id: string; version: string; build: number; minSdk: number };

const NONE = 0xffffffff;
const ANDROID = "http://schemas.android.com/apk/res/android";
const [STRING, NUMBER, BOOLEAN] = [3, 16, 18];
/** Android finds these attributes by number, so the name and the number have to agree. */
const numbers: Record<string, number> = {
  versionCode: 0x0101021b,
  versionName: 0x0101021c,
  versionCodeMajor: 0x01010576,
  minSdkVersion: 0x0101020c,
  debuggable: 0x0101000f,
  testOnly: 0x01010272,
};
const known = new Set(Object.values(numbers));

export function readManifest(bytes: Uint8Array): Manifest {
  const v = viewOf(bytes);
  const u16 = (at: number) => v.getUint16(at, true);
  const u32 = (at: number) => v.getUint32(at, true);

  // The file starts with its strings in UTF-16, followed by the numbers of the attribute names among them.
  check(u32(0) === 0x00080003 && u32(4) === bytes.length && u32(8) === 0x001c0001);
  const map = 8 + u32(12);
  const count = u32(16);
  const pool = 8 + u32(28);
  check((u32(24) & 0x100) === 0 && pool >= 36 + 4 * count && pool < map && u32(map) === 0x00080180);
  const nodes = map + u32(map + 4);
  check(nodes % 4 === 0 && nodes >= map + 8 && nodes < bytes.length);
  const strings = new Map<number, string>();
  function text(index: number): string {
    const read = strings.get(index);
    if (read !== undefined) return read;
    check(index < count);
    const at = pool + u32(36 + index * 4);
    const length = u16(at);
    check(length <= 1024 && at + 4 + 2 * length <= map && u16(at + 2 + 2 * length) === 0);
    let value = "";
    for (let i = 0; i < length; i++) value += String.fromCharCode(u16(at + 2 + 2 * i));
    strings.set(index, value);
    return value;
  }

  const open: string[] = [];
  const once = new Set<string>();
  const first = (what: string) => check(!once.has(what) && once.add(what));
  const found = { id: "", version: "", build: 0, minSdk: 1 };
  for (let at = nodes; at < bytes.length; at += u32(at + 4)) {
    const [type, size] = [u16(at), u32(at + 4)];
    check(u16(at + 2) === 16 && size >= 24 && size % 4 === 0 && at + size <= bytes.length);
    if (type === 0x0100 || type === 0x0101) continue; // Where the use of a namespace starts and ends.
    const tag = text(u32(at + 20));
    if (type === 0x0103) {
      check(open.pop() === tag);
      continue;
    }
    check(type === 0x0102 && u32(at + 24) === 0x00140014 && size === 36 + 20 * u16(at + 28));
    check((tag === "manifest") === (open.length === 0));
    const path = [...open, tag].join("/");
    if (path === "manifest" || path === "manifest/application" || path === "manifest/uses-sdk") first(path);
    open.push(tag);
    for (let a = at + 36; a < at + size; a += 20) {
      const index = u32(a + 4);
      const name = text(index);
      const number = map + 8 + 4 * index < nodes ? u32(map + 8 + 4 * index) : 0;
      const [raw, kind, value] = [u32(a + 8), v.getUint8(a + 15), u32(a + 16)];
      if (once.has(path)) {
        // The package can bring a table that turns other numbers into those of Android.
        check(number === 0 || number >>> 24 === 1);
        // A text can be there twice, and Android reads one or the other.
        check(kind !== STRING || raw === NONE || text(raw) === text(value));
      }
      if (name === "package" && path === "manifest") {
        first("package");
        check(u32(a) === NONE && number === 0 && kind === STRING);
        found.id = text(value);
      }
      if (!Object.hasOwn(numbers, name) && !known.has(number)) continue;
      check(numbers[name] === number && u32(a) !== NONE && text(u32(a)) === ANDROID);
      if (name === "minSdkVersion" ? path !== "manifest/uses-sdk" : name.startsWith("version") && path !== "manifest") continue;
      first(`${path} ${name}`);
      if (name === "debuggable" || name === "testOnly") check(kind === BOOLEAN && value === 0, "debug_package");
      else if (name === "versionName") {
        check(kind === STRING);
        found.version = text(value);
      } else {
        check(kind === NUMBER && value < 0x80000000 && name !== "versionCodeMajor");
        if (name === "versionCode") found.build = value;
        else found.minSdk = value;
      }
    }
  }
  check(!open.length && once.has("manifest") && once.has("manifest/application"));
  check(/^[A-Za-z]\w*(\.[A-Za-z]\w*)+$/.test(found.id) && /^[\w.+-]{1,60}$/.test(found.version) && found.build > 0);
  return found;
}
