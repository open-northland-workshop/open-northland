/**
 * Write object files for a reference pack: every file found in a source becomes a `take`, every text
 * that mostly follows a source file a `take` and a `patch`. What is left has no known origin and is
 * only listed; the generator never calls a file the project's own work.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, posix } from 'node:path';
import type { Manifest } from './build.ts';
import { cifToText } from './cif.ts';
import { decode, type Encoding } from './encoding.ts';
import { addedBy, findForeign } from './foreign.ts';
import type { Entry } from './listing.ts';
import { type AssetObject, openText, type PatchStep, resolveObject, type Step } from './objects.ts';
import type { Source, Sources } from './sources.ts';
import { findQuotes, makePatch } from './textpatch.ts';
import { at, baseName, byText, sha256 } from './util.ts';

/** Patches longer than this go to a file of their own. */
export const INLINE_LINES = 100;
/** Packed pixels make few lines, but long ones. */
export const INLINE_LENGTH = 10_000;
/** A text follows a source file when more than this share of its lines stands there too. */
const FOLLOWS = 0.5;
const TEXT = /\.(ini|cif|inc|txt|hlt)$/i;
/** Folders kept as one object; elsewhere files of one name are. */
const FOLDERS = /^base\/(Data\/(text|gui|edit)|DataX|attack-alerts|extras)\/|\.wav$/;

const folderOf = (path: string): string => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '');

/** The object a pack file belongs to, and the folder in the object's own that all its files are below. */
export function objectOf(path: string): { id: string; below: string } {
  const parts = path.split('/');
  const map = path.startsWith('base/maps/community/')
    ? 4
    : parts[0] === 'campaigns'
      ? parts[2] === 'maps'
        ? 4
        : 3
      : 0;
  if (map && parts.length > map) return { id: parts.slice(0, map).join('/'), below: at(parts, map - 1) };
  const folder = folderOf(path);
  if (FOLDERS.test(path)) return { id: folder, below: baseName(folder) };
  let name = baseName(path).replace(/\.[^.]*$/, '');
  // A sprite library and its shadow: `body` and `body_s`, `body_variant5` and `body_s_variant5`.
  if (/\.bmd$/i.test(path)) name = name.replace(/_s(?=$|_variant\d+$)/, '');
  return { id: `${folder}/${name}`, below: '' };
}

interface Found {
  readonly source: Source;
  readonly entry: Entry;
}
/** Files that keep their place relative to each other: `<folder in the source>/x` is `<folder>/x`. */
interface Mapping {
  readonly source: Source;
  readonly from: string;
  readonly to: string;
}

function mappingOf(to: string, { source, entry }: Found, below: string): Mapping {
  const a = folderOf(to).split('/').filter(Boolean);
  const b = folderOf(entry.path).split('/').filter(Boolean);
  const keep = below ? 1 : 0;
  while (a.length > keep && b.length && at(a, a.length - 1) === at(b, b.length - 1)) {
    a.pop();
    b.pop();
  }
  return { source, from: b.join('/'), to: a.join('/') };
}
const isMap = (id: string): boolean => /^(base\/maps\/community|campaigns\/[^/]+\/maps)\//.test(id);
const keyOf = (m: Mapping): string => `${m.source.id}\0${m.from}\0${m.to}`;

