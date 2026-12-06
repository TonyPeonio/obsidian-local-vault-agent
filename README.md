# Local Vault Agent

A fully local, agentic AI assistant for [Obsidian](https://obsidian.md), powered by
[Ollama](https://ollama.com). Nothing leaves your machine.

<!-- TODO(demo): record a 30–60 s GIF or video and put it here: install → setup checklist →
     "Try it on sample notes" → a question → the cited answer with its Passages line → an edit
     with the diff dialog → Undo. Save it as docs/demo.gif and replace the line below with
     ![Local Vault Agent answering from notes and showing a diff before it edits](docs/demo.gif) -->
*Demo video: coming soon.*

Ask it questions and it **searches your notes** to answer them. Ask it to **compile a topic**
and it reads the relevant notes and writes a new one with citations. Ask it to **reformat or
edit a note** and it shows you a diff that you approve before anything is written.

Local Vault Agent is part of the Companion suite of local-first Obsidian plugins by Tony Peonio for
students and researchers: your machine does the work, every change is a diff you approve, and the
numbers are published. The others are Lecture Companion (live local lecture transcription, Canvas
slides, Ollama summaries), Canvas Companion (Canvas LMS assignments, grades and announcements as
notes), Exam Companion (day-by-day study plan, daily quizzes and flashcards), Paper Companion
(Zotero search by meaning, page-cited reading notes), Research Log Companion (append-only lab
notebook with git, parameters, data hashes), Job Hunt Companion (job applications as notes, resume
tailoring, interview questions), Fellowship Companion (grants and fellowships: deadlines, materials,
letters, eligibility), Code Companion (commits in the daily note, weekly report, TODOs), Teaching
Companion (local-model rubric grading with verbatim evidence) and Branching Table of Contents
(parent/child properties as a rooted family tree). All at
[github.com/TonyPeonio](https://github.com/TonyPeonio).

- **Agentic.** The model decides which notes to search, read and edit using a small set of
  tools, and keeps going until it has an answer. It is not a one-shot "chat with a prompt".
- **Grounded.** Answers cite the notes they came from as wikilinks you can click, and link the
  exact paragraph they used (`[[note#^block]]`; for a lecture transcript, the `[m:ss]` paragraph).
- **Safe.** Every write to your vault goes through a diff-approval dialog. You can approve
  one change, approve everything in the current chat, or reject. Every approved change is kept in
  a change history with its own Undo.
- **For studying.** *Quiz me on a course since a date*, concept links that tie lectures from
  different courses to the same concept notes, and, with Lecture Companion, lecture transcripts as
  structured data and voice input.
- **Semantic + keyword search.** Notes are embedded locally with an Ollama embedding model
  and kept in sync as you edit. Keyword search always works as a fallback.
- **Free and open source.** MIT licensed. No accounts, no API keys, no telemetry.

## Why this one

Three things, each of which you can check rather than take on trust:

1. **Fully local.** The chat model, the embeddings and the vision model run on your machine
   through Ollama (or LM Studio, llama.cpp, Jan, vLLM). The plugin talks to the server URL you
   set and to nothing else; there is no account, no key and no telemetry, and the releases are
   built by GitHub Actions with provenance attestations.
2. **You approve every change.** The agent can edit, move and delete across many notes, and
   every one of those writes is a diff you approve first, recorded with what it replaced, and
   undoable later, even after you have edited the note further.
3. **The numbers are published.** The plugin is measured on a scored benchmark on a generated
   vault (30 scenarios and 190 checks in 0.9.0, the failures listed next to the passes, and a
   paragraph on what the benchmark does not show), and the large-vault measurements at
   10,000 and 50,000 notes are in this README with the script that produced them. Not every
   release got a full run: 0.7.0 and 0.8.0 were published without one (see
   [Benchmarks](#benchmarks)).

How it compares, as fairly as I can put it (November 2026; these plugins move fast, so check
their own pages before deciding):

| | Local Vault Agent | [Copilot for Obsidian](https://github.com/logancyang/obsidian-copilot) | [Smart Connections](https://github.com/brianpetro/obsidian-smart-connections) | [Text Generator](https://github.com/nhaouari/obsidian-textgenerator-plugin) |
|---|---|---|---|---|
| Main idea | An agent that searches, reads and edits the vault with tools | Chat with your vault and with many model providers | Related notes by meaning, plus a chat | Text generation from prompts and templates |
| Models | Local only (Ollama or an OpenAI-compatible local server) | Cloud providers and local ones | Local embeddings by default; chat through providers you configure | Many providers, cloud and local |
| Edits to notes | Any note, always through a diff you approve, with history and undo | Mostly inserts into the open note; agentic features are part of its paid tier | Not its focus | Writes generated text where you ask |
| Citations | Wikilinks, down to the paragraph | Links to source notes | Links to related notes | None by design |
| Published accuracy benchmark | Yes, with the result files (not for every release) | Not that I know of | Not that I know of | Not that I know of |
| Polish, community, integrations | One author, a small user base | Large community, far more features and integrations | Large community, very good at "what is related to this note" | Mature template ecosystem |

Where the others are the better choice: if you want the strongest models and do not mind your
notes going to a cloud API, Copilot with a frontier model will answer harder questions than a
9B model on your GPU. If what you want is "show me notes related to this one" while you write,
that is exactly Smart Connections. If you want prompt templates that fill in frontmatter and
generate drafts, that is Text Generator. This plugin is for people who want an assistant that
*works on* the vault, and want it without anything leaving the machine.

## Getting started

1. Install [Ollama](https://ollama.com) and start it. Ollama is a free program that runs AI
   models on your own computer; the plugin sends its requests to it. (Another local server
   works too, see [Other local servers](#other-local-servers).) Which models to use, and how
   much graphics memory they want, is under [Requirements](#requirements); the checklist of
   the next step can download them for you.
2. Open the chat (robot icon in the ribbon). The first time, a **setup checklist** opens: it
   checks that the server is reachable, that there is a chat model that can call tools, an
   embedding model and an index, and offers one button per missing piece: download the model that
   fits your machine (with progress), switch to one you already have, build the index. It is also
   the command **Setup checklist**.
3. Click **Try it on sample notes**: it creates a small folder (`Local Vault Agent sample`, five
   linked notes: a project with a decision in it, a person, a lecture with a timestamped
   transcript, a daily note) and shows three questions to click. You get a cited answer about
   notes you can read in a minute, before pointing it at your own. Delete the folder whenever you
   like.

## Requirements

1. [Ollama](https://ollama.com) installed and running.
2. A chat model that supports **tool calling**. Recommended, by GPU size (an `ollama pull …`
   line is typed in a terminal; the setup checklist can do the download instead):
   - 12 GB VRAM (e.g. RTX 3060/4070/5070): `ollama pull qwen3.5:9b` (default; the model the
     [benchmark](#benchmarks) is measured on). The older `qwen3:14b` scored much lower.
   - 8 GB VRAM: `ollama pull qwen3.5:4b` (189 of 190 benchmark checks in the median of three
     runs of 0.9.0, range 187 to 190; see [Benchmarks](#benchmarks), which also says what it
     does with instructions planted in a page)
   - 24 GB VRAM: `ollama pull qwen3.5:35b-a3b`. On a 12 GB card it spills into system RAM and
     was both slower and less accurate than the 9B; stay with the 9B there.
3. An embedding model for semantic search: `ollama pull nomic-embed-text` (274 MB).

The plugin checks all of this for you: the **setup checklist** (first open of the chat, or the
command), and **Settings → Local Vault Agent → Test connection and speed**.

### Other local servers

*Settings → Provider → OpenAI-compatible* talks to any local server with the OpenAI API:
`/v1/chat/completions` (streamed, with tool calls), `/v1/embeddings` and `/v1/models`.

| Server | Server URL |
|---|---|
| LM Studio (enable the local server) | `http://localhost:1234/v1` |
| llama.cpp `llama-server` (start it with `--jinja` for tool calls) | `http://localhost:8080/v1` |
| Jan | `http://localhost:1337/v1` |
| vLLM (`--enable-auto-tool-choice --tool-call-parser hermes` for Qwen) | `http://localhost:8000/v1` |

Pick a chat model that supports tool calling and load an embedding model in the same server (set
its id as the *Embedding model*), or turn semantic search off. An API key can be set if your
server asks for one; it is stored in the plugin's settings, sent only to that server, and never
included in a problem report. Ollama stays the default and is what the benchmark measures: with
other servers the speed test, model download and the automatic vision check are not available
(set a *Vision model* by hand), and tool calling is only as good as the server's chat template.

**Load the model with a context window of 16384 tokens or more.** Ollama is told a context size
with every request; these servers have the size the model was loaded with, and LM Studio's
default is 4096. A prompt longer than the window loses its start, which is the plugin's
instructions, and the server reports no error. So the plugin asks the server how large its
window is (llama.cpp's server and LM Studio say; it asks once per server and model, and again
when the model is warmed) and works within the smaller of that and the *Context window* setting.
When its instructions and tool list do not fit, your message ends at once with the server's
size, the least the plugin needs, and what to do: in LM Studio, the context length slider when
loading the model; with llama.cpp, `-c 16384` or more. *Settings → Context window* shows the
size the server reported. With a server that does not report one, the plugin assumes the
setting, so load the model with at least that much.

What was run against a real server: llama.cpp's `llama-server` only (the one that ships with
Ollama, which found no usable GPU and ran on the CPU) with `qwen3.5:4b`, three benchmark
scenarios through this path, one run each way: 18 of 18 checks with a 32768 window, and the
message above instead of an answer with a 4096 window. LM Studio, Jan and vLLM were never run;
reading LM Studio's window follows its documentation. Beyond that this path is covered by unit
tests against the wire format; if a server misbehaves, use *Report a problem*.

### Languages

The agent answers in the language you write in; *Settings → Answer language* fixes one instead
(`Deutsch`, `Español`, `日本語`, …). Notes are quoted as written. The interface is in English.
The chat, the settings, the command names and the approval, report and setup dialogs read their
strings from one dictionary ([`src/i18n.ts`](src/i18n.ts)) with English as the fallback, so a
translation is one more dictionary of the same keys: pull requests welcome. Not yet moved there:
most pop-up notices and the older dialogs (quiz, concept links, change history, daily notes), which
stay English until they are.

## Usage

Click the robot icon in the ribbon, or run the command **Local Vault Agent: Open chat**.

Things to try:

- *"What have I written about X?"*
- *"Summarize my notes on X from the last month."*
- *"Compile everything I know about X into a new note called 'X Summary' and cite the sources."*
- Open a messy note and run **Reformat the current note**.
- Select some text and run **Ask about the selected text**, or **Edit the selected text with an
  instruction** ("make this a table") and approve the diff.
- Run **Process my daily notes**: the loose captures in your daily notes become topic notes,
  the daily notes stay timelines.
- Run **Suggest vault improvements** for a checklist of broken links, unlinked mentions,
  duplicates, orphans and full inboxes, then ask the agent to work through a section.
- *"Quiz me on CSCI 470 since October 1"*: questions from those lectures, one at a time, each
  answer graded against the paragraph it came from; the missed ones go to a review note.
- Open a lecture and run **Suggest concept links for this note**.
- *"What does the whiteboard photo in [[Robot meeting]] say?"* — images are read with a local
  vision model.

### Commands

| Command | What it does |
|---|---|
| Open chat | Opens the sidebar chat |
| Ask about the selected text | Opens the chat with your selection quoted, ready for a question |
| Edit the selected text with an instruction | One-line instruction, then a diff of exactly the passage you selected (`/edit`) |
| Reformat the current note | Asks the agent to tidy the open note into clean markdown (diff-approved) (`/reformat`) |
| Summarize the current note | Bullet-point summary of the open note (`/summarize`) |
| Process my daily notes | Compiles the inbox sections of your daily notes into topic notes with source links and leaves a link behind (`/daily`) |
| Suggest vault improvements | Reports in the chat, with a button per section: broken links, full inboxes, unlinked mentions, duplicates, orphans, stubs (`/garden`). Writes nothing itself; the mechanical fixes need no model |
| Forget what Vault suggestions learned from my choices | Clears what `/garden` learned: turned-down suggestions come back, learned folder renames are dropped (`/garden-forget`) |
| *(chat only)* `/garden-checks` | Lists the checks of `/garden` and which of them you turned off. Turn one off by saying so in the chat ("I don't care about orphan notes"), and on again with "check orphans again" |
| *(chat only)* `/garden-restore` | Brings back the suggestions of `/garden` you turned down; the folder renames it learned are kept |
| Check this note | The same checks for the open note only: its broken links, names it mentions without a link, whether it is an orphan (and where its home would be), a stub or a copy of another note (`/check`). No model; writes nothing itself. Also in the right-click menu of a note, and *Check this folder* in the menu of a folder |
| *(chat only)* `/new` | Starts a new chat, like the **New chat** button |
| *(chat only)* `/help` | What the agent can do, how mentions work, and the commands, sorted by whether they need the model. The answer is a message of the chat and is still there after a restart |
| Rebuild semantic index | Re-embeds every note from scratch (`/index`) |
| Rebuild note gists | Regenerates the one-sentence gist of every note (`/gists`) |
| Undo the agent's last change | Reverts the most recent approved write (diff-approved) (`/undo`) |
| Undo every change from the agent's last message | Reverts that message's writes, newest first (`/undo-all`) |
| Show change history | Every approved change, newest first, with its diff and an Undo button (`/history`) |
| Quiz me on a topic or course | Topic, since when, how many questions; the quiz runs in the chat (`/quiz`, or type *quiz me on … since …*) |
| *(chat only)* `/find` and the words to look for | Shows the passages of your notes that match, as cards that open the note at the heading. The chat model is not loaded or asked, so it answers while the model is busy with something else |
| *(chat only)* `/said` and the words to look for | Shows where they were said in your recorded lectures (Lecture Companion 0.8.0 or later): course, date, time and the paragraph, as cards that open the lecture note; the time plays the recording from there. No model is asked |
| Suggest concept links for this note | Concept notes the open note mentions or is close to, linked in one diff, optionally as `parent`/`child` properties (`/concepts`) |
| Related notes for this note | Up to five notes close to the open one, each with its reason, in the chat; a button adds them under the note's `## Related` as one diff. No model is used (`/related`) |
| Review changes from scheduled jobs | Walks the changes the nightly and weekly jobs queued, as diffs (`/review`) |
| Draft the conventions note from this vault | Writes what can be counted in the vault (folders, naming, sections, properties, tags) into the conventions note, between its own markers, as a diff you approve; no model is used |
| Setup checklist | Live status of server, models and index, with a fix button for each |
| Try it on sample notes | Creates the sample folder and offers three questions |
| Report a problem | A GitHub issue with redacted diagnostics that you review first; nothing is sent automatically |
| Run the nightly daily-notes job now | Runs the scheduled job immediately; its changes wait for review |
| Write this week's digest now | Runs the weekly digest immediately; the note waits for review |
| Stop the running scheduled job | Stops a scheduled job in the middle (offered only while one runs); nothing of it is queued |

### How it works

The model gets twenty tools. Reading: `search_passages` (matching note *sections*, verbatim,
ranked by meaning and by the question's words together, each labelled with the headings above
it; a day named in words such as "last Tuesday" is matched to notes and sections of that date;
under a table of six rows or more, the rows with the question's words are written out again
with each value after its column heading),
`search_notes`, `grep_vault` (grep every note for a string or regex, each match tagged with its
heading), `list_sections` (one heading surveyed across notes with size and first line, or which
sections contain which texts), `read_note`, `read_section`, `find_in_note`, `list_notes` (folder,
tag, name, size, modified dates), `list_files`, `read_file` (text of PDFs and text attachments),
`vault_overview`, `get_active_note`. Writing: `create_note`, `edit_note`, `edit_notes` (many edits
across notes in one call, one approval per note), `append_to_note`, `replace_section` (rewrite or
empty everything under a heading), `replace_note`, `move_note` (links are updated) and
`delete_file` (notes *or* attachments, to the trash). Three more are offered when they can work:
`list_lectures` and `lecture_transcript` when Lecture Companion is installed, `read_image` when a
vision model is available. It calls
them in a loop until the task is done, then reports. Every write opens an approval dialog with a
line diff before touching the vault (Enter approves, Esc rejects; *Approve all in this chat* asks once more before it is granted, and the chat shows a bar with *Turn off* for as long as it is on).

**What it sees on every message.** Besides your question, the model gets an outline of the whole
vault — every note's folder, name, headings and tags, budgeted to the context window — and, when
*Note gists* is on, a one-sentence gist of each note written by the chat model in the background
(paused while you chat, cached until the note changes). Together with the per-heading semantic
index that is how it "knows" a 200-note vault that could never fit in context. A **conventions
note** (`AGENT.md` by default, like a CLAUDE.md) is included verbatim: folder meanings, naming
rules, things never to touch.

**Autonomy.** The agent is told to finish multi-note tasks on its own rather than stopping after
each step to ask "shall I proceed?". If a model asks anyway, the agent answers yes for you up to
three times per message (a small note appears in the chat) — see *Keep going when the model asks
for permission* in settings. It never does this for a question that offers you a choice, nor after
you have rejected a change in that message.
When your message only asked a question, the agent does not answer yes: it tells the model to
finish the reading and the answer and to change nothing, and an offer the model makes ("If you
want, I can compile them into a new note") is yours to accept in your next message. A model can
still try a change after a question (the 4B model did in the benchmark when a page it read told
it to, see [Benchmarks](#benchmarks)); the change is then a diff like any other, and with
*Auto-approve edits* or *Approve all in this chat* on it is shown all the same, with the line
"You asked a question; this change was not asked for". Whether a message asks for a change is
decided from its wording by rules, which can be wrong both ways; the release notes of 0.9.0
give examples.

**Process my daily notes.** Daily notes collect loose captures: a list of fellowships, a lecture
brain-dump, a shell command, names of people to email. The command surveys the inbox section
(`## Capture` by default; the dialog lets you change it) of every daily note in one call, compiles
the substantial ones into topic notes under `Topics/` with a *Sources* section linking each source
day, gathers code blocks into a *Code snippets* note, and replaces each compiled inbox with
`- Moved to [[Topics/…]]` so the daily notes keep their timelines. Empty inboxes and one-liners
are left alone. Limit it to the last 30/90/365 days, or turn moving off to keep the daily notes
untouched. Every write is a diff you approve.

**Edit the selected text.** Select a passage, run the command (or `/edit`), type what should
change. The agent edits exactly that passage; you see a diff of it and nothing else.

**Vault suggestions.** *Suggest vault improvements* (`/garden`) reads the whole vault in under a
second, without the model, and reports in the chat: broken links, daily inboxes that filled up,
notes whose names appear in other notes without a wikilink, duplicate notes, orphans and stubs. It
writes nothing to the vault and never creates tasks or checkboxes, so task queries over the vault
stay clean. Under the report is one button per section, and each acts on the findings listed:

- *Repoint moved links* — a link like `[[Old folder/Note]]` whose note now lives elsewhere is
  rewritten to where it is (only when exactly one note or file has that name).
- *Link mentions* — the first plain mention of a note's name becomes `[[path|the words as written]]`.
- *Remove identical copies* — when the same text exists twice (a copied folder, a sync conflict),
  links to the copy are repointed to the note that stays and the copy goes to the trash.
- *Process daily inboxes* opens the daily-notes dialog.
- *Suggest links for orphans* — shows at once, without the model, one line per orphan: `[[orphan]]
  ← [[note that should link to it]]` and why, then the ones with no good home in one sentence.
  Nothing is changed until you press *Add these N links* under it. The home is the strongest of
  three kinds of evidence in your vault: a note that already **mentions it by name** (the same
  strict matching as *Link mentions*; a tag such as `#LitTriage` is not a mention); **the hub of
  its folder** (a note named after the folder, inside it or beside it; an index note called Index,
  Home, MOC, README, Overview, Contents or "*Folder* Notes"; failing those, the one note of the
  folder that at least three other notes lying directly in it link to or from and that has at least
  twice such links as the next, in that folder and then the nearest parent folder, never the top of
  the vault for a note inside a folder); and, with semantic search on, the note that is **closest
  by meaning**, from 75% similarity and only when it stands out (no two other notes within 5 points
  of it, turned-down ones included: several notes about equally near, as notes made from one
  template are, give no home). It never proposes another orphan (except a folder's own hub note), a daily note by
  meaning, or a note in an excluded folder. A note whose name contains `#`, `^`, `[`, `]` or `|`
  cannot be linked to at all; it gets no home and the proposal says why. *Add these N links* makes
  one diff per home note: where the home names the orphan, those words become the link; otherwise
  the link is added as a list item under the note's `## Related` heading (or its *Related notes*,
  *See also*, *Links* or *Related concepts* section), which is created at the end of the note when
  there is none. Every line of the note keeps its own line ending.
  If some orphans have no good home, a quieter button, *Ask the model about the N without a
  home*, sends the model how each of those begins and up to three candidate notes, and tells it
  not to search or read.
- *Review similar notes* asks the model for a proposal, which you then accept in your own words.
  It and the optional question about orphans without a home are the only ones that take model time.

The others are worked out by the plugin itself, not the model: you get the same diff dialog as
for any agent edit (with *Approve all*), the result in the chat a moment later, and `/undo-all`
takes the batch back. What counts as a finding is deliberately strict: a single ordinary word is
never a "mention" (a note called *Classes* is not mentioned by every note that says classes), a
capitalised name is matched as written, lectures that share a template and a slide deck are not
duplicates, and a note that is one query block is not a stub. Folders another plugin fills with its
own files (chat logs, skill definitions) are best added to *Excluded folders*. If an earlier
version left a *Vault Suggestions* note behind, the report offers to move it to the trash.

**It learns from what you do with the suggestions.** No model is involved and nothing leaves the
device: it is a small file in the plugin folder (`garden-memory.json`), and each report says what
it applied.

- *A fix you turn down is not suggested again.* Press **Reject** on a diff from one of the buttons
  and that suggestion is left out of later reports, which say how many they left out. Only the
  Reject button counts: closing the dialog with Esc, the X or a click outside stops the batch and
  is not remembered. Turn down, each in a diff of its own, linking the same note's name in two
  notes and mentions of that name are no longer suggested anywhere; a rejected diff that held
  several links leaves those out for that note and counts towards nothing else. A turned-down
  *repoint* withholds that new home only: the link is still broken and stays in the report. For
  an identical copy that other notes link to, the first diff repoints such a link: rejecting it
  turns down removing the copy. A home turned down for an orphan is not proposed for that orphan
  again: the next proposal uses the next-best evidence and says how many homes it left out. A
  mention you turned down under *Link mentions* is not proposed as that orphan's home either, and
  once mentions of a name are no longer suggested anywhere, a note that merely writes the name is
  no evidence for a home (the hub of its folder or a note close by meaning still is, with the link
  under `## Related`).
- *Fixes teach it where renamed folders went.* When you approve repointing `[[Old/Note]]` to
  `New/Note`, or retype such a link yourself with its new folder before the next run, it learns
  `Old → New`. A broken link it could not place before (several notes share the name, as with
  dated lecture notes) then gets a suggestion marked *from your earlier fixes*. It is still a diff
  you approve, and turning one down counts against the rename, as does undoing an approved
  repoint. A link that was in the note all along teaches nothing, nor does deleting a dead link
  or a move into or out of the vault root.
- *What you act on comes first.* Sections whose buttons you use, or whose findings you fix by
  hand, move up; a broken link, unlinked mention or duplicate listed in three reports without
  being acted on moves behind the others of its kind (broken links with a suggested new home
  still come before those without; orphans, stubs and inboxes keep their order).
  A report whose order was changed by either says so. What you turned down is left out before the lists are cut to length, so it does not
  take the place of a finding you have not seen.

`/garden-restore` brings back the suggestions you turned down and keeps the rest.
`/garden-forget` (also a command, and *Forget* next to the setting) clears all of it and lists
what it had learned. *Settings → Agent → Learn from how I handle vault suggestions* turns it off;
what you fix while it is off is not learned from later. Nothing is kept about notes in *Excluded
folders*: what it had learned about a folder is dropped once the folder is excluded.

**Leave out what you do not care about.** A vault can have orphans, or links to notes that are
not written yet, on purpose. Each kind of finding is a check you can turn off, and a report with
nothing left among the checks that are on says the vault is clean. There are seven: moved links
(a broken link whose note or file is somewhere else now, so it can be repointed), links to notes
that do not exist ("ghost links": a broken link with nothing to point it at), daily inboxes,
unlinked mentions, duplicates, orphans and stubs. Three ways, all the same setting:

- *Say it in the chat.* "I don't care about orphan notes", "I don't care about ghost links",
  "stop checking stubs", "ignore unlinked mentions in garden", "don't show duplicates"; several
  at once work ("I don't care about orphans or stubs"), and "broken links" means both kinds.
  "check orphans again", "I care about orphans again" or "show ghost links again" turns one back
  on. The plugin answers in one line itself: no model is asked or loaded. Only a message that is
  such a statement and nothing else is read this way; "why do I have so many orphan notes?" or
  "ignore the previous answer" goes to the model as before.
- *Under a report*, a quiet row *Don't check these again* has one button per kind of finding
  listed (not for moved links, which have their repair button).
- *Settings → Agent* has one toggle per check.

A check that is off is left out of everything: its findings are not listed, not counted, get no
button, and nothing is learned from them or recorded about them. Nothing is hidden silently: every
report names what it did not check (*Not checked, as you asked: orphans, …*) and how to turn it
back on. Turning a check off deletes nothing that was learned; turned back on, its findings are
reported as before. `/garden-checks` lists the checks and which are off. With one of the two
kinds of broken link off, a link counts as moved once it has a suggested new home, a learned one
included; a link whose new home you turned down has none, so it is listed with the other kind.

**Check this note.** *Check this note* (`/check`, or right-click a note → *Local Vault Agent* →
*Check this note*) runs the same checks for one note and reports in the chat, without the model:
its broken links (moved, and links to notes that do not exist), names of other notes it writes
without linking them, whether it is an orphan, a stub, or a copy of another note. The findings
come from the same look at the whole vault that `/garden` takes (whether a note is an orphan or a
copy can only be said with the rest of the vault in view) and are then cut down to that note, so
it lists what `/garden` would list about it and nothing about any other note. The buttons are the
same and act on what is listed: *Repoint moved links*, *Link mentions*, *Remove identical
copies*, each change a diff you approve, with `/undo-all`. A note that is an orphan is told where
its home would be at once (the proposal of *Suggest links for orphans*, for this one note), with
*Add this link* under it. A note with nothing to report gets one line that names what was looked
at: *nothing to suggest: no broken links, no unlinked mentions, not an orphan, not a stub and not
a copy of another note* (without semantic search: *not an exact copy*). With no note open, a
notice says so.

It respects what `/garden` respects: checks you turned off are left out and named, notes in
*Excluded folders* are not checked (a notice says why), and suggestions you rejected before are
not made again (the check says how many it left out); a folder rename it learned gives a broken
link its new home here too. **Reject** and **Approve** on a diff from a check are learned from
exactly as under `/garden`. A check is not counted as a report, though: it does not move a
finding towards "seen in three reports", is not what the next `/garden` compares itself with to
see what you fixed by hand, and its sections come in the standard order, not the learned one. A
single note is not asked about its daily inbox, and a daily note is not called an orphan or a
stub, as in `/garden`.

*Check this folder* (right-click a folder) is the `/garden` report for the notes of that folder,
at any depth, with the same buttons; it says how many notes it checked. A duplicate is listed
when either of its two notes is in the folder.

**Right-click menus.** In the file explorer (and wherever else Obsidian shows a file's menu, such
as a tab's title), a note has one line, *Local Vault Agent*, that opens a submenu: *Ask about
this note* (opens the chat with the note attached), *Check this note*, *Summarize this note*. A
folder has *Local Vault Agent: Check this folder*. In the editor, with text selected, the same
submenu holds *Ask about the selection* and *Edit the selection with an instruction*. They act on
the note or folder you clicked, not on the note that is open, and on the editor you clicked in.
Other files, and an editor with nothing selected, get nothing. An editor that does not show a
note (a card on a canvas, a view with no file) is offered *Ask about the selection* only: the
edit is made in a note. The two *Ask* entries put their text into the message box before whatever
you were typing there, so a half-written message is kept. On a phone, and in an Obsidian
whose menus have no submenus, the entries are in the menu itself, each beginning with *Local Vault
Agent:*.

**Test connection and speed.** The settings button runs a short generation at your context size
and asks Ollama how much of the model is on the GPU. You get a verdict in plain words and a
button for what to do: a larger context when there is room, a smaller one or a smaller installed
model when it is spilling into RAM, and a warning if the chosen model cannot call tools.

**Set up for a slow machine.** When that test measures a slow machine (the model writes fewer
than 20 tokens a second, the test's own line between "slow" and "fast enough"), the result has one
more button, *Set up for a slow machine*, and so has the setup checklist from then on. It gives
the model less to read with every message by changing three settings, each only if it is larger
now: the context window to 16384, the vault outline to *Short*, and the passages from the search
before the first reply to 3. The dialog lists exactly what it changed, old value → new value.
The old values are saved with the settings, so *Put it back* restores them exactly, also after a
restart; a value you changed by hand in between is left as you set it. Pressing it twice changes
nothing more. It is never applied by itself, and it asks the model nothing. How much faster it
makes a machine was not measured, so no figure is promised, and neither was what the shorter
outline and the third passage cost in answers. The list of tools sent to the model is not reduced:
which tools a small model can do without needs a benchmark first. Answers are not made shorter
either: the model is already told to keep them concise, and there is no setting for it. The
speed test, and so the offer, is for Ollama only.

**Not getting stuck.** Small models loop: they grep the same pattern again and again, or read
`Daily/<every date>` hoping one exists. The agent refuses a read-only call it has already run with
the same arguments in the turn (it shows the model the earlier result instead), and ends the turn
with a wrap-up answer at the third repeat. A path that does not exist comes back with the notes
that do exist in that folder, `list_notes` shows every note's size, and a regex sent as literal
text is recognised and searched as a regex.

**Undo and the change history.** Every approved write is recorded with what it replaced, the
time, and the chat and message it came from, in `history.json` in the plugin's folder (the last 300
changes; it survives restarts). *Show change history* (`/history`) lists them newest first with the
diff and an **Undo** button; *Undo the agent's last change* and *Undo every change from the agent's
last message* are commands (also `/undo`, `/undo-all`), and each tool card has an **Undo** button
too. A revert is shown as a diff and applied only when approved. If the note was edited after the
change, only the change is taken back and the later edits stay; if the later edits overlap it, the
undo is refused rather than overwriting them. An undo is itself in the history and can be undone.

**Nothing half-written.** A write is one whole note or nothing. If you press Stop while a diff is
open, approving it afterwards writes nothing. If the note changed while the diff was open (you
typed in it, a sync arrived), the write is refused and the model is told to redo it on the current
text, rather than silently undoing your edit. A write that fails (a locked file) is not recorded and
leaves the note as it was; in a multi-note edit the other notes are still written and each is
reported. When a message fails or is stopped after some changes were already applied, the chat says
how many and offers **Undo these changes**: each applied change was a complete, approved diff, and
the button takes the whole message back. There is no separate backup folder: the change history
holds the text every change replaced.

**Paragraph citations.** Under an answer drawn from notes, a *Passages* line links the exact
paragraphs it used: the ones it quotes, the transcript paragraphs whose `[m:ss]` it names, or the
ones it paraphrases closely. A paragraph that already has a block id is linked as
`[[note#^id]]`. One that has none gets an id proposed, `^t21-29` for a transcript paragraph at
21:29, otherwise a short hash, and since that is a write, all of one answer's ids for a note are a
single diff you approve; reject it and the link points at the paragraph's heading instead
(`[[note#Transcript|note › 21:29]]`), which needs no write. *Settings → Paragraph citations* can
make it headings only (never writes) or turn it off.

**Quiz me.** *"Quiz me on CSCI 470 since October 1"* (or the command, or `/quiz`) picks the notes:
the course's lectures from Lecture Companion when it is installed, otherwise notes whose path has
the topic's words, otherwise a search. Dates can be written as `2026-10-01`, `last week`,
`the last 2 weeks`, `monday`, `Oct 3`. The chat model writes the questions with the notes in front
of it (a question whose source is not one of those notes is dropped), the chat asks them one at a
time, and each answer is graded against the source passage, with the answer and a link to the
paragraph. *skip* passes, *stop* ends. At the end the missed ones are added to
`Quiz reviews/Quiz review - <topic>.md` as a dated section, after you approve the diff; no
checkboxes, so task queries stay clean.

**Concept links.** *Suggest concept links for this note* (`/concepts`) looks for your concept or
topic notes (in the *Concept folders*, `Concepts` and `Topics` by default, or tagged `#concept`,
or `type: concept`) that the open note mentions, by name or alias, and, with the semantic index,
the ones it is close to without naming. You tick which to use; the first plain mention of each
becomes a wikilink, the related ones go under `## Related concepts`, and optionally all of them are
recorded as `parent` (or `child`) link properties, the shape Branching Table of Contents reads,
so a concept collects the lectures of every course that discusses it. One diff for the whole change.

**Related notes.** *Related notes for this note* (`/related`) lists up to five notes close to the
open one, at once and without the model, each with its reason in plain words:

- **mentions this note by name** / **this note mentions it** — one of the two writes the other's
  name in its prose, by the strict matching of *Link mentions* (a single ordinary word is not a
  name, a name two notes share is nobody's, a tag or a heading is not a mention);
- **close by meaning (NN%)** — with semantic search on and its index ready, from 60% similarity of
  the stored note vectors, and only when it stands out;
- **shares N links** — the two link to the same notes, at least two of them.

Notes that name each other come first, then the closest by meaning, then the ones that share the
most links. A note the open one already links to, or that links to it, is left out; when nothing
else is found those are listed instead, and the list says so. Notes in excluded folders, the
conventions note, daily notes and a note whose name a link cannot carry are never listed.

Notes made from one template (lectures from one slide deck, person notes) all score high against
each other, so "close by meaning" has to stand out, as an orphan's home has to: a note is given
that reason only while fewer than five other notes are within 5 points of it. A group about equally
near that fits in the list is listed whole; a larger one would be cut at an arbitrary place, so
none of it is listed for its meaning, and the list says so: *a family rather than relatives*. A
note of such a family that names the open note, or shares links with it, is still listed for that.
Notes you turned down and notes already linked still count as near. A family of five or fewer is
not caught by this. The 60% and the 5 points are reasoned, not measured.

With semantic search off, the index not ready or the open note not indexed yet, the list is made
from names and shared links alone and says that meaning was not used. Under the list, *Add these N
to Related* adds the links as list items under the note's `## Related` heading (or its *Related
notes*, *See also*, *Links* or *Related concepts* section; created at the end when there is none),
as one diff you approve, recorded for undo (`/undo-all`). **Reject** on that diff is remembered
like the other fixes of `/garden`: those notes are not listed for that note again, the next list
says how many it left out, and `/garden-restore` (or `/garden-forget`) brings them back. Closing
the dialog teaches nothing, and with *Learn from how I handle vault suggestions* off nothing is
remembered or applied.

**Scheduled jobs.** In settings, a nightly *Process my daily notes* and a weekly digest note
(the notes you created or changed that week, summarised by theme with links, plus the full list).
Obsidian has no background service, so a job runs when Obsidian is open at or after its time,
checked at start-up and every minute. A job never writes: it runs against an in-memory overlay of
the vault, and what it would have written waits in `pending.json` until you are back at the
keyboard, when a notice and a status-bar badge (*🤖 3 to review*) offer the review. Each change is
then an ordinary diff; one whose note you edited in the meantime is carried over when the edits do
not overlap and skipped when they do. The commands *Run the nightly daily-notes job now* and
*Write this week's digest now* run them on demand. A job and a chat turn never run at the same
time: a job that comes due while you chat waits a minute, and a message sent while a job runs
waits in the chat's queue until the job has finished. While a job runs the chat shows a bar with **Stop** (also the command
*Stop the running scheduled job*, or a click on the status-bar badge); a stopped run queues
nothing. A run that fails, for example because Ollama was not running, is tried again after 5, 15
and 60 minutes before it is given up until its next scheduled time. With Lecture Companion 0.8.0 or
later, a job that comes due while it records a lecture or writes something you asked for (a
summary, flashcards) waits until it is done, for 10 minutes at most, so the two do not compete for
the model; background gists pause the same way. A job already running is not stopped, and a job
you start from the command palette does not wait.

**Images and scans.** With a vision model the agent gets `read_image`: it transcribes the text in
an image (printed or handwritten) and describes diagrams, charts and photos, and it reads scanned
PDF pages that have no text layer (rendered with Obsidian's PDF viewer). `read_note` tells the model
which images a note embeds, and `read_file` which PDF pages are scans. The picture is sent to Ollama
base64 in the message's `images`; readings are cached by the file's content hash in
`image-cache.json`, so an image is read once. *Settings → Vision model*: empty uses the chat model
when it can see (`qwen3.5` can), or set one such as `qwen2.5vl:7b`. Without one the tool is simply
not offered.

**Pictures in the chat.** With a vision model, paste a picture into the message box or drop an
image file on it (PNG, JPEG or WebP, up to 20 MB, four per message). It is saved where Obsidian
keeps attachments (*Settings → Files and links*; the name is Obsidian's *Pasted image …* for a
clipboard picture, and an existing file is never replaced), shown above the message box, and sent
with your next message. Before the agent's turn it is read exactly as `read_image` reads it, with
the same cache, and what was read travels with the message, so the model starts with the
picture's text and description. Removing a picture from the message leaves the file in the vault.

**Lecture Companion.** When [Lecture Companion](https://github.com/TonyPeonio) is installed and
enabled, the agent reads its records through its API instead of relying on the conventions it
appends to `AGENT.md`: `list_lectures` (course, date, kind, one-sentence summary) and
`lecture_transcript` (the paragraphs that match a query, with their `[m:ss]` and neighbours). So
"when did the professor say X" is answered from structured data, and the citation links the
transcript paragraph. Without it, the search path and the `AGENT.md` conventions work as before.
The chat also gets a **mic button**: it records, converts to 16 kHz mono WAV and transcribes through
Lecture Companion's whisper server into the message box. Without Lecture Companion there is no mic
button. Settings show a button to use Lecture Companion's Ollama URL and model, so both plugins
share one Ollama and one model in memory.

**Timestamps that play.** With Lecture Companion 0.8.0 or later, a time written in an answer as
`[m:ss]` or `[h:mm:ss]` is a button that plays the lecture's recording from that moment, when the
answer can be tied to exactly one lecture note with a recording: the note was attached to your
question, linked in the answer, or read by a tool in that turn. A note that is gone or in an
excluded folder counts for nothing. With no such note, or with two or more, the times stay text.
Only the model's answers get them: a reply the plugin writes itself (a quiz step, `/help`,
`/garden`) keeps its times as text, also in a restored chat. Times in code and in links are left
alone, and the saved chat is not changed. If the recording cannot be played, a short notice says
so.

**Composer.** `@` picks a note to attach to your message (its content is included, so no tool call
is needed); `/` lists the commands, those whose name begins with what you typed first, then those
that only contain it. These work without the model, so there is no waiting for it: `/find` (and
some words: shows the matching passages of your notes), `/said` (and some words: where they were
said in your recorded lectures, with Lecture Companion), `/garden`,
`/garden-forget`, `/garden-restore`, `/garden-checks` (which checks of `/garden` are on),
`/check` (the checks of `/garden` for the open note only), `/concepts`, `/related` (the notes
closest to the open note), `/history`, `/review`, `/undo`, `/undo-all`, `/new` and `/help`. These ask the chat model
and are as slow as a reply: `/reformat`, `/summarize`, `/edit`, `/daily`, `/quiz` and `/gists` (which
works through every note in the background). `/index` uses the embedding model, in the background.
`/help` shows the same three groups; its answer is a message of the chat like any other, saved with
it and still there after a restart. A mistyped command (`/gardn`) is answered by the plugin itself
and is not sent to the model: it says that this is not a command, names the nearest one or two
(*Did you mean `/garden`?*) with a button for each that runs it, and points to `/help`. The
buttons for `/find`, `/said` and `/quiz` keep the words you typed (`/fnd gantry voltage` runs
`/find gantry voltage`, `/quz biology since monday` runs `/quiz biology since monday`); `/quiz`
with words after it starts the quiz on them as *quiz me on … since …* does, and `/quiz` alone
opens the dialog.
Only a message of one line that starts with a slash and a word in Latin letters is read this way.
A path (`/home/user/x`, `/notes.md`), a date or number (`/2026`), a lone slash, and a message of
several lines go to the model as before, and so do a word that is the name of a folder or note of
your vault when more words follow it (`/Inbox has too many notes`) and the switches some models
read in the message itself (`/no_think`, `/think`). When words follow a word that is
no command and no such name (`/shrug no idea`), the answer has one more button, **Send it as a
message**, which sends it to the agent without the slash. During a quiz a slash and a word with no
command near it (`/etc`) is your answer to the question. `/check` and `/related` take no words:
typed with words after them (`/check my essay for typos`) they still run on the open note, and a
line under the result says that the words were not used, with the same **Send it as a message**
button. A command that answers in the chat (`/help`, `/check`, `/related`, `/garden`), picked
from the list while a reply is being written, waits in the queue for that reply. What `/help`
and the answer to a mistyped command say is read by the model with your next message, but that
message still counts as the first question of the chat (see *Search before the first reply*). The header has a **Copy conversation** button that copies the whole chat,
including tool calls and results, as markdown. The footer shows index and gist status and the
context used by the last model call. The chat is saved and restored when you reopen the panel or
restart Obsidian; **New chat** clears it.

**While a reply is written.** The footer says what the turn is doing: *Loading the model…* (when
Ollama does not have it in memory yet), *Reading about 11k tokens…*, *Thinking…* or *Writing… about
38 tokens/s*, and *Working…* while tools run, with the tool-call count and the seconds. Under the
finished reply one line says how it went: total time, time to the first words, tokens per second
by the server's own timings, the size of the prompt, and the load time when the model had to be
loaded. A turn of more than 30 seconds that ends while Obsidian is not the focused window leaves a
notice that waits for you. The reply is drawn block by block: a finished paragraph is not drawn
again, so you can select and copy from it while the rest arrives. The list follows the text only
while you are at its end; scroll up and it stays where you put it, with a **Jump to latest**
button. A message you send while a reply is being written is not lost: it waits in a queue above
the message box (each entry can be taken back) and is sent when the turn has ended. **Stop** also
empties the queue, back into the message box.

**Found in your notes.** When the plugin has made the first search itself (see *Search before the
first reply* below), the passages it found are shown at once, before the model has written a
word: a block **Found in your notes** with one card per passage (note name, heading, two lines of
the passage around your words). A click on a card opens the note at that heading; Ctrl/Cmd+click
opens it in a new tab. While the model is still working the block has a button **That's enough**:
it stops the turn exactly as **Stop** does and the cards stay. Otherwise the answer follows under
them as before. The block says how the passages were found: *by meaning and words* with the
semantic index, *by words only* without it or while it is still being built. The cards are kept
with the chat and drawn again when it is restored (a card whose note has since been deleted or put
into an excluded folder is left out); they are for you only and are not sent to the model as extra
text. There is no block when the search found nothing or was not made, and none when no passage
is a close match ("What can you do?"): a search by meaning always has a nearest passage, so the
plugin applies the test it already uses to tell the model that none is close (the threshold
measured for `nomic-embed-text`, and no passage with every word of the question; words that say
nothing about a subject, like *can* and *you*, do not count as the question's words for this, so a
section that happens to hold them is no match for "What can you do?"). The model is
still given those passages with that remark; they are just not shown as found. With another
embedding model there is no measured threshold, and the cards are shown whatever their distance.

**`/find`.** `/find gantry supply` shows the same cards and nothing else: the chat model is not
loaded and not asked, so on a slow laptop it answers in the time a search takes. It works while a reply
is being written or a scheduled job has the model (a question typed then waits in the queue;
`/find` does not), and it says so plainly when nothing matches. With the semantic index it ranks
by meaning and words (one request to the embedding model for your words); without the index, or
while something else has the model, it goes by the words alone and asks no model anything. For
that the notes are read once at the first search and only the changed ones after that. While the
index is being built or rebuilt (`/index`, a new embedding model, semantic search just switched
on) it holds only part of the vault, so until its last note is in it `/find`, the search before
the first reply, `searchPassages` of the API and the agent's `search_notes` go by the words of
the whole vault (the first three say *by words only*). The same holds when the build was
cancelled or the embedding model stopped answering before the end, from the start of Obsidian
until the stored index has been compared with the vault, and after the excluded folders were
edited, until the index has been compared with the vault again (about two seconds after the last
key) and has embedded the notes that came into view. Only notes created since in an index that was complete are allowed for: while they are no
more than about one note in twenty, the search stays by meaning. By meaning there is always a nearest passage, so `/find` shows
passages found by meaning only when one is a close match (the same test as under *Found in your
notes*, measured for `nomic-embed-text` only); otherwise the words decide, and when no note has
them it says that nothing matches. Excluded folders are left out as in every other search. What
`/find` showed stays in the chat and is saved with it, but the model is not given it, with your
next message or at the end of a long turn. In a restored chat a `/find` whose notes are all gone
or excluded since is one plain line saying so.

**`/said`.** `/said isolation forest` asks Lecture Companion to search the transcripts of your
recorded lectures and meetings by their words (no model, no network, on either side) and shows up
to eight paragraphs as cards: the course, the date, the time in the recording and the paragraph.
A click on a card opens the lecture note. When Lecture Companion can play that lecture's
recording, the time is a button that plays it from there (a screen reader hears which lecture);
otherwise it is plain text. When more were found than eight, a line under the cards says how many
more; Lecture Companion is asked for 50 at most, so when it gives that many the line says *at
least*. Lectures whose notes are in an
excluded folder are left out. Like `/find` it answers at once, also while the model is busy, and
what it showed is saved with the chat but not given to the model. Without Lecture Companion, or
with a version that cannot search yet (before 0.8.0), it says so in one sentence.

Semantic search chunks each note by heading, embeds the chunks with the embedding model, and
stores the vectors in the plugin's folder (`index-shards/`, see [Large vaults](#large-vaults)).
The index updates incrementally when you change notes. A passage is ranked by meaning and by
the question's words together.

## Settings worth knowing

- **Context window (`num_ctx`)** — default 32768, and leave it there on a 12 GB card. (The
  settings page suggests 16384 on an 8 GB card. That size was not measured for 0.9.0: the
  benchmark's `qwen3.5:4b` runs used 32768 on the 12 GB card.) Ollama's own default of
  4096 is far too small for reading notes; if answers seem to ignore what the tools returned, this
  is usually why. Larger is not better: the benchmark scored the same at 64k, and since 0.5.3 the
  conversation the agent carries is capped at the 32k budget whatever the window is, so a bigger
  window only buys KV cache. That cache is what hurts on a 12 GB card: `qwen3.5:9b` at 96k needs
  several GB more than at 32k, Ollama then evicts the embedding model to make room, and every
  search step reloads the chat model and re-reads the whole conversation. 0.5.3 brings a window
  above 32k back to 32k once; set it again if you have the VRAM. `OLLAMA_FLASH_ATTENTION=1` and
  `OLLAMA_KV_CACHE_TYPE=q8_0` on the Ollama server halve the KV cache with no visible quality
  loss. `qwen3:14b` needs ~9.3 GB for weights alone and tops out around 32k.
- **If it feels slow** — in order of likelihood: the model is partly in system RAM (the plugin
  now says so after a turn, with the fix: a smaller window or `qwen3.5:4b`); thinking is on (off
  by default since 0.5.0, as fast and as accurate on the benchmark); the gist pass is running
  (off by default since 0.5.3; it is the chat model once per note); or Ollama was started with
  another app's model still loaded. On a 12 GB RTX 5070 one run of the 30-scenario benchmark
  took three to five minutes with the defaults (186 to 295 s in the five closing runs, three
  of them while the machine was short of memory; 183 to 267 s in five runs of slightly
  earlier code on a quiet machine, see [Benchmarks](#benchmarks)), and a plain question about
  the notes took one to seven seconds in the closing runs.
- **On a laptop without a discrete GPU** — measured on a Ryzen 7940HS with its integrated Radeon
  780M: `qwen3.5:9b` reads a prompt at about 170 tokens a second and writes about 6.5. The system
  prompt, outline and tool list are about 8,000 tokens, so the first message after the model loads
  spends close to a minute reading before it writes anything; after that Ollama reuses what it has
  read and a new message starts in about a second, as long as the model stays loaded. So set **Keep
  model loaded** well above the pauses between your messages (30m): an integrated GPU draws nothing
  for a loaded, idle model, while every unload costs that minute again. Writing speed is the floor;
  only a smaller model or a discrete GPU moves it.
- **Temperature** — default 0.6, with top_p 0.9, top_k 20 and a small presence penalty always
  sent. That follows the Qwen3 model card, which warns that near-greedy decoding "can lead to
  performance degradation and endless repetitions": at 0.3 we watched a 9B model repeat the same
  search sixty times. Lower is not more precise for an agent.
- **Note gists** — off by default since 0.5.3: the benchmark scored the same without them. The
  first pass over a large vault takes a few minutes of GPU time in the background, an hour on a
  laptop GPU.
- **Search before the first reply** — on by default. For a question about what your notes say,
  the plugin makes the first search itself and gives the model the passages with your message:
  one model call fewer, and no answer from memory. It hands over four passages (**Passages
  from that search**, 2 to 8; the set-up for a slow machine makes it 3), and the chat
  shows them as cards while the model reads (see *Found in your notes* above). With the
  semantic index they are ranked by meaning and words; with *Semantic search* off, or while
  the index is still being built, they are found by the words of the question alone, over the
  whole vault (until 0.11.0 the model started without passages then), and the model is told so.
  A question asked right after `/help` or after the answer to a mistyped command is still the
  first question. Requests to change notes, questions about the vault's structure,
  messages with a `[[note]]` attached, messages of more than one line, follow-ups that lean
  on the conversation and, with Lecture Companion installed, questions about what was said
  in a lecture or meeting go to the model as before. A question about open tasks ("which
  action items are still open?") gets a search for every unchecked box instead.
- **Vault outline** — *Full* by default: the list of your notes in the system prompt gets 12% of
  the context window (18% with gists). *Short* gets half of that, so in a larger vault it shows
  fewer headings, or bare note names, or only the folders with their number of notes, and the
  model calls `list_notes` when it needs a folder. Less to read at the start of a conversation
  on a slow machine; what it costs in answers was not benchmarked. *Set up for a slow machine*
  (see [Test connection and speed](#how-it-works)) sets it together with the context window and
  the passages.
- **Vault suggestions: check …** — seven toggles under *Agent*, all on by default: moved
  links, links to notes that do not exist, daily inboxes, unlinked mentions, duplicates, orphans,
  stubs. One that is off is left out of `/garden`, and each report says so. The same as saying
  "I don't care about orphans" in the chat.
- **Get the model ready while you type** — on by default. Focusing the chat box loads the model
  and has it read its instructions and the vault outline, so the first message does not wait
  for that. It uses the GPU as soon as you click into the box, at most once in four minutes.
  Turn it off if you often open the chat without sending anything.
- **Conventions note** — `AGENT.md` by default; *Create / open* writes a starter you can edit,
  and the command *Draft the conventions note from this vault* fills in what can be counted
  (which folders hold what, how their notes are named and sectioned, properties and tags in
  use) between its own markers, leaving what you wrote alone.
- **Thinking mode** — Qwen3 / DeepSeek-R1 style reasoning, **off by default**. Measured at
  0.5.1 and not again since: `qwen3.5:9b` passed 112 checks in 444 s with thinking and 114 in
  202 s without (see the earlier versions under Benchmarks). The agent loop
  already gives the model a step at a time to reason about. "Auto" uses the model default;
  "On" forces it.
- **Auto-approve edits** — off by default. Leave it off; use "Approve all in this chat" in the
  dialog when you trust a particular task. With either of them on, a change the model wants
  after a message that only asked a question still opens the diff dialog, with a line saying
  it was not asked for.
- **Keep going when the model asks for permission** — on by default. Turn it off if you prefer
  the model to stop and check in with you after each step.
- **Max tool calls per message** — default 60 (3 to 150). What it limits is the model's steps
  in one message; a step can hold up to eight tool calls. A clean-up across many notes needs
  two or three calls per note; raise it if the agent reports it ran out.
- **Excluded folders** — folders the agent never searches, indexes or edits (templates, etc.).
  A command run on an open note in one of them (reformat, summarize, edit or ask about the
  selection, concept links) does nothing and shows a notice. Lectures recorded by Lecture
  Companion whose notes are in one of them are not listed or read out either.
- **Extra instructions** — appended to the system prompt. Tell it about your vault's conventions.
- **Paragraph citations** — *Block ids* (default: ids added on approval), *Headings only* (never
  writes) or *Off*.
- **Vision model** — empty: the chat model when it can see; or e.g. `qwen2.5vl:7b`. *Check* says
  which model will read images.
- **Concept folders**, **Quiz questions** (5), **Quiz review folder** (`Quiz reviews`).
- **Scheduled jobs** — nightly daily-notes processing (02:00), weekly digest (Sunday 18:00, into
  `Digests/`), both off by default; *Review now* when changes are waiting.
- **Use Lecture Companion's Ollama settings** — shown when Lecture Companion is installed.

### Ollama from a different machine or on mobile

Set the Ollama URL to a LAN address (e.g. `http://192.168.1.10:11434`) and start Ollama with
`OLLAMA_HOST=0.0.0.0`. Modern Ollama already allows requests from Obsidian (`app://*`); if you
see a CORS/network error, set `OLLAMA_ORIGINS=app://obsidian.md*` on the Ollama server.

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
prints the medians, the ranges and the failed checks from them without starting a model.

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
- **Vault suggestions** file each note name under its rarest word and compare for near-duplicates
  only notes that share a line once there are more than 1,500 candidates: at 10,000 notes the
  mention scan alone took 33 s, now the whole report takes under a second.
- Above 2,000 notes, keyword search reads note text from the index's memory instead of from disk.

What these numbers are not: time spent in the embedding model, and Obsidian itself. The embedding
model is the long part of a first index and scales linearly: `nomic-embed-text` did 29 chunks a
second on this laptop's integrated GPU (so roughly 17 minutes for 10,000 such notes and an hour and
a half for 50,000, once; a discrete GPU is several times faster), and after that only edited
chunks are embedded. And the benchmark runs the plugin's core against an in-memory vault under
Node: Obsidian's own file and metadata caches at 50,000 notes are not part of it, and no
50,000-note vault was opened in Obsidian for this release. Results are in `bench/0.8.0-scale.json`
and `bench/0.7.0-scale-10k.json`.

## Reporting a problem

**Report a problem** (command, the button in settings, and the *Report this problem* link on error
notices and failed chat messages) opens a dialog with a GitHub issue already written: what you
type about what happened, then the plugin, Obsidian and server versions, your operating system,
the model names, the installed models, the settings, index statistics, the ids of your other
enabled plugins, and the last 50 lines of the plugin's in-memory log. You read and edit all of it
before anything happens. *Copy* puts it on the clipboard; *Open on GitHub* opens a new-issue page
in your browser with it filled in (a long report is copied to the clipboard instead, with a note
to paste it). **Nothing is sent by the plugin itself**: the only network request is the one your
browser makes when you submit the issue.

What is left out, by construction and with tests: API keys and anything named like a key or
token; URL query strings and credentials; e-mail addresses; your *Extra instructions* (only their
length); the vault's path (shown as `<vault>`) and your home folder (`~`); note contents and
chat text, unless you tick *Include the last chat*, which adds the questions, the answers and
the names and sizes of the tool calls. The log is kept in memory only (200 lines) and is gone
when Obsidian closes.

## Feedback

After the fifth answered message the chat asks one question, once: how is it working for you.
The buttons open a prefilled [GitHub Discussions](https://github.com/TonyPeonio/obsidian-local-vault-agent/discussions)
post (or the problem report, for *It has problems*); *Don't ask again* dismisses it for good.
Like the report, it makes no request of its own.

## Beta channel

To test a release before it reaches the community store, install with
[BRAT](https://github.com/TfTHacker/obsidian42-brat): *BRAT → Add beta plugin →*
`TonyPeonio/obsidian-local-vault-agent`. Betas are GitHub pre-releases tagged like
`0.9.0-beta.1`, built by the same workflow as stable releases, with `manifest-beta.json` as their
manifest; `manifest.json` on `main`, which the community store reads, keeps the stable version,
so store users never receive a beta. To cut one: set `version` in `manifest-beta.json` (by hand,
or with `npm version 0.9.0-beta.1 --no-git-tag-version`, which for a pre-release version leaves
`manifest.json` and `versions.json` alone), write `release-notes/<tag>.md`, commit, push the tag.
The release workflow refuses a beta tag while `manifest.json` carries a pre-release version.
Betas keep their data in the same plugin folder,
so going back to stable is a reinstall from the store. Report what you find with *Report a
problem*.

## Accessibility and mobile

- **Keyboard.** Everything in the chat is reachable with Tab and has a visible focus ring. In the
  diff dialog Enter approves, Esc rejects, Ctrl/Cmd+Shift+A asks about approving all in this chat, and the diff itself is
  focusable and scrolls with the arrow keys. `@` and `/` open pickers driven by the arrow keys
  and Enter.
- **Screen readers.** Icon buttons, the model picker, the message box and the diff have labels;
  the conversation is a live region, so new messages are announced; a reply that is being written
  is kept out of it and announced once, when it is finished, instead of with every word; errors
  are alerts; the setup checklist reads each step with its state.
- **Mobile.** The plugin is not desktop-only: set the server URL to a machine on your network
  (see [Ollama from a different machine or on mobile](#ollama-from-a-different-machine-or-on-mobile)). Buttons are sized for touch. Model download and streaming need the server to
  accept requests from Obsidian's origin, as on desktop. Voice input needs Lecture Companion,
  which is desktop-only, and scanned-PDF reading uses the desktop PDF viewer.

This was reviewed in the code and covered by the end-to-end tests for the dialogs' structure; it
was not checked with a screen reader or on a phone for this release. If something is unreachable
or unlabelled, that is a bug: please report it.

## API for other plugins

Local Vault Agent exposes `app.plugins.plugins["local-vault-agent"].api`:

```ts
interface LocalVaultAgentApi {
  version: 1;
  /** Opens the chat with the note attached (as an @-mention) and the cursor ready for a question. */
  openChatAbout(path: string): Promise<void>;
  /** The server URL and chat model this plugin uses, for sharing one setup. `provider` (added in
      0.8.0) is "ollama" or "openai"; with "openai" the URL is an OpenAI-compatible /v1 base. */
  ollama(): { url: string; model: string; provider: "ollama" | "openai" };
  /** Optional (added in 0.12.0; check that it is there before calling). The passages of the
      vault that best match the query, best first, verbatim. `paths` narrows the search to those
      notes or folders, `limit` is 1 to 20 (default 6). Excluded folders are never returned. No
      chat model is loaded or asked. */
  searchPassages?(query: string, opts?: { paths?: string[]; limit?: number }): Promise<{ path: string; heading: string; text: string; score: number }[]>;
  /** Optional (added in 0.13.0). What this plugin does with the chat model now: `chat` while a
      turn the user started runs (a message, a slash command that uses the model, a quiz step),
      `background` while a scheduled job runs. */
  activity?(): { chat: boolean; background: boolean };
  /** Optional (added in 0.13.0). Calls back whenever activity() would return something
      different. Returns an unsubscribe function; every subscription is dropped on unload. */
  onActivity?(cb: () => void): () => void;
}
```

`searchPassages` ranks by meaning and words when the semantic index holds the vault. `score` is
then the passage's similarity to the query by meaning alone (a cosine), while the order also
counts the words, so the scores need not fall down the list: a passage with every word of the
query can come before one with a higher score. Do not sort or cut the result by `score`. It
searches by the words alone otherwise: without the index, while the index is still being built,
or while a reply or a job has the model (`score` is then the share of the query's words the
passage has, 0 to 1). The two scores are not comparable with each other. Like `/find`, it
returns passages found by meaning only when one is a close match, and an empty list when nothing
matches. `heading` is the heading the passage stands under, empty for the
text before the first heading. An empty `paths` list finds nothing.

It uses Lecture Companion's API (`app.plugins.plugins["lecture-companion"].api`, `version: 1`)
when present:

```ts
interface LectureCompanionApi {
  version: 1;
  courses(): string[];
  lectures(course?: string): { path: string; course: string; date: string; kind: "lecture" | "meeting"; sentence: string | null }[];
  transcript(path: string): Promise<{ start: number; text: string }[]>; // start in seconds
  transcribe(wav16kMono: ArrayBuffer): Promise<string>;
  ollama(): { url: string; model: string };
  /** Optional (Lecture Companion 0.8.0): whether the lecture note has a recording play() can open.
      Used for the timestamps that play and the time on a /said card. */
  hasRecording?(path: string): boolean;
  /** Optional (0.8.0): plays the note's recording from `seconds`; false when it could not. */
  play?(path: string, seconds: number): Promise<boolean>;
  /** Optional (0.8.0): words-only search of every transcript, no model. Used by /said. */
  search?(query: string, opts?: { course?: string; limit?: number }): Promise<{ path: string; course: string; date: string; start: number; text: string; score: number }[]>;
  /** Optional (0.8.0): what it does now. Scheduled jobs and background gists wait while
      `recording` or `summarizing` is true, 10 minutes at most. */
  activity?(): { recording: boolean; summarizing: boolean; background: boolean };
  /** Optional (0.8.0): calls back whenever activity() would return something different. Returns an unsubscribe function. */
  onActivity?(cb: () => void): () => void;
}
```

Check `version === 1` before use; a later version may change the shape. The optional methods are
checked one by one before each use: without them (Lecture Companion before 0.8.0) the timestamps
stay text, `/said` says that it needs a newer Lecture Companion, and nothing waits for it. Both
APIs are read on use, so enabling or disabling a plugin takes effect without a restart.

## Privacy and network use

This plugin makes HTTP requests only to the model server URL you configure (default
`http://localhost:11434`). *Report a problem* and the feedback question open a GitHub page in
your browser when you click them; the plugin itself sends nothing there. It sends your prompts and the contents of notes the agent reads to
that server. It never contacts any other host and collects no telemetry.

What it touches in your vault, and why:

- **Lists all notes** (`vault.getMarkdownFiles`) to search, index and let the agent browse. Folders in
  *Excluded folders* are skipped.
- **Reads notes** the agent chooses to open, and **writes** only after you approve a diff.
- **Writes to the clipboard** only when you click *Copy* on a reply. It never reads the clipboard.
- **Uses the microphone** only while the mic button is on (it exists only with Lecture Companion).
  The recording goes to Lecture Companion's `transcribe`, which sends it to the whisper server
  configured there; this plugin sends it nowhere else and keeps no copy.
- **Reads images** a note embeds, and PDFs, only when the agent calls `read_image`; they go to the
  same Ollama server.
- Stores the search index, the chat, the change history (`history.json`, with the text each change
  replaced), queued scheduled changes (`pending.json`) and image readings (`image-cache.json`) in
  the plugin's own folder inside your vault's config directory.

Releases are built by GitHub Actions from the committed lockfile and carry
[artifact attestations](https://docs.github.com/en/actions/security-for-github-actions/using-artifact-attestations/using-artifact-attestations-to-establish-provenance-for-builds),
so you can verify a release's `main.js` came from this repository's source.

## Development

```bash
npm install
npm run dev     # watch build → main.js
npm test        # unit tests (vitest), no Ollama needed
npm run e2e     # runs the real agent loop against a live Ollama over ./test-vault
npm run make-vault && npm run e2e:large   # the scored benchmark (see Benchmarks)
npm run build   # type-check + Obsidian review lint (0 warnings) + production bundle
npm run bench:retrieval  # search alone, 240 questions with known answers (needs the embedding model)
npm run bench:ttft    # seconds to the first words, six cases (needs Ollama and the chat model)
npm run bench:scale   # the large-vault measurements (see Large vaults)
npm run bench:render  # how much markdown is rendered while a reply streams, before and after
npm run e2e:dom       # the chat view's DOM code in a headless Chrome or Edge, with a screenshot
npm run e2e:obsidian  # end-to-end tests in a real Obsidian; opens an Obsidian window
```

**The chat view in a browser.** `npm run e2e:dom` bundles the chat view with a stand-in for
Obsidian's API (`scripts/dom-check/obsidian-shim.ts`) and runs it in a headless Chrome or Edge
against a scripted agent: a reply streaming block by block with a selection that survives, the
list following only at its end, the status line and the summary line, the queue and Stop, and a
pasted picture. It prints each check and writes a screenshot of the panels to
`.e2e/dom-check/panels.png`. It needs no Obsidian and no Ollama, and skips itself when no browser
is installed. It is not Obsidian: markdown is rendered by a small stand-in, so it checks the view's
own code, not Obsidian's renderer.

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
unless the report says the eighteen specs of the first file passed and none failed. Locally it opens an
Obsidian window, which is why it is not part of `npm test`. The window is drawn in software
(`--disable-gpu`). That switch was added on a desktop whose graphics card was running a model:
5 of the 9 specs there were then passed without it and 9 of 9 with it, on one occasion
(2026-11-17). The local run was not repeated on the final code of 0.9.0, and the tenth spec (vault
suggestions, 0.10.0), the eleventh (turning a check off in the chat, 0.11.0) and the twelfth (links
for orphans, 0.11.0) have not been run locally at all; the workflow in GitHub Actions is the run to rely on.
The six specs added in 0.12.0 (the set-up for a slow machine; a mistyped command and `/help`; `/find`; *Check this note*; the right-click menus; related notes) have not been run anywhere yet, not locally and not in the workflow.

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

## License

MIT
