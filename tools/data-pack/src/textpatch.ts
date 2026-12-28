/**
 * The text patch: character, word and line edits that name their place in the original and give only
 * the new value. All numbers start at 1 and mean the original, so one edit never moves another.
 *
 *   @ 14  char 23: x            @ 14  chars 23-24: xy     @ 14  char 23 insert: x   @ 14  char 23 delete
 *   @ 20  word 8: new           @ 20  words 3-5: new ones @ 20  word 8 delete
 *   @ 31  line: A new line      @ 31  insert: A new line before line 31
 *   @ 40  delete                @ 40-52  delete
 *   @ 42  copy 17               a copy of line 17 before line 42, changed by the edits below it
 *       word 4: 56              (four spaces; the numbers are those of line 17)
 *
 * A word is a run of letters, digits and underscores. A value in double quotes is a JSON string and is
 * taken literally; a bare new line takes the line ending most lines of the file have.
 */
import { blocks } from './diff.ts';
import { at } from './util.ts';

const TOKEN = /[\p{L}\p{N}_]+|[\s\S]/gu;
const WORD = /[\p{L}\p{N}_]+/gu;
/** This many consecutive words of the original in a patch count as a quote. */
export const QUOTE_WORDS = 3;

const wordsOf = (line: string): string[] => line.match(WORD) ?? [];
const isWord = (token: string): boolean => /^[\p{L}\p{N}_]/u.test(token);

function usesCrlf(text: string): boolean {
  let crlf = 0;
  let lf = 0;
  for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) {
    lf++;
    if (text[i - 1] === '\r') crlf++;
  }
  return crlf * 2 > lf;
}

const plain = (value: string): boolean =>
  value !== '' && value === value.trim() && !value.startsWith('"') && !/[\p{Cc}\u2028\u2029]/u.test(value);
const quote = (value: string): string =>
  JSON.stringify(value).replace(
    /[\u007f-\u009f\u2028\u2029]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );
const writeValue = (value: string): string => (plain(value) ? value : quote(value));
function writeLine(line: string, crlf: boolean): string {
  if (crlf) return line.endsWith('\r') && plain(line.slice(0, -1)) ? line.slice(0, -1) : quote(line);
  return writeValue(line);
}
function readValue(text: string): string {
  if (!text.startsWith('"')) return text;
  const value: unknown = JSON.parse(text);
  if (typeof value !== 'string') throw new Error(`Not a text value: ${text}`);
  return value;
}
const readLine = (text: string, crlf: boolean): string =>
  text.startsWith('"') ? readValue(text) : text + (crlf ? '\r' : '');

interface Edit {
  readonly from: number;
  readonly to: number;
  readonly value: string;
  readonly level: 'char' | 'word';
}

/** The edits that turn line `a` into line `b`. */
function lineEdits(a: string, b: string): Edit[] {
  const x = a.match(TOKEN) ?? [];
  const y = b.match(TOKEN) ?? [];
  const start = [0];
  for (const token of x) start.push(at(start, start.length - 1) + token.length);
  const changes: [number, number, number, number][] = [];
  for (const { tag, a1, a2, b1, b2 } of blocks(x, y)) {
    if (tag === 'equal') continue;
    const last = changes.at(-1);
    // Neighbouring changed words with only a space between them read better as one change.
    if (
      last &&
      a1 - last[1] === 1 &&
      x[a1 - 1] === ' ' &&
      last[1] > last[0] &&
      last[3] > last[2] &&
      a2 > a1 &&
      b2 > b1
    ) {
      last[1] = a2;
      last[3] = b2;
    } else changes.push([a1, a2, b1, b2]);
  }
  const out: Edit[] = [];
  for (const [a1, a2, b1, b2] of changes) {
    const value = y.slice(b1, b2).join('');
    const from = at(start, a1);
    const to = at(start, a2);
    const whole = a2 > a1 && isWord(at(x, a1)) && isWord(at(x, a2 - 1));
    if (!whole) {
      out.push({ from, to, value, level: 'char' });
      continue;
    }
    const old = at(x, a1);
    if (a2 - a1 === 1 && old.length > 3 && /^\p{L}+$/u.test(old) && /^[\p{L}\p{N}_]+$/u.test(value)) {
      const letters = blocks(old.split(''), value.split('')).filter((part) => part.tag === 'change');
      if (letters.reduce((sum, p) => sum + Math.max(p.a2 - p.a1, p.b2 - p.b1), 0) <= 2) {
        for (const p of letters)
          out.push({ from: from + p.a1, to: from + p.a2, value: value.slice(p.b1, p.b2), level: 'char' });
        continue;
      }
    }
    out.push({ from, to, value, level: 'word' });
  }
  return out;
}

