/** The way back: a file changed by hand in `data/` becomes a patch of its object. */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, posix } from 'node:path';
import { readBmd } from './bmd.ts';
import { completeCampaign } from './campaigns.ts';
import {
  CAMPAIGN,
  lockObject,
  Owners,
  outputAfter,
  packPath,
  patchStep,
  quoteOf,
  record,
  same,
  sameContent,
  TEXT,
  writeObject,
} from './changes.ts';
import { sameBob } from './frames.ts';
import {
  type AssetObject,
  isLibrary,
  isPicture,
  type Output,
  type PatchStep,
  resolveObject,
  type Step,
} from './objects.ts';
import { OWN, type Sources } from './sources.ts';
import { baseName, sha256 } from './util.ts';
import { DATA, statusOf, writeData } from './workdir.ts';

export interface Saved {
  readonly path: string;
  /** What became of the change, for the user. */
  readonly result: string;
  readonly notes: string[];
}

/** Libraries of the same folder that hold a changed frame as it was before. */
function variantsWith(root: string, path: string, before: Buffer, after: Buffer): string[] {
  const old = readBmd(before);
  const next = readBmd(after);
  const changed = old.bobs.flatMap((bob, i) => (bob.type && !sameBob(bob, next.bobs[i] ?? bob) ? [i] : []));
  if (!changed.length) return [];
  const folder = join(root, DATA, dirname(path));
  return readdirSync(folder)
    .filter((name) => isLibrary(name) && name !== baseName(path))
    .flatMap((name) => {
      try {
        const { first, bobs } = readBmd(readFileSync(join(folder, name)));
        const count =
          first === old.first
            ? changed.filter((i) => bobs[i] && sameBob(bobs[i], old.bobs[i] as (typeof bobs)[number])).length
            : 0;
        return count ? [`${name} (${count})`] : [];
      } catch {
        return [];
      }
    });
}

/**
 * Turn changed files into patches. Nothing is written for a file until its object, built again with the
 * new patch, gives the changed file; the object's other steps stay as they are.
 */
export function save(
  root: string,
  sources: Sources,
  names: readonly string[],
  why?: string,
): { saved: Saved[]; failed: string[] } {
  const status = statusOf(root);
  const edited = new Map(status.edited.map(({ path, sha256: sum }) => [path, sum]));
  const paths = names.length ? [...new Set(names.map((name) => packPath(root, name)))] : [...edited.keys()];
  for (const path of paths) if (!edited.has(path)) throw new Error(`${path} is not a changed file`);
  const saved: Saved[] = [];
  const failed: string[] = [];
  const owners = new Owners(root, sources);
  const done: string[] = [];
  for (const path of paths)
    try {
      saved.push(saveFile(path));
    } catch (error) {
      failed.push(`${path}: ${(error as Error).message.replace(`${path}: `, '')}`);
    }
  record(root, status, new Map(done.map((path) => [path, status.clean.get(path)])));
  return { saved, failed };

  function saveFile(path: string): Saved {
    if (CAMPAIGN.test(path))
      throw new Error(`the build completes this file; change its source in sources/${OWN}/ instead`);
    const { object, output } = owners.of(path);
    const data = readFileSync(join(root, DATA, path));
    const now = output.read();
    if (sha256(now) !== status.built.get(path))
      throw new Error(
        `${object.id} changed since the last build; keep a copy of the file, \`restore\` it and build, then make the change again`,
      );
    if (output.origin.startsWith(`${OWN}:`) && !output.changed) {
      const others = owners.sharing(output.origin, path);
      if (!others.length) {
        const own = output.origin.slice(OWN.length + 1);
        writeFileSync(join(root, 'sources', OWN, own), data);
        sources.reopenOwn();
        finish(object, path);
        return { path, result: `written to sources/${OWN}/${own}`, notes: [] };
      }
      if (!isPicture(path) && !TEXT.test(path))
        throw new Error(
          `its own file is also used by ${others.join(', ')}; give this object a file of its own`,
        );
    }
    if (!isPicture(path) && !TEXT.test(path)) throw new Error('there is no patch for this kind of file yet');

    const local = path.slice(posix.dirname(object.id).length + 1);
    const after = (steps: readonly Step[]) => outputAfter(root, sources, { ...object, steps }, path);
    // A second change of one file joins the first, unless their reasons differ or a later step builds on it.
    const last = object.steps.findLastIndex((step) => 'patch' in step && same(step.patch, local));
    const old = object.steps[last] as PatchStep | undefined;
    const lastWord = old !== undefined && after(object.steps.slice(0, last + 1)).equals(now);
    const before = lastWord ? after(object.steps.slice(0, last)) : now;
    const make = (from: Buffer, reason?: string) => patchStep(path, local, from, data, reason, old?.encoding);
    const undone = lastWord && make(before) === undefined;
    const joined =
      undone || (lastWord && (why ?? old?.why) === old?.why && (why !== undefined || old?.why === undefined));
    const step = undone ? undefined : make(joined ? before : now, why);
    const steps = joined ? object.steps.filter((_, i) => i !== last) : [...object.steps];
    if (step) steps.splice(joined ? last : steps.length, 0, step);
    else if (!joined) {
      remember(path, writeData(root, path, now));
      return { path, result: 'holds nothing new and is as the build wrote it again', notes: [] };
    }
    const made = after(steps);
    if (!sameContent(path, made, data, (step ?? old)?.encoding))
      throw new Error('its patch does not give the changed file; nothing was written');

    const notes: string[] = [];
    const quote = step && quoteOf(path, joined ? before : now, step);
    if (quote) notes.push(quote);
    if (isLibrary(path)) {
      const variants = variantsWith(root, path, now, data);
      if (variants.length)
        notes.push(
          `only this library changed; the same frames are also in ${variants.slice(0, 6).join(', ')}${variants.length > 6 ? ` and ${variants.length - 6} more` : ''}`,
        );
    }
    const next = writeObject(root, object.id, steps, object);
    owners.objects[owners.objects.findIndex(({ id }) => id === object.id)] = next;
    finish(next, path);
    return {
      path,
      result: step
        ? `${step.edits?.length} lines in assets/${object.id}.json`
        : `back to what it was; its patch is gone from assets/${object.id}.json`,
      notes,
    };
  }

  /** Bring the lock, `data/` and its manifest to the object's new result. */
  function finish(object: AssetObject, path: string) {
    const outputs = resolveObject(root, object, sources);
    lockObject(root, object.id, outputs);
    remember(path, writeData(root, path, (outputs.find((file) => file.path === path) as Output).read()));
  }
  function remember(path: string, known: ReturnType<typeof writeData>) {
    status.clean.set(path, known);
    done.push(path);
  }
}

/** Write files as their objects make them, over any change by hand. */
export function restore(root: string, sources: Sources, names: readonly string[]): string[] {
  const status = statusOf(root);
  const paths = [...new Set(names.map((name) => packPath(root, name)))];
  for (const path of paths)
    if (!status.built.has(path)) throw new Error(`${path} is no file of the last build`);
  const owners = new Owners(root, sources);
  const all = new Set(status.built.keys());
  const wanted = paths.map((path) => {
    const data = owners.of(path).output.read();
    const campaign = CAMPAIGN.exec(path)?.[1];
    const done = campaign ? completeCampaign(campaign, data, all) : data;
    if (!done) throw new Error(`${path} is no longer in the pack`);
    return { path, data: done };
  });
  for (const { path, data } of wanted) status.clean.set(path, writeData(root, path, data));
  record(root, status, new Map(paths.map((path) => [path, status.clean.get(path)])));
  return paths;
}
