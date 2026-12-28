/** What `check` searched the sources for, kept for patches and sources that are as they were. */
import { join } from 'node:path';
import { allCode, recall, store } from './cache.ts';
import { isOwn, type Sources } from './sources.ts';
import { sha256 } from './util.ts';

/**
 * What `search` finds of `items` in the files of the sources whose name `kind` matches. Only files with new items are
 * searched for. Any change of such a source file, or of the code, makes the search start over; findings are kept too, so a
 * repeated check names them again.
 */
export function searched<T extends { readonly file: string }, R extends { readonly file: string }>(
  sources: Sources,
  name: string,
  kind: RegExp,
  items: readonly T[],
  search: (items: readonly T[]) => R[],
): R[] {
  const texts: string[] = [];
  for (const [id, source] of sources.open)
    if (!isOwn(id))
      for (const entry of source.entries)
        if (kind.test(entry.path)) texts.push(`${id}\0${entry.path}\0${entry.measure().sha256}\n`);
  const key = sha256(`${allCode()}\n${texts.join('')}`);
  const place = join(sources.root, '.cache', `search-${name}`);
  const old = (sources.fresh ? undefined : recall<Record<string, R[]>>(place, key)) ?? {};

  const byFile = new Map<string, T[]>();
  for (const item of items) {
    const mine = byFile.get(item.file);
    if (mine) mine.push(item);
    else byFile.set(item.file, [item]);
  }
  const sums = new Map([...byFile].map(([file, mine]) => [file, sha256(JSON.stringify(mine))]));
  const known = (file: string) =>
    Object.hasOwn(old, sums.get(file) as string) ? old[sums.get(file) as string] : undefined;
  const todo = [...byFile].filter(([file]) => !known(file));
  const found = new Map<string, R[]>(todo.map(([file]) => [file, []]));
  if (todo.length)
    for (const result of search(todo.flatMap(([, mine]) => mine))) found.get(result.file)?.push(result);
  const now = [...byFile.keys()].map(
    (file) => [sums.get(file) as string, known(file) ?? found.get(file) ?? []] as const,
  );
  if (todo.length || now.length !== Object.keys(old).length) store(place, key, Object.fromEntries(now));
  return now.flatMap(([, results]) => results);
}
