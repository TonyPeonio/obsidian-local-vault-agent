# Development

```bash
npm install
npm run dev     # watch build → main.js
npm run check   # the types and the rules, after each change
npm test        # all tests (vitest), no Ollama and no Obsidian needed; a minute or two (npm run test:quick: all but the slowest file)
npm run e2e     # runs the real agent loop against a live Ollama over ./test-vault
npm run make-vault && npm run e2e:large   # the scored benchmark (see benchmarks.md)
npm run build   # type-check + Obsidian review lint (0 warnings) + production bundle
npm run bench:retrieval  # search alone, 240 questions with known answers (needs the embedding model)
npm run bench:ttft    # seconds to the first words, six cases (needs Ollama and the chat model)
npm run bench:quick   # quick answers against the whole assistant (MODE=quick or full; DRY=1 needs no model)
npm run bench:scale   # the large-vault measurements (see benchmarks.md)
npm run bench:render  # how much markdown is rendered while a reply streams, before and after
npm run e2e:dom       # the chat view's and the setup checklist's DOM code in a headless Chrome or Edge
npm run pictures      # the README's pictures, from the plugin's own code (needs make-vault once, and ffmpeg)
npm run e2e:obsidian  # end-to-end tests in a real Obsidian; opens an Obsidian window
```

## The tests, and how to add one

`npm test` runs everything below. While working on one thing, run one file:
`npx vitest run tests/undo.test.ts`, or one test of it with `-t "part of its name"`.

