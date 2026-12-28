/** New files of the pack, and files taken out of it, on made-up sources. */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, test } from 'vitest';
import { add, type Options, shadowOf } from '../src/add.ts';
import { type Bob, bobOf, COLOUR, type Library, MASK, writeBmd } from '../src/bmd.ts';
import { findLeaks, lockChanges, manifestOf, plan, readLock, writeLock, writeOut } from '../src/build.ts';
import { parseObject } from '../src/objects.ts';
import { applyPixelPatch } from '../src/pixels.ts';
import { remove } from '../src/remove.ts';
import { save } from '../src/save.ts';
import { openSources } from '../src/sources.ts';
import { sha256 } from '../src/util.ts';
import { statusOf } from '../src/workdir.ts';

const temporary: string[] = [];
afterAll(() => {
  for (const folder of temporary) rmSync(folder, { recursive: true, force: true });
});
let seed = 11;
const random = (below: number): number => {
  seed = (seed * 48271) % 0x7fffffff;
  return seed % below;
};
const picture = (width: number, height: number, type = COLOUR): Bob =>
  bobOf(
    {
      x: -5,
      y: -20,
      width,
      height,
      colours: Uint8Array.from({ length: width * height }, () => random(256)),
      drawn: new Uint8Array(width * height).fill(1),
    },
    type,
  );
const library = (...bobs: Bob[]): Library => ({ first: 0, bobs });
const BODY = library(picture(20, 30), picture(22, 28));
const SHADOW = library(picture(20, 9, MASK), picture(22, 8, MASK));

function workspace() {
  const root = mkdtempSync(join(tmpdir(), 'pack-add-'));
  temporary.push(root);
  const put = (path: string, data: string | Buffer) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), data);
  };
  const files = {
    'game/id.txt': 'game',
    'game/man.bmd': writeBmd(BODY),
    'game/man_s.bmd': writeBmd(SHADOW),
    'game/story.txt': 'the old king went home alone across the frozen river\n',
    'game/set/a.ini': 'a 1\n',
    'game/set/b.ini': 'b 1\n',
    'game/set/c.wav': 'sound',
    'open-northland/deer.txt': 'our deer',
    'open-northland/herd/one.txt': 'one',
    'open-northland/herd/two.txt': 'two',
  };
  for (const [path, data] of Object.entries(files)) put(`sources/${path}`, data);
  put(
    'sources.json',
    JSON.stringify([{ id: 'game', title: 'Game', identify: { path: 'id.txt', sha256: sha256('game') } }]),
  );
  const objects = {
    'bobs/man': [
      { take: ['man.bmd', 'man_s.bmd'], from: 'game' },
      { patch: 'man.bmd', sha256: sha256(writeBmd(BODY)), why: 'A belt.', edits: ['@ 1  0,-10: 1 2 3'] },
    ],
    'rules/set': [{ take: 'set/**', from: 'game', to: 'set/' }],
    'rules/look': [
      { take: 'deer.txt', from: 'open-northland' },
      { take: 'deer.txt', from: 'open-northland', to: 'elk.txt' },
    ],
    herd: [{ take: 'herd/**', from: 'open-northland', to: 'herd/' }],
    graphics: [{ take: 'story.txt', from: 'game', to: 'graphics.ini' }],
  };
  for (const [id, steps] of Object.entries(objects)) put(`assets/base/${id}.json`, JSON.stringify({ steps }));
  const build = () => {
    const result = plan(root, openSources(root));
    writeLock(root, result);
    return writeOut(root, result, manifestOf(result).manifest);
  };
  build();
  const path = (name: string) => join(root, 'data/base', name);
  return {
    root,
    put,
    build,
    path,
    add: (name: string, options: Options = {}) => add(root, openSources(root), `base/${name}`, options),
    remove: (name: string, options = {}) => remove(root, openSources(root), `base/${name}`, options),
    steps: (id: string) => JSON.parse(readFileSync(join(root, 'assets/base', `${id}.json`), 'utf8')).steps,
    /** `data/`, its manifest and the lock are just what a build would make, and nothing leaks. */
    settled: () => {
      const { edited, added, missing } = statusOf(root);
      assert.deepEqual({ edited, added, missing }, { edited: [], added: [], missing: [] });
      const result = plan(root, openSources(root));
      assert.deepEqual(lockChanges(readLock(root), result), []);
      assert.deepEqual(readLock(root), result.lock);
      assert.deepEqual(
        JSON.parse(readFileSync(join(root, 'data/manifest.json'), 'utf8')),
        manifestOf(result).manifest,
      );
      assert.deepEqual(findLeaks(openSources(root), result).errors, []);
      assert.deepEqual(build(), { written: 0, removed: 0 });
    },
  };
}

