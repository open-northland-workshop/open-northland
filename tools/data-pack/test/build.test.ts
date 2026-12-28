/** A build that makes only what changed gives what a full one gives, whatever changed. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, vi } from 'vitest';
import { bobOf, COLOUR, writeBmd } from '../src/bmd.ts';
import { findLeaks, manifestOf, plan, writeOut } from '../src/build.ts';
import { textToCif } from '../src/cif.ts';
import { pixelsOf } from '../src/pixels.ts';
import { openSources } from '../src/sources.ts';
import { sha256 } from '../src/util.ts';
import { type Files, folder, lib, put } from './helpers.ts';

// Files made this moment are not trusted yet, so the clock runs ahead.
const now = Date.now.bind(Date);
vi.spyOn(Date, 'now').mockImplementation(() => now() + 60_000);

const cif = (text: string) =>
  textToCif(Buffer.from(text), { header: [0x3fd, 1, 1], offsetsVersion: 1, poolVersion: 1 });
const STORY = 'one two\nthree four\n';
const steps = (...list: unknown[]) => JSON.stringify({ steps: list });
const FILES: Files = {
  'sources.json': JSON.stringify([
    { id: 'game', title: 'Game', identify: { path: 'id.txt', sha256: sha256('game') } },
    { id: 'mod', title: 'Mod', identify: { path: 'id.txt', sha256: sha256('mod') } },
  ]),
  'sources/open-northland/deer.txt': 'our deer',
  'sources/game/id.txt': 'game',
  'sources/game/data.lib': lib({
    'story.txt': STORY,
    'other.txt': 'other',
    'strings.cif': cif('\ttext\n\t\tstringn 1 "axe"'),
  }),
  'sources/game/set/a.ini': 'a 1\n',
  'sources/game/set/b.ini': 'b 1\n',
  'sources/mod/id.txt': 'mod',
  'assets/base/story.json': steps(
    { take: 'story.txt', from: 'game' },
    { patch: 'story.txt', sha256: sha256(STORY), file: 'story.patch' },
  ),
  'assets/base/story.patch': '@ 1  word 2: 22\n',
  'assets/base/set.json': steps({ take: 'set/**', from: 'game', to: 'set/', except: ['b.ini'] }),
  'assets/base/names.json': steps({ run: 'strings-text', take: 'strings.cif', from: 'game' }),
  'assets/base/deer.json': steps({ take: 'deer.txt', from: 'open-northland' }),
  'assets/base/extra.json': steps({ take: 'id.txt', from: 'mod', to: 'extra.txt' }),
};

/** All a build gives; with `fresh` nothing kept is used. */
function result(root: string, fresh: boolean) {
  const sources = openSources(root, fresh);
  const made = plan(root, sources);
  const { manifest } = manifestOf(made);
  const files = made.files.map(({ read, ...file }) => ({ ...file, data: read().toString('latin1') }));
  sources.keep();
  return {
    files,
    manifest,
    lock: made.lock,
    skipped: made.skipped,
    changes: made.changes,
    leaks: findLeaks(sources, made),
  };
}
/** The files by name, once the quick way and the full way agree. */
function agree(root: string): Record<string, string> {
  const quick = result(root, false);
  assert.deepEqual(quick, result(root, true));
  // And once more from what the full one kept.
  assert.deepEqual(result(root, false), quick);
  return Object.fromEntries(quick.files.map(({ path, data }) => [path.slice(5), data]));
}

