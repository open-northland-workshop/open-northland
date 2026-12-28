/** The programs that repair ground pages, on made-up pictures. */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import { kept } from '../src/cache.ts';
import { cleanMask, toneEdge, waterEdge } from '../steps/ground-edges.ts';
import { joinedPages, PAGE } from '../steps/ground-seams.ts';
import { coloursOf, maskOf, pageOf, readPcx, round, writePcx } from '../steps/pcx.ts';
import { Random } from '../steps/random.ts';

const SIZE = PAGE * PAGE;

test('the generator draws what numpy draws from the seed 1', () => {
  const random = new Random();
  assert.deepEqual(random.choose(3000, 1500).slice(0, 6), [1626, 30, 2470, 2303, 2019, 460]);
  assert.deepEqual(random.choose(12000, 1500).slice(0, 6), [248, 8962, 2073, 7626, 10518, 9535]);
  assert.deepEqual(random.choose(700, 700).slice(0, 6), [62, 575, 451, 663, 388, 14]);
});

test('a picture survives being written and read', () => {
  const pixels = Uint8Array.from({ length: 7 * 3 }, (_, i) => (i < 12 ? 200 : i));
  const page = maskOf(7, 3, pixels);
  assert.deepEqual(readPcx(writePcx(page)), page);
  const colours = Float64Array.from([10, 20, 30, 1.5, 2.5, 300]);
  assert.deepEqual([...coloursOf(pageOf(2, 1, colours))], [10, 20, 30, 2, 2, 255]);
  assert.deepEqual([0.5, 1.5, 2.4].map(round), [0, 2, 2]);
  assert.throws(() => readPcx(Buffer.alloc(900)), /not an 8-bit picture/);
});

/** Two blocks side by side on one page's rows of cells, each of its own brightness plus some grain. */
test('joining blocks softens the step between them and keeps to their colours', () => {
  const first = [0, 1, 1, 2];
  const lines: { name: string; lines: string[] }[] = [];
  const pages = new Map(
    ['a', 'b'].map((name, n) => {
      const grain = (i: number) => (Math.imul(i + 1, 2654435761) >>> 28) + n * 40;
      return [name, Float64Array.from({ length: SIZE * 3 }, (_, i) => 60 + grain(Math.floor(i / 3)))];
    }),
  );
  for (const [bx, name] of ['a', 'b'].entries())
    for (let row = 0; row < 4; row++)
      for (let column = 0; column < 3; column++) {
        const numbered = `0${column + (first[row] as number)}`;
        const at = `${column * 64} ${row * 64}`;
        lines.push({
          name: 'GfxPattern',
          lines: [
            `EditName "x ${bx}0 ${numbered} 0${row}"`,
            'EditGroups "x" "all"',
            `GfxTexture "t\\${name}.pcx"`,
            `GfxCoordsA ${at} 0 0 0 0`,
          ],
        });
      }
  const read = (name: string) => pages.get(name) as Float64Array;
  const made = joinedPages(lines, ['x'], read);
  assert.deepEqual([...made.keys()], ['a', 'b']);
  const page = made.get('a') as Float64Array;
  assert.notDeepEqual(page, read('a'));
  assert.ok(page.every((value) => value >= 60 && value <= 115));
  assert.deepEqual(page.subarray(200 * 3, 220 * 3), read('a').subarray(200 * 3, 220 * 3)); // no block shows this
  assert.deepEqual(joinedPages(lines, ['x'], read), made);
  assert.throws(() => joinedPages(lines, ['x', 'all'], read), /shares a with an earlier/);
  assert.throws(() => joinedPages(lines.slice(1), ['x'], read), /incomplete blocks/);
});

test('a grey line in the last mask column goes, coverage that reaches it stays', () => {
  const mask = new Uint8Array(SIZE);
  for (let y = 0; y < PAGE; y++) {
    if (y >= 64 && y < 128) mask[y * PAGE + 191] = 90;
    if (y >= 192) mask.fill(100, y * PAGE + 150, y * PAGE + 192);
  }
  const clean = cleanMask(mask);
  assert.equal(clean[70 * PAGE + 191], 0);
  assert.equal(clean[200 * PAGE + 191], 100);
});

test('an edge takes the mean colour of its ground, water follows the mask', () => {
  const flat = (value: number) => new Float64Array(SIZE * 3).fill(value);
  const cover = new Uint8Array(SIZE);
  for (let y = 0; y < 64; y++) cover.fill(255, y * PAGE, y * PAGE + 64);
  const toned = toneEdge(flat(100), cover, [flat(120), flat(130)], false);
  assert.deepEqual([toned[0], toned[230 * 3]], [125, 100]);
  const { colours, mask } = waterEdge(flat(100), cover);
  assert.deepEqual([mask[0], mask[100], colours[0], colours[100 * 3]], [255, 0, 100, 72]);
});

test('what a program made is kept until a file it read changes', () => {
  const root = mkdtempSync(join(tmpdir(), 'pack-'));
  try {
    let [content, runs] = ['one', 0];
    const make = () =>
      kept(
        root,
        ['p'],
        () => Buffer.from(content),
        (read) => {
          runs++;
          return new Map([['out', Buffer.concat([read('in'), Buffer.from('!')])]]);
        },
      );
    assert.deepEqual([String(make().get('out')), String(make().get('out')), runs], ['one!', 'one!', 1]);
    content = 'two';
    assert.deepEqual([String(make().get('out')), runs], ['two!', 2]);
  } finally {
    rmSync(root, { recursive: true });
  }
});
