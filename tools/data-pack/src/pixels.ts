/**
 * The pixel patch of a sprite library. It gives new values only; what stood in the library already is
 * named by its place. Every line names a frame; coordinates are `x,y` from the frame's anchor.
 *
 *   @ 412  empty                       the frame draws nothing
 *   @ 412  type 1                      start from nothing, as colours (1), a shadow (2) or pairs (4)
 *   @ 412  copy 300                    start from frame 300 as it was before the patch
 *   @ 412  move 1 -2                   shift what the frame starts from
 *   @ 412  -5,-30: 17 18 19*4          colours from there to the right; `17/255` in a frame of pairs
 *   @ 412  -5,-30 clear 4              draw nothing on four pixels
 *   @ 412  -5,-30 copy 4,-30 x12       twelve pixels of what the frame starts from
 *   @ 412  42 pixels: AhXm...          all changed pixels of the frame in one line, see `packed.ts`
 */
import { readPcx } from '../steps/pcx.ts';
import { type Bob, bobOf, EMPTY, type Library, MASK, PAIR, pictureOf } from './bmd.ts';
import { sameBob } from './frames.ts';
import { type Edit, isPacked, packEdits, unpackEdits } from './packed.ts';
import { isOwn, type Sources } from './sources.ts';

/** A line starts at a column of ten bits. */
const MAX_SIDE = 1024;
/** How far a moved part of a frame is looked for, and from how many pixels on it is named, not repeated. */
const REACH = 12;
const MIN_COPY = 6;
/** This many pixels in a row with this many colours are no chance. */
const RUN = 8;
const RUN_COLOURS = 4;

/** Eight bytes as two numbers, to one of 2^24. */
const mix = (a: number, b: number): number => (Math.imul(a, 0x9e3779b1) ^ Math.imul(b, 0x85ebca6b)) >>> 8;

/** Pixels of one frame at their places from the anchor: nothing, or colour + 256 * second byte. */
class Canvas {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  readonly pixels: Int32Array;
  constructor(left: number, top: number, width: number, height: number) {
    this.left = left;
    this.top = top;
    this.width = width;
    this.height = height;
    this.pixels = new Int32Array(width * height).fill(-1);
  }
  private index(x: number, y: number): number {
    const column = x - this.left;
    const row = y - this.top;
    return column < 0 || row < 0 || column >= this.width || row >= this.height
      ? -1
      : row * this.width + column;
  }
  get(x: number, y: number): number {
    const i = this.index(x, y);
    return i < 0 ? -1 : (this.pixels[i] as number);
  }
  set(x: number, y: number, value: number) {
    const i = this.index(x, y);
    if (i >= 0) this.pixels[i] = value;
  }
}
interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}
function around(boxes: readonly Box[]): Box {
  const real = boxes.filter(({ width, height }) => width && height);
  if (!real.length) return { x: 0, y: 0, width: 0, height: 0 };
  const x = Math.min(...real.map((b) => b.x));
  const y = Math.min(...real.map((b) => b.y));
  return {
    x,
    y,
    width: Math.max(...real.map((b) => b.x + b.width)) - x,
    height: Math.max(...real.map((b) => b.y + b.height)) - y,
  };
}
function paint(bob: Bob, dx = 0, dy = 0, box: Box = { ...bob, x: bob.x + dx, y: bob.y + dy }): Canvas {
  const canvas = new Canvas(box.x, box.y, box.width, box.height);
  if (!bob.type) return canvas;
  const { x, y, width, height, colours, drawn, second } = pictureOf(bob);
  for (let row = 0; row < height; row++)
    for (let column = 0; column < width; column++) {
      const i = row * width + column;
      if (drawn[i])
        canvas.set(x + dx + column, y + dy + row, (colours[i] as number) + 256 * (second?.[i] ?? 0));
    }
  return canvas;
}
function bobFrom({ left, top, width, height, pixels }: Canvas, type: number): Bob {
  if (width > MAX_SIDE || height > MAX_SIDE)
    throw new Error(`a frame of ${width} by ${height} pixels is too large`);
  return bobOf(
    {
      x: left,
      y: top,
      width,
      height,
      colours: Uint8Array.from(pixels, (value) => (value < 0 ? 0 : value & 255)),
      drawn: Uint8Array.from(pixels, (value) => (value < 0 ? 0 : 1)),
      ...(type === PAIR ? { second: Uint8Array.from(pixels, (value) => (value < 0 ? 0 : value >> 8)) } : {}),
    },
    type,
  );
}
const tight = (bob: Bob): Bob => (bob.type ? bobOf(pictureOf(bob), bob.type) : EMPTY);
/** The same pixels at the same places, however the lines are packed and the box is cut. */
export const samePicture = (a: Bob, b: Bob): boolean => sameBob(a, b) || sameBob(tight(a), tight(b));
export const sameLibrary = (a: Library, b: Library): boolean =>
  a.first === b.first &&
  a.bobs.length === b.bobs.length &&
  a.bobs.every((bob, i) => samePicture(bob, b.bobs[i] as Bob));

