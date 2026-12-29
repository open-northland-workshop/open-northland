# Source data pack

Builds the game's source data pack (`data.zip`) from the original games and mods **you** supply, plus the
project's own work. No file of a game or a mod is stored here: an object file says where each pack file
comes from and what changes, a patch gives only the new values. [DATA-PACK.md](../docs/DATA-PACK.md) describes the pack,
`tools/data-pack/` holds the program. Paths below are relative to this folder; the commands run from the repository's
root.

## Use

`npm ci`, then `node node_modules/ffmpeg-ffprobe-static/install.js`, which downloads the ffmpeg that films need (240 MB;
`npm ci` leaves it out). Put your copies in `sources/<id>/` (an installation folder or a mod's
folder) or `sources/<id>.zip`. `npm run pack -- sources` lists the ids and what was found.

A copy elsewhere is named in `sources.local.json`, which Git ignores:

```json
{ "wonder-pl": "D:/Games/8th Wonder", "asgard-de": { "partial": ["D:/extracted/asgard-de"] } }
```

The project's own graphics are in formats of the games (`.bmd`, `.pcx`), which this repository does not accept. They are
the source `open-northland-assets`, a repository of its own. The tool treats it as the project's own work, as it does
`sources/open-northland/`, and writes new and changed graphics there; commit them in that repository.

A source folder may be a Git clone; its `.git` is not read. `open-northland-restricted-assets` is such a repository, a
private one, for work whose rights are not settled or not only the project's. Do not add it as a submodule. A small
file that never changes, `open-northland-source.txt`, identifies it.

`partial` is a folder with only some files of an edition, at their paths inside it. Its edition is not checked.

| `npm run pack -- <command>` | Does |
| --- | --- |
| `sources` | list the known sources and which are here |
| `check [--full]` | resolve every object, compare with `pack.lock.json`, look for original content; `--full` uses nothing kept from before |
| `lock` | record the current results and recipes in `pack.lock.json` |
| `build [--zip] [--full]` | write `data/`, and `dist/data.zip`; `--full` makes everything anew |
| `status` | list what was changed by hand in `data/` since the last build |
| `save [file...] [--why "reason"]` | turn changed files, or all of them, into patches of their objects |
| `restore <file...>` | drop a change: write the file as its object makes it |
| `add <file> --own` | make a file you put in `data/` part of the pack, as the project's own work |
| `add <file> --like <file of the pack> [--why "reason"] [--no-shadow]` | add a variant of a file of the pack, with its shadow |
| `remove <file> [--own] [--no-shadow]` | take a file, and its shadow, out of the pack for good |
| `diff [object or folder...]` | show patches as `git diff` would, from your own originals; coloured in a terminal, `--no-colors` turns that off, `--colors` forces it |
| `compare <folder>` | compare with an unpacked pack |
| `generate <folder>` | write missing object files for an unpacked pack; existing ones are kept |

The lists of source files and their checksums are kept in `.cache/sources/`. Every command looks at the size, times and
number of each source file and reads again what is not as it was; a listing that is damaged or missing is made anew. The
first command after new sources come reads them whole, which takes a minute or two.

`.cache/objects` keeps what every object gave: checksums, not files. A build makes an object again when its JSON, a patch
file, a source file it looked at, any code of `tools/data-pack/`, or the version of Node is another. It then writes the files
of `data/` that are gone or differ. `build --full` believes none of this: it reads all sources and all of `data/`, and runs all
programs but `film`. The result is the same; use it when in doubt.

`check` still checks every object, patch and source. It uses the same records, and searches the sources again only for files
whose patches changed, or for all once any source text or picture, or the code, changed. What it found is kept as well, so
an error does not go away by itself. `check --full` uses nothing that is kept.

An object whose source you do not have is skipped, so a pack can be partial. Each game has
a main edition (`asgard-pl`, `northland-en`, `wonder-pl`, `saga-de`), which gives the maps and all it shares with the others.
Files of one language that need another edition are an object of their own (`<map>-ger.json`), so a missing edition costs
its language and not the map. A campaign file
holds what no other file tells; the build adds the list of its maps and leaves out films, logos and languages that are
not there. A campaign without its map picture, or without a language all its maps have, is left out.

## Change a file

1. `npm run pack -- build`, then edit files in `data/` with any program.
2. `npm run pack -- status` lists them. A build stops while there are changes that are not saved.
3. `npm run pack -- save --why "Give the axe its new weight."` writes the patches, `pack.lock.json` and the manifest in `data/`.
4. `npm run pack -- check`, then commit.

