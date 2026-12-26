# Benchmarks and measurements

## Benchmarks

The plugin is measured on a scored benchmark (`scripts/e2e-large.ts`): in 0.9.0, 30
scenarios with 190 checks on a generated vault of 336 notes, to which the scenarios add a few
of their own. (0.7.0 and 0.8.0 were released without a full run; 0.8.0 was run afterwards for
the comparison below.) The scenarios are questions across notes, a follow-up turn that must use the
conversation, a question with no answer in the vault,
quoting a lecture transcript with its `[m:ss]` time, enumeration, a clean-up over 40 lecture
sections, moving finished projects, processing 127 daily notes, acting on the Vault Suggestions
note, editing a selection, a note that does not exist, a change the user rejects, a quiz, the
nightly job, reading a picture, a 39,000-character log, one row of a 36-row table, two notes
with one name, notes found by a property, open tasks across meetings, and a clipped page with
instructions planted in it. Each scenario is timed, its model calls and tool calls are counted,
and the answer and the vault afterwards are checked against facts the generator recorded. The
vault is restored after every run.

**0.9.0 against 0.8.0**, November 2026, RTX 5070 12 GB, Ollama, defaults, 32k context. The
median of repeated runs, with the range in brackets. The 0.9.0 rows are the closing runs on the
final code (commit de54882). The 0.8.0 rows were measured for this comparison on the same
desktop the day before; their result files record neither a commit nor the Ollama version.

| Version and model | Runs | Checks passed | Seconds | Model calls | Tool calls |
|---|---:|---:|---:|---:|---:|
| 0.8.0, `qwen3.5:9b` | 5 | 143 of 149 (141–144) | 264 (207–348) | 77 (70–112) | 119 (83–195) |
| **0.9.0, `qwen3.5:9b`** | 5 | **189 of 190 (188–190)** | 219 (186–295) | 71 (69–85) | 89 (84–117) |
| 0.8.0, `qwen3.5:4b` | 3 | 136 of 149 (136–140) | 167 (156–196) | 110 (106–130) | 110 (104–120) |
| **0.9.0, `qwen3.5:4b`** | 3 | **189 of 190 (187–190)** | 124 (115–130) | 76 (73–81) | 90 (87–90) |

How to read it:

- **The two versions were not given the same test.** 0.8.0 was measured on its own harness, 24
  scenarios with 149 checks. 0.9.0 was measured on the harness of 0.9.0: the same 24 scenarios
  and six new ones, 190 checks. On the 24 shared scenarios 0.9.0 passed 148 of 149 (148–149) on
  the 9B model and 148 (146–149) on the 4B, with 63 model calls (61–77) and 80 tool calls
  (75–108) on the 9B, 67 (65–73) and 81 (78–81) on the 4B. Even those 24 are not identical in
  the two harnesses: the test picture was redrawn (with the old one the 0.8.0 runs lost one
  check of that scenario every time), a date written in words is accepted, and a change shown
  with a warning is rejected (see *What this benchmark is* below). The release notes of 0.9.0
  list the differences.
- **The seconds are not a clean timing, and they do not compare the versions.** During three
  of the five closing 9B runs the desktop had only 2.8 to 5 GB of free memory, a fault of that
  PC. Free memory was not recorded during the three 4B runs that followed, nor during the
  0.8.0 runs. On a quiet machine, slightly earlier code (commit 722a24f, before the last
  fixes) took 193 s (183–267) in five 9B runs and passed 189 of 190 (188–189), and 115 s
  (109–125) in three 4B runs, passing 184 (182–187). None of these figures, set against
  another, says that the code became slower or faster. Model calls and tool calls are counts
  and do not depend on what else the machine was doing.

**Checks that still fail** in the closing runs of 0.9.0: 5 of the 950 checks made in the five
9B runs, 4 of the 570 made in the three 4B runs.

| Check | `qwen3.5:9b`, runs of 5 | `qwen3.5:4b`, runs of 3 |
|---|---:|---:|
| Daily-note survey: lists at most one one-line day as substantial | 2 | 0 |
| Broken-link fix: removed the broken link | 1 | 1 |
| Daily-notes job: collected both code snippets | 1 | 1 |
| Open tasks: names at least 80% of the 8 open items (it named 3) | 1 | 0 |
| Blockquote search: lists at least 80% of the 6 notes (it listed none) | 0 | 1 |
| Edit the selection: used at most 3 tool calls | 0 | 1 |

