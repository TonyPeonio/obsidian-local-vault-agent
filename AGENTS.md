# Working on this plugin

For whoever changes this code, person or AI model. Read this first, then the part of
`docs/development.md` about what you change. (`AGENT.md` is something else: a note in a user's vault.)

Three promises come before every feature: nothing leaves the computer unasked, no note changes
without an approved diff, and an excluded folder is never read.

## Commands

| Command | What it checks | Time |
| --- | --- | --- |
| `npx tsc -noEmit -skipLibCheck`, then `npx tsc -p tsconfig.tests.json` | types of `src/`, then with the tests. `npm test` does NOT check types | about a minute |
| `npx vitest run tests/undo.test.ts` | one file; `-t "part of a name"` for one test | seconds |
| `npx vitest run tests/rules- tests/contracts tests/tool-` | the rules below | seconds |
| `npm test` | all, some 4,500 tests; `tests/never-hangs.test.ts` alone takes 1 to 2 minutes | 1 to 4 minutes |
| `npm run build` | types, lint, then writes `main.js`. A lint warning does not fail it: read the output, there may be none | 1 to 2 minutes |
| `npm run e2e:dom` | the chat and the setup checklist in a headless Chrome or Edge | about a minute |

- After each edit: the types, the test file of what you changed, the rules. Before a commit: `npm test`, `npm run build`,
  and `npm run e2e:dom` if you touched `src/view.ts`, `src/setup.ts`, a dialog or `styles.css`.
- Do NOT run `npm run e2e:obsidian` here: it opens an Obsidian window. Push a branch `e2e/<name>`;
  GitHub then runs *CI* and *E2E in Obsidian* on it.
- `npm run e2e`, `npm run e2e:large` and `npm run bench:*` need a running Ollama and the graphics card for minutes to hours. Ask the owner.
- CI runs the tests a second time with `TZ=Pacific/Auckland`: a day must be the user's own.

## Where things are

- `src/agent.ts` the loop with the model and its instructions (`buildSystemPrompt`); `src/prompts.ts` ready-made requests
- `src/tools/index.ts` what the model can call; `src/tool-cards.ts` how a call is shown
- `src/main.ts` start, commands, jobs, `writeWithApproval`; `src/view.ts` the chat; `src/*-modal*.ts` dialogs
- `src/obsidian-vault.ts` the only way to the notes (`VaultAccess` in `src/types.ts`); `src/excluded.ts` what is closed
- `src/index.ts`, `src/retrieval.ts`, `src/search.ts` search; `src/ollama.ts`, `src/openai.ts` the servers
- `src/gardener.ts`, `src/garden-*.ts` the vault report; `src/scheduler.ts` the nightly jobs; `src/undo.ts` undo
- `src/safe-markdown.ts`, `src/drawn-page.ts`, `src/code-in-markdown.ts` what a reply may show
- `src/settings.ts`, `src/settings-tab.ts` settings; `src/i18n.ts` texts; `src/note-lines.ts` how a note is read
- `tests/fakes.ts` `FakeVault`, `FakeOllama`; `tests/ui/app.ts` `startPlugin`: the whole plugin, used like a person
- Never edit by hand: `main.js` (built), `bench/*.json` (measured), `test-vault-large/` (generated), old `release-notes/`

## Rules, and the test that guards each

- A note is written only after its diff: `requestApproval` in a tool, `writeWithApproval` elsewhere.
  `rules-source` counts the places that write. A new one asks first; only then does the count go up.
- Read notes with `vault.listNotes()` and `vault.read()`, never `app.vault.getMarkdownFiles()` or `cachedRead()`:
  those do not know the excluded folders. A command on the open note asks `commandAllowedOn` first.
  NO TEST sees a new place that forgets this: write one, like those in `tests/excluded-commands.test.ts`.
- Requests only from `src/main.ts` and `src/ollama.ts`, only to the user's server (`rules-source`).
- Nothing is drawn as HTML; markdown only through `forDrawing` (`rules-source`, `safe-markdown`, `ui/drawn-page`).
  Do not simplify `src/code-in-markdown.ts`: its odd rules are Obsidian's.
- No Node, no Electron, no look-behind `(?<=` in an expression, no new dependency: it runs on phones (`rules-source`).
- `obsidian` is imported only by the files listed in `rules-source`; no two files may need each other.
- `window.setTimeout`, not `setTimeout`. `localDate()`, not `toISOString().slice(0, 10)`. No `console`. (`rules-source`)
- Every style begins with `lva-` and is used (`rules-source`).
- No expression that looks through the rest of the text from every place (`never-hangs`; cures in `docs/development.md`).
- Names of tools, parameters and commands, and the defaults, do not change (`contracts`, `ui/commands`): saved chats, hotkeys and settings hold them.
- The words the model reads (`buildSystemPrompt`, `src/prompts.ts`, tool descriptions) were measured with a real
  model. NO TEST sees a new wording. Do not improve them in passing; ask the owner, who can run the benchmark.

A failing test is right until you can say why not. Never: `.skip`, a longer wait, a higher limit, a lower number of
runs, a looser expectation. If the old expectation is wrong, say in the commit why. If only a test of speed fails
(`never-hangs`, "takes no longer than"), run that file again alone before you change anything.

## Add a tool for the model

Ask the owner first: the model reads every tool with every message, and of the 10,732 characters allowed for all
descriptions 3 are left (`tests/tool-descriptions.test.ts`). Do not raise that number yourself.
1. `src/tools/index.ts`: a `ToolDefinition` like `findInNote` (reads) or `appendToNote` (writes); add it to `ALL_TOOLS`.
   Keep the answer within `ctx.maxResultChars`; throw `ToolError` with a sentence the model can act on.
2. If it writes: `mutates: true`, `requestApproval`, write, `ctx.recordChange`. Add it to `CONTENT_TOOLS` when the diff is
   the note's text. `src/undo.ts`: unless undoing means putting the old text back, a case in `planRevert`; a line in `describeChange`.
   A tool that makes a note without its own case leaves an empty note behind when undone, and NO TEST sees it.
3. `src/tool-cards.ts`: its icon in `ICONS`, a sentence in `describeCall`, a few words in `describeResult`.
4. `tests/contracts.test.ts`: `PARAMETERS`, and one good call in `READS` or `WRITES`; the number in `tests/tool-cards.test.ts`.
5. `docs/guide.md`: "The model gets twenty tools" and its name. Tests of its own in `tests/tools.test.ts`.

## Add a setting

1. `src/settings.ts`: `LocalVaultAgentSettings` with a comment, and `DEFAULT_SETTINGS`. A value that can be damaged gets a
   `normalize…` in `migrateSettings`. Raise `SETTINGS_VERSION` only together with a step there.
2. `src/i18n.ts`: `set.<name>.name` and `set.<name>.desc`. `src/settings-tab.ts`: `this.row("set.<name>", …)`.
3. If a person types it: `PERSONAL_KEYS` in `src/report.ts`, so that no problem report has it.
4. `tests/contracts.test.ts`: the table of defaults. `tests/ui/settings-page.test.ts`: `CONTROLS`, or `NO_CONTROL` and why.
5. `docs/settings.md` (no test asks for it).

## Add a command

1. For the palette: `addCommand` in `src/main.ts`, its name `cmd.<name>` in `src/i18n.ts`, a line in `NEEDS` in
   `tests/ui/commands.test.ts`. If it acts on the open note, add it there to the list under "a note in an excluded folder" too.
2. For the chat: `SLASH_COMMANDS` and, if it asks a model, `COMMAND_MODEL` in `src/mentions.ts`; a case in `runSlash` in `src/view.ts`.
3. `docs/guide.md` names every command (`rules-docs`).

## Add a check to the vault report (`/garden`)

1. `src/garden-checks.ts`: `GardenCheck`, `GARDEN_CHECKS`, `allChecksOn`, `applyChecks`, `checksWithFindings`, `NAMES`,
   `checkedList`, `checkedNoteList`, `SYNONYMS`, `describeChecks`.
2. `src/gardener.ts`: `GardenReport`, `CAP`, `gardenVault`, `capReport`, `GardenSection`, `sectionLines`, `SECTIONS`, `renderGardenChat`
   (its `total`); `gardenFixes` for a button. `scopeReport` in `src/garden-scope.ts`; `noteShown` in `src/garden-memory.ts`.
   Careful: `{ ...r }` copies a list you forgot, uncut and unfiltered, and TypeScript says nothing.
3. `src/i18n.ts`: `set.gardenCheck.<id>.name` and `.desc`; the toggle appears by itself.
4. `tests/garden-checks.test.ts` (`full()`), the defaults in `tests/contracts.test.ts`, `docs/guide.md`, `docs/settings.md` ("seven toggles").

## Add a text of the interface

A key in `src/i18n.ts`, places as `{name}`; use it as `t("key", { name })`. `rules-source` finds unused keys and
places that do not fit. Older code has texts written in place: do not copy that.

## Release (only when the owner asks)

1. `npm version <x.y.z> --no-git-tag-version` (writes five files).
2. `release-notes/<x.y.z>.md`: what changed, what was tested and what was not.
3. `npm test`, `npm run build`, commit, push. Wait until *CI* and *E2E in Obsidian* are green for that commit.
4. Push the tag `<x.y.z>`, without a "v". The workflow builds and publishes; never upload a local build.

A beta (`x.y.z-beta.1`) is made the same way and must not touch `manifest.json` or `versions.json`.
