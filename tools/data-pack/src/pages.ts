/**
 * The pixel patch of a `.pcx` page: the lines of a sprite library's patch without a frame, with `x,y`
 * from the top left corner, and `palette 12: 10 20 30` for a colour of the palette.
 */
import { type Page, readPcx, writePcx } from '../steps/pcx.ts';
import { type Bob, bobOf, COLOUR, type Library, pictureOf } from './bmd.ts';
import { applyPixelPatch, makePixelPatch, spellOut } from './pixels.ts';

const FRAME = '@ 0  ';
const libraryOf = ({ width, height, pixels }: Page): Library => ({
  first: 0,
  bobs: [
    bobOf(
      {
        x: 0,
        y: 0,
        width,
        height,
        colours: Uint8Array.from(pixels),
        drawn: new Uint8Array(width * height).fill(1),
      },
      COLOUR,
    ),
  ],
});

export const samePage = (a: Buffer, b: Buffer): boolean => makePagePatch(a, b).length === 0;

export function makePagePatch(old: Buffer, next: Buffer): string[] {
  const [a, b] = [readPcx(old), readPcx(next)];
  if (a.width !== b.width || a.height !== b.height)
    throw new Error(`the picture is ${b.width} by ${b.height} pixels instead of ${a.width} by ${a.height}`);
  const colours = Array.from(
    { length: 256 },
    (_, i) =>
      [a, b].map(({ palette }) => [...palette.subarray(i * 3, i * 3 + 3)].join(' ')) as [string, string],
  );
  return [
    ...colours.flatMap(([before, after], i) => (before === after ? [] : [`palette ${i}: ${after}`])),
    ...makePixelPatch(libraryOf(a), libraryOf(b)).map((line) => line.slice(FRAME.length)),
  ];
}

/** The lines of the pixels, packed ones written out; colours of the palette are left out. */
export const spellOutPage = (old: Buffer, patch: readonly string[]): string[] =>
  spellOut(
    libraryOf(readPcx(old)),
    patch.filter((line) => !line.startsWith('palette ')).map((line) => FRAME + line),
  );

export function applyPagePatch(old: Buffer, patch: readonly string[]): Buffer {
  const page = readPcx(old);
  const palette = Uint8Array.from(page.palette);
  const pixels: string[] = [];
  for (const line of patch) {
    const [, index, ...colour] = /^palette (\d{1,3}): (\d{1,3}) (\d{1,3}) (\d{1,3})$/.exec(line) ?? [];
    if (index === undefined) pixels.push(FRAME + line);
    else if ([index, ...colour].some((value) => Number(value) > 255))
      throw new Error(`not a colour: ${line}`);
    else palette.set(colour.map(Number), Number(index) * 3);
  }
  const [bob] = applyPixelPatch(libraryOf(page), pixels).bobs as [Bob];
  const { x, y, width, height, colours, drawn } = pictureOf(bob);
  if (x || y || width !== page.width || height !== page.height || drawn.includes(0))
    throw new Error('the patch leaves the picture');
  return writePcx({ width, height, pixels: colours, palette });
}
