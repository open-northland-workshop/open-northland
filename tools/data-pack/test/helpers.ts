/** Made-up sources for tests: temporary folders and the games' archives. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { onTestFinished } from 'vitest';

export type Files = Record<string, string | Buffer>;
export function put(root: string, files: Files) {
  for (const [path, data] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), data);
  }
}
/** A folder that lasts as long as the test that asks for it. */
export function folder(files: Files = {}): string {
  const root = mkdtempSync(join(tmpdir(), 'pack-test-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  put(root, files);
  return root;
}

/** A `.lib` archive, `flat` as in Cultures 1. */
export function lib(files: Files, flat = false): Buffer {
  const u32 = (value: number) => {
    const out = Buffer.alloc(4);
    out.writeUInt32LE(value);
    return out;
  };
  const name = (text: string) => {
    const raw = Buffer.from(text.replaceAll('/', '\\'), 'latin1');
    return Buffer.concat([flat ? u32(raw.length).subarray(0, 2) : u32(raw.length), raw]);
  };
  const list = Object.entries(files).map(([path, data]) => ({ path, data: Buffer.from(data) }));
  const head = (start: number) => {
    let at = start;
    return Buffer.concat([
      u32(1),
      ...(flat ? [] : [u32(1)]),
      u32(list.length),
      ...(flat ? [] : [name('\\'), u32(0)]),
      ...list.flatMap(({ path, data }) => {
        const place = at;
        at += data.length;
        return [name(path), u32(place), u32(data.length)];
      }),
    ]);
  };
  return Buffer.concat([head(head(0).length), ...list.map(({ data }) => data)]);
}
