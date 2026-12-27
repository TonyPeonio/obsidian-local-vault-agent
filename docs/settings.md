# Settings

## Settings worth knowing

- **Chat model** — the model that reads and answers. Which one fits your computer, and how to get it, is in
  [Models](models.md).
- **Context window (num_ctx)** — default 32768, and leave it there on a 12 GB card. (The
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
  says so after a turn, with what would help: a smaller window than the one in use, or
  `qwen3.5:4b` when a larger model is chosen); thinking is on (off
  by default since 0.5.0, as fast and as accurate on the benchmark); the gist pass is running
  (off by default since 0.5.3; it is the chat model once per note); or Ollama was started with
  another app's model still loaded. On a 12 GB RTX 5070 one run of the 30-scenario benchmark
  took three to five minutes with the defaults (186 to 295 s in the five closing runs, three
  of them while the machine was short of memory; 183 to 267 s in five runs of slightly
  earlier code on a quiet machine, see [Benchmarks](benchmarks.md)), and a plain question about
  the notes took one to seven seconds in the closing runs.
- **Without any graphics card that Ollama can use** — the processor reads, and that takes minutes.
  On GitHub's machines without one, with `qwen3.5:4b`, the first words of a first question came
  after 4 to 7 minutes when the whole assistant answered, and after 21 to 34 seconds as a quick
  answer (see [Benchmarks](benchmarks.md)). Summaries, lists and changes always need the whole
  assistant. So on such a computer the setup checklist says this when everything is there, a line
  under two of the first questions in the empty chat does, and until the plugin has measured how
  fast the model reads it assumes 40 tokens a second, the speed of that test, for the time it names
  under the message box.
