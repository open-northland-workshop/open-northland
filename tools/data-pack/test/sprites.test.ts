/** Sprite libraries and the programs that make them, on made-up pictures. */
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { type Bob, bobOf, COLOUR, EMPTY, MASK, pictureOf, readBmd, writeBmd } from '../src/bmd.ts';
import { mapOf, moveFrames, parseMove, repeatedFrames } from '../src/frames.ts';
import { reduceColours } from '../steps/colours.ts';
import { cultures1Sprites } from '../steps/cultures1-sprites.ts';

/** Rows of digits, a space where nothing is drawn. */
function bob(rows: string[], x: number, y: number, type = COLOUR): Bob {
  const width = Math.max(...rows.map((row) => row.length));
  const all = [...rows.map((row) => row.padEnd(width)).join('')];
  const colours = Uint8Array.from(all, (c) => Number(c));
  return bobOf(
    { x, y, width, height: rows.length, colours, drawn: Uint8Array.from(all, (c) => (c === ' ' ? 0 : 1)) },
    type,
  );
}
const rowsOf = (from: Bob): string[] => {
  const { width, height, colours, drawn } = pictureOf(from);
  return Array.from({ length: height }, (_, y) =>
    Array.from({ length: width }, (_, x) => (drawn[y * width + x] ? colours[y * width + x] : ' ')).join(''),
  );
};
/** The same library as Cultures 1 stored it. */
function cultures1(data: Buffer): Buffer {
  const u32 = (...values: number[]) => Buffer.from(new Uint32Array(values).buffer);
  const count = data.readUInt32LE(12);
  const blocks: Buffer[] = [];
  for (let at = 36; at < data.length; ) {
    const size = data.readUInt32LE(at + 8);
    blocks.push(data.subarray(at + 12, at + 12 + size));
    at += 12 + size;
  }
  const [records, packed, words] = blocks as [Buffer, Buffer, Buffer];
  const wide = Buffer.concat(
    Array.from({ length: count }, (_, i) => Buffer.concat([records.subarray(i * 24, i * 24 + 24), u32(0)])),
  );
  const lines = words.length / 4;
  return Buffer.concat([
    u32(25, 0, count, packed.length, lines, lines, 0, 0),
    ...[wide, packed, words].flatMap((b) => [u32(10, b.length), b]),
  ]);
}

test('a picture is cut to what it draws and read back, in both formats', () => {
  const wide = `1${' '.repeat(200)}2${'3'.repeat(300)}`;
  const bobs = [
    bob(['     ', '  12 ', '     ', ' 3  4', '     '], -5, -9),
    EMPTY,
    bob([' 1', '1'], 2, 3, MASK),
    bob([wide], 0, 0),
  ];
  assert.deepEqual([bobs[0]?.x, bobs[0]?.y, rowsOf(bobs[0] as Bob)], [-4, -8, [' 12 ', '    ', '3  4']]);
  const data = writeBmd({ first: 0, bobs });
  for (const stored of [data, cultures1(data)]) {
    const read = readBmd(stored).bobs;
    assert.deepEqual(
      read.map((b) => [b.type, b.x, b.y]),
      bobs.map((b) => [b.type, b.x, b.y]),
    );
    assert.deepEqual(rowsOf(read[0] as Bob), [' 12 ', '    ', '3  4']);
    assert.deepEqual(rowsOf(read[3] as Bob), [wide]);
    assert.deepEqual(writeBmd({ first: 0, bobs: read }), data);
  }
  assert.throws(() => readBmd(Buffer.alloc(40)), /not a sprite library/);
  assert.throws(() => pictureOf({ ...(bobs[0] as Bob), type: 3 }), /type 3/);
});

test('few colours stay exact, many are reduced to the limit', () => {
  const few = reduceColours(
    new Map([
      [0xff0000, 5],
      [0x0000ff, 1],
    ]),
    2,
  );
  assert.deepEqual(few.palette, [
    [0, 0, 255],
    [255, 0, 0],
  ]);
  assert.deepEqual(
    [...few.indexOf],
    [
      [0x0000ff, 0],
      [0xff0000, 1],
    ],
  );
  const grey = new Map(Array.from({ length: 100 }, (_, i) => [i * 0x010101, 1 + (i % 3)]));
  const { palette, indexOf } = reduceColours(grey, 10);
  assert.equal(palette.length, 10);
  for (const [code, index] of indexOf) assert.ok(Math.abs((code & 255) - (palette[index]?.[0] ?? -99)) <= 8);
});

