/** Programs that build one thing of the pack, on made-up sources. */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import { bobOf, COLOUR, MASK, type Picture, pictureOf, readBmd, writeBmd } from '../src/bmd.ts';
import { kept } from '../src/cache.ts';
import { audible } from '../steps/film.ts';
import { stoneGate } from '../steps/stone-gate.ts';

test('a silent tail is no part of a track, a pause is', () => {
  const log = (...lines: string[]) => ['  Duration: 00:01:10.50, start: 0.0', ...lines].join('\n');
  assert.equal(audible(log()), 70.5);
  assert.equal(audible(log('silence_start: 10', 'silence_end: 12.5 | silence_duration: 2.5')), 70.5);
  assert.equal(audible(log('silence_start: 10', 'silence_end: 12.5', 'silence_start: 65.25')), 65.25);
  assert.equal(audible(log('silence_start: 65.25', 'silence_end: 70.49')), 65.25);
  assert.throws(() => audible('no film'), /how long/);
});

test('a program with its own file of code is run again only when what it read changes', () => {
  const root = mkdtempSync(join(tmpdir(), 'pack-test-'));
  try {
    let [content, runs] = ['a', 0];
    const make = () =>
      kept(
        root,
        ['x'],
        () => Buffer.from(content),
        (read) => new Map([['out', Buffer.concat([read('in'), Buffer.from(`${++runs}`)])]]),
        'steps/film.ts',
      );
    assert.equal(String(make().get('out')), 'a1');
    assert.equal(String(make().get('out')), 'a1');
    content = 'b';
    assert.equal(String(make().get('out')), 'b2');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

/** A filled band of `width` columns whose top edge falls by `slope` a column. */
function band(
  colour: number,
  x: number,
  y: number,
  width: number,
  height: number,
  slope: number,
  gap?: readonly [number, number],
): Picture {
  const drop = (column: number) => Math.round(column * slope);
  const lowest = Math.min(0, drop(width - 1));
  const rows = height + Math.abs(drop(width - 1));
  const [colours, drawn] = [new Uint8Array(width * rows), new Uint8Array(width * rows)];
  for (let column = 0; column < width; column++) {
    if (gap && column >= gap[0] && column < gap[1]) continue;
    for (let row = 0; row < height; row++) {
      const at = (row + drop(column) - lowest) * width + column;
      colours[at] = colour;
      drawn[at] = 1;
    }
  }
  return { x, y, width, height: rows, colours, drawn };
}

test('a stone gate is the wall\u2019s pillars with the door between them, on both lines', () => {
  const pictures = [
    band(1, -90, -60, 180, 40, 57 / 187),
    band(2, -60, -60, 130, 40, -95 / 119),
    band(3, -40, -50, 80, 40, 57 / 187, [38, 42]),
    band(4, -40, -50, 80, 40, -95 / 119, [36, 44]),
  ];
  const library = (kind: number) =>
    writeBmd({ first: 5, bobs: pictures.map((picture) => bobOf(picture, kind)) });
  const files: Record<string, Buffer> = { 'a/walls.bmd': library(COLOUR), 'a/walls_s.bmd': library(MASK) };
  const read = (path: string) => files[path] ?? assert.fail(path);
  const options = { library: 'a/walls', name: 'gate', wall: { h: 5, v: 6 }, door: { closed: 7, open: 8 } };
  const made = stoneGate({ only: () => assert.fail(), read }, options);
  assert.deepEqual([...made.keys()], ['gate.bmd', 'gate_s.bmd']);
  const gates = readBmd(made.get('gate.bmd') as Buffer).bobs.map(pictureOf);
  const shown = gates.map(({ colours, drawn }) => [...new Set(colours.filter((_, i) => drawn[i]))].sort());
  // Closed and open on the wall's line, then on the other, where the open leaves close the gate.
  assert.deepEqual(shown, [
    [1, 3],
    [1, 4],
    [2, 4],
    [2, 3],
  ]);
  assert.deepEqual([gates[0]?.x, gates[0]?.width], [-90, 180]);
  assert.throws(
    () => stoneGate({ only: () => assert.fail(), read }, { ...options, wall: { h: 5 } }),
    /number of a frame: v/,
  );
});
