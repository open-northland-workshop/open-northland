/** Sources: the games and mods each user supplies, and the project's own work: `open-northland` and its graphics. */
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { type Entry, Place } from './listing.ts';

export const OWN = 'open-northland';
/** The project's own graphics, kept in a repository of their own. */
export const ART = 'open-northland-assets';
export const isOwn = (id: string): boolean => id === OWN || id === ART;
/** The path in the workspace that names a file of our own, for messages. */
export const ownName = (origin: string): string => `sources/${origin.replace(':', '/')}`;

/** What an object needs of the sources. */
export interface Opened {
  readonly known: readonly SourceInfo[];
  readonly fresh: boolean;
  readonly open: { get(id: string): Pick<Source, 'get' | 'under'> | undefined };
}

export interface SourceInfo {
  readonly id: string;
  readonly title: string;
  /** One file that tells this edition from every other. */
  readonly identify: { readonly path: string; readonly sha256: string };
}

export interface Source {
  readonly id: string;
  /** Some of the edition's files are not here, so a folder may hold more than it shows. */
  readonly partial: boolean;
  /** Find a file regardless of letter case. */
  get(path: string): Entry | undefined;
  /** Files at or below a folder, in a stable order. */
  under(folder: string): readonly Entry[];
  readonly entries: readonly Entry[];
}

/** Files Windows drops into folders; no source ever offers them. */
const JUNK = /(^|\/)(thumbs\.db|desktop\.ini|\.ds_store)$/i;
/** Drop the folder an archive wraps all its files in. */
function unwrap(entries: Entry[]): Entry[] {
  const top = entries[0]?.path.split('/')[0];
  if (!top || !entries.every((entry) => entry.path.startsWith(`${top}/`))) return entries;
  return entries.map((entry) => ({ ...entry, path: entry.path.slice(top.length + 1) }));
}

function makeSource(id: string, files: readonly Entry[], partial = false): Source {
  const byPath = new Map<string, Entry>();
  const libs: Entry[] = [];
  for (const entry of files) {
    if (JUNK.test(entry.path)) continue;
    byPath.set(entry.path.toLowerCase(), entry);
    if (/\.lib$/i.test(entry.path)) libs.push(entry);
  }
  // The games read `data0001.lib`, `data0002.lib`... in order, a later one over an earlier one.
  libs.sort((a, b) => (a.path.toLowerCase() < b.path.toLowerCase() ? -1 : 1));
  for (const lib of libs) {
    byPath.delete(lib.path.toLowerCase());
    for (const entry of lib.parts()) if (!JUNK.test(entry.path)) byPath.set(entry.path.toLowerCase(), entry);
  }
  const keys = [...byPath.keys()].sort();
  const entries = keys.map((key) => byPath.get(key) as Entry);
  return {
    id,
    partial,
    entries,
    get: (path) => byPath.get(path.toLowerCase()),
    under: (folder) => {
      const prefix = `${folder.toLowerCase()}/`;
      let low = 0;
      for (let high = keys.length; low < high; ) {
        const middle = (low + high) >> 1;
        if ((keys[middle] as string) < prefix) low = middle + 1;
        else high = middle;
      }
      let end = low;
      while (end < keys.length && (keys[end] as string).startsWith(prefix)) end++;
      return entries.slice(low, end);
    },
  };
}

/**
 * The sources of `sources.json` found on this machine: the path `sources.local.json` gives, or
 * `sources/<id>/`, or `sources/<id>.zip`. A copy of another edition is refused.
 *
 * `sources.local.json` may instead give `{ "partial": ["<folder>", ...] }`: files extracted from an
 * edition, at their paths inside it. Their edition cannot be checked, only the results against the lock.
 */
export class Sources {
  readonly known: readonly SourceInfo[];
  readonly root: string;
  /** Nothing kept from an earlier run is believed. */
  readonly fresh: boolean;
  readonly open = new Map<string, Source>();
  /** Why a known source is not open. */
  readonly missing = new Map<string, string>();
  private readonly places = new Map<string, Place>();
  /** Where the project's own work lies. */
  private readonly homes = new Map<string, string>();
  private readonly local: Record<string, string | { partial: string[] }>;

  constructor(root: string, fresh = false) {
    this.root = root;
    this.fresh = fresh;
    this.known = JSON.parse(readFileSync(join(root, 'sources.json'), 'utf8')) as SourceInfo[];
    const localFile = join(root, 'sources.local.json');
    this.local = existsSync(localFile) ? JSON.parse(readFileSync(localFile, 'utf8')) : {};
    for (const id of Object.keys(this.local))
      if (!this.known.some((info) => info.id === id))
        throw new Error(`sources.local.json names an unknown source: ${id}`);
    this.reopenOwn();
    for (const info of this.known) {
      const found = this.find(info);
      if (typeof found === 'string') this.missing.set(info.id, found);
      else this.open.set(info.id, found);
    }
  }

  /** Look again after a file of the project's own work came, went or changed. */
  reopenOwn(): void {
    this.homes.set(OWN, join(this.root, 'sources', OWN));
    for (const [id, home] of this.homes) this.open.set(id, makeSource(id, this.filesAt(home)));
  }
  /** The source a new file of our own goes to. */
  ownFor(path: string): string {
    return /\.(bmd|pcx)$/i.test(path) && this.known.some(({ id }) => id === ART) ? ART : OWN;
  }
  /** Where `<source>:<path>`, a file of our own, lies on disk. */
  ownFile(origin: string): string {
    const at = origin.indexOf(':');
    const id = origin.slice(0, at);
    const home = this.homes.get(id);
    if (!home) throw new Error(`the source ${id} is not here, or is not a folder`);
    return join(home, origin.slice(at + 1));
  }
  /** Keep the lists of files and their sums for the next run. */
  keep(): void {
    for (const place of this.places.values()) place.keep();
  }

  private filesAt(path: string): Entry[] {
    const place = new Place(this.root, path, this.fresh);
    this.places.set(path, place);
    return place.zip ? unwrap(place.entries()) : place.entries();
  }
  /** The source, or why it is not here. */
  private find(info: SourceInfo): Source | string {
    const { root } = this;
    const given = this.local[info.id];
    if (typeof given === 'object') {
      const folders = given.partial.map((folder) => resolve(root, folder));
      const absent = folders.find((folder) => !existsSync(folder));
      return absent
        ? `${absent} does not exist`
        : makeSource(
            info.id,
            folders.flatMap((folder) => this.filesAt(folder)),
            true,
          );
    }
    const places = given
      ? [resolve(root, given)]
      : [join(root, 'sources', info.id), join(root, 'sources', `${info.id}.zip`)];
    const place = places.find((path) => existsSync(path));
    if (!place) return `not found; put ${info.title} in ${places.join(' or ')}`;
    // The identifying file may itself be an archive, so it is measured before the archives are opened up.
    const files = this.filesAt(place);
    const wanted = info.identify.path.toLowerCase();
    const found = files.find((entry) => entry.path.toLowerCase() === wanted);
    if (!found) return `${place} has no ${info.identify.path}`;
    if (found.measure().sha256 !== info.identify.sha256)
      return `${place} is another edition than ${info.title}`;
    if (isOwn(info.id) && !this.places.get(place)?.zip) this.homes.set(info.id, place);
    return makeSource(info.id, files);
  }
}
export const openSources = (root: string, fresh = false): Sources => new Sources(root, fresh);
