export type Tag = 'equal' | 'change';
export interface Block {
  readonly tag: Tag;
  readonly a1: number;
  readonly a2: number;
  readonly b1: number;
  readonly b2: number;
}

/** Matching blocks by longest common run first (Ratcliff-Obershelp), which reads better than a minimal diff. */
export function blocks(a: readonly string[], b: readonly string[]): Block[] {
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (
    tail < a.length - head &&
    tail < b.length - head &&
    a[a.length - 1 - tail] === b[b.length - 1 - tail]
  )
    tail++;
  const where = new Map<string, number[]>();
  for (let j = head; j < b.length - tail; j++) {
    const word = b[j] as string;
    const list = where.get(word);
    if (list) list.push(j);
    else where.set(word, [j]);
  }
  const matches: [number, number, number][] = head ? [[0, 0, head]] : [];
  if (tail) matches.push([a.length - tail, b.length - tail, tail]);
  const open: [number, number, number, number][] = [[head, a.length - tail, head, b.length - tail]];
  for (let range = open.pop(); range; range = open.pop()) {
    const [a1, a2, b1, b2] = range;
    let bestA = a1;
    let bestB = b1;
    let best = 0;
    let runs = new Map<number, number>();
    for (let i = a1; i < a2; i++) {
      const next = new Map<number, number>();
      for (const j of where.get(a[i] as string) ?? []) {
        if (j < b1) continue;
        if (j >= b2) break;
        const run = (runs.get(j - 1) ?? 0) + 1;
        next.set(j, run);
        if (run > best) {
          best = run;
          bestA = i - run + 1;
          bestB = j - run + 1;
        }
      }
      runs = next;
    }
    if (!best) continue;
    matches.push([bestA, bestB, best]);
    if (a1 < bestA && b1 < bestB) open.push([a1, bestA, b1, bestB]);
    if (bestA + best < a2 && bestB + best < b2) open.push([bestA + best, a2, bestB + best, b2]);
  }
  matches.sort((x, y) => x[0] - y[0]);
  matches.push([a.length, b.length, 0]);
  const out: Block[] = [];
  let i = 0;
  let j = 0;
  for (const [x, y, size] of matches) {
    if (i < x || j < y) out.push({ tag: 'change', a1: i, a2: x, b1: j, b2: y });
    if (size) out.push({ tag: 'equal', a1: x, a2: x + size, b1: y, b2: y + size });
    i = x + size;
    j = y + size;
  }
  return out;
}
