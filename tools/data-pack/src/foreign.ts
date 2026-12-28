/** Look for the text of any source inside what patches add, whichever source the patch is made on. */
import { cifToText } from './cif.ts';
import { type Encoding, encode } from './encoding.ts';
import { isOwn, type Sources } from './sources.ts';
import { addedText } from './textpatch.ts';

/** This many consecutive words are no chance, once at least half are more than a number or a short word. */
const RUN = 6;
/** Words in any single-byte code page, read as Latin-1. */
const WORD = /[A-Za-z0-9_\u0080-\u00ff]+/g;

export interface Added {
  readonly file: string;
  /** In the file's code page, read as Latin-1. */
  readonly text: string;
}
export const addedBy = (file: string, edits: readonly string[], page: Encoding): Added[] =>
  addedText(edits).map((text) => ({ file, text: encode(text, page).toString('latin1') }));

function* runs(line: string): Generator<string> {
  const words = line.match(WORD);
  if (!words) return;
  for (let i = 0; i + RUN <= words.length; i++) yield words.slice(i, i + RUN).join(' ');
}
const telling = (run: string): boolean =>
  run.split(' ').filter((word) => /[^\d_]{3}/.test(word)).length * 2 >= RUN;

export interface Foreign {
  readonly file: string;
  readonly origin: string;
  readonly words: string;
}

/** Files the search reads. */
export const FOREIGN = /\.(ini|cif|inc|txt|hlt)$/i;

/** The first run of every file and source file that stands in both. */
export function findForeign(added: readonly Added[], sources: Sources): Foreign[] {
  const wanted = new Map<string, Set<string>>();
  for (const { file, text } of added)
    for (const run of runs(text)) {
      if (!telling(run)) continue;
      const files = wanted.get(run);
      if (files) files.add(file);
      else wanted.set(run, new Set([file]));
    }
  const out: Foreign[] = [];
  if (!wanted.size) return out;
  // The same file in another edition holds nothing new: a run found once is not looked for again.
  const seen = new Set<string>();
  for (const [id, source] of sources.open) {
    if (isOwn(id)) continue;
    for (const entry of source.entries) {
      if (!FOREIGN.test(entry.path)) continue;
      const sum = `${entry.measure().sha256} ${/\.cif$/i.test(entry.path)}`;
      if (seen.has(sum)) continue;
      seen.add(sum);
      let data = entry.read();
      if (/\.cif$/i.test(entry.path))
        try {
          data = cifToText(data).text;
        } catch {
          continue;
        }
      for (const line of data.toString('latin1').split('\n'))
        for (const run of runs(line)) {
          const files = wanted.get(run);
          if (!files) continue;
          for (const file of files) out.push({ file, origin: `${id}:${entry.path}`, words: run });
          wanted.delete(run);
        }
    }
  }
  return out;
}