test('objects of Cultures 1 keep their shape, get a shared palette and shadows without the body', () => {
  const table = Buffer.alloc(4 + 1318 * 2);
  table.writeUInt32LE(2);
  table.write('hut', 4 + 1318);
  table.set([30, 20, 10, 0, 60, 50, 40, 0], 4 + 1318 + 294 + 4); // colours 1 and 2 as blue, green, red
  const files = new Map([
    ['data_v/ve_graphics/remaptables/remaptables.cdf', table],
    [
      'data_v/ve_graphics/bobmanager/huts_packed.bmd',
      cultures1(writeBmd({ first: 0, bobs: [EMPTY, bob(['12', '22'], -1, -2)] })),
    ],
    [
      'data_v/ve_graphics/bobmanager/huts_masked.bmd',
      cultures1(writeBmd({ first: 0, bobs: [EMPTY, bob(['000', '000'], 0, -1, MASK)] })),
    ],
  ]);
  const read = (path: string) => files.get(path) ?? assert.fail(path);
  const make = (...frames: string[]) =>
    cultures1Sprites({ read, only: () => assert.fail() }, { name: 'huts', frames });
  const made = make('huts 1 hut 10 20');
  assert.deepEqual(
    [...made.keys()],
    ['bobs/ls_huts.bmd', 'bobs/ls_huts_s.bmd', 'palettes/landscapes/huts.pcx'],
  );
  const [body] = readBmd(made.get('bobs/ls_huts.bmd') as Buffer).bobs as [Bob];
  assert.deepEqual([body.x, body.y, rowsOf(body)], [10, 20, ['01', '11']]);
  assert.deepEqual(
    [...(made.get('palettes/landscapes/huts.pcx') as Buffer).subarray(-768, -762)],
    [10, 20, 30, 40, 50, 60],
  );
  const [shadow] = readBmd(made.get('bobs/ls_huts_s.bmd') as Buffer).bobs as [Bob];
  assert.deepEqual([shadow.type, shadow.x, shadow.y, rowsOf(shadow)], [MASK, 11, 21, [' 00', '000']]);
  assert.throws(() => make('huts 0 hut 0 0'), /no frame huts 0/);
  assert.throws(() => make('huts 1 tent 0 0'), /no palette tent/);
  assert.throws(() => make('huts one'), /not a frame/);
});

test('frames move between libraries by ranges', () => {
  const library = (...names: string[]) => ({
    first: 0,
    bobs: names.map((name) => (name ? bob([name], 0, 0) : EMPTY)),
  });
  const names = (from: { bobs: readonly Bob[] }) => from.bobs.map((b) => (b.type ? rowsOf(b)[0] : ''));
  const base = library('1', '2', '3');
  const moved = moveFrames(base, library('7', '8', '9'), ['0 = 2', '4-5 = 0-1', '1 = empty']);
  assert.deepEqual(names(moved), ['9', '', '3', '', '7', '8']);
  assert.deepEqual(names(moveFrames(base, undefined, ['0-1 = empty'])), ['', '', '3']);
  assert.throws(() => moveFrames(base, undefined, ['0 = 1']), /no frame 1/);
  assert.throws(() => moveFrames(base, base, ['0 = 1', '0 = 2']), /set twice/);
  assert.throws(() => parseMove('0-1 = 5-7'), /differ in length/);
  assert.throws(() => parseMove('0 - 1'), /not a list of frames/);
  assert.deepEqual(
    mapOf([
      [0, 2],
      [1, 3],
      [2, undefined],
      [3, undefined],
      [5, 5],
    ]),
    ['0-1 = 2-3', '2-3 = empty', '5 = 5'],
  );
});

test('an edited frame is told from a new one', () => {
  const old = { first: 0, bobs: [bob(['1234567890'], 0, 0), bob(['11'], 0, 0)] };
  const next = { first: 0, bobs: [bob(['1234567899'], 0, 0), bob(['22'], 0, 0), bob(['11'], 0, 0)] };
  assert.deepEqual(repeatedFrames(old, next), [{ frame: 0, share: 0.9 }]);
  assert.deepEqual(repeatedFrames(old, old), []);
});
