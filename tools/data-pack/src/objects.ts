/** Object files: `assets/<place in the pack>.json`, each a list of steps that produce its files. */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, posix } from 'node:path';
import { encoders, programs } from '../steps/index.ts';
import { readBmd, writeBmd } from './bmd.ts';
import { kept } from './cache.ts';
import { cifToText, textToCif } from './cif.ts';
import { decode, ENCODINGS, type Encoding, encode } from './encoding.ts';
import { type Added, addedBy } from './foreign.ts';
import { moveFrames, repeatedFrames } from './frames.ts';
import { applyPagePatch, spellOutPage } from './pages.ts';
import { applyPixelPatch, type PixelPatch, spellOut } from './pixels.ts';
import { isOwn, type Opened } from './sources.ts';
import { applyPatch, findQuotes } from './textpatch.ts';
import { baseName, byText, safePath, sha256 } from './util.ts';

export interface TakeStep {
  /** A file, a folder as `folder/**`, or a list of either. */
  readonly take: string | readonly string[];
  readonly from: string;
  /** Relative to the object's folder: a file name, or a folder ending in `/`. */
  readonly to?: string;
  /** Files below a taken folder to leave out, relative to it. */
  readonly except?: readonly string[];
  readonly replace?: boolean;
}
export interface PatchStep {
  /** The file of this object to change, relative to the object's folder. */
  readonly patch: string;
  /** The file's checksum just before this step. */
  readonly sha256: string;
  readonly why?: string;
  /** The text's code page when it is not ASCII. */
  readonly encoding?: Encoding;
  readonly edits?: readonly string[];
  /** The edits in a file next to the object file instead, one per line. */
  readonly file?: string;
}
export interface RunStep {
  /** A program of `steps/`, which makes files from a source file, or from files of a `folder/**`. */
  readonly run: string;
  readonly take: string;
  readonly from: string;
  /** The folder the files go to, ending in `/`; the object's own when absent. */
  readonly to?: string;
  /** What else the program is told. */
  readonly with?: unknown;
  /** Files the program makes that are left out, by the names it gives them. */
  readonly except?: readonly string[];
  /** Only these of the files it makes, each under a name of its own: `{ "hut.bmd": "hut_variant2.bmd" }`. */
  readonly pick?: Readonly<Record<string, string>>;
}
export interface FramesStep {
  /** The sprite library of this object to change, relative to the object's folder. */
  readonly frames: string;
  /** The library the new frames come from; not needed to empty slots. */
  readonly take?: string;
  readonly from?: string;
  /** `412-419 = 0-7`, `5 = 3`, `9-10 = empty`: slots of the changed library = frames of the other. */
  readonly map: readonly string[];
  readonly why?: string;
}
export type Step = TakeStep | PatchStep | RunStep | FramesStep;

export interface AssetObject {
  /** The object file's path below `assets/` without `.json`. */
  readonly id: string;
  readonly steps: readonly Step[];
}

export interface Output {
  readonly path: string;
  /** `source:path` the content starts from. */
  readonly origin: string;
  readonly changed: boolean;
  /** What the lock records in place of the content, which another system writes in other bytes. */
  readonly madeFrom?: string;
  /** Size and checksum, when they are known without reading. */
  readonly measure?: () => { readonly size: number; readonly sha256: string };
  read(): Buffer;
}

/** An object cannot be built because the user does not have a source it needs. */
export class MissingSource extends Error {
  readonly source: string;
  constructor(source: string) {
    super(`needs the source ${source}`);
    this.source = source;
  }
}

const TAKE_KEYS = ['take', 'from', 'to', 'except', 'replace'];
const PATCH_KEYS = ['patch', 'sha256', 'why', 'encoding', 'edits', 'file'];
const RUN_KEYS = ['run', 'take', 'from', 'to', 'with', 'except', 'pick'];
const FRAMES_KEYS = ['frames', 'take', 'from', 'map', 'why'];
const isText = (value: unknown): value is string => typeof value === 'string' && value !== '';
const isTexts = (value: unknown): value is string[] =>
  Array.isArray(value) && value.length > 0 && value.every(isText);

