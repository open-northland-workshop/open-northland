/** What is kept about sources between runs is used while they stay as they are, and never after. */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, vi } from 'vitest';
import { writeZip } from '../src/archive.ts';
import { openSources } from '../src/sources.ts';
import { sha256 } from '../src/util.ts';
import { type Files, folder, lib, put } from './helpers.ts';

// Files made this moment are not trusted yet, so the clock runs ahead.
let ahead = 60_000;
const now = Date.now.bind(Date);
vi.spyOn(Date, 'now').mockImplementation(() => now() + ahead);

const known = (...ids: string[]) =>
  JSON.stringify(ids.map((id) => ({ id, title: id, identify: { path: 'id.txt', sha256: sha256(id) } })));
const workspace = (files: Files = {}) =>
  folder({
    'sources.json': known('game', 'zip', 'part'),
    'sources/open-northland/deer.txt': 'our deer',
    ...files,
  });
/** Every file of every source with its sum; each sum must be that of the content. */
function look(root: string, fresh = false): Record<string, string> {
  const sources = openSources(root, fresh);
  const out: Record<string, string> = {};
  for (const [id, source] of sources.open)
    for (const entry of source.entries) {
      const { size, sha256: sum } = entry.measure();
      const data = entry.read();
      assert.deepEqual([size, sum], [data.length, sha256(data)], `${id}:${entry.path}`);
      out[`${id}:${entry.path}`] = data.toString('latin1');
    }
  sources.keep();
  return out;
}
/** Change what is kept, with a right checksum of its own. */
function forge(root: string, change: (body: string) => string) {
  const kept = join(root, '.cache/sources');
  for (const name of readdirSync(kept)) {
    const body = change(readFileSync(join(kept, name), 'utf8').slice(65));
    writeFileSync(join(kept, name), `${sha256(body)}\n${body}`);
  }
}
const measured = (root: string, id: string, path: string) =>
  openSources(root).open.get(id)?.get(path)?.measure().sha256;