const range = (unit: string, from: number, to: number): string =>
  from === to ? `${unit} ${from}` : `${unit}s ${from}-${to}`;

function writeEdit(line: string, { from, to, value, level }: Edit): string {
  if (level === 'char' && from === to) return `char ${from + 1} insert: ${writeValue(value)}`;
  let place = range('char', from + 1, to);
  if (level === 'word') {
    const inside: number[] = [];
    let number = 0;
    for (const word of line.matchAll(WORD)) {
      number++;
      if (word.index >= from && word.index + word[0].length <= to) inside.push(number);
    }
    place = range('word', at(inside, 0), at(inside, inside.length - 1));
  }
  return value === '' ? `${place} delete` : `${place}: ${writeValue(value)}`;
}

type Runs = Map<string, Set<number>>;
function runsOf(lines: readonly string[]): Runs {
  const runs: Runs = new Map();
  for (const [index, line] of lines.entries()) {
    const words = wordsOf(line);
    for (let i = 0; i + QUOTE_WORDS <= words.length; i++) {
      const key = words.slice(i, i + QUOTE_WORDS).join(' ');
      const found = runs.get(key);
      if (found) found.add(index);
      else runs.set(key, new Set([index]));
    }
  }
  return runs;
}
function quoted(value: string, runs: Runs): string[] {
  const words = wordsOf(value);
  const out: string[] = [];
  for (let i = 0; i + QUOTE_WORDS <= words.length; i++) {
    const key = words.slice(i, i + QUOTE_WORDS).join(' ');
    if (runs.has(key)) out.push(key);
  }
  return out;
}

function count(words: readonly string[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const word of words) out.set(word, (out.get(word) ?? 0) + 1);
  return out;
}
/** Order-preserving pairs of similar lines inside one changed block. */
function pairs(a: readonly string[], b: readonly string[]): [number, number][] {
  if (!a.length || !b.length || a.length * b.length > 40_000) return [];
  const x = a.map((line) => ({ words: count(wordsOf(line)), size: wordsOf(line).length }));
  const y = b.map((line) => ({ words: count(wordsOf(line)), size: wordsOf(line).length }));
  const width = b.length + 1;
  const best = new Float64Array((a.length + 1) * width);
  const like = new Float64Array((a.length + 1) * width);
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--) {
      const p = at(x, i);
      const q = at(y, j);
      let common = 0;
      for (const [word, n] of p.words) common += Math.min(n, q.words.get(word) ?? 0);
      const score = p.size + q.size ? (2 * common) / (p.size + q.size) : 0;
      const here = i * width + j;
      if (score > 0.4) like[here] = score;
      const both = score > 0.4 ? at(best, here + width + 1) + score : 0;
      best[here] = Math.max(at(best, here + width), at(best, here + 1), both);
    }
  const out: [number, number][] = [];
  for (let i = 0, j = 0; i < a.length && j < b.length; ) {
    const here = i * width + j;
    if (at(like, here) && at(best, here) === at(best, here + width + 1) + at(like, here))
      out.push([i++, j++]);
    else if (at(best, here) === at(best, here + width)) i++;
    else j++;
  }
  return out;
}

