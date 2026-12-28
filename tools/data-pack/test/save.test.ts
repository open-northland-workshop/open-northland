/** From a changed file in `data/` back to a patch, on made-up sources. */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, test } from 'vitest';
import { type Bob, bobOf, COLOUR, EMPTY, type Library, MASK, PAIR, readBmd, writeBmd } from '../src/bmd.ts';
import { findLeaks, lockChanges, manifestOf, plan, readLock, writeLock, writeOut } from '../src/build.ts';
import { applyPagePatch, makePagePatch, samePage } from '../src/pages.ts';
import { applyPixelPatch, makePixelPatch, sameLibrary, spellOut } from '../src/pixels.ts';
import { restore, save } from '../src/save.ts';
import { openSources } from '../src/sources.ts';
import { sha256 } from '../src/util.ts';
import { statusOf } from '../src/workdir.ts';
import { readPcx, writePcx } from '../steps/pcx.ts';

const temporary: string[] = [];
afterAll(() => {
  for (const folder of temporary) rmSync(folder, { recursive: true, force: true });
});

let seed = 7;
const random = (below: number): number => {
  seed = (seed * 48271) % 0x7fffffff;
  return seed % below;
};
function picture(width: number, height: number, type = COLOUR, x = -5, y = -20): Bob {
  const size = width * height;
  const bytes = () => Uint8Array.from({ length: size }, () => random(256));
  const drawn = Uint8Array.from({ length: size }, () => (random(6) ? 1 : 0));
  return bobOf(
    { x, y, width, height, colours: bytes(), drawn, ...(type === PAIR ? { second: bytes() } : {}) },
    type,
  );
}
const library = (...bobs: Bob[]): Library => ({ first: 0, bobs });
const edit = (from: Library, frame: number, bob: Bob): Library => ({
  ...from,
  bobs: from.bobs.map((old, i) => (i === frame ? bob : old)),
});
/** The patch gives the library back, and its lines are returned. */
function round(old: Library, next: Library): string[] {
  const patch = makePixelPatch(old, next);
  assert.ok(sameLibrary(applyPixelPatch(old, patch), next), patch.join('\n'));
  return patch;
}
const moved = (bob: Bob, dx: number, dy: number): Bob => ({ ...bob, x: bob.x + dx, y: bob.y + dy });

test('a pixel patch gives only what is new and names the rest', () => {
  const [a, b, shadow, pair] = [
    picture(20, 30),
    picture(22, 28),
    picture(20, 10, MASK),
    picture(12, 12, PAIR),
  ] as [Bob, Bob, Bob, Bob];
  const old = library(a, b, shadow, pair, EMPTY);
  assert.deepEqual(round(old, old), []);
  assert.deepEqual(round(old, edit(old, 0, EMPTY)), ['@ 0  empty']);
  assert.deepEqual(round(old, edit(old, 0, moved(a, 2, -1))), ['@ 0  move 2 -1']);
  assert.deepEqual(round(old, edit(old, 4, b)), ['@ 4  copy 1']);
  assert.deepEqual(round(old, edit(old, 0, moved(b, 0, 3))), ['@ 0  copy 1', '@ 0  move 0 3']);
  const touched = applyPixelPatch(old, ['@ 0  100,5: 7 7 7 9', '@ 3  -30,-30: 4/200']);
  assert.deepEqual(round(old, touched), ['@ 0  100,5: 7*3 9', '@ 3  -30,-30: 4/200']);
  assert.equal(round(old, applyPixelPatch(old, ['@ 0  copy 1', '@ 0  0,-60: 5'])).length, 2);
  round(old, edit(old, 2, picture(18, 12, MASK)));
  round(old, edit(old, 3, picture(12, 12, PAIR)));
  round(old, edit(old, 2, picture(9, 9)));
  assert.deepEqual(round(old, { first: 0, bobs: [...old.bobs, EMPTY, EMPTY] }), ['@ 6  empty']);
  assert.throws(() => makePixelPatch(old, library(a)), /empty frames instead of removing/);
});

