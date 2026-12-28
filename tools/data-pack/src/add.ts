/** New files of the pack: the project's own work, or a variant of a file that is there. */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, posix } from 'node:path';
import { readPcx } from '../steps/pcx.ts';
import { bobOf, COLOUR, readBmd } from './bmd.ts';
import {
  CAMPAIGN,
  campaignFiles,
  lockObject,
  Owners,
  packPath,
  patchStep,
  quoteOf,
  record,
  same,
  sameContent,
  TEXT,
  writeAll,
  writeObject,
} from './changes.ts';
import { cifToText } from './cif.ts';
import { findForeign } from './foreign.ts';
import { objectOf } from './generate.ts';
import {
  type AssetObject,
  isLibrary,
  isPicture,
  type PatchStep,
  readPatchFile,
  resolveObject,
  type Step,
} from './objects.ts';
import { findPixelQuotes, pixelsOf } from './pixels.ts';
import { isOwn, ownName, type Sources } from './sources.ts';
import { baseName, sha256 } from './util.ts';
import { DATA, type Status, statusOf } from './workdir.ts';

export interface Options {
  /** The user states that the file is the project's own work. */
  readonly own?: boolean;
  /** The file of the pack the new one is a variant of. */
  readonly like?: string;
  readonly why?: string;
  readonly shadow?: boolean;
}
export interface Added {
  readonly files: string[];
  readonly notes: string[];
}

/** The library with the shadow of a sprite library: `body_s` of `body`, `body_s_variant5` of `body_variant5`. */
export function shadowOf(path: string): string | undefined {
  const [, name, variant = ''] = /^(.*?)(_variant\d+)?\.bmd$/i.exec(path) ?? [];
  return name === undefined || /_s$/i.test(name) ? undefined : `${name}_s${variant}${path.slice(-4)}`;
}
/** A file of the last build, whatever the letter case it is asked for in. */
export const builtPath = ({ built }: Status, path: string): string | undefined =>
  built.has(path) ? path : [...built.keys()].find((other) => same(other, path));

/** Steps of an object that make one of its files, making another file instead. */
function stepsFor(root: string, sources: Sources, object: AssetObject, path: string, to: string): Step[] {
  const folder = posix.dirname(object.id);
  const prefix = folder === '.' ? '' : `${folder}/`;
  const local = path.slice(prefix.length);
  return object.steps.flatMap((step): Step[] => {
    if ('frames' in step) return same(step.frames, local) ? [{ ...step, frames: to }] : [];
    if ('patch' in step) {
      if (!same(step.patch, local)) return [];
      const { file, ...rest } = step;
      return [
        { ...rest, patch: to, ...(file ? { edits: readPatchFile(join(root, 'assets', folder, file)) } : {}) },
      ];
    }
    const { replace, ...alone } = step as Step & { replace?: boolean };
    const made = resolveObject(root, { id: object.id, steps: [alone as Step] }, sources).find((file) =>
      same(file.path, path),
    );
    if (!made) return [];
    if ('run' in step) {
      const name = made.path.slice(prefix.length + (step.to ?? '').length);
      const { to: _, except: __, pick, ...rest } = step;
      const real = pick ? (Object.keys(pick).find((key) => pick[key] === name) as string) : name;
      return [{ ...rest, pick: { [real]: to } }];
    }
    return [
      { take: made.origin.slice(step.from.length + 1), from: step.from, to, ...(replace ? { replace } : {}) },
    ];
  });
}

/** From this many lines of a frame, and this part of them, pixels like an original's are no chance. */
const LINES = 3;
const PART = 0.1;
/** More runs of pixels than this are searched for by samples. */
const RUNS = 300_000;

