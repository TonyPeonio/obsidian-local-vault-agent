# Guide

What the plugin does, command by command. The short version is in the [README](../README.md); models and servers are in [Models and servers](models.md), every setting in [Settings](settings.md).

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

**The first screen.** An empty chat offers questions made from your vault: the subject most of
your notes link to, the note you last worked on, and your open tasks. They come from names, dates
and link counts Obsidian already has; no note is read and no model is asked to make them. On a
computer that reads slowly, a line under the last two says that they take several minutes the first
time. Below
them stands what needs no model at all: *Check my vault* and *Find a passage in my notes*. A
message that fails because there is no server or no model leads to the setup checklist; while the
model is still being downloaded, it says how far the download is. One that fails because the model
does not fit into the memory has a button that makes the context window smaller and asks again.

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
| *(chat only)* `/new` | Starts a new chat, like the **New chat** button. The one you leave goes into the list of past chats |
| Your prompt: … | One command for each note in the folder of your prompts |
| *(chat only)* `/prompts` | Your own prompts, and how to write one |
| Open a past chat | The chats you left, newest first: open one to read it or to go on with it (`/chats`) |
| *(chat only)* `/help` | What the agent can do, how mentions work, and the commands, sorted by whether they need the model. The answer is a message of the chat and is still there after a restart |
| Rebuild semantic index | Re-embeds every note from scratch (`/index`). While the model server is away the index stays as it is |
| Rebuild note gists | Regenerates the one-sentence gist of every note (`/gists`). Each old one serves until its note has a new one |
| Undo the agent's last change | Reverts the most recent approved write (diff-approved) (`/undo`) |
| Undo every change from the agent's last message | Reverts that message's writes, newest first (`/undo-all`) |
| Show change history | Every approved change, newest first, with its diff and an Undo button (`/history`) |
| Quiz me on a topic or course | Topic, since when, how many questions; the quiz runs in the chat (`/quiz`, or type *quiz me on … since …*) |
| *(chat only)* `/find` and the words to look for | Shows the passages of your notes that match, as cards that open the note at the heading. The chat model is not loaded or asked, so it answers while the model is busy with something else |
| *(chat only)* `/said` and the words to look for | Shows where they were said in your recorded lectures (Lecture Companion 0.8.0 or later): course, date, time and the paragraph, as cards that open the lecture note; the time plays the recording from there. No model is asked |
| Suggest concept links for this note | Concept notes the open note mentions or is close to, linked in one diff, optionally as `parent`/`child` properties (`/concepts`) |
| Related notes for this note | Up to five notes close to the open one, each with its reason, in the chat; a button adds them under the note's `## Related` as one diff. No model is used (`/related`) |
| Show related notes beside the open note | A panel in the right sidebar with the ten notes closest to whichever note is open, each with the passage that is close, and a button that links it. No model is asked |
| Review changes from scheduled jobs | Walks the changes the nightly and weekly jobs queued, as diffs (`/review`) |
| Draft the conventions note from this vault | Writes what can be counted in the vault (folders, naming, sections, properties, tags) into the conventions note, between its own markers, as a diff you approve; no model is used |
| Setup checklist | Live status of server, models and index, with one button that sets up everything missing and one for each step |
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
line diff before touching the vault (Enter approves, unless there is a warning over the diff or the dialog opened while you were typing; Esc rejects; *Approve all in this chat* asks once more before it is granted, and the chat shows a bar with *Turn off* for as long as it is on).
When a change to a note has several parts, each has a box, and all of them are ticked: untick the
one you do not want, and that place in the note stays as it is. The button then says how much is
written (*Approve 6 of 7*). A part is a block of changed lines that stand together, so two changes
in lines next to each other are taken or left as one. The box above the diff ticks or unticks all
parts at once. A paragraph that was moved is two parts, one that takes it out and one that puts it in:
when only one of them is ticked, the dialog says that the text would be lost or stand there twice.
The model is told which parts you left out, and not to make them again; the change
history and **Undo** hold what was really written. A new note, an edit of the selected text (also by
a prompt of your own), a move, a deletion, an undo, the block ids for links, and the changes that the
vault check and the scheduled jobs suggest are still taken or refused as a whole.
Above the diff the dialog names what the change would bring into the note that does something by
itself: a picture, frame or style from another computer, which would be asked for each time the note
is shown; a block that another plugin runs (`dataviewjs`, `js-engine` and any other language that
is not only coloured); a query that can draw pictures, whose addresses can be made of your notes'
names; Dataview's inline `$=`; Templater's `<% … %>`. Only what is *new* is named, and nothing is
forbidden. A click on one of them leads to its line in the diff, and Enter alone does not approve such
a change: press the button, or go to it with Tab. Such a change is shown even when all others are approved without asking (unless the
address is one you typed yourself), and for such a text *Insert at cursor* under an answer shows a
diff too.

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
it to, see [Benchmarks](benchmarks.md)); the change is then a diff like any other, and with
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
change. You see a diff of exactly that passage, and when the same line is in the note twice, the
one you selected is the one that changes. The model is sent the passage, a little of the text
around it, your instruction, and your conventions and extra instructions. It gets no tools and no
outline of the vault, so it is quick on a slow computer too. The chat keeps a line about what happened, with an *Undo* button; the model does not
read that line later. A few things to know:

