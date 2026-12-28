/** 8-bit PCX pictures, as the games keep them. */
import { at } from '../src/util.ts';
import { type Colour, reduceColours } from './colours.ts';

const HEADER = 128;
const COLOURS = 256;
const MARKER = 12;
const RUN = 0xc0;
const LONGEST = 63;

export interface Page {
  readonly width: number;
  readonly height: number;
  readonly pixels: Uint8Array;
  readonly palette: Uint8Array;
}

export function readPcx(data: Buffer): Page {
  const start = data.length - COLOURS * 3;
  if (data[0] !== 10 || data[3] !== 8 || data[65] !== 1 || data[start - 1] !== MARKER)
    throw new Error('not an 8-bit picture');
  const width = data.readUInt16LE(8) - data.readUInt16LE(4) + 1;
  const height = data.readUInt16LE(10) - data.readUInt16LE(6) + 1;
  const line = data.readUInt16LE(66);
  const all = new Uint8Array(line * height);
  let from = HEADER;
  for (let to = 0; to < all.length; ) {
    if (from >= start - 1) throw new Error('the picture ends early');
    const value = at(data, from++);
    if (value < RUN) all[to++] = value;
    else {
      all.fill(at(data, from++), to, to + value - RUN);
      to += value - RUN;
    }
  }
  const pixels = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) pixels.set(all.subarray(y * line, y * line + width), y * width);
  return { width, height, pixels, palette: Uint8Array.from(data.subarray(start)) };
}

export function writePcx({ width, height, pixels, palette }: Page): Buffer {
  const line = width + (width & 1);
  const header = Buffer.alloc(HEADER);
  header.set([10, 5, 1, 8]);
  for (const [i, value] of [0, 0, width - 1, height - 1, COLOURS, COLOURS].entries())
    header.writeUInt16LE(value, 4 + i * 2);
  header[65] = 1;
  header.writeUInt16LE(line, 66);
  header.writeUInt16LE(1, 68);
  const body: number[] = [];
  for (let y = 0; y < height; y++) {
    const row = new Uint8Array(line);
    row.set(pixels.subarray(y * width, (y + 1) * width));
    for (let x = 0; x < line; ) {
      const value = at(row, x);
      let run = 1;
      while (run < LONGEST && row[x + run] === value) run++;
      if (run > 1 || value >= RUN) body.push(RUN | run);
      body.push(value);
      x += run;
    }
  }
  return Buffer.concat([header, Buffer.from(body), Buffer.from([MARKER]), palette]);
}

/** Red, green and blue of every pixel. */
export function coloursOf({ pixels, palette }: Page): Float64Array {
  const out = new Float64Array(pixels.length * 3);
  for (const [i, index] of pixels.entries())
    for (let c = 0; c < 3; c++) out[i * 3 + c] = at(palette, index * 3 + c);
  return out;
}

/** To the nearest whole number, a half to the even one. */
export function round(value: number): number {
  const down = Math.floor(value);
  const rest = value - down;
  return rest > 0.5 || (rest === 0.5 && down % 2 !== 0) ? down + 1 : down;
}
export const byte = (value: number): number => Math.min(255, Math.max(0, round(value)));

/** A picture of these colours, reduced to 256 when it uses more. */
export function pageOf(width: number, height: number, colours: Float64Array): Page {
  const codes = new Uint32Array(width * height);
  const counts = new Map<number, number>();
  for (let i = 0; i < codes.length; i++) {
    const code =
      byte(at(colours, i * 3)) * 65536 + byte(at(colours, i * 3 + 1)) * 256 + byte(at(colours, i * 3 + 2));
    codes[i] = code;
    counts.set(code, (counts.get(code) ?? 0) + 1);
  }
  const { palette, indexOf } = reduceColours(counts, COLOURS);
  const bytes = new Uint8Array(COLOURS * 3);
  for (const [i, colour] of palette.entries()) bytes.set(colour as Colour, i * 3);
  return {
    width,
    height,
    pixels: Uint8Array.from(codes, (code) => indexOf.get(code) as number),
    palette: bytes,
  };
}
/** A coverage mask: the index of a pixel is its coverage. */
export const maskOf = (width: number, height: number, pixels: Uint8Array): Page => ({
  width,
  height,
  pixels,
  palette: Uint8Array.from({ length: COLOURS * 3 }, (_, i) => Math.floor(i / 3)),
});
