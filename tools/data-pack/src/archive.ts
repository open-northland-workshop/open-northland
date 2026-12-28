/** Readers of the two archive kinds a source comes in, and the writer of `data.zip`. */
import { closeSync, fstatSync, openSync, readSync, writeSync } from 'node:fs';
import { promisify } from 'node:util';
import { crc32, deflateRaw, inflateRawSync } from 'node:zlib';
import { safePath } from './util.ts';

/** Where a file lies in an archive; a ZIP's file has the last three as well. */
export interface Item {
  readonly path: string;
  readonly at: number;
  readonly size: number;
  readonly packed?: number;
  readonly method?: number;
  readonly crc?: number;
}
/** Reads bytes of an archive. */
export type ReadAt = (at: number, size: number) => Buffer;
interface File {
  readonly path: string;
  read(): Buffer;
}

/**
 * A `.lib` archive of the games. Cultures 2 and later list their directories and give each name a
 * 32-bit length; Cultures 1 has no directory list and 16-bit lengths.
 */
export function listLib(data: Buffer): Item[] {
  if (data.length < 8 || data.readUInt32LE(0) !== 1) throw new Error('Unknown .lib version');
  const errors: string[] = [];
  for (const layout of ['directories', 'flat'] as const) {
    try {
      return readLibAs(data, layout);
    } catch (error) {
      errors.push(`${layout}: ${(error as Error).message}`);
    }
  }
  throw new Error(`Unreadable .lib (${errors.join('; ')})`);
}

export const readLib = (data: Buffer): File[] =>
  listLib(data).map(({ path, at, size }) => ({ path, read: () => data.subarray(at, at + size) }));

function readLibAs(data: Buffer, layout: 'directories' | 'flat'): Item[] {
  let at = 4;
  const u32 = () => {
    at += 4;
    return data.readUInt32LE(at - 4);
  };
  const name = () => {
    let length: number;
    if (layout === 'flat') {
      length = data.readUInt16LE(at);
      at += 2;
    } else length = u32();
    if (length === 0 || length > 1024 || at + length > data.length) throw new Error('bad name length');
    at += length;
    return data.toString('latin1', at - length, at);
  };
  const directories = layout === 'directories' ? u32() : 0;
  const count = u32();
  if (directories + count > 200_000) throw new Error('bad entry count');
  for (let i = 0; i < directories; i++) {
    name();
    u32();
  }
  const items: Item[] = [];
  for (let i = 0; i < count; i++) {
    const path = safePath(name().replaceAll('\\', '/'));
    const start = u32();
    const size = u32();
    if (start + size > data.length) throw new Error(`entry outside the archive: ${path}`);
    items.push({ path, at: start, size });
  }
  return items;
}

const CP437 =
  'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■\u00a0';

/** The checked Unicode name of the Info-ZIP field when there is one, otherwise the stored name. */
function zipName(raw: Buffer, utf8: boolean, extra: Buffer): string {
  for (let at = 0; at + 4 <= extra.length; ) {
    const id = extra.readUInt16LE(at);
    const size = extra.readUInt16LE(at + 2);
    const field = extra.subarray(at + 4, at + 4 + size);
    if (id === 0x7075 && field.length >= 5 && field[0] === 1 && field.readUInt32LE(1) === crc32(raw))
      return field.toString('utf8', 5);
    at += 4 + size;
  }
  if (utf8) return raw.toString('utf8');
  return [...raw].map((byte) => (byte < 128 ? String.fromCharCode(byte) : CP437[byte - 128])).join('');
}

/** The files of a ZIP without ZIP64, read on demand. The archive stays open for the whole run. */
export function readZip(file: string): File[] {
  const fd = openSync(file, 'r');
  const read = (at: number, size: number) => {
    const data = Buffer.allocUnsafe(size);
    for (let done = 0; done < size; ) {
      const count = readSync(fd, data, done, size - done, at + done);
      if (count === 0) throw new Error(`${file}: truncated`);
      done += count;
    }
    return data;
  };
  return listZip(read, fstatSync(fd).size, file).map((item) => ({
    path: item.path,
    read: () => readItem(read, item, file),
  }));
}

