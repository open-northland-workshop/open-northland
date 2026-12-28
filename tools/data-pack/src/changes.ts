/** What `save`, `add` and `remove` share: whose file it is, its patch, and writing an object with all that follows from it. */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, posix } from 'node:path';
import { readBmd } from './bmd.ts';
import {
  digest,
  type Lock,
  lockEntry,
  type Manifest,
  manifestText,
  readLock,
  writeEntries,
} from './build.ts';
import { completeCampaign } from './campaigns.ts';
import { type Encoding, encode } from './encoding.ts';
import { encodingOf, INLINE_LENGTH, INLINE_LINES, objectOf } from './generate.ts';
import {
  type AssetObject,
  isLibrary,
  isPicture,
  loadObject,
  loadObjects,
  MissingSource,
  type Output,
  openText,
  type PatchStep,
  parseObject,
  resolveObject,
  type Step,
} from './objects.ts';
import { makePagePatch, samePage } from './pages.ts';
import { makePixelPatch, sameLibrary } from './pixels.ts';
import { recipes } from './recipe.ts';
import { isOwn, type Sources } from './sources.ts';
import { findQuotes, makePatch } from './textpatch.ts';
import { baseName, byText, safePath, sha256 } from './util.ts';
import { DATA, type Known, type State, type Status, writeData, writeState } from './workdir.ts';

