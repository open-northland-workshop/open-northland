/** The campaign file the build completes and the pictures of the campaign screen, on made-up data. */
import assert from 'node:assert/strict';
import { inflateSync } from 'node:zlib';
import { test } from 'vitest';
import { bobOf, COLOUR, PAIR, pictureOf, readBmd, writeBmd } from '../src/bmd.ts';
import { completeCampaign } from '../src/campaigns.ts';
import { campaignPictures } from '../steps/campaign-pictures.ts';
import { maskOf, writePcx } from '../steps/pcx.ts';

const own = {
  version: 2,
  id: 'one',
  languages: ['pol', 'eng'],
  background: 'presentation/map.png',
  logo: { pol: 'presentation/logo-pol.png', eng: 'presentation/logo-eng.png' },
  stages: [{ missionId: 10 }, { missionId: 20, route: { file: 'presentation/route-02.png', x: 0 } }],
  movies: {
    pol: { intro: { video: 'films/a.webm', audio: 'films/pol/a.webm' }, videos: [] },
    eng: { videos: [{ video: 'films/a.webm', audio: 'films/eng/a.webm' }] },
  },
};
const files = (...paths: string[]) => new Set(paths.map((path) => `campaigns/one/${path}`));
const complete = (paths: Set<string>) => {
  const data = completeCampaign('one', Buffer.from(JSON.stringify(own)), paths);
  return data && JSON.parse(data.toString());
};
const BASE = [
  'presentation/map.png',
  'maps/m1/world/map.dat',
  'maps/m1/locales/eng/text/eng/strings.cif',
  'maps/m2/mission/mission.inc',
  'maps/m2/locales/eng/text/eng/strings.ini',
];

test('a campaign lists the maps that are there and drops what is not', () => {
  const result = complete(
    files(
      ...BASE,
      'maps/m1/locales/pol/text/pol/strings.ini',
      'maps/m2/locales/pol/sfx/pol/0001.wav',
      'films/a.webm',
      'films/eng/a.webm',
      'presentation/logo-eng.png',
    ),
  );
  assert.deepEqual(result.maps, [
    {
      id: 'm1',
      shared: { 'map.dat': 'world/map.dat' },
      locales: { eng: { 'text/eng/strings.cif': 'locales/eng/text/eng/strings.cif' } },
    },
    {
      id: 'm2',
      shared: { 'mission.inc': 'mission/mission.inc' },
      locales: { eng: { 'text/eng/strings.ini': 'locales/eng/text/eng/strings.ini' } },
    },
  ]);
  assert.deepEqual(result.logo, { eng: 'presentation/logo-eng.png' });
  assert.deepEqual(result.stages, [{ missionId: 10 }, { missionId: 20 }]);
  assert.deepEqual(result.movies, { eng: own.movies.eng });
  assert.equal('languages' in result, false);
});

test('a campaign without its picture or a language of all its maps stays out', () => {
  assert.equal(complete(files(...BASE.slice(1))), undefined);
  assert.equal(complete(files(...BASE.slice(0, -1))), undefined);
  assert.throws(() => complete(files(...BASE, 'maps/m1/notes.txt')), /world, mission or locales/);
});

test('campaign pictures keep their coverage, a route holds only what its frame adds', () => {
  const frame = (colours: number[], second?: number[]) =>
    bobOf(
      {
        x: 3,
        y: 4,
        width: colours.length,
        height: 1,
        colours: Uint8Array.from(colours),
        drawn: Uint8Array.from(colours, (c) => (c ? 1 : 0)),
        ...(second ? { second: Uint8Array.from(second) } : {}),
      },
      second ? PAIR : COLOUR,
    );
  const library = writeBmd({
    first: 0,
    bobs: [frame([5, 6, 7], [255, 128, 0]), frame([1, 2, 0, 0]), frame([1, 2, 0, 9])],
  });
  assert.deepEqual(pictureOf(readBmd(library).bobs[0] as never).second, Uint8Array.from([255, 128, 0]));
  const read = (path: string) => (path === 'bobs' ? library : writePcx(maskOf(1, 1, new Uint8Array(1))));
  const options = {
    library: 'bobs',
    palette: 'colours',
    frames: { map: 0 },
    routes: { mode: 'cumulative', frames: [1, 2] },
  };
  const made = campaignPictures({ read, only: () => assert.fail() }, options);
  assert.deepEqual([...made.keys()], ['map.png', 'route-02.png', 'route-03.png']);
  const pixels = (name: string) => {
    const png = made.get(name) as Buffer;
    return [png.readUInt32BE(16), ...inflateSync(png.subarray(41, 41 + png.readUInt32BE(33)))];
  };
  assert.deepEqual(pixels('map.png'), [3, 0, 5, 5, 5, 255, 6, 6, 6, 128, 0, 0, 0, 0]);
  assert.deepEqual(pixels('route-03.png'), [1, 0, 9, 9, 9, 255]);
});
