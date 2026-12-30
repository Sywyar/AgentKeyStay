// The part of CBOR that authenticators use: definite lengths, integers, strings, arrays, maps and simple values.
type Value = number | boolean | null | string | Uint8Array | Value[] | Map<string | number, Value>;

/** Decodes one value and returns the position after it. Throws on anything malformed. */
export function decodeCbor(bytes: Uint8Array, start: number): { value: Value; end: number } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = start;

  const take = (length: number) => {
    if (length > bytes.length - at) throw new Error("CBOR ends early");
    at += length;
    return at - length;
  };
  const argument = (info: number): number => {
    if (info < 24) return info;
    if (info === 24) return view.getUint8(take(1));
    if (info === 25) return view.getUint16(take(2));
    if (info === 26) return view.getUint32(take(4));
    throw new Error("CBOR length not supported");
  };
  const item = (depth: number): Value => {
    if (depth > 4) throw new Error("CBOR nested too deeply");
    const head = view.getUint8(take(1));
    const major = head >> 5;
    if (major === 7) {
      if (head === 0xf4 || head === 0xf5) return head === 0xf5;
      if (head === 0xf6) return null;
      throw new Error("CBOR value not supported");
    }
    const n = argument(head & 31);
    if (major === 0) return n;
    if (major === 1) return -1 - n;
    if (major === 2) return bytes.slice(take(n), at);
    if (major === 3) return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes.slice(take(n), at));
    if (major === 4) {
      const list: Value[] = [];
      for (let i = 0; i < n; i++) list.push(item(depth + 1));
      return list;
    }
    if (major === 5) {
      const map = new Map<string | number, Value>();
      for (let i = 0; i < n; i++) {
        const key = item(depth + 1);
        if ((typeof key !== "string" && typeof key !== "number") || map.has(key)) throw new Error("CBOR key not supported");
        map.set(key, item(depth + 1));
      }
      return map;
    }
    throw new Error("CBOR tag not supported");
  };
  return { value: item(0), end: at };
}
