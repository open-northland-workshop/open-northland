export type Colour = readonly [red: number, green: number, blue: number];

interface Shade {
  readonly code: number;
  readonly colour: Colour;
  readonly count: number;
}
const ROUNDS = 12;

/** The mean of the shades, each as often as it is used. */
function mean(shades: readonly Shade[]): Colour {
  let total = 0;
  const sum = [0, 0, 0];
  for (const { colour, count } of shades) {
    total += count;
    for (const channel of [0, 1, 2] as const)
      sum[channel] = (sum[channel] as number) + colour[channel] * count;
  }
  return sum.map((value) => Math.round(value / total)) as unknown as Colour;
}
function spread(shades: readonly Shade[]): { channel: 0 | 1 | 2; error: number } {
  let total = 0;
  let best: { channel: 0 | 1 | 2; error: number } = { channel: 0, error: -1 };
  for (const { count } of shades) total += count;
  for (const channel of [0, 1, 2] as const) {
    let sum = 0;
    let squares = 0;
    for (const { colour, count } of shades) {
      sum += colour[channel] * count;
      squares += colour[channel] ** 2 * count;
    }
    const error = squares - sum ** 2 / total;
    if (error > best.error) best = { channel, error };
  }
  return best;
}

/**
 * At most `limit` colours for a picture that uses each colour (red, green, blue in one number) so often.
 * Few enough stay as they are. Otherwise the group of shades with the largest error is split until
 * there are enough groups, and the groups then settle around their means.
 */
export function reduceColours(
  counts: ReadonlyMap<number, number>,
  limit: number,
): { palette: Colour[]; indexOf: Map<number, number> } {
  const shades = [...counts]
    .sort(([a], [b]) => a - b)
    .map(([code, count]): Shade => ({ code, count, colour: [code >> 16, (code >> 8) & 255, code & 255] }));
  let palette = shades.map(({ colour }) => colour);
  if (palette.length > limit) {
    const groups = [{ shades, ...spread(shades) }];
    while (groups.length < limit) {
      let worst = 0;
      for (const [i, group] of groups.entries()) if (group.error > (groups[worst]?.error ?? 0)) worst = i;
      const { shades: all, channel } = groups[worst] as (typeof groups)[number];
      const middle = mean(all)[channel];
      const sorted = [...all].sort((a, b) => a.colour[channel] - b.colour[channel] || a.code - b.code);
      let cut = sorted.findIndex(({ colour }) => colour[channel] > middle);
      if (cut <= 0) cut = sorted.length >> 1;
      const halves = [sorted.slice(0, cut), sorted.slice(cut)].filter((half) => half.length);
      if (halves.length < 2) break;
      groups.splice(worst, 1, ...halves.map((half) => ({ shades: half, ...spread(half) })));
    }
    palette = groups.map((group) => mean(group.shades));
    for (let round = 0; round < ROUNDS; round++) {
      const near = palette.map((): Shade[] => []);
      for (const shade of shades) near[nearest(palette, shade.colour)]?.push(shade);
      palette = palette.map((colour, i) => (near[i]?.length ? mean(near[i]) : colour));
    }
    const seen = new Set<string>();
    palette = palette.filter((colour) => !seen.has(String(colour)) && seen.add(String(colour)));
    palette.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
  }
  return { palette, indexOf: new Map(shades.map(({ code, colour }) => [code, nearest(palette, colour)])) };
}
function nearest(palette: readonly Colour[], [red, green, blue]: Colour): number {
  let best = 0;
  let least = Number.POSITIVE_INFINITY;
  for (let i = 0; i < palette.length; i++) {
    const other = palette[i] as Colour;
    const d = (red - other[0]) ** 2 + (green - other[1]) ** 2 + (blue - other[2]) ** 2;
    if (d < least) {
      least = d;
      best = i;
    }
  }
  return best;
}
