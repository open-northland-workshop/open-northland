/**
 * The `.cif` string table as text: one line per string, its nesting level as leading tabs. Tables of
 * the games hold their strings in slot order without sharing, so the text and the stored block
 * versions give the file back byte for byte; `cifToText` refuses a table where they would not.
 */
const STRING_ARRAY = 0x3fd;
const MEMORY = 0x3e9;
const HEADER_WORDS = 7;
const LEVEL_LIMIT = 0x20;
const TAB = 9;
const LF = 10;

function transform(data: Buffer, encrypt: boolean): Buffer {
  const out = Buffer.allocUnsafe(data.length);
  let first = 0x47;
  let second = 0x7e;
  for (let i = 0; i < data.length; i++) {
    const key = i % 2 === 0 ? first : (second + first) & 0xff;
    const byte = data[i] as number;
    out[i] = encrypt ? (byte ^ key) + 1 : ((byte - 1) & 0xff) ^ key;
    if (i % 2 === 1) {
      first = (2 * second + first + 0x21) & 0xff;
      second = (second + 0x42) & 0xff;
    }
  }
  return out;
}

export interface CifFrame {
  readonly header: readonly number[];
  readonly offsetsVersion: number;
  readonly poolVersion: number;
}

function memory(data: Buffer, at: number) {
  if (data.readUInt32LE(at) !== MEMORY) throw new Error('cif: expected a memory block');
  const size = data.readUInt32LE(at + 8);
  const start = at + 12;
  if (start + size > data.length) throw new Error('cif: memory block runs past the file');
  return {
    version: data.readUInt32LE(at + 4),
    body: transform(data.subarray(start, start + size), false),
    end: start + size,
  };
}

/** The table's lines as bytes, still in the file's code page, and what else the file stores. */
export function cifToText(data: Buffer): { text: Buffer; frame: CifFrame } {
  if (data.length < HEADER_WORDS * 4 || data.readUInt32LE(0) !== STRING_ARRAY)
    throw new Error('cif: not a string table');
  const header = Array.from({ length: HEADER_WORDS }, (_, i) => data.readUInt32LE(i * 4));
  const offsets = memory(data, HEADER_WORDS * 4);
  if (data[offsets.end] !== 1) throw new Error('cif: no string pool');
  const pool = memory(data, offsets.end + 1);
  const lines: Buffer[] = [];
  for (let at = 0; at + 4 <= offsets.body.length; at += 4) {
    const start = offsets.body.readUInt32LE(at);
    const end = pool.body.indexOf(0, start);
    if (start >= pool.body.length || end < 0) throw new Error('cif: string outside the pool');
    const level = (pool.body[start] ?? 0) < LEVEL_LIMIT ? (pool.body[start] ?? 0) : 0;
    const raw = pool.body.subarray(level ? start + 1 : start, end);
    if (raw.includes(LF)) throw new Error('cif: line break inside a string');
    lines.push(Buffer.concat([Buffer.alloc(level, TAB), raw, Buffer.from([LF])]));
  }
  const joined = Buffer.concat(lines);
  const text = joined.subarray(0, Math.max(0, joined.length - 1));
  const frame = { header, offsetsVersion: offsets.version, poolVersion: pool.version };
  if (!textToCif(text, frame).equals(data)) throw new Error('cif: a table the text form cannot hold');
  return { text, frame };
}

export function textToCif(text: Buffer, frame: CifFrame): Buffer {
  const strings: Buffer[] = [];
  const starts: number[] = [];
  let size = 0;
  for (let at = 0; at <= text.length; ) {
    let end = text.indexOf(LF, at);
    if (end < 0) end = text.length;
    let level = 0;
    while (at + level < end && text[at + level] === TAB) level++;
    const raw = Buffer.concat([
      Buffer.from(level ? [level] : []),
      text.subarray(at + level, end),
      Buffer.from([0]),
    ]);
    starts.push(size);
    strings.push(raw);
    size += raw.length;
    at = end + 1;
  }
  const u32 = (...values: number[]) => {
    const out = Buffer.alloc(values.length * 4);
    for (const [i, value] of values.entries()) out.writeUInt32LE(value, i * 4);
    return out;
  };
  const count = starts.length;
  return Buffer.concat([
    u32(...frame.header.slice(0, 3), count, count, count, size),
    u32(MEMORY, frame.offsetsVersion, count * 4),
    transform(u32(...starts), true),
    Buffer.from([1]),
    u32(MEMORY, frame.poolVersion, size),
    transform(Buffer.concat(strings), true),
  ]);
}