- You can go on writing in the note while the model works. If the passage itself is changed before
  the new text comes, nothing is written, and the chat shows the new text to copy.
- A new text that was cut off, because it was too long for the model, is not offered at all.
- A passage too long for one short request is given to the whole assistant instead, as any other
  message is. So is an instruction that names a note (*in the style of [[Style guide]]*), because
  that note has to be read. This takes longer and ends in a diff too.
- In reading view nothing can be edited: switch to editing first, and select the text there.
- *Approve all in this chat* does not cover these edits: each one shows its diff, unless the setting
  that writes changes without asking is on.

**Vault suggestions.** *Suggest vault improvements* (`/garden`) reads the whole vault, without the
model, and reports in the chat: broken links, daily inboxes that filled up, notes whose names appear
in other notes without a wikilink, duplicate notes, orphans and stubs. In a small vault that takes
under a second; with many thousands of notes it takes longer, and you can go on writing meanwhile. It
writes nothing to the vault and never creates tasks or checkboxes, so task queries over the vault
stay clean. Under the report is one button per section, and each acts on the findings listed:

- *Repoint moved links* — a link like `[[Old folder/Note]]` whose note now lives elsewhere is
  rewritten to where it is (only when exactly one note or file has that name).
- *Link mentions* — the first plain mention of a note's name becomes `[[path|the words as written]]`.
- *Remove identical copies* — when a note exists twice (a copied folder, a sync conflict), links to
  the copy are repointed to the note that stays and the copy goes to the trash. A copy that is still
  linked to (a note changed while its diff was open) is kept. Two notes are copies only when their
  names say so (*Plan* and *Plan 1*, *Plan copy*, or *Plan* in another folder), their text is the
  same, their links lead to the same notes, and the one that goes has no property the other lacks (two
with one text and other properties are listed, without the button).
  Daily notes, lectures or people whose template is not filled in yet have the same text and are not
  copies; of two or three notes with one text and different names the report says so, without this
  button.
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
model when it is spilling into RAM, and a warning if the chosen model cannot call tools. When Ollama
has no graphics card it can use, the verdict says that, and what is offered is the set-up for a slow
machine (below).

**Quick answers.** On a computer without a strong graphics card most of the wait for an answer is
reading: the plugin's instructions, its tools and the outline of your vault come before your
question. So where reading is slow, a question gets a shorter request: the passages the plugin's own
search found, your question, the one before it, and your own instructions and conventions. When notes
are attached to the question, by you or because it asks about *this note*, their text takes the place
of the passages, unless a note was too long to be attached whole. The line under the message box says
about how long the reading takes. The answer says *Answered from the passages above* (or *from what is
attached to your question*), with a button **Look further**, which asks the whole assistant: it can
search with other words and read whole notes, and takes longer. When the passages do not hold the
answer, that happens by itself, and the chat says so.