`save` handles sprite libraries (`.bmd`), pages (`.pcx`) and texts (`.ini`, `.cif`, `.inc`, `.txt`, `.hlt`). It writes a patch
only if the object built with it gives the changed file; for pictures the pixels count, not how a program packed them. A
patch belongs to one file: a frame that other libraries hold too changes only there, and `save` names the others. A
second change joins the first patch of the file when both have the same `why`, or none. A file taken unchanged from
`sources/open-northland/` is changed there.

## Add or remove a file

Files are named by their path in the pack, with or without `data/`.

- `add <file> --own` states that all of the file is the project's own work. It is copied to
  `sources/open-northland/`, a graphic to `open-northland-assets`, at its path in the pack, and gets an object file. A file that equals one of a source, or
  repeats its pixels or its text, is refused. The search sees only sources that are here, and only samples a large library.
- `add <file> --like <file of the pack>` copies the steps that make the other file, its patches included. Later changes of
  that file do not reach the variant. If the new file is in `data/` already, its difference becomes a patch; if not,
  `data/` gets a copy to edit and `save`. The shadow is a copy too (`body_s_variant5.bmd` for `body_variant5.bmd`);
  nothing is drawn for it.
- `add` writes over nothing. If the object file of that name is there but does not make the file, the new steps are
  added to it.
- `remove <file>` drops the file's steps, and the object file with its patch files when nothing is left. A file of a
  `folder/**` goes to `except`. A file of the project's own is deleted only with `--own`, and only if no other
  step uses it.
- The game shows a graphic only when a rule file (`.ini` or `.cif`) names it. Neither command edits rule files; `remove`
  lists those that still name the file.

Both bring `pack.lock.json` and the manifest in `data/` up to date.

## Recipes

`recipe` in `pack.lock.json` is a short checksum (16 hex digits) of what this repository tells about making the object: its
steps, its patch files, and the programs its `run` steps name with all files those import. It needs no source and is the
same on Windows and Linux: line ends and the layout of the JSON do not count. `lock`, `save`, `add` and `remove` write it together
with the checksum of the result.

`npm run check:data-pack`, which CI runs, fails and names the object when its recipe is not that of the repository. So whoever
changes an object, a patch or a program also builds the object and records what came out: run `npm run pack -- lock`. That holds for
a change that leaves the result as it was, such as another `why`; `check` and `build` compare only results and say nothing
of it. `lock` leaves the record of a skipped object alone, its recipe included, so someone who has the source must run it.

A recipe does not tell all: the content of the sources, `sources/open-northland/` included, and the code in
`tools/data-pack/src/` that no program imports are not part of it. The same recipe is therefore no proof of the same result.

## Layout

| Path | Holds |
| --- | --- |
| `sources.json` | the known sources and the file that identifies each edition |
| `sources/open-northland/` | the project's own work, a source like any other; its graphics are in `open-northland-assets` |
| `../tools/data-pack/` | the program: `src/`, the programs `run` steps name in `steps/`, and `scripts/check-format.ts` |
| `assets/` | one JSON file per object, in the folder its files have in the pack |
| `pack.lock.json` | per object the file count, one checksum of its files and its recipe |
| `data/`, `dist/`, `work/`, `.cache/` | results, ignored by Git; `data.state.json` records what was built |

## Object files

An object is what one edits: a sprite library with its shadow, a map folder, a rules file. Its id is its path
below `assets/`. Steps run in order.

```json
{
  "steps": [
    { "take": "data/logic/goodtypes.ini", "from": "cnmod-1.3.2" },
    {
      "patch": "goodtypes.ini",
      "sha256": "checksum of the file just before this step",
      "why": "reason for the change",
      "edits": ["@ 87  word 2: 0"]
    }
  ]
}
```

- `take` is a file, a whole folder as `folder/**`, or a list. Letter case does not matter; the result has the
  source's spelling.
- A file goes to the object file's folder under its own name. `to` changes that: a new name for one file, or a
  folder ending in `/`. It is relative to the object file and cannot leave the pack.
- `except` lists files of a taken folder to leave out, relative to that folder.
- A step that overwrites an earlier one needs `"replace": true`. Two objects never write one file.
- `run` makes files from one source file with a program of `tools/data-pack/steps/`, for a file the pack keeps in another form.
  `take`, `from` and `to` (a folder) are as above; `with` holds what else the program is told.
  `except` lists made files to leave out; `pick` keeps only those it names, each under a new name:
  `{ "hut.bmd": "hut_variant2.bmd" }`.
