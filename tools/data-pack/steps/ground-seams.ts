/**
 * Joins ground pages at the edges of their blocks. A material is a set of slanted blocks of 3 by 4 cells;
 * laid out side by side they tile a plane. A band over each block edge is replaced by patches of the same
 * material's block interiors, chosen by the least error on the patch's rim and cut in along the paths of
 * least error (image quilting).
 */
import { at } from '../src/util.ts';
import { Random } from './random.ts';
import type { Section } from './sections.ts';

export const TILE = 64;
export const PAGE = 256;
const BLOCK = { columns: 3, rows: 4 };
const FIRST_COLUMN = [0, 1, 1, 2];
/** Side of a patch, the rim its cuts run in, the step along an edge, patches tried, width of a cut's blend. */
const PATCH = 52;
const RIM = 18;
const STEP = 13;
const TRIED = 1500;
const BLEND = 2;
/** Patches are taken at every third pixel. */
const GRID = 3;
/** How the search for a patch goes through the rim: every so many pixels, and how many values between checks. */
const SPREAD = 61;
const CHECKED = 48;

const shear = (row: number) => Math.floor((row + 1) / 2);
const modulo = (value: number, by: number) => ((value % by) + by) % by;
const range = (from: number, to: number, step = 1) =>
  Array.from({ length: Math.max(0, Math.ceil((to - from) / step)) }, (_, i) => from + i * step);

interface Cell {
  readonly page: string;
  readonly x: number;
  readonly y: number;
}
/** The first value of a line `key value ...`, or the quoted values. */
const field = (lines: readonly string[], key: string) =>
  lines.find((line) => line.toLowerCase().startsWith(`${key.toLowerCase()} `))?.slice(key.length + 1) ?? '';
const quoted = (value: string) => value.split('"').filter((_, i) => i % 2);

/** Where each cell of a material's blocks lies, by `block x,block y,column,row`. */
function cellsOf(patterns: readonly Section[], material: string): Map<string, Cell> {
  const cells = new Map<string, Cell>();
  for (const { lines } of patterns) {
    if (!quoted(field(lines, 'EditGroups')).includes(material)) continue;
    const name = / (\d)(\d) (\d\d) (\d\d)(?: [a-z])?$/.exec(quoted(field(lines, 'EditName'))[0] ?? '');
    if (!name) continue;
    const [bx, by, numbered, row] = name.slice(1).map(Number) as [number, number, number, number];
    const page = /([^\\/]+)\.pcx$/i.exec(quoted(field(lines, 'GfxTexture'))[0] ?? '')?.[1]?.toLowerCase();
    const [x, y] = field(lines, 'GfxCoordsA').split(' ').map(Number);
    if (!page || x === undefined || y === undefined)
      throw new Error(`a pattern of ${material} without a picture`);
    cells.set(`${bx},${by},${numbered - at(FIRST_COLUMN, row)},${row}`, { page, x, y });
  }
  return cells;
}

class Plane {
  readonly columns: number;
  readonly rows: number;
  readonly #blocks: readonly [number, number];
  readonly #cells: readonly Cell[];
  /** The cells one after the other, row by row, each with its pixels' red, green and blue. */
  readonly #pixels: Float64Array;