test('the kept sums are used, unless the listing is damaged, of other code or not wanted', () => {
  const root = workspace();
  look(root);
  const right = sha256('our deer');
  const wrong = 'f'.repeat(64);
  forge(root, (body) => body.replace(right, wrong));
  assert.equal(measured(root, 'open-northland', 'deer.txt'), wrong);
  assert.equal(openSources(root, true).open.get('open-northland')?.get('deer.txt')?.measure().sha256, right);
  const kept = join(root, '.cache/sources');
  for (const spoil of [
    (body: string) => body.replace(wrong, `0${wrong.slice(1)}`),
    (body: string) => body.slice(0, -20),
    () => '',
  ]) {
    for (const name of readdirSync(kept))
      writeFileSync(join(kept, name), spoil(readFileSync(join(kept, name), 'utf8')));
    assert.equal(measured(root, 'open-northland', 'deer.txt'), right);
  }
  look(root);
  forge(root, (body) => body.replace(right, wrong).replace(/"key":"./, '"key":"x'));
  assert.equal(measured(root, 'open-northland', 'deer.txt'), right);
  rmSync(join(root, '.cache'), { recursive: true });
  assert.equal(measured(root, 'open-northland', 'deer.txt'), right);
});

test('a changed, new, renamed and deleted file of a folder is noticed', () => {
  const root = workspace({
    'sources/game/id.txt': 'game',
    'sources/game/a.txt': 'one',
    'sources/game/sub/b.txt': 'two',
  });
  look(root);
  // The same length, and the time put back.
  const file = join(root, 'sources/game/a.txt');
  const { atime, mtime } = statSync(file);
  writeFileSync(file, 'ONE');
  utimesSync(file, atime, mtime);
  assert.equal(look(root)['game:a.txt'], 'ONE');
  put(root, { 'sources/game/sub/c.txt': 'three' });
  assert.equal(look(root)['game:sub/c.txt'], 'three');
  renameSync(join(root, 'sources/game/sub/c.txt'), join(root, 'sources/game/sub/b.txt'));
  assert.deepEqual(look(root), {
    'open-northland:deer.txt': 'our deer',
    'game:id.txt': 'game',
    'game:a.txt': 'ONE',
    'game:sub/b.txt': 'three',
  });
  rmSync(join(root, 'sources/game/sub'), { recursive: true });
  assert.equal(look(root)['game:sub/b.txt'], undefined);
  // Another edition put in its place.
  put(root, { 'sources/game/id.txt': 'gamf' });
  assert.match(openSources(root).missing.get('game') ?? '', /another edition/);
  put(root, { 'sources/game/id.txt': 'game' });
  assert.equal(look(root)['game:id.txt'], 'game');
});

test('archives are listed again when they change', async () => {
  const root = workspace({
    'sources/game/id.txt': 'game',
    'sources/game/data0001.lib': lib({ 'x.txt': 'old', 'y.txt': 'why' }),
  });
  const zip = (files: Files) =>
    writeZip(join(root, 'sources/zip.zip'), Object.keys(files), (path) => Buffer.from(files[path] as string));
  await zip({ 'top/id.txt': 'zip', 'top/in.lib': lib({ 'deep.txt': 'deep' }), 'top/z.txt': 'zed' });
  const first = {
    'open-northland:deer.txt': 'our deer',
    'game:id.txt': 'game',
    'game:x.txt': 'old',
    'game:y.txt': 'why',
    'zip:deep.txt': 'deep',
    'zip:id.txt': 'zip',
    'zip:z.txt': 'zed',
  };
  assert.deepEqual(look(root), first);
  assert.deepEqual(look(root), first);
  put(root, { 'sources/game/data0001.lib': lib({ 'x.txt': 'new', 'y.txt': 'why' }) });
  // A later archive goes over an earlier one.
  put(root, { 'sources/game/data0002.lib': lib({ 'y.txt': 'because' }) });
  await zip({ 'top/id.txt': 'zip', 'top/q.txt': 'cue' });
  const second = look(root);
  assert.deepEqual(second, {
    'open-northland:deer.txt': 'our deer',
    'game:id.txt': 'game',
    'game:x.txt': 'new',
    'game:y.txt': 'because',
    'zip:id.txt': 'zip',
    'zip:q.txt': 'cue',
  });
  assert.deepEqual(look(root, true), second);
});

test('changes of a partial source and of sources.local.json are noticed', () => {
  const root = workspace({
    'far/one/a.txt': 'a',
    'far/two/b.txt': 'b',
    'far/game/id.txt': 'game',
    'far/game/g.txt': 'here',
    'sources/game/id.txt': 'game',
  });
  const local = (value: unknown) => put(root, { 'sources.local.json': JSON.stringify(value) });
  local({ part: { partial: ['far/one', 'far/two'] } });
  assert.equal(look(root)['part:b.txt'], 'b');
  put(root, { 'far/two/b.txt': 'B', 'far/one/c.txt': 'c' });
  assert.deepEqual([look(root)['part:b.txt'], look(root)['part:c.txt']], ['B', 'c']);
  local({ part: { partial: ['far/one'] }, game: 'far/game' });
  const after = look(root);
  assert.deepEqual([after['part:b.txt'], after['game:g.txt']], [undefined, 'here']);
  local({ part: { partial: ['far/none'] } });
  assert.match(openSources(root).missing.get('part') ?? '', /does not exist/);
});

test('a file changed a moment ago is not trusted yet', () => {
  const root = workspace();
  ahead = 0;
  look(root);
  forge(root, (body) => {
    assert.doesNotMatch(body, /deer/);
    return body;
  });
  ahead = 60_000;
});

test('a source that changes during a run stops it', () => {
  const root = workspace({ 'sources/game/id.txt': 'game', 'sources/game/data.lib': lib({ 'x.txt': 'old' }) });
  const game = openSources(root).open.get('game');
  put(root, { 'sources/game/id.txt': 'GAME', 'sources/game/data.lib': lib({ 'x.txt': 'new' }) });
  assert.throws(() => game?.get('id.txt')?.read(), /changed while it was read/);
  assert.throws(() => game?.get('x.txt')?.read(), /changed while it was read/);
});