/** Why a file cannot be the project's own work: it is a file of a source, or holds pixels or text of one. */
export function notOwn(path: string, data: Buffer, sources: Sources): string | undefined {
  const sum = sha256(data);
  for (const [id, source] of sources.open)
    if (!isOwn(id))
      for (const entry of source.entries)
        if (data.length && entry.measure().sha256 === sum) return `it is ${id}:${entry.path}`;
  if (isPicture(path)) {
    const page = isLibrary(path) ? undefined : readPcx(data);
    const library = page
      ? {
          first: 0,
          bobs: [
            bobOf(
              {
                x: 0,
                y: 0,
                width: page.width,
                height: page.height,
                colours: page.pixels,
                drawn: new Uint8Array(page.pixels.length).fill(1),
              },
              COLOUR,
            ),
          ],
        }
      : readBmd(data);
    const edits = pixelsOf(library);
    const lines = new Map<number, number>();
    for (const line of edits) {
      const frame = Number(/^@ (\d+)/.exec(line)?.[1]);
      lines.set(frame, (lines.get(frame) ?? 0) + 1);
    }
    const size = library.bobs.reduce((all, bob) => all + bob.width * bob.height, 0);
    const found = findPixelQuotes([{ file: path, edits }], sources, Math.max(1, Math.ceil(size / RUNS)))
      .filter((quote) => quote.lines >= LINES && quote.lines > PART * (lines.get(quote.frame) ?? 0))
      .sort((a, b) => b.lines - a.lines);
    const [most] = found;
    if (most)
      return `${page ? 'it' : `${found.length} of its frames, such as ${most.frame},`} repeats pixels of ${most.origin}`;
  } else if (TEXT.test(path) || /\.(json|vtt|srt)$/i.test(path)) {
    const text = /\.cif$/i.test(path) ? cifToText(data).text : data;
    const [quote] = findForeign([{ file: path, text: text.toString('latin1') }], sources);
    if (quote) return `it has "${quote.words}" of ${quote.origin}`;
  }
  return undefined;
}

