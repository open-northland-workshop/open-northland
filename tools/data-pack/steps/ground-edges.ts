/** The edges of the grounds: pages of a colour picture and a mask of its coverage, 3 by 4 cells of 64 pixels. */
import { at } from '../src/util.ts';
import { PAGE, TILE } from './ground-seams.ts';
import { byte, round } from './pcx.ts';

/** The columns of an edge page the game reads. */
const COLUMNS = 3 * TILE;
const LAST = COLUMNS - 1;
/** The rows of cells whose last mask column may be dirty, and how far it then stands out from its neighbour. */
const DIRTY_ROWS = [1, 3];
const DIRTY = { step: 12, times: 3 };
/** The cells of a ground page its blocks show; some pages are blank in the others. */
const SHOWN = [
  [0, 0],
  [1, 0],
  [2, 0],
  [1, 1],
  [2, 1],
  [3, 1],
  [1, 2],
  [2, 2],
  [3, 2],
  [2, 3],
  [3, 3],
  [0, 3],
] as const;
/** Pixels from the rim where the ground's own page starts to show, and where it is alone. */
const FADE = [2, 11] as const;
/** The brightness from which a pixel is no cliff, and over how much below it that fades. */
const CLIFF = { light: 165, fade: 20 };
const LIGHT = [0.299, 0.587, 0.114] as const;
/** Water over the coverage of the mask: where it thins out, where it is wet, and how dark the wet line is. */
const WATER = { rim: [0.22, 0.62], wet: [0.22, 0.55], dark: 0.72 } as const;

const limit = (value: number) => Math.min(1, Math.max(0, value));
function smooth([low, high]: readonly [number, number], value: number): number {
  const t = limit((value - low) / (high - low));
  return t * t * (3 - 2 * t);
}

/** The mask with each dirty piece of its last column taken from the column beside it. */
export function cleanMask(mask: Uint8Array): Uint8Array {
  const out = Uint8Array.from(mask);
  for (const row of DIRTY_ROWS) {
    const step = (column: number) => {
      let sum = 0;
      for (let y = row * TILE; y < (row + 1) * TILE; y++)
        sum += Math.abs(at(mask, y * PAGE + column) - at(mask, y * PAGE + column - 1));
      return sum / TILE;
    };
    if (step(LAST) <= DIRTY.step + DIRTY.times * step(LAST - 1)) continue;
    for (let y = row * TILE; y < (row + 1) * TILE; y++) out[y * PAGE + LAST] = at(mask, y * PAGE + LAST - 1);
  }
  return out;
}

/** Each pixel's distance to the nearest uncovered one of its mask cell, up to the end of the fade. */
function rimDistance(mask: Uint8Array): Float64Array {
  const reach = FADE[1];
  const out = new Float64Array(mask.length).fill(reach);
  for (let y = 0; y < PAGE; y++)
    for (let x = 0; x < COLUMNS; x++) {
      if (at(mask, y * PAGE + x) >= 128) continue;
      const [top, left] = [y - (y % TILE), x - (x % TILE)];
      for (let v = Math.max(top, y - reach); v <= Math.min(top + TILE - 1, y + reach); v++)
        for (let u = Math.max(left, x - reach); u <= Math.min(left + TILE - 1, x + reach); u++) {
          const i = v * PAGE + u;
          out[i] = Math.min(at(out, i), Math.hypot(u - x, v - y));
        }
    }
  return out;
}

type Mean = readonly [number, number, number];
/** The mean colour of the pixels at these places of every page. */
function meanColour(pages: readonly Float64Array[], places: readonly number[]): Mean {
  return [0, 1, 2].map((c) => {
    let sum = 0;
    for (const page of pages) for (const i of places) sum += at(page, i * 3 + c);
    return sum / (pages.length * places.length);
  }) as unknown as Mean;
}
const everywhere = Array.from({ length: PAGE * PAGE }, (_, i) => i);
const shown = SHOWN.flatMap(([column, row]) =>
  Array.from(
    { length: TILE * TILE },
    (_, i) => (row * TILE + Math.floor(i / TILE)) * PAGE + column * TILE + (i % TILE),
  ),
);

/**
 * An edge moved by the mean difference between its inside and its ground. A `filled` edge also takes the
 * ground's first page away from the rim, and its dark cliff keeps its colour.
 */
export function toneEdge(
  edge: Float64Array,
  mask: Uint8Array,
  grounds: readonly Float64Array[],
  filled: boolean,
): Float64Array {
  const ground = meanColour(grounds, shown);
  const distance = rimDistance(mask);
  const inside = everywhere.filter((i) => i % PAGE < COLUMNS && at(distance, i) >= FADE[1]);
  if (!inside.length) throw new Error('the edge has no inside');
  const off = meanColour([edge], inside).map((value, c) => value - at(ground, c));
  const fill = at(grounds, 0);
  const middle = meanColour([fill], everywhere);
  const out = Float64Array.from(edge);
  for (const i of everywhere) {
    if (i % PAGE >= COLUMNS) continue;
    const bright = LIGHT.reduce((sum, weight, c) => sum + weight * at(edge, i * 3 + c), 0);
    const light = filled ? limit((bright - CLIFF.light) / CLIFF.fade + 1) : 1;
    const share = filled ? smooth(FADE, at(distance, i)) * light : 0;
    for (let c = 0; c < 3; c++) {
      const moved = at(edge, i * 3 + c) - at(off, c) * light;
      out[i * 3 + c] = moved * (1 - share) + (at(fill, i * 3 + c) - at(middle, c) + at(ground, c)) * share;
    }
  }
  return out;
}

/** The edge of deep water, over the coverage of shallow water's: it thins to a dark wet line. */
export function waterEdge(
  water: Float64Array,
  shallow: Uint8Array,
): { colours: Float64Array; mask: Uint8Array } {
  const colours = new Float64Array(water.length);
  const mask = new Uint8Array(shallow.length);
  for (const i of everywhere) {
    const x = i % PAGE;
    const cover = at(shallow, x === LAST ? i - 1 : i) / 255;
    const dark = WATER.dark + (1 - WATER.dark) * smooth(WATER.wet, cover);
    for (let c = 0; c < 3; c++) colours[i * 3 + c] = byte(at(water, i * 3 + c)) * dark;
    if (x < COLUMNS) mask[i] = round(smooth(WATER.rim, cover) * 255);
  }
  return { colours, mask };
}