interface Start {
  readonly frame: number;
  readonly dx: number;
  readonly dy: number;
}
/** Finds the frame another one was most likely drawn from, by the lines they share. */
class Finder {
  readonly library: Library;
  private rows: Map<string, [frame: number, x: number, y: number][]> | undefined;
  constructor(library: Library) {
    this.library = library;
  }
  private static *lines(bob: Bob): Generator<[key: string, x: number, y: number]> {
    if (!bob.type || bob.type === MASK) return;
    const { x, y, lines } = tight(bob);
    for (const [row, line] of lines.entries())
      if (line && line.data.length >= 8)
        yield [`${bob.type}${line.data.toString('latin1')}`, x + line.x, y + row];
  }
  best(bob: Bob): Start | undefined {
    if (!this.rows) {
      this.rows = new Map();
      for (const [frame, old] of this.library.bobs.entries())
        for (const [key, x, y] of Finder.lines(old)) {
          const list = this.rows.get(key);
          if (!list) this.rows.set(key, [[frame, x, y]]);
          else if (list.length < 64) list.push([frame, x, y]);
        }
    }
    const votes = new Map<string, number>();
    for (const [key, x, y] of Finder.lines(bob))
      for (const [frame, oldX, oldY] of this.rows.get(key) ?? []) {
        const vote = `${frame} ${x - oldX} ${y - oldY}`;
        votes.set(vote, (votes.get(vote) ?? 0) + 1);
      }
    const top = [...votes].reduce<[string, number]>((a, b) => (b[1] > a[1] ? b : a), ['', 0]);
    if (top[1] < 2) return undefined;
    const [frame = 0, dx = 0, dy = 0] = top[0].split(' ').map(Number);
    return { frame, dx, dy };
  }
}

const writePixel = (value: number, type: number): string =>
  type === PAIR ? `${value & 255}/${value >> 8}` : `${type === MASK ? 0 : value}`;
function writePixels(values: readonly number[], type: number): string {
  const out: string[] = [];
  for (let i = 0; i < values.length; ) {
    let n = 1;
    while (values[i + n] === values[i]) n++;
    out.push(writePixel(values[i] as number, type) + (n > 1 ? `*${n}` : ''));
    i += n;
  }
  return out.join(' ');
}

const spell = ({ x, y, count, pixels, from }: Edit, type: number): string =>
  `${x},${y}${pixels ? `: ${writePixels(pixels, type)}` : from ? ` copy ${from.x},${from.y} x${count}` : ` clear ${count}`}`;

/** One line for what was drawn into a frame: a single short row stays readable, the rest is packed. */
function pixelLines(before: Canvas, after: Canvas, type: number): string[] {
  const edits = pixelEdits(before, after, type);
  const [first] = edits;
  if (!first) return [];
  const packed = packEdits(edits, (x, y) => before.get(x, y), type);
  const row = spell(first, type);
  return [edits.length === 1 && row.length <= packed.length ? row : packed];
}