- **On a laptop without a discrete GPU** — measured on a Ryzen 7940HS with its integrated Radeon
  780M: `qwen3.5:9b` reads a prompt at about 170 tokens a second and writes about 6.5. The system
  prompt, outline and tool list are about 8,000 tokens, so the first message after the model loads
  spends close to a minute reading before it writes anything; after that Ollama reuses what it has
  read and a new message starts in about a second, as long as the model stays loaded. So set **Keep
  model loaded** well above the pauses between your messages (30m): an integrated GPU draws nothing
  for a loaded, idle model, while every unload costs that minute again. Writing speed is the floor;
  only a smaller model or a discrete GPU moves it. When Ollama uses no graphics card at all, the
  plugin says so once, after the first reply, and names *Test connection and speed*: on a slow
  machine its result offers [Set up for a slow machine](guide.md#how-it-works). A smaller window
  is not advised as a way onto the card then, because there is none. When the computer does have a
  card of its own that Ollama did not use, the notice says that instead: usually the card's driver
  or Ollama is too old.
- **Ollama may leave an integrated GPU out.** Newer versions do, and write *dropping integrated
  GPU* into their log; the processor then does the work. Setting the environment variable
  `OLLAMA_IGPU_ENABLE=1` and starting Ollama again brings the chip back. The figures above were
  measured with the chip in use; how much slower it is without was not measured.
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
  shows them as cards while the model reads (see *Found in your notes* in the [guide](guide.md#how-it-works)). With the
  semantic index they are ranked by meaning and words; with *Semantic search* off, or while
  the index is still being built, they are found by the words of the question alone, over the
  whole vault (until 0.11.0 the model started without passages then), and the model is told so.
  A question is recognised by its question mark, also `？` and `؟`, or by an English question word at
  its start. A question asked right after `/help` or after the answer to a mistyped command is still the
  first question. Requests to change notes, questions about the vault's structure,
  messages with a `[[note]]` attached, questions about the note that is open (*this note*; it is
  attached instead), messages of more than one line, follow-ups that lean
  on the conversation and, with Lecture Companion installed, questions about what was said
  in a lecture or meeting go to the model as before. A question about open tasks ("which
  action items are still open?") gets a search for every unchecked box instead.
- **Quick answers on a slow computer** — on by default, and it does nothing on a fast one. Before
  its first word the model reads the plugin's instructions, the descriptions of its tools and the
  outline of your vault: some 10,000 tokens, of which your question and the passages found for it
  are less than a tenth. Where that takes long, a question is answered from the passages alone, or
  from the note attached to it. When they do not hold the answer the model says so and is asked again
  with everything, and **Look further** under the answer does the same. See *Quick answers* in the
  [guide](guide.md#how-it-works).
- **Vault outline** — *Full* by default: the list of your notes in the system prompt gets 12% of
  the context window (18% with gists). *Short* gets half of that, so in a larger vault it shows
  fewer headings, or bare note names, or only the folders with their number of notes, and the
  model calls `list_notes` when it needs a folder. Less to read at the start of a conversation
  on a slow machine; what it costs in answers was not benchmarked. *Set up for a slow machine*
  (see [Test connection and speed](guide.md#how-it-works)) sets it together with the context window and
  the passages.
- **Vault suggestions: check …** — seven toggles under *Agent*, all on by default: moved
  links, links to notes that do not exist, daily inboxes, unlinked mentions, duplicates, orphans,
  stubs. One that is off is left out of `/garden`, and each report says so. The same as saying
  "I don't care about orphans" in the chat.
- **Past chats to keep** — 100. How many of the chats you left with **New chat** stay in the list of
  past chats; the oldest beyond that are deleted when you leave the next one. *None* deletes a chat
  when you start a new one, as every version before 0.16.0 did, and the first time also those kept
  until then.
- **Get the model ready while you type** — on by default. Focusing the chat box loads the model
  and has it read its instructions and the vault outline, so the first message does not wait
  for that (a few seconds with a graphics card, minutes without one). It uses the GPU as soon as you
  click into the box, at most once in four minutes.
  Turn it off if you often open the chat without sending anything.
- **Folder of your prompts** — `Prompts` by default. Every note in it becomes a command of the chat
  and of the command palette ([Your own prompts](guide.md#usage)); *Make examples* writes four to
  begin with. Leave it empty to have none.
- **Conventions note** — `AGENT.md` by default; *Create / open* writes a starter you can edit,
  and the command *Draft the conventions note from this vault* fills in what can be counted
  (which folders hold what, how their notes are named and sectioned, properties and tags in
  use) between its own markers, leaving what you wrote alone.
- **Thinking mode** — Qwen3 / DeepSeek-R1 style reasoning, **off by default**. Measured at
  0.5.1 and not again since: `qwen3.5:9b` passed 112 checks in 444 s with thinking and 114 in
  202 s without (see the earlier versions under Benchmarks). The agent loop
  already gives the model a step at a time to reason about. "Auto" uses the model default;
  "On" forces it. **Show thinking in chat** only decides whether you see it.
- **Auto-approve edits** — off by default. Leave it off; use "Approve all in this chat" in the
  dialog when you trust a particular task. With either of them on, a change the model wants
  after a message that only asked a question still opens the diff dialog, with a line saying
  it was not asked for. So does one that would put something into a note that loads from
  another computer or that another plugin would run.
- **Keep going when the model asks for permission** — on by default. Turn it off if you prefer
  the model to stop and check in with you after each step.
- **Max tool calls per message** — default 60 (3 to 150). What it limits is the model's steps
  in one message; a step can hold up to eight tool calls. A clean-up across many notes needs
  two or three calls per note; raise it if the agent reports it ran out.
- **Max characters per tool result** — how much of a long note or a long list one step hands to the model; it asks
  for the rest when it needs it.
- **Daily notes inbox heading** and **Topic notes folder** — the section *Process my daily notes* reads, and where
  its compiled notes go.
- **Excluded folders** — folders the agent never searches, indexes or edits (templates, etc.).
  A command run on an open note in one of them (reformat, summarize, edit or ask about the
  selection, concept links) does nothing and shows a notice. Lectures recorded by Lecture
  Companion whose notes are in one of them are not listed or read out either.
  Exclude a folder later, and with the next question of every chat the model starts afresh: it gets
  nothing of what was said before, for that can hold text of the folder's notes. A thin line in the chat shows from
  where on the model reads. The chat on your screen and in its file stays as it is; delete the chat to be rid of
  it. A message that was still waiting to be sent goes back into the message box, and a quiz ends when the
  note of its question is in such a folder. What stands in the message box is sent when you send it, so look
  there for text of such a note. When you *move* a note into a folder that is excluded already, start a new
  chat: a chat that has read the note goes on with it. A chat from before 0.18.0 starts afresh as well if you
  have excluded more than *Templates*, once.
- **Extra instructions** — appended to the system prompt. Tell it about your vault's conventions.
- **Paragraph citations** — *Headings only* (default since 0.14.0; never writes), *Block ids*
  (exact paragraphs; an id a paragraph lacks is added on approval; the default until 0.13.0, kept by
  installs from then) or *Off*.
- **Vision model** — empty: the chat model when it can see; or e.g. `qwen2.5vl:7b`. *Check* says
  which model will read images.
- **Concept folders**, **Quiz questions** (5), **Quiz review folder** (`Quiz reviews`).
- **Scheduled jobs** — both off by default. **Nightly: process my daily notes** at the **Nightly time** (02:00);
  **Weekly digest** on the **Digest day** at the **Digest time** (Sunday 18:00), into the **Digest folder**
  (`Digests/`). Nothing is written before you saw it: **Waiting for review** counts the changes, with *Review now*.
- **Use Lecture Companion's Ollama settings** — shown when Lecture Companion is installed.
