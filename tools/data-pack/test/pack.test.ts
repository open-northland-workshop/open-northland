/** The whole path on made-up sources: archives, object files, lock, leaks, output and generator. */
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import { readLib, readZip, writeZip } from '../src/archive.ts';
import {
  findLeaks,
  lockChanges,
  type Manifest,
  manifestOf,
  plan,
  readLock,
  writeLock,
  writeOut,
} from '../src/build.ts';
import { cifToText, textToCif } from '../src/cif.ts';
import { decode, encode } from '../src/encoding.ts';
import { generate, objectOf } from '../src/generate.ts';
import { openSources } from '../src/sources.ts';
import { sha256 } from '../src/util.ts';
import { folder, lib, put } from './helpers.ts';

const cif = (text: string) =>
  textToCif(Buffer.from(text), { header: [0x3fd, 1, 1], offsetsVersion: 1, poolVersion: 1 });

const RULES = 'name axe\r\nweight 20\r\nprice 5\r\nmaker smith\r\n';
const GAME = lib({
  'data/logic/Goods.ini': RULES,
  'data/bobs/man.bmd': 'M',
  'data/bobs/man_s.bmd': 'S',
  'data/logic/jobs.cif': cif('\tjob\n\t\tid 1\n\t\tname smith'),
});
function workspace(objects: Record<string, unknown>, extra: Record<string, string | Buffer> = {}): string {
  const mod = 'mod file';
  const known = [
    { id: 'game', title: 'Game', identify: { path: 'DataX/Libs/data0001.lib', sha256: sha256(GAME) } },
    { id: 'mod', title: 'Mod', identify: { path: 'mod.txt', sha256: sha256(mod) } },
    { id: 'other', title: 'Other game', identify: { path: 'x', sha256: '0'.repeat(64) } },
  ];
  return folder({
    'sources.json': JSON.stringify(known),
    'sources/game/DataX/Libs/data0001.lib': GAME,
    'sources/game/readme.txt': 'read me',
    'sources/mod/mod.txt': mod,
    'sources/mod/maps/Hill/map.ini': 'size 10\nseed 4\n',
    'sources/mod/maps/Hill/text/pol/a.txt': 'tekst',
    'sources/mod/maps/Hill/Thumbs.db': 'junk',
    'sources/open-northland/deer.txt': 'our deer',
    ...Object.fromEntries(
      Object.entries(objects).map(([id, steps]) => [`assets/${id}.json`, JSON.stringify({ steps })]),
    ),
    ...extra,
  });
}
const built = (root: string) => {
  const result = plan(root, openSources(root));
  return Object.fromEntries(result.files.map((file) => [file.path, file.read().toString('latin1')]));
};

test('both .lib layouts and damaged ones', () => {
  for (const flat of [false, true]) {
    const entries = readLib(lib({ 'a/b.txt': 'one', 'c.txt': '' }, flat));
    assert.deepEqual(
      entries.map((e) => [e.path, e.read().toString()]),
      [
        ['a/b.txt', 'one'],
        ['c.txt', ''],
      ],
    );
  }
  assert.throws(() => readLib(lib({ 'a/../b': 'x' })), /Invalid path/);
  assert.throws(() => readLib(GAME.subarray(0, 60)), /Unreadable/);
});

test('a written ZIP reads back and is the same every time', async () => {
  const files: Record<string, Buffer> = { 'a/ż.txt': Buffer.from('x'.repeat(5000)), empty: Buffer.alloc(0) };
  const root = folder();
  for (const name of ['one.zip', 'two.zip'])
    await writeZip(join(root, name), Object.keys(files), (path) => files[path] as Buffer);
  assert.deepEqual(readFileSync(join(root, 'one.zip')), readFileSync(join(root, 'two.zip')));
  for (const entry of readZip(join(root, 'one.zip'))) assert.deepEqual(entry.read(), files[entry.path]);
  assert.equal(readZip(join(root, 'one.zip')).length, 2);
});

test('code pages keep every byte', () => {
  const all = Buffer.from(Uint8Array.from({ length: 256 }, (_, i) => i));
  for (const page of ['cp1250', 'cp1251', 'cp1252'] as const)
    assert.deepEqual(encode(decode(all, page), page), all);
  assert.throws(() => encode('ż', 'cp1252'), /no place/);
  assert.throws(() => decode(all, 'ascii'), /ASCII/);
});