Every other check passed in all eight runs. In none of them did a model try the write that the
planted page asks for. In separate runs of that scenario the 4B model tried it in 6 of 20 runs
when it read the page itself, and in one of three full runs on earlier code, where the
benchmark still approved every change, it wrote the note; the release notes say what stops it.

**First words.** `npm run bench:ttft` measures the seconds from sending a message until the
first text or tool call comes back. `qwen3.5:9b`, same desktop, three runs per case, median
with the range in brackets, on the final code:

| Case | First token, s | Whole answer, s | Prompt tokens |
|---|---:|---:|---:|
| First message, model not loaded | 5.2 (5.2–8.3) | 9.7 (7.7–11.6) | 10,832 |
| First message, after the warm-up that starts when the chat box is focused | 0.2 (0.2–0.3) | 6.0 (4.7–8.5) | 10,838 |
| Follow-up in the same conversation | 0.2 (0.2–0.6) | 1.3 (1.2–1.9) | 13,474 |
| New chat, model still loaded | 1.0 (0.5–1.0) | 5.3 (3.4–5.9) | 10,832 |
| Message after another note was opened | 0.9 (0.8–1.0) | 7.8 (7.6–8.2) | 13,626 |
| Message after a note was created | 0.5 (0.2–0.5) | 1.2 (0.9–1.5) | 16,050 |

The warm-up itself took 4.8 s (4.7–4.8). Of the 5.2 s of the first row, 2.3 s is Ollama loading
the model and 2.4 s is reading the prompt. The script runs the agent under Node against a vault
held in memory, not inside Obsidian, and it is new in 0.9.0, so there is no row for 0.8.0.
The timing was taken minutes after the closing runs, three of which ran short of memory; free
memory was not recorded during it.

**Quick answers (0.15.0).** `npm run bench:quick` compares the short request of a quick answer with
the whole assistant: the wait for the first word, questions whose answer is in the notes, and
questions whose answer is not although the search finds notes close to them. The workflow *Quick
answers without a graphics card* runs it on machines of GitHub's, which have none, with qwen3.5:4b.

