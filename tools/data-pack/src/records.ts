/** What every object gave and what it was made from, kept in `.cache/` so that a build makes only what changed. */

import { readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { allCode, recall, store } from './cache.ts';
import { type AssetObject, type Changes, noChanges, type Output, resolveObject } from './objects.ts';
import type { Opened, Sources } from './sources.ts';
import { byText, safePath, sha256 } from './util.ts';

export interface MadeFile {
  readonly path: string;
  readonly origin: string;
  readonly changed: boolean;
  readonly madeFrom?: string;
  readonly size: number;
  readonly sha256: string;
}
/** A look into a source: the file found at a path, or all files of a folder. */
type Look = readonly [source: string, kind: 'file' | 'folder', path: string, found: string];
interface Made {
  /** Checksum of the object's steps and its patch files. */
  readonly object: string;
  readonly looks: readonly Look[];
  readonly files: readonly MadeFile[];
  readonly changes: Changes;
}
export interface Result {
  readonly files: (MadeFile & { read(): Buffer })[];
  readonly changes: Changes;
}

const objectSum = (root: string, { id, steps }: AssetObject): string =>
  sha256(
    JSON.stringify([
      steps,
      steps.map((step) =>
        'patch' in step && step.file
          ? sha256(readFileSync(join(root, 'assets', posix.dirname(id), safePath(step.file))))
          : 0,
      ),
    ]),
  );

/** What a source answers now. The found spelling counts, since results take it over. */
function answer(sources: Sources, source: string, kind: Look[1], path: string): string | undefined {
  const from = sources.open.get(source);
  if (!from) return undefined;
  if (kind === 'folder')
    return sha256(
      from
        .under(path)
        .map((entry) => `${entry.path}\0${entry.measure().sha256}\n`)
        .join(''),
    );
  const entry = from.get(path);
  return entry ? `${entry.path}\0${entry.measure().sha256}` : '';
}

/** The sources, with a note of every look into them. */
function watched(sources: Sources, looks: Map<string, Look>): Opened {
  const note = (source: string, kind: Look[1], path: string) => {
    const key = `${source}\0${kind}\0${path}`;
    if (!looks.has(key)) looks.set(key, [source, kind, path, answer(sources, source, kind, path) as string]);
  };
  return {
    known: sources.known,
    fresh: sources.fresh,
    open: {
      get: (id) => {
        const source = sources.open.get(id);
        return (
          source && {
            get: (path) => {
              note(id, 'file', path);
              return source.get(path);
            },
            under: (folder) => {
              note(id, 'folder', folder);
              return source.under(folder);
            },
          }
        );
      },
    },
  };
}

export class Records {
  private readonly root: string;
  private readonly sources: Sources;
  private readonly file: string;
  private readonly code = allCode();
  private readonly old: Record<string, Made>;
  private readonly now: Record<string, Made> = {};
  private changed = false;

  constructor(root: string, sources: Sources) {
    this.root = root;
    this.sources = sources;
    this.file = join(root, '.cache', 'objects');
    this.old = (sources.fresh ? undefined : recall<Record<string, Made>>(this.file, this.code)) ?? {};
  }

  /** The object's files: those kept if all they were made from is the same, otherwise made now. */
  resultOf(object: AssetObject): Result {
    const { id } = object;
    const sum = objectSum(this.root, object);
    const old = Object.hasOwn(this.old, id) ? this.old[id] : undefined;
    if (
      old?.object === sum &&
      old.looks.every(([source, kind, path, found]) => answer(this.sources, source, kind, path) === found)
    ) {
      this.now[id] = old;
      return {
        files: old.files.map((file) => ({ ...file, read: () => this.again(object, file) })),
        changes: old.changes,
      };
    }
    const looks = new Map<string, Look>();
    const changes = noChanges();
    const files = resolveObject(this.root, object, watched(this.sources, looks), changes).map(
      ({ path, origin, changed, madeFrom, measure, read }) => {
        const data = measure ? undefined : read();
        const { size, sha256: own } = measure
          ? measure()
          : { size: (data as Buffer).length, sha256: sha256(data as Buffer) };
        return { path, origin, changed, ...(madeFrom ? { madeFrom } : {}), size, sha256: own, read };
      },
    );
    this.now[id] = {
      object: sum,
      looks: [...looks.values()],
      files: files.map(({ read: _, ...file }) => file),
      changes,
    };
    this.changed = true;
    return { files, changes };
  }

  /** Keep the results for the next run. */
  keep(): void {
    if (
      this.changed ||
      Object.keys(this.old).sort(byText).join() !== Object.keys(this.now).sort(byText).join()
    )
      store(this.file, this.code, this.now);
  }

  private readonly remade = new Map<string, Map<string, Output>>();
  /** Make a file whose content was not kept; it must be the one on record. */
  private again(object: AssetObject, { path, sha256: sum }: MadeFile): Buffer {
    let files = this.remade.get(object.id);
    if (!files) {
      files = new Map(resolveObject(this.root, object, this.sources).map((file) => [file.path, file]));
      this.remade.set(object.id, files);
    }
    const data = files.get(path)?.read();
    if (!data || sha256(data) !== sum)
      throw new Error(`${path} is not what .cache/ says of it; run \`npm run pack -- build --full\``);
    return data;
  }
}
