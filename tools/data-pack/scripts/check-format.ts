/** `npm run check:data-pack`: the JSON files of `data-pack/` and what they name in it. Needs no game, mod or build. */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, posix, resolve } from 'node:path';
import { type AssetObject, parseObject } from '../src/objects.ts';
import { RECIPE, recipes } from '../src/recipe.ts';
import { OWN } from '../src/sources.ts';
import { safePath } from '../src/util.ts';

const SUM = /^[0-9a-f]{64}$/;
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === 'string' && value !== '';

/** Paths of the files below a folder, relative to it. */
function filesBelow(folder: string): string[] {
  if (!existsSync(folder)) return [];
  return readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) =>
      join(entry.parentPath, entry.name)
        .slice(folder.length + 1)
        .replaceAll('\\', '/'),
    )
    .sort();
}

/** Every problem found, each with the file it is in. */
export function formatErrors(root: string): string[] {
  const errors: string[] = [];
  const attempt = <T>(label: string, work: () => T): T | undefined => {
    try {
      return work();
    } catch (error) {
      errors.push(`${label}: ${(error as Error).message}`);
      return undefined;
    }
  };
  const json = (path: string): unknown =>
    attempt(path, () => JSON.parse(readFileSync(join(root, path), 'utf8')));

  const known = new Set([OWN]);
  const sources = json('sources.json');
  if (sources !== undefined && !Array.isArray(sources)) errors.push('sources.json: expected a list');
  for (const [i, source] of (Array.isArray(sources) ? sources : []).entries()) {
    const label = `sources.json: source ${i + 1}`;
    if (!isRecord(source) || !isText(source.id) || !isText(source.title)) {
      errors.push(`${label}: expected id and title`);
      continue;
    }
    if (known.has(source.id)) errors.push(`${label}: the id ${source.id} is taken`);
    known.add(source.id);
    const { identify } = source;
    if (!isRecord(identify) || !isText(identify.path) || !SUM.test(String(identify.sha256)))
      errors.push(`${label}: identify needs path and sha256`);
    else attempt(label, () => safePath(identify.path as string));
  }

  const own = filesBelow(join(root, 'sources', OWN));
  for (const path of own) if (/\.json$/i.test(path)) json(`sources/${OWN}/${path}`);
  const ownKeys = own.map((path) => path.toLowerCase());
  const ownFiles = new Set(ownKeys);
  const inOwn = (path: string) =>
    path.endsWith('/**')
      ? ownKeys.some((file) => file.startsWith(path.slice(0, -2).toLowerCase()))
      : ownFiles.has(path.toLowerCase());

  const assets = filesBelow(join(root, 'assets'));
  const ids = new Set<string>();
  /** Files beside the object files that no step has named yet. */
  const unused = new Set(assets.filter((path) => !path.endsWith('.json')));
  const patchFiles = new Set(unused);
  const recipeOf = recipes(root);
  /** Of the objects without an error of their own. */
  const made = new Map<string, string | undefined>();
  const checkSteps = (label: string, { id, steps }: AssetObject) => {
    for (const [i, step] of steps.entries()) {
      const where = `${label}: step ${i + 1}`;
      if ('patch' in step) {
        const { file } = step;
        if (file === undefined) continue;
        const path = attempt(where, () => posix.join(posix.dirname(id), safePath(file)));
        if (path === undefined) continue;
        if (!patchFiles.has(path)) errors.push(`${where}: no patch file ${file}`);
        unused.delete(path);
        continue;
      }
      if (step.from === undefined) continue;
      if (!known.has(step.from)) errors.push(`${where}: unknown source ${step.from}`);
      for (const take of typeof step.take === 'string' ? [step.take] : (step.take ?? [])) {
        const path = attempt(where, () => safePath(take));
        if (path !== undefined && step.from === OWN && !inOwn(path))
          errors.push(`${where}: ${OWN} has no ${take}`);
      }
    }
  };
  for (const path of assets) {
    if (!path.endsWith('.json')) continue;
    const id = path.slice(0, -5);
    ids.add(id);
    const label = `assets/${path}`;
    const value = json(label);
    if (value === undefined) continue;
    const object = attempt('assets', () => parseObject(id, value));
    if (!object) continue;
    const before = errors.length;
    checkSteps(label, object);
    if (errors.length === before)
      made.set(
        id,
        attempt(label, () => recipeOf(object)),
      );
  }
  for (const path of unused) errors.push(`assets/${path}: no object names this file`);

  const lock = json('pack.lock.json');
  if (lock === undefined) return errors;
  if (!isRecord(lock) || !isRecord(lock.objects)) return [...errors, 'pack.lock.json: expected objects'];
  for (const [id, entry] of Object.entries(lock.objects)) {
    if (!ids.has(id)) errors.push(`pack.lock.json: ${id} has no object file`);
    if (!isRecord(entry) || !Number.isInteger(entry.files) || !SUM.test(String(entry.sha256))) {
      errors.push(`pack.lock.json: ${id} needs files and sha256`);
      continue;
    }
    const recipe = made.get(id);
    if (recipe === undefined || entry.recipe === recipe) continue;
    errors.push(
      `pack.lock.json: ${id} ${RECIPE.test(String(entry.recipe)) ? `has the recipe ${entry.recipe}, but the repository gives ${recipe}` : 'needs a recipe'}; run \`npm run pack -- lock\``,
    );
  }
  for (const id of ids)
    if (!Object.hasOwn(lock.objects, id)) errors.push(`pack.lock.json: ${id} is not recorded`);
  return errors;
}

if (import.meta.main) {
  const errors = formatErrors(resolve(import.meta.dirname, '../../../data-pack'));
  for (const error of errors) console.error(error);
  console.log(errors.length ? `${errors.length} errors` : 'data pack: the format is right');
  if (errors.length) process.exitCode = 1;
}
