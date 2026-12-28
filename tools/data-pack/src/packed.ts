/**
 * The changed pixels of one frame in one line, `42 pixels: <base64>`. Places are gaps from the edit before,
 * values are differences: from the pixel that was there, which suits a recoloured part, or from the pixel
 * before, which suits a new drawing. The shorter of the two is kept.
 *
 *   byte 0       bit 0: differences from the pixel that was there; bit 1: the rest is deflated (raw)
 *   number       of edits
 *   rows         for each edit, how far below the one before it lies
 *   columns      for each edit, from the end of the one before in the same row, else from its start
 *   lengths      for each edit, count * 4 + kind
 *   ways         for each copy, x and y from its place to the pixels it takes
 *   colours      one byte for each new pixel; none in a shadow
 *   second bytes the same for a frame of pairs
 *
 * Numbers take seven bits a byte, the lowest first; those with a sign are folded (0, -1, 1, -2, ...).
 */
import { deflateRawSync, inflateRawSync } from 'node:zlib';
import { MASK, PAIR } from './bmd.ts';

/** Changed pixels side by side: new values, pixels of what the frame starts from, or, with neither, nothing drawn. */
export interface Edit {
  readonly x: number;
  readonly y: number;
  readonly count: number;
  /** Colour + 256 * second byte. */
  readonly pixels?: readonly number[];
  readonly from?: { readonly x: number; readonly y: number };
}
/** The value of a pixel before the patch, or -1 where nothing was drawn. */
export type Before = (x: number, y: number) => number;

const CLEAR = 0;
const NEW = 1;
const COPY = 2;
const FROM_BEFORE = 1;
const DEFLATED = 2;
const PACKED = /^(\d+) pixels: ([A-Za-z0-9+/]+={0,2})$/;
/** More than the largest frame needs. */
const MAX_BYTES = 1 << 24;

export const isPacked = (line: string): boolean => PACKED.test(line);

const fold = (value: number): number => (value < 0 ? -2 * value - 1 : 2 * value);
const unfold = (value: number): number => (value % 2 ? -(value + 1) / 2 : value / 2);

const START: Edit = { x: 0, y: 0, count: 0 };
/** The column an edit in row `y` is told from. */
const follows = (last: Edit, y: number): number => (last.y === y ? last.x + last.count : last.x);

/** What each new pixel is told as a difference from, given the one before it. */
const guess = (before: number, last: number, fromBefore: boolean): number =>
  fromBefore && before >= 0 ? before : last;

export function packEdits(edits: readonly Edit[], before: Before, type: number): string {
  const places: number[] = [];
  const number = (value: number) => {
    for (; value > 127; value >>>= 7) places.push((value & 127) | 128);
    places.push(value);
  };
  const last = (i: number): Edit => edits[i - 1] ?? START;
  number(edits.length);
  for (const [i, { y }] of edits.entries()) number(fold(y - last(i).y));
  for (const [i, { x, y }] of edits.entries()) number(fold(x - follows(last(i), y)));
  for (const { count, pixels, from } of edits) number(count * 4 + (pixels ? NEW : from ? COPY : CLEAR));
  for (const { x, y, from } of edits)
    if (from) {
      number(fold(from.x - x));
      number(fold(from.y - y));
    }
  const packed = [0, FROM_BEFORE].flatMap((mode) => {
    const colours: number[] = [];
    const seconds: number[] = [];
    let last = 0;
    for (const { x: left, y: row, pixels } of type === MASK ? [] : edits)
      for (const [i, value] of (pixels ?? []).entries()) {
        const from = guess(before(left + i, row), last, mode === FROM_BEFORE);
        colours.push(((value & 255) - (from & 255)) & 255);
        if (type === PAIR) seconds.push(((value >> 8) - (from >> 8)) & 255);
        last = value;
      }
    const plain = Buffer.from([...places, ...colours, ...seconds]);
    return [
      Buffer.concat([Buffer.of(mode), plain]),
      Buffer.concat([Buffer.of(mode | DEFLATED), deflateRawSync(plain, { level: 9 })]),
    ];
  });
  const best = packed.reduce((a, b) => (b.length < a.length ? b : a));
  return `${edits.reduce((sum, { count }) => sum + count, 0)} pixels: ${best.toString('base64')}`;
}

export function unpackEdits(line: string, before: Before, type: number): Edit[] {
  const damaged = (): never => {
    throw new Error('its packed pixels are damaged');
  };
  const [, total, text] = PACKED.exec(line) ?? [];
  if (total === undefined || text === undefined) return damaged();
  const bytes = Buffer.from(text, 'base64');
  const mode = bytes[0] as number;
  if (mode > (FROM_BEFORE | DEFLATED)) damaged();
  let data = bytes.subarray(1);
  if (mode & DEFLATED)
    try {
      data = inflateRawSync(data, { maxOutputLength: MAX_BYTES });
    } catch {
      damaged();
    }
  let at = 0;
  const number = (): number => {
    let value = 0;
    for (let shift = 0; shift < 28; shift += 7) {
      const byte = data[at++] ?? damaged();
      value |= (byte & 127) << shift;
      if (byte < 128) return value;
    }
    return damaged();
  };
  const size = number();
  if (size > data.length) damaged();
  const list = () => Array.from({ length: size }, number);
  const [rows, columns, lengths] = [list(), list(), list()];
  let edit = START;
  let [sum, fresh] = [0, 0];
  const places = lengths.map((word, i) => {
    const [count, kind] = [word >> 2, word & 3];
    if (!count || kind > COPY) damaged();
    const y = edit.y + unfold(rows[i] as number);
    const x = follows(edit, y) + unfold(columns[i] as number);
    edit = {
      x,
      y,
      count,
      ...(kind === COPY ? { from: { x: x + unfold(number()), y: y + unfold(number()) } } : {}),
    };
    sum += count;
    if (kind === NEW) fresh += count;
    return { edit, kind };
  });
  if (sum !== Number(total) || data.length - at !== fresh * (type === MASK ? 0 : type === PAIR ? 2 : 1))
    damaged();
  let last = 0;
  return places.map(({ edit, kind }) => {
    if (kind !== NEW) return edit;
    const pixels = Array.from({ length: edit.count }, (_, i) => {
      if (type === MASK) return 0;
      const from = guess(before(edit.x + i, edit.y), last, (mode & FROM_BEFORE) !== 0);
      const second = type === PAIR ? ((from >> 8) + (data[at + fresh] as number)) & 255 : 0;
      last = (((from & 255) + (data[at++] as number)) & 255) + 256 * second;
      return last;
    });
    return { ...edit, pixels };
  });
}
