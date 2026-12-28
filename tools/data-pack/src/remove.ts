/** Take a file out of the pack for good. */
import { readFileSync, rmSync } from 'node:fs';
import { join, posix } from 'node:path';
import { builtPath, shadowOf } from './add.ts';
import {
  campaignFiles,
  lockObject,
  Owners,
  packPath,
  record,
  same,
  writeAll,
  writeObject,
} from './changes.ts';
import { type AssetObject, openText, resolveObject, type Step } from './objects.ts';
import { isOwn, ownName, type Sources } from './sources.ts';
import { baseName, sha256 } from './util.ts';
import { DATA, type Status, statusOf } from './workdir.ts';

export interface Removed {
  readonly files: string[];
  readonly notes: string[];
  /** Rule files that still name a removed file, with the lines. */
  readonly named: string[];
}

const covers = (take: string, path: string): boolean =>
  take.endsWith('/**') ? path.toLowerCase().startsWith(take.slice(0, -2).toLowerCase()) : same(take, path);
/** What a step takes of our own work, each as `<source>:<path>`. */
const takesOf = (step: Step): readonly string[] =>
  !('take' in step) || step.take === undefined || step.from === undefined || !isOwn(step.from)
    ? []
    : [step.take].flat().map((take) => `${step.from}:${take}`);

/** The object's steps without those that make the removed files, and the files of our own work these took. */
function without(
  root: string,
  sources: Sources,
  object: AssetObject,
  removed: ReadonlySet<string>,
): { steps: Step[]; own: Set<string> } {
  const folder = posix.dirname(object.id);
  const prefix = folder === '.' ? '' : `${folder}/`;
  const own = new Set<string>();
  const goes = (local: string) => [...removed].some((path) => same(path, prefix + local));
  const steps = object.steps.flatMap((step): Step[] => {
    if ('patch' in step) return goes(step.patch) ? [] : [step];
    if ('frames' in step) {
      if (!goes(step.frames)) return [step];
      for (const take of takesOf(step)) own.add(take);
      return [];
    }
    const { replace, ...alone } = step as Step & { replace?: boolean };
    const made = resolveObject(root, { id: object.id, steps: [alone as Step] }, sources);
    const gone = made.filter(({ path }) => removed.has(path));
    if (!gone.length) return [step];
    const all = gone.length === made.length;
    if ('run' in step) {
      if (all) {
        for (const take of takesOf(step)) if (!take.endsWith('/**')) own.add(take);
        return [];
      }
      const names = gone.map(({ path }) => path.slice(prefix.length + (step.to ?? '').length));
      if (step.pick)
        return [
          {
            ...step,
            pick: Object.fromEntries(Object.entries(step.pick).filter(([, name]) => !names.includes(name))),
          },
        ];
      return [{ ...step, except: [...(step.except ?? []), ...names] }];
    }
    const origins = gone.map(({ origin }) => origin.slice(step.from.length + 1));
    if (isOwn(step.from)) for (const { origin } of gone) own.add(origin);
    if (all) return [];
    const takes = typeof step.take === 'string' ? [step.take] : step.take;
    const { except = [], ...rest } = step;
    const files = takes.filter(
      (take) => !take.endsWith('/**') && !origins.some((origin) => same(origin, take)),
    );
    const folders = takes.filter((take) => take.endsWith('/**'));
    return [
      ...(files.length ? [{ ...rest, take: files.length === 1 ? (files[0] as string) : files }] : []),
      ...folders.map((take) => {
        const left = [
          ...except,
          ...origins.filter((origin) => covers(take, origin)).map((origin) => origin.slice(take.length - 2)),
        ];
        return { ...rest, take, ...(left.length ? { except: left } : {}) };
      }),
    ];
  });
  return { steps, own };
}

