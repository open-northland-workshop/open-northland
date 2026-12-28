/** What a recipe depends on, and what it does not. */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'vitest';
import type { AssetObject, Step } from '../src/objects.ts';
import { programFiles, RECIPE, recipes } from '../src/recipe.ts';
import { programs } from '../steps/index.ts';
import { type Files, folder } from './helpers.ts';

const SUM = 'a'.repeat(64);
const TOOL: Files = {
  'steps/index.ts': "import { hut } from './hut.ts';\nimport { map } from './map.ts';\n",
  'steps/hut.ts':
    "import { readFileSync } from 'node:fs';\nimport type { Files } from './index.ts';\nimport {\n  type A,\n  b,\n} from './shared.ts';\n",
  'steps/map.ts': "import type { Files } from './index.ts';\nexport const map = 1;\n",
  'steps/shared.ts': "export * from '../src/deep.ts';\nimport './side.ts';\n",
  'steps/side.ts': "const late = () => import('./late.ts');\n",
  'steps/late.ts': "import './shared.ts';\n",
  'src/deep.ts': 'export const b = 1;\n',
  'src/other.ts': '',
};
const run = (name: string): Step => ({ run: name, take: 'a', from: 'game' });
const objects = {
  plain: { id: 'base/plain', steps: [{ take: 'a', from: 'game' }] },
  patched: { id: 'base/patched', steps: [{ patch: 'a', sha256: SUM, file: 'a.patch' }] },
  hut: { id: 'base/hut', steps: [run('hut')] },
  map: { id: 'base/map', steps: [run('map')] },
} satisfies Record<string, AssetObject>;
const PATCH = 'assets/base/a.patch';
const all = (tool: Files = {}, root: Files = {}) => {
  const recipeOf = recipes(
    folder({ [PATCH]: '@ 1  delete\n@ 3  delete\n', ...root }),
    folder({ ...TOOL, ...tool }),
  );
  return Object.fromEntries(Object.entries(objects).map(([name, object]) => [name, recipeOf(object)]));
};
const changed = (tool: Files, root: Files = {}) => {
  const [before, after] = [all(), all(tool, root)];
  return Object.keys(before).filter((name) => before[name] !== after[name]);
};

test('a recipe changes with the patch files and programs of the object, not with those of others', () => {
  for (const recipe of Object.values(all())) assert.match(recipe, RECIPE);
  assert.deepEqual(changed({}), []);
  assert.deepEqual(changed({}, { [PATCH]: '@ 2  delete\n' }), ['patched']);
  assert.deepEqual(changed({ 'steps/map.ts': 'export const map = 2;\n' }), ['map']);
  for (const file of ['steps/hut.ts', 'steps/shared.ts', 'steps/side.ts', 'steps/late.ts', 'src/deep.ts'])
    assert.deepEqual(changed({ [file]: `${TOOL[file]}// new\n` }), ['hut'], file);
  assert.deepEqual(changed({ 'steps/index.ts': '', 'src/other.ts': 'new' }), []);
});

test('a recipe changes with any field and the order of the steps', () => {
  const recipeOf = recipes(folder(), folder(TOOL));
  const a: Step = { take: 'a', from: 'game' };
  const b: Step = { take: 'b', from: 'game' };
  const of = (...steps: Step[]) => recipeOf({ id: 'base/x', steps });
  const seen = [
    of(a),
    of(a, b),
    of(b, a),
    of({ take: 'a', from: 'mod' }),
    of(run('hut')),
    of({ run: 'hut', take: 'a', from: 'game', with: 1 }),
  ];
  assert.equal(new Set(seen).size, seen.length);
});

test('line ends do not count, so every system gives one recipe', () => {
  const crlf = (files: Files) =>
    Object.fromEntries(
      Object.entries(files).map(([path, text]) => [path, String(text).replaceAll('\n', '\r\n')]),
    );
  assert.deepEqual(changed(crlf(TOOL), crlf({ [PATCH]: '@ 1  delete\n@ 3  delete\n' })), []);
  // The value itself, for a system that would differ in another way, such as in its paths.
  assert.deepEqual(all(), {
    plain: '4b56114a6a155f87',
    patched: 'c1c1e419ceddc1d9',
    hut: 'c52a50c7ca2cac82',
    map: 'd0a2ae4654a2cec1',
  });
});

test('every program has the file of its name, and none depends on all the others', () => {
  const tool = join(import.meta.dirname, '..');
  for (const name of Object.keys(programs))
    assert.ok(!programFiles(name, tool).includes('steps/index.ts'), name);
  assert.deepEqual(programFiles('strings-text', tool), [
    'src/cif.ts',
    'steps/sections.ts',
    'steps/strings-text.ts',
  ]);
});
