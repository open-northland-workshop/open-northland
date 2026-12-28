import { bobOf, COLOUR, MASK, pictureOf, readBmd, writeBmd } from '../src/bmd.ts';
import { at } from '../src/util.ts';
import type { Files } from './index.ts';

/** Screen pixels from one wall piece to the next along each line of the map: half nodes of 17, rows of 19. */
const LINES = { h: { x: 11 * 17, y: 3 * 19 }, v: { x: 7 * 17, y: -5 * 19 } } as const;
/** Columns of a wall piece's left and right end pillar, read off the pictures. */
const PILLARS = { h: [24, 38], v: [38, 18] } as const;
/** Where in a wall's width its lowest pixels lie on the ground edge of the brick face. */
const BRICK = [0.25, 0.75] as const;
/** Columns of a wall's shadow kept under each pillar. */
const PILLAR_SHADOW = 70;

interface Point {
  readonly x: number;
  readonly y: number;
}
const plus = (a: Point, b: Point): Point => ({ x: a.x + b.x, y: a.y + b.y });
const minus = (a: Point, b: Point): Point => ({ x: a.x - b.x, y: a.y - b.y });
/** The nearest whole number, the even one of two as near. */
const whole = (value: number): number => {
  const down = Math.floor(value);
  const rest = value - down;
  return rest > 0.5 || (rest === 0.5 && down % 2 !== 0) ? down + 1 : down;
};

/** Pixels placed relative to the piece's anchor. */
class Layer {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly colours: Uint8Array;
  readonly drawn: Uint8Array;
  constructor(x: number, y: number, width: number, height: number) {
    this.x = x;
    this.y = y;
    this.width = width;
    this.height = height;
    this.colours = new Uint8Array(width * height);
    this.drawn = new Uint8Array(width * height);
  }
  put(x: number, y: number, from: Layer, index: number): void {
    const to = (y - this.y) * this.width + x - this.x;
    this.colours[to] = at(from.colours, index);
    this.drawn[to] = 1;
  }
  /** Calls with the place of every drawn pixel. */
  each(visit: (x: number, y: number, index: number) => void): void {
    for (const [i, on] of this.drawn.entries())
      if (on) visit(this.x + (i % this.width), this.y + Math.floor(i / this.width), i);
  }
  /** The drawn pixels, each put elsewhere, in the box they then fill. */
  placed(move: (x: number, y: number) => Point | undefined): Layer {
    return stack([this], move);
  }
  columns(from: number, to: number): Layer {
    return this.placed((x, y) => (x >= from && x < to ? { x, y } : undefined));
  }
  moved(by: Point): Layer {
    const out = new Layer(this.x + whole(by.x), this.y + whole(by.y), this.width, this.height);
    out.colours.set(this.colours);
    out.drawn.set(this.drawn);
    return out;
  }
  /**
   * Each column moved down by `slope` a column from `pivot`, so that no pixel is resampled. The box keeps room
   * for every column's whole height, and the open door is placed by its corner.
   */
  slanted(slope: number, pivot: number): Layer {
    const down = Array.from({ length: this.width }, (_, column) => whole((this.x + column - pivot) * slope));
    const top = Math.min(...down);
    const out = new Layer(this.x, this.y + top, this.width, this.height + Math.max(...down) - top);
    this.each((x, y, index) => out.put(x, y + at(down, x - this.x), this, index));
    return out;
  }
  lowest(column: number): Point {
    for (let row = this.height - 1; row >= 0; row--)
      if (this.drawn[row * this.width + column]) return { x: this.x + column, y: this.y + row };
    throw new Error('a column of the wall is empty');
  }
  /** The ground edge of a door panel. */
  base(): readonly [Point, Point] {
    const inset = Math.max(2, Math.floor(this.width / 8));
    return [this.lowest(inset), this.lowest(this.width - 1 - inset)];
  }
  /** A picture of two panels, cut in its widest gap or in the middle. */
  halves(): readonly [Layer, Layer] {
    const filled = new Array<boolean>(this.width).fill(false);
    this.each((x) => {
      filled[x - this.x] = true;
    });
    let best: readonly [number, number] | undefined;
    for (let start = 0, column = 0; column <= this.width; column++) {
      if (column < this.width && !filled[column]) continue;
      // Of gaps as wide the last one counts.
      if (column > start && (!best || column - start >= best[1] - best[0])) best = [start, column];
      start = column + 1;
    }
    const cut = this.x + Math.floor(best ? (best[0] + best[1]) / 2 : this.width / 2);
    return [this.columns(this.x, cut), this.columns(cut, this.x + this.width)];
  }
}

/** Layers painted in order. */
function stack(
  layers: readonly Layer[],
  move: (x: number, y: number) => Point | undefined = (x, y) => ({ x, y }),
): Layer {
  let [left, top, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const layer of layers)
    layer.each((x, y) => {
      const to = move(x, y);
      if (!to) return;
      left = Math.min(left, to.x);
      top = Math.min(top, to.y);
      right = Math.max(right, to.x);
      bottom = Math.max(bottom, to.y);
    });
  if (right < left) throw new Error('nothing is drawn');
  const out = new Layer(left, top, right - left + 1, bottom - top + 1);
  for (const layer of layers)
    layer.each((x, y, index) => {
      const to = move(x, y);
      if (to) out.put(to.x, to.y, layer, index);
    });
  return out;
}