/** The patch from `a` to `b`, one operation per element. */
export function makePatch(a: string, b: string): string[] {
  const A = a.split('\n');
  const B = b.split('\n');
  const crlf = usesCrlf(a);
  const runs = runsOf(A);
  const where = new Map<string, number>();
  for (const [index, line] of A.entries()) if (line.trim() && !where.has(line)) where.set(line, index);
  const out: string[] = [];
  const cost = (edits: readonly Edit[]) =>
    edits.reduce((sum, edit) => sum + edit.value.length + 1000 * quoted(edit.value, runs).length, 0);

  const addLine = (before: number, line: string) => {
    const same = where.get(line);
    if (same !== undefined) {
      out.push(`@ ${before}  copy ${same + 1}`);
      return;
    }
    const quotes = quoted(line, runs);
    const votes = new Map<number, number>();
    for (const key of quotes)
      for (const index of [...(runs.get(key) ?? [])].slice(0, 50))
        votes.set(index, (votes.get(index) ?? 0) + 1);
    let best: { index: number; edits: Edit[]; cost: number } | undefined;
    for (const [index] of [...votes].sort((p, q) => q[1] - p[1] || p[0] - q[0]).slice(0, 3)) {
      const edits = lineEdits(at(A, index), line);
      const price = cost(edits);
      if (!best || price < best.cost) best = { index, edits, cost: price };
    }
    if (best && best.cost < 1000 * quotes.length) {
      const model = at(A, best.index);
      out.push(
        `@ ${before}  copy ${best.index + 1}`,
        ...best.edits.map((edit) => `    ${writeEdit(model, edit)}`),
      );
    } else out.push(`@ ${before}  insert: ${writeLine(line, crlf)}`);
  };

  for (const { tag, a1, a2, b1, b2 } of blocks(A, B)) {
    if (tag === 'equal') continue;
    let x = a1;
    let y = b1;
    for (const [i, j] of [...pairs(A.slice(a1, a2), B.slice(b1, b2)), [a2 - a1, b2 - b1] as const]) {
      const toA = a1 + i;
      const toB = b1 + j;
      while (x < toA || y < toB) {
        if (x < toA && y < toB) {
          const line = at(B, y++);
          if (where.has(line) || quoted(line, runs).length) {
            addLine(x + 1, line);
            out.push(`@ ${x + 1}  delete`);
          } else out.push(`@ ${x + 1}  line: ${writeLine(line, crlf)}`);
          x++;
        } else if (y < toB) addLine(toA + 1, at(B, y++));
        else out.push(`@ ${++x}  delete`);
      }
      if (toA === a2) continue;
      const old = at(A, toA);
      const line = at(B, toB);
      const edits = lineEdits(old, line);
      const total = wordsOf(old).length;
      const lost = edits.reduce((sum, edit) => sum + wordsOf(old.slice(edit.from, edit.to)).length, 0);
      const mostlyNew = total > 0 && 1 - lost / total < 0.34;
      if ((mostlyNew || edits.length > 12) && !quoted(line, runs).length)
        out.push(`@ ${toA + 1}  line: ${writeLine(line, crlf)}`);
      else out.push(...edits.map((edit) => `@ ${toA + 1}  ${writeEdit(old, edit)}`));
      x = toA + 1;
      y = toB + 1;
    }
  }
  return joinDeletes(out);
}

const DELETE = /^@ (\d+)(?:-(\d+))? {2}delete$/;
function joinDeletes(patch: readonly string[]): string[] {
  const out: string[] = [];
  for (const line of patch) {
    const last = DELETE.exec(out.at(-1) ?? '');
    const here = DELETE.exec(line);
    if (last && here && Number(here[1]) === Number(last[2] ?? last[1]) + 1)
      out[out.length - 1] = `@ ${last[1]}-${here[1]}  delete`;
    else out.push(line);
  }
  return out;
}

const EDIT = /^(char|word)s? (\d+)(?:-(\d+))?(?: (insert|delete))?(?:: ([\s\S]*))?$/;
interface Place {
  readonly from: number;
  readonly to: number;
  readonly value: string;
}

function change(line: string, edits: readonly string[]): string {
  if (!edits.length) return line;
  const words = [...line.matchAll(WORD)].map((word) => [word.index, word.index + word[0].length] as const);
  const places = edits.map((text): Place => {
    const match = EDIT.exec(text);
    const verb = match?.[4];
    if (!match || (verb === 'delete') !== (match[5] === undefined) || (verb === 'insert' && match[3]))
      throw new Error(`Unknown edit: ${text}`);
    const first = Number(match[2]);
    const last = Number(match[3] ?? first);
    const count = match[1] === 'word' ? words.length : line.length + (verb === 'insert' ? 1 : 0);
    if (first < 1 || last < first || last > count) throw new Error(`Edit outside its line: ${text}`);
    const from = match[1] === 'word' ? at(words, first - 1)[0] : first - 1;
    const to = verb === 'insert' ? from : match[1] === 'word' ? at(words, last - 1)[1] : last;
    return { from, to, value: verb === 'delete' ? '' : readValue(match[5] as string) };
  });
  places.sort((p, q) => p.from - q.from || p.to - q.to);
  let out = '';
  let done = 0;
  for (const { from, to, value } of places) {
    if (from < done) throw new Error(`Overlapping edits: ${edits.join(' | ')}`);
    out += line.slice(done, from) + value;
    done = to;
  }
  return out + line.slice(done);
}

