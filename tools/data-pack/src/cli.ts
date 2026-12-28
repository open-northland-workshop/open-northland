/** `npm run pack -- <command>`; see data-pack/README.md. */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { add } from './add.ts';
import {
  findLeaks,
  lockChanges,
  type Manifest,
  manifestOf,
  plan,
  readLock,
  writeLock,
  writeOut,
  writePack,
} from './build.ts';
import { generate } from './generate.ts';
import { isPicture, loadObjects, MissingSource, openText, readPatchFile, resolveObject } from './objects.ts';
import { remove } from './remove.ts';
import { restore, save } from './save.ts';
import { openSources, type Sources } from './sources.ts';
import { unified } from './unified.ts';
import { statusOf } from './workdir.ts';

const root = resolve(import.meta.dirname, '../../../data-pack');
const say = (text: string) => process.stdout.write(`${text}\n`);
const some = (label: string, list: readonly string[], limit = 12) => {
  if (!list.length) return;
  say(`${label}: ${list.length}`);
  for (const line of list.slice(0, limit)) say(`  ${line}`);
  if (list.length > limit) say(`  ... and ${list.length - limit} more`);
};

/** The sources in use, whose lists of files are kept at the end. */
let used: Sources | undefined;
const openHere = (fresh = false): Sources => (used = openSources(root, fresh));

function sourcesHere(fresh = false): Sources {
  const sources = openHere(fresh);
  for (const [id, reason] of sources.missing) say(`source ${id}: ${reason}`);
  return sources;
}

function checked(sources: Sources) {
  const result = plan(root, sources);
  say(`${Object.keys(result.lock.objects).length} objects, ${result.files.length} files`);
  some(
    'skipped without their source',
    result.skipped.map(({ id, source }) => `${id} (${source})`),
  );
  return result;
}