test('the shadow of a library is found by name', () => {
  assert.deepEqual(
    ['a/man.bmd', 'a/man_variant5.bmd', 'a/man_s.bmd', 'a/man_s_variant5.bmd', 'a/man.pcx'].map(shadowOf),
    ['a/man_s.bmd', 'a/man_s_variant5.bmd', undefined, undefined, undefined],
  );
});

test('a variant starts as a copy with all steps of its model and its shadow', () => {
  const w = workspace();
  const { files, notes } = w.add('bobs/man_variant2.bmd', { like: 'data/base/bobs/man.bmd', why: 'Later.' });
  assert.deepEqual(files, ['base/bobs/man_variant2.bmd', 'base/bobs/man_s_variant2.bmd']);
  assert.match(
    notes.join('\n'),
    /shadow base\/bobs\/man_s_variant2.bmd was added too[\s\S]*no difference yet/,
  );
  assert.deepEqual(w.steps('bobs/man_variant2'), [
    { take: 'man.bmd', from: 'game', to: 'man_variant2.bmd' },
    {
      patch: 'man_variant2.bmd',
      sha256: sha256(writeBmd(BODY)),
      why: 'A belt.',
      edits: ['@ 1  0,-10: 1 2 3'],
    },
    { take: 'man_s.bmd', from: 'game', to: 'man_s_variant2.bmd' },
  ]);
  assert.deepEqual(readFileSync(w.path('bobs/man_variant2.bmd')), readFileSync(w.path('bobs/man.bmd')));
  w.settled();

  // The model and the variant go their own ways from here.
  const old = readFileSync(w.path('bobs/man.bmd'));
  writeFileSync(w.path('bobs/man.bmd'), writeBmd(applyPixelPatch(BODY, ['@ 0  empty'])));
  assert.deepEqual(save(w.root, openSources(w.root), []).failed, []);
  assert.deepEqual(readFileSync(w.path('bobs/man_variant2.bmd')), old);
  writeFileSync(w.path('bobs/man_variant2.bmd'), writeBmd(applyPixelPatch(BODY, ['@ 0  0,0: 9'])));
  assert.deepEqual(save(w.root, openSources(w.root), [], 'A mark.').failed, []);
  assert.equal(
    w.steps('bobs/man_variant2').some((step: { why?: string }) => step.why === 'A mark.'),
    true,
  );
  w.settled();
});

test('a drawn variant keeps only its difference, and no shadow when asked', () => {
  const w = workspace();
  const base = applyPixelPatch(BODY, ['@ 1  0,-10: 1 2 3']);
  const mine = writeBmd(applyPixelPatch(base, ['@ 0  2,-9: 4 5']));
  writeFileSync(w.path('bobs/hero.bmd'), mine);
  assert.deepEqual(
    w.add('bobs/hero.bmd', { like: 'base/bobs/man.bmd', why: 'A hero.', shadow: false }).files,
    ['base/bobs/hero.bmd'],
  );
  assert.deepEqual(w.steps('bobs/hero').at(-1), {
    patch: 'hero.bmd',
    sha256: sha256(writeBmd(base)),
    why: 'A hero.',
    edits: ['@ 0  2,-9: 4 5'],
  });
  assert.deepEqual(readFileSync(w.path('bobs/hero.bmd')), mine);
  w.settled();
  // The shadow can still come later, to the same object.
  assert.match(
    w.add('bobs/hero_s.bmd', { like: 'base/bobs/man_s.bmd' }).notes.join(),
    /object that is there/,
  );
  assert.equal(w.steps('bobs/hero').length, 4);
  w.settled();
});