interface Copy {
  readonly line: number;
  readonly edits: string[];
}

export function applyPatch(a: string, patch: readonly string[]): string {
  const A = a.split('\n');
  const crlf = usesCrlf(a);
  const added = new Map<number, (string | Copy)[]>();
  const edited = new Map<number, string[]>();
  const replaced = new Map<number, string>();
  const deleted = new Set<number>();
  let copy: Copy | undefined;
  const push = <T>(map: Map<number, T[]>, key: number, value: T) => {
    const list = map.get(key);
    if (list) list.push(value);
    else map.set(key, [value]);
  };
  for (const text of patch) {
    if (text.startsWith('    ')) {
      if (!copy) throw new Error(`An indented edit without a copy: ${text}`);
      copy.edits.push(text.slice(4));
      continue;
    }
    copy = undefined;
    const match = /^@ (\d+)(?:-(\d+))? {2}([\s\S]*)$/.exec(text);
    if (!match) throw new Error(`Unknown patch line: ${text}`);
    const number = Number(match[1]);
    const operation = match[3] as string;
    const adds = /^(copy \d+$|insert: )/.test(operation);
    if (number < 1 || number > A.length + (adds ? 1 : 0))
      throw new Error(`Patch line outside the file: ${text}`);
    if (operation === 'delete') {
      const last = Number(match[2] ?? number);
      if (last < number || last > A.length) throw new Error(`Patch line outside the file: ${text}`);
      for (let line = number; line <= last; line++) {
        if (deleted.has(line)) throw new Error(`Line deleted twice: ${text}`);
        deleted.add(line);
      }
      continue;
    }
    if (match[2]) throw new Error(`Only delete takes a range of lines: ${text}`);
    if (operation.startsWith('insert: ')) push(added, number, readLine(operation.slice(8), crlf));
    else if (operation.startsWith('copy ') && adds) {
      copy = { line: Number(operation.slice(5)), edits: [] };
      if (copy.line < 1 || copy.line > A.length) throw new Error(`Copy of a line outside the file: ${text}`);
      push(added, number, copy);
    } else if (operation.startsWith('line: ')) {
      if (replaced.has(number)) throw new Error(`Line replaced twice: ${text}`);
      replaced.set(number, readLine(operation.slice(6), crlf));
    } else push(edited, number, operation);
  }
  for (const line of [...replaced.keys(), ...deleted])
    if (edited.has(line) || (replaced.has(line) && deleted.has(line)))
      throw new Error(`Line ${line} is changed in two ways`);
  const out: string[] = [];
  for (let number = 1; number <= A.length + 1; number++) {
    for (const line of added.get(number) ?? [])
      out.push(typeof line === 'string' ? line : change(at(A, line.line - 1), line.edits));
    if (number > A.length || deleted.has(number)) continue;
    out.push(replaced.get(number) ?? change(at(A, number - 1), edited.get(number) ?? []));
  }
  return out.join('\n');
}

/** Every value a patch gives: what it adds to the original. */
export function addedText(patch: readonly string[]): string[] {
  return patch.flatMap((text) => {
    const match = /^(?:@ \d+ {2}| {4})(?:line|insert|(?:char|word)s? [\d-]+(?: insert)?): ([\s\S]*)$/.exec(
      text,
    );
    return match ? [readValue(match[1] as string)] : [];
  });
}

/** Runs of consecutive original words a patch quotes. A run of numbers alone says nothing and is marked weak. */
export function findQuotes(a: string, patch: readonly string[]): { words: string; weak: boolean }[] {
  const runs = runsOf(a.split('\n'));
  const out: { words: string; weak: boolean }[] = [];
  for (const text of addedText(patch)) {
    for (const words of quoted(text, runs))
      out.push({ words, weak: words.split(' ').filter((word) => /\p{L}{3}/u.test(word)).length < 2 });
  }
  return out;
}