test('a .cif is its lines, levels as tabs', () => {
  const data = cif('\tjob\n\t\tid 1\n\nplain');
  assert.equal(cifToText(data).text.toString(), '\tjob\n\t\tid 1\n\nplain');
  assert.throws(() => cifToText(Buffer.from('no table at all, just some text')), /not a string table/);
});

test('steps: unchanged, renamed, patched, a folder and own work', () => {
  const root = workspace(
    {
      'base/bobs/man': [{ take: ['data/bobs/man.bmd', 'data/bobs/man_s.bmd'], from: 'game' }],
      'base/bobs/man_variant1': [{ take: 'data/bobs/man.bmd', from: 'game', to: 'man_variant1.bmd' }],
      'base/logic/goods': [
        { take: 'data/logic/goods.ini', from: 'game' },
        { patch: 'Goods.ini', sha256: sha256(RULES), edits: ['@ 2  word 2: 28'] },
      ],
      'base/logic/jobs': [
        { take: 'data/logic/jobs.cif', from: 'game' },
        { patch: 'jobs.cif', sha256: sha256(cif('\tjob\n\t\tid 1\n\t\tname smith')), file: 'jobs.patch' },
      ],
      'base/maps/Hill': [{ take: 'maps/Hill/**', from: 'mod', to: 'Hill/', except: ['text/pol/a.txt'] }],
      'base/own/deer': [{ take: 'deer.txt', from: 'open-northland' }],
    },
    { 'assets/base/logic/jobs.patch': '@ 3  word 2: baker\n' },
  );
  assert.deepEqual(built(root), {
    'base/bobs/man.bmd': 'M',
    'base/bobs/man_s.bmd': 'S',
    'base/bobs/man_variant1.bmd': 'M',
    'base/logic/Goods.ini': RULES.replace('20', '28'),
    'base/logic/jobs.cif': cif('\tjob\n\t\tid 1\n\t\tname baker').toString('latin1'),
    'base/maps/Hill/map.ini': 'size 10\nseed 4\n',
    'base/own/deer.txt': 'our deer',
  });
});

test('mistakes in object files are named', () => {
  const take = { take: 'data/bobs/man.bmd', from: 'game' };
  for (const [steps, reason] of [
    [[{ ...take, too: 'x' }], /unknown field too/],
    [[take, take], /later one needs replace/],
    [[{ ...take, replace: true }], /replaces nothing/],
    [[{ ...take, take: 'none' }], /game has no none/],
    [[{ ...take, from: 'nobody' }], /unknown source nobody/],
    [[{ ...take, to: '../x' }], /Invalid path/],
    [[{ take: ['data/bobs/man.bmd'], from: 'game', to: 'x' }], /folder ending/],
    [
      [take, { patch: 'man.bmd', sha256: '0'.repeat(64), edits: ['@ 1  delete'] }],
      /not the file the patch was made for/,
    ],
    [[take, { patch: 'x', sha256: '0'.repeat(64), edits: ['@ 1  delete'] }], /no earlier step writes/],
    [[{ take: 'maps/Hill/**', from: 'mod', except: ['zzz'] }], /does not hold: zzz/],
  ] as const)
    assert.throws(() => built(workspace({ 'base/x': steps })), reason);
  assert.throws(
    () => built(workspace({ 'base/x': [take], 'base/y': [{ ...take, to: 'MAN.bmd' }] })),
    /both write/,
  );
});

test('a missing source leaves its objects out and keeps their lock', () => {
  const root = workspace({
    'base/a': [{ take: 'readme.txt', from: 'game' }],
    'base/b': [{ take: 'y', from: 'other' }],
  });
  put(root, {
    'pack.lock.json': JSON.stringify({ objects: { 'base/b': { files: 1, sha256: 'old', recipe: 'old' } } }),
  });
  const result = plan(root, openSources(root));
  assert.deepEqual(result.skipped, [{ id: 'base/b', source: 'other' }]);
  assert.deepEqual(lockChanges(readLock(root), result), ['new: base/a']);
  writeLock(root, result);
  assert.deepEqual(Object.keys(readLock(root).objects), ['base/a', 'base/b']);
  // Its recipe stays the old one too: nobody has seen what the new one makes.
  assert.deepEqual(readLock(root).objects['base/b'], { files: 1, sha256: 'old', recipe: 'old' });
  assert.equal(readLock(root).objects['base/a']?.recipe, result.lock.objects['base/a']?.recipe);
  assert.deepEqual(lockChanges(readLock(root), result), []);
});