| Where | What it tests |
| --- | --- |
| `tests/*.test.ts` | The code without a screen, on an in-memory vault (`FakeVault`) and a scripted model (`FakeOllama`), both in `tests/fakes.ts`. |
| `tests/ui/*.test.ts` | The whole plugin, started as Obsidian starts it, on a page in memory: the chat, the dialogs, the settings, the menus, the commands. No window opens. |
| `tests/properties.test.ts` | Rules that hold for any note (undo gives the old note back, a path never leads into an excluded folder), tried on hundreds of made-up ones. |
| `tests/contracts.test.ts` | What others rely on: the tools' names and parameters, settings saved by every version since 0.1.0, what a problem report holds. |
| `tests/kept-files.test.ts` | The files the plugin keeps, broken in every way: what is whole is kept, what is not is left out, nothing throws. |
| `tests/safe-markdown.test.ts` | A reply loads nothing from the internet and runs nothing when it is drawn, and an ordinary one is drawn as it was written. `tests/attacks.ts` lists what was found to do harm in Obsidian and what is drawn instead; `tests/drawn.ts` asks another markdown reader what a text would load. |
| `tests/code-in-markdown.test.ts` | What counts as code in a reply. `tests/obsidian-reads.ts` holds Obsidian's own answers for hundreds of texts. |
| `tests/readers.test.ts` | Each of the readers behind that by itself: the one that does as Obsidian against Obsidian's answers (`tests/obsidian-answers.ts`), the common one against `marked` on thousands of made-up texts. |
| `tests/ui/drawn-page.test.ts` | The second look at a reply, once it is a page: what is quiet stays, what would load, run or cover the chat is taken out. |
| `tests/note-lines.test.ts` | Where a note's properties end, which lines are code, what day it is: one answer for everything that reads notes. |
| `tests/ui/copies.test.ts`, `tests/gardener.test.ts` | Clean-ups that rewrite links and delete copies: no link is dead or leads to another note afterwards, wherever the user stops. Tried on vaults made at random. |
| `tests/ui/vault.test.ts` | The layer between the tools and Obsidian; the first half asks Obsidian's one and the in-memory one the same questions. |
| `tests/ui/nightly.test.ts` | The nightly jobs from start to end: what is queued, what a restart, Stop, a full queue or a change made meanwhile leads to. |
| `tests/nightly-review.test.ts`, `tests/scheduler.test.ts` | What of an inbox stays in the daily note after the nightly job: no item is lost, and one that arrived in other words does not come back. In many languages, and with items that are nearly the same. |
| `tests/nightly-weeks.test.ts` | Whole weeks of nights and reviews, made up: whatever the model writes and the user answers, no item is lost. And a note written anew by a second night, where every line of the first one has to stand below its heading and its item again, and every table and block of code has to be whole. |
| `tests/ui/safeguards.test.ts` | What the plugin promises not to do: a change without its diff, a word out of a private note, a page nobody asked for. |
| `tests/ui/saved-files.test.ts` | Settings, chats and lists that a sync replaced or that cannot be read: nothing is lost or written over. |
| `tests/tools-exact.test.ts`, `tests/jobs-and-sources.test.ts`, `tests/edges.test.ts` | Small parts to the letter: what a tool answers, when a job is due, how a source is linked. |
| `tests/*-exact.test.ts` (`agent`, `gardener`, `index`, `quiz-and-quick`, `search`, `servers`) | The same for the large parts, as rules a person would notice when they break. |
| `tests/never-hangs.test.ts` | Every exported function is given long awkward texts, in each of its first three places (as a text, a list, a note, or a vault with such a note), and four times as long ones when it took its time: what grows with the square of the text is seen. A new function is tried without a test of its own. Not tried: one that takes a report, a menu or a page (some 15 of 100), and one that is not exported but through those that call it. |
| `tests/rules-source.test.ts` | Rules of the project, read from the code itself: where requests are made, where notes are written (through Obsidian, an editor or the file system), nothing of Node, no unused text or style. They look for the names of functions: they find what someone writes by habit, not what someone hides. |
| `tests/languages.test.ts` | Words in languages without spaces, with accents apart from their letters, and questions that end in another sign than "?". `tests/languages-before.json` holds what 0.17.1 found for English and German questions: that has to stay. |
| `tests/line-finder.test.ts` | The model's regular expressions (`line-finder.ts`, `looks.ts`, `expression.ts` and `steady-finder.ts` in `src/tools/`) find what `RegExp` finds, and none freezes the window on a long line. |
| `tests/index-left-out.test.ts`, `tests/index-load.test.ts` | The index goes on without a note that cannot be read or embedded, and is loaded only where it is used. |
| `tests/open-note.test.ts`, `tests/open-file.test.ts`, `tests/folder-scope.test.ts`, `tests/ui/asked.test.ts` | "This note", "this paper" and a folder picked with `@`: what is attached, and where is searched. |
| `tests/edit-selection.test.ts`, `tests/ui/edit-selection.test.ts` | Editing the selected text: exactly that passage changes, also when the note changes meanwhile. |
| `tests/excluded-since.test.ts`, `tests/ui/excluded-later.test.ts` | A folder excluded after a chat has read from it: the model starts afresh with the next question, so nothing of its text is sent, however it got into the chat (`src/excluded-since.ts`). |
| `tests/earlier.test.ts`, `tests/ui/long-chat.test.ts`, `tests/ui/draft.test.ts` | What a long chat keeps although the model no longer reads it, and the text in the message box that was not sent. |
| `tests/undo.test.ts`, `tests/ui/undo-renamed.test.ts` | Taking a change back (`src/undo.ts`), also when the note was edited, renamed or moved since. |
| `tests/diff-parts.test.ts`, `tests/ui/parts.test.ts` | A change of which only some parts are taken (`src/diff-parts.ts`): what is written, undone and told to the model is what was ticked. |
| `tests/note-risks.test.ts` | What the diff warns of: every way in `tests/attacks.ts` to load or run something from a note is named, and an ordinary change is not. |
| `tests/rules-docs.test.ts` | The documents and the version numbers against the code. |

**A change to the interface** gets a test in `tests/ui`. `startPlugin` (in `tests/ui/app.ts`) starts the
plugin over the notes you give it, and hands back what a person can see and do:

```ts
const p = await startPlugin({ notes: { "Plan.md": "alpha\n" } });
p.server.replies = [{ tool: "edit_note", args: { path: "Plan.md", old_text: "alpha", new_text: "beta" } }, { content: "Done." }];
await p.ask("Change alpha to beta");
await p.dialogWith("Plan.md");              // the diff is open…
expect(p.app.text("Plan.md")).toBe("alpha\n"); // …and nothing is written yet
await p.click("Approve");
await p.answered();
expect(p.app.text("Plan.md")).toBe("beta\n");
```