const commands: Record<string, (args: string[]) => void | Promise<void>> = {
  sources() {
    const { open, known, missing } = openHere();
    for (const { id, title } of known) {
      const source = open.get(id);
      say(
        `${source ? (source.partial ? 'partial' : 'ok     ') : 'missing'} ${id.padEnd(14)} ${source ? `${title}, ${source.entries.length} files` : missing.get(id)}`,
      );
    }
  },
  check(args) {
    const { values } = parseArgs({ args, options: { full: { type: 'boolean', default: false } } });
    const sources = sourcesHere(values.full);
    const result = checked(sources);
    const { errors, warnings } = findLeaks(sources, result);
    some('repeated numbers in patches', warnings, 5);
    const changes = lockChanges(readLock(root), result);
    some('differs from pack.lock.json; run `npm run pack -- lock` if meant', changes);
    some('original content', errors);
    if (errors.length || changes.length) process.exitCode = 1;
  },
  lock() {
    const result = checked(sourcesHere());
    some('recorded', lockChanges(readLock(root), result));
    writeLock(root, result);
  },
  async build(args) {
    const { values } = parseArgs({
      args,
      options: { zip: { type: 'boolean', default: false }, full: { type: 'boolean', default: false } },
    });
    const sources = sourcesHere(values.full);
    const result = checked(sources);
    const changes = lockChanges(readLock(root), result);
    some('differs from pack.lock.json; run `npm run pack -- lock` if meant', changes);
    if (changes.length) {
      process.exitCode = 1;
      return;
    }
    const { manifest, dropped } = manifestOf(result);
    some('campaigns left out, no campaign.json', dropped);
    const { written, removed } = writeOut(root, result, manifest, values.full);
    say(`data/: ${manifest.files.length} files, ${written} written, ${removed} removed`);
    if (values.zip) say(`wrote ${await writePack(root, result, manifest)}`);
  },
  status() {
    const { edited, added, missing, clean } = statusOf(root);
    some(
      'changed by hand',
      edited.map(({ path }) => path),
      50,
    );
    some('not from a build; the game refuses a pack with such files', added, 50);
    if (added.length)
      say('  `add <file> --like <file of the pack>` or `add <file> --own` makes them part of it');
    some('gone; the next build writes them again', missing);
    if (missing.length)
      say('  `restore <file>` brings one back now, `remove <file>` takes it out of the pack for good');
    if (!edited.length && !added.length && !missing.length)
      say(clean.size ? 'data/ is as the last build wrote it' : 'data/ is empty; run `npm run pack -- build`');
  },
  save(args) {
    const { values, positionals } = parseArgs({
      args,
      allowPositionals: true,
      options: { why: { type: 'string' } },
    });
    const { saved, failed } = save(root, sourcesHere(), positionals, values.why?.trim() || undefined);
    for (const { path, result, notes } of saved) {
      say(`${path}: ${result}`);
      for (const note of notes) say(`  ${note}`);
    }
    if (saved.length) say('run `npm run pack -- check` before a commit');
    else if (!failed.length) say('nothing in data/ was changed');
    some('not saved', failed, 50);
    if (failed.length) process.exitCode = 1;
  },
  restore(args) {
    if (!args.length) throw new Error('restore needs the files to bring back');
    for (const path of restore(root, sourcesHere(), args)) say(`${path}: as the build makes it`);
  },
  add(args) {
    const { values, positionals } = parseArgs({
      args,
      allowPositionals: true,
      options: {
        own: { type: 'boolean' },
        like: { type: 'string' },
        why: { type: 'string' },
        'no-shadow': { type: 'boolean' },
      },
    });
    const [file, ...more] = positionals;
    if (!file || more.length) throw new Error('add needs one file');
    if (values['no-shadow'] && !values.like) throw new Error('--no-shadow goes with --like');
    const why = values.why?.trim();
    const { files, notes } = add(root, sourcesHere(), file, {
      own: values.own ?? false,
      shadow: !values['no-shadow'],
      ...(values.like ? { like: values.like } : {}),
      ...(why ? { why } : {}),
    });
    for (const path of files) say(`added ${path}`);
    for (const note of notes) say(`  ${note}`);
    say(
      'the game shows new graphics only once a rule file (.ini or .cif) names them; edit and `save` that file as well',
    );
    say('run `npm run pack -- check` before a commit');
  },
  remove(args) {
    const { values, positionals } = parseArgs({
      args,
      allowPositionals: true,
      options: { own: { type: 'boolean' }, 'no-shadow': { type: 'boolean' } },
    });
    const [file, ...more] = positionals;
    if (!file || more.length) throw new Error('remove needs one file');
    const { files, notes, named } = remove(root, sourcesHere(), file, {
      own: values.own ?? false,
      shadow: !values['no-shadow'],
    });
    for (const path of files) say(`removed ${path}`);
    for (const note of notes) say(`  ${note}`);
    some('still named in rule files, which stay as they are', named, 50);
    say('run `npm run pack -- check` before a commit');
  },
  diff(args) {
    const { values, positionals } = parseArgs({
      args,
      allowPositionals: true,
      options: { 'no-colors': { type: 'boolean' }, colors: { type: 'boolean' } },
    });
    const colours =
      values.colors ?? (!values['no-colors'] && !process.env.NO_COLOR && process.stdout.isTTY === true);
    const wanted = positionals.map((name) =>
      name
        .replaceAll('\\', '/')
        .replace(/^assets\//, '')
        .replace(/(\.json|\/)$/, ''),
    );
    const objects = loadObjects(root);
    for (const name of wanted)
      if (!objects.some(({ id }) => id === name || id.startsWith(`${name}/`)))
        throw new Error(`No object ${name}`);
    const sources = openHere();
    for (const object of objects) {
      if (wanted.length && !wanted.some((name) => object.id === name || object.id.startsWith(`${name}/`)))
        continue;
      const folder = object.id.slice(0, object.id.lastIndexOf('/') + 1);
      for (const [i, step] of object.steps.entries()) {
        if (!('patch' in step)) continue;
        const read = (steps: number) => {
          const files = resolveObject(root, { ...object, steps: object.steps.slice(0, steps) }, sources);
          const file = files.find(({ path }) => path === folder + step.patch);
          return file ? openText(step.patch, file.read(), step.encoding ?? 'ascii').text : '';
        };
        try {
          if (step.why) say(step.why);
          if (isPicture(step.patch)) {
            const edits = step.edits ?? readPatchFile(join(root, 'assets', folder, step.file as string));
            say(`${folder}${step.patch}\n${edits.join('\n')}`);
            continue;
          }
          process.stdout.write(unified(folder + step.patch, read(i), read(i + 1), colours));
        } catch (error) {
          if (!(error instanceof MissingSource)) throw error;
          process.stderr.write(`${object.id} ${error.message}\n`);
        }
      }
    }
  },
  compare(args) {
    const reference = JSON.parse(
      readFileSync(join(resolve(args[0] ?? ''), 'manifest.json'), 'utf8'),
    ) as Manifest;
    const mine = new Map(checked(sourcesHere()).files.map((file) => [file.path, file.sha256]));
    const differ: string[] = [];
    const absent: string[] = [];
    let same = 0;
    for (const file of reference.files) {
      const sum = mine.get(file.path);
      mine.delete(file.path);
      if (!sum) absent.push(file.path);
      else if (sum === file.sha256) same++;
      else differ.push(file.path);
    }
    say(`same as the reference: ${same} of ${reference.files.length}`);
    some('different', differ);
    some('not made here', absent);
    some('not in the reference', [...mine.keys()]);
  },
  generate(args) {
    if (!args[0]) throw new Error('generate needs the folder of an unpacked pack');
    const result = generate(root, resolve(args[0]), sourcesHere());
    say(
      `${result.objects} objects written; ${result.taken} files unchanged, ${result.patched.length} patched`,
    );
    some('kept, the object file exists', result.kept);
    some('patches to read', result.review);
    mkdirSync(join(root, 'work'), { recursive: true });
    writeFileSync(join(root, 'work', 'unresolved.json'), `${JSON.stringify(result.unresolved, null, 1)}\n`);
    say(`${result.unresolved.length} files of unknown origin, listed in work/unresolved.json`);
  },
};

// A reader that stops early, such as `head`, is no error.
process.stdout.on('error', (error: NodeJS.ErrnoException) => {
  if (error.code !== 'EPIPE') throw error;
  process.exit();
});
const [name = '', ...args] = process.argv.slice(2);
const command = Object.hasOwn(commands, name) ? commands[name] : undefined;
if (!command) {
  say(`Usage: npm run pack -- <${Object.keys(commands).join('|')}>`);
  process.exitCode = 1;
} else
  try {
    await command(args);
  } catch (error) {
    say(`error: ${(error as Error).message}`);
    process.exitCode = 1;
  } finally {
    used?.keep();
  }
