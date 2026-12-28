import { cifToText } from '../src/cif.ts';

export interface Section {
  readonly name: string;
  readonly lines: string[];
}

/** A `.cif` table of sections, level 1, and their lines, level 2. Bytes are kept as Latin-1 characters. */
export function sectionsOf(data: Buffer): Section[] {
  const out: Section[] = [];
  for (const line of cifToText(data).text.toString('latin1').split('\n')) {
    const level = /^\t*/.exec(line)?.[0].length;
    const text = line.slice(level);
    const last = out.at(-1);
    if (level === 1) out.push({ name: text, lines: [] });
    else if (level === 2 && last) last.lines.push(text);
    else throw new Error(`a line outside the sections: ${text}`);
  }
  return out;
}
