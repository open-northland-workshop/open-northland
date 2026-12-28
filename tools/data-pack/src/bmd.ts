/** Sprite libraries, `.bmd`: numbered bobs, each a placed picture of packed scanlines. */

/** Drawn as colours of a palette. */
export const COLOUR = 1;
/** Drawn as a shadow: pixels are set or not. */
export const MASK = 2;
/** Colours, each with a second byte. */
export const PAIR = 4;

export interface Line {
  /** The first drawn column. */
  readonly x: number;
  /** Runs: a count below 128 and that many pixels, or 128 + a count of columns to skip; then 0. */
  readonly data: Buffer;
}
export interface Bob {
  readonly type: number;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  /** One entry per row, nothing for an empty one. */
  readonly lines: readonly (Line | undefined)[];
}
export interface Library {
  /** The number of the first bob. */
  readonly first: number;
  readonly bobs: readonly Bob[];
}
/** A bob's box as pixels: colour numbers, and which of them are drawn. */
export interface Picture {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly colours: Uint8Array;
  readonly drawn: Uint8Array;
  /** Of `PAIR` bobs: how strongly a pixel covers what is below, or when a house being built shows it. */
  readonly second?: Uint8Array;
}

export const EMPTY: Bob = { type: 0, x: 0, y: 0, width: 0, height: 0, lines: [] };

const NO_LINE = 0xffffffff;
const X_SHIFT = 22;
const OFFSET = 2 ** X_SHIFT - 1;
const MAX_RUN = 127;
/** Cultures 1 wrote the same content under other numbers and with one more field per bob. */
const FORMATS = {
  1012: { header: 36, block: 0x3e9, blockHeader: 12, record: 24, fields: 8 },
  25: { header: 32, block: 10, blockHeader: 8, record: 28, fields: 4 },
} as const;

/** Its lines are packed in a way not known; such a bob is read without them and cannot be used. */
const UNKNOWN = 3;

function bytesPerPixel(type: number): number {
  if (type === MASK) return 0;
  if (type === COLOUR) return 1;
  if (type === PAIR) return 2;
  throw new Error(`bmd: frames of type ${type} are not supported`);
}

export function readBmd(data: Buffer): Library {
  const id = data.readUInt32LE(0);
  if (id !== 0x3f4 && id !== 25) throw new Error('bmd: not a sprite library');
  const format = FORMATS[id];
  const [first = 0, count = 0, , lineCount = 0] = [0, 1, 2, 3].map((i) =>
    data.readUInt32LE(format.fields + i * 4),
  );
  if (!count) return { first, bobs: [] };
  let at: number = format.header;
  const block = () => {
    if (data.readUInt32LE(at) !== format.block) throw new Error('bmd: expected a memory block');
    const start = at + format.blockHeader;
    at = start + data.readUInt32LE(start - 4);
    if (at > data.length) throw new Error('bmd: memory block runs past the file');
    return data.subarray(start, at);
  };
  const records = block();
  const packed = block();
  const words = block();
  const bobs: Bob[] = [];
  for (let i = 0; i < count; i++) {
    const record = i * format.record;
    const [type = 0, x = 0, y = 0, width = 0, height = 0] = [0, 1, 2, 3, 4].map((n) =>
      records.readInt32LE(record + n * 4),
    );
    const base = records.readUInt32LE(record + 20);
    const lines: (Line | undefined)[] = [];
    for (let row = 0; type && type !== UNKNOWN && row < height; row++) {
      if (base + row >= lineCount) throw new Error('bmd: line outside the table');
      const word = words.readUInt32LE((base + row) * 4);
      if (word === NO_LINE) {
        lines.push(undefined);
        continue;
      }
      const start = word & OFFSET;
      let end = start;
      for (let run = packed[end++]; run; run = packed[end++])
        if (run <= MAX_RUN) end += run * bytesPerPixel(type);
      if (end > packed.length) throw new Error('bmd: line runs past the data');
      lines.push({ x: word >>> X_SHIFT, data: packed.subarray(start, end) });
    }
    bobs.push({ type, x, y, width, height, lines });
  }
  return { first, bobs };
}

