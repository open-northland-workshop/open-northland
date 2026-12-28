import { bobOf, COLOUR, EMPTY, MASK, pictureOf, readBmd, writeBmd } from '../src/bmd.ts';
import { at } from '../src/util.ts';
import { type Colour, reduceColours } from './colours.ts';
import type { Files } from './index.ts';

const BOBS = 'data_v/ve_graphics/bobmanager';
const PALETTES = 'data_v/ve_graphics/remaptables/remaptables.cdf';
const COLOURS = 256;
/** A record of the palette file: name, a table this does not need, and colours as blue, green, red, 0. */
const RECORD = { size: 1318, name: 30, colours: 294 };

function namedPalette(data: Buffer, wanted: string): Colour[] {
  for (let i = 0; i < data.readUInt32LE(0); i++) {
    const start = 4 + i * RECORD.size;
    const name = data.toString('latin1', start, start + RECORD.name).replace(/\0.*$/s, '');
    if (name !== wanted) continue;
    return Array.from({ length: COLOURS }, (_, n) => {
      const from = start + RECORD.colours + n * 4;
      return [at(data, from + 2), at(data, from + 1), at(data, from)];
    });
  }
  throw new Error(`no palette ${wanted}`);
}
function picturePalette(data: Buffer): Colour[] {
  const start = data.length - COLOURS * 3;
  if (data[start - 1] !== 12) throw new Error('no palette at the end of the picture');
  return Array.from({ length: COLOURS }, (_, n) => [
    at(data, start + n * 3),
    at(data, start + n * 3 + 1),
    at(data, start + n * 3 + 2),
  ]);
}

/** An 8-bit PCX of 2 by 2 pixels, which is how the games keep a palette. */
function palettePicture(colours: readonly Colour[]): Buffer {
  const header = Buffer.alloc(128);
  header.set([10, 5, 1, 8]);
  for (const [i, value] of [0, 0, 1, 1, 1, 1].entries()) header.writeUInt16LE(value, 4 + i * 2);
  header[65] = 1;
  header.writeUInt16LE(2, 66);
  header.writeUInt16LE(1, 68);
  const palette = Buffer.alloc(COLOURS * 3);
  for (const [i, colour] of colours.entries()) palette.set(colour, i * 3);
  return Buffer.concat([header, Buffer.from([0xc2, 0, 0xc2, 0, 12]), palette]);
}

/**
 * Objects of Cultures 1 as one library of the later games, its shadows and its palette. Each frame is
 * `<library> <bob> <palette> <x> <y>`: the palette by name or as a picture's path, then where the
 * frame's top left corner goes. The frames together keep the 256 colours that serve them best.
 */
export function cultures1Sprites(files: Files, options: unknown): Map<string, Buffer> {
  const { name, frames } = (options ?? {}) as { name?: unknown; frames?: unknown };
  if (typeof name !== 'string' || !/^\w+$/.test(name) || !Array.isArray(frames) || !frames.length)
    throw new Error('expected a name and a list of frames');
  const libraries = new Map<string, ReturnType<typeof readBmd>>();
  const palettes = new Map<string, Colour[]>();
  const cached = <T>(map: Map<string, T>, key: string, make: () => T): T => {
    if (!map.has(key)) map.set(key, make());
    return map.get(key) as T;
  };
  const library = (id: string) => cached(libraries, id, () => readBmd(files.read(`${BOBS}/${id}.bmd`)));
  const bodies = frames.map((line) => {
    const parts = /^(\S+) (\d+) (\S+) (-?\d+) (-?\d+)$/.exec(String(line));
    if (!parts) throw new Error(`not a frame: ${line}`);
    const [id, bob, palette, x, y] = parts.slice(1) as [string, string, string, string, string];
    const find = (kind: string) => {
      const { first, bobs } = library(`${id}_${kind}`);
      return bobs[Number(bob) - first];
    };
    const source = find('packed');
    if (!source?.type) throw new Error(`no frame ${id} ${bob}`);
    const table = cached(palettes, palette, () =>
      /\.pcx$/i.test(palette)
        ? picturePalette(files.read(palette))
        : namedPalette(files.read(PALETTES), palette),
    );
    const body = pictureOf(source);
    // Two corners: that of what the frame draws goes to x and y, and the shadow keeps its place to it.
    const drawn = bobOf(body, COLOUR);
    return { body, move: { x: Number(x) - drawn.x, y: Number(y) - drawn.y }, table, shadow: find('masked') };
  });

  const counts = new Map<number, number>();
  const codeOf = ([r, g, b]: Colour) => r * 65536 + g * 256 + b;
  for (const { body, table } of bodies)
    for (const [i, on] of body.drawn.entries()) {
      if (!on) continue;
      const code = codeOf(at(table, at(body.colours, i)));
      counts.set(code, (counts.get(code) ?? 0) + 1);
    }
  const { palette, indexOf } = reduceColours(counts, COLOURS);

  const out = bodies.map(({ body, move, table, shadow }) => {
    const index = table.map((colour) => indexOf.get(codeOf(colour)) ?? 0);
    const placed = {
      ...body,
      x: body.x + move.x,
      y: body.y + move.y,
      colours: body.colours.map((c) => at(index, c)),
    };
    if (!shadow?.type) return { body: bobOf(placed, COLOUR), shadow: EMPTY };
    const dark = pictureOf(shadow);
    // The later games draw a shadow over what stands on it, so it leaves out the body's own pixels.
    const drawn = dark.drawn.map((on, i) => {
      const x = (i % dark.width) + dark.x - body.x;
      const y = Math.floor(i / dark.width) + dark.y - body.y;
      const inside = x >= 0 && y >= 0 && x < body.width && y < body.height;
      return on && !(inside && body.drawn[y * body.width + x]) ? 1 : 0;
    });
    return {
      body: bobOf(placed, COLOUR),
      shadow: bobOf({ ...dark, x: dark.x + move.x, y: dark.y + move.y, drawn }, MASK),
    };
  });
  return new Map([
    [`bobs/ls_${name}.bmd`, writeBmd({ first: 0, bobs: out.map(({ body }) => body) })],
    [`bobs/ls_${name}_s.bmd`, writeBmd({ first: 0, bobs: out.map(({ shadow }) => shadow) })],
    [`palettes/landscapes/${name}.pcx`, palettePicture(palette)],
  ]);
}
