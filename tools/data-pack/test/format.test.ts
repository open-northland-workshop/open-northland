import assert from 'node:assert/strict';
import { test } from 'vitest';
import { formatErrors } from '../scripts/check-format.ts';
import { type Files, folder } from './helpers.ts';

const SUM = 'a'.repeat(64);
const object = (...steps: object[]) => JSON.stringify({ steps });
const lock = (...ids: string[]) =>
  JSON.stringify({ objects: Object.fromEntries(ids.map((id) => [id, { files: 1, sha256: SUM }])) });
const good: Files = {
  'sources.json': JSON.stringify([{ id: 'game', title: 'Game', identify: { path: 'a.lib', sha256: SUM } }]),
  'sources/open-northland/art/Hut.bmd': 'x',
  'assets/base/rules.json': object(
    { take: 'rules.ini', from: 'game' },
    { patch: 'rules.ini', sha256: SUM, file: 'rules.more.patch' },
  ),
  'assets/base/rules.more.patch': '@ 1  delete\n',
  'assets/base/hut.json': object({ take: ['art/hut.bmd', 'art/**'], from: 'open-northland' }),
  'pack.lock.json': lock('base/rules', 'base/hut'),
};
const errorsWith = (files: Files) => formatErrors(folder({ ...good, ...files }));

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
  const cases: [Files, RegExp][] = [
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
    [{ 'pack.lock.json': lock('base/rules') }, /base\/hut is not recorded/],
    [{ 'pack.lock.json': lock('base/rules', 'base/hut', 'base/gone') }, /base\/gone has no object file/],
    [{ 'sources.json': JSON.stringify([{ id: 'game', title: 'Game' }]) }, /identify needs path and sha256/],
    [{ 'sources/open-northland/rules/lights.json': '[' }, /rules\/lights\.json: /],
  ];
  for (const [files, expected] of cases) {
    const errors = errorsWith(files);
    assert.equal(errors.length, 1, errors.join('\n'));
    assert.match(errors[0] as string, expected);
  }
});