It is decided by the wait. The plugin learns from Ollama's own figures how many tokens a second your
model reads on this computer, and gives a quick answer only when that saves ten seconds or more.
Until it has measured, a computer known to have no graphics card of its own counts as slow (40 tokens
a second, as measured on machines without one). Once the
model has read everything (*Get the model ready while you type*), the whole assistant answers just as
fast, so it does. Lists, comparisons, summaries, "the latest …" and every request to change
something always go to the whole assistant. With a server that sends no figures (LM Studio, Jan,
llama.cpp), only a computer known to have no graphics card gets quick answers. Turn them off under
*Settings → Quick answers on a slow computer*.

On GitHub's machines without a graphics card, with qwen3.5:4b, the first word of a first question
took 21 to 34 seconds instead of 227 to 441, and as many answers were right. A question that the
passages did not answer took about half a minute longer than without quick answers. The numbers and
their limits are in the [benchmarks](benchmarks.md).

**Set up for a slow machine.** When that test measures a slow machine (the model writes fewer
than 20 tokens a second, the test's own line between "slow" and "fast enough"), the result has one
more button, *Set up for a slow machine*, and so has the setup checklist from then on (on a computer
with less than 12 GB of memory and no graphics card of its own from the start, because the model may
not load there and no speed can be measured). It gives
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
text is recognised and searched as a regex. A regex cannot hold up Obsidian for long: one that is slow
on a very long line is tried on the first part of that line, a search stops after three seconds, and
the result tells the model what was not searched.

**Undo and the change history.** Every approved write is recorded with what it replaced, the
time, and the chat and message it came from, in `history.json` in the plugin's folder (the last 300
changes, or fewer once the texts in it come to more than about 20 million characters; it survives
restarts). *Show change history* (`/history`) lists them newest first with the
diff and an **Undo** button; *Undo the agent's last change* and *Undo every change from the agent's
last message* are commands (also `/undo`, `/undo-all`), and each tool card has an **Undo** button
too. A revert is shown as a diff and applied only when approved. If the note was edited after the
change, only the change is taken back and the later edits stay; if the later edits overlap it, the
undo is refused rather than overwriting them. A note you renamed or moved since
is changed back where it is now. An undo is itself in the history and can be undone.
Should `history.json` be damaged, by a crash or a sync, it starts empty again, but what was in it is
kept beside it in `history-unreadable.json`, and a notice says so. The same holds for the changes
waiting for your review (`pending.json`), for the chat (`chat.json`) and for what `/garden` learned
(`garden-memory.json`).

**Nothing half-written.** A write is one whole note or nothing. If you press Stop while a diff is
open, approving it afterwards writes nothing. If the note changed while the diff was open (you
typed in it, a sync arrived), the write is refused and the model is told to redo it on the current
text, rather than silently undoing your edit. A write that fails (a locked file) is not recorded and
leaves the note as it was; in a multi-note edit the other notes are still written and each is
reported. When a message fails or is stopped after some changes were already applied, the chat says
how many and offers **Undo these changes**: each applied change was a complete, approved diff, and
the button takes the whole message back. There is no separate backup folder: the change history
holds the text every change replaced.

**Asking again.** The pencil under your last question, or the up arrow in an empty message box, puts
the question back into the box. Correct it and send it: the new answer takes the place of the old
one, and the model does not read the first attempt. Until you send it nothing changes, and *Cancel*
or Escape leaves everything as it was. Changes the first attempt made to your notes stay; the line
above the box says so, and `/undo-all` takes them back. It is there for the last question only, and
not when a picture came with it or when a `/find` or another command was answered after it.

**Your own prompts.** Every note in the folder `Prompts` (*Settings → Folder of your prompts*), and
in the folders in it, is a command. The note *Explain simply* is typed as `/explain-simply`, and is
in Obsidian's command palette as *Your prompt: Explain simply*, where you can give it a hotkey. What
is sent is the note's text without its properties, as if you had typed it, so everything the
agent then changes still waits for your approval. Three words in double braces are filled in:

| In the prompt | Stands for |
|---|---|
| `{{selection}}` | The text selected in the note you last worked in |
| `{{note}}` | The open note, attached like a note picked with `@` |
| `{{input}}` | What you type after the command: `German` in `/translate German` |

| In the prompt note's properties | What becomes of the answer |
|---|---|
| `result: replace selection` | It takes the place of the selected text, as a diff you approve. The example *Fix spelling and grammar* has it: select a paragraph, press its hotkey, look at the diff |
| no `result`, or anything else in it | It is shown in the chat |