/** What turns what a frame starts from into the frame. */
function pixelEdits(before: Canvas, after: Canvas, type: number): Edit[] {
  const out: Edit[] = [];
  const same = (a: number, b: number) => (type === MASK ? a < 0 === b < 0 : a === b);
  const right = after.left + after.width;
  for (let y = after.top; y < after.top + after.height; y++) {
    let fresh: number[] = [];
    const flush = (to: number) => {
      if (fresh.length) out.push({ x: to - fresh.length, y, count: fresh.length, pixels: fresh });
      fresh = [];
    };
    const kept = (x: number) => same(before.get(x, y), after.get(x, y));
    let x = after.left;
    while (x < right) {
      if (kept(x)) {
        flush(x++);
        continue;
      }
      if (after.get(x, y) < 0) {
        flush(x);
        const start = x;
        while (x < right && !kept(x) && after.get(x, y) < 0) x++;
        out.push({ x: start, y, count: x - start });
        continue;
      }
      // A moved part may cover pixels that happen to be equal; the copy runs on over them.
      let best = { length: 0, x: 0, y: 0 };
      for (let dy = -REACH; type !== MASK && dy <= REACH; dy++)
        for (let dx = -REACH; dx <= REACH; dx++) {
          let n = 0;
          while (
            x + n < right &&
            after.get(x + n, y) >= 0 &&
            before.get(x + dx + n, y + dy) === after.get(x + n, y)
          )
            n++;
          while (n && kept(x + n - 1)) n--;
          if (n > best.length) best = { length: n, x: x + dx, y: y + dy };
        }
      const colours = new Set(Array.from({ length: best.length }, (_, i) => after.get(x + i, y))).size;
      if (best.length >= MIN_COPY && colours > 1) {
        flush(x);
        out.push({ x, y, count: best.length, from: { x: best.x, y: best.y } });
        x += best.length;
      } else fresh.push(after.get(x++, y));
    }
    flush(right);
  }
  return out;
}

export function makePixelPatch(old: Library, next: Library): string[] {
  if (old.first !== next.first)
    throw new Error(`the library starts at frame ${next.first} instead of ${old.first}`);
  if (next.bobs.length < old.bobs.length)
    throw new Error(
      `the library has ${next.bobs.length} frames instead of ${old.bobs.length}; empty frames instead of removing them`,
    );
  const finder = new Finder(old);
  const out: string[] = [];
  for (const [i, bob] of next.bobs.entries()) {
    const before = old.bobs[i] ?? EMPTY;
    const added = i >= old.bobs.length;
    if (samePicture(before, bob) && !(added && i === next.bobs.length - 1)) continue;
    const { type } = tight(bob);
    const write = (lines: readonly string[]) =>
      out.push(...lines.map((line) => `@ ${old.first + i}  ${line}`));
    if (!type) {
      write(['empty']);
      continue;
    }
    const from = (start: Start | undefined): string[] => {
      const base = start ? (old.bobs[start.frame] as Bob) : EMPTY;
      const { dx, dy } = start ?? { dx: 0, dy: 0 };
      const box = around([{ ...base, x: base.x + dx, y: base.y + dy }, bob]);
      const head = !start
        ? [`type ${type}`]
        : [
            ...(start.frame === i ? [] : [`copy ${old.first + start.frame}`]),
            ...(dx || dy ? [`move ${dx} ${dy}`] : []),
          ];
      return [...head, ...pixelLines(paint(base, dx, dy, box), paint(bob, 0, 0, box), type)];
    };
    const length = (lines: readonly string[]) => lines.reduce((sum, line) => sum + line.length + 8, 0);
    const own = from(before.type === type ? { frame: i, dx: 0, dy: 0 } : undefined);
    const found = finder.best(bob);
    const other = found && from(found);
    write(other && length(other) < length(own) ? other : own);
  }
  return out;
}

const LINE = /^@ (\d+) {2}(.+)$/;
const NUMBER = '(-?\\d{1,4})';
const AT = new RegExp(
  `^${NUMBER},${NUMBER}(?:: (.+)| clear (\\d{1,4})| copy ${NUMBER},${NUMBER} x(\\d{1,4}))$`,
);
const MOVE = new RegExp(`^move ${NUMBER} ${NUMBER}$`);

function readPixels(text: string, type: number): number[] {
  return text.split(' ').flatMap((part) => {
    const [, colour, second, times = '1'] = /^(\d+)(?:\/(\d+))?(?:\*(\d{1,4}))?$/.exec(part) ?? [];
    if (
      colour === undefined ||
      Number(colour) > 255 ||
      Number(second ?? 0) > 255 ||
      (type === PAIR) !== (second !== undefined)
    )
      throw new Error(`not a pixel of this frame: ${part}`);
    return new Array<number>(Number(times)).fill(Number(colour) + 256 * Number(second ?? 0));
  });
}

interface FramePatch {
  readonly frame: number;
  /** What the frame starts from, shifted by `dx` and `dy`; nothing for a frame that becomes empty. */
  readonly base: Bob | undefined;
  readonly dx: number;
  readonly dy: number;
  /** The lines before those of the pixels. */
  readonly head: readonly string[];
  readonly edits: readonly Edit[];
}

