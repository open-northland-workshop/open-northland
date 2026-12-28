/** The built folder `data/`: what the last build wrote there, and what was changed by hand since. */
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { sha256 } from './util.ts';

export const DATA = 'data';
const MANIFEST = 'manifest.json';
/** What the last build or save left: a file with the same size and time is not read again. */
const STATE = 'data.state.json';
/** What a build is about to write. It stays only when the build was interrupted. */
const OPEN = 'data.open.json';
const JUNK = /(^|\/)(thumbs\.db|desktop\.ini|\.ds_store)$/i;

export interface Known {
  readonly sha256: string;
  readonly size: number;
  readonly time: number;
}
export type State = Map<string, Known>;
export interface Edited {
  readonly path: string;
  readonly sha256: string;
}
export interface Status {
  /** Files as the last build wrote them. */
  readonly clean: State;
  readonly edited: Edited[];
  /** Files the last build wrote that are gone. */
  readonly missing: string[];
  /** Files no build wrote. */
  readonly added: string[];
  /** What the last build wrote, for every file. */
  readonly built: ReadonlyMap<string, string>;
}

const readJson = <T>(file: string): T => JSON.parse(readFileSync(file, 'utf8')) as T;

function readState(root: string): State {
  const file = join(root, STATE);
  if (existsSync(file))
    return new Map(
      Object.entries(readJson<Record<string, [string, number, number]>>(file)).map(
        ([path, [sum, size, time]]) => [path, { sha256: sum, size, time }],
      ),
    );
  // Without it the manifest still tells what a build wrote, and every file is read once.
  const manifest = join(root, DATA, MANIFEST);
  if (!existsSync(manifest)) return new Map();
  const { files } = readJson<{ files: { path: string; size: number; sha256: string }[] }>(manifest);
  return new Map(files.map(({ path, size, sha256: sum }) => [path, { sha256: sum, size, time: -1 }]));
}
export const writeState = (root: string, state: State): void =>
  writeFileSync(
    join(root, STATE),
    JSON.stringify(
      Object.fromEntries([...state].map(([path, { sha256: sum, size, time }]) => [path, [sum, size, time]])),
    ),
  );

/** With `fresh` every file is read, whatever its size and time say. */
export function statusOf(root: string, fresh = false): Status {
  const state = readState(root);
  const openFile = join(root, OPEN);
  const open = existsSync(openFile) ? readJson<Record<string, string>>(openFile) : {};
  const present = new Set<string>();
  const added: string[] = [];
  const walk = (prefix: string) => {
    for (const entry of readdirSync(join(root, DATA, prefix), { withFileTypes: true })) {
      const path = prefix + entry.name;
      if (entry.isDirectory()) walk(`${path}/`);
      else if (path === MANIFEST || JUNK.test(path)) continue;
      else if (state.has(path) || Object.hasOwn(open, path)) present.add(path);
      else added.push(path);
    }
  };
  if (existsSync(join(root, DATA))) walk('');
  const clean: State = new Map();
  const edited: Edited[] = [];
  for (const path of present) {
    const known = state.get(path);
    const file = join(root, DATA, path);
    const { size, mtimeMs: time } = statSync(file);
    if (!fresh && known && known.size === size && known.time === time) {
      clean.set(path, known);
      continue;
    }
    const sum = sha256(readFileSync(file));
    if (sum === known?.sha256 || sum === open[path]) clean.set(path, { sha256: sum, size, time });
    else edited.push({ path, sha256: sum });
  }
  return {
    clean,
    edited,
    missing: [...state.keys()].filter((path) => !present.has(path)),
    added,
    built: new Map([...state].map(([path, known]) => [path, known.sha256])),
  };
}

export interface Wanted {
  readonly path: string;
  readonly sha256: string;
  read(): Buffer;
}

/** Write a file whole or not at all, so that an interrupted build leaves none that looks edited. */
export function writeData(root: string, path: string, data: Buffer): Known {
  const target = join(root, DATA, path);
  const temporary = join(root, `${DATA}.tmp`);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(temporary, data);
  renameSync(temporary, target);
  return { sha256: sha256(data), size: data.length, time: statSync(target).mtimeMs };
}

/**
 * Bring `data/` to the wanted files: write what differs and remove what an earlier build wrote and this
 * one does not. A file changed by hand is never touched; it stops the build before anything is written.
 */
export function writeFiles(
  root: string,
  files: readonly Wanted[],
  manifest: string,
  fresh = false,
): { written: number; removed: number } {
  const { clean, edited, added } = statusOf(root, fresh);
  const wanted = new Map(files.map((file) => [file.path, file.sha256]));
  const changed = new Map(edited.map(({ path, sha256: sum }) => [path, sum]));
  for (const path of added)
    if (wanted.has(path)) changed.set(path, sha256(readFileSync(join(root, DATA, path))));
  const blocked = [...changed].filter(([path, sum]) => wanted.get(path) !== sum).map(([path]) => path);
  if (blocked.length)
    throw new Error(
      `${blocked.length} files in ${DATA}/ were changed by hand; \`save\` keeps a change, \`restore <file>\` drops it:\n` +
        blocked
          .slice(0, 12)
          .map((path) => `  ${path}`)
          .join('\n') +
        (blocked.length > 12 ? `\n  ... and ${blocked.length - 12} more` : ''),
    );
  writeFileSync(join(root, OPEN), JSON.stringify(Object.fromEntries(wanted)));
  const list = join(root, DATA, MANIFEST);
  rmSync(list, { force: true });
  const state: State = new Map();
  let written = 0;
  for (const { path, sha256: sum, read } of files) {
    const known = clean.get(path);
    if (known?.sha256 === sum) state.set(path, known);
    else if (changed.get(path) === sum) {
      const { size, mtimeMs: time } = statSync(join(root, DATA, path));
      state.set(path, { sha256: sum, size, time });
    } else {
      state.set(path, writeData(root, path, read()));
      written++;
    }
  }
  const old = [...clean.keys()].filter((path) => !wanted.has(path));
  for (const path of old) rmSync(join(root, DATA, path), { force: true });
  mkdirSync(join(root, DATA), { recursive: true });
  writeFileSync(list, manifest);
  writeState(root, state);
  rmSync(join(root, OPEN));
  return { written, removed: old.length };
}