test('every kind of change reaches the result', () => {
  const root = folder(FILES);
  const first = {
    'deer.txt': 'our deer',
    'extra.txt': 'mod',
    'set/a.ini': 'a 1\n',
    'story.txt': 'one 22\nthree four\n',
    'strings.ini': '[text]\r\nstringn 1 "axe"\r\n',
  };
  assert.deepEqual(agree(root), first);

  // What a program reads: a later archive goes over an earlier one.
  put(root, { 'sources/game/data1.lib': lib({ 'strings.cif': cif('\ttext\n\t\tstringn 1 "saw"') }) });
  assert.match(agree(root)['strings.ini'] ?? '', /saw/);

  put(root, { 'assets/base/story.patch': '@ 1  word 2: 33\n' });
  assert.equal(agree(root)['story.txt'], 'one 33\nthree four\n');
  put(root, { 'assets/base/deer.json': steps({ take: 'deer.txt', from: 'open-northland', to: 'elk.txt' }) });
  assert.equal(agree(root)['elk.txt'], 'our deer');
  put(root, { 'sources/open-northland/deer.txt': 'OUR DEER' });
  assert.equal(agree(root)['elk.txt'], 'OUR DEER');

  // A folder: a file changed with its time put back, a new one, another spelling, one gone.
  const file = join(root, 'sources/game/set/a.ini');
  const { atime, mtime } = statSync(file);
  writeFileSync(file, 'a 2\n');
  utimesSync(file, atime, mtime);
  assert.equal(agree(root)['set/a.ini'], 'a 2\n');
  put(root, { 'sources/game/set/sub/c.ini': 'c 1\n' });
  assert.equal(agree(root)['set/sub/c.ini'], 'c 1\n');
  renameSync(file, join(root, 'sources/game/set/A.ini'));
  assert.deepEqual(
    Object.keys(agree(root)).filter((name) => name.startsWith('set')),
    ['set/A.ini', 'set/sub/c.ini'],
  );
  rmSync(join(root, 'sources/game/set/sub'), { recursive: true });
  assert.equal(agree(root)['set/sub/c.ini'], undefined);

  // A later archive that hides a file, and an original that no longer fits its patch.
  put(root, { 'sources/game/data2.lib': lib({ 'other.txt': 'hidden' }) });
  agree(root);
  put(root, { 'sources/game/data2.lib': lib({ 'story.txt': 'another\n' }) });
  assert.throws(() => result(root, false), /not the file the patch was made for/);
  rmSync(join(root, 'sources/game/data2.lib'));
  agree(root);

  // A source that goes and comes back, an object that goes.
  renameSync(join(root, 'sources/mod'), join(root, 'sources/away'));
  assert.equal(agree(root)['extra.txt'], undefined);
  renameSync(join(root, 'sources/away'), join(root, 'sources/mod'));
  assert.equal(agree(root)['extra.txt'], 'mod');
  rmSync(join(root, 'assets/base/extra.json'));
  assert.equal(agree(root)['extra.txt'], undefined);
});