export function parseObject(id: string, value: unknown): AssetObject {
  const fail = (reason: string): never => {
    throw new Error(`${id}: ${reason}`);
  };
  const fields = (record: object, allowed: readonly string[], label: string) => {
    for (const key of Object.keys(record)) if (!allowed.includes(key)) fail(`${label}: unknown field ${key}`);
  };
  if (!value || typeof value !== 'object' || Array.isArray(value)) return fail('expected an object');
  fields(value, ['steps'], 'object');
  const steps = (value as { steps?: unknown }).steps;
  if (!Array.isArray(steps) || !steps.length) return fail('expected a list of steps');
  for (const [i, step] of steps.entries()) {
    const label = `step ${i + 1}`;
    if (!step || typeof step !== 'object') fail(`${label}: expected an object`);
    if ('run' in step) {
      fields(step, RUN_KEYS, label);
      if (!isText(step.run) || !Object.hasOwn(programs, step.run))
        fail(`${label}: unknown program ${step.run}`);
      if (!isText(step.take)) fail(`${label}: take names no file`);
      if (!isText(step.from)) fail(`${label}: from names no source`);
      if (step.to !== undefined && !(isText(step.to) && step.to.endsWith('/')))
        fail(`${label}: to must be a folder ending in /`);
      if (step.except !== undefined && !isTexts(step.except)) fail(`${label}: except names no file`);
      if (
        step.pick !== undefined &&
        !(step.pick && typeof step.pick === 'object' && isTexts(Object.entries(step.pick).flat()))
      )
        fail(`${label}: pick names no file`);
      if (step.except && step.pick) fail(`${label}: except and pick do not go together`);
    } else if ('frames' in step) {
      fields(step, FRAMES_KEYS, label);
      if (!isText(step.frames)) fail(`${label}: frames names no file`);
      if (step.take !== undefined && (!isText(step.take) || step.take.endsWith('/**')))
        fail(`${label}: take names no file`);
      if ((step.take === undefined) !== (step.from === undefined))
        fail(`${label}: take and from go together`);
      if (step.from !== undefined && !isText(step.from)) fail(`${label}: from names no source`);
      if (!isTexts(step.map)) fail(`${label}: map is empty`);
      if (step.why !== undefined && !isText(step.why)) fail(`${label}: why is empty`);
    } else if ('take' in step) {
      fields(step, TAKE_KEYS, label);
      if (!isText(step.take) && !isTexts(step.take)) fail(`${label}: take names no file`);
      if (!isText(step.from)) fail(`${label}: from names no source`);
      if (step.to !== undefined && !isText(step.to)) fail(`${label}: to is empty`);
      if (step.except !== undefined && !isTexts(step.except)) fail(`${label}: except names no file`);
      if (step.replace !== undefined && typeof step.replace !== 'boolean')
        fail(`${label}: replace is not true or false`);
      const many = typeof step.take !== 'string' || step.take.endsWith('/**');
      if (many && step.to !== undefined && !step.to.endsWith('/'))
        fail(`${label}: to must be a folder ending in /`);
      if (step.except && !(typeof step.take === 'string' && step.take.endsWith('/**')))
        fail(`${label}: except needs one folder/** in take`);
    } else if ('patch' in step) {
      fields(step, PATCH_KEYS, label);
      if (!isText(step.patch)) fail(`${label}: patch names no file`);
      if (!/^[0-9a-f]{64}$/.test(String(step.sha256))) fail(`${label}: sha256 is not a checksum`);
      if (step.why !== undefined && !isText(step.why)) fail(`${label}: why is empty`);
      if (step.encoding !== undefined && !ENCODINGS.includes(step.encoding))
        fail(`${label}: unknown encoding`);
      if ((step.edits === undefined) === (step.file === undefined))
        fail(`${label}: expected edits or file, one of them`);
      if (step.edits !== undefined && !isTexts(step.edits)) fail(`${label}: edits are empty`);
      if (step.file !== undefined && !isText(step.file)) fail(`${label}: file is empty`);
    } else fail(`${label}: expected take, run, patch or frames`);
  }
  return { id, steps: steps as Step[] };
}

export function loadObject(root: string, id: string): AssetObject {
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(join(root, 'assets', `${id}.json`), 'utf8'));
  } catch (error) {
    throw new Error(`${id}: ${(error as Error).message}`);
  }
  return parseObject(id, value);
}