test('part of a frame moved by a few pixels is copied, not repeated', () => {
  const old = library(picture(30, 20));
  const next = applyPixelPatch(
    old,
    Array.from(
      { length: 10 },
      (_, y) => `@ 0  -2,${y - 18}: ${Array.from({ length: 8 }, () => 200 + random(3)).join(' ')}`,
    ),
  );
  const shifted = applyPixelPatch(
    library(next.bobs[0] as Bob),
    Array.from({ length: 10 }, (_, y) => `@ 0  1,${y - 17} copy -2,${y - 18} x8`),
  );
  const patch = spellOut(next, round(next, shifted));
  assert.ok(patch.filter((line) => line.includes(' copy ')).length >= 7, patch.join('\n'));
});

test('many changed pixels of a frame make one short line, recoloured or drawn anew', () => {
  const draw = (type: number, change: (value: number, i: number) => number) => {
    const colours = Uint8Array.from({ length: 1200 }, () => random(256));
    const drawn = new Uint8Array(1200).fill(1);
    const bob = (values: Uint8Array) =>
      bobOf(
        {
          x: -15,
          y: -30,
          width: 30,
          height: 40,
          colours: values,
          drawn,
          ...(type === PAIR ? { second: values.map((value) => 255 - value) } : {}),
        },
        type,
      );
    const patch = round(library(bob(colours)), library(bob(colours.map(change))));
    assert.equal(patch.length, 1);
    assert.match(patch[0] as string, /^@ 0 {2}\d+ pixels: /);
    return (patch[0] as string).length;
  };
  for (const type of [COLOUR, PAIR]) {
    assert.ok(draw(type, (value) => value + 32) < 200);
    assert.ok(draw(type, (_, i) => 64 + (i % 3)) < 200);
  }
});

test('packed pixels are written out to be searched, and refused when damaged', () => {
  const old = library(picture(20, 30));
  const patch = round(old, applyPixelPatch(old, ['@ 0  30,2: 1 2 3', '@ 0  30,3: 4 5 6*4', '@ 0  30,4: 7']));
  assert.equal(patch.length, 1);
  assert.deepEqual(spellOut(old, patch), ['@ 0  30,2: 1 2 3', '@ 0  30,3: 4 5 6*4', '@ 0  30,4: 7']);
  const [line] = patch as [string];
  for (const wrong of [
    line.replace('10 pixels', '11 pixels'),
    `${line.slice(0, -8)}`,
    line.replace(/: ..../, ': ////'),
    '@ 0  0 pixels: AA==',
  ])
    assert.throws(
      () => applyPixelPatch(old, [wrong]),
      /frame 0: (its packed pixels are damaged|not an edit)/,
      wrong,
    );
});

test('a wrong pixel patch is refused', () => {
  const old = library(picture(10, 10), EMPTY);
  for (const [line, reason] of [
    ['@ 0 at 1,1: 5', /not a line/],
    ['@ 0  1,1: 300', /not a pixel/],
    ['@ 0  1,1: 5/5', /not a pixel/],
    ['@ 1  1,1: 5', /needs a type or a copy/],
    ['@ 0  copy 9', /no frame 9/],
    ['@ 0  0,0 copy 90,90 x2', /nothing to copy/],
    ['@ 0  5000,0: 5', /too many/],
    ['@ 0  1,1 clear 0', /nothing to do/],
  ] as const)
    assert.throws(() => applyPixelPatch(old, [line]), reason);
});