- `frames` names a sprite library an earlier step made and replaces frames of it with those of the library in
  `take` and `from`: `map` lists `412-419 = 0-7`, `5 = 3` or `9-10 = empty`. A frame of the project's own must not
  hold more than a tenth of the pixels of the frame it replaces.
- `patch` names the result to change. `encoding` is its code page (`cp1250`, `cp1251`, `cp1252`, `utf-8`) when
  it is not ASCII. `edits` holds the patch; a long one lies beside the object file and is named by `file`.

| Program | Makes |
| --- | --- |
| `map-text` | `map.ini` and its five includes from a packed `map.cif` |
| `strings-text` | `strings.ini` from a packed `strings.cif` |
| `cultures1-sprites` | a sprite library, its shadows and its palette from objects of Cultures 1. `with` gives its `name` and `frames`, each `<library> <bob> <palette> <x> <y>` |
| `campaign-pictures` | the campaign screen's map, title logos and route pieces as PNG, from the library the game's menu draws. `with` gives the `library`, the `palette`, `frames` by file name, `holes` to cut out of them and `routes` |
| `frame-shades` | a sprite library, `name`, whose frames `first` to `last` have other shades of the same materials. `shades` gives for a ramp of 16 palette colours the new shade of each |
| `ground-repairs` | ground pages joined at their block edges, edges in the colour of their ground, an edge for deep water and masks without their dirty column, all from the game's own pixels. `with` lists them |

What a program made from a `folder/**` is kept in `.cache/` until the code, the options or a file it read changes.
The ground pages take over a minute the first time.

The program `film` encodes with the ffmpeg of a pinned npm package. The first build takes some ten minutes for it;
then `.cache/` keeps the films until their source, the options or the program changes. Another system's ffmpeg writes
other bytes, so for films the lock records the source file and the options, not the result.

## Patches

```text
@ 14  char 23: x                replace a character
@ 14  chars 23-24: xy           replace characters
@ 14  char 23 insert: x         insert before character 23
@ 20  word 8: new               replace a word
@ 20  words 3-5: new ones       replace words
@ 31  line: A new line.         replace a line
@ 31  insert: A new line.       insert before line 31
@ 40-52  delete                 delete lines; also `word 8 delete`, `chars 3-4 delete`
@ 42  copy 17                   insert a copy of line 17 before line 42
    word 4: 56                  and change the copy; numbers are those of line 17
```

A sprite library (`.bmd`) is patched by pixels. `x,y` count from the frame's anchor, and a frame's `type`, `copy` or
`move` comes before its pixels:

```text
@ 412  empty                       draw nothing
@ 412  type 1                      start from nothing: 1 colours, 2 a shadow, 4 colours with a second byte
@ 412  copy 300                    start from frame 300 as it was
@ 412  move 1 -2                   shift what the frame starts from
@ 412  -5,-30: 17 18 19*4          palette numbers from there to the right; `17/255` with a second byte
@ 412  -5,-30 clear 4              draw nothing on four pixels
@ 412  -5,-30 copy 4,-30 x12       twelve pixels of what the frame starts from
@ 412  42 pixels: AhXmBwA...       all changed pixels of the frame, packed
```

`save` writes one readable row where that says it all, and packs everything else into one line for each frame. That line
holds the places of the changed pixels and, for each, the difference from the pixel that was there or from the one before
it, whichever is shorter; `tools/data-pack/src/packed.ts` describes the bytes. `check` unpacks it to search for pixels of a source.

A page (`.pcx`) has the same lines without `@ 412`, from its top left corner, and `palette 12: 10 20 30`.

- Numbers of lines, words and characters start at 1 and always mean the original, so one edit never moves another.
- A word is a run of letters, digits and underscores. Punctuation and spaces are changed by character.
- A value in double quotes is a JSON string, for empty lines, spaces at an edge and control characters.
- A `.cif` table is patched as text, one line per string with its level as leading tabs.
- A patch may not repeat three consecutive words of the original, nor six of any other source. Use
  `copy`, or change only the words that differ. Runs of numbers give a warning.
- New pixels may not repeat rows of a picture of any source. `check` finds eight equal pixels in a row; three such rows
  in a frame are an error, fewer a warning. Pixels moved within a frame or copied as a whole frame are named, not repeated.