  constructor(cells: ReadonlyMap<string, Cell>, read: (page: string) => Float64Array) {
    const keys = [...cells.keys()].map((key) => key.split(',').map(Number));
    const [nx, ny] = [0, 1].map((i) => Math.max(...keys.map((key) => at(key, i))) + 1) as [number, number];
    if (cells.size !== nx * ny * BLOCK.columns * BLOCK.rows || !cells.size)
      throw new Error('incomplete blocks');
    this.#blocks = [nx, ny];
    this.columns = nx * BLOCK.columns;
    this.rows = ny * BLOCK.rows;
    this.#cells = range(0, this.rows).flatMap((r) =>
      range(0, this.columns).map((c) => {
        const key = [
          Math.floor(c / BLOCK.columns),
          Math.floor(r / BLOCK.rows),
          c % BLOCK.columns,
          r % BLOCK.rows,
        ].join();
        const cell = cells.get(key);
        if (!cell) throw new Error('incomplete blocks');
        return cell;
      }),
    );
    this.#pixels = new Float64Array(this.#cells.length * TILE * TILE * 3);
    for (const [i, { page, x, y }] of this.#cells.entries()) {
      const from = read(page);
      for (let row = 0; row < TILE; row++) {
        const start = ((y + row) * PAGE + x) * 3;
        this.#pixels.set(from.subarray(start, start + TILE * 3), (i * TILE + row) * TILE * 3);
      }
    }
  }

  /** Where the pixel at x, y of the endless plane is kept. */
  #at(x: number, y: number): number {
    const row = Math.floor(y / TILE);
    const column = Math.floor(x / TILE) - shear(row);
    const cell = modulo(row, this.rows) * this.columns + modulo(column, this.columns);
    return ((cell * TILE + modulo(y, TILE)) * TILE + modulo(x, TILE)) * 3;
  }
  places(x0: number, y0: number): Int32Array {
    const out = new Int32Array(PATCH * PATCH);
    for (let y = 0; y < PATCH; y++)
      for (let x = 0; x < PATCH; x++) out[y * PATCH + x] = this.#at(x0 + x, y0 + y);
    return out;
  }
  read(x0: number, y0: number): Float64Array {
    const out = new Float64Array(PATCH * PATCH * 3);
    const places = this.places(x0, y0);
    for (let i = 0; i < places.length; i++)
      for (let c = 0; c < 3; c++) out[i * 3 + c] = this.#pixels[(places[i] as number) + c] as number;
    return out;
  }
  write(x0: number, y0: number, patch: Float64Array): void {
    for (const [i, to] of this.places(x0, y0).entries())
      for (let c = 0; c < 3; c++) this.#pixels[to + c] = at(patch, i * 3 + c);
  }

  /** Every place, on the grid, where a patch lies inside one block. */
  insides(): [x: number, y: number][] {
    const [nx, ny] = this.#blocks;
    const out: [number, number][] = [];
    for (const by of range(0, ny))
      for (const bx of range(0, nx))
        for (const dy of range(0, BLOCK.rows * TILE - PATCH + 1, GRID)) {
          const first = by * BLOCK.rows;
          const shears = range(
            first + Math.floor(dy / TILE),
            first + Math.floor((dy + PATCH - 1) / TILE) + 1,
          ).map(shear);
          const low = (bx * BLOCK.columns + Math.max(...shears)) * TILE;
          const high = ((bx + 1) * BLOCK.columns + Math.min(...shears)) * TILE;
          for (const x of range(low, high - PATCH + 1, GRID)) out.push([x, first * TILE + dy]);
        }
    return out;
  }
  /** Centres of the patches along every block edge. */
  edges(): [x: number, y: number][] {
    const out: [number, number][] = [];
    for (const r of range(0, this.rows, BLOCK.rows))
      for (const s of range(0, this.columns * TILE, STEP)) out.push([s + shear(r - 1) * TILE, r * TILE]);
    for (const r of range(0, this.rows))
      for (const c of range(0, this.columns, BLOCK.columns))
        for (const s of range(0, TILE, STEP)) out.push([(c + shear(r)) * TILE, r * TILE + s]);
    return out;
  }
  /** Puts the cells back into their pages. */
  store(pages: ReadonlyMap<string, Float64Array>): void {
    for (const [i, { page, x, y }] of this.#cells.entries())
      for (let row = 0; row < TILE; row++) {
        const start = (i * TILE + row) * TILE * 3;
        pages.get(page)?.set(this.#pixels.subarray(start, start + TILE * 3), ((y + row) * PAGE + x) * 3);
      }
  }
}

/** The path of least cost from the first row to the last, as a column of each row. */
function cut(cost: readonly Float64Array[]): number[] {
  const total: Float64Array[] = [];
  for (const row of cost) {
    const before = total.at(-1);
    total.push(
      before
        ? row.map(
            (value, x) =>
              value + Math.min(before[x - 1] ?? Infinity, at(before, x), before[x + 1] ?? Infinity),
          )
        : row,
    );
  }
  const least = (row: Float64Array, from: number, to: number) => {
    let best = from;
    for (let x = from + 1; x < Math.min(to, row.length); x++) if (at(row, x) < at(row, best)) best = x;
    return best;
  };
  const path: number[] = [];
  for (const row of total.reverse()) {
    const last = path.at(-1);
    path.push(last === undefined ? least(row, 0, row.length) : least(row, Math.max(0, last - 1), last + 2));
  }
  return path.reverse();
}

/** How much of the patch shows: 1 inside the four cuts through its rim, 0 outside. */
function shares(error: Float64Array): Float64Array {
  const out = new Float64Array(PATCH * PATCH).fill(1);
  const end = PATCH - 1;
  /** A pixel of the square turned left `turns` times, as its place in the square. */
  const turned = [
    (y: number, x: number) => y * PATCH + x,
    (y: number, x: number) => x * PATCH + end - y,
    (y: number, x: number) => (end - y) * PATCH + end - x,
    (y: number, x: number) => (end - x) * PATCH + y,
  ];
  for (const place of turned) {
    const path = cut(
      range(0, PATCH).map((y) => Float64Array.from(range(1, RIM), (x) => at(error, place(y, x)))),
    );
    for (const [y, column] of path.entries())
      for (let x = 0; x < PATCH; x++) {
        const share = Math.min(1, Math.max(0, (x - column - 1) / BLEND + 0.5));
        const i = place(y, x);
        out[i] = Math.min(at(out, i), share);
      }
  }
  return out;
}

/** The squared error of a patch's rim, or some number not below `limit` once it is not below it. */
function rimError(rims: Uint8Array, start: number, wanted: Float64Array, limit: number): number {
  let error = 0;
  for (let k = 0; k < wanted.length; ) {
    for (const end = Math.min(k + CHECKED, wanted.length); k < end; k++) {
      const step = (rims[start + k] as number) - (wanted[k] as number);
      error += step * step;
    }
    if (error >= limit) return error;
  }
  return error;
}

function join(plane: Plane): void {
  const random = new Random();
  const library = plane.insides().map(([x, y]) => Uint8Array.from(plane.read(x, y)));
  const rim = range(0, PATCH * PATCH).filter((i) => {
    const y = Math.floor(i / PATCH);
    const x = i % PATCH;
    return y < RIM || x < RIM || y >= PATCH - RIM || x >= PATCH - RIM;
  });
  // Pixels from all over the rim come first, so a patch that does not fit is given up early.
  const order = range(0, SPREAD).flatMap((first) =>
    range(first, rim.length, SPREAD).flatMap((i) => [0, 1, 2].map((c) => at(rim, i) * 3 + c)),
  );
  const rims = new Uint8Array(library.length * order.length);
  for (const [n, patch] of library.entries())
    for (const [k, i] of order.entries()) rims[n * order.length + k] = at(patch, i);
  for (const [x, y] of plane.edges()) {
    const [x0, y0] = [x - PATCH / 2, y - PATCH / 2];
    const target = plane.read(x0, y0);
    const wanted = Float64Array.from(order, (i) => at(target, i));
    let best = -1;
    let least = Number.POSITIVE_INFINITY;
    for (const spot of random.choose(library.length, Math.min(TRIED, library.length))) {
      const error = rimError(rims, spot * order.length, wanted, least);
      if (error < least) [least, best] = [error, spot];
    }
    if (best < 0) throw new Error('no block holds a whole patch');
    const patch = at(library, best);
    const error = Float64Array.from(range(0, PATCH * PATCH), (i) =>
      [0, 1, 2].reduce((sum, c) => sum + (at(patch, i * 3 + c) - at(target, i * 3 + c)) ** 2, 0),
    );
    const share = shares(error);
    plane.write(
      x0,
      y0,
      target.map(
        (old, i) => old * (1 - at(share, Math.floor(i / 3))) + at(patch, i) * at(share, Math.floor(i / 3)),
      ),
    );
  }
}

/** The pages of the materials with their block edges joined, by name; colours are not rounded. */
export function joinedPages(
  patterns: readonly Section[],
  materials: readonly string[],
  read: (page: string) => Float64Array,
): Map<string, Float64Array> {
  const pages = new Map<string, Float64Array>();
  for (const material of materials) {
    const cells = cellsOf(patterns, material);
    const names = new Set([...cells.values()].map(({ page }) => page));
    for (const name of names) {
      if (pages.has(name)) throw new Error(`${material} shares ${name} with an earlier material`);
      pages.set(name, Float64Array.from(read(name)));
    }
    let plane: Plane;
    try {
      plane = new Plane(cells, (name) => pages.get(name) as Float64Array);
    } catch (error) {
      throw new Error(`${material}: ${(error as Error).message}`);
    }
    join(plane);
    plane.store(pages);
  }
  return pages;
}