const TEXT = 'name axe\r\nweight 20\r\nprice 5\r\nmaker smith\r\n';
const SPRITES = library(picture(20, 30), picture(22, 28), EMPTY);
function workspace(): {
  root: string;
  at: (path: string) => string;
  build: () => { written: number; removed: number };
  run: (names?: string[], why?: string) => ReturnType<typeof save>;
} {
  const root = mkdtempSync(join(tmpdir(), 'pack-save-'));
  temporary.push(root);
  const own = { 'open-northland/deer.txt': 'our deer', 'open-northland/icon.pcx': 'icon' };
  const game = {
    'game/id.txt': 'game',
    'game/man.bmd': writeBmd(SPRITES),
    'game/axe.ini': TEXT,
    'game/pic.wav': 'picture',
  };
  for (const [path, data] of Object.entries({ ...own, ...game })) {
    mkdirSync(dirname(join(root, 'sources', path)), { recursive: true });
    writeFileSync(join(root, 'sources', path), data);
  }
  writeFileSync(
    join(root, 'sources.json'),
    JSON.stringify([{ id: 'game', title: 'Game', identify: { path: 'id.txt', sha256: sha256('game') } }]),
  );
  mkdirSync(join(root, 'assets/base'), { recursive: true });
  const objects = {
    man: [
      { take: 'man.bmd', from: 'game' },
      { take: 'man.bmd', from: 'game', to: 'man_s.bmd' },
    ],
    woman: [{ take: 'man.bmd', from: 'game', to: 'woman.bmd' }],
    axe: [{ take: ['axe.ini', 'pic.wav'], from: 'game' }],
    own: [{ take: ['deer.txt', 'icon.pcx'], from: 'open-northland' }],
  };
  for (const [id, steps] of Object.entries(objects))
    writeFileSync(join(root, 'assets/base', `${id}.json`), `${JSON.stringify({ steps }, null, 2)}\n`);
  const build = () => {
    const result = plan(root, openSources(root));
    writeLock(root, result);
    return writeOut(root, result, manifestOf(result).manifest);
  };
  build();
  return {
    root,
    at: (path) => join(root, 'data/base', path),
    build,
    run: (names = [], why) => save(root, openSources(root), names, why),
  };
}
const stepsOf = (root: string, id: string) =>
  JSON.parse(readFileSync(join(root, 'assets/base', `${id}.json`), 'utf8')).steps;

test('a build stops before it writes over a file changed by hand', () => {
  const { root, at, build } = workspace();
  writeFileSync(at('axe.ini'), 'mine');
  writeFileSync(
    join(root, 'assets/base/own.json'),
    JSON.stringify({ steps: [{ take: 'deer.txt', from: 'open-northland', to: 'elk.txt' }] }),
  );
  assert.throws(build, /1 files in data\/ were changed by hand[\s\S]*base\/axe.ini/);
  assert.deepEqual(
    [readFileSync(at('axe.ini'), 'utf8'), existsSync(at('elk.txt')), existsSync(at('deer.txt'))],
    ['mine', false, true],
  );
  assert.deepEqual(restore(root, openSources(root), ['data/base/axe.ini']), ['base/axe.ini']);
  writeFileSync(at('elk.txt'), 'someone put it here');
  assert.throws(build, /base\/elk.txt/);
  rmSync(at('elk.txt'));
  rmSync(at('pic.wav'));
  assert.deepEqual(statusOf(root).missing, ['base/pic.wav']);
  assert.deepEqual(build(), { written: 2, removed: 2 });
  writeFileSync(at('new.txt'), 'x');
  assert.deepEqual(
    [statusOf(root).edited, statusOf(root).added, statusOf(root).missing],
    [[], ['base/new.txt'], []],
  );
  // Without the record of sizes and times every file is compared with the manifest.
  rmSync(join(root, 'data.state.json'));
  writeFileSync(at('axe.ini'), 'mine');
  assert.deepEqual(
    statusOf(root).edited.map(({ path }) => path),
    ['base/axe.ini'],
  );
});

test('an interrupted build leaves no file that looks changed by hand', () => {
  const { root, at, build } = workspace();
  writeFileSync(join(root, 'data.open.json'), JSON.stringify({ 'base/axe.ini': sha256('half built') }));
  writeFileSync(at('axe.ini'), 'half built');
  assert.deepEqual([statusOf(root).edited, build().written, statusOf(root).edited], [[], 1, []]);
});

