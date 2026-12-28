/** Two texts as the unified diff `git diff` prints. */
import { type Block, blocks } from './diff.ts';

const CONTEXT = 3;
const RESET = '\x1b[m';
/** Git's default colours. */
const COLOURS = { meta: '\x1b[1m', hunk: '\x1b[36m', '-': '\x1b[31m', '+': '\x1b[32m' };

const split = (text: string): string[] => {
  const lines = text.split('\n');
  if (lines.at(-1) === '') lines.pop();
  return lines;
};

/** Nothing when the texts are equal. */
export function unified(path: string, before: string, after: string, colours = false): string {
  if (before === after) return '';
  const paint = (kind: keyof typeof COLOURS, line: string) => {
    if (!colours) return line;
    // The colour ends before a carriage return, so a terminal does not carry it to the next line.
    const cr = line.endsWith('\r') ? '\r' : '';
    return `${COLOURS[kind]}${cr ? line.slice(0, -1) : line}${RESET}${cr}`;
  };
  const a = split(before);
  const b = split(after);
  // A last line that only gains or loses its line break is a changed line.
  const mark = (lines: string[], text: string) =>
    lines.map((line, i) => (i === lines.length - 1 && !text.endsWith('\n') ? `${line}\0` : line));
  const changes = blocks(mark(a, before), mark(b, after)).filter((block) => block.tag === 'change');
  const out = [`diff --git a/${path} b/${path}`, `--- a/${path}`, `+++ b/${path}`].map((line) =>
    paint('meta', line),
  );
  const end = (lines: string[], text: string, i: number) => {
    if (i === lines.length - 1 && !text.endsWith('\n')) out.push('\\ No newline at end of file');
  };
  const range = (from: number, count: number) =>
    `${count ? from + 1 : from}${count === 1 ? '' : `,${count}`}`;
  const near = (block: Block | undefined, next: Block | undefined) =>
    block !== undefined && next !== undefined && next.a1 - block.a2 <= 2 * CONTEXT;
  for (let i = 0; i < changes.length; ) {
    let last = i;
    while (near(changes[last], changes[last + 1])) last++;
    const group = changes.slice(i, last + 1);
    const [first, final] = [group[0], group.at(-1)];
    if (!first || !final) break;
    const lead = Math.min(CONTEXT, first.a1);
    const tail = Math.min(CONTEXT, a.length - final.a2);
    const a1 = first.a1 - lead;
    const b1 = first.b1 - lead;
    out.push(paint('hunk', `@@ -${range(a1, final.a2 + tail - a1)} +${range(b1, final.b2 + tail - b1)} @@`));
    const same = (from: number, to: number) => {
      for (let n = from; n < to; n++) {
        out.push(` ${a[n]}`);
        end(a, before, n);
      }
    };
    let at = a1;
    for (const block of group) {
      same(at, block.a1);
      for (let n = block.a1; n < block.a2; n++) {
        out.push(paint('-', `-${a[n]}`));
        end(a, before, n);
      }
      for (let n = block.b1; n < block.b2; n++) {
        out.push(paint('+', `+${b[n]}`));
        end(b, after, n);
      }
      at = block.a2;
    }
    same(at, final.a2 + tail);
    i = last + 1;
  }
  return `${out.join('\n')}\n`;
}