/** The steps that take the given files of one mapping, whole folders where they are complete. */
function takeSteps(mapping: Mapping, files: ReadonlyMap<string, string>): Step[] {
  const { source, from } = mapping;
  const steps: Step[] = [];
  const folder = (dir: string) => {
    const rest = dir.slice(from.length).replace(/^\//, '');
    const to = [mapping.to, rest].filter(Boolean).join('/');
    const target = to ? { to: `${to}/` } : {};
    const prefix = dir ? `${dir.toLowerCase()}/` : '';
    const wanted = [...files].filter(([path]) => path.toLowerCase().startsWith(prefix));
    if (!wanted.length) return;
    if (dir && !source.partial && wanted.length > 1) {
      const all = source.under(dir);
      const left = all.filter(
        (entry) => files.get(entry.path) !== [to, entry.path.slice(dir.length + 1)].filter(Boolean).join('/'),
      );
      if (
        all.length - left.length === wanted.length &&
        (!left.length || (wanted.length >= 10 && left.length * 10 <= wanted.length))
      ) {
        const except = left.map((entry) => entry.path.slice(dir.length + 1));
        steps.push({ take: `${dir}/**`, from: source.id, ...target, ...(except.length ? { except } : {}) });
        return;
      }
    }
    const direct = wanted.map(([path]) => path).filter((path) => !path.slice(prefix.length).includes('/'));
    if (direct.length)
      steps.push({ take: direct.length === 1 ? at(direct, 0) : direct, from: source.id, ...target });
    const inner = new Set(
      wanted
        .map(([path]) => path)
        .filter((path) => path.slice(prefix.length).includes('/'))
        .map((path) => path.slice(0, path.indexOf('/', prefix.length))),
    );
    for (const next of [...inner].sort(byText)) folder(next);
  };
  folder(from);
  return steps;
}

export function encodingOf(path: string, ...data: Buffer[]): Encoding {
  const language = /\/(pol|rus)\//i.exec(path)?.[1]?.toLowerCase();
  const page = language === 'pol' ? 'cp1250' : language === 'rus' ? 'cp1251' : 'cp1252';
  for (const encoding of ['ascii', 'utf-8'] as const) {
    try {
      for (const part of data) decode(part, encoding);
      return encoding;
    } catch {}
  }
  return page;
}
const languageOf = (path: string): string | undefined =>
  /(?:^|\/)text\/([a-z]{3})\//i.exec(path)?.[1]?.toLowerCase();
const plainText = (path: string, data: Buffer): Buffer | undefined => {
  if (!/\.cif$/i.test(path)) return data;
  try {
    return cifToText(data).text;
  } catch {
    return undefined;
  }
};
function lineCounts(text: Buffer): Map<string, number> {
  const out = new Map<string, number>();
  for (const line of text.toString('latin1').split('\n'))
    if (line.trim()) out.set(line, (out.get(line) ?? 0) + 1);
  return out;
}

/** Fonts lie in hundreds of map folders: the namesake folder and one place per source are choice enough. */
function nearest(found: readonly Found[], own: string): readonly Found[] {
  if (found.length <= 24) return found;
  const seen = new Set<string>();
  return found.filter(({ source, entry }) => {
    if (own && entry.path.toLowerCase().includes(`/${own}/`)) return true;
    if (seen.has(source.id)) return false;
    seen.add(source.id);
    return true;
  });
}

interface NewPatch {
  readonly to: string;
  readonly step: PatchStep;
  readonly edits: string[];
}
interface Pending {
  readonly id: string;
  readonly below: string;
  readonly files: Manifest['files'];
  readonly chosen: Map<string, Found>;
  readonly patches: NewPatch[];
}

export interface Unresolved {
  readonly object: string;
  readonly path: string;
  readonly size: number;
  readonly sha256: string;
  readonly reason?: string;
}
export interface Generated {
  readonly objects: number;
  readonly taken: number;
  readonly patched: string[];
  readonly kept: string[];
  readonly unresolved: Unresolved[];
  /** Long patches, which a person should read. */
  readonly review: string[];
}

export function generate(root: string, reference: string, sources: Sources): Generated {
  const manifest = JSON.parse(readFileSync(join(reference, 'manifest.json'), 'utf8')) as Manifest;
  // Sources in the order of `sources.json`, which is the order of preference.
  const order = sources.known.map(({ id }) => sources.open.get(id)).filter((source) => source !== undefined);
  const wanted = new Set(manifest.files.map((file) => file.sha256));
  const bySum = new Map<string, Found[]>();
  const byName = new Map<string, Found[]>();
  const push = (map: Map<string, Found[]>, key: string, found: Found) => {
    const list = map.get(key);
    if (list) list.push(found);
    else map.set(key, [found]);
  };
  for (const source of order)
    for (const entry of source.entries) {
      const sum = entry.measure().sha256;
      if (wanted.has(sum)) push(bySum, sum, { source, entry });
      if (TEXT.test(entry.path)) push(byName, baseName(entry.path).toLowerCase(), { source, entry });
    }
  const texts = new Map<string, { data: Buffer; lines: Map<string, number> } | undefined>();
  const textOf = ({ source, entry }: Found) => {
    const key = `${source.id}:${entry.path}`;
    if (!texts.has(key)) {
      const data = plainText(entry.path, entry.read());
      texts.set(key, data && { data, lines: lineCounts(data) });
    }
    return texts.get(key);
  };

  const groups = new Map<string, { below: string; files: Manifest['files'] }>();
  for (const file of manifest.files) {
    const { id, below } = objectOf(file.path);
    const group = groups.get(id);
    if (group) group.files.push(file);
    else groups.set(id, { below, files: [file] });
  }
  const result: Generated = { objects: 0, taken: 0, patched: [], kept: [], unresolved: [], review: [] };
  const pending: Pending[] = [];
  let objects = 0;
  let taken = 0;
  for (const [id, { below, files }] of [...groups].sort((a, b) => byText(a[0], b[0]))) {
    const folder = posix.dirname(id);
    const local = (path: string) => path.slice(folder.length + 1);
    const own = below.toLowerCase();
    const chosen = new Map<string, Found>();
    const options = new Map<string, Map<string, { mapping: Mapping; found: Found }>>();
    const cover = new Map<string, Set<string>>();
    const mappings = new Map<string, { mapping: Mapping; rank: number }>();
    for (const file of files) {
      const to = local(file.path);
      const all = bySum.get(file.sha256) ?? [];
      const named = nearest(
        all.filter(({ entry }) => baseName(entry.path) === baseName(to)),
        own,
      );
      const mine = new Map<string, { mapping: Mapping; found: Found }>();
      for (const found of named) {
        const mapping = mappingOf(to, found, below);
        const key = keyOf(mapping);
        mine.set(key, { mapping, found });
        if (!mappings.has(key)) mappings.set(key, { mapping, rank: order.indexOf(found.source) });
        const set = cover.get(key);
        if (set) set.add(to);
        else cover.set(key, new Set([to]));
      }
      options.set(to, mine);
      // An empty file equals every other one, which says nothing about where it comes from.
      if (!named.length && all.length && file.size) chosen.set(to, at(all, 0));
    }
    // Few sources per object: always the mapping that explains the most of what is left.
    const isNamesake = (m: Mapping) => (own && baseName(m.from).toLowerCase() === own ? 0 : 1);
    while (cover.size) {
      const [key, set] = [...cover].reduce((best, next) => {
        const p = mappings.get(best[0]) as { mapping: Mapping; rank: number };
        const q = mappings.get(next[0]) as { mapping: Mapping; rank: number };
        const order =
          next[1].size - best[1].size ||
          isNamesake(p.mapping) - isNamesake(q.mapping) ||
          p.rank - q.rank ||
          byText(p.mapping.from, q.mapping.from);
        return order > 0 ? next : best;
      });
      const now = [...set];
      for (const to of now) {
        const option = options.get(to)?.get(key);
        if (!option) throw new Error(`no source of ${to} under ${key}`);
        chosen.set(to, option.found);
        for (const other of options.get(to)?.keys() ?? []) {
          const rest = cover.get(other);
          rest?.delete(to);
          if (rest && !rest.size) cover.delete(other);
        }
      }
    }
    const patches: NewPatch[] = [];
    const open: Unresolved[] = [];
    for (const file of files) {
      const to = local(file.path);
      if (chosen.has(to)) continue;
      const lost = { object: id, path: file.path, size: file.size, sha256: file.sha256 };
      const data = TEXT.test(to) ? readFileSync(join(reference, file.path)) : undefined;
      const text = data && plainText(to, data);
      if (!data || !text) {
        open.push(lost);
        continue;
      }
      const lines = lineCounts(text);
      const total = [...lines.values()].reduce((a, b) => a + b, 0);
      const places = new Set(file.path.toLowerCase().split('/'));
      let best: { share: number; found: Found } | undefined;
      // Scripts of two maps share much of their frame, so a map's text may only follow the same map.
      // A map kept under another name is known by its terrain.
      const homes = [...chosen]
        .filter(([path]) => /(^|\/)map\.dat$/i.test(path))
        .map(([path, found]) => mappingOf(path, found, below));
      const related = ({ source, entry }: Found) =>
        !isMap(id) ||
        entry.path.toLowerCase().split('/').includes(own) ||
        homes.some((home) => home.from && home.source === source && entry.path.startsWith(`${home.from}/`));
      const near = (byName.get(baseName(to).toLowerCase()) ?? [])
        .filter(related)
        // Another language is a translation. It may be the text of an edition that is not here to be compared.
        .filter(({ entry }) => languageOf(entry.path) === languageOf(file.path))
        .map((found) => ({
          found,
          near: found.entry.path
            .toLowerCase()
            .split('/')
            .filter((part) => places.has(part)).length,
        }))
        .sort((a, b) => b.near - a.near)
        .slice(0, 16);
      for (const { found } of near) {
        const base = textOf(found);
        if (!base) continue;
        let common = 0;
        for (const [line, n] of lines) common += Math.min(n, base.lines.get(line) ?? 0);
        const share = total ? common / total : 0;
        if (!best || share > best.share) best = { share, found };
      }
      if (!best || best.share <= FOLLOWS) {
        open.push(lost);
        continue;
      }
      const before = best.found.entry.read();
      const encoding = encodingOf(file.path, (textOf(best.found) as { data: Buffer }).data, text);
      const from = openText(to, before, encoding);
      const edits = makePatch(from.text, openText(to, data, encoding).text);
      const quotes = findQuotes(from.text, edits).filter((quote) => !quote.weak);
      if (quotes.length) {
        open.push({
          ...lost,
          reason: `its patch would quote ${best.found.source.id}:${best.found.entry.path}`,
        });
        continue;
      }
      chosen.set(to, best.found);
      patches.push({
        to,
        edits,
        step: { patch: to, sha256: sha256(before), ...(encoding === 'ascii' ? {} : { encoding }), edits },
      });
      if (edits.length > INLINE_LINES)
        result.review.push(
          `${file.path}: ${edits.length} lines on ${best.found.source.id}:${best.found.entry.path}`,
        );
    }
    result.unresolved.push(...open);
    pending.push({ id, below, files, chosen, patches });
  }

  // A patch must not carry text of any source, so all of them are searched at once for all patches.
  const foreign = new Map<string, string>();
  const added = pending.flatMap(({ id, patches }) =>
    patches.flatMap(({ to, edits, step }) =>
      addedBy(`${posix.dirname(id)}/${to}`, edits, step.encoding ?? 'ascii'),
    ),
  );
  for (const { file, origin } of findForeign(added, sources))
    if (!foreign.has(file)) foreign.set(file, origin);

  for (const { id, below, files, chosen, patches: all } of pending) {
    const folder = posix.dirname(id);
    const patches = all.filter(({ to }) => {
      const path = `${folder}/${to}`;
      const origin = foreign.get(path);
      if (!origin) return true;
      const { size, sha256: sum } = files.find((file) => file.path === path) as Manifest['files'][number];
      result.unresolved.push({
        object: id,
        path,
        size,
        sha256: sum,
        reason: `its patch would carry text of ${origin}`,
      });
      chosen.delete(to);
      return false;
    });
    taken += chosen.size - patches.length;
    if (!chosen.size) continue;

    const byMapping = new Map<string, { mapping: Mapping; files: Map<string, string> }>();
    const steps: Step[] = [];
    for (const [to, found] of chosen) {
      const { source, entry } = found;
      if (baseName(entry.path) !== baseName(to)) {
        steps.push({ take: entry.path, from: source.id, to });
        continue;
      }
      const mapping = mappingOf(to, found, below);
      const group = byMapping.get(keyOf(mapping));
      // One source file can serve two places only through two steps.
      if (group?.files.has(entry.path)) steps.push({ take: entry.path, from: source.id, to });
      else if (group) group.files.set(entry.path, to);
      else byMapping.set(keyOf(mapping), { mapping, files: new Map([[entry.path, to]]) });
    }
    const takes = [...byMapping.values()]
      .sort((a, b) => b.files.size - a.files.size)
      .flatMap((g) => takeSteps(g.mapping, g.files));
    takes.push(...steps.sort((a, b) => byText(JSON.stringify(a), JSON.stringify(b))));

    const target = join(root, 'assets', `${id}.json`);
    if (existsSync(target)) {
      result.kept.push(id);
      continue;
    }
    // Prove the object on the reference before it is written, with its patches still inline.
    const object: AssetObject = { id, steps: [...takes, ...patches.map(({ step }) => step)] };
    const sums = new Map(files.map((file) => [file.path, file.sha256]));
    const outputs = resolveObject(root, object, sources);
    for (const output of outputs)
      if (sums.get(output.path) !== sha256(output.read()))
        throw new Error(`${id}: ${output.path} differs from the reference`);
    if (outputs.length !== chosen.size)
      throw new Error(`${id}: ${outputs.length} files instead of ${chosen.size}`);
    mkdirSync(dirname(target), { recursive: true });
    const written = patches.map(({ to, step, edits }): Step => {
      if (edits.length <= INLINE_LINES) return step;
      const file = `${baseName(id)}.${to.replaceAll('/', '.')}.patch`;
      writeFileSync(join(dirname(target), file), `${edits.join('\n')}\n`);
      const { edits: _, ...rest } = step;
      return { ...rest, file };
    });
    writeFileSync(target, `${JSON.stringify({ steps: [...takes, ...written] }, null, 2)}\n`);
    objects++;
    result.patched.push(...patches.map(({ to }) => `${folder}/${to}`));
  }
  return { ...result, objects, taken };
}