test('a changed frame becomes a patch of that library alone and comes back the same', () => {
  const { root, at, build, run } = workspace();
  const edited = applyPixelPatch(SPRITES, ['@ 1  0,-10: 1 2 3']);
  writeFileSync(at('man.bmd'), writeBmd(edited));
  const { saved, failed } = run([], 'A belt.');
  assert.deepEqual(failed, []);
  assert.match(saved[0]?.notes.join() ?? '', /man_s.bmd \(1\), woman.bmd \(1\)/);
  assert.deepEqual(stepsOf(root, 'man').at(-1), {
    patch: 'man.bmd',
    sha256: sha256(writeBmd(SPRITES)),
    why: 'A belt.',
    edits: ['@ 1  0,-10: 1 2 3'],
  });
  assert.deepEqual(
    [statusOf(root).edited, lockChanges(readLock(root), plan(root, openSources(root)))],
    [[], []],
  );
  assert.deepEqual(readLock(root), plan(root, openSources(root)).lock);
  const manifest = JSON.parse(readFileSync(join(root, 'data/manifest.json'), 'utf8'));
  assert.deepEqual(manifest, manifestOf(plan(root, openSources(root))).manifest);
  rmSync(join(root, 'data'), { recursive: true });
  build();
  assert.deepEqual(readFileSync(at('man.bmd')), writeBmd(edited));
  assert.deepEqual(readFileSync(at('woman.bmd')), writeBmd(SPRITES));

  // The next change of the file goes into the same patch, and undoing all of it removes the patch.
  writeFileSync(at('man.bmd'), writeBmd(applyPixelPatch(edited, ['@ 0  empty'])));
  run([], 'A belt.');
  assert.deepEqual(stepsOf(root, 'man').at(-1).edits, ['@ 0  empty', '@ 1  0,-10: 1 2 3']);
  assert.equal(stepsOf(root, 'man').length, 3);
  writeFileSync(at('man.bmd'), writeBmd(SPRITES));
  assert.match(run().saved[0]?.result ?? '', /back to what it was/);
  assert.equal(stepsOf(root, 'man').length, 2);
});

test('a library another program packed again holds no change', () => {
  const { root, at, run } = workspace();
  const wide = {
    ...SPRITES,
    bobs: SPRITES.bobs.map((bob) => (bob.type ? { ...bob, width: bob.width + 3 } : bob)),
  };
  writeFileSync(at('man.bmd'), writeBmd(wide));
  assert.match(run().saved[0]?.result ?? '', /nothing new/);
  assert.deepEqual(
    [stepsOf(root, 'man').length, readFileSync(at('man.bmd')).equals(writeBmd(SPRITES))],
    [2, true],
  );
});

test('a long patch lies beside its object and goes with it', () => {
  const { root, at, run } = workspace();
  writeFileSync(at('man.bmd'), writeBmd(edit(SPRITES, 0, picture(80, 200))));
  assert.deepEqual(run().failed, []);
  assert.equal(stepsOf(root, 'man').at(-1).file, 'man.man.bmd.patch');
  assert.equal(readBmd(readFileSync(at('man.bmd'))).bobs.length, 3);
  writeFileSync(at('man.bmd'), writeBmd(SPRITES));
  run();
  assert.equal(existsSync(join(root, 'assets/base/man.man.bmd.patch')), false);
});