export function listZip(read: ReadAt, size: number, file: string): Item[] {
  const tail = read(Math.max(0, size - 65_557), Math.min(size, 65_557));
  const end = tail.lastIndexOf(Buffer.from('PK\x05\x06', 'latin1'));
  if (end < 0) throw new Error(`${file}: not a ZIP`);
  const count = tail.readUInt16LE(end + 10);
  const start = tail.readUInt32LE(end + 16);
  if (count === 0xffff || start === 0xffffffff) throw new Error(`${file}: ZIP64 is not supported`);
  const directory = read(start, tail.readUInt32LE(end + 12));
  const items: Item[] = [];
  for (let at = 0, i = 0; i < count; i++) {
    if (directory.readUInt32LE(at) !== 0x02014b50) throw new Error(`${file}: broken central directory`);
    const flags = directory.readUInt16LE(at + 8);
    const method = directory.readUInt16LE(at + 10);
    const crc = directory.readUInt32LE(at + 16);
    const packed = directory.readUInt32LE(at + 20);
    const plain = directory.readUInt32LE(at + 24);
    const nameSize = directory.readUInt16LE(at + 28);
    const extraSize = directory.readUInt16LE(at + 30);
    const local = directory.readUInt32LE(at + 42);
    const nameAt = at + 46;
    const raw = directory.subarray(nameAt, nameAt + nameSize);
    const path = zipName(
      raw,
      (flags & 0x800) !== 0,
      directory.subarray(nameAt + nameSize, nameAt + nameSize + extraSize),
    );
    at = nameAt + nameSize + extraSize + directory.readUInt16LE(at + 32);
    if (path.endsWith('/')) continue;
    if (flags & 1 || (method !== 0 && method !== 8)) throw new Error(`${file}: unsupported entry ${path}`);
    items.push({ path: safePath(path), at: local, size: plain, packed, method, crc });
  }
  return items;
}

export function readItem(
  read: ReadAt,
  { path, at, size, packed = 0, method, crc }: Item,
  file: string,
): Buffer {
  const head = read(at, 30);
  const body = read(at + 30 + head.readUInt16LE(26) + head.readUInt16LE(28), packed);
  const data = method === 8 ? inflateRawSync(body) : body;
  if (crc32(data) !== crc || data.length !== size) throw new Error(`${file}: damaged entry ${path}`);
  return data;
}

const deflate = promisify(deflateRaw) as (data: Uint8Array, options: { level: number }) => Promise<Buffer>;
/** 1980-01-01, so equal content gives an equal archive. */
const DOS_DATE = 0x21;

/** Write files in the given order. Entries carry a fixed date and UTF-8 names. */
export async function writeZip(
  target: string,
  paths: readonly string[],
  read: (path: string) => Buffer,
): Promise<void> {
  if (paths.length >= 0xffff) throw new Error('Too many files for a ZIP without ZIP64');
  const fd = openSync(target, 'w');
  try {
    let at = 0;
    const write = (data: Buffer) => {
      for (let done = 0; done < data.length; ) done += writeSync(fd, data, done);
      at += data.length;
      if (at > 0xffffffff) throw new Error('The pack is too large for a ZIP without ZIP64');
    };
    const directory: Buffer[] = [];
    const BATCH = 16;
    for (let i = 0; i < paths.length; i += BATCH) {
      const batch = await Promise.all(
        paths.slice(i, i + BATCH).map(async (path) => {
          const data = read(path);
          return { path, size: data.length, crc: crc32(data), packed: await deflate(data, { level: 9 }) };
        }),
      );
      for (const { path, size, crc, packed } of batch) {
        const name = Buffer.from(path, 'utf8');
        const fields = Buffer.alloc(26);
        fields.writeUInt16LE(20, 0);
        fields.writeUInt16LE(0x800, 2);
        fields.writeUInt16LE(8, 4);
        fields.writeUInt16LE(DOS_DATE, 8);
        fields.writeUInt32LE(crc, 10);
        fields.writeUInt32LE(packed.length, 14);
        fields.writeUInt32LE(size, 18);
        fields.writeUInt16LE(name.length, 22);
        const rest = Buffer.alloc(14);
        rest.writeUInt32LE(at, 10);
        directory.push(Buffer.from('PK\x01\x02\x14\x00', 'latin1'), fields, rest, name);
        write(Buffer.concat([Buffer.from('PK\x03\x04', 'latin1'), fields, name]));
        write(packed);
      }
    }
    const list = Buffer.concat(directory);
    const start = at;
    write(list);
    const end = Buffer.alloc(22);
    end.write('PK\x05\x06', 'latin1');
    end.writeUInt16LE(paths.length, 8);
    end.writeUInt16LE(paths.length, 10);
    end.writeUInt32LE(list.length, 12);
    end.writeUInt32LE(start, 16);
    write(end);
  } finally {
    closeSync(fd);
  }
}
