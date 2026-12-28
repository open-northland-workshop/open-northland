/** Build the pack: resolve every object, check it against the lock and write `data/` and `dist/data.zip`. */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { writeZip } from './archive.ts';
import { completeCampaign } from './campaigns.ts';
import { FOREIGN, findForeign } from './foreign.ts';
import { type Changes, loadObjects, MissingSource, noChanges } from './objects.ts';
import { findPixelQuotes } from './pixels.ts';
import { recipes } from './recipe.ts';
import { Records } from './records.ts';
import { searched } from './searches.ts';
import { isOwn, ownName, type Sources } from './sources.ts';
import { byText, sha256 } from './util.ts';
import { writeFiles } from './workdir.ts';

export interface PackedFile {
  readonly path: string;
  readonly size: number;
  readonly sha256: string;
  readonly origin: string;
  readonly changed: boolean;
  readonly madeFrom?: string;
  read(): Buffer;
}
export interface Lock {
  /**
   * Object id to the number of its files, one checksum over their paths and checksums, and the `recipe` that made them.
   */
  readonly objects: Record<string, { files: number; sha256: string; recipe: string }>;
}
export interface Plan {
  readonly files: PackedFile[];
  readonly lock: Lock;
  readonly skipped: { id: string; source: string }[];
  readonly changes: Changes;
}

/** Fill in what each `campaign.json` leaves to the build; the lock holds the file as it was written. */
function completeCampaigns(files: readonly PackedFile[]): PackedFile[] {
  const paths = new Set(files.map(({ path }) => path));
  return files.flatMap((file) => {
    const id = /^campaigns\/([^/]+)\/campaign\.json$/.exec(file.path)?.[1];
    if (!id) return [file];
    const data = completeCampaign(id, file.read(), paths);
    return data ? [{ ...file, size: data.length, sha256: sha256(data), read: () => data }] : [];
  });
}

export const digest = (files: readonly { path: string; sha256: string }[]): string =>
  sha256(
    [...files]
      .sort((a, b) => byText(a.path, b.path))
      .map((file) => `${file.path}\0${file.sha256}\n`)
      .join(''),
  );

type LockEntry = Lock['objects'][string];
export const lockEntry = (
  files: readonly { path: string; sha256: string; madeFrom?: string }[],
  recipe: string,
): LockEntry => ({
  files: files.length,
  sha256: digest(files.map(({ path, sha256, madeFrom }) => ({ path, sha256: madeFrom ?? sha256 }))),
  recipe,
});

export function plan(root: string, sources: Sources): Plan {
  const files: PackedFile[] = [];
  const objects: Lock['objects'] = {};
  const skipped: Plan['skipped'] = [];
  const changes = noChanges();
  const owner = new Map<string, string>();
  const records = new Records(root, sources);
  const recipeOf = recipes(root);
  for (const object of loadObjects(root)) {
    let mine: PackedFile[];
    try {
      const result = records.resultOf(object);
      mine = result.files;
      for (const kind of ['quotes', 'added', 'repeats', 'pixels'] as const)
        (changes[kind] as unknown[]).push(...result.changes[kind]);
    } catch (error) {
      if (!(error instanceof MissingSource)) throw error;
      skipped.push({ id: object.id, source: error.source });
      continue;
    }
    for (const { path } of mine) {
      const other = owner.get(path.toLowerCase());
      if (other) throw new Error(`${object.id} and ${other} both write ${path}`);
      owner.set(path.toLowerCase(), object.id);
    }
    objects[object.id] = lockEntry(mine, recipeOf(object));
    files.push(...mine);
  }
  records.keep();
  files.sort((a, b) => byText(a.path, b.path));
  return { files: completeCampaigns(files), lock: { objects }, skipped, changes };
}

export const lockPath = (root: string): string => join(root, 'pack.lock.json');
export const readLock = (root: string): Lock =>
  existsSync(lockPath(root)) ? (JSON.parse(readFileSync(lockPath(root), 'utf8')) as Lock) : { objects: {} };

/**
 * Objects whose result is not what the lock recorded. Skipped objects keep their record. A recipe alone counts for
 * nothing here; `scripts/check-format.ts` looks at it.
 */
export function lockChanges(old: Lock, { lock, skipped }: Plan): string[] {
  const absent = new Set(skipped.map(({ id }) => id));
  const out: string[] = [];
  for (const id of new Set([...Object.keys(old.objects), ...Object.keys(lock.objects)])) {
    if (absent.has(id)) continue;
    const before = old.objects[id]?.sha256;
    const after = lock.objects[id]?.sha256;
    if (before !== after) out.push(`${!before ? 'new' : !after ? 'removed' : 'changed'}: ${id}`);
  }
  return out.sort();
}

export function writeLock(root: string, result: Plan): void {
  const old = readLock(root).objects;
  const all: Lock['objects'] = { ...result.lock.objects };
  for (const { id } of result.skipped) if (old[id]) all[id] = old[id];
  writeEntries(root, all);
}