function readPatch(old: Library, patch: readonly string[]): FramePatch[] {
  const frames = new Map<number, string[]>();
  for (const line of patch) {
    const [, frame, rest] = LINE.exec(line) ?? [];
    if (!frame || !rest) throw new Error(`not a line of a pixel patch: ${line}`);
    const list = frames.get(Number(frame));
    if (list) list.push(rest);
    else frames.set(Number(frame), [rest]);
  }
  return [...frames].map(([frame, lines]) => {
    const slot = frame - old.first;
    if (slot < 0 || slot > old.bobs.length + 0xffff) throw new Error(`the library has no frame ${frame}`);
    const fail = (line: string): never => {
      throw new Error(`frame ${frame}: ${line}`);
    };
    let [dx, dy] = [0, 0];
    if (lines.includes('empty')) {
      if (lines.length > 1) fail('empty stands alone');
      return { frame, base: undefined, dx, dy, head: lines, edits: [] };
    }
    let base = old.bobs[slot] ?? EMPTY;
    let i = 0;
    const [, type] = /^type (\d)$/.exec(lines[i] ?? '') ?? [];
    const [, copy] = /^copy (\d+)$/.exec(lines[i] ?? '') ?? [];
    if (type) base = { ...EMPTY, type: Number(type) };
    if (copy) base = old.bobs[Number(copy) - old.first] ?? fail(`no frame ${copy} to copy`);
    if (type || copy) i++;
    const move = MOVE.exec(lines[i] ?? '');
    if (move) {
      [dx, dy] = [Number(move[1]), Number(move[2])];
      i++;
    }
    if (!base.type) fail('an empty frame needs a type or a copy first');
    const before = paint(base, dx, dy);
    const edits = lines.slice(i).flatMap((line): Edit[] => {
      if (isPacked(line))
        try {
          return unpackEdits(line, (x, y) => before.get(x, y), base.type);
        } catch (error) {
          return fail((error as Error).message);
        }
      const [, x, y, values, clear, fromX, fromY, times] = AT.exec(line) ?? fail(`not an edit here: ${line}`);
      const pixels = values ? readPixels(values, base.type) : undefined;
      const count = pixels?.length ?? Number(clear ?? times);
      if (!count) fail(`nothing to do: ${line}`);
      return [
        {
          x: Number(x),
          y: Number(y),
          count,
          ...(pixels ? { pixels } : {}),
          ...(fromX === undefined ? {} : { from: { x: Number(fromX), y: Number(fromY) } }),
        },
      ];
    });
    return { frame, base, dx, dy, head: lines.slice(0, i), edits };
  });
}

/** The patch with every packed line written out row by row. */
export const spellOut = (old: Library, patch: readonly string[]): string[] =>
  readPatch(old, patch).flatMap(({ frame, base, head, edits }) =>
    [...head, ...edits.map((edit) => spell(edit, base?.type ?? 0))].map((line) => `@ ${frame}  ${line}`),
  );

export function applyPixelPatch(old: Library, patch: readonly string[]): Library {
  const bobs: (Bob | undefined)[] = [...old.bobs];
  for (const { frame, base, dx, dy, edits } of readPatch(old, patch)) {
    const slot = frame - old.first;
    if (!base) {
      bobs[slot] = EMPTY;
      continue;
    }
    const box = around([
      { ...base, x: base.x + dx, y: base.y + dy },
      ...edits.map(({ x, y, count }) => ({ x, y, width: count, height: 1 })),
    ]);
    if (box.width > MAX_SIDE || box.height > MAX_SIDE)
      throw new Error(`frame ${frame}: ${box.width} by ${box.height} pixels are too many`);
    const before = paint(base, dx, dy, box);
    const canvas = paint(base, dx, dy, box);
    for (const { x, y, pixels, count, from } of edits)
      for (let n = 0; n < count; n++) {
        const value = from ? before.get(from.x + n, from.y) : (pixels?.[n] ?? -1);
        if (from && value < 0) throw new Error(`frame ${frame}: nothing to copy at ${from.x + n},${from.y}`);
        canvas.set(x + n, y, value);
      }
    bobs[slot] = bobFrom(canvas, base.type);
  }
  return { first: old.first, bobs: Array.from(bobs, (bob) => bob ?? EMPTY) };
}