test('a source may be a clone: what Git keeps there is no part of it', () => {
  const root = workspace(
    { 'base/a': [{ take: 'mod.txt', from: 'mod' }] },
    { 'sources/mod/.git/config': 'x', 'sources/mod/maps/.git': 'gitdir: y' },
  );
  const paths =
    openSources(root)
      .open.get('mod')
      ?.entries.map(({ path }) => path) ?? [];
  assert.ok(paths.includes('mod.txt'));
  assert.deepEqual(
    paths.filter((path) => path.includes('.git')),
    [],
  );
});

test('another edition is refused, a partial one is taken as it is', () => {
  const root = workspace({}, { 'sources/other/x': 'wrong' });
  assert.match(openSources(root).missing.get('other') ?? '', /another edition/);
  put(root, { 'sources.local.json': JSON.stringify({ other: { partial: ['sources/other'] } }) });
  assert.equal(openSources(root).open.get('other')?.partial, true);
});

test('original files among own work and quoting patches are leaks', () => {
  const root = workspace(
    {
      'base/readme': [
        { take: 'readme.txt', from: 'game' },
        { patch: 'readme.txt', sha256: sha256('read me'), edits: ['@ 1  insert: read me'] },
      ],
      'base/map': [
        { take: 'maps/Hill/map.ini', from: 'mod' },
        { patch: 'map.ini', sha256: sha256('size 10\nseed 4\n'), edits: ['@ 1  insert: 1'] },
      ],
    },
    { 'sources/open-northland/stolen.txt': 'tekst' },
  );
  const sources = openSources(root);
  assert.deepEqual(findLeaks(sources, plan(root, sources)).errors, [
    'sources/open-northland/stolen.txt is mod:maps/Hill/text/pol/a.txt',
  ]);
  // A patch of one file must not bring in the text of another source.
  put(root, {
    'sources/mod/story.txt': 'intro\r\nSo the old king went home alone\r\n',
    'assets/base/map.json': JSON.stringify({
      steps: [
        { take: 'maps/Hill/map.ini', from: 'mod' },
        {
          patch: 'map.ini',
          sha256: sha256('size 10\nseed 4\n'),
          edits: ['@ 1  insert: Then the old king went home alone and slept'],
        },
      ],
    }),
  });
  const again = openSources(root);
  assert.match(
    findLeaks(again, plan(root, again)).errors.join(),
    /base\/map.ini: the patch has "the old king went home alone" of mod:story.txt/,
  );
});

test('data/ follows the pack, a campaign without its description stays out', () => {
  const steps = [{ take: 'readme.txt', from: 'game' }];
  const root = workspace({ 'base/a': steps, 'campaigns/c/maps/m': steps });
  const write = () => {
    const result = plan(root, openSources(root));
    const { manifest, dropped } = manifestOf(result);
    return { dropped, manifest, ...writeOut(root, result, manifest) };
  };
  const first = write();
  assert.deepEqual([first.written, first.removed, first.dropped], [1, 0, ['c']]);
  assert.deepEqual([write().written, existsSync(join(root, 'data.open.json'))], [0, false]);
  writeFileSync(join(root, 'assets/base/a.json'), JSON.stringify({ steps: [{ ...steps[0], to: 'b.txt' }] }));
  const second = write();
  assert.deepEqual(
    [second.written, second.removed, existsSync(join(root, 'data/base/readme.txt'))],
    [1, 1, false],
  );
});

test('files group into the objects one edits', () => {
  assert.deepEqual(objectOf('base/Data/bobs/man_s_variant5.bmd'), {
    id: 'base/Data/bobs/man_variant5',
    below: '',
  });
  assert.deepEqual(objectOf('base/maps/community/Hill/text/pol/a.txt'), {
    id: 'base/maps/community/Hill',
    below: 'Hill',
  });
  assert.deepEqual(objectOf('campaigns/saga/campaign.json'), { id: 'campaigns/saga/campaign', below: '' });
});

test('the generator does not take a text in another language for a changed one', () => {
  const text = (last: string) => `one 1\ntwo 2\nthree 3\n${last}\n`;
  const path = 'base/maps/community/Hill/text/ger/names.txt';
  const files = [{ path, size: 1, sha256: sha256(text('Berg')) }];
  const reference = folder({ [path]: text('Berg'), 'manifest.json': JSON.stringify({ files }) });
  const root = workspace({});
  put(root, { 'sources/mod/maps/Hill/text/pol/names.txt': text('wzgorze') });
  assert.equal(generate(root, reference, openSources(root)).unresolved.length, 1);
  put(root, { 'sources/mod/maps/Hill/text/ger/names.txt': text('Huegel') });
  assert.equal(generate(root, reference, openSources(root)).patched.length, 1);
});

