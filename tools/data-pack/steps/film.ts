import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sha256 } from '../src/util.ts';
import type { Files } from './index.ts';

/**
 * The ffmpeg of the pinned npm package, whose install script downloads it unchecked. Another system gets another
 * build of the same release, so equal bytes are only promised on one platform.
 */
const REVIEWED: Readonly<Record<string, string>> = {
  'win32-x64': '4b3a7a7c41a4064a8738536da6a304371c1fdc567c599ccb768bebd49ccdb9fb',
  'darwin-arm64': '9f865039102a1139c7057d7f21ddaacd106d602fa3af1f99b70f43d520439b8c',
  'linux-x64': 'd7791526ff9447dbdf88b78c43a2b98975862c8b18980b56b0f11e5bf1eafc08',
};
const PICTURE = ['-an', '-c:v', 'libvpx-vp9', '-crf', '28', '-b:v', '0', '-row-mt', '1'];
const SOUND = ['-map', '0:a:0', '-af', 'apad', '-c:a', 'libopus', '-b:a', '128k'];
/** Without the random ids and version strings a WebM file otherwise has. */
const BITEXACT = ['-fflags', '+bitexact', '-flags:v', '+bitexact', '-flags:a', '+bitexact'];
/** A track that stays below this for so many seconds up to its end has a silent tail. */
const SILENCE = { noise: '-50dB', seconds: 0.5 };
const END_TOLERANCE = 0.05;

let checked: string | undefined;
function ffmpeg(): string {
  if (checked) return checked;
  const platform = `${process.platform}-${process.arch}`;
  const sum = REVIEWED[platform];
  if (!sum) throw new Error(`no reviewed ffmpeg for ${platform}`);
  let path: string;
  try {
    path = (createRequire(import.meta.url)('ffmpeg-ffprobe-static') as { ffmpegPath: string }).ffmpegPath;
  } catch {
    throw new Error('ffmpeg is not installed: run `npm ci`');
  }
  if (!path || !existsSync(path))
    throw new Error('ffmpeg was not downloaded: run `node node_modules/ffmpeg-ffprobe-static/install.js`');
  if (sha256(readFileSync(path)) !== sum) throw new Error(`${path} is not the reviewed ffmpeg`);
  checked = path;
  return path;
}
/** Runs ffmpeg and gives what it logged. */
function run(args: readonly string[]): string {
  const { status, stderr, error } = spawnSync(ffmpeg(), ['-nostdin', '-hide_banner', ...args], {
    encoding: 'utf8',
    maxBuffer: 2 ** 26,
  });
  if (error) throw error;
  if (status !== 0) throw new Error(`ffmpeg: ${stderr.trim().split('\n').at(-1)}`);
  return stderr;
}

/** Seconds until the sound ends, without a silent tail, from the log of `silencedetect`. */
export function audible(log: string): number {
  const length = /Duration: (\d+):(\d+):([\d.]+)/.exec(log);
  if (!length) throw new Error('ffmpeg does not say how long the film is');
  const total = Number(length[1]) * 3600 + Number(length[2]) * 60 + Number(length[3]);
  const times = (name: string) =>
    [...log.matchAll(new RegExp(`silence_${name}: ([\\d.]+)`, 'g'))].map((match) => Number(match[1]));
  const [starts, ends] = [times('start'), times('end')];
  const last = starts.at(-1);
  if (last === undefined) return total;
  const end = ends[starts.length - 1];
  return end === undefined || end >= total - END_TOLERANCE ? last : total;
}

/**
 * A film of a game as `<name>.webm`. Languages share the picture and have a sound file each, so a step makes
 * one or the other: the silent picture, or with `sound` the sound, that many seconds (the picture's length) or longer.
 */
export function film(files: Files, options: unknown): Map<string, Buffer> {
  const { name, sound } = (options ?? {}) as { name?: unknown; sound?: unknown };
  if (typeof name !== 'string' || !/^\w+$/.test(name)) throw new Error('expected a name');
  if (sound !== undefined && !(typeof sound === 'number' && sound > 0))
    throw new Error('sound is not a number of seconds');
  const folder = mkdtempSync(join(tmpdir(), 'pack-film-'));
  try {
    const [from, to] = [join(folder, 'in'), join(folder, 'out.webm')];
    writeFileSync(from, files.only());
    if (sound === undefined) run(['-i', from, ...PICTURE, ...BITEXACT, to]);
    else {
      const detect = `silencedetect=noise=${SILENCE.noise}:d=${SILENCE.seconds}`;
      // Music that outlasts the picture plays on over the last frame, as in the games.
      const length = Math.max(
        sound,
        audible(run(['-i', from, '-map', '0:a:0', '-af', detect, '-f', 'null', '-'])),
      );
      run(['-i', from, ...SOUND, '-t', String(length), ...BITEXACT, to]);
    }
    return new Map([[`${name}.webm`, readFileSync(to)]]);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
