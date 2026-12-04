/**
 * UI strings. English is complete; another language is a partial dictionary of the same keys
 * (missing keys fall back to English). The locale follows Obsidian's language setting. Model
 * prompts are not here on purpose: they are tuned and benchmarked in English, and the answer
 * language is a separate setting (see `answerLanguageLine`).
 */

const en = {
	// Settings: headings
	"set.h.server": "Model server",
	"set.h.search": "Search",
	"set.h.agent": "Agent",
	"set.h.study": "Study",
	"set.h.schedule": "Scheduled jobs",
	"set.h.help": "Help and feedback",

	// Settings: server
	"set.provider.name": "Provider",
	"set.provider.desc": "Ollama (the default, what the benchmark measures), or any server with an OpenAI-compatible API on your machine: LM Studio, llama.cpp server, Jan, vLLM.",
	"set.provider.ollama": "Ollama",
	"set.provider.openai": "OpenAI-compatible (LM Studio, llama.cpp, Jan, vLLM)",
	"set.url.name": "Ollama URL",
	"set.url.desc": "Where Ollama is listening. Use a LAN address on mobile.",
	"set.oaUrl.name": "Server URL",
	"set.oaUrl.desc": "Base URL of the OpenAI-compatible API, ending in /v1. LM Studio: http://localhost:1234/v1 · llama.cpp: http://localhost:8080/v1 · Jan: http://localhost:1337/v1 · vLLM: http://localhost:8000/v1.",
	"set.oaKey.name": "API key",
	"set.oaKey.desc": "Only if your local server asks for one. Stored in the plugin's settings, never sent anywhere but that server, and never included in a problem report.",
	"set.test.button": "Test connection and speed",
	"set.lc.name": "Use Lecture Companion's Ollama settings",
	"set.lc.desc": "Lecture Companion is installed and uses {url} with {model}. Copy them here so both plugins share one Ollama and one model in memory.",
	"set.model.name": "Chat model",
	"set.model.desc": "Must support tool calling. Recommended: qwen3.5:9b (12 GB GPUs), qwen3.5:4b (8 GB), qwen3.5:35b-a3b (24 GB).",
	"set.model.placeholder": "or type a model name",
	"set.ctx.name": "Context window (num_ctx)",
	"set.ctx.desc": "Tokens the model can see at once. 32768 is the default and the benchmark's setting; 16384 on an 8 GB card. Larger is not faster or more accurate: the conversation is capped at the 32k budget regardless, and the KV cache grows with the window. Ollama is told this size with every request; another server has the window its model was loaded with, and the agent works within the smaller of the two.",
	"set.ctx.server.smaller": "This server has {model} loaded with {n} tokens, less than the setting, so the agent works within {n}.",
	"set.ctx.server.enough": "This server has {model} loaded with {n} tokens; the agent works within the setting, {setting}.",
	"set.ctx.server.unknown": "This server does not say how large a window it has {model} loaded with, so the agent assumes the setting, {setting}: load the model with at least that much.",
	"set.temp.name": "Temperature",
	"set.temp.desc": "0.6 is the default. Lower looks more precise but near-greedy decoding makes small models repeat themselves; Qwen's own guidance is 0.6–0.7.",
	"set.think.name": "Thinking mode",
	"set.think.desc": "For models that support reasoning (Qwen3, DeepSeek-R1). 'Off' (the default) answered as accurately as thinking in the benchmark and two to three times faster. 'Auto' uses the model default.",
	"set.think.auto": "Auto",
	"set.think.on": "On",
	"set.think.off": "Off",
	"set.showThinking.name": "Show thinking in chat",
	"set.keepAlive.name": "Keep model loaded",
	"set.keepAlive.desc": "How long Ollama keeps the model in memory after a request (e.g. 10m, 1h, -1 for forever).",
	"set.vision.name": "Vision model",
	"set.vision.desc": "Reads images notes embed and scanned PDF pages (the read_image tool), e.g. qwen2.5vl:7b. Empty: the chat model, when it can see (qwen3.5 can). Without one the agent is simply not offered the tool.",
	"set.vision.placeholder": "(the chat model)",
	"set.vision.check": "Check",
	"set.lang.name": "Answer language",
	"set.lang.desc": "Empty: answer in the language of each question. Or name a language (e.g. Deutsch, Español, 日本語) to always answer in it.",
	"set.lang.placeholder": "(the question's language)",

	// Settings: search
	"set.semantic.name": "Semantic search",
	"set.semantic.desc": "Embed your notes with a local model so search understands meaning, not just keywords. Keyword search always works as a fallback.",
	"set.embed.name": "Embedding model",
	"set.embed.desc": "Changing this rebuilds the index. nomic-embed-text is small and good.",
	"set.index.name": "Index",
	"set.index.building": "Indexing… {done} notes done, {pending} pending",
	"set.index.error": "Error: {error}",
	"set.index.ready": "{notes} notes indexed ({chunks} chunks)",
	"set.index.update": "Update",
	"set.index.rebuild": "Rebuild",
	"set.excluded.name": "Excluded folders",
	"set.excluded.desc": "One folder per line. These are never searched, indexed or edited by the agent.",
	"set.gists.name": "Note gists",
	"set.gists.desc": "Write a one-sentence gist of every note with the chat model (in the background, paused while you chat) for the vault outline the agent sees. Off by default: the benchmark scored the same without it, and on a modest GPU it is an hour for a large vault.",
	"set.gists.rebuild": "Rebuild",

	// Settings: agent
	"set.autoApprove.name": "Auto-approve edits",
	"set.autoApprove.desc": "Skip the diff approval dialog and let the agent write to notes directly. Not recommended; you can also choose 'Approve all in this chat' in the diff dialog, which the chat shows while it is on.",
	"set.gardenLearning.name": "Learn from how I handle vault suggestions",
	"set.gardenLearning.desc": "/garden remembers, on this device only: a suggestion whose diff you turn down with Reject is not made again (closing the dialog is not remembered); links you repoint (through it or by hand) teach it where a renamed folder's notes went; and the sections you act on come first. Each report says what it applied, and every change is still a diff you approve. Forget clears all of it.",
	"set.gardenLearning.forget": "Forget",
	"set.gardenCheck.moved.name": "Vault suggestions: check moved links",
	"set.gardenCheck.moved.desc": "A broken link whose note or file is somewhere else in the vault now, so it can be repointed. Off: /garden leaves these out, and each report says that it did.",
	"set.gardenCheck.ghost.name": "Vault suggestions: check links to notes that do not exist",
	"set.gardenCheck.ghost.desc": "A broken link with no note or file to point it at (a \"ghost link\"), such as a link to a note you have not written yet. Turn this off if you keep such links on purpose.",
	"set.gardenCheck.inboxes.name": "Vault suggestions: check daily inboxes",
	"set.gardenCheck.inboxes.desc": "Capture sections of daily notes that grew past a line or two.",
	"set.gardenCheck.mentions.name": "Vault suggestions: check unlinked mentions",
	"set.gardenCheck.mentions.desc": "A note's name written in another note that does not link to it.",
	"set.gardenCheck.duplicates.name": "Vault suggestions: check duplicates",
	"set.gardenCheck.duplicates.desc": "The same text in two notes: identical copies, and with semantic search also notes that mostly repeat another.",
	"set.gardenCheck.orphans.name": "Vault suggestions: check orphans",
	"set.gardenCheck.orphans.desc": "Notes with no links in or out. Turn this off if you do not mind having them.",
	"set.gardenCheck.stubs.name": "Vault suggestions: check stubs",
	"set.gardenCheck.stubs.desc": "Notes with almost no content.",
	"set.preSearch.name": "Search before the first reply",
	"set.preSearch.desc": "For a question, the plugin searches your notes itself and gives the model the passages with your message, so it answers in one step and never from memory. Requests to change notes, questions about the vault's structure and messages with a [[note]] attached are left to the model as before. The passages are shown in the chat as soon as they are found. Without the embedding index, or while it is still being built, the search goes by the words of your question alone.",
	"set.passages.name": "Passages from that search",
	"set.passages.desc": "How many passages the search before the first reply gives the model. 4 is the default; the set-up for a slow machine makes it 3. Fewer is less for the model to read, and less for it to answer from.",
	"set.outline.name": "Vault outline",
	"set.outline.desc": "The list of your notes the model reads at the start of every conversation. Full is the default. Short gets half the room: in a larger vault it shows fewer headings, or only the folders with their number of notes, and the model lists a folder when it needs one. Less to read on a slow machine; not benchmarked.",
	"set.outline.full": "Full",
	"set.outline.short": "Short",
	"set.warmUp.name": "Get the model ready while you type",
	"set.warmUp.desc": "When you click into the chat box, the model is loaded and reads its instructions and your vault outline, so your first message does not wait for that (most of a minute without a dedicated graphics card, a few seconds with one). It uses the GPU as soon as you focus the box; turn it off if you often open the chat without sending anything.",
	"set.autoContinue.name": "Keep going when the model asks for permission",
	"set.autoContinue.desc": "Small models like to stop with 'Would you like me to proceed?'. When on, the agent answers yes for you (up to three times per message) so multi-note tasks run to the end. Every write still goes through approval. When your message only asked a question, it never says yes to a change: the model is told to finish the answer, and its offer is left for you to accept.",
	"set.maxIter.name": "Max tool calls per message",
	"set.maxIter.desc": "Stops runaway loops. Multi-note clean-ups need 2–3 calls per note, so keep this generous.",
	"set.maxChars.name": "Max characters per tool result",
	"set.maxChars.desc": "Longer notes are paged. Lower this for small context windows.",
	"set.conventions.name": "Conventions note",
	"set.conventions.desc": "A note in your vault that is given to the agent on every message, like a CLAUDE.md: folder meanings, naming rules, things to never touch.",
	"set.conventions.button": "Create / open",
	"cmd.conventions": "Draft the conventions note from this vault",
	"notice.conventions.same": "The conventions note already describes the vault as it is.",
	"set.inbox.name": "Daily notes inbox heading",
	"set.inbox.desc": "For 'Process my daily notes': the section of each daily note where loose captures land, without the #.",
	"set.topics.name": "Topic notes folder",
	"set.topics.desc": "For 'Process my daily notes': where compiled topic notes are created. Empty means the vault root.",
	"set.citations.name": "Paragraph citations",
	"set.citations.desc": "Answers end with links to the exact paragraphs they used. 'Block ids' links by ^id; a paragraph without one gets an id added, shown as one diff per note for you to approve (rejecting falls back to the heading). 'Headings' never writes.",
	"set.citations.blocks": "Block ids (added on approval)",
	"set.citations.headings": "Headings only (no writes)",
	"set.citations.off": "Off",
	"set.extra.name": "Extra instructions",
	"set.extra.desc": "Appended to the system prompt. Tell the agent about your vault's conventions, preferred tone, note templates, etc.",

	// Settings: study
	"set.concepts.name": "Concept folders",
	"set.concepts.desc": "For 'Suggest concept links': folders whose notes are concept or topic notes, one per line. Notes tagged #concept or #topic, or with type: concept, count too.",
	"set.quizN.name": "Quiz questions",
	"set.quizN.desc": "How many questions 'Quiz me' asks by default.",
	"set.quizFolder.name": "Quiz review folder",
	"set.quizFolder.desc": "Missed questions go to 'Quiz review - <topic>' here, after you approve the diff.",
	"set.lcStatus.name": "Lecture Companion",
	"set.lcStatus.on": "Installed: the agent lists lectures and reads timestamped transcripts from it directly, quizzes draw on its courses, and the chat has a mic button that transcribes through its whisper server.",
	"set.lcStatus.off": "Not installed. With Lecture Companion the agent reads lectures and transcripts as structured data, quizzes know your courses, and the chat gets voice input.",

	// Settings: schedule
	"set.schedule.about": "Obsidian has no background service, so a job runs when Obsidian is open at or after its time. A job never writes: what it would change waits until you review it (a notice when you are back, and a badge in the status bar), as ordinary diffs.",
	"set.nightly.name": "Nightly: process my daily notes",
	"set.nightly.desc": "Compiles the last two days' daily inboxes into topic notes, as the command does, and queues the changes for your review.",
	"set.nightlyTime.name": "Nightly time",
	"set.nightlyTime.desc": "When the nightly job runs (local time).",
	"set.digest.name": "Weekly digest",
	"set.digest.desc": "A note summarising the notes you created or changed that week, with links, queued for your review.",
	"set.digestDay.name": "Digest day",
	"set.digestTime.name": "Digest time",
	"set.digestTime.desc": "When on that day the digest is written (local time).",
	"set.digestFolder.name": "Digest folder",
	"set.pending.name": "Waiting for review",
	"set.pending.some": "{n} change(s) from scheduled jobs.",
	"set.pending.none": "Nothing waiting.",
	"set.pending.button": "Review now",
	"day.0": "Sunday",
	"day.1": "Monday",
	"day.2": "Tuesday",
	"day.3": "Wednesday",
	"day.4": "Thursday",
	"day.5": "Friday",
	"day.6": "Saturday",

	// Settings: help
	"set.setup.name": "Setup checklist",
	"set.setup.desc": "Checks the model server, the chat and embedding models and the index, with a button to fix each.",
	"set.setup.button": "Open the checklist",
	"set.sample.name": "Try it on sample notes",
	"set.sample.desc": "Creates a small folder of sample notes and opens the chat with three questions to ask about them.",
	"set.sample.button": "Create sample notes",
	"set.report.name": "Report a problem",
	"set.report.desc": "Prepares a GitHub issue with your versions, settings (no keys, no paths, no notes) and recent errors. You review it; nothing is sent automatically.",
	"set.report.button": "Report a problem",

	// Commands
	"cmd.openChat": "Open chat",
	"cmd.askSelection": "Ask about the selected text",
	"cmd.reformat": "Reformat the current note",
	"cmd.summarize": "Summarize the current note",
	"cmd.editSelection": "Edit the selected text with an instruction",
	"cmd.daily": "Process my daily notes (compile inboxes into topic notes)",
	"cmd.garden": "Suggest vault improvements (report in the chat)",
	"cmd.gardenForget": "Forget what Vault suggestions learned from my choices",
	"cmd.check": "Check this note",

	// Right-click menus (file explorer and editor)
	"menu.ask": "Ask about this note",
	"menu.check": "Check this note",
	"menu.summarize": "Summarize this note",
	"menu.checkFolder": "Check this folder",
	"menu.askSelection": "Ask about the selection",
	"menu.editSelection": "Edit the selection with an instruction",
	"cmd.undoLast": "Undo the agent's last change",
	"cmd.undoTurn": "Undo every change from the agent's last message",
	"cmd.history": "Show change history (undo any approved change)",
	"cmd.quiz": "Quiz me on a topic or course",
	"cmd.concepts": "Suggest concept links for this note",
	"cmd.related": "Related notes for this note",
	"cmd.review": "Review changes from scheduled jobs",
	"cmd.runNightly": "Run the nightly daily-notes job now (changes wait for review)",
	"cmd.runDigest": "Write this week's digest now (waits for review)",
	"cmd.stopJob": "Stop the running scheduled job",
	"cmd.gists": "Rebuild note gists",
	"cmd.index": "Rebuild semantic index",
	"cmd.report": "Report a problem",
	"cmd.setup": "Setup checklist",
	"cmd.sample": "Try it on sample notes",
	"ribbon.open": "Open Local Vault Agent",

	// Chat view
	"view.title": "Local Vault Agent",
	"view.newChat": "New chat",
	"view.copyChat": "Copy conversation as markdown",
	"view.refreshModels": "Refresh model list",
	"view.modelSelect": "Chat model",
	"view.messages": "Conversation",
	"view.input.placeholder": "Ask about your notes… (@ to attach a note, / for commands, Shift+Enter for a new line)",
	"view.input.label": "Message",
	"view.send": "Send",
	"view.stop": "Stop",
	"view.mic": "Dictate (Lecture Companion transcribes it)",
	"view.mic.stop": "Stop and transcribe",
	"view.mic.busy": "Transcribing…",
	"view.welcome": "Ask questions about your notes, compile topics, or ask for edits across many notes. Every change is shown as a diff before it is written and can be undone.",
	"view.welcome.hint": "@ attaches a note to your message · / lists commands · Shift+Enter for a new line",
	"view.welcome.sample": "New here? Try it on sample notes",
	"view.welcome.setup": "Setup checklist",
	"view.chip.written": "What have I written about …?",
	"view.chip.compile": "Compile everything about … into a new note",
	"view.chip.cleanup": "Clean up every note that …",
	"view.chip.reformat": "Reformat the current note",
	"view.copy": "Copy",
	"view.insert": "Insert at cursor",
	"view.undo": "Undo",
	"view.undone": "Undone",
	"view.restored": "Restored from the previous session.",
	"view.queue.hint": "Queued: sent when this reply is finished. Stop clears the queue.",
	"view.queue.hint.job": "Queued: sent when {job} has finished.",
	"view.queue.takeBack": "Take back into the message box",
	"view.queue.images": "{n} image(s)",
	"view.image.remove": "Leave {name} out of this message (the file stays in the vault)",
	"view.image.question": "What is in the attached image?",
	"view.image.question.many": "What is in the attached images?",
	"view.phase.image": "Reading image {n} of {total}…",
	"view.jump": "Jump to latest",
	"view.jump.new": "Jump to latest: there is new text below",
	"view.tool.failed": "failed",
	"view.tool.stopped": "stopped",
	"view.stopped": "Stopped.",
	// Passages the plugin found itself: before the model's reply, and for /find
	"found.title": "Found in your notes",
	"found.kind.meaning": "by meaning and words",
	"found.kind.words": "by words only",
	"found.kind.meaning.hint": "Ranked by what the passages mean and by the words they share with your message.",
	"found.kind.words.hint": "Matched by their words alone: semantic search is off, its index is still being built, or it was not asked because the model is busy.",
	"found.enough": "That's enough",
	"found.enough.hint": "Stops the answer that is being written. The passages stay.",
	"found.gone": "That note is no longer there.",
	"find.usage": "Type the words to look for after `/find`, for example `/find gantry voltage`. It shows the matching passages of your notes at once, without the model.",
	"find.none": "Nothing in your notes matches “{words}”. Try other words, or fewer.",
	"find.found": "Found in your notes for “{words}” ({kind}): {links}",
	"find.failed": "The search of your notes failed: {error}",
	"find.allGone": "The notes this search found are no longer there.",
	"view.quiz.stoppedGrading": "Stopped before the answer was graded. The question is still open: answer again, or type stop to end the quiz.",
	"view.autoContinued": "The model asked whether to continue — answered yes automatically.",
	"view.questionContinued": "The model stopped before the answer was complete — told to finish answering and to change nothing, since you asked a question.",
	"view.groundingNudge": "The reply cited notes that do not exist — sent it back to search the vault first.",
	"view.report": "Report this problem",
	"view.partial": "{n} change(s) were applied before the turn ended. Each was approved on its own and is complete; you can take them all back.",
	"view.partial.undo": "Undo these changes",
	"view.approveAll.chat": "Approve all is on: changes in this chat are written without a diff.",
	"view.approveAll.setting": "Auto-approve edits is on in settings: every change is written without a diff.",
	"view.approveAll.off": "Turn off",
	"view.approveAll.offNote": "Approve all is off: the next change shows its diff first.",
	"view.status.keyword": "Keyword search only",
	"view.status.indexing": "Indexing… {done} notes ({pending} left)",
	"view.status.index": "Index: {notes} notes, {chunks} chunks",
	"view.status.indexError": "Index: {error}",
	"view.status.calls": "{calls} tool call(s)",
	"view.status.secs": "{secs} s",
	"view.phase.loading": "Loading the model…",
	"view.phase.reading": "Reading the prompt…",
	"view.phase.readingTokens": "Reading about {tokens} tokens…",
	"view.phase.thinking": "Thinking…",
	"view.phase.thinkingRate": "Thinking… about {rate} tokens/s",
	"view.phase.writing": "Writing…",
	"view.phase.writingRate": "Writing… about {rate} tokens/s",
	"view.phase.tools": "Working…",
	"view.stats.firstToken": "first words after {time}",
	"view.stats.rate": "{rate} tokens/s",
	"view.stats.rateAbout": "about {rate} tokens/s",
	"view.stats.prompt": "{tokens} prompt tokens",
	"view.stats.load": "model loaded in {time}",
	"view.status.context": "Context {used} / {total} ({pct}%)",

	// Scheduled jobs while they run
	"job.running": "{job} is running in the background.",
	"job.stopping": "Stopping: {job}…",
	"job.stop": "Stop",
	"job.stopped": "{job} was stopped. Nothing was queued; it runs again at its next time, or now from the command palette.",
	"job.failed": "{job} failed: {error}",
	"job.failedRetry": "{job} failed ({error}). It will be tried again in {minutes} minutes.",
	"job.failedGaveUp": "{job} failed {n} times in a row ({error}). It will run again at its next scheduled time; you can also run it from the command palette.",
	"job.excludedDaily": "{job} did not run: the daily notes folder is excluded (Settings → Local Vault Agent → Excluded folders). It will not be tried again before its next scheduled time.",
	"job.statusBar": "Scheduled job running",
	"job.statusBar.label": "{job} is running: click to stop it",

	// Approval dialog
	"approve.approve": "Approve",
	"approve.all": "Approve all in this chat…",
	"approve.allBatch": "Approve all remaining…",
	"approve.reject": "Reject",
	"approve.hint": "Enter approves · Esc rejects",
	"approve.hint.all": "Enter approves · Esc rejects · Ctrl/Cmd+Shift+A asks about approving all",
	"approve.confirm.chat": "Approve every further change in this chat without showing its diff? It stays on until you turn it off above the message box or start a new chat. Each change can still be undone.",
	"approve.confirm.batch": "Write the remaining changes of this batch without showing their diffs? Each change can still be undone from the change history.",
	"approve.confirm.yes": "Yes, approve all",
	"approve.confirm.back": "Back to the diff",
	"approve.diff": "Proposed change, line by line",

	// Report a problem
	"report.title": "Report a problem",
	"report.help": "This is what will go into the issue. Read it and edit anything you like; nothing is sent until you open it on GitHub yourself. Keys, tokens and your vault's paths are removed; note contents and chat text are left out unless you tick the box.",
	"report.what": "What happened?",
	"report.what.placeholder": "What did you do, what did you expect, what happened instead?",
	"report.chat": "Include the last chat (questions, answers and tool results; may contain note text)",
	"report.copy": "Copy",
	"report.open": "Open on GitHub",
	"report.copied": "Report copied to the clipboard.",
	"report.tooLong": "The report is long, so it was copied to the clipboard: paste it into the issue that just opened.",

	// Setup checklist
	"setup.title": "Setup checklist",
	"setup.help": "Everything the agent needs, checked live. Fix buttons only download models you choose; nothing else is installed.",
	"setup.server": "Model server reachable",
	"setup.chat": "A chat model that can call tools",
	"setup.embed": "Embedding model for semantic search",
	"setup.index": "Notes indexed",
	"setup.checking": "Checking…",
	"setup.recheck": "Check again",
	"setup.pull": "Download {model}",
	"setup.pulling": "Downloading {model}: {pct}",
	"setup.useModel": "Use {model}",
	"setup.buildIndex": "Build the index",
	"setup.openSettings": "Open settings",
	"setup.recommend": "Which model fits your machine?",
	"setup.rec.24": "24 GB GPU or more",
	"setup.rec.12": "12–16 GB GPU",
	"setup.rec.8": "8 GB GPU",
	"setup.rec.cpu": "Laptop or no discrete GPU",
	"setup.sample": "Try it on sample notes",
	"setup.done": "All set. Ask your notes anything.",
	"setup.speed": "Speed of this machine",
	"setup.slow": "Set up for a slow machine",
	"setup.slowBack": "Put it back",

	// Survey
	"survey.question": "Quick question: how is Local Vault Agent working for you?",
	"survey.great": "It works well",
	"survey.problems": "It has problems",
	"survey.notUseful": "Not useful for me",
	"survey.dismiss": "Don't ask again",
	"survey.thanks": "Thank you. The link opens GitHub; nothing was sent.",

	// Errors a turn ends on
	"error.contextTooSmall":
		"The server has {model} loaded with a context window of {have} tokens. The plugin's instructions and tool list need at least {need} to leave room for a conversation, so nothing was sent: the server would have dropped the start of the prompt, which is the instructions. Load the model with more. LM Studio: the context length slider when loading the model. llama.cpp: start llama-server with -c {suggest} or more.",

	// Notices (common)
	"notice.openNote": "Open a markdown note first.",
	"notice.selectText": "Select some text in a note first.",
	"notice.excludedNote": "This note is in an excluded folder (Settings → Local Vault Agent → Excluded folders), so nothing was done with it.",
	"notice.excludedDaily": "The daily notes folder is excluded (Settings → Local Vault Agent → Excluded folders), so nothing was done with the daily notes.",
	"notice.excludedFolder": "This folder is excluded (Settings → Local Vault Agent → Excluded folders), so nothing was done with it.",
	"notice.check.noNote": "Open a note first: Check this note looks at the note that is open.",
	"notice.check.notNote": "Only notes can be checked, and this file is not a note.",
	"notice.check.leftOut": "This note is left out of vault suggestions, so there is nothing to check.",
	"notice.check.emptyFolder": "There are no notes in this folder to check.",
	"notice.nothingUndo": "Nothing to undo.",
	"notice.wait": "Wait for the current reply to finish, or stop it, first.",
	"notice.image.noVision": "Pictures need a vision model. Set one under Settings → Local Vault Agent → Vision model (qwen3.5 can see, or use qwen2.5vl:7b).",
	"notice.image.not-image": "{name} is not a picture. PNG, JPEG and WebP images can be attached.",
	"notice.image.unsupported": "{name}: only PNG, JPEG and WebP images can be read.",
	"notice.image.too-large": "{name} is larger than 20 MB.",
	"notice.image.empty": "{name} is empty.",
	"notice.image.unnamed": "The file",
	"notice.image.tooMany": "At most {n} images go with one message.",
	"notice.image.saveFailed": "Could not save the image: {error}",
	"notice.queue.returned": "The reply failed, so the queued message was not sent. It is back in the message box.",
	"notice.turnDone": "Local Vault Agent: the reply is ready (it took {time}).",
	"notice.turnFailed": "Local Vault Agent: the reply failed after {time}.",
	"notice.jobRunning": "{job} is running in the background. Wait for it to finish, or stop it, first.",
	"notice.models.found": "Found {n} chat models.",
	"notice.models.found.one": "Found {n} chat model.",
	"notice.models.unreachable.ollama": "Could not reach Ollama: {error}",
	"notice.models.unreachable.server": "Could not reach the model server: {error}",
	"notice.insert.noNote": "Open a note in the editor first, or click into the one you mean.",
	"notice.insert.done": "Inserted at the cursor in {note}.",
	"notice.sampleCreated": "Created {n} sample notes in {folder}.",
	"notice.sampleExists": "The sample notes are already in {folder}.",
} as const;

