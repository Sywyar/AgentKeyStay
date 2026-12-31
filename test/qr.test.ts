// QR codes are read back here the way a camera app does it, without its tolerance for damage.
import assert from "node:assert/strict";
import { test } from "node:test";
import { qrCode, qrPath } from "../src/web/qr.ts";

const MASKS = [
  (x: number, y: number) => (x + y) % 2, (_: number, y: number) => y % 2, (x: number) => x % 3, (x: number, y: number) => (x + y) % 3,
  (x: number, y: number) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2, (x: number, y: number) => ((x * y) % 2) + ((x * y) % 3),
  (x: number, y: number) => (((x * y) % 2) + ((x * y) % 3)) % 2, (x: number, y: number) => (((x + y) % 2) + ((x * y) % 3)) % 2,
];
/** Blocks and codewords for data in each version with error correction M, from the standard. */
const BLOCKS = [[1, 16], [1, 28], [1, 44], [2, 64], [2, 86], [4, 108], [4, 124], [4, 154], [5, 182]] as const;
const CENTRES = [[], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46]];

function read(grid: number[][]): string {
  const size = grid.length;
  const version = (size - 17) / 4;
  const reserved = (x: number, y: number) =>
    (x < 9 && y < 9) || (x >= size - 8 && y < 9) || (x < 9 && y >= size - 8) || x === 6 || y === 6 ||
    (version >= 7 && ((x >= size - 11 && y < 6) || (y >= size - 11 && x < 6))) ||
    CENTRES[version - 1]!.some((cx) => CENTRES[version - 1]!.some((cy) =>
      !(cx < 9 && cy < 9) && !(cx < 9 && cy > size - 9) && !(cy < 9 && cx > size - 9) && Math.abs(x - cx) < 3 && Math.abs(y - cy) < 3));
  const format = [0, 1, 2, 3, 4].map((x) => grid[8]![x]).join("");
  const mask = parseInt(format, 2) ^ 0b10101;
  assert.equal(mask >> 3, 0, "error correction M");
  const bits: number[] = [];
  let up = true;
  for (let right = size - 1; right > 0; right -= 2, up = !up) {
    if (right === 6) right--;
    for (let i = 0; i < size; i++)
      for (const x of [right, right - 1]) {
        const y = up ? size - 1 - i : i;
        if (!reserved(x, y)) bits.push(grid[y]![x]! ^ Number(MASKS[mask]!(x, y) === 0));
      }
  }
  const words = Array.from({ length: Math.floor(bits.length / 8) }, (_, i) => parseInt(bits.slice(i * 8, i * 8 + 8).join(""), 2));
  const [count, total] = BLOCKS[version - 1]!;
  const lengths = Array.from({ length: count }, (_, i) => Math.floor(total / count) + (i >= count - (total % count) ? 1 : 0));
  const blocks: number[][] = lengths.map(() => []);
  let at = 0;
  for (let i = 0; i < lengths.at(-1)!; i++) for (const [n, length] of lengths.entries()) if (i < length) blocks[n]!.push(words[at++]!);
  const data = blocks.flat().map((word) => word.toString(2).padStart(8, "0")).join("");
  assert.equal(data.slice(0, 4), "0100", "bytes");
  const length = parseInt(data.slice(4, 12), 2);
  return Buffer.from(Array.from({ length }, (_, i) => parseInt(data.slice(12 + i * 8, 20 + i * 8), 2))).toString();
}

test("a link of any length can be read back", () => {
  const sizes = new Set<number>();
  for (let length = 1; length <= 180; length++) {
    const text = ("https://keys.example.com/device#" + "aZ09_-".repeat(30)).slice(0, length);
    const grid = qrCode(text)!;
    sizes.add(grid.length);
    assert.equal(read(grid), text);
  }
  assert.equal(sizes.size, 9);
  assert.equal(qrCode("x".repeat(181)), null, "too long for a camera at this size");
});

test("the picture is the same as from other programs", () => {
  // From the npm package "qrcode" 1.5.4 with error correction M.
  const rows = qrCode("https://a.io")!.map((row) => parseInt(row.join(""), 2).toString(16));
  assert.deepEqual(rows, ["1fce7f", "104741", "17525d", "17565d", "17535d", "105541", "1fd57f", "1700", "17c97c", "495ff", "1eeae6", "8c9c", "1c5259", "113d", "1fc1a6", "10523c", "17567b", "1754d4", "175764", "104b9c", "1fd06a"]);
  const { size, path } = qrPath("https://a.io")!;
  assert.equal(size, 21);
  const drawn = Array.from({ length: size }, () => Array(size).fill(0));
  for (const [, x, y, length] of path.matchAll(/M(\d+) (\d+)h(\d+)v1h-\d+z/g)) drawn[Number(y)]!.fill(1, Number(x), Number(x) + Number(length));
  assert.deepEqual(drawn, qrCode("https://a.io"));
});
