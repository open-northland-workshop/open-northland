/** Replace numbered frames of a sprite library with frames of another. */
import { type Bob, EMPTY, type Library, MASK, pictureOf } from './bmd.ts';

export interface Move {
  readonly to: number;
  readonly count: number;
  /** The first frame taken, or nothing to leave the slots empty. */
  readonly from: number | undefined;
}

/** `412-419 = 0-7`, `5 = 3` or `9-10 = empty`. */
export function parseMove(line: string): Move {
  const parts = /^(\d+)(?:-(\d+))? = (?:(empty)|(\d+)(?:-(\d+))?)$/.exec(line);
  if (!parts) throw new Error(`not a list of frames: ${line}`);
  const [, first, last = first, empty, source, end = source] = parts;
  const count = Number(last) - Number(first) + 1;
  if (count < 1 || (!empty && Number(end) - Number(source) + 1 !== count))
    throw new Error(`the two sides differ in length: ${line}`);
  return { to: Number(first), count, from: empty ? undefined : Number(source) };
}

export function moveFrames(target: Library, source: Library | undefined, map: readonly string[]): Library {
  const bobs: (Bob | undefined)[] = [...target.bobs];
  const written = new Set<number>();
  for (const line of map) {
    const { to, count, from } = parseMove(line);
    for (let i = 0; i < count; i++) {
      const slot = to + i - target.first;
      if (slot < 0) throw new Error(`the library starts at frame ${target.first}: ${line}`);
      if (written.has(slot)) throw new Error(`frame ${to + i} is set twice`);
      written.add(slot);
      const bob = from === undefined ? EMPTY : source?.bobs[from + i - source.first];
      if (!bob) throw new Error(`the other library has no frame ${(from ?? 0) + i}`);
      bobs[slot] = bob;
    }
  }
  return { first: target.first, bobs: Array.from(bobs, (bob) => bob ?? EMPTY) };
}

const sameLines = (a: Bob, b: Bob): boolean =>
  a.lines.every((line, i) => {
    const other = b.lines[i];
    return line && other ? line.x === other.x && line.data.equals(other.data) : line === other;
  });
export const sameBob = (a: Bob, b: Bob): boolean =>
  a.type === b.type &&
  (!a.type ||
    (a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height && sameLines(a, b)));

/** The lines that make each slot of a list of `[slot, frame]` pairs, in ranges. */
export function mapOf(pairs: readonly (readonly [slot: number, frame: number | undefined])[]): string[] {
  const out: string[] = [];
  const range = (from: number, count: number) => (count === 1 ? `${from}` : `${from}-${from + count - 1}`);
  for (let i = 0; i < pairs.length; ) {
    const [slot, frame] = pairs[i] as (typeof pairs)[number];
    let n = 1;
    for (; i + n < pairs.length; n++) {
      const [nextSlot, nextFrame] = pairs[i + n] as (typeof pairs)[number];
      if (nextSlot !== slot + n || nextFrame !== (frame === undefined ? undefined : frame + n)) break;
    }
    out.push(`${range(slot, n)} = ${frame === undefined ? 'empty' : range(frame, n)}`);
    i += n;
  }
  return out;
}

/** The part of a frame's pixels that has the same colour at the same place in another frame. */
export function sharedPixels(frame: Bob, other: Bob): number {
  if (!frame.type || !other.type || frame.type === MASK || other.type === MASK) return 0;
  const a = pictureOf(frame);
  const b = pictureOf(other);
  let drawn = 0;
  let same = 0;
  for (let y = 0; y < a.height; y++)
    for (let x = 0; x < a.width; x++) {
      const i = y * a.width + x;
      if (!a.drawn[i]) continue;
      drawn++;
      const column = x + a.x - b.x;
      const row = y + a.y - b.y;
      if (column < 0 || row < 0 || column >= b.width || row >= b.height) continue;
      const j = row * b.width + column;
      if (b.drawn[j] && b.colours[j] === a.colours[i]) same++;
    }
  return drawn ? same / drawn : 0;
}

/** Redrawn frames share next to nothing with the frame they replace; edited ones keep most of it. */
const REPEATS = 0.1;
export const repeatedFrames = (old: Library, next: Library): { frame: number; share: number }[] =>
  next.bobs.flatMap((bob, i) => {
    const before = old.bobs[i];
    const share = before && before !== bob ? sharedPixels(bob, before) : 0;
    return share > REPEATS ? [{ frame: next.first + i, share }] : [];
  });
