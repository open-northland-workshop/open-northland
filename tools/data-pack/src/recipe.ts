/** The recipe of an object: a short checksum of all this repository tells about how to make it. */
import { readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import type { AssetObject } from './objects.ts';
import { byText, safePath, sha256 } from './util.ts';

const TOOL = join(import.meta.dirname, '..');
export const RECIPE = /^[0-9a-f]{16}$/;

/** The checksum of a text file, the same whether Git wrote it with LF or CRLF. */
const textSum = (path: string): string => sha256(readFileSync(path, 'latin1').replaceAll('\r\n', '\n'));

/**
 * What a file of code imports by a relative path. Not `import type`: it is gone when the code runs, and by it every
 * program names `index.ts`, which imports all the others.
 */
function importsOf(code: string): string[] {
  const found = code.matchAll(
    /^(?:import|export)\s+(?!type\b)(?:[^;'"]*?\bfrom\s+)?['"](\.[^'"]+)['"]|\bimport\(\s*['"](\.[^'"]+)['"]/gm,
  );
  return [...found].map(([, fixed, late]) => (fixed ?? late) as string);
}

/** The files of a program a `run` step names: the one of its name in `steps/`, and all that it imports. */
export function programFiles(name: string, tool = TOOL): string[] {
  const files = new Set([`steps/${name}.ts`]);
  for (const file of files)
    for (const path of importsOf(readFileSync(join(tool, file), 'utf8')))
      files.add(posix.join(posix.dirname(file), path));
  return [...files].sort(byText);
}

/**
 * Gives the recipes of the objects below `root`. They need no source and are the same on every system: they hold the
 * steps, the patch files and the programs the steps name, but neither the files taken nor the rest of this tool.
 */
export function recipes(root: string, tool = TOOL): (object: AssetObject) => string {
  const sums = new Map<string, string>();
  const programSum = (name: string): string => {
    let sum = sums.get(name);
    if (sum === undefined) {
      sum = sha256(JSON.stringify(programFiles(name, tool).map((file) => [file, textSum(join(tool, file))])));
      sums.set(name, sum);
    }
    return sum;
  };
  return ({ id, steps }) => {
    const patches = steps.flatMap((step) =>
      'patch' in step && step.file !== undefined
        ? [textSum(join(root, 'assets', posix.dirname(id), safePath(step.file)))]
        : [],
    );
    const names = new Set(steps.flatMap((step) => ('run' in step ? [step.run] : [])));
    const used = [...names].sort(byText).map((name) => [name, programSum(name)]);
    return sha256(JSON.stringify([steps, patches, used])).slice(0, 16);
  };
}
