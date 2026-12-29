import { bobOf, pictureOf, readBmd, writeBmd } from '../src/bmd.ts';
import { at } from '../src/util.ts';
import type { Files } from './index.ts';

/** A palette holds a ramp of this many shades, dark to light, for each material. */
const SHADES = 16;

/** A sprite library, `name`, whose frames `first` to `last` have other shades of the same materials. */
export function frameShades(files: Files, options: unknown): Map<string, Buffer> {
  const { name, first, last, shades } = (options ?? {}) as Record<string, unknown>;
  if (typeof name !== 'string' || !/^\w+\.bmd$/.test(name)) throw new Error('expected the name of a library');
  if (!Number.isInteger(first) || !Number.isInteger(last)) throw new Error('expected first and last frame');
  const colours = Uint8Array.from({ length: 256 }, (_, i) => i);
  for (const [ramp, list] of Object.entries((shades ?? {}) as Record<string, unknown>)) {
    const values = String(list).split(' ').map(Number);
    if (
      !/^(\d|1[0-5])$/.test(ramp) ||
      values.length !== SHADES ||
      !values.every((shade) => Number.isInteger(shade) && shade >= 0 && shade < SHADES)
    )
      throw new Error(`expected ${SHADES} shades for the ramp ${ramp}`);
    colours.set(
      values.map((shade) => Number(ramp) * SHADES + shade),
      Number(ramp) * SHADES,
    );
  }
  const library = readBmd(files.only());
  const [from, to] = [(first as number) - library.first, (last as number) - library.first];
  if (from < 0 || to < from || to >= library.bobs.length) throw new Error(`no frames ${first}-${last}`);
  const bobs = library.bobs.map((bob, i) => {
    if (i < from || i > to || !bob.type) return bob;
    const picture = pictureOf(bob);
    return bobOf({ ...picture, colours: picture.colours.map((colour) => at(colours, colour)) }, bob.type);
  });
  return new Map([[name, writeBmd({ ...library, bobs })]]);
}
