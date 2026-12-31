// QR codes for links (ISO/IEC 18004): bytes, error correction M, up to version 9, which holds 180 bytes.

/** For each version: codewords for error correction in a block, and the number of blocks. */
const LEVELS = [[10, 1], [16, 1], [26, 1], [18, 2], [24, 2], [16, 4], [18, 4], [22, 4], [22, 5]] as const;
const TOTAL = [26, 44, 70, 100, 134, 172, 196, 242, 292];
const ALIGNMENT = [[], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46]];

const EXP: number[] = [];
const LOG: number[] = [];
for (let i = 0, x = 1; i < 255; i++) {
  EXP[i] = EXP[i + 255] = x;
  LOG[x] = i;
  x = (x << 1) ^ (x & 0x80 ? 0x11d : 0);
}
const times = (a: number, b: number) => (a && b ? EXP[LOG[a]! + LOG[b]!]! : 0);

function correction(data: number[], size: number): number[] {
  let factors = [1];
  for (let i = 0; i < size; i++) factors = [...factors, 0].map((value, at) => value ^ times(factors[at - 1] ?? 0, EXP[i]!));
  const rest = [...data, ...Array<number>(size).fill(0)];
  for (let i = 0; i < data.length; i++) {
    const lead = rest[i]!;
    for (const [at, factor] of factors.entries()) rest[i + at]! ^= times(factor, lead);
  }
  return rest.slice(data.length);
}

/** The bytes in the order in which they are drawn: blocks take turns, the short ones come first. */
function codewords(bytes: Uint8Array, version: number): number[] {
  const [size, count] = LEVELS[version - 1]!;
  const room = TOTAL[version - 1]! - size * count;
  const bits = [0, 1, 0, 0, ...toBits(bytes.length, 8), ...[...bytes].flatMap((byte) => toBits(byte, 8)), 0, 0, 0, 0];
  const data = Array.from({ length: bits.length / 8 }, (_, i) => parseInt(bits.slice(i * 8, i * 8 + 8).join(""), 2)).slice(0, room);
  for (let pad = 0xec; data.length < room; pad ^= 0xec ^ 0x11) data.push(pad);
  const short = Math.floor(room / count);
  const blocks: number[][] = [];
  for (let i = 0, at = 0; i < count; i++) blocks.push(data.slice(at, (at += short + (i >= count - (room % count) ? 1 : 0))));
  const checks = blocks.map((block) => correction(block, size));
  const turns = (list: number[][], length: number) => Array.from({ length }, (_, i) => list.flatMap((block) => block[i] ?? [])).flat();
  return [...turns(blocks, short + 1), ...turns(checks, size)];
}

const toBits = (value: number, length: number) => Array.from({ length }, (_, i) => (value >> (length - 1 - i)) & 1);

/** Appends the remainder that makes a format or version number readable when parts of it are damaged. */
function guarded(value: number, length: number, generator: number): number {
  let rest = value << length;
  for (let bit = 31 - Math.clz32(rest); rest >> length; bit = 31 - Math.clz32(rest)) rest ^= generator << (bit - length);
  return (value << length) | rest;
}