test('records are used while they hold, and a wrong one is never written to data/', () => {
  const root = folder(FILES);
  result(root, false);
  const kept = join(root, '.cache/objects');
  const forge = (from: string | RegExp, to: string) => {
    const body = readFileSync(kept, 'utf8').slice(65).replace(from, to);
    writeFileSync(kept, `${sha256(body)}\n${body}`);
  };
  const right = sha256('one 22\nthree four\n');
  const wrong = 'f'.repeat(64);
  forge(right, wrong);
  const forged = plan(root, openSources(root));
  assert.equal(forged.files.find(({ path }) => path === 'base/story.txt')?.sha256, wrong);
  assert.throws(() => writeOut(root, forged, manifestOf(forged).manifest), /build --full/);
  // Damaged, of other code, or gone: made anew.
  for (const spoil of [
    () => writeFileSync(kept, readFileSync(kept, 'utf8').replace(wrong, right)),
    () => forge(/"key":"./, '"key":"x'),
    () => rmSync(kept),
  ]) {
    spoil();
    assert.equal(result(root, false).files.find(({ path }) => path === 'base/story.txt')?.sha256, right);
    forge(right, wrong);
  }
});

test('the program itself: other code, a file of data/ that is gone, and a full build', () => {
  const home = join(import.meta.dirname, '..');
  const checkout = folder();
  const [root, tool] = [join(checkout, 'data-pack'), join(checkout, 'tools/data-pack')];
  put(root, FILES);
  for (const name of ['src', 'steps', 'package.json'])
    cpSync(join(home, name), join(tool, name), { recursive: true });
  const pack = (...args: string[]) => {
    const { stdout, stderr } = spawnSync(process.execPath, [join(tool, 'src/cli.ts'), ...args], {
      encoding: 'utf8',
    });
    return stdout + stderr;
  };
  const read = (name: string) => readFileSync(join(root, 'data/base', name), 'utf8');
  pack('lock');
  assert.match(pack('build'), /5 written, 0 removed/);
  const before = read('strings.ini');
  assert.match(pack('build'), / 0 written/);

  rmSync(join(root, 'data/base/story.txt'));
  assert.match(pack('build'), / 1 written/);
  assert.equal(read('story.txt'), 'one 22\nthree four\n');

  const program = join(tool, 'steps/strings-text.ts');
  writeFileSync(program, readFileSync(program, 'utf8').replace("join('')", "join('') + 'new'"));
  assert.match(pack('build'), /changed: base\/names/);
  pack('lock');
  assert.match(pack('build'), / 1 written/);
  assert.equal(read('strings.ini'), `${before}new`);

  // A full build reads data/ as well: a change that keeps the size and the time is found only so.
  const file = join(root, 'data/base/extra.txt');
  const { atime, mtime } = statSync(file);
  writeFileSync(file, 'dom');
  utimesSync(file, atime, mtime);
  const known = JSON.parse(readFileSync(join(root, 'data.state.json'), 'utf8'));
  known['base/extra.txt'][2] = statSync(file).mtimeMs;
  writeFileSync(join(root, 'data.state.json'), JSON.stringify(known));
  assert.match(pack('build'), / 0 written/);
  assert.match(pack('build', '--full'), /changed by hand[\s\S]*extra.txt/);
  assert.match(pack('restore', 'base/extra.txt'), /as the build makes it/);
  assert.match(pack('build', '--full'), / 0 written/);
});

test('check finds the same whether it searches or remembers', () => {
  const quote = (words: string) =>
    steps(
      { take: 'other.txt', from: 'game' },
      { patch: 'other.txt', sha256: sha256('other'), edits: [`@ 1  insert: ${words}`] },
    );
  const root = folder({
    ...FILES,
    'sources/mod/tale.txt': 'far away the old miller sold his last horse\n',
    'assets/base/other.json': quote('nothing to see'),
  });
  const leaks = (fresh = false) => {
    const sources = openSources(root, fresh);
    const { errors } = findLeaks(sources, plan(root, sources));
    sources.keep();
    return errors;
  };
  /** Twice from memory, then anew. */
  const all = () => {
    const first = leaks();
    assert.deepEqual([leaks(), leaks(true), leaks()], [first, first, first]);
    return first.join('\n');
  };
  assert.equal(all(), '');
  // The patch changes, then the source, then only what the source is compared with.
  put(root, { 'assets/base/other.json': quote('so the old miller sold his last cow') });
  assert.match(all(), /base\/other.txt: the patch has "the old miller sold his last" of mod:tale.txt/);
  put(root, { 'sources/mod/tale.txt': 'far away the old farmer sold his last horse\n' });
  assert.equal(all(), '');
  put(root, { 'sources/game/new.txt': 'Then the old miller sold his last pig\n' });
  assert.match(all(), /of game:new.txt/);
  rmSync(join(root, 'sources/game/new.txt'));
  assert.equal(all(), '');
  put(root, { 'sources/open-northland/copy.txt': 'far away the old farmer sold his last horse\n' });
  assert.match(all(), /open-northland\/copy.txt is mod:tale.txt/);

  // What is remembered is used, but not once it is damaged.
  rmSync(join(root, 'sources/open-northland/copy.txt'));
  assert.equal(all(), '');
  const place = join(root, '.cache/search-texts');
  const body = readFileSync(place, 'utf8')
    .slice(65)
    .replace('[]', JSON.stringify([{ file: 'base/other.txt', origin: 'x:y', words: 'made up' }]));
  writeFileSync(place, `${sha256(body)}\n${body}`);
  assert.match(leaks().join(), /made up/);
  writeFileSync(place, `${sha256(body)}\n${body.replace('made up', 'made ab')}`);
  assert.deepEqual(leaks(), []);
});

test('pixels of another picture are found from memory as well', () => {
  const picture = (seed: number) => {
    let value = seed;
    const next = () => {
      value = (value * 48271) % 0x7fffffff;
      return value % 256;
    };
    return bobOf(
      {
        x: 0,
        y: 0,
        width: 20,
        height: 12,
        colours: Uint8Array.from({ length: 240 }, next),
        drawn: new Uint8Array(240).fill(1),
      },
      COLOUR,
    );
  };
  const man = writeBmd({ first: 0, bobs: [picture(5)] });
  const edits = pixelsOf({ first: 0, bobs: [picture(7)] });
  const root = folder({
    ...FILES,
    'sources/game/man.bmd': man,
    'assets/base/man.json': steps(
      { take: 'man.bmd', from: 'game' },
      { patch: 'man.bmd', sha256: sha256(man), edits },
    ),
  });
  const leaks = (fresh = false) => {
    const sources = openSources(root, fresh);
    return findLeaks(sources, plan(root, sources)).errors;
  };
  assert.deepEqual([leaks(), leaks(), leaks(true)], [[], [], []]);
  put(root, { 'sources/mod/ox.bmd': writeBmd({ first: 0, bobs: [picture(7)] }) });
  const found = leaks();
  assert.match(found.join(), /frame 0 repeats pixels of mod:ox.bmd in 12 rows/);
  assert.deepEqual([leaks(), leaks(true)], [found, found]);
});
