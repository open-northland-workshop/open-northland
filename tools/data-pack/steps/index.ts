/**
 * Programs a `run` step may name. The same files and options give the same bytes on every machine, but for the
 * `encoders`, whose bytes depend on the system. A program is the file of its name. The recipes in `pack.lock.json` know it by
 * that file and its imports, not by this one, so what is written here must only pass things on.
 */
import { campaignPictures } from './campaign-pictures.ts';
import { cultures1Sprites } from './cultures1-sprites.ts';
import { film } from './film.ts';
import { frameShades } from './frame-shades.ts';
import { groundRepairs } from './ground-repairs.ts';
import { mapText } from './map-text.ts';
import { stoneGate } from './stone-gate.ts';
import { stringsText } from './strings-text.ts';

/** What the step takes: one file, or a folder of which the program reads what it needs. */
export interface Files {
  /** The taken file. */
  readonly only: () => Buffer;
  readonly read: (path: string) => Buffer;
}
/** File names, relative to the step's `to`, and their content. */
export type Program = (files: Files, options: unknown) => ReadonlyMap<string, Buffer>;

export const programs: Readonly<Record<string, Program>> = {
  'campaign-pictures': campaignPictures,
  'cultures1-sprites': cultures1Sprites,
  film,
  'frame-shades': frameShades,
  'ground-repairs': groundRepairs,
  'map-text': (files) => mapText(files.only()),
  'stone-gate': stoneGate,
  'strings-text': (files, options) => stringsText(files.only(), options),
};

/** Programs that use a tool with other bytes on another system, and the file that holds the program. */
export const encoders: ReadonlyMap<string, string> = new Map([['film', 'steps/film.ts']]);
