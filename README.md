# Local Vault Agent

**Chat with your notes, and get your vault tidied, by an AI model that runs on your own computer.**
It finds the passages, answers with links to them, and changes a note only after you approved the
diff. No account, no API key, no telemetry.

![A question about the vault: the passages appear at once, then the answer with links to its sources](https://raw.githubusercontent.com/TonyPeonio/obsidian-local-vault-agent/main/docs/images/demo.gif)

<sub>The plugin's own panel over a generated example vault. The answer was written by `qwen3.5:9b` on
an RTX 5070 in the plugin's benchmark and is replayed at the speed it was written
([how](https://github.com/TonyPeonio/obsidian-local-vault-agent/blob/main/docs/development.md)).</sub>

## Start in three steps

1. In Obsidian, open *Settings → Community plugins*, search for **Local Vault Agent**, install and
   enable it.
2. Install [Ollama](https://ollama.com), a free program that runs AI models on your computer, and
   start it. Already using LM Studio, Jan or llama.cpp? Start its server; the plugin finds it.
3. Click the robot icon. The setup checklist picks the model that fits your graphics card, and one
   button does the rest. *Try it on sample notes* makes a small folder to play with first, if you
   would rather not start with your own notes.

![The setup checklist: the model for this machine, and one button that sets up everything](https://raw.githubusercontent.com/TonyPeonio/obsidian-local-vault-agent/main/docs/images/setup.png)

| Your computer | Model | Download |
|---|---|---:|
| Graphics card with 24 GB | `qwen3.5:35b-a3b` | 22 GB |
| 12 or 16 GB | `qwen3.5:9b` | 6.6 GB |
| 8 GB | `qwen3.5:4b` | 3.3 GB |
| Laptop without a graphics card of its own | `qwen3.5:4b` | 3.3 GB |

Search by meaning needs another 274 MB. On a laptop without a graphics card it works but takes
patience: with the 9B model, one such laptop took close to a minute before the first answer began,
about a second for the ones after it, and wrote 6.5 tokens (some five words) a second. More, also about Macs:
[Models and servers](https://github.com/TonyPeonio/obsidian-local-vault-agent/blob/main/docs/models.md).

## What you can do with it

- **Ask.** *"What did I decide about the power supply, and when?"* The passages are on screen before
  the model has read them, and the answer links the notes it came from.
- **Compile.** *"Collect everything I know about X into a new note and cite the sources."*
- **Edit.** Reformat a note, change a selected passage by telling it how, or clean up forty notes in
  one go.
- **Tidy.** Broken links, unlinked mentions, duplicates, orphans and full inboxes, with buttons that
  fix them.
- **See what is related while you write.** A panel in the sidebar lists the notes closest to the one
  you have open, by meaning or by the words they share, and links one with a click.
- **Study.** *"Quiz me on CSCI 470 since October 1."* Each answer is graded against the paragraph it
  came from.
- **Keep what is good.** One button saves an answer as a note of its own, with its links, and past
  chats stay in a list where you can open them again and go on.
- **Write a prompt once.** Each note in a folder of yours becomes a command, `/translate German` for
  one, with its own hotkey if you like.
- **Read pictures and PDFs** in your notes, and work through your daily notes at night, for you to
  review in the morning.

Every change is shown first, stays in a history, and can be undone later, even after you have
edited the note further:

![A diff that waits for approval: one line of a daily note gets a link](https://raw.githubusercontent.com/TonyPeonio/obsidian-local-vault-agent/main/docs/images/diff.png)

## Not ready to download a model? Start without one

These work as soon as the plugin is on, because no AI is involved:

| Type in the chat | What you get |
|---|---|
| `/garden` | The whole vault checked: broken links, notes mentioned but not linked, exact duplicates, orphans, stubs, with a button for each thing that can be fixed |
| `/check` | The same for the note you have open |
| `/find gantry supply` | The passages of your notes that match, as cards that open the note at the heading |
| `/related` | Up to five notes close to the open one, each with the reason, and a button that links them |
| *Show related notes beside the open note* (a command) | The same idea as a panel in the sidebar that follows you from note to note |

<img src="https://raw.githubusercontent.com/TonyPeonio/obsidian-local-vault-agent/main/docs/images/garden.png" width="420" alt="The end of a vault report, with buttons that process the inboxes, link six mentions and suggest links for orphans">

## Private, and you can check it

The plugin talks to the model server you set, which by default is your own computer, and to nothing
outside it. While the setup checklist finds no server, it also looks for the other common ones on
this computer. There is no account and no telemetry; the code is open (MIT), and releases are built
by GitHub Actions with provenance attestations. Folders you exclude are never read. The details:
[Privacy and network use](https://github.com/TonyPeonio/obsidian-local-vault-agent/blob/main/docs/privacy.md).

## How good is it?

Measured, with the result files in the repository: version 0.9.0 passed 189 of 190 checks (median
of repeated runs) with `qwen3.5:9b`, and as many with `qwen3.5:4b`, in 30 tasks on a generated vault
of 336 notes. Later versions were not run through it again. A small local model still gets things
wrong, which is why answers link their sources and every change waits for you. What failed, and
what the benchmark does not show:
[Benchmarks](https://github.com/TonyPeonio/obsidian-local-vault-agent/blob/main/docs/benchmarks.md).

## Is it the right plugin for you?

As fairly as I can put it (November 2026; these plugins move fast, so check their own pages):

| | Local Vault Agent | [Copilot](https://github.com/logancyang/obsidian-copilot) | [Smart Connections](https://github.com/brianpetro/obsidian-smart-connections) | [Text Generator](https://github.com/nhaouari/obsidian-textgenerator-plugin) |
|---|---|---|---|---|
| Main idea | An agent that searches, reads and edits the vault | Chat with your vault and with many model providers | Related notes by meaning, plus a chat | Text from prompts and templates |
| Models | Local servers | Cloud providers and local ones | Local embeddings by default; chat through providers you configure | Many providers, cloud and local |
| Edits to notes | Any note, always through a diff you approve, with history and undo | Mostly inserts into the open note; agentic features are part of its paid tier | Not its focus | Writes generated text where you ask |
| Community | One author, a small user base | Large, with far more integrations | Large | Mature template ecosystem |

If you want the strongest models and do not mind your notes going to a cloud service, Copilot with a
frontier model will answer harder questions than a 9B model on your graphics card. Related notes
beside you while you write are what Smart Connections is made for, down to single paragraphs; here
they are one panel among other things. This one is for people who want an assistant that *works on*
the vault without anything leaving the machine.

## Documentation

- [Guide](https://github.com/TonyPeonio/obsidian-local-vault-agent/blob/main/docs/guide.md): every
  command, how it works, languages, accessibility, phones, the beta channel
- [Models and servers](https://github.com/TonyPeonio/obsidian-local-vault-agent/blob/main/docs/models.md):
  what to download, LM Studio, Jan, llama.cpp and vLLM, a server on another machine
- [Settings](https://github.com/TonyPeonio/obsidian-local-vault-agent/blob/main/docs/settings.md),
  and what to do when it is slow
- [Benchmarks and large vaults](https://github.com/TonyPeonio/obsidian-local-vault-agent/blob/main/docs/benchmarks.md),
  up to 50,000 notes
- [API for other plugins](https://github.com/TonyPeonio/obsidian-local-vault-agent/blob/main/docs/api.md)
  and [Development](https://github.com/TonyPeonio/obsidian-local-vault-agent/blob/main/docs/development.md)

## Help and feedback

Something does not work? Run the command **Report a problem**: it writes the GitHub issue for you,
leaves out note text and keys, and sends nothing until you do. Questions and ideas are welcome in
the [discussions](https://github.com/TonyPeonio/obsidian-local-vault-agent/discussions). If it is
useful to you, a star on GitHub helps others find it.

Local Vault Agent is one of the local-first Companion plugins by
[Tony Peonio](https://github.com/TonyPeonio). With Lecture Companion installed it also answers from
your lecture recordings and plays them from the time it names. MIT licensed.