export function writeEntries(root: string, all: Lock['objects']): void {
  const rows = Object.keys(all)
    .sort(byText)
    .map((id) => `    ${JSON.stringify(id)}: ${JSON.stringify(all[id])}`);
  writeFileSync(lockPath(root), `{\n  "objects": {\n${rows.join(',\n')}\n  }\n}\n`);
}

/** New pixels like some original's in fewer lines of one frame may be chance. */
const QUOTED_LINES = 3;

/** Problems that keep a pack from being published: original files kept as own work, and quoting patches. */
export function findLeaks(
  sources: Sources,
  { changes: { quotes, added, repeats, pixels } }: Plan,
): { errors: string[]; warnings: string[] } {
  const errors = quotes.filter((q) => !q.weak).map((q) => `${q.file}: the patch quotes "${q.words}"`);
  const warnings = quotes.filter((q) => q.weak).map((q) => `${q.file}: the patch repeats "${q.words}"`);
  for (const { file, frame, share } of repeats)
    errors.push(
      `${file}: frame ${frame} has ${Math.round(share * 100)}% of the pixels of the frame it replaces`,
    );
  const own = new Map<string, string>();
  for (const [id, source] of sources.open) {
    if (!isOwn(id)) continue;
    for (const entry of source.entries) {
      const { size, sha256: sum } = entry.measure();
      if (size) own.set(sum, `${id}:${entry.path}`);
    }
  }
  for (const [id, source] of sources.open) {
    if (isOwn(id) || !own.size) continue;
    for (const entry of source.entries) {
      const sum = entry.measure().sha256;
      const mine = own.get(sum);
      if (mine) errors.push(`${ownName(mine)} is ${id}:${entry.path}`);
      own.delete(sum);
    }
  }
  // The text may come from a source other than the one patched, such as another language's edition.
  for (const { file, origin, words } of searched(sources, 'texts', FOREIGN, added, (items) =>
    findForeign(items, sources),
  ))
    errors.push(`${file}: the patch has "${words}" of ${origin}`);
  for (const { file, frame, origin, lines } of searched(
    sources,
    'pictures',
    /\.(bmd|pcx)$/i,
    pixels,
    (items) => findPixelQuotes(items, sources),
  ))
    (lines >= QUOTED_LINES ? errors : warnings).push(
      `${file}: frame ${frame} repeats pixels of ${origin} in ${lines} rows`,
    );
  return { errors, warnings };
}

export interface Manifest {
  readonly format: string;
  readonly version: number;
  readonly base: string;
  readonly components: { id: string; kind: string; sha256: string }[];
  readonly campaigns: string[];
  readonly files: { path: string; size: number; sha256: string }[];
}

export const manifestText = (manifest: Manifest): string => `${JSON.stringify(manifest, null, 2)}\n`;

/** The pack's inventory. A campaign without its `campaign.json` stays out, since the game refuses it. */
export function manifestOf(result: Plan): { manifest: Manifest; dropped: string[] } {
  const seen = new Set<string>();
  const ready = new Set<string>();
  for (const { path } of result.files) {
    const [top, id, rest] = path.split('/');
    if (top !== 'campaigns' || !id) continue;
    seen.add(id);
    if (rest === 'campaign.json') ready.add(id);
  }
  const files = result.files
    .filter(({ path }) => path.startsWith('base/') || ready.has(path.split('/')[1] ?? ''))
    .map(({ path, size, sha256 }) => ({ path, size, sha256 }));
  return {
    manifest: {
      format: 'open-northland-data',
      version: 9,
      base: 'base',
      components: [{ id: 'open-northland', kind: 'base', sha256: digest(files) }],
      campaigns: [...ready].sort(),
      files,
    },
    dropped: [...seen].filter((id) => !ready.has(id)).sort(),
  };
}

/** Bring `data/` to the manifest; it refuses while a file there is changed by hand. */
export function writeOut(
  root: string,
  result: Plan,
  manifest: Manifest,
  fresh = false,
): { written: number; removed: number } {
  const read = new Map(result.files.map((file) => [file.path, file.read]));
  const files = manifest.files.map(({ path, sha256: sum }) => ({
    path,
    sha256: sum,
    read: read.get(path) as () => Buffer,
  }));
  return writeFiles(root, files, manifestText(manifest), fresh);
}

export async function writePack(root: string, result: Plan, manifest: Manifest): Promise<string> {
  const target = join(root, 'dist', 'data.zip');
  mkdirSync(dirname(target), { recursive: true });
  const read = new Map(result.files.map((file) => [file.path, file.read]));
  const list = Buffer.from(manifestText(manifest));
  await writeZip(target, ['manifest.json', ...manifest.files.map(({ path }) => path)], (path) =>
    path === 'manifest.json' ? list : (read.get(path) as () => Buffer)(),
  );
  return target;
}
