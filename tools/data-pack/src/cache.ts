/** What is kept in `.cache/` between runs, such as what slow programs made until their code, options or a file they read changes. */
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { deserialize, serialize } from 'node:v8';
import { byText, sha256 } from './util.ts';

type Made = ReadonlyMap<string, Buffer>;
interface Kept {
  readonly inputs: ReadonlyMap<string, string>;
  readonly made: ReadonlyMap<string, Uint8Array>;
}

/** The checksum of files of this tool's code, and of the Node that runs them. */
export const codeOf = (files: readonly string[]): string =>
  sha256(
    [
      process.version,
      process.platform,
      process.arch,
      ...files.map((path) => sha256(readFileSync(join(import.meta.dirname, '..', path)))),
    ].join(),
  );

/** What `store` wrote under the same key; nothing if the file is missing, damaged or of another key. */
export function recall<T>(file: string, key: string): T | undefined {
  try {
    const data = readFileSync(file);
    const body = data.subarray(65);
    if (data.toString('latin1', 0, 64) !== sha256(body)) return undefined;
    const { key: own, value } = JSON.parse(body.toString('utf8')) as { key: string; value: T };
    return own === key ? value : undefined;
  } catch {
    return undefined;
  }
}
/** A failure to write costs only time later. */
export function store(file: string, key: string, value: unknown): void {
  const body = JSON.stringify({ key, value });
  const temporary = `${file}.${process.pid}`;
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(temporary, `${sha256(body)}\n${body}`);
    renameSync(temporary, file);
  } catch {
    rmSync(temporary, { force: true });
  }
}

let code: string | undefined;
/** The checksum of all code of this tool and of what it runs on. */
export const allCode = (): string =>
  (code ??= codeOf([
    ...['src', 'steps']
      .flatMap((folder) =>
        readdirSync(join(import.meta.dirname, '..', folder)).map((name) => `${folder}/${name}`),
      )
      .sort(byText),
    'package.json',
  ]));

/**
 * The files `make` gives for what it reads with `read`, made again only when something about them changed.
 * `own` names the one file of code that counts, for a program too slow to run again after every other change. With
 * `fresh` nothing kept is used.
 */
export function kept(
  root: string,
  id: unknown,
  read: (path: string) => Buffer,
  make: (read: (path: string) => Buffer) => Made,
  own?: string,
  fresh = false,
): Made {
  const folder = join(root, '.cache');
  const file = join(
    folder,
    sha256(
      JSON.stringify([own ? sha256(readFileSync(join(import.meta.dirname, '..', own))) : allCode(), id]),
    ),
  );
  if (!fresh)
    try {
      const { inputs, made } = deserialize(readFileSync(file)) as Kept;
      if ([...inputs].every(([path, sum]) => sha256(read(path)) === sum))
        return new Map([...made].map(([name, data]) => [name, Buffer.from(data)]));
    } catch {
      // Nothing usable is kept, so it is made below.
    }
  const inputs = new Map<string, string>();
  const made = make((path) => {
    const data = read(path);
    inputs.set(path, sha256(data));
    return data;
  });
  mkdirSync(folder, { recursive: true });
  writeFileSync(`${file}.${process.pid}`, serialize({ inputs, made } satisfies Kept));
  renameSync(`${file}.${process.pid}`, file);
  return made;
}
