import { sectionsOf } from './sections.ts';

/** A table such as `strings.cif` as the `.ini` a person can edit, `strings.ini` or `name`; the game reads both alike. */
export function stringsText(data: Buffer, options?: unknown): Map<string, Buffer> {
  const { name = 'strings.ini' } = (options ?? {}) as { name?: unknown };
  if (typeof name !== 'string' || !/^\w+\.ini$/.test(name))
    throw new Error('expected the name of an .ini file');
  const lines = sectionsOf(data).flatMap(({ name, lines }) => [`[${name}]`, ...lines]);
  return new Map([[name, Buffer.from(lines.map((line) => `${line}\r\n`).join(''), 'latin1')]]);
}