export const TEXT = /\.(ini|cif|inc|txt|hlt)$/i;
export const CAMPAIGN = /^campaigns\/([^/]+)\/campaign\.json$/;
export const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/** `data/base/x`, `data\base\x` or a full path, as the pack names it. */
export function packPath(root: string, name: string): string {
  const path = name.replaceAll('\\', '/');
  const full = `${join(root, DATA).replaceAll('\\', '/')}/`;
  return safePath(
    same(path.slice(0, full.length), full) ? path.slice(full.length) : path.replace(/^(\.\/)?data\//i, ''),
  );
}

interface Owned {
  readonly object: AssetObject;
  readonly outputs: Output[];
  readonly output: Output;
}
/** Finds the object that makes a file; the one the file's name suggests is tried first. */
export class Owners {
  readonly objects: AssetObject[];
  private readonly root: string;
  private readonly sources: Sources;
  constructor(root: string, sources: Sources) {
    this.root = root;
    this.sources = sources;
    this.objects = loadObjects(root);
  }
  of(path: string): Owned {
    const found = this.find(path);
    if (!found) throw new Error(`${path}: no object makes it`);
    return found;
  }
  find(path: string): Owned | undefined {
    const guess = objectOf(path).id;
    const able = this.objects.filter(({ id }) => {
      const folder = posix.dirname(id);
      return folder === '.' || path.toLowerCase().startsWith(`${folder}/`.toLowerCase());
    });
    able.sort((a, b) => Number(same(b.id, guess)) - Number(same(a.id, guess)));
    for (const object of able) {
      let outputs: Output[];
      try {
        outputs = resolveObject(this.root, object, this.sources);
      } catch (error) {
        if (error instanceof MissingSource) continue;
        throw error;
      }
      const output = outputs.find((file) => same(file.path, path));
      if (output) return { object, outputs, output };
    }
    return undefined;
  }
  /** Other objects that take the same file of the project's own work. */
  sharing(origin: string, path: string): string[] {
    const own = origin.toLowerCase();
    return this.objects
      .filter(({ id, steps }) => {
        const takes = steps
          .flatMap((step) => ('take' in step && step.from && isOwn(step.from) ? [step] : []))
          .flatMap((step) => [step.take ?? []].flat().map((take) => `${step.from}:${take}`));
        if (
          !takes.some((take) =>
            take.endsWith('/**')
              ? own.startsWith(take.slice(0, -2).toLowerCase())
              : take.toLowerCase() === own,
          )
        )
          return false;
        return resolveObject(this.root, { id, steps }, this.sources).some(
          (file) => file.origin.toLowerCase() === origin.toLowerCase() && file.path !== path,
        );
      })
      .map(({ id }) => id);
  }
}

/** The content is what the user made, however another program packed it. */
export function sameContent(path: string, a: Buffer, b: Buffer, encoding: Encoding = 'ascii'): boolean {
  if (a.equals(b)) return true;
  if (isLibrary(path)) return sameLibrary(readBmd(a), readBmd(b));
  if (isPicture(path)) return samePage(a, b);
  if (/\.cif$/i.test(path)) return openText(path, a, encoding).text === openText(path, b, encoding).text;
  return false;
}

export const outputAfter = (root: string, sources: Sources, object: AssetObject, path: string): Buffer => {
  const file = resolveObject(root, object, sources).find((item) => item.path === path);
  if (!file) throw new Error('the object no longer makes the file');
  return file.read();
};

/** The patch that turns a file into another, or nothing when only the way they are packed differs. */
export function patchStep(
  path: string,
  local: string,
  from: Buffer,
  data: Buffer,
  why?: string,
  page?: Encoding,
): PatchStep | undefined {
  const step = { patch: local, sha256: sha256(from), ...(why ? { why } : {}) };
  if (isPicture(path)) {
    const edits = isLibrary(path) ? makePixelPatch(readBmd(from), readBmd(data)) : makePagePatch(from, data);
    return edits.length ? { ...step, edits } : undefined;
  }
  if (!TEXT.test(path)) throw new Error('there is no patch for this kind of file yet');
  const plain = (file: Buffer) => encode(openText(path, file, 'cp1252').text, 'cp1252');
  const encoding =
    page ?? encodingOf(path, ...(/\.cif$/i.test(path) ? [plain(from), plain(data)] : [from, data]));
  const edits = makePatch(openText(path, from, encoding).text, openText(path, data, encoding).text);
  return edits.length ? { ...step, ...(encoding === 'ascii' ? {} : { encoding }), edits } : undefined;
}

/** What `check` will say of a text patch that repeats its original. */
export function quoteOf(path: string, from: Buffer, step: PatchStep): string | undefined {
  if (isPicture(path)) return undefined;
  const [quote] = findQuotes(openText(path, from, step.encoding ?? 'ascii').text, step.edits ?? []).filter(
    ({ weak }) => !weak,
  );
  return quote && `the patch quotes the original, which \`check\` refuses: "${quote.words}"`;
}

const patchFiles = (steps: readonly Step[]): string[] =>
  steps.flatMap((step) => ('patch' in step && step.file ? [step.file] : []));

/**
 * Write an object, a new long patch to a file beside it, and drop patch files the object no longer names.
 * An object without steps goes with all its files. Returns the object as written.
 */
export function writeObject(
  root: string,
  id: string,
  steps: readonly Step[],
  old?: AssetObject,
): AssetObject {
  const target = join(root, 'assets', `${id}.json`);
  const beside = (file: string) => join(dirname(target), safePath(file));
  const before = new Set(patchFiles(old?.steps ?? []));
  const taken = new Set(patchFiles(steps));
  const long = new Map<string, readonly string[]>();
  const short = (edits: readonly string[]) =>
    edits.length <= INLINE_LINES && edits.reduce((sum, line) => sum + line.length, 0) <= INLINE_LENGTH;
  const written = steps.map((step) => {
    if (!('patch' in step) || !step.edits || short(step.edits) || old?.steps.includes(step)) return step;
    const name = `${baseName(id)}.${step.patch.replaceAll('/', '.')}`;
    let file = `${name}.patch`;
    for (let n = 2; taken.has(file) || (existsSync(beside(file)) && !before.has(file)); n++)
      file = `${name}.${n}.patch`;
    taken.add(file);
    long.set(file, step.edits);
    const { edits: _, ...rest } = step;
    return { ...rest, file };
  });
  if (written.length) {
    parseObject(id, { steps: written });
    mkdirSync(dirname(target), { recursive: true });
    for (const [file, edits] of long) writeFileSync(beside(file), `${edits.join('\n')}\n`);
    writeFileSync(target, `${JSON.stringify({ steps: written }, null, 2)}\n`);
  } else rmSync(target);
  for (const file of before) if (!taken.has(file)) rmSync(beside(file));
  return { id, steps: written };
}

/** Record what an object makes, once its files are written. */
export function lockObject(root: string, id: string, outputs: readonly Output[]): void {
  const lock: Lock['objects'] = { ...readLock(root).objects };
  if (outputs.length)
    lock[id] = lockEntry(
      outputs.map((file) => ({
        path: file.path,
        sha256: sha256(file.read()),
        ...(file.madeFrom ? { madeFrom: file.madeFrom } : {}),
      })),
      recipes(root)(loadObject(root, id)),
    );
  else delete lock[id];
  writeEntries(root, lock);
}

/**
 * The `campaign.json` files that list other files once these paths are the pack's: the build fills in the
 * maps, films and logos that are there. Refuses what would leave a campaign out of the pack.
 */
export function campaignFiles(
  owners: Owners,
  status: Status,
  changed: readonly string[],
  paths: ReadonlySet<string>,
): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  for (const id of new Set(changed.flatMap((path) => /^campaigns\/([^/]+)\//.exec(path)?.[1] ?? []))) {
    const path = `campaigns/${id}/campaign.json`;
    if (changed.includes(path) || !paths.has(path))
      throw new Error(
        `${path} makes the campaign; without it, or for a new campaign, write the objects by hand`,
      );
    if (status.edited.some((file) => file.path === path))
      throw new Error(`${path} was changed by hand; \`restore\` it first`);
    const data = completeCampaign(id, owners.of(path).output.read(), paths);
    if (!data)
      throw new Error(
        `the campaign ${id} would be left out of the pack: it would lack its map picture or a language all its maps have`,
      );
    out.set(path, data);
  }
  return out;
}

/** Record files of `data/` as built, or as no longer of the pack. What is changed by hand or gone keeps its record. */
export function record(
  root: string,
  { built, clean }: Status,
  changes: ReadonlyMap<string, Known | undefined>,
): void {
  const state: State = new Map(
    [...built].map(([path, sum]) => [path, clean.get(path) ?? { sha256: sum, size: 0, time: -1 }]),
  );
  for (const [path, known] of changes)
    if (known) state.set(path, known);
    else state.delete(path);
  writeState(root, state);
  const file = join(root, DATA, 'manifest.json');
  if (!existsSync(file)) return;
  const manifest = JSON.parse(readFileSync(file, 'utf8')) as Manifest;
  const files = [
    ...manifest.files.filter(({ path }) => !changes.has(path)),
    ...[...changes].flatMap(([path, known]) =>
      known ? [{ path, size: known.size, sha256: known.sha256 }] : [],
    ),
  ].sort((a, b) => byText(a.path, b.path));
  const components = manifest.components.map((component) => ({ ...component, sha256: digest(files) }));
  writeFileSync(file, manifestText({ ...manifest, components, files }));
}
export const writeAll = (root: string, files: ReadonlyMap<string, Buffer>): Map<string, Known> =>
  new Map([...files].map(([path, data]) => [path, writeData(root, path, data)]));