/** The library as the later games' tools lay it out: bobs in order, no line shared. */
export function writeBmd({ first, bobs }: Library): Buffer {
  const records: number[][] = [];
  const words: number[] = [];
  const packed: Buffer[] = [];
  let size = 0;
  let empty = 0;
  for (const { type, x, y, width, height, lines } of bobs) {
    if (type) bytesPerPixel(type);
    records.push([type, x, y, width, height, type ? words.length : 0]);
    for (const line of lines) {
      if (!line) {
        words.push(NO_LINE);
        empty++;
        continue;
      }
      if (size > OFFSET) throw new Error('bmd: more than 4 MiB of pixels');
      words.push(line.x * 2 ** X_SHIFT + size);
      packed.push(line.data);
      size += line.data.length;
    }
  }
  const numbers = (list: readonly number[]) => {
    const out = Buffer.alloc(list.length * 4);
    for (const [i, value] of list.entries()) out.writeUInt32LE(value >>> 0, i * 4);
    return out;
  };
  const block = (body: Buffer) => [numbers([0x3e9, 0, body.length]), body];
  const header = numbers([0x3f4, 0, first, bobs.length, size, words.length, words.length, empty, 0]);
  if (!bobs.length) return header;
  return Buffer.concat([
    header,
    ...block(numbers(records.flat())),
    ...block(Buffer.concat(packed)),
    ...block(numbers(words)),
  ]);
}

export function pictureOf({ type, x, y, width, height, lines }: Bob): Picture {
  const colours = new Uint8Array(width * height);
  const drawn = new Uint8Array(width * height);
  const second = type === PAIR ? new Uint8Array(width * height) : undefined;
  const step = type ? bytesPerPixel(type) : 0;
  for (const [row, line] of lines.entries()) {
    if (!line) continue;
    let to = row * width + line.x;
    for (let at = 0; line.data[at]; ) {
      const run = line.data[at++] as number;
      const count = run & MAX_RUN;
      if (run <= MAX_RUN)
        for (let i = 0; i < count; i++, at += step) {
          drawn[to + i] = 1;
          if (step) colours[to + i] = line.data[at] as number;
          if (second) second[to + i] = line.data[at + 1] as number;
        }
      to += count;
      if (to > (row + 1) * width) throw new Error('bmd: line runs past its picture');
    }
  }
  return { x, y, width, height, colours, drawn, ...(second ? { second } : {}) };
}

/** The picture cut to what it draws; a picture that draws nothing is an empty bob. */
export function bobOf({ x, y, width, height, colours, drawn, second }: Picture, type: number): Bob {
  if ((type === PAIR) !== (second !== undefined))
    throw new Error('bmd: only bobs of type 4 have second bytes');
  let [left, right, top, bottom] = [width, -1, height, -1];
  for (let row = 0; row < height; row++)
    for (let column = 0; column < width; column++)
      if (drawn[row * width + column]) {
        left = Math.min(left, column);
        right = Math.max(right, column);
        top = Math.min(top, row);
        bottom = row;
      }
  if (right < 0) return EMPTY;
  const lines: (Line | undefined)[] = [];
  for (let row = top; row <= bottom; row++) {
    const at = (column: number) => row * width + column;
    let start = left;
    while (start <= right && !drawn[at(start)]) start++;
    let end = right;
    while (end >= start && !drawn[at(end)]) end--;
    if (start > end) {
      lines.push(undefined);
      continue;
    }
    const data: number[] = [];
    for (let column = start; column <= end; ) {
      const on = drawn[at(column)];
      let next = column;
      while (next <= end && next - column < MAX_RUN && drawn[at(next)] === on) next++;
      data.push(on ? next - column : (next - column) | 128);
      if (on && type !== MASK)
        for (let i = at(column); i < at(next); i++)
          data.push(colours[i] as number, ...(second ? [second[i] as number] : []));
      column = next;
    }
    lines.push({ x: start - left, data: Buffer.from([...data, 0]) });
  }
  return { type, x: x + left, y: y + top, width: right - left + 1, height: bottom - top + 1, lines };
}