/** Rule files name a graphic or sound by its file name, with any folder before it. */
function namesIn(root: string, { built }: Status, removed: ReadonlySet<string>): string[] {
  const names = [...removed].map((path) => baseName(path).toLowerCase());
  return [...built.keys()].flatMap((path) => {
    if (!/\.(ini|cif)$/i.test(path) || /\/text\//i.test(path) || removed.has(path)) return [];
    let text: string;
    try {
      text = openText(path, readFileSync(join(root, DATA, path)), 'cp1252').text.toLowerCase();
    } catch {
      return [];
    }
    if (!names.some((name) => text.includes(name))) return [];
    const lines = text.split('\n').flatMap((line, i) => {
      const found = names.some((name) => {
        for (let at = line.indexOf(name); at >= 0; at = line.indexOf(name, at + 1))
          if (!/[\w-]/.test(line[at - 1] ?? '') && !/[\w-]/.test(line[at + name.length] ?? '')) return true;
        return false;
      });
      return found ? [i + 1] : [];
    });
    return lines.length
      ? [
          `${path}: line ${lines.slice(0, 8).join(', ')}${lines.length > 8 ? ` and ${lines.length - 8} more` : ''}`,
        ]
      : [];
  });
}

export function remove(
  root: string,
  sources: Sources,
  name: string,
  { own = false, shadow = true }: { own?: boolean; shadow?: boolean } = {},
): Removed {
  const status = statusOf(root);
  const asked = packPath(root, name);
  const path = builtPath(status, asked);
  if (!path)
    throw new Error(
      status.added.some((other) => same(other, asked))
        ? `${asked} is not from the pack; delete it from ${DATA}/ yourself`
        : `${asked} is not in the pack`,
    );
  const owners = new Owners(root, sources);
  const { object, outputs } = owners.of(path);
  const notes: string[] = [];
  const removed = new Set([path]);
  const dark = shadowOf(path);
  const its = dark && outputs.find((file) => same(file.path, dark))?.path;
  if (its && shadow) {
    removed.add(its);
    notes.push(`its shadow ${its} was removed too; --no-shadow keeps it`);
  }
  const edited = status.edited.find((file) => removed.has(file.path));
  if (edited)
    throw new Error(`${edited.path} has changes that are not saved; \`save\` or \`restore\` them first`);

  const made = without(root, sources, object, removed);
  let { steps } = made;
  const kept = outputs.filter((file) => !removed.has(file.path));
  const digestOf = (files: typeof outputs) =>
    files
      .map((file) => `${file.path} ${sha256(file.read())}`)
      .sort()
      .join('\n');
  if (digestOf(steps.length ? resolveObject(root, { id: object.id, steps }, sources) : []) !== digestOf(kept))
    throw new Error(`${object.id}: the other files would change; nothing was written`);
  const paths = new Set([...status.built.keys()].filter((other) => !removed.has(other)));
  const campaigns = campaignFiles(owners, status, [...removed], paths);

  const doomed: string[] = [];
  for (const file of made.own) {
    const users = owners.objects
      .filter(
        ({ id, steps: theirs }) =>
          id !== object.id && theirs.some((step) => takesOf(step).some((take) => covers(take, file))),
      )
      .map(({ id }) => id);
    // A folder this object takes leaves the file out now; without the file there is nothing to leave out.
    const leftOut = (step: Step) =>
      'take' in step &&
      !('run' in step) &&
      !object.steps.includes(step) &&
      takesOf(step).some((take) => take.endsWith('/**') && covers(take, file));
    if (steps.some((step) => !leftOut(step) && takesOf(step).some((take) => covers(take, file))))
      users.push(object.id);
    if (!own) notes.push(`${ownName(file)} stays; --own deletes it too`);
    else if (users.length) notes.push(`${ownName(file)} stays, ${users.slice(0, 3).join(', ')} uses it`);
    else {
      doomed.push(file);
      steps = steps.map((step) => {
        if (!leftOut(step)) return step;
        const { except, ...rest } = step as Step & { from: string; take: string; except: string[] };
        const left = except.filter((item) => !same(`${rest.from}:${rest.take.slice(0, -2)}${item}`, file));
        return { ...rest, ...(left.length ? { except: left } : {}) } as Step;
      });
      notes.push(`${ownName(file)} was deleted`);
    }
  }

  const named = namesIn(root, status, removed);
  for (const file of doomed) rmSync(sources.ownFile(file));
  const next = writeObject(root, object.id, steps, object);
  if (doomed.length) sources.reopenOwn();
  lockObject(root, object.id, steps.length ? resolveObject(root, next, sources) : []);
  for (const file of removed) rmSync(join(root, DATA, file), { force: true });
  record(
    root,
    status,
    new Map([
      ...[...removed].map((file): [string, undefined] => [file, undefined]),
      ...writeAll(root, campaigns),
    ]),
  );
  notes.unshift(
    steps.length
      ? `its steps are gone from assets/${object.id}.json`
      : `assets/${object.id}.json is gone, it made nothing else`,
  );
  return { files: [...removed], notes, named };
}
