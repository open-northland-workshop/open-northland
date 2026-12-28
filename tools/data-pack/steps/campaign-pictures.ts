import { type Library, pictureOf, readBmd } from '../src/bmd.ts';
import { at } from '../src/util.ts';
import type { Files } from './index.ts';
import { readPcx } from './pcx.ts';
import { writePng } from './png.ts';

interface Drawing {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly rgba: Uint8Array;
}
export interface CampaignPictures {
  readonly library: string;
  readonly palette: string;
  /** File names of single frames, such as `"map": 2`. */
  readonly frames?: Readonly<Record<string, number>>;
  /** The dotted way into each stage from the second on: a frame each, or frames that each hold the way so far. */
  readonly routes?: { readonly mode: 'segments' | 'cumulative'; readonly frames: readonly number[] };
}

function draw({ first, bobs }: Library, frame: number, palette: Uint8Array): Drawing {
  const bob = bobs[frame - first];
  if (!bob?.type) throw new Error(`no frame ${frame}`);
  const { x, y, width, height, colours, drawn, second } = pictureOf(bob);
  const rgba = new Uint8Array(width * height * 4);
  for (const [i, index] of colours.entries()) {
    // The second byte is how strongly the pixel covers what is below; at 0 it is as good as not drawn.
    const cover = drawn[i] ? (second?.[i] ?? 255) : 0;
    const from = cover ? index * 3 : 0;
    const colour = palette.subarray(from, from + 3);
    rgba.set(colour, i * 4);
    // Magenta marks what lies outside the picture.
    const outside = colour[0] === 255 && colour[1] === 0 && colour[2] === 255;
    rgba[i * 4 + 3] = outside ? 0 : cover;
  }
  return { x, y, width, height, rgba };
}

/** What a drawing covers and the one before it does not, cut to its bounds. */
function added(now: Drawing, before?: Drawing): Drawing {
  const covers = ({ x, y, width, height, rgba }: Drawing, sx: number, sy: number) =>
    sx >= x &&
    sy >= y &&
    sx < x + width &&
    sy < y + height &&
    at(rgba, ((sy - y) * width + sx - x) * 4 + 3) > 0;
  const kept: [x: number, y: number][] = [];
  for (let y = now.y; y < now.y + now.height; y++)
    for (let x = now.x; x < now.x + now.width; x++)
      if (covers(now, x, y) && !(before && covers(before, x, y))) kept.push([x, y]);
  if (!kept.length) throw new Error('a route frame adds nothing');
  const xs = kept.map(([x]) => x);
  const left = xs.reduce((a, b) => Math.min(a, b));
  const top = at(kept, 0)[1];
  const width = xs.reduce((a, b) => Math.max(a, b)) - left + 1;
  const height = (kept.at(-1)?.[1] ?? top) - top + 1;
  const rgba = new Uint8Array(width * height * 4);
  for (const [x, y] of kept) {
    const from = ((y - now.y) * now.width + x - now.x) * 4;
    rgba.set(now.rgba.subarray(from, from + 4), ((y - top) * width + x - left) * 4);
  }
  return { x: left, y: top, width, height, rgba };
}

/** Pictures of the campaign screen, as PNG, from the library the game's menu draws. */
export function campaignPictures(files: Files, options: unknown): Map<string, Buffer> {
  const { library, palette, frames, routes } = (options ?? {}) as CampaignPictures;
  if (!library || !palette) throw new Error('expected a library and a palette');
  const bobs = readBmd(files.read(library));
  const colours = readPcx(files.read(palette)).palette;
  const out = new Map<string, Buffer>();
  const add = (name: string, { width, height, rgba }: Drawing) =>
    out.set(`${name}.png`, writePng(width, height, rgba));
  for (const [name, frame] of Object.entries(frames ?? {})) add(name, draw(bobs, frame, colours));
  let before: Drawing | undefined;
  for (const [i, frame] of (routes?.frames ?? []).entries()) {
    const now = draw(bobs, frame, colours);
    add(`route-${String(i + 2).padStart(2, '0')}`, added(now, before));
    if (routes?.mode === 'cumulative') before = now;
  }
  return out;
}
