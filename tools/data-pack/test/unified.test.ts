import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { test } from 'vitest';
import { unified } from '../src/unified.ts';

const lines = (...list: (string | number)[]) => list.map((line) => `${line}\n`).join('');

test('the output is what git prints', () => {
  const a = lines(1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20);
  const b = a.replace('5\n', 'five\n').replace('19\n', '19\nnew\n');
  assert.equal(
    unified('x/y.ini', a, b),
    `diff --git a/x/y.ini b/x/y.ini\n--- a/x/y.ini\n+++ b/x/y.ini\n@@ -2,7 +2,7 @@\n 2\n 3\n 4\n-5\n+five\n 6\n 7\n 8\n@@ -17,4 +17,5 @@\n 17\n 18\n 19\n+new\n 20\n`,
  );
  assert.equal(unified('x', a, a), '');
});

test('git applies it, whatever the ends of the texts', () => {
  const root = mkdtempSync(join(tmpdir(), 'unified-'));
  try {
    const long = lines(...Array.from({ length: 40 }, (_, i) => `line ${i}`));
    for (const [a, b] of [
      ['a\nb', 'a\nb\n'],
      ['a\nb\n', 'a\nb'],
      ['a\nb', 'a\nc'],
      ['x\n', 'x\ny\n'],
      ['a\r\nb\r\n', 'a\r\nc\r\n'],
      [long, long.replace('line 3\n', '').replace('line 30', 'other')],
      ['one\n', 'zero\none\n'],
    ] as const) {
      writeFileSync(join(root, 'f.txt'), a);
      writeFileSync(join(root, 'p.patch'), unified('f.txt', a, b));
      execFileSync('git', ['-c', 'core.autocrlf=false', 'apply', 'p.patch'], { cwd: root });
      assert.equal(readFileSync(join(root, 'f.txt'), 'utf8'), b);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('colours are git\u2019s and never cross a line end', () => {
  const out = unified('f', 'a\r\n', 'b\r\n', true);
  assert.ok(out.includes('\x1b[31m-a\x1b[m\r\n\x1b[32m+b\x1b[m\r\n'));
  assert.ok(out.startsWith('\x1b[1mdiff --git a/f b/f\x1b[m\n'));
  assert.equal(stripVTControlCharacters(out), unified('f', 'a\r\n', 'b\r\n'));
});