`p.server.replies` is what the model answers, in order; `p.server.chats` is what it was sent, so
`expect(p.server.chats).toEqual([])` proves that something works without the model. Wait with
`until("what for", () => …)`, not for a number of milliseconds.

**Where a link leads** is Obsidian's decision, and it depends on the note with the link: of two notes with
one name it is the one nearer to it, unless a path fits exactly. `tests/links.ts` holds that rule for both
test vaults; it gave the same answer as Obsidian's own function for 200,000 made-up questions. In `src/` ask
`vault.linkTarget(link, note)` (or `linkedNotes` in `src/linked-notes.ts`) for a link, `vault.fileAt(path)`
for "is there a file at this path?", and `vault.resolve(name)` only for what a person or the model typed: it
also finds a note of that name somewhere else.

**When a test fails after a change**, the change is the first suspect, not the test. Three kinds are
meant to stop you and make you decide:

- *A table in `contracts.test.ts`* (a tool or a parameter is new, gone or renamed): saved chats, prompts
  and other plugins use the old name. If the change is wanted, change the table with it, and say so in the
  release notes.
- *The count of places that write* in `rules-source.test.ts`: a new one has to go through the approval
  (`writeWithApproval`, or `requestApproval` in a tool). Check that first, then count it.
- *A made-up input* in `properties.test.ts`: the message names a seed. Put it as the last argument of that
  `each(…)` to run only that input. Do not lower the number of runs to make it pass.

`npm run build` checks the types of the tests too (`tsconfig.tests.json`). A test that needs a plugin object
with only a few parts of it makes one with `bare(LocalVaultAgentPlugin, { … })` from `tests/fakes.ts`.

Never make a test pass by loosening what it expects, by `.skip` (a rule refuses it), or by a longer
wait. If the old expectation is wrong, say in the commit why.

