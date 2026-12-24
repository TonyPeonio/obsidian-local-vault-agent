# Development

```bash
npm install
npm run dev     # watch build → main.js
npm test        # unit tests (vitest), no Ollama needed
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

**End-to-end tests in Obsidian.** `e2e-obsidian/` drives the built plugin inside a real, sandboxed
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
no request is made). A second spec (`streaming.e2e.ts`) uses a stand-in that streams slowly, like a
model: a reply drawn block by block ends as exactly one render of the finished text by Obsidian's
own renderer, a message sent meanwhile waits in the queue, Stop hands the queue back, the list
stays where the reader scrolled, a pasted picture is saved as an attachment, read and sent, and the
markdown rendered while streaming is measured against redrawing everything every 120 ms. It has its
own `package.json`, so the plugin's lockfile and release build do not carry the test runner. It runs in GitHub Actions under a virtual display
(`.github/workflows/e2e-obsidian.yml`) on a push to `main` or to a branch named `e2e/**` that touches the plugin; the workflow fails
unless the report says that every spec of the first file passed and none failed. Locally it opens an
Obsidian window, which is why it is not part of `npm test`. The window is drawn in software
(`--disable-gpu`). That switch was added on a desktop whose graphics card was running a model:
5 of the 9 specs there were then passed without it and 9 of 9 with it, on one occasion
(2026-11-17). The local run was not repeated on the final code of 0.9.0, and the tenth spec (vault
suggestions, 0.10.0), the eleventh (turning a check off in the chat, 0.11.0) and the twelfth (links
for orphans, 0.11.0) have not been run locally at all; the workflow in GitHub Actions is the run to rely on.
The specs added from 0.12.0 on have not been run locally either. All of them, with the two of 0.14.0 (a checklist without a server that notices one by itself; the vault check from the first screen), pass in the workflow.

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
notes plus 660 filler notes in their own folders, facts in `scripts/large-facts-test-vault-x3.json`). `npm run bench-matrix` runs
several configurations back to back (`RUNS=2` for variance) and prints one table;
`npm run bench-table a.json b.json` renders a before/after comparison. Add a scenario whenever a
real-vault failure is reproduced; the results in `bench/` are the release gate.

To release: bump `version` in `manifest.json` and `package.json`, add the version to
`versions.json`, write `release-notes/<version>.md`, commit, then push a tag named exactly
`<version>`. The release workflow builds, tests, attests and publishes the GitHub release.

`test-vault/` is a small sample vault. To try the plugin in Obsidian, open that folder as a
vault and copy `main.js`, `manifest.json` and `styles.css` into
`test-vault/.obsidian/plugins/local-vault-agent/`.

The core (`agent.ts`, `tools/`, `search.ts`, `index.ts`, `ollama.ts`) has no Obsidian
dependency and is unit-tested against an in-memory vault; `obsidian-vault.ts`, `view.ts` and
`main.ts` are the thin Obsidian layer.