export type I18nKey = keyof typeof en;
type Dictionary = Partial<Record<I18nKey, string>>;

/** Other languages: add a partial dictionary here; missing keys fall back to English. */
const LOCALES: Record<string, Dictionary> = { en };

let current: Dictionary = en;
let currentLocale = "en";

/** Picks the dictionary for a locale like "de" or "pt-BR" (falls back to the base language, then English). */
export function setLocale(locale: string | null | undefined): string {
	const l = (locale ?? "en").toLowerCase();
	const base = l.split(/[-_]/)[0];
	currentLocale = LOCALES[l] ? l : LOCALES[base] ? base : "en";
	current = LOCALES[currentLocale];
	return currentLocale;
}

export function locale(): string {
	return currentLocale;
}

/** The string for `key` with `{name}` placeholders filled in. */
export function t(key: I18nKey, vars: Record<string, string | number> = {}): string {
	const s = current[key] ?? en[key];
	return s.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m));
}

/** Whether `key` is a known string (for optional descriptions). */
export function hasKey(key: string): key is I18nKey {
	return key in en;
}

/** Every English key, for tests that check other dictionaries. */
export function englishKeys(): I18nKey[] {
	return Object.keys(en) as I18nKey[];
}

/** The system-prompt line for the answer language: the question's own language unless one is set. */
export function answerLanguageLine(language: string): string {
	const l = language.trim();
	return l
		? `Always write your answers in ${l}, whatever language the question or the notes are in (quotes from notes stay as written).`
		: "Answer in the language the user writes in (quotes from notes stay as written).";
}