/** A picture and its shadow. */
type Pair = readonly [Layer, Layer];

/** Panels laid end to end along a line, in the middle of the span. */
function between([from, to]: readonly [Point, Point], panels: readonly Pair[], line: Point): Pair[] {
  let next: Point = { x: 0, y: 0 };
  let end = next;
  const laid = panels.map((panel): Pair => {
    const [left, right] = panel[0].base();
    const edge = minus(right, left);
    const slope = line.y / line.x - edge.y / edge.x;
    const by = minus(next, left);
    end = plus(next, { x: edge.x, y: (edge.x * line.y) / line.x });
    next = plus(end, { x: 1, y: 0 });
    return [panel[0].slanted(slope, left.x).moved(by), panel[1].slanted(slope, left.x).moved(by)];
  });
  const shift = { x: (from.x + to.x) / 2 - end.x / 2, y: (from.y + to.y) / 2 - end.y / 2 };
  return laid.map(([body, shadow]) => [body.moved(shift), shadow.moved(shift)]);
}

/** The end pillars of a wall piece with their shadows, and the ground between them. */
function frame([wall, shadow]: Pair, [first, last]: readonly [number, number]) {
  const right = wall.x + wall.width;
  const [a, b] = BRICK.map((part) => wall.lowest(whole(wall.width * part))) as [Point, Point];
  const ground = (x: number): Point => ({ x, y: a.y + ((b.y - a.y) * (x - a.x)) / (b.x - a.x) });
  const shadowEnd = shadow.x + shadow.width;
  return {
    span: [ground(wall.x + first), ground(right - last)] as const,
    bodies: [wall.columns(wall.x, wall.x + first), wall.columns(right - last, right)],
    shadows: [
      shadow.columns(shadow.x, shadow.x + PILLAR_SHADOW),
      shadow.columns(shadowEnd - PILLAR_SHADOW, shadowEnd),
    ],
  };
}

/**
 * A gate for the stone wall on each line of the map, closed and open, as `<name>.bmd` and its shadows: the end
 * pillars of the wall piece with the iron door between them. The game has the closed door along one line and its
 * open leaves along the other, so each gate takes the panels that already lie its way.
 */
export function stoneGate(files: Files, options: unknown): Map<string, Buffer> {
  const { library, name, wall, door } = (options ?? {}) as Record<string, unknown>;
  const numbers = (value: unknown, keys: readonly string[]) =>
    keys.map((key) => {
      const bob = (value as Record<string, unknown> | undefined)?.[key];
      if (!Number.isInteger(bob)) throw new Error(`expected the number of a frame: ${key}`);
      return bob as number;
    });
  if (typeof library !== 'string' || typeof name !== 'string')
    throw new Error('expected a library and a name');
  const [body, shadow] = [readBmd(files.read(`${library}.bmd`)), readBmd(files.read(`${library}_s.bmd`))];
  const pair = (bob: number): Pair => {
    const [first, second] = [body, shadow].map((from) => {
      const found = from.bobs[bob - from.first];
      if (!found?.type) throw new Error(`no frame ${bob}`);
      const picture = pictureOf(found);
      return Object.assign(new Layer(picture.x, picture.y, picture.width, picture.height), {
        colours: picture.colours,
        drawn: picture.drawn,
      });
    });
    return [first as Layer, second as Layer];
  };
  const [horizontal, vertical] = numbers(wall, ['h', 'v']).map(pair) as [Pair, Pair];
  const [closed, open] = numbers(door, ['closed', 'open']).map(pair) as [Pair, Pair];
  const picture = (panels: readonly Pair[], { bodies, shadows }: ReturnType<typeof frame>): Pair => [
    stack([...panels.map(([one]) => one), ...bodies]),
    stack([...panels.map(([, one]) => one), ...shadows]),
  ];

  const h = frame(horizontal, PILLARS.h);
  const inPlace = between(h.span, [closed], LINES.h);
  const [placed] = inPlace[0] as Pair;
  const by = { x: placed.x - closed[0].x, y: placed.y - closed[0].y };
  const v = frame(vertical, PILLARS.v);
  const leaves = open[0].halves().map((leaf, i): Pair => [leaf, at(open[1].halves(), i)]);
  const hinged: Pair = [closed[0].halves()[1], closed[1].halves()[1]];
  const hinge = hinged[0].base()[1];
  const gates: Pair[] = [
    picture(inPlace, h),
    picture([[open[0].moved(by), open[1].moved(by)]], h),
    picture(between(v.span, leaves, LINES.v).reverse(), v),
    picture(
      v.span.map((post): Pair => [hinged[0].moved(minus(post, hinge)), hinged[1].moved(minus(post, hinge))]),
      v,
    ),
  ];
  const write = (kind: number, side: 0 | 1) =>
    writeBmd({ first: 0, bobs: gates.map((gate) => bobOf(gate[side], kind)) });
  return new Map([
    [`${name}.bmd`, write(COLOUR, 0)],
    [`${name}_s.bmd`, write(MASK, 1)],
  ]);
}