A prompt that replaces the selection works like **Edit the selected text** above: one short request
without tools, and a line in the chat with an *Undo* button. The selected text is always sent with it,
also when the prompt has no `{{selection}}`. One with `{{note}}` goes to the whole assistant, which
reads that note first; you approve its diff as well.

Words typed after a prompt without `{{input}}` are added at its end. When something a prompt needs is
missing, a notice says what, and nothing is sent. `/prompts` lists yours and makes four examples when
there are none. A prompt named like a command of the plugin gets `my-` before its name
(`/my-summarize`); the first 100 by name are used. Notes in an excluded folder are never prompts.

**Keeping an answer.** Three buttons under every answer: **Copy**, **Insert at cursor** (into the note
open beside the chat), and **Save as a new note**. The last makes a note named after your question,
with the question as a quote and the answer with its links below it. It shows the diff first, like
every note the plugin writes, puts the note where Obsidian puts new ones (*Settings → Files and links
→ Default location for new notes*), and opens it. A name that is taken gets a number.

**Paragraph citations.** Under an answer drawn from notes, a *Passages* line links the exact
paragraphs it used: the ones it quotes, the transcript paragraphs whose `[m:ss]` it names, or the
ones it paraphrases closely. A paragraph that already has a block id is linked as
`[[note#^id]]`, any other by its heading (`[[note#Transcript|note › 21:29]]`), so an answer never
asks to write anything. *Settings → Paragraph citations → Block ids* links every paragraph
exactly: one that has no id gets one proposed, `^t21-29` for a transcript paragraph at 21:29,
otherwise a short hash, and since that is a write, all of one answer's ids for a note are a
single diff you approve; reject it and the link points at the heading. That was the default until
0.13.0, and an install from then keeps it. *Off* leaves the line out.

**Quiz me.** *"Quiz me on CSCI 470 since October 1"* (or the command, or `/quiz`) picks the notes:
the course's lectures from Lecture Companion when it is installed, otherwise notes whose path has
the topic's words, otherwise a search. Dates can be written as `2026-10-01`, `last week`,
`the last 2 weeks`, `monday`, `Oct 3`, `October`; with a date alone (*"Quiz me since monday"*) it is
about everything since then. The chat model writes the questions with the notes in front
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
so a concept collects the lectures of every course that discusses it. One diff for the whole
change, in which you can still untick a part.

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

**Related notes beside the note.** *Show related notes beside the open note* puts a panel into the
right sidebar and leaves you where you are writing. It lists the ten notes closest to the open one
and follows you from note to note; after an edit it looks again when you pause. A click opens a
note at the passage that is close, with Ctrl or Cmd in a new tab, and with Ctrl or Cmd held over a
card Obsidian shows its preview. The button on a card puts a link to it at your cursor, over the
words you selected if there are any; you can also drag the card into the text. A note that is linked
already, in either direction, says *linked*.

It needs no chat model, and no model at all to begin with:

- **By meaning**, with semantic search on and your vault indexed: the percentage is how alike the
  two notes' stored vectors are, the same number `/related` uses.
- **By shared words** otherwise: the notes that have the most telling words in common with this one.
  A word tells more the rarer it is in your vault, headings are left out, and words that always
  stand in the same notes (the fields of a template, the two parts of a name) count about once. Each
  card names the words both have. The first list reads every note once: about four seconds for
  10,000 short notes on the laptop it was tried on, and a tenth of a second for each list after it.
  With semantic search on, a line under the list says why it goes by words: your notes are still
  being read, the reading stopped, or too many notes are left out of the index. It changes by itself
  when the reading stops or goes on.

Unlike `/related`, which proposes links and names a note only when it stands out, this is a list to
look through: the closest are always shown, in order, also when none is very close. Excluded
folders, daily notes, the conventions note and your prompts are left out. While the panel is behind
another tab or its sidebar is folded, it does nothing.