**Do the tests notice?** A line that ran in a test is not a line that is tested. The way to find out is to
break the code on purpose, one small change at a time, and see whether a test fails;
[Stryker](https://stryker-mutator.io) does it by the thousand. It is not among the plugin's packages: in a
copy of the folder, `npm install --no-save @stryker-mutator/core @stryker-mutator/vitest-runner`, then
`npx stryker run` on one or two files at a time (each takes minutes to an hour). `tests/edges.test.ts`,
`tests/kept-files.test.ts`, `tests/jobs-and-sources.test.ts` and the `-exact` files hold what it found.

**How a note is read.** Where its properties end, which lines are code (a `#` there is no heading), what a heading is
and what day it is where the user is have one answer each, in `src/note-lines.ts` (`propertiesLength`, `CodeFences`,
`headingIn`, `localDate`). Do not write another pattern for one of them: there were nine, and each was wrong somewhere
else.

**Whether an inbox item arrived** in a topic note is decided by `withoutTrace` in `src/scheduler.ts`, because the
nightly job takes it out of the daily note. The model writes it in other words, so more than half of its words will
do, but every number and every address has to be there, and all that tells it from another item ("sheet A", "call
Maria"). In doubt the item stays where it was: that costs a line to delete, the other way costs what the user wrote.
When a change makes an item come back that did arrive, first add it to the second list in
`tests/nightly-review.test.ts`, then see that nothing in the first list is lost by the fix.
A second night can write a topic note anew that still waits from the first. What it drops of that is put back by
`withEarlierItems`, each line into the section it stood in: the daily note it came from does not have it any more.

**The verdict of a quiz answer** is read by `parseGrade` in `src/quiz.ts` from whatever the model sends: a verdict, a
mark, yes or no, or only words. The worst mistake is to show a wrong or half-right answer as correct, for it is then
missing from the review note. A bad mark counts as it is. A good one gives way to what the feedback says of the answer
itself ("your answer is incomplete"), but not to a "wrong" or "incomplete" said of the matter ("combustion is
incomplete"). The lists are in `tests/quiz-and-quick-exact.test.ts`; add the model's reply to them before you change
a pattern.

**The words of the search** are kept in one form (`stem` in `src/retrieval.ts`), and a word with a hyphen also by
its parts. Singular and plural must come to the same form; it need not be a word (*cache* and *caches* are `cach`), so
it is never shown to anyone: `wordForms` gives the word as it was written. A new rule may not bring two different
words together: `tests/search-exact.test.ts` has the pairs, and those that must stay apart. When what is stored of a
note changes (how it is cut, the text a vector is made of), raise `EMBED_FORMAT` in `src/index.ts`; the notes are then
cut again at the next start, and only new text is embedded.

**No expression may look through the rest of the text from every place.** One for headings did, and a line with a few
thousand spaces in it, which a clipped page can have, stopped Obsidian for minutes. `tests/never-hangs.test.ts` names the
function and the text that is slow in it. What helps:

- `/\s+$/`, `/[.,]+$/`: `trimEnd()`, `withoutAtEnd(text, ".,")`.
- `/open[^]*?close/g`: `replaceBetween(text, open, close, …)`.
- `/\[\[[^\]]*\]\]/g`: a limit no real one reaches, `[^\]]{0,1000}`.
- `/^\s*x/gm`: `[^\S\r\n]*` for `\s*`, which goes on over the ends of lines.
- Two parts next to each other that can match the same signs (`\s+(.+?)\s*#*\s*$`): take the line apart in steps.

**What a reply may show** is decided twice. First in its text, by `src/safe-markdown.ts` (`forDrawing`, the only way
to `MarkdownRenderer`); then on the finished page, by `src/drawn-page.ts`, which runs before Obsidian and other
plugins fill in embeds, formulas and code blocks, and while the page stands in no window yet (`drawnApart`: a frame
begins to load as soon as it stands in one). One thing is loaded even earlier, while the element is made: the picture
before a video, up to Chrome 142. So `drawnApart` gives that attribute another name in the text. Neither look relies on
the other. A page someone clipped can tell the
model what to answer, so an answer is a stranger's text. Rules, each learned from a hole:

- What is not certain to be harmless is made harmless: a tag loses its style, or gets a space (`< img`, `! [`) and is
  words. It never gets a list of dangerous spellings: there is always one more.
- An ordinary answer loses nothing. What the chat keeps, copies and puts into notes is this text too (`safeMarkdown`),
  so nothing with words in it is taken out, and code stays as the model wrote it wherever it is certain to be code.
- Code is left alone, so what counts as code decides everything. `src/code-in-markdown.ts` reads the text as
  Obsidian does, whose rules are not those of other programs (``*a `b* c` `` has no code in it), and as the common
  standard has it. Only what is code by all of them is left alone. **Do not simplify a rule there because it looks
  odd**: each is the answer of Obsidian's own reader, kept in `tests/obsidian-reads.ts`
  and `tests/obsidian-answers.ts`.
- Pictures and tags are not all. A formula can carry a style or a picture (`\mmlToken`, `\style`, `\bbox`,
  `\unicode`), a Mermaid drawing an address, a callout its icon, and other plugins run code blocks, inline code that
  starts with `=`, commands between `<%` and `%>`, and all of them written as HTML. A note shown inside a reply
  brings all of that with it, so `![[Note]]` is drawn as a link to it.
- Nothing in a reply may lie over the chat: an invisible link there would take the next click. A popover does, whatever
  the styles say.
- The page has signs without width in it (before a `=` that starts code, after the `<` of a command). `asWritten` takes
  them out of what is copied; whatever else gives text of the page to a person has to do so too.
- It may not search from every mark to the end of the text: a small model that gets stuck writes the same
  characters thousands of times, and Obsidian stands still while such a text is read (`tests/never-hangs.test.ts`).

The unit tests cannot ask Obsidian. After a change to one of these three files run *E2E in Obsidian* on GitHub
(below): `drawn.e2e.ts` gives every text of both lists to a real one.

## The checks that need more than Node

**The chat view in a browser.** `npm run e2e:dom` bundles the chat view with a stand-in for
Obsidian's API (`scripts/dom-check/obsidian-shim.ts`) and runs it in a headless Chrome or Edge
against a scripted agent: a reply streaming block by block with a selection that survives, the
list following only at its end, the status line and the summary line, the queue and Stop, a
pasted picture, the first screen, and the setup checklist from no server to a finished index. It
runs the chat and the checklist in two browsers at once, prints each check and writes a screenshot
of each to `.e2e/dom-check/` (`chat.png`, `setup.png`). It needs no Obsidian and no Ollama, and skips itself when no browser
is installed. It is not Obsidian: markdown is rendered by a small stand-in, so it checks the view's
own code, not Obsidian's renderer.

**The README's pictures.** `npm run pictures` draws them with the same stand-in, over the generated
vault of the benchmark: the panel, the dialogs, the passages found, the vault report and the diff are
what the plugin's code produces there. The answer in the recording is one a model wrote in the
benchmark (`qa-decision` in `bench/0.9.0-fin3-1.json`, `qwen3.5:9b` on an RTX 5070), given to the
plugin's agent as fast as that model wrote it. The window around it, colours and icons are close to
Obsidian's, not Obsidian's own.

**End-to-end tests in Obsidian.** `e2e-tests/` drives the built plugin inside a real, sandboxed
Obsidian with [wdio-obsidian-service](https://github.com/jesse-r-s-hines/wdio-obsidian-service),
against a scripted stand-in for Ollama: ask in the chat → the diff dialog (nothing written yet) →
approve → the note is changed; reject → unchanged; undo → restored; the change history; the
setup checklist; the set-up for a slow machine offered in the checklist after a slow speed test,
applied and put back, with no request to the model; the sample notes; vault suggestions that learn a folder rename from an approved
fix and use it in the next report; a check of vault suggestions turned off and on by a sentence in
the chat, with no request to the model; links for orphans proposed and added without the model (an
orphan beside an index note gets its link under `## Related`, with no request to the model); a
mistyped command answered in the chat with the nearest command as a button that runs it, and
`/help` as a reply that is saved with the chat, with no request to the model for either;
`/find` showing a passage as a card, the click on the card opening the note, and the plain line
when nothing matches, with no request to the model;
*Check this note* on an open note (the report names that note's moved link and not another note's
broken link, the button of that report repoints it after one approval, no request to the model);
the right-click menus (the menu Obsidian builds for a note holds the plugin's entry, the one for a
folder holds *Check this folder*, and using it reports that folder in the chat);
related notes listed for the open note and added under `## Related` (a note that writes another's
name, with no request to the model); the
settings page; and
*Report a problem* (the report has the versions, has no note text, chat text or vault path, and
no request is made). Another spec (`drawn.e2e.ts`) gives everything that was ever found to load or run something to Obsidian,
with and without the plugin's check, and asks whether Obsidian still reads code as the plugin thinks it does. The job `older` of the workflow gives the same to
Obsidian 1.7.4, close to `minAppVersion`, and 1.12.7, which has an older browser and draws with Mermaid itself. What
they load is not the same: only there is the picture before a video asked for while the element is made.
A third (`streaming.e2e.ts`) uses a stand-in that streams slowly, like a
model: a reply drawn block by block ends as exactly one render of the finished text by Obsidian's
own renderer, a message sent meanwhile waits in the queue, Stop hands the queue back, the list
stays where the reader scrolled, a pasted picture is saved as an attachment, read and sent, and the
markdown rendered while streaming is measured against redrawing everything every 120 ms. The fourth
(`blocks.e2e.ts`) draws a growing reply in pieces and compares each piece with Obsidian's own drawing. The folder has its
own `package.json`, so the plugin's lockfile and release build do not carry the test runner. It runs in GitHub Actions under a virtual display
(`.github/workflows/e2e-obsidian.yml`) on a push to `main` or to a branch named `e2e/**` that touches the plugin; the workflow fails
unless the report says that every spec of the first file passed and none failed. Locally it opens an
Obsidian window, which is why it is not part of `npm test`. The window is drawn in software
(`--disable-gpu`). That switch was added on a desktop whose graphics card was running a model:
5 of the 9 specs there were then passed without it and 9 of 9 with it, on one occasion
(2026-11-17). The local run was not repeated on the final code of 0.9.0, and the tenth spec (vault
suggestions, 0.10.0), the eleventh (turning a check off in the chat, 0.11.0) and the twelfth (links
for orphans, 0.11.0) have not been run locally at all; the workflow in GitHub Actions is the run to rely on.
The specs added from 0.12.0 on have not been run locally either. All of them, up to those of 0.17.1 (what an answer may show), pass in the workflow.

The benchmark (`scripts/e2e-large.ts`) runs 30 scenarios on a generated 336-note vault
(`scripts/make-vault.mjs`, with `scripts/large-facts.json` recording the facts the checks look
for) and saves per-scenario seconds, model calls, tool calls, errors, guessed paths, repeated
calls, the failed checks and the answers to `bench/<version>[-tag].json`. `MODEL=`, `NUM_CTX=`,
`THINK=on|off`, `TEMPERATURE=`, `PRESENCE=`, `GISTS=1`, `VISION_MODEL=`, `TAG=` and `ONLY=id,id`
select what runs; `PLANT_INDEX=0` asks about a planted note before the index has read it,
`PRESEARCH=0` and `DATA_RULE=0` switch off the search before the first reply and the rule about
text read by tools, `CHAT_URL=` sends the chat through an OpenAI-compatible server.
`node scripts/bench-summary.mjs "bench/<version>-<tag>-*.json"` summarises repeated runs.
In a run limited with `ONLY=`, the result file's list of failed checks also names checks of
scenarios that did not run, under the name of one that did; the pass counts are right.
`VAULT_DIR=` points it at a
vault generated with `SCALE=3 OUT=test-vault-x3 node scripts/make-vault.mjs` (the same
notes plus 660 filler notes in their own folders, facts in `large-facts-test-vault-x3.json` beside the script). `npm run bench-matrix` runs
several configurations back to back (`RUNS=2` for variance) and prints one table;
`npm run bench-table a.json b.json` renders a before/after comparison. Add a scenario whenever a
real-vault failure is reproduced; the results in `bench/` are the release gate.

The packages in `devDependencies` build and test the plugin; none is part of it. `npm audit fix` is fine, `npm audit fix --force` is
not: it goes back to `eslint-plugin-obsidianmd` 0.0.2, and with it Obsidian's review rules are gone. After raising `esbuild`
compare `main.js` before and after. The actions of the workflows and the packages get one pull request a month each from Dependabot;
it is merged when *CI* is green, and for the actions *E2E in Obsidian* too.

To release: `npm version <version> --no-git-tag-version` writes the number into all five files that have it
(`package.json`, `package-lock.json`, `manifest.json`, `manifest-beta.json`, `versions.json`); `tests/rules-docs.test.ts`
names one that was forgotten. Write `release-notes/<version>.md`, run `npm test` and `npm run build`, commit, push, wait
until *CI* and *E2E in Obsidian* are green for that commit, then push a tag named exactly `<version>`. The release
workflow tests, builds, attests and publishes the GitHub release; a tag that was pushed too early leaves a failed one. A
beta is made with the same command (`0.18.0-beta.1`), which then leaves `manifest.json` and `versions.json` alone: the
community store reads those (see *Beta channel* in the [guide](guide.md#beta-channel)). Before a release: *Review branch* and *Run
preview scan* on the plugin's page in the store show what its visitors will read under *Scorecard*; what stands in
[store-listing.md](store-listing.md) is copied there by hand when it changed; and the comparison in the README is read again beside
the other plugins' pages, with its month.

`test-vault/` is a small sample vault. To try the plugin in Obsidian, open that folder as a
vault and copy `main.js`, `manifest.json` and `styles.css` into
`test-vault/.obsidian/plugins/local-vault-agent/`.

The core (`agent.ts`, `tools/`, `search.ts`, `index.ts`, `ollama.ts`) has no Obsidian
dependency and is tested against an in-memory vault. `obsidian-vault.ts` is the layer between it and
Obsidian (`tests/ui/vault.test.ts` asks the same of it and of the in-memory one); `main.ts`, `view.ts`
and the dialogs are the interface.
