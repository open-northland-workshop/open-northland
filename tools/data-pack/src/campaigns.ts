/**
 * `campaigns/<id>/campaign.json` as the pack needs it. The project's own file says what no file tells: titles,
 * the stages' places, the films. `languages` lists the languages it may have, in order. The build adds the
 * maps from the files that are there and drops what is not, so a partial pack stays valid.
 */
import { byText } from './util.ts';

interface Film {
  readonly video: string;
  readonly audio: string;
}
interface Movies {
  readonly intro?: Film;
  readonly videos: readonly Film[];
}
interface Stage {
  readonly route?: { readonly file: string };
}
interface OwnCampaign {
  readonly languages: readonly string[];
  readonly background: string;
  readonly logo?: Readonly<Record<string, string>>;
  readonly stages: readonly Stage[];
  readonly movies: Readonly<Record<string, Movies>>;
}
type Files = Record<string, string>;
interface CampaignMap {
  readonly id: string;
  readonly shared: Files;
  readonly locales: Record<string, Files>;
}

const SHARED = /^(?:world|mission)\/(.+)$/;
const LOCALE = /^locales\/([^/]+)\/(.+)$/;
/** A language without this table on some map has no texts there, so the campaign does not have it. */
const isTable = (path: string): boolean => /^text\/[^/]+\/strings\.(cif|ini)$/i.test(path);

function mapsOf(prefix: string, paths: ReadonlySet<string>): CampaignMap[] {
  const maps = new Map<string, CampaignMap>();
  const start = `${prefix}maps/`;
  for (const path of [...paths].filter((path) => path.startsWith(start)).sort(byText)) {
    const [id = '', ...rest] = path.slice(start.length).split('/');
    const file = rest.join('/');
    const map = maps.get(id) ?? { id, shared: {}, locales: {} };
    maps.set(id, map);
    const shared = SHARED.exec(file)?.[1];
    const [, language = '', local = ''] = LOCALE.exec(file) ?? [];
    if (shared) map.shared[shared] = file;
    else if (language) {
      map.locales[language] ??= {};
      (map.locales[language] as Files)[local] = file;
    } else throw new Error(`${path}: a campaign map keeps its files in world, mission or locales`);
  }
  return [...maps.values()];
}

/** The complete file, or nothing when the campaign lacks its picture or a language all its maps have. */
export function completeCampaign(id: string, own: Buffer, paths: ReadonlySet<string>): Buffer | undefined {
  const { languages, logo = {}, stages, movies, ...rest } = JSON.parse(own.toString('utf8')) as OwnCampaign;
  const prefix = `campaigns/${id}/`;
  const here = (file: string) => paths.has(prefix + file);
  const maps = mapsOf(prefix, paths);
  const spoken = languages.filter((language) =>
    maps.every(({ locales }) => Object.keys(locales[language] ?? {}).some(isTable)),
  );
  if (!maps.length || !spoken.length || !here(rest.background)) return undefined;
  const film = (one: Film) => here(one.video) && here(one.audio);
  const shown = Object.entries(movies).flatMap(([language, { intro, videos }]): [string, Movies][] => {
    const left = { ...(intro && film(intro) ? { intro } : {}), videos: videos.filter(film) };
    return left.intro || left.videos.length ? [[language, left]] : [];
  });
  const logos = Object.entries(logo).filter(([, file]) => here(file));
  const complete = {
    ...rest,
    ...(logos.length ? { logo: Object.fromEntries(logos) } : {}),
    stages: stages.map(({ route, ...stage }) => ({
      ...stage,
      ...(route && here(route.file) ? { route } : {}),
    })),
    movies: Object.fromEntries(shown),
    maps: maps.map(({ id: map, shared, locales }) => ({
      id: map,
      shared,
      locales: Object.fromEntries(spoken.map((language) => [language, locales[language]])),
    })),
  };
  return Buffer.from(`${JSON.stringify(complete, null, 2)}\n`);
}