export function add(
  root: string,
  sources: Sources,
  name: string,
  { own = false, like, why, shadow = true }: Options,
): Added {
  const status = statusOf(root);
  const asked = packPath(root, name);
  const there = (path: string) => status.added.find((other) => same(other, path));
  const path = there(asked) ?? asked;
  if (!status.built.size) throw new Error('data/ is empty; build first');
  if (!/^(base|campaigns)\/./.test(path))
    throw new Error(`${path}: the pack keeps its files in base/ and campaigns/`);
  if (CAMPAIGN.test(path)) throw new Error(`${path} makes a campaign; write its object by hand`);
  if (builtPath(status, path))
    throw new Error(`${path} is in the pack already; edit it and \`save\` the change`);
  if (own && like)
    throw new Error('a variant of another file is not all our own work; use --own or --like, not both');
  if (!like && !there(path))
    throw new Error(
      `${path} is not in ${DATA}/; put it there first, or start from a file of the pack with --like`,
    );
  if (!like && !own)
    throw new Error(
      `${path}: say where it comes from\n` +
        '  --own           all of it is our own work; it goes to sources/open-northland/, a graphic to open-northland-assets\n' +
        '  --like <file>   it is made from a file of the pack; only the difference is kept\n' +
        '  the private source open-northland-restricted-assets, with an object written by hand, when neither is sure',
    );

  const owners = new Owners(root, sources);
  const guess = objectOf(path).id;
  const object = owners.objects.find(({ id }) => same(id, guess));
  const id = object?.id ?? guess;
  const folder = posix.dirname(id);
  const localOf = (file: string) => file.slice(folder.length + 1);
  const before = object ? resolveObject(root, object, sources) : [];
  const notes: string[] = object ? [`added to the object that is there, assets/${id}.json`] : [];
  const steps: Step[] = [...(object?.steps ?? [])];
  const files = [path];
  let written: string | undefined;
  const home = sources.ownFor(path);
  const origin = `${home}:${path}`;

  if (like) {
    const pattern = builtPath(status, packPath(root, like));
    if (!pattern) throw new Error(`${packPath(root, like)} is not in the pack`);
    if (CAMPAIGN.test(pattern)) throw new Error(`${pattern} makes a campaign; write its object by hand`);
    const kind = posix.extname(pattern).toLowerCase();
    if (posix.extname(path).toLowerCase() !== kind)
      throw new Error(`${path} must be a ${kind} file like ${pattern}`);
    const pairs: [to: string, from: string][] = [[path, pattern]];
    const from = shadowOf(pattern);
    const to = shadowOf(path);
    const dark = from && to && shadow ? builtPath(status, from) : undefined;
    if (dark && to) {
      const taken = builtPath(status, to);
      if (taken) notes.push(`its shadow ${taken} is in the pack already and stays as it is`);
      else {
        const target = there(to) ?? to;
        pairs.push([target, dark]);
        files.push(target);
        notes.push(`its shadow ${target} was added too, like ${dark}; --no-shadow leaves it out`);
      }
    }
    for (const [target, model] of pairs) {
      if (status.edited.some((file) => file.path === model))
        throw new Error(`${model} has changes that are not saved; \`save\` or \`restore\` them first`);
      const owned = owners.of(model);
      const base = owned.output.read();
      const local = localOf(target);
      const copied = stepsFor(root, sources, owned.object, owned.output.path, local);
      steps.push(...copied);
      if (!there(target)) continue;
      const data = readFileSync(join(root, DATA, target));
      if (data.equals(base)) continue;
      const page = copied.findLast((step): step is PatchStep => 'patch' in step)?.encoding;
      const step = patchStep(target, local, base, data, why, page);
      if (!step) continue;
      steps.push(step);
      const quote = quoteOf(target, base, step);
      if (quote) notes.push(quote);
      const result = resolveObject(root, { id, steps }, sources).find((file) => file.path === target);
      if (!result || !sameContent(target, result.read(), data, step.encoding))
        throw new Error(`${target}: its patch does not give the file; nothing was written`);
      notes.push(`${target} differs from ${model}; lines in its patch: ${step.edits?.length}`);
    }
    if (why && !steps.some((step) => 'patch' in step && step.why === why))
      notes.push('there is no difference yet for --why to explain; give it with `save`');
  } else {
    const data = readFileSync(join(root, DATA, path));
    written = sources.ownFile(origin);
    if (existsSync(written)) throw new Error(`${ownName(origin)} is there already`);
    const reason = notOwn(path, data, sources);
    if (reason)
      throw new Error(`${path} is not all our own work: ${reason}; use --like, or a private source`);
    const local = localOf(path);
    steps.push({
      take: path,
      from: home,
      ...(local.includes('/') ? { to: `${posix.dirname(local)}/` } : {}),
    });
    if (why) notes.push('a file of our own has no patch to hold the reason; give it in the commit');
    const dark = shadowOf(path);
    const waiting = dark && there(dark);
    if (waiting) notes.push(`its shadow ${waiting} waits for an \`add\` of its own`);
  }

  const campaigns = campaignFiles(owners, status, files, new Set([...status.built.keys(), ...files]));
  let done = false;
  try {
    if (written) {
      mkdirSync(dirname(written), { recursive: true });
      writeFileSync(written, readFileSync(join(root, DATA, path)));
    }
    if (written) sources.reopenOwn();
    const outputs = resolveObject(root, { id, steps }, sources);
    const made = new Map(outputs.map((file) => [file.path, file.read()]));
    if (outputs.length !== before.length + files.length || files.some((file) => !made.has(file)))
      throw new Error(`${path}: the object would not make just the new files`);
    writeObject(root, id, steps, object);
    done = true;
    lockObject(root, id, outputs);
    record(
      root,
      status,
      writeAll(
        root,
        new Map([...files.map((file): [string, Buffer] => [file, made.get(file) as Buffer]), ...campaigns]),
      ),
    );
  } catch (error) {
    if (written && !done) rmSync(written, { force: true });
    throw error;
  }
  if (written) notes.unshift(`kept in ${ownName(origin)}`);
  return { files, notes: [`made by assets/${folder}/${baseName(id)}.json`, ...notes] };
}
