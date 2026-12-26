# The page in Obsidian's store

Obsidian copies the short description from `manifest.json` only once, when a plugin is accepted. After that the page
at [community.obsidian.md](https://community.obsidian.md/plugins/local-vault-agent) changes only by hand: sign in there,
open the plugin and choose *Edit listing*. The same goes for the *About* box of the repository on GitHub. So these texts
stand here, and a change of `manifest.json` or of what the plugin can do is copied over from here
(`tests/rules-docs.test.ts` holds the short one to the manifest).

## Short description

> Chat with your notes and tidy your vault with AI that runs on your own computer through Ollama, LM Studio, llama.cpp or Jan: answers link to their sources, and every edit is a diff you approve first.

## Long description

> Ask your notes a question and get an answer that links to the passages it came from, written by a model that runs on
> your own computer. No account, no API key, no telemetry.
>
> The agent can also change notes: compile one from many, tidy the open one, rewrite what you selected. A change is
> shown as a diff first, unless you switch that off, and can be undone later.
>
> A good part works before you have downloaded any model: a check of the whole vault for broken links, unlinked mentions,
> duplicates and orphans, with buttons that fix them; a search for passages; related notes beside the one you have open.
>
> Works with Ollama, LM Studio, llama.cpp, Jan and other servers that speak the same language. A checklist picks the model
> that fits your computer and sets it up.

## Topics of the repository

`obsidian-plugin` `obsidian` `obsidian-md` `ollama` `lm-studio` `llama-cpp` `local-llm` `local-first` `ai-agent` `rag` `note-taking` `privacy`

## Pictures

Up to five, 1200 × 800. `npm run pictures` draws four into `docs/images/store/`, in the order in which they should stand,
from the plugin's own code, beside those of the README.

## What the store finds out by itself

Its scan reads the code of the newest release, says "Risks", "Caution" or "Satisfactory" beside the install button, and
lists what it found under *Scorecard*. Folders with tests are left out only when they have a name it knows
(`tests/rules-docs.test.ts` says which). Before a release: open the plugin there, *Review branch*, *Run preview scan*.