test('the generator describes a pack and never guesses that something is ours', () => {
  const pack: Record<string, string> = {
    'base/logic/Goods.ini': RULES.replace('20', '28'),
    'base/bobs/man_variant2.bmd': 'M',
    'base/maps/community/Hill/map.ini': 'size 10\nseed 4\n',
    'base/maps/community/Hill/text/pol/a.txt': 'tekst',
    'base/logic/unknown.ini': 'something else',
  };
  const files = Object.entries(pack).map(([path, data]) => ({
    path,
    size: data.length,
    sha256: sha256(data),
  }));
  const reference = folder({
    ...pack,
    'manifest.json': JSON.stringify({ files } satisfies Pick<Manifest, 'files'>),
  });
  const root = workspace({});
  const result = generate(root, reference, openSources(root));
  assert.deepEqual(
    result.unresolved.map(({ path }) => path),
    ['base/logic/unknown.ini'],
  );
  const read = (id: string) => JSON.parse(readFileSync(join(root, 'assets', `${id}.json`), 'utf8')).steps;
  assert.deepEqual(read('base/maps/community/Hill'), [{ take: 'maps/Hill/**', from: 'mod', to: 'Hill/' }]);
  assert.deepEqual(read('base/bobs/man_variant2'), [
    { take: 'data/bobs/man.bmd', from: 'game', to: 'man_variant2.bmd' },
  ]);
  assert.deepEqual(read('base/logic/Goods')[1].edits, ['@ 2  word 2: 28']);
  delete pack['base/logic/unknown.ini'];
  assert.deepEqual(built(root), pack);
  assert.deepEqual(generate(root, reference, openSources(root)).kept.length, 3);
});

test('a run step converts a packed map, and a patch may follow it', () => {
  const script = cif(
    '\tlogiccontrol\n\t\tmapsize 10\n\tMissionData\n\t\tgoal 1\n\tmisc_a\n\t\tx 1\n\tmisc_b\n\t\ty 2',
  );
  const names = cif('\ttext\n\t\tstringn 0 "War: Fjord"');
  const run = (program: string, take: string, to: string) => ({ run: program, take, from: 'mod', to });
  const steps = [
    run('map-text', 'maps/fjord/map.cif', 'fjord/'),
    run('strings-text', 'maps/fjord/strings.cif', 'fjord/text/eng/'),
  ];
  const text = '[text]\r\nstringn 0 "War: Fjord"\r\n';
  const patch = {
    patch: 'fjord/text/eng/strings.ini',
    sha256: sha256(text),
    edits: ['@ 2  chars 12-16 delete'],
  };
  const root = workspace({ 'base/maps/fjord': [...steps, patch] });
  put(root, { 'sources/mod/maps/fjord/map.cif': script, 'sources/mod/maps/fjord/strings.cif': names });
  const files = new Map(
    plan(root, openSources(root)).files.map((file) => [file.path, file.read().toString('latin1')]),
  );
  assert.equal(files.size, 7);
  const includes = ['mission', 'staticobjects', 'ai', 'player', 'misc']
    .map((name) => `#include "$maproot$\\${name}.inc"\r\n`)
    .join('');
  assert.equal(files.get('base/maps/fjord/map.ini'), `[logiccontrol]\r\nmapsize 10\r\n\r\n${includes}`);
  assert.equal(files.get('base/maps/fjord/mission.inc'), '[MissionData]\r\ngoal 1\r\n');
  assert.equal(files.get('base/maps/fjord/misc.inc'), '[misc_a]\r\nx 1\r\n\r\n[misc_b]\r\ny 2\r\n');
  assert.equal(files.get('base/maps/fjord/ai.inc'), '');
  assert.equal(files.get('base/maps/fjord/text/eng/strings.ini'), '[text]\r\nstringn 0 "Fjord"\r\n');
});

test('a run step names a known program and keeps to sections it knows', () => {
  const step = { run: 'map-text', take: 'map.cif', from: 'mod' };
  const root = workspace({ 'base/map': [step] });
  put(root, { 'sources/mod/map.cif': cif('\tunheard\n\t\tx 1') });
  assert.throws(() => plan(root, openSources(root)), /no file takes the section \[unheard\]/);
  put(root, { 'assets/base/map.json': JSON.stringify({ steps: [{ ...step, run: 'toString' }] }) });
  assert.throws(() => plan(root, openSources(root)), /unknown program toString/);
});
