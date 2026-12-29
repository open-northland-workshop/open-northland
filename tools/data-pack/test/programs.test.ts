/** Programs that build one thing of the pack, on made-up sources. */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inflateSync } from 'node:zlib';
import { test } from 'vitest';
import { bobOf, COLOUR, MASK, type Picture, pictureOf, readBmd, writeBmd } from '../src/bmd.ts';
import { kept } from '../src/cache.ts';
import { campaignPictures } from '../steps/campaign-pictures.ts';
import { audible } from '../steps/film.ts';
import { frameShades } from '../steps/frame-shades.ts';
import { writePcx } from '../steps/pcx.ts';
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

const square = (side: number, colours: Uint8Array): Picture => ({
  x: 0,
  y: 0,
  width: side,
  height: side,
  colours,
  drawn: new Uint8Array(side * side).fill(1),
});
const filesOf = (files: Record<string, Buffer>, only?: Buffer) => ({
  only: () => only as Buffer,
  read: (path: string) => files[path] as Buffer,
});

test('only the named frames get other shades, and only of the named materials', () => {
  const bob = bobOf(square(2, Uint8Array.of(16, 31, 32, 5)), COLOUR);
  const library = writeBmd({ first: 10, bobs: [bob, bob, bob] });
  const options = (shades: string, first = 11, last = 11) => ({
    name: 'a.bmd',
    first,
    last,
    shades: { 1: shades },
  });
  const shades = '3 1 2 3 4 5 6 7 8 9 10 11 12 13 14 14';
  const made = readBmd(frameShades(filesOf({}, library), options(shades)).get('a.bmd') as Buffer);
  assert.equal(made.first, 10);
  assert.deepEqual(
    made.bobs.map((one) => [...pictureOf(one).colours]),
    [
      [16, 31, 32, 5],
      [19, 30, 32, 5],
      [16, 31, 32, 5],
    ],
  );
  assert.throws(() => frameShades(filesOf({}, library), options('1 2')), /expected 16 shades for the ramp 1/);
  assert.throws(() => frameShades(filesOf({}, library), options(shades, 11, 13)), /no frames 11-13/);
});

test('a hole is cut out of a campaign picture with a soft edge', () => {
  const palette = new Uint8Array(768).fill(9);
  const files = filesOf({
    'a.bmd': writeBmd({ first: 0, bobs: [bobOf(square(9, new Uint8Array(81).fill(1)), COLOUR)] }),
    'a.pcx': writePcx({ width: 1, height: 1, pixels: new Uint8Array(1), palette }),
  });
  const picture = (rows: string) =>
    campaignPictures(files, {
      library: 'a.bmd',
      palette: 'a.pcx',
      frames: { map: 0 },
      holes: { map: { top: 3, rows } },
    }).get('map.png') as Buffer;
  const png = picture('0-1,5-8 0-1,5-8 0-1,5-8 0-1,5-8 0-1,5-8 0-1,5-8');
  const start = png.indexOf('IDAT') + 4;
  const pixels = inflateSync(png.subarray(start, start + png.readUInt32BE(start - 8)));
  const cover = (x: number, y: number) => pixels[y * 37 + 1 + x * 4 + 3] as number;
  assert.deepEqual([cover(8, 8), cover(3, 0)], [0, 255]);
  assert.ok(cover(5, 8) > 0 && cover(5, 8) < cover(4, 8) && cover(4, 8) < 255);
  assert.throws(() => picture('0-9'), /no columns 0-9 to cut out of row 3/);
});