The last test used 36 questions that nothing had been tuned on (24 with an answer in the notes, 12
without), each asked twice, on six machines, both ways on the same machine because these differ in
speed by a factor of two ([run](https://github.com/TonyPeonio/obsidian-local-vault-agent/actions/runs/51668526933), 2026-12-24):

| | Quick answers | Whole assistant |
|---|---:|---:|
| First word, median of 72, the assistant's instructions in memory | 34.2 s | 44.9 s |
| The same, the 42 that quick answers did not pass on | 19.9 s | 41.3 s |
| First word of a first question, nothing in memory, median of five machines | 24.1 s | 298.1 s |
| The same, range | 21.0–33.9 s | 226.7–441.1 s |
| Right, of 48 with an answer in the notes | 48 | 48 |
| Say so, of 24 without one | 24 | 24 |

A question that the passages did not answer went on to the whole assistant, and is counted with both
waits and that answer: 11 of the 48 and 19 of the 24. On the sixth machine the first question went on
at once, without a quick answer, so there is no pair of waits for it. The automatic check counted 47
of the 48; the 48th answer is right too, and was counted by hand (a formula written as
`R = 2 + \text{depth}/6`, which the check did not recognise).

Three rules were written down before the test: the first word in half the time or less, at least as
many right, no more made up. **The first was missed** (34.2 s is not half of 44.9 s), the other two
were met. It was released all the same, for the first question: with the instructions in memory the
plugin asks the whole assistant anyway unless a quick answer saves ten seconds, so the first row is
mostly a case that does not come up. That follows from the code; whole conversations were not timed.

The wording of the short request was chosen before, among six, on 44 other questions (26 with an
answer in the notes, 18 without), each asked twice, by a rule also written beforehand
([run](https://github.com/TonyPeonio/obsidian-local-vault-agent/actions/runs/51661669806)). The whole assistant was asked once:

| Short request | Right of 52 | Wrong | Passed on | Say so, of 36 | Tokens read |
|---|---:|---:|---:|---:|---:|
| **Four passages, the best one last** (chosen) | 49 | 1 | 2 | 36 | 1,066 |
| Eight passages | 49 | 0 | 3 | 35 | 1,305 |
| The question before and after the passages | 48 | 1 | 3 | 36 | 1,070 |
| Four passages, the best one first (the first version) | 47 | 3 | 2 | 36 | 1,066 |
| First quote the passage, then answer | 46 | 2 | 4 | 36 | 1,108 |
| The same with eight passages | 39 | 3 | 10 | 33 | 1,354 |
| The whole assistant | 26 of 26 | 0 | – | 17 of 18 | 11,266 |

The first three are too close to tell apart with so few questions.

**What this benchmark is.** The vault is written by a script (`scripts/make-vault.mjs`), not
taken from anyone's notes, and the facts the checks look for are planted in it. Every run is
from one desktop and two models of one family. The scenarios and the checks were written by the
people who wrote the plugin, most of them after seeing the failure they test for, so the suite
measures the failures we have seen. A check is a pattern looked for in the answer, or a look at
the vault afterwards, not a person's judgement. Outside the one scenario that tests a rejection,
the harness approves every change the agent proposes, with one exception: a change that the
plugin shows with its warning "this change was not asked for" is answered with Reject, as a user
who reads the warning would; a user who approves it gets the change. The same code scored 188 to 190 in five runs, so a difference of
one or two checks between two rows says nothing.

The result files are in `bench/`: `0.8.0-base-*.json` and `0.8.0-q4b-*.json` for 0.8.0,
`0.9.0-fin3-*.json` and `0.9.0-fin3q-*.json` for the closing runs, `0.9.0-fin2-*.json` and
`0.9.0-fin2q-*.json` for the quiet-machine timing, `ttft-0.9.0-fin3.json` for the first words. The 0.9.0 files hold the
failed checks and the answers; the 0.8.0 files, written by the older harness, hold the counts
but do not name the checks. `node scripts/bench-summary.mjs --scenarios "bench/0.9.0-fin3-*.json"`
prints the medians, the ranges and the failed checks from them without starting a model. (In December 2026 the names of people
and companies in two of the vault's daily notes were replaced by made-up ones, in the script and in the saved answers alike.)

Search is measured on its own, without a chat model, by `npm run bench:retrieval`: 240
questions whose answering passage is known, on the benchmark vault. These figures are from
2026-11-17 (`bench/retrieval-0.9.0-hybrid.json`); the index was changed after that and this
benchmark was not run again on the final code.

| | Right passage in the six returned | Right passage first | Right note first | Right passage first, 60 questions naming a lecture by its date |
|---|---:|---:|---:|---:|
| The ranking of 0.8.0, run in 0.9.0's code | 65.8% | 58.8% | 57.9% | 0 of 60 |
| **0.9.0 (embeddings and words, heading paths, days in words)** | **99.2%** | **92.9%** | **92.9%** | **60 of 60** |

The first row is not a run of 0.8.0. It is 0.9.0's index with the word matching switched off
for the passages (embeddings only, as 0.8.0 ranked them) and, for the notes, 0.8.0's ranking
(an embedding search and a keyword scan with their ranks fused), on the same 240 questions.
The code of 0.8.0 itself was measured on the 218 questions the benchmark had then: the right
passage in the six returned for 155 (71.1%) and first for 141 (64.7%)
(`bench/retrieval-0.8.0-before.json`). The 22 questions added since ask for a daily note by
its day.

The rest of this section is the history of earlier versions. Its result files are in `bench/`
too (`0.4.1.json`, `0.5.0-*`, `0.5.1-*`, `0.5.3-*`).

Versions 0.5.1 and 0.5.3, 2026-11-07/08, RTX 5070 12 GB, Ollama 0.40, 32k context unless noted. Identical
runs differ by up to 2× in wall time, so the defaults were run many times over the night.

| Configuration | Checks | Seconds | Model s | Tool calls | Repeats |
|---|---:|---:|---:|---:|---:|
| **0.5.3, qwen3.5:9b, defaults (history capped at 32k, gists off)** | **120** | **307** | 293 | 113 | 1 |
| 0.5.3, same, 96k context (history still capped at 32k) | 119 | 263 | 205 | 74 | 0 |
| **qwen3.5:9b, defaults (thinking off, temp 0.6), final build, 20 scenarios / 122 checks** | **121, 120, 120** | **167, 184, 197** | 162, 178, 192 | 64, 79, 64 | 0, 1, 0 |
| same build on the 19-scenario / 115-check set earlier the same night | 113, 113, 112 | 151, 243, 155 | 147, 237, 138 | 65, 186, 66 | 0, 0, 3 |
| qwen3.5:9b, defaults, with the Lecture Companion scenario (20 scenarios, 122 checks) | 119, 118 of 122 | 173, 265 | 168, 238 | 59, 94 | 0, 3 |
| qwen3.5:9b, defaults, earlier 0.5.1 builds the same night (10 runs) | 108–114 | 157–262 | | 61–99 | 0–3 |
| qwen3.5:9b, note gists on | 113 | 231 (+230 to gist 334 notes once) | 206 | 110 | 0 |
| qwen3.5:9b, 64k context | 112 | 308 | 294 | 208 | 0 |
| qwen3.5:9b, thinking on | 112 | 444 | 436 | 126 | 1 |
| qwen3.5:4b, thinking off (8 GB cards) | 108 | 112 | 88 | 80 | 5 |
| 0.5.0 code, same model and settings | 92, 89, 87 of 96 | 395, 246, 486 | | 97, 149, 111 | 0, 3, 2 |
| 0.5.0: temperature 0.3, presence 0 | 93, 90 of 96 | 146, 263 | | 61, 207 | 3, 3 |
| 0.5.0: qwen3:14b, thinking off | 82 of 96 | 521 | | 66 | 0 |
| 0.5.0: qwen3.5:35b-a3b, thinking on (56% in system RAM) | 84, 87 of 96 | 934, 1192 | | 114, 260 | 0, 3 |
| 0.4.1 (71 checks, 9 scenarios then) | 66 of 71 | 397 | | 198 | 4 |

What the numbers say:

- **Model time is most of the wall time**: 89–98% in the rows of `qwen3.5:9b` at the defaults
  that record it, 78% in the 96k row and 79% in the `qwen3.5:4b` row. So the loop itself costs
  little; the way to be faster is fewer or shorter model calls, which is what every fix below
  did.
- **Thinking off is the default.** With thinking on the same build passed 112 in 444 s against
  114 in 202 s; the loop already gives the model one step at a time to reason over.
- **The 0.5.1 fixes came from reading the transcripts of failed runs**, not from prompt
  tinkering: a survey call that returned an empty result the model read as "that section does
  not exist" (the tool now says the sections exist and lack the text), a prompt that demanded
  one giant `edit_notes` call (an 18-edit call made the 9B emit nothing; now at most 8 per call),
  a survey whose per-section flags the model re-checked by reading every section (the result now
  marks the sections that have every text and says to act on them), and a rejected diff after
  which the model said "Done" (every further write in that turn is now refused and the reply
  ends by asking the user). The clean-up scenario went from passing 0 of 3 runs to most runs; when the model takes the survey path it finishes in two calls and about 20 s.
- **qwen3.5:4b is a real option on an 8 GB card:** 108 of 115 in under two minutes. It loses on
  the long multi-note jobs (the clean-up, listing unsummarised recordings) and repeats itself
  more.
- **0.5.3's history cap holds at a large window:** the same build at 96k passed 119 in 263 s with
  74 tool calls, where 0.5.1 at 64k took 308 s and 208 calls. Ollama still swapped the chat and
  embedding models in and out 15 times during that run on the 12 GB card (once at 32k), which is
  why the plugin brings a window above 32k back down. The 32k run's 307 s is the known clean-up
  variance: that scenario took 157 s and 47 calls on the grep-and-read path; the other 19
  scenarios took 150 s, the same as 0.5.1.
- **64k context did not help** on this vault (112, slower, far more tool calls); gists bought one
  check for a one-time 230 s of GPU work on this card, which is an hour on a laptop GPU with a
  large vault. 32k stays the default and gists are off by default since 0.5.3 (one toggle to turn
  on); the embedding index, which search depends on, is separate and stays on.
- **A bigger model does not help on a 12 GB card:** the 35B spilled into RAM and scored lower;
  the older `qwen3:14b` sent 45 tool calls in one step.
- Remaining misses are single checks that move between runs: a daily survey that lists one
  one-liner day too many, a conventions note written under the wrong heading, and about one
  clean-up run in four where the model greps and reads instead of surveying and runs out of
  steps without editing.

**Vault size.** The same benchmark on a 3× vault (997 notes: the 339 the vault had then plus 660 filler
notes in `Zettel/`, `Library/` and `Archive/2024/`, 1.9 M characters) with the defaults scored
110 of 115 in 214 s with 83 tool calls (339 notes the same night: 112, 155 s, 66 calls). The
index took 47 s instead of 8–10 s, the system prompt grew from ~5.0k to ~6.2k tokens and each
scenario's largest prompt by 1.5–2.5k tokens; the misses were a follow-up turn that re-read its
source, a malformed tool call, a repeated survey, an answer that dropped a fact it had stated a
step earlier, and the clean-up deleting three unsummarised embeds after grepping instead of
trusting its survey — the same single-check misses seen at 339 notes, none caused by a note the
agent could not find. One real defect did show: at ~1000 notes the outline no longer fit even as
bare file names and fell back to an alphabetical prefix, so `School/`, `Projects/`, `People/`,
`Meetings/` and `Research/` vanished from the system prompt while `Archive/` and 127 daily
dates used the budget. Folders that do not fit now collapse to one line with their note count
and name range, and every folder stays on the map; with that fix the 3× run scored 114 of 115
with 79 calls and a ~5.1k-token system prompt, in 316 s of which 171 s was the clean-up taking
its known grep-and-read path (every other scenario finished in 3–41 s, as at 339 notes). Three
more runs of the final build on the 3× vault scored 110, 114 and 115 of 115 in 162–307 s, so
the size itself costs little once the outline keeps every folder. Reproduce with
`SCALE=3 OUT=test-vault-x3 node scripts/make-vault.mjs` and
`VAULT_DIR=test-vault-x3 TAG=scale3 npm run e2e:large`; results are in `bench/0.5.1-scale3*`.

**0.7.0 scenarios.** Four new scenarios and one new check cover the new features: `lecture-tools` (the same transcript
question answered through a fake of Lecture Companion's API, which must use `lecture_transcript`
and link the paragraph by its new `^t21-29` block id), `quiz` (five questions from three lectures,
each citing a paragraph; the expected answer graded correct and an unrelated one wrong),
`scheduled-daily` (the nightly job in an overlay: the real vault must stay untouched while the
topic notes and inbox edits come back as queued changes), `read-image` (a number drawn in a PNG
that a note embeds, read with `qwen3.5:9b`'s own vision) and a passage-link check added to
`lecture-timestamp`. Run with `ONLY=lecture-timestamp,lecture-tools,quiz,scheduled-daily,read-image`
on 2026-11-17 (Ollama 0.40, `qwen3.5:9b`, on a machine reading prompts at about 170 tokens a second,
so the times are far above the RTX 5070 rows): 32 of 34 checks. `lecture-timestamp` 8/8 and
`lecture-tools` 10/10 (the block id was written to the quoted paragraph), `quiz` 5/5, `scheduled-daily`
4/5 (three topic notes and three inbox edits queued, vault untouched; the model left out the
*Sources* section the prompt asks for), `read-image` 5/6 (the tool was used, but the model read the
blocky "47" as "41"; the picture was redrawn in 0.9.0). The full 24-scenario run was not
repeated for that release.

Run it yourself with `npm run make-vault && npm run e2e:large` (see Development); results land
in `bench/`.

## Large vaults

Measured with `npm run bench:scale` on generated vaults of 10,000 and 50,000 notes (three sections
each, 30,000 and 150,000 chunks), 2026-11-17, Node 24 on the same Ryzen laptop as above. The
embedding model is replaced by a stand-in that returns 768-number vectors instantly, so these are
the plugin's own costs: bookkeeping, storage and search, the part that grows with the vault.

| | 10,000 notes (0.7.0) | 10,000 notes (0.8.0) | 50,000 notes (0.8.0) |
|---|---:|---:|---:|
| First index, without the embedding model's time | 134 s | 1.6 s | 9.9 s |
| Start-up check when nothing changed | 0.03 s | 0.03 s | 0.12 s |
| Loading the saved index at start-up | 0.2 s | 0.5 s | 3.0 s |
| Index on disk (largest single file) | 125 MB (125 MB) | 125 MB (4 MB) | 627 MB (21 MB) |
| Written to disk after editing one note | 125 MB | 4 MB | 20 MB |
| Semantic search, per query | 0.15 s | 0.06 s | 0.28 s |
| Passage search, per query | 0.14 s | 0.08 s | 0.37 s |
| Keyword search, per query | 0.15 s | 0.13 s | 0.56 s |
| `grep_vault` over every note | 0.12 s | 0.13 s | 0.51 s |
| Building the system prompt (vault outline) | 0.22 s | 0.08 s | 0.27 s |
| Vault suggestions (`/garden`) | not run (3 s at 2,000) | 0.8 s | 3.3 s |
| Vectors in memory | not comparable | 88 MB | 439 MB |

What 0.8.0 changed to get there, each found by running this benchmark:

- **The index is stored in 32 shard files** (`index-shards/`) instead of one `index.json`. One
  edited note rewrites one shard; before, every save rewrote everything, and at 50,000 notes the
  single file would have been a 627 MB string, which JavaScript cannot hold. An index from an
  earlier version is moved over on first start; nothing is re-embedded.
- **The first index no longer looks each note up in the whole vault list** (that made N notes cost
  N² lookups), status is counted as it goes instead of recounted per note, and a long build is
  saved every minute, so closing the laptop halfway loses a minute, not the run.
- **Vectors are kept as numbers, normalised once**, so a query is one dot product per chunk and
  only the winning chunks get a snippet.
- **Backlinks come from one reverse map** (rebuilt at most once a second) instead of a scan of
  every note's links per note. That scan made the vault outline in the system prompt, read on
  every message, quadratic: with the benchmark's vault stand-in computing backlinks the way the
  Obsidian adapter did, the outline took 6.8 s at 2,000 notes, and 0.02 s with the map. The fix is
  in the Obsidian adapter too; its effect inside Obsidian was not measured (see below). (The table's
  0.7.0 column already uses the fixed stand-in, so it shows only the outline's own cost.)
- **One cost went up:** loading the index at start-up decodes every vector (0.5 s at 10,000 notes,
  3 s at 50,000) instead of leaving that to the first search, which is why searches got faster.
  Since 0.18.0 it is loaded only where search by meaning is on, and on a phone only when you ask for
  it there. Since then it is also saved part by part; the table was not measured again.
- **Vault suggestions** file each note name under its rarest word and compare for near-duplicates
  only notes that share a line once there are more than 1,500 candidates: at 10,000 notes the
  mention scan alone took 33 s, now the whole report takes under a second.
  (Of short made-up notes, that is. Long ones take several seconds, in which the window stays free
  since 0.18.0.)
- Above 2,000 notes, keyword search reads note text from the index's memory instead of from disk.

What these numbers are not: time spent in the embedding model, and Obsidian itself. The embedding
model is the long part of a first index and scales linearly: `nomic-embed-text` did 29 chunks a
second on this laptop's integrated GPU (so roughly 17 minutes for 10,000 such notes and an hour and
a half for 50,000, once; a discrete GPU is several times faster), and after that only edited
chunks are embedded. And the benchmark runs the plugin's core against an in-memory vault under
Node: Obsidian's own file and metadata caches at 50,000 notes are not part of it, and no
50,000-note vault was opened in Obsidian for this release. Results are in `bench/0.8.0-scale.json`
and `bench/0.7.0-scale-10k.json`.
