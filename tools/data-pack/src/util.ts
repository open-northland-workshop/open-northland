import { createHash } from 'node:crypto';

export const sha256 = (data: Uint8Array | string): string => createHash('sha256').update(data).digest('hex');

/** Order by UTF-16 code units, the same on every machine. */
export const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export const baseName = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

export function at<T>(list: ArrayLike<T>, index: number): T {
  const value = list[index];
  if (value === undefined) throw new RangeError(`Index ${index} outside a list of ${list.length}`);
  return value;
}

/** A relative forward-slash path without empty, `.` or `..` parts, drive letters or control characters. */
export function safePath(path: string): string {
  const bad = path
    .split('/')
    .some(
      (part) =>
        !part || part === '.' || part === '..' || /[\\:]/.test(part) || [...part].some((c) => c < ' '),
    );
  if (bad) throw new Error(`Invalid path: ${JSON.stringify(path)}`);
  return path;
}