test('our own file moves to our source once the user says so', () => {
  const w = workspace();
  const mine = writeBmd(library(picture(16, 16)));
  writeFileSync(w.path('bobs/owl.bmd'), mine);
  assert.throws(() => w.add('bobs/owl.bmd'), /--own[\s\S]*--like[\s\S]*private source/);
  assert.throws(() => w.add('bobs/owl.bmd', { own: true, like: 'base/bobs/man.bmd' }), /not both/);
  assert.throws(() => w.add('bobs/crow.bmd', { own: true }), /is not in data\//);
  w.add('bobs/owl.bmd', { own: true });
  assert.deepEqual(readFileSync(join(w.root, 'sources/open-northland/base/bobs/owl.bmd')), mine);
  assert.deepEqual(w.steps('bobs/owl'), [{ take: 'base/bobs/owl.bmd', from: 'open-northland' }]);
  w.settled();
  // From now on `save` changes our source.
  const next = writeBmd(library(picture(16, 16)));
  writeFileSync(w.path('bobs/owl.bmd'), next);
  assert.match(save(w.root, openSources(w.root), []).saved[0]?.result ?? '', /written to sources/);
  assert.deepEqual(readFileSync(join(w.root, 'sources/open-northland/base/bobs/owl.bmd')), next);
  w.settled();
});

test('what holds an original is not our own', () => {
  const w = workspace();
  const refuse = (name: string, data: string | Buffer, reason: RegExp) => {
    writeFileSync(w.path(name), data);
    assert.throws(() => w.add(name, { own: true }), reason);
    assert.deepEqual(
      [existsSync(join(w.root, 'sources/open-northland/base', name)), statusOf(w.root).added],
      [false, [`base/${name}`]],
    );
    rmSync(w.path(name));
  };
  refuse('bobs/thief.bmd', writeBmd(BODY), /it is game:man.bmd/);
  const moved = library(picture(5, 5), { ...(BODY.bobs[0] as Bob), x: 40 });
  refuse('bobs/thief.bmd', writeBmd(moved), /1 of its frames, such as 1, repeats pixels of game:man.bmd/);
  refuse(
    'rules/tale.txt',
    'Once the old king went home alone.\n',
    /"the old king went home alone" of game:story.txt/,
  );
});

test('nothing that is there is written over', () => {
  const w = workspace();
  assert.throws(() => w.add('bobs/MAN.bmd', { like: 'base/bobs/man.bmd' }), /in the pack already/);
  assert.throws(() => w.add('bobs/man.pcx', { like: 'base/bobs/man.bmd' }), /must be a .bmd file/);
  assert.throws(() => w.add('bobs/new.bmd', { like: 'base/bobs/gone.bmd' }), /gone.bmd is not in the pack/);
  writeFileSync(w.path('bobs/man.bmd'), writeBmd(library(picture(4, 4))));
  assert.throws(() => w.add('bobs/new.bmd', { like: 'base/bobs/man.bmd' }), /not saved/);
  w.put('sources/open-northland/base/owl.txt', 'an older owl');
  writeFileSync(w.path('owl.txt'), 'owl');
  assert.throws(() => w.add('owl.txt', { own: true }), /there already/);
  assert.equal(existsSync(join(w.root, 'assets/base/owl.json')), false);
});

test('own graphics are added, changed and removed in their own source', () => {
  const w = workspace();
  const mine = writeBmd(library(picture(12, 12)));
  const known = JSON.parse(readFileSync(join(w.root, 'sources.json'), 'utf8')) as object[];
  const art = {
    id: 'open-northland-assets',
    title: 'Art',
    identify: { path: 'id.txt', sha256: sha256('art') },
  };
  w.put('sources.json', JSON.stringify([...known, art]));
  writeFileSync(w.path('bobs/owl.bmd'), mine);
  assert.throws(() => w.add('bobs/owl.bmd', { own: true }), /open-northland-assets is not here/);

  w.put('away/id.txt', 'art');
  w.put('sources.local.json', JSON.stringify({ [art.id]: 'away' }));
  w.add('bobs/owl.bmd', { own: true });
  const kept = join(w.root, 'away/base/bobs/owl.bmd');
  assert.deepEqual(readFileSync(kept), mine);
  assert.equal(existsSync(join(w.root, 'sources/open-northland/base/bobs/owl.bmd')), false);
  w.settled();

  const next = writeBmd(library(picture(12, 12)));
  writeFileSync(w.path('bobs/owl.bmd'), next);
  save(w.root, openSources(w.root), []);
  assert.deepEqual(readFileSync(kept), next);
  w.settled();

  w.remove('bobs/owl.bmd', { own: true });
  assert.equal(existsSync(kept), false);
  w.settled();
});

test('a removed library goes with its shadow, patches and object', () => {
  const w = workspace();
  const lines = Array.from({ length: 101 }, (_, i) => `@ 0  ${30 + i},0: 7`);
  writeFileSync(
    w.path('bobs/man.bmd'),
    writeBmd(
      applyPixelPatch(
        BODY,
        lines.flatMap((line, i) => [line, `@ 0  ${30 + i},2: 8`]),
      ),
    ),
  );
  assert.throws(() => w.remove('bobs/man.bmd'), /not saved/);
  save(w.root, openSources(w.root), []);
  w.settled();
  w.put(
    'assets/base/graphics.json',
    JSON.stringify({ steps: [{ take: 'story.txt', from: 'game', to: 'graphics.ini' }] }),
  );
  const { files, notes } = w.remove('bobs/man.bmd');
  assert.deepEqual(files, ['base/bobs/man.bmd', 'base/bobs/man_s.bmd']);
  assert.match(notes.join('\n'), /man.json is gone[\s\S]*its shadow/);
  assert.deepEqual(
    [existsSync(join(w.root, 'assets/base/bobs/man.json')), existsSync(w.path('bobs/man_s.bmd'))],
    [false, false],
  );
  w.settled();
});

test('a long patch file is deleted with its file, and the shadow can stay', () => {
  const w = workspace();
  writeFileSync(w.path('bobs/man.bmd'), writeBmd(library(picture(80, 200), picture(22, 28))));
  assert.deepEqual(save(w.root, openSources(w.root), []).failed, []);
  const patch = join(w.root, 'assets/base/bobs/man.man.bmd.patch');
  assert.equal(existsSync(patch), true);
  w.remove('bobs/man.bmd', { shadow: false });
  assert.deepEqual([existsSync(patch), w.steps('bobs/man')], [false, [{ take: 'man_s.bmd', from: 'game' }]]);
  w.settled();
});

test('one file of a folder is left out, and rule files that name it are listed', () => {
  const w = workspace();
  w.put('sources/open-northland/rule.ini', 'pool "sfx\\C.WAV"\nother c.wave\nmusic abc.wav\n');
  w.put('assets/base/rule.json', JSON.stringify({ steps: [{ take: 'rule.ini', from: 'open-northland' }] }));
  w.build();
  const { files, named } = w.remove('rules/set/c.wav');
  assert.deepEqual([files, named], [['base/rules/set/c.wav'], ['base/rule.ini: line 1']]);
  assert.deepEqual(w.steps('rules/set'), [{ take: 'set/**', from: 'game', to: 'set/', except: ['c.wav'] }]);
  w.settled();
  // A file already deleted by hand is taken out the same way.
  rmSync(w.path('rules/set/b.ini'));
  w.remove('rules/set/b.ini');
  assert.deepEqual(w.steps('rules/set')[0].except, ['c.wav', 'b.ini']);
  w.settled();
  w.remove('rules/set/a.ini');
  assert.equal(existsSync(join(w.root, 'assets/base/rules/set.json')), false);
  w.settled();
});

test('our own source file goes only when asked and unused', () => {
  const w = workspace();
  const own = (name: string) => existsSync(join(w.root, 'sources/open-northland', name));
  assert.match(w.remove('herd/one.txt').notes.join(), /herd\/one.txt stays; --own/);
  assert.deepEqual([own('herd/one.txt'), w.steps('herd')[0].except], [true, ['one.txt']]);
  w.settled();
  assert.match(
    w.remove('rules/elk.txt', { own: true }).notes.join(),
    /deer.txt stays, base\/rules\/look uses it/,
  );
  assert.equal(own('deer.txt'), true);
  w.settled();
  assert.match(w.remove('rules/deer.txt', { own: true }).notes.join(), /deer.txt was deleted/);
  assert.equal(own('deer.txt'), false);
  w.settled();
  w.put('sources/open-northland/herd/three.txt', 'three');
  w.build();
  w.remove('herd/two.txt', { own: true });
  assert.deepEqual(
    [own('herd/two.txt'), w.steps('herd')],
    [false, [{ take: 'herd/**', from: 'open-northland', to: 'herd/', except: ['one.txt'] }]],
  );
  w.settled();
  assert.throws(() => w.remove('herd/two.txt'), /not in the pack/);
  writeFileSync(w.path('stray.txt'), 'x');
  assert.throws(() => w.remove('stray.txt'), /delete it from data\/ yourself/);
});

test('files a program makes can be renamed or left out', () => {
  const step = { run: 'strings-text', take: 'a.cif', from: 'game' };
  assert.throws(
    () => parseObject('a', { steps: [{ ...step, except: ['x'], pick: { x: 'y' } }] }),
    /do not go together/,
  );
  assert.throws(() => parseObject('a', { steps: [{ ...step, pick: {} }] }), /pick names no file/);
});