**Scheduled jobs.** In settings, a nightly *Process my daily notes* and a weekly digest note
(the notes you created or changed that week, summarised by theme with links, plus the full list).
Obsidian has no background service, so a job runs when Obsidian is open at or after its time,
checked at start-up and every minute (on a phone or tablet only while *Use the search index on this
device* is on there). A job never writes: it runs against an in-memory overlay of
the vault, and what it would have written waits in `pending.json` until you are back at the
keyboard, when a notice and a status-bar badge (*🤖 3 to review*) offer the review. Each change is
then an ordinary diff; one whose note you edited in the meantime is carried over when the edits do
not overlap and skipped when they do. An inbox item leaves its daily note only when a topic note got
it in the same review: one that is found in no topic note stays where it was. The commands *Run the nightly daily-notes job now* and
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
is needed). A short question about *this note*, *this page* or *the open note* ("What does this note
say about the budget?") gets the note that is open attached in the same way, without the `@`: the
line *Attached: …* under the question names it, and no other note is searched for the answer. When
no note is open, or the open one is in an excluded folder, the first question of a chat gets a line
that says so. A message that asks for a change ("Fix the typos in this note"), has a link in it or
came with a picture is sent as it is.
`@` also offers the folders whose name matches what you type. One is put in as `[[Clients/B/]]`, with
a slash at the end, and limits that one message to it: "What price did we agree in [[Clients/B/]]?" is
searched for in the notes of that folder and the folders in it, and `search_passages`, `search_notes`
and `grep_vault` look nowhere else until the answer is written. The line *Looking only in …* under the
question says so, the next message is free again, and `/find price in [[Clients/B/]]` works the same
way. Several folders may be named. A folder that something is to go to ("Move the notes about Ana to
[[Clients/B/]]") limits nothing, and may be a new one; where that is not clear, the folder limits the message, and
the line under it says so. Nor does a folder you leave out ("except in [[Archive/]]", "not in [[Archive/]]"): the whole vault
is searched then, that folder too, and the model reads in your question that you do not mean it. To keep a folder out of
every search, exclude it in the settings. The model can still open any note by its path. An excluded folder is
neither offered nor searched; when a folder you typed is not there, the chat says so and puts your
question back into the message box.
PDFs and text files (.txt, .csv, .json, .html and the like) are in that list as well once you type part
of their name, after the notes. One you pick is attached with its text, page by page and only as far as
there is room; the model reads the rest of a long one with `read_file`. When a PDF or text file is open
in place of a note, the model is told which, and a question about "this paper", "this PDF" or "this
document" gets it attached. A scanned PDF has no text: the line under the question says that only its
name was sent, and with a vision model the agent can read its pages (see *Images and scans*). The search
does not look into PDFs, so name or open the one you mean.
A note or file dragged from Obsidian's file explorer onto the message box becomes such a link too.
`/` lists the commands, those whose name begins with what you typed first, then those
that only contain it. These work without the model, so there is no waiting for it: `/find` (and
some words: shows the matching passages of your notes), `/said` (and some words: where they were
said in your recorded lectures, with Lecture Companion), `/garden`,
`/garden-forget`, `/garden-restore`, `/garden-checks` (which checks of `/garden` are on),
`/check` (the checks of `/garden` for the open note only), `/concepts`, `/related` (the notes
closest to the open note), `/history`, `/review`, `/undo`, `/undo-all`, `/new`, `/prompts`, `/chats` and `/help`. These ask the chat model
and are as slow as a reply: `/reformat`, `/summarize`, `/edit` (quicker, when the passage is short), `/daily`, `/quiz` and `/gists` (which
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
restart Obsidian. So is what you typed and did not send yet: it stands in the message box again, with
the messages that were still waiting for a reply to end, and with the question that was being answered
when you quit. (Pictures you put there are in your vault,
but have to be added to the message again.)

**Past chats.** **New chat** puts the chat you leave into a list, which the button with the clock
opens (also `/chats` and the command *Open a past chat*). It has the newest first, with the first
thing you asked as the title, and a filter that looks at what you asked in the whole chat. Opening
one shows it as it was, with its cards and Undo buttons, and your next message goes on with it; the
chat that was on screen joins the list. While a reply is being written no other chat is opened. A chat
without a message of yours (only `/help` or `/find`) is not kept. The last 100 are kept; *Settings →
Past chats to keep* offers none, 20, 100 or 500. Each can be deleted from the list, or all at once,
after a second click. They are files in the plugin's folder in your vault, so whatever syncs or
backs up that folder has them too.

**A long chat.** When a chat outgrows what the model can read at once (*Settings → Context window*),
the model no longer gets its beginning. You keep it: it stays on screen, in the saved chat, in **Copy
conversation** and in the list of past chats. A thin line in the chat, *The model no longer reads what
is above this line*, shows from where on it does (you see it as well after you have excluded a folder:
nothing from before is sent to the model then). To ask about something above the line, name it again
or start a new chat with the note. Only when the part above the line comes to more than about a million
characters is it cut: first the text of the notes that were attached and read, which are still in your
vault, and after that the oldest questions with their answers.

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
the passage around your words, as text: links by their name, without the marks for bold or code).
A click on a card opens the note at that heading; Ctrl/Cmd+click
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
key) and has embedded the notes that came into view. Only notes created since in an index that was complete, and notes
that cannot be indexed at all (see below), are allowed for: while they are no
more than about one note in twenty, the search stays by meaning, and one of these notes is shown
beside what it found when its words speak for it (see below). By meaning there is always a nearest passage, so `/find` shows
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
stores the vectors in the plugin's folder (`index-shards/`, see [Large vaults](benchmarks.md#large-vaults)).
The index updates incrementally when you change notes. A passage is ranked by meaning and by
the question's words together. A word is found in the singular and the plural (*box*, *boxes*), and
one with a hyphen by its parts too (*robot* finds *chess-robot*); where a note has the whole word, those
with only a part of it are left out. Chinese, Japanese, Korean and Thai do not show by spaces where a
word begins and ends, so there the search goes by characters that stand side by side: *锂电池* finds
every sentence that has it, and *猫* alone finds *黒猫*. With another embedding model the
stored vectors say nothing: until the index is built again (`/index`, or the button in the settings)
the search goes by words alone, and the settings say so. The same model written another way
(`nomic-embed-text` and `nomic-embed-text:latest`) is no other one.

Building the index again can take hours without a graphics card, so the one there is is not given up
lightly. The model server is first asked for the vector of one word; when it does not answer, or does
not have the model, the index stays as it is and *Settings → Index* says what is wrong. The saved
index is replaced only once a first note is embedded; a note without text (an empty one, or one with
nothing but properties or a heading) does not count as one. Set the earlier model again before that, and
the saved index is used again. Notes you exclude or delete meanwhile, or did while Obsidian was
closed, are taken out of it. A part of it that is damaged is emptied, and the notes that were in it are
embedded again.

A note that cannot be read (another program holds it, or it is in a cloud and not on this
computer), or that the model server refuses, is left out, and the others are indexed without it.
*Settings → Index* names such notes and says why; they are tried again when they change, when
Obsidian starts and with *Update*. A text that is only too long for the server is indexed by its
beginning, and its words are found to the end. Search by meaning goes on while at most one note in
twenty is left out; with more, notes are found by their words.

A note the server refused, or a new one that is not indexed yet, cannot be ranked by meaning. When a
search goes by words, it is found like any other (while more than a hundred changed notes wait to be
indexed, they are searched only when nothing else matches). When a search goes by meaning (`/find`
with a close match, the search before the first reply, the agent's searches), it is shown beside the
others only if one of its passages has every word of the question, or a word that no indexed note
has, or more words of the question than any indexed passage found, and at least two, or when it is of a day
the question names. Words like *can* and *you* do not count for the second and the third. Such passages take at
most half of the places (rounded up). One with every word of the question stands right after the
passages at the front that have every word too. A few words in common can be a coincidence, so one without
every word stands behind the passage that matches best, or first when that passage is no close match itself and
not of a day the question names (this is measured for `nomic-embed-text` only; with another embedding model it
always stands behind). While more than a hundred changed notes wait to be indexed, no such note is shown beside
passages found by meaning.

A note that cannot be read is not found by its words either. It is not tried again with each search, but
when it changes, when Obsidian starts, with *Update*, and when you open it with *Related notes* beside
it. A search also has it tried again when the last try was five minutes ago or more, and goes on after a
moment if that takes longer; once the note can be read, the searches after that find it, and it is indexed.
Without an index it is tried again a minute later at the earliest. While the index holds your vault, a
search does not wait for a changed note that comes slowly (out of a cloud) either: it goes on after a
moment, and later searches find the note once it is there.

**The search index on each device.** While it is used, the whole index is in memory: tens to
hundreds of megabytes, depending on your vault. *Settings → Use the search index on this device* is
on for a computer and off for a phone or tablet, and a sync does not carry this choice to your other
devices. Where it is off, the index is neither read nor changed, and notes are found by their words.
On a phone or tablet scheduled jobs then do not run either. Switched on later, there or with
*Semantic search*, the saved index is read, and only notes that changed since are embedded.

**Settings on several computers.** When a sync brings settings that were changed elsewhere, they are
used at once, without a restart. A settings file that cannot be read (a sync that broke off) is kept
beside the new one as `data-unreadable.json` (a second one as `data-unreadable-2.json`), and a notice says
so. The folders you had excluded were in it: check *Excluded folders* then. One that another program only holds
is read again; as long as it cannot be, the plugin does not start, because it could not tell which folders are private, and a
notice says so. When a scheduled job last ran is taken from the computer where it ran later.

## Languages

The agent answers in the language you write in; *Settings → Answer language* fixes one instead
(`Deutsch`, `Español`, `日本語`, …). Notes are quoted as written, and can be
in any language, also in one that writes no spaces between words. A question is recognised by its
question mark in every script (`?`, `？`, `؟`, the Greek `;`); without one, only by an English
question word at its start. The interface is in English.
The chat, the settings, the command names and the approval, report and setup dialogs read their
strings from one dictionary ([`src/i18n.ts`](../src/i18n.ts)) with English as the fallback, so a
translation is one more dictionary of the same keys: pull requests welcome. Not yet moved there:
most pop-up notices and the older dialogs (quiz, concept links, change history, daily notes), which
stay English until they are.

## Accessibility and mobile

- **Keyboard.** Everything in the chat is reachable with Tab and has a visible focus ring. In the
  diff dialog Enter approves (with a warning over the diff only once *Approve* has the focus), Esc rejects, Ctrl/Cmd+Shift+A asks about approving all in this chat, and the diff itself is
  focusable and scrolls with the arrow keys. The boxes for the parts of a change are reached with
  Tab and Shift+Tab, Space unticks one, and Enter approves from there what is ticked. `@` and `/` open pickers driven by the arrow keys
  and Enter.
- **Screen readers.** Icon buttons, the model picker, the message box and the diff have labels;
  the box of a part of a change is read with the number of its lines and the beginning of its text;
  the conversation is a live region, so new messages are announced; a reply that is being written
  is kept out of it and announced once, when it is finished, instead of with every word; errors
  are alerts; the setup checklist reads each step with its state.
- **Mobile.** The plugin is not desktop-only, but a phone cannot run the model: a computer in your
  network does, once you have let Ollama there listen to the network and set the computer's address
  as the server URL
  ([Ollama from a different machine or on mobile](models.md#ollama-from-a-different-machine-or-on-mobile)
  has the steps, and says who can use the server then). Buttons are sized for touch. On an iPhone
  or iPad a reply comes in one piece, and the setup checklist cannot download models, until Ollama is
  told to accept requests from there; the same page says how. Voice input needs Lecture Companion,
  which is desktop-only, and scanned-PDF reading uses the desktop PDF viewer. A phone or tablet
  finds notes by their words, and runs no scheduled job, until you switch on *Use the search index
  on this device* there.

This was reviewed in the code and covered by the end-to-end tests for the dialogs' structure; it
was not checked with a screen reader or on a phone for this release. If something is unreachable
or unlabelled, that is a bug: please report it.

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
length); the vault's path (shown as `<vault>`) with the name of a note after it (`<vault>/*.md`), and your home folder (`~`); note contents and
chat text, unless you tick *Include the last chat*, which adds the questions, the answers and
the names and sizes of the tool calls. The log is kept in memory only (200 lines) and is gone
when Obsidian closes.

## Feedback

After the fifth answered message the chat asks one question, once: how is it working for you.
The buttons open a prefilled issue on GitHub in your browser (or the problem report, for *It has problems*); *Don't ask again* dismisses it for good.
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