export function loadObjects(root: string): AssetObject[] {
  const assets = join(root, 'assets');
  const out: AssetObject[] = [];
  const walk = (prefix: string) => {
    for (const entry of readdirSync(join(assets, prefix), { withFileTypes: true })) {
      const path = prefix + entry.name;
      if (entry.isDirectory()) walk(`${path}/`);
      else if (entry.name.endsWith('.json')) out.push(loadObject(root, path.slice(0, -5)));
    }
  };
  if (existsSync(assets)) walk('');
  return out.sort((a, b) => byText(a.id, b.id));
}

export const isLibrary = (path: string): boolean => /\.bmd$/i.test(path);
/** Patched by pixels, not as a text. */
export const isPicture = (path: string): boolean => /\.(bmd|pcx)$/i.test(path);

/** The text a patch works on, and the way back to the file. */
export function openText(
  path: string,
  data: Buffer,
  encoding: Encoding,
): { text: string; close(text: string): Buffer } {
  if (!path.toLowerCase().endsWith('.cif'))
    return { text: decode(data, encoding), close: (text) => encode(text, encoding) };
  const { text, frame } = cifToText(data);
  return { text: decode(text, encoding), close: (changed) => textToCif(encode(changed, encoding), frame) };
}

export interface Quote {
  readonly file: string;
  readonly words: string;
  readonly weak: boolean;
}
/** What the patches of a pack bring in, for the search for original content. */
export interface Changes {
  readonly quotes: Quote[];
  readonly added: Added[];
  /** The project's own frames that hold the pixels of the frame they replace. */
  readonly repeats: { readonly file: string; readonly frame: number; readonly share: number }[];
  /** Patches of sprite libraries and pages. */
  readonly pixels: PixelPatch[];
}

export const noChanges = (): Changes => ({ quotes: [], added: [], repeats: [], pixels: [] });