/** All drawn pixels of a library, as a patch would give them. */
export function pixelsOf({ first, bobs }: Library): string[] {
  return bobs.flatMap((bob, i) => {
    if (!bob.type || bob.type === MASK) return [];
    const { left, top, width, height, pixels } = paint(bob);
    const out: string[] = [];
    for (let row = 0; row < height; row++)
      for (let from = 0; from < width; from++) {
        const start = from;
        while (from < width && (pixels[row * width + from] as number) >= 0) from++;
        if (from > start)
          out.push(
            `@ ${first + i}  ${left + start},${top + row}: ${writePixels([...pixels.subarray(row * width + start, row * width + from)], bob.type)}`,
          );
      }
    return out;
  });
}

export interface PixelPatch {
  readonly file: string;
  /** Spelled out. */
  readonly edits: readonly string[];
}
export interface PixelQuote {
  readonly file: string;
  readonly frame: number;
  readonly origin: string;
  /** Lines of the patch with pixels of the source in a row. */
  readonly lines: number;
}

/**
 * New pixels that stand in a row in a picture of a source, whichever it is. A packed line of a sprite
 * library keeps its pixels side by side, so those files are searched as they are. With `every` only each
 * n-th run is looked for, which finds the longer ones among very many.
 */
export function findPixelQuotes(patches: readonly PixelPatch[], sources: Sources, every = 1): PixelQuote[] {
  interface Needle {
    readonly bytes: Buffer;
    /** `patch frame line` */
    readonly places: Set<string>;
  }
  const byStart = new Map<number, Needle[]>();
  const known = new Map<string, Needle>();
  for (const [n, { edits }] of patches.entries())
    for (const [i, line] of edits.entries()) {
      const [, frame, values] = /^(?:@ (\d+) {2})?-?\d+,-?\d+: (.+)$/.exec(line) ?? [];
      if (!values) continue;
      const pair = values.includes('/');
      const pixels = readPixels(values, pair ? PAIR : 1);
      for (let at = 0; at + RUN <= pixels.length; at += every) {
        const run = pixels.slice(at, at + RUN);
        if (new Set(run.map((value) => value & 255)).size < RUN_COLOURS) continue;
        const bytes = Buffer.from(run.flatMap((value) => (pair ? [value & 255, value >> 8] : [value])));
        const key = bytes.toString('latin1');
        let needle = known.get(key);
        if (!needle) {
          needle = { bytes, places: new Set() };
          known.set(key, needle);
          const start = mix(bytes.readInt32LE(0), bytes.readInt32LE(4));
          const list = byStart.get(start);
          if (list) list.push(needle);
          else byStart.set(start, [needle]);
        }
        needle.places.add(`${n} ${frame ?? 0} ${i}`);
      }
    }
  if (!known.size) return [];
  const starts = new Uint8Array(0x1000000);
  for (const start of byStart.keys()) starts[start] = 1;
  const seen = new Set<string>();
  const best = new Map<string, PixelQuote>();
  for (const [id, source] of sources.open) {
    if (isOwn(id)) continue;
    for (const entry of source.entries) {
      const page = /\.pcx$/i.test(entry.path);
      if (!page && !/\.bmd$/i.test(entry.path)) continue;
      const sum = entry.measure().sha256;
      if (seen.has(sum)) continue;
      seen.add(sum);
      let data = entry.read();
      if (page)
        try {
          data = Buffer.from(readPcx(data).pixels);
        } catch {
          continue;
        }
      const hits = new Map<string, Set<string>>();
      let [low, high] = [0, 0];
      for (let end = 0; end < data.length; end++) {
        low = (low >>> 8) | (high << 24);
        high = (high >>> 8) | ((data[end] as number) << 24);
        const start = mix(low, high);
        const at = end - RUN + 1;
        if (!starts[start] || at < 0) continue;
        for (const { bytes, places } of byStart.get(start) ?? [])
          if (data.compare(bytes, 0, bytes.length, at, Math.min(at + bytes.length, data.length)) === 0)
            for (const place of places) {
              const frame = place.slice(0, place.lastIndexOf(' '));
              const lines = hits.get(frame);
              if (lines) lines.add(place);
              else hits.set(frame, new Set([place]));
            }
      }
      for (const [key, lines] of hits)
        if (lines.size > (best.get(key)?.lines ?? 0)) {
          const [n, frame] = key.split(' ').map(Number) as [number, number];
          best.set(key, {
            file: (patches[n] as PixelPatch).file,
            frame,
            origin: `${id}:${entry.path}`,
            lines: lines.size,
          });
        }
    }
  }
  return [...best.values()];
}
