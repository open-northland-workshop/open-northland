# Working on the data pack

- **Never commit a file of a game or a mod, nor one made by editing it.** Say where it comes from in an object
  file and patch it. `npm run pack -- check` must pass before a commit.
- `sources/open-northland/` holds only the project's own work. Putting a file there states that; no tool does it
  unasked. Use `add --own` only when the user says the file is all the project's own work; its search for originals is
  no proof.
- `check` compares only with sources that are here. Never patch a text into another language: the patch would hold the whole
  translation, or the text of an edition you do not have.
- What may not be passed on, or whose rights are not settled, goes to the source `open-northland-restricted-assets`: `voices/`,
  `graphics/` of doubtful or unknown origin, `translations/` of the games' texts and `maps/` by other authors. It is a
  private repository; only `sources.json`, object files and instructions name it here. Never copy a file from it.
- Edit built files in `data/` and run `npm run pack -- save`, rather than writing a patch by hand. Never delete changed
  files there: `status` lists them, and only the user may drop them with `restore`.
- New files come with `add`, and leave with `remove`; do not write or delete their object files by hand. For anything made
  from a file of the pack use `add --like`.
- `.cache/` holds content of the sources: never commit or copy anything from it. A command may trust what is kept there
  only after it has compared all that it was made from; when unsure, make it anew. Before a release, and after a change of
  how things are kept, `npm run pack -- check --full` must pass.
- After a change that is meant, also one of a program in `tools/data-pack/steps/` or of a `why` alone, run `npm run pack -- lock` and
  commit `pack.lock.json` with it. Never write a recipe there by hand.
- The pack's layout is a contract with the converter: change `docs/DATA-PACK.md` and both sides in one commit.
- Own graphics (`.bmd`, `.pcx`) are the source `open-northland-assets`, a repository of its own. A change of one needs a
  commit there as well.
- `npm run check:data-pack` checks the JSON files and what they name. CI runs it; it has no sources, so it does not replace
  `npm run pack -- check`. Tests use made-up data only.