/** The files of one object. Nothing is read from a source until a patch or the caller needs it. */
export function resolveObject(
  root: string,
  object: AssetObject,
  sources: Opened,
  changes?: Changes,
): Output[] {
  const folder = posix.dirname(object.id);
  const files = new Map<string, Output>();
  const place = (to: string) => safePath(folder === '.' ? to : `${folder}/${to}`);
  const fail = (reason: string): never => {
    throw new Error(`${object.id}: ${reason}`);
  };
  const add = (output: Output, replace: boolean) => {
    const key = output.path.toLowerCase();
    if (files.has(key) !== replace)
      fail(
        replace
          ? `${output.path} replaces nothing`
          : `two steps write ${output.path}; the later one needs replace`,
      );
    files.set(key, output);
  };
  const sourceOf = (id: string) => {
    const source = sources.open.get(id);
    if (source) return source;
    if (sources.known.some((info) => info.id === id)) throw new MissingSource(id);
    return fail(`unknown source ${id}`);
  };
  for (const step of object.steps) {
    if ('run' in step) {
      const source = sourceOf(step.from);
      const folder = step.take.endsWith('/**') ? step.take.slice(0, -2) : undefined;
      const read = (path: string) => {
        const entry =
          folder && !path.toLowerCase().startsWith(folder.toLowerCase())
            ? undefined
            : source.get(safePath(path));
        if (!entry) throw new Error(`${step.from} has no ${path}${folder ? ` in ${step.take}` : ''}`);
        return entry.read();
      };
      const only = (from: typeof read) => {
        if (folder) throw new Error('takes one file, not a folder');
        return from(step.take);
      };
      const encoder = encoders.get(step.run);
      const program = programs[step.run] as (typeof programs)[string];
      let made: ReturnType<typeof program>;
      try {
        // A program that reads a folder is one that works long; the others take less time than a look at what is kept.
        made =
          folder || encoder
            ? kept(
                root,
                [step.run, step.from, step.take, step.with],
                read,
                (seen) => program({ only: () => only(seen), read: seen }, step.with),
                encoder,
                sources.fresh && !encoder,
              )
            : program({ only: () => only(read), read }, step.with);
      } catch (error) {
        return fail(`${step.run}: ${(error as Error).message}`);
      }
      for (const name of [...(step.except ?? []), ...Object.keys(step.pick ?? {})])
        if (!made.has(name)) fail(`${step.run} makes no ${name}`);
      for (const [name, data] of made) {
        const as = step.pick
          ? Object.hasOwn(step.pick, name)
            ? step.pick[name]
            : undefined
          : step.except?.includes(name)
            ? undefined
            : name;
        if (as === undefined) continue;
        add(
          {
            path: place((step.to ?? '') + as),
            origin: `${step.from}:${step.take}`,
            changed: true,
            ...(encoder
              ? { madeFrom: sha256(JSON.stringify([step.run, step.with, sha256(read(step.take))])) }
              : {}),
            read: () => data,
          },
          false,
        );
      }
      continue;
    }
    if ('frames' in step) {
      const path = place(step.frames);
      const before =
        files.get(path.toLowerCase()) ?? fail(`frames names ${step.frames}, which no earlier step writes`);
      const other =
        step.take && step.from
          ? (sourceOf(step.from).get(safePath(step.take)) ?? fail(`${step.from} has no ${step.take}`))
          : undefined;
      let result: Buffer;
      try {
        const old = readBmd(before.read());
        const next = moveFrames(old, other && readBmd(other.read()), step.map);
        if (step.from && isOwn(step.from))
          changes?.repeats.push(...repeatedFrames(old, next).map((frame) => ({ file: path, ...frame })));
        result = writeBmd(next);
      } catch (error) {
        return fail(`${step.frames}: ${(error as Error).message}`);
      }
      files.set(path.toLowerCase(), {
        path: before.path,
        origin: before.origin,
        changed: true,
        read: () => result,
      });
      continue;
    }
    if ('take' in step) {
      const source = sourceOf(step.from);
      const many = typeof step.take !== 'string';
      for (const take of many ? step.take : [step.take as string]) {
        const base = step.to?.endsWith('/') ? step.to : '';
        if (take.endsWith('/**')) {
          const from = safePath(take.slice(0, -3));
          const left = new Set(step.except?.map((path) => path.toLowerCase()));
          const found = source.under(from);
          if (!found.length) fail(`${step.from} has no ${take}`);
          for (const entry of found) {
            const rest = entry.path.slice(from.length + 1);
            if (left.delete(rest.toLowerCase())) continue;
            const origin = `${step.from}:${entry.path}`;
            add(
              { path: place(base + rest), origin, changed: false, measure: entry.measure, read: entry.read },
              step.replace ?? false,
            );
          }
          if (left.size) fail(`except names files ${take} does not hold: ${[...left].join(', ')}`);
          continue;
        }
        const entry = source.get(safePath(take)) ?? fail(`${step.from} has no ${take}`);
        const to = step.to && !base ? step.to : base + baseName(entry.path);
        add(
          {
            path: place(to),
            origin: `${step.from}:${entry.path}`,
            changed: false,
            measure: entry.measure,
            read: entry.read,
          },
          step.replace ?? false,
        );
      }
      continue;
    }
    const path = place(step.patch);
    const before =
      files.get(path.toLowerCase()) ?? fail(`patch names ${step.patch}, which no earlier step writes`);
    const data = before.read();
    if (sha256(data) !== step.sha256) fail(`${step.patch} is not the file the patch was made for`);
    const edits =
      step.edits ?? readPatchFile(join(root, 'assets', dirname(object.id), safePath(step.file as string)));
    let result: Buffer;
    try {
      if (isPicture(path)) {
        if (step.encoding) throw new Error('a picture has no encoding');
        const library = isLibrary(path) ? readBmd(data) : undefined;
        result = library ? writeBmd(applyPixelPatch(library, edits)) : applyPagePatch(data, edits);
        changes?.pixels.push({
          file: path,
          edits: library ? spellOut(library, edits) : spellOutPage(data, edits),
        });
        files.set(path.toLowerCase(), {
          path: before.path,
          origin: before.origin,
          changed: true,
          read: () => result,
        });
        continue;
      }
      const { text, close } = openText(path, data, step.encoding ?? 'ascii');
      const page = step.encoding ?? 'ascii';
      for (const quote of findQuotes(text, edits)) changes?.quotes.push({ file: path, ...quote });
      changes?.added.push(...addedBy(path, edits, page));
      result = close(applyPatch(text, edits));
    } catch (error) {
      return fail(`${step.patch}: ${(error as Error).message}`);
    }
    files.set(path.toLowerCase(), {
      path: before.path,
      origin: before.origin,
      changed: true,
      read: () => result,
    });
  }
  return [...files.values()];
}

export function readPatchFile(path: string): string[] {
  return readFileSync(path, 'utf8').replace(/\n$/, '').split('\n');
}
