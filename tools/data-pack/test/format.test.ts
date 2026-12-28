import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import { formatErrors } from '../scripts/check-format.ts';
import { parseObject } from '../src/objects.ts';
import { recipes } from '../src/recipe.ts';
import { type Files, folder, put } from './helpers.ts';

const SUM = 'a'.repeat(64);
const object = (...steps: object[]) => JSON.stringify({ steps });
const good: Files = {
  'sources.json': JSON.stringify([{ id: 'game', title: 'Game', identify: { path: 'a.lib', sha256: SUM } }]),
  'sources/open-northland/art/Hut.bmd': 'x',
  'assets/base/rules.json': object(
    { take: 'rules.ini', from: 'game' },
    { patch: 'rules.ini', sha256: SUM, file: 'rules.more.patch' },
  ),
  'assets/base/rules.more.patch': '@ 1  delete\n',
  'assets/base/hut.json': object({ take: ['art/hut.bmd', 'art/**'], from: 'open-northland' }),
};
/** The errors once `files` are changed; the lock has the right recipe of each object that can have one. */
function errorsWith(files: Files, ids = ['base/rules', 'base/hut'], entry: object = {}): string[] {
  const root = folder({ ...good, ...files });
  const recipeOf = recipes(root);
  const objects = ids.map((id) => {
    let recipe = '0'.repeat(16);
    try {
      recipe = recipeOf(
        parseObject(id, JSON.parse(readFileSync(join(root, 'assets', `${id}.json`), 'utf8'))),
      );
    } catch {
      // The object is wrong or not there, as the test wants it.
    }
    return [id, { files: 1, sha256: SUM, recipe, ...entry }];
  });
  put(root, { 'pack.lock.json': JSON.stringify({ objects: Object.fromEntries(objects) }) });
  return formatErrors(root);
}

test('a sound repository has no format errors', () => {
  assert.deepEqual(errorsWith({}), []);
});

test('own graphics lie elsewhere', () => {
  assert.deepEqual(
    errorsWith({
      'sources.json': JSON.stringify([
        { id: 'game', title: 'Game', identify: { path: 'a.lib', sha256: SUM } },
        { id: 'open-northland-assets', title: 'Art', identify: { path: 'a.txt', sha256: SUM } },
      ]),
      'assets/base/hut.json': object({ take: 'art/none.bmd', from: 'open-northland-assets' }),
    }),
    [],
  );
});

test('all format errors are told at once, not only the first', () => {
  const errors = errorsWith({ 'assets/base/hut.json': '{', 'assets/base/rules.json': object({ tkae: 'a' }) });
  assert.match(errors.join('\n'), /assets\/base\/hut\.json: /);
  assert.match(errors.join('\n'), /base\/rules: step 1: expected take, run, patch or frames/);
});

test('names that lead nowhere are format errors', () => {
  const cases: [Files, RegExp, string[]?][] = [
    [{ 'assets/base/hut.json': object({ take: 'a', from: 'gmae' }) }, /unknown source gmae/],
    [
      { 'assets/base/hut.json': object({ take: 'art/none.json', from: 'open-northland' }) },
      /open-northland has no art\/none\.json/,
    ],
    [{ 'assets/base/hut.json': object({ take: '../a', from: 'game' }) }, /Invalid path/],
    [
      { 'assets/base/hut.json': object({ patch: 'a', sha256: SUM, file: 'none.patch' }) },
      /no patch file none\.patch/,
    ],
    [{ 'assets/base/left.patch': '' }, /left\.patch: no object names this file/],
    [{}, /base\/hut is not recorded/, ['base/rules']],
    [{}, /base\/gone has no object file/, ['base/rules', 'base/hut', 'base/gone']],
    [{ 'sources.json': JSON.stringify([{ id: 'game', title: 'Game' }]) }, /identify needs path and sha256/],
    [{ 'sources/open-northland/rules/lights.json': '[' }, /rules\/lights\.json: /],
  ];
  for (const [files, expected, ids] of cases) {
    const errors = errorsWith(files, ids);
    assert.equal(errors.length, 1, errors.join('\n'));
    assert.match(errors[0] as string, expected);
  }
});

test('a recipe the lock does not have right is a format error of its object', () => {
  const recipeErrors = (recipe: unknown) => errorsWith({}, ['base/rules', 'base/hut'], { recipe });
  assert.match(
    recipeErrors('0'.repeat(16)).join('\n'),
    /base\/rules has the recipe 0{16}, but .*\n.*base\/hut has/,
  );
  assert.match(recipeErrors(undefined).join('\n'), /base\/rules needs a recipe.*\n.*base\/hut needs/);

  const root = folder({ ...good });
  const recipeOf = recipes(root);
  const entries = ['base/rules', 'base/hut'].map((id) => {
    const object = parseObject(id, JSON.parse(good[`assets/${id}.json`] as string));
    return [id, { files: 1, sha256: SUM, recipe: recipeOf(object) }];
  });
  put(root, { 'pack.lock.json': JSON.stringify({ objects: Object.fromEntries(entries) }) });
  assert.deepEqual(formatErrors(root), []);
  put(root, { 'assets/base/rules.more.patch': '@ 2  delete\n' });
  const errors = formatErrors(root);
  assert.equal(errors.length, 1);
  assert.match(errors[0] as string, /base\/rules has the recipe/);
});