const MASKS: ((x: number, y: number) => boolean)[] = [
  (x, y) => (x + y) % 2 === 0, (_, y) => y % 2 === 0, (x) => x % 3 === 0, (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0, (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0, (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
];

/** How hard a pattern is to read, by the four rules of the standard. */
function penalty(grid: number[][]): number {
  const size = grid.length;
  let sum = 0;
  for (const lines of [grid, grid.map((_, x) => grid.map((row) => row[x]!))])
    for (const line of lines) {
      const text = line.join("");
      for (const run of text.match(/0{5,}|1{5,}/g) ?? []) sum += run.length - 2;
      for (let x = 0; x + 11 <= size; x++) if (/^(10111010000|00001011101)/.test(text.slice(x, x + 11))) sum += 40;
    }
  for (let y = 1; y < size; y++)
    for (let x = 1; x < size; x++) if (new Set([grid[y]![x], grid[y]![x - 1], grid[y - 1]![x], grid[y - 1]![x - 1]]).size === 1) sum += 3;
  const dark = grid.flat().filter(Boolean).length;
  return sum + Math.floor(Math.abs((dark * 100) / size ** 2 - 50) / 5) * 10;
}

/** Rows of 1 for dark and 0 for light. Null when the text is too long. */
export function qrCode(text: string): number[][] | null {
  const bytes = new TextEncoder().encode(text);
  const version = LEVELS.findIndex(([size, count], i) => TOTAL[i]! - size * count >= bytes.length + 2) + 1;
  if (!version) return null;
  const size = 17 + 4 * version;
  const grid = Array.from({ length: size }, () => Array<number>(size).fill(0));
  const fixed = Array.from({ length: size }, () => Array<boolean>(size).fill(false));
  const set = (x: number, y: number, dark: boolean | number) => {
    if (x < 0 || y < 0 || x >= size || y >= size) return;
    grid[y]![x] = Number(dark);
    fixed[y]![x] = true;
  };
  for (let i = 0; i < size; i++) for (const [x, y] of [[i, 6], [6, i]] as const) set(x, y, i % 2 === 0);
  const square = (cx: number, cy: number, radius: number, light: number[]) => {
    for (let y = -radius; y <= radius; y++) for (let x = -radius; x <= radius; x++) set(cx + x, cy + y, !light.includes(Math.max(Math.abs(x), Math.abs(y))));
  };
  const far = size - 7;
  for (const [x, y] of [[3, 3], [far + 3, 3], [3, far + 3]] as const) square(x, y, 4, [2, 4]);
  const places = ALIGNMENT[version - 1]!;
  const last = places.at(-1);
  for (const x of places) for (const y of places) if (!(x === 6 && (y === 6 || y === last)) && !(y === 6 && x === last)) square(x, y, 2, [1]);
  if (version >= 7)
    for (const [i, bit] of toBits(guarded(version, 12, 0x1f25), 18).reverse().entries()) {
      const [a, b] = [size - 11 + (i % 3), Math.floor(i / 3)];
      set(a, b, bit);
      set(b, a, bit);
    }
  const drawFormat = (mask: number) => {
    // M is 00 in the first two bits.
    const bits = toBits(guarded(mask, 10, 0x537) ^ 0x5412, 15).reverse();
    for (const [i, bit] of bits.entries()) {
      set(8, i < 6 ? i : i < 8 ? i + 1 : size - 15 + i, bit);
      set(i < 8 ? size - 1 - i : i === 8 ? 7 : 14 - i, 8, bit);
    }
    set(8, size - 8, true);
  };
  drawFormat(0);

  const bits = codewords(bytes, version).flatMap((word) => toBits(word, 8));
  let at = 0;
  for (let right = size - 1; right > 0; right -= right === 8 ? 3 : 2)
    for (let i = 0; i < size; i++) {
      const y = ((right > 6 ? size - 1 - right : size - 2 - right) / 2) % 2 === 0 ? size - 1 - i : i;
      for (const x of [right, right - 1]) if (!fixed[y]![x]) grid[y]![x] = bits[at++] ?? 0;
    }

  const flip = (mask: number) => {
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (!fixed[y]![x] && MASKS[mask]!(x, y)) grid[y]![x]! ^= 1;
  };
  let best = { mask: 0, score: Infinity };
  for (let mask = 0; mask < 8; mask++) {
    flip(mask);
    drawFormat(mask);
    const score = penalty(grid);
    if (score < best.score) best = { mask, score };
    flip(mask);
  }
  flip(best.mask);
  drawFormat(best.mask);
  return grid;
}

/** The dark parts as one SVG path, one unit for each module. */
export function qrPath(text: string): { size: number; path: string } | null {
  const grid = qrCode(text);
  return grid && {
    size: grid.length,
    path: grid.map((row, y) => [...row.join("").matchAll(/1+/g)].map(({ index, 0: { length } }) => `M${index} ${y}h${length}v1h-${length}z`).join("")).join(""),
  };
}
