import { type Section, sectionsOf } from './sections.ts';

const EOL = '\r\n';
/** Sections `map.ini` keeps itself. The map editor writes every other one to an include. */
const HEADER = ['logiccontrol', 'logiccontrolend'];
const INCLUDES: readonly (readonly [file: string, holds: RegExp])[] = [
  ['mission.inc', /^missiondata$/],
  ['staticobjects.inc', /^staticobjects$/],
  ['ai.inc', /^aidata$/],
  ['player.inc', /^(playerdata|multiplayer|playermisc|specialitems)$/],
  ['misc.inc', /^misc_/],
];

/** A packed map script, `map.cif`, as the map editor's `map.ini` and its includes. */
export function mapText(data: Buffer): Map<string, Buffer> {
  const files = new Map<string, Section[]>([
    ['map.ini', []],
    ...INCLUDES.map(([file]): [string, Section[]] => [file, []]),
  ]);
  for (const { name, lines } of sectionsOf(data)) {
    const section = { name: name.trim(), lines };
    const key = section.name.toLowerCase();
    const file = HEADER.includes(key) ? 'map.ini' : INCLUDES.find(([, holds]) => holds.test(key))?.[0];
    if (!file) throw new Error(`no file takes the section [${section.name}]`);
    files.get(file)?.push(section);
  }
  const out = new Map<string, Buffer>();
  for (const [file, sections] of files) {
    const header = file === 'map.ini';
    let text = sections
      .map(({ name, lines }) => [`[${name}]`, ...lines, ''].join(EOL))
      .join(header ? '' : EOL);
    if (header) text += EOL + INCLUDES.map(([include]) => `#include "$maproot$\\${include}"${EOL}`).join('');
    out.set(file, Buffer.from(text, 'latin1'));
  }
  return out;
}
