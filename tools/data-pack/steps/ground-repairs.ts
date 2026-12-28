import { cleanMask, toneEdge, waterEdge } from './ground-edges.ts';
import { joinedPages, PAGE } from './ground-seams.ts';
import type { Files } from './index.ts';
import { byte, coloursOf, maskOf, type Page, pageOf, readPcx, writePcx } from './pcx.ts';
import { sectionsOf } from './sections.ts';

const PATTERNS = 'inis/patterns/pattern.cif';
const TEXTURES = 'bin/textures';

export interface GroundRepairs {
  /** The folder that holds `inis` and `bin`. */
  readonly root: string;
  /** Materials, by edit group, whose pages are joined at the block edges. */
  readonly join: readonly string[];
  /** Edges to bring to the colour of their ground, with the ground's pages. */
  readonly tone: Readonly<Record<string, readonly string[]>>;
  /** Of these, the edges that take their ground's page. */
  readonly fill: readonly string[];
  /** Edges to draw for a ground without one: the ground's page and the mask they follow. */
  readonly water: Readonly<Record<string, readonly [page: string, mask: string]>>;
  /** Masks whose dirty last column is cleaned. */
  readonly clean: readonly string[];
}

/** Repairs the ground pages of a game from their own pixels, in the game's own picture format. */
export function groundRepairs(files: Files, options: unknown): Map<string, Buffer> {
  const { root, join, tone, fill, water, clean } = options as GroundRepairs;
  if (!root || !join || !tone || !fill || !water || !clean)
    throw new Error('expected root, join, tone, fill, water and clean');
  const pictures = new Map<string, Page>();
  const picture = (name: string): Page => {
    const page = pictures.get(name) ?? readPcx(files.read(`${root}/${TEXTURES}/${name}.pcx`));
    if (page.width !== PAGE || page.height !== PAGE)
      throw new Error(`${name} is not ${PAGE} pixels wide and high`);
    pictures.set(name, page);
    return page;
  };
  const colours = (name: string) => coloursOf(picture(name));
  const joined = joinedPages(sectionsOf(files.read(`${root}/${PATTERNS}`)), join, colours);
  /** A page as the pack will show it, but for the reduction of its colours. */
  const ground = (name: string) => joined.get(name)?.map(byte) ?? colours(name);

  const out = new Map<string, Buffer>();
  const add = (name: string, page: Page) => {
    if (out.has(`${name}.pcx`)) throw new Error(`${name} is made twice`);
    out.set(`${name}.pcx`, writePcx(page));
  };
  const addColours = (name: string, values: Float64Array) => add(name, pageOf(PAGE, PAGE, values));
  for (const [name, values] of joined) addColours(name, values);
  for (const [name, grounds] of Object.entries(tone))
    addColours(
      name,
      toneEdge(colours(name), picture(`${name}_a`).pixels, grounds.map(ground), fill.includes(name)),
    );
  for (const [name, [page, mask]] of Object.entries(water)) {
    const edge = waterEdge(ground(page), picture(mask).pixels);
    addColours(name, edge.colours);
    add(`${name}_a`, maskOf(PAGE, PAGE, edge.mask));
  }
  for (const name of clean) {
    const mask = picture(name);
    const pixels = cleanMask(mask.pixels);
    if (Buffer.compare(pixels, mask.pixels) === 0) throw new Error(`${name} has nothing to clean`);
    add(name, { ...mask, pixels });
  }
  return out;
}
