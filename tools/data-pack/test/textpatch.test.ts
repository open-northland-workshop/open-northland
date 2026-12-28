import assert from 'node:assert/strict';
import { test } from 'vitest';
import { applyPatch, findQuotes, makePatch } from '../src/textpatch.ts';

const round = (a: string, b: string) => {
  const patch = makePatch(a, b);
  assert.equal(applyPatch(a, patch), b, JSON.stringify({ a, b, patch }));
  // What is written to a patch file must read back as the same operations.
  if (patch.length) assert.deepEqual(patch.join('\n').split('\n'), patch);
  return patch;
};

test('the generator picks a character, a word, a line or a changed copy', () => {
  assert.deepEqual(round('one\ngive me adwice now', 'one\ngive me advice now'), ['@ 2  char 11: v']);
  assert.deepEqual(round('size 20 big', 'size 28 big'), ['@ 1  word 2: 28']);
  assert.deepEqual(round('go to the old mill now', 'go to a new barn now'), ['@ 1  words 3-5: a new barn']);
  assert.deepEqual(round('a\nx y\nc', 'a\nQuite another sentence.\nc'), [
    '@ 2  line: Quite another sentence.',
  ]);
  assert.deepEqual(round('forbid 0 1 22\nend', 'forbid 0 1 22\nforbid 0 1 56\nend'), [
    '@ 2  copy 1',
    '    word 4: 56',
  ]);
  assert.deepEqual(round('a\nb\nc\nd', 'a\nd'), ['@ 2-3  delete']);
});

test('every operation works from hand-written text, by the numbers of the original', () => {
  const a = 'first\ngive him old advice\nlook in the wood\nold line\ndrop me\nrow 0 1 22\nend';
  const patch = [
    '@ 1  char 1: F',
    '@ 1  chars 2-3: IR',
    '@ 1  char 6 insert: !',
    '@ 2  word 2: her',
    '@ 2  word 3 delete',
    '@ 3  words 2-3: "by "',
    '@ 4  line: A new line.',
    '@ 5  insert: Added.',
    '@ 5  delete',
    '@ 7  copy 6',
    '@ 7  char 3 delete',
    '@ 8  copy 6',
    '    word 4: 56',
  ];
  assert.equal(
    applyPatch(a, patch),
    'FIRst!\ngive her  advice\nlook by  wood\nA new line.\nAdded.\nrow 0 1 22\nrow 0 1 22\nen\nrow 0 1 56',
  );
});

test('line endings, empty lines and edge spaces survive', () => {
  assert.deepEqual(round('a\r\nb\r\nc', 'a\r\nnew one\r\n\r\nb\r\nc'), [
    '@ 2  insert: new one',
    '@ 2  insert: "\\r"',
  ]);
  round('a\r\nb\r\n', 'a\nb\r\n x \r\n');
  round('', 'text');
  round('text', '');
  round('kot \u0085 pies', 'kot \u2028 "pies" \\ ');
});

test('a wrong or ambiguous patch is refused', () => {
  for (const [patch, reason] of [
    [['@ 9  delete'], /outside the file/],
    [['@ 1  word 9: x'], /outside its line/],
    [['@ 1  word 1'], /Unknown edit/],
    [['@ 1  char 1 insert'], /Unknown edit/],
    [['@ 1-2  line: x'], /range of lines/],
    [['    word 1: x'], /without a copy/],
    [['@ 1  word 1: x', '@ 1  char 2: y'], /Overlapping/],
    [['@ 1  delete', '@ 1  word 1: x'], /two ways/],
    [['@ 1 delete'], /Unknown patch line/],
    [['@ 3  copy 7'], /Copy of a line/],
  ] as const)
    assert.throws(() => applyPatch('one two\nthree', patch), reason, patch.join());
});

test('random texts come back exactly', () => {
  let seed = 7;
  const next = (n: number) => {
    seed = (seed * 48271) % 2147483647;
    return seed % n;
  };
  const parts = [
    'a',
    'ab',
    'kot',
    'pies',
    '1',
    '22',
    ' ',
    '  ',
    '\t',
    '"',
    '.',
    'ż',
    '\r',
    ':',
    '\\',
    '@',
    '💧',
    'word',
    'copy 1',
  ];
  const line = () => Array.from({ length: next(8) }, () => parts[next(parts.length)]).join('');
  for (let i = 0; i < 20_000; i++) {
    const a = Array.from({ length: 1 + next(7) }, line);
    const b = a.map((old) => (next(10) < 6 ? old : line()));
    if (next(2)) b.splice(next(b.length + 1), 0, a[next(a.length)] as string);
    if (next(2)) b.splice(next(b.length), 1);
    const end = next(2) ? '\n' : '\r\n';
    round(a.join(end), b.join(end));
  }
});

test('three original words in a row are a quote, numbers only a weak one', () => {
  const a = 'walk to the river\n1 2 3 4';
  assert.deepEqual(findQuotes(a, ['@ 1  insert: then walk to the bridge']), [
    { words: 'walk to the', weak: false },
  ]);
  assert.deepEqual(findQuotes(a, ['@ 1  insert: 2 3 4']), [{ words: '2 3 4', weak: true }]);
  assert.deepEqual(findQuotes(a, ['@ 1  word 2: near', '@ 2  copy 1', '@ 2  delete']), []);
  // Changing one line of the original never repeats the rest of it.
  assert.deepEqual(findQuotes(a, makePatch(a, 'walk to the river now\n1 2 3 5')), []);
});