test('texts are patched, own work is changed at its source, other files are left alone', () => {
  const { root, at, build, run } = workspace();
  writeFileSync(at('axe.ini'), TEXT.replace('20', '25'));
  writeFileSync(at('deer.txt'), 'our red deer');
  writeFileSync(at('pic.wav'), 'my picture');
  const { saved, failed } = run();
  assert.deepEqual(
    [saved.map(({ path }) => path), failed],
    [['base/axe.ini', 'base/deer.txt'], ['base/pic.wav: there is no patch for this kind of file yet']],
  );
  assert.deepEqual(stepsOf(root, 'axe').at(-1).edits, ['@ 2  word 2: 25']);
  assert.equal(readFileSync(join(root, 'sources/open-northland/deer.txt'), 'utf8'), 'our red deer');
  assert.equal(readFileSync(at('pic.wav'), 'utf8'), 'my picture');
  assert.throws(build, /pic.wav/);
  assert.throws(() => run(['axe.ini']), /not a changed file/);
  restore(root, openSources(root), ['data\\base\\pic.wav']);
  assert.deepEqual(build(), { written: 0, removed: 0 });
});

test('a change waits when its object moved on since the build', () => {
  const { root, at, run } = workspace();
  writeFileSync(at('axe.ini'), TEXT.replace('20', '25'));
  const file = join(root, 'assets/base/axe.json');
  const steps = [
    ...stepsOf(root, 'axe'),
    { patch: 'axe.ini', sha256: sha256(TEXT), edits: ['@ 3  word 2: 9'] },
  ];
  writeFileSync(file, JSON.stringify({ steps }));
  assert.match(run().failed.join(), /changed since the last build/);
  assert.equal(readFileSync(at('axe.ini'), 'utf8'), TEXT.replace('20', '25'));
});

test('pixels pasted from an original are found, whichever frame they are from', () => {
  const { root, at, run } = workspace();
  const pasted = picture(20, 30);
  writeFileSync(join(root, 'sources/game/other.bmd'), writeBmd(library(pasted)));
  writeFileSync(at('man.bmd'), writeBmd(edit(SPRITES, 0, pasted)));
  assert.deepEqual(run().failed, []);
  const sources = openSources(root);
  assert.match(
    findLeaks(sources, plan(root, sources)).errors.join(),
    /base\/man.bmd: frame 0 repeats pixels of game:other.bmd/,
  );
  writeFileSync(at('man.bmd'), writeBmd(edit(SPRITES, 0, picture(20, 30))));
  assert.deepEqual(run().failed, []);
  assert.deepEqual(findLeaks(sources, plan(root, sources)).errors, []);
});

test('a page is patched by its pixels and colours', () => {
  const page = {
    width: 40,
    height: 9,
    pixels: Uint8Array.from({ length: 360 }, () => random(256)),
    palette: Uint8Array.from({ length: 768 }, () => random(256)),
  };
  const old = writePcx(page);
  const next = { ...page, pixels: Uint8Array.from(page.pixels), palette: Uint8Array.from(page.palette) };
  const value = ((page.pixels[41] as number) + 1) % 256;
  next.pixels[41] = value;
  next.palette.set([1, 2, 3], 30);
  const patch = makePagePatch(old, writePcx(next));
  assert.deepEqual(patch, ['palette 10: 1 2 3', `1,1: ${value}`]);
  assert.deepEqual(readPcx(applyPagePatch(old, patch)).pixels[41], value);
  assert.ok(samePage(applyPagePatch(old, patch), writePcx(next)));
  assert.throws(
    () => makePagePatch(old, writePcx({ ...page, width: 9, height: 40 })),
    /9 by 40 pixels instead of 40 by 9/,
  );
  assert.throws(() => applyPagePatch(old, ['39,0: 1 2']), /leaves the picture/);
  assert.throws(() => applyPagePatch(old, ['palette 256: 1 2 3']), /not a colour/);

  const { root, at, build, run } = workspace();
  writeFileSync(join(root, 'sources/game/pic.pcx'), old);
  writeFileSync(
    join(root, 'assets/base/page.json'),
    JSON.stringify({ steps: [{ take: 'pic.pcx', from: 'game' }] }),
  );
  build();
  writeFileSync(at('pic.pcx'), writePcx(next));
  assert.deepEqual(run().failed, []);
  assert.deepEqual(stepsOf(root, 'page').at(-1).edits, patch);
  assert.deepEqual(readFileSync(at('pic.pcx')), writePcx(next));
});
