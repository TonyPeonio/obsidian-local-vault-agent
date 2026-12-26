import { chunkMarkdown } from "./chunker";
import { linkedNotes } from "./linked-notes";
import { EMPTY_PAGE, hasNoText, hasReadableText } from "./readable";
import { hasTerm, lexQueryTerms, lexTokens } from "./retrieval";
import { hasSigns, signsOf } from "./search";
import type { NoteInfo, VaultAccess } from "./types";

/**
 * Composer helpers: `[[note]]` mentions that attach a note's content to the message (like
 * file mentions in Claude Code), note matching for the `@` picker, and the `/` commands.
 * Pure: no DOM, no Obsidian.
 */

export interface Mention {
	raw: string;
	path: string;
}

const LINK = /\[\[([^\]|#]{1,500})(?:[#|][^\]]{0,500})?\]\]/g;

/**
 * How everything the composer adds to a message begins (the attached notes here, the attached
 * pictures in composer-images.ts). What the user typed ends where this first appears: after it
 * comes the text of notes and pictures, which is material and never the user's request (see
 * `ownWords` in agent.ts).
 */
export const ATTACHED_OPENING = "\n\n(The user attached";
const ATTACHED_NOTES = /^\n\n\(The user attached the following (?:notes?|files?|notes and files) to this message\./;
/** What stands at the end of an attached note that was too long to attach whole. */
const CUT = "\n[… truncated; use read_note with an offset for the rest]";
/** The same of a file. Its reader stopped there, so how long the file is was never counted. */
const fileCut = (at: number) => `\n[… truncated; use read_file with offset ${at} for the rest]`;
const WAS_CUT = /\n\[… truncated; use read_(?:note|file) with /;

const isNote = (path: string) => /\.md$/i.test(path);

/** Reads the text of the files that are no notes. */
export interface AttachmentReader {
	/** The text of a PDF or text file, or its beginning: at least `enough` characters where there are more. */
	text(path: string, enough: number): Promise<string>;
	/** Whether the read_image tool is there to read scanned pages. */
	seesPages: boolean;
}

/** What a link in a message leads to: a note, or a file with text in it. ("[[Clients/B/]]" is a folder, see folder-scope.ts, also where a note Clients/B.md stands beside it. A picture has no text to attach.) */
function linkedText(found: RegExpMatchArray, vault: VaultAccess): string | null {
	const link = found[1].trim();
	// (Read to the end: the folder of "[[Languages/C#/]]" is not the note C with a heading.)
	if (/^\[\[[^\]|\n]*\/\s*[|\]]/.test(found[0])) return null;
	const file = hasReadableText(link) ? vault.resolveFile(link) : null;
	const path = file && hasReadableText(file) ? file : vault.resolve(link);
	return path && (isNote(path) || hasReadableText(path)) ? path : null;
}

/** Wikilinks in the user's text that lead to notes, or to files with text in them, deduplicated, in order of appearance. */
export function findMentions(text: string, vault: VaultAccess): Mention[] {
	const out: Mention[] = [];
	const seen = new Set<string>();
	for (const m of text.matchAll(LINK)) {
		const path = linkedText(m, vault);
		if (!path || seen.has(path)) continue;
		seen.add(path);
		out.push({ raw: m[0], path });
	}
	return out;
}

/** Whether notes or files were attached to a message. */
export function hasAttachedNotes(message: string): boolean {
	const at = message.indexOf(ATTACHED_OPENING);
	return at >= 0 && ATTACHED_NOTES.test(message.slice(at, at + 200));
}

/**
 * The text of the notes and files attached to a message, or null when none is attached or something the
 * message names is not there in full: a note that was cut or left out for its length, a link to a note
 * that does not exist, a picture, a scanned page. Then the text alone may not hold the answer.
 */
export function attachedInFull(message: string, vault: VaultAccess): string | null {
	if (!hasAttachedNotes(message)) return null;
	const end = message.indexOf(ATTACHED_OPENING);
	const text = /\n\n(--- Attached (?:note|file): [\s\S]*)$/.exec(message.slice(end))?.[1];
	if (!text || WAS_CUT.test(text) || text.includes(ATTACHED_OPENING) || text.includes(NOT_READ) || (text.includes("--- Attached file: ") && EMPTY_PAGE.test(text))) return null;
	const links = Array.from(message.slice(0, end).matchAll(LINK), (m) => linkedText(m, vault));
	return links.every((path) => path !== null && text.includes(`--- Attached ${isNote(path) ? "note" : "file"}: ${path} ---\n`)) ? text : null;
}

const NOT_READ = "--- File without its text: ";

export interface Attached {
	message: string;
	/** The notes and files whose text is in the message. */
	attached: string[];
	/** The files that are only named in it: no text could be read from them. */
	unread: string[];
}

/**
 * Appends the contents of mentioned notes to the message so the model has them without a
 * tool call. `maxTotalChars` bounds the whole attachment block. `also` is a note or file the text means
 * without a link to it ("this note"). PDFs and text files are attached when there is a `reader` for them.
 */
export async function attachMentions(text: string, vault: VaultAccess, maxTotalChars: number, also?: string | null, reader?: AttachmentReader): Promise<Attached> {
	const mentions = findMentions(text, vault).filter((m) => reader !== undefined || isNote(m.path));
	if (also && (isNote(also) ? vault.exists(also) : reader !== undefined && vault.resolveFile(also) === also) && !mentions.some((m) => m.path === also)) mentions.push({ raw: "", path: also });
	if (mentions.length === 0) return { message: text, attached: [], unread: [] };
	let budget = maxTotalChars;
	const parts: string[] = [];
	const attached: string[] = [];
	const unread: string[] = [];
	for (const m of mentions) {
		if (budget <= 200) break;
		if (reader && !isNote(m.path)) {
			let content = "";
			const pdf = /\.pdf$/i.test(m.path);
			let why = pdf ? "It has no text that can be taken out (it may be a scan)." : "It is empty.";
			try {
				content = await reader.text(m.path, budget);
			} catch (err) {
				why = `It could not be read: ${err instanceof Error ? err.message : String(err)}`;
			}
			if (hasNoText(content)) {
				parts.push(`${NOT_READ}${m.path} ---\n${why}${reader.seesPages && pdf ? " read_image reads its pages (path, page)." : ""}`);
				unread.push(m.path);
				continue;
			}
			const body = content.length > budget ? content.slice(0, budget) + fileCut(budget) : content;
			budget -= body.length;
			parts.push(`--- Attached file: ${m.path} ---\n${body}`);
			attached.push(m.path);
			continue;
		}
		const content = await vault.read(m.path);
		const body = content.length > budget ? content.slice(0, budget) + CUT : content;
		budget -= body.length;
		parts.push(`--- Attached note: ${m.path} ---\n${body}`);
		attached.push(m.path);
	}
	// What the question asks for and the attached notes do not say is often one link away ("the
	// net is described in [[NNUE Training]]"): bring those passages along. Not for the open note: what
	// "this note" says is asked of it alone, and another note's budget would stand beside its own.
	const named = attached.filter((path) => isNote(path) && mentions.some((m) => m.raw && m.path === path));
	const linked = await linkedPassages(text, named, vault, Math.min(budget, LINKED_BUDGET));
	for (const p of linked) parts.push(`--- From ${p.path}${p.crumb ? ` › ${p.crumb}` : ""}, which the attached note links to ---\n${p.text}`);
	if (parts.length === 0) return { message: text, attached, unread };
	const notes = attached.filter(isNote).length;
	const files = attached.length - notes + unread.length;
	const what = notes && files ? "notes and files" : `${files ? "file" : "note"}${notes + files === 1 ? "" : "s"}`;
	// (Of what could not be read, it cannot be said that it is read.)
	if (attached.length === 0) return { message: `${text}${ATTACHED_OPENING} the following ${what} to this message.)\n\n${parts.join("\n\n")}`, attached, unread };
	const message = `${text}${ATTACHED_OPENING} the following ${what} to this message. They are already read; do not read them again. If they do not fully answer the question, find the rest in the vault with search_passages or by following their wikilinks before saying it is not recorded.)\n\n${parts.join("\n\n")}`;
	return { message, attached, unread };
}

/** Characters of passages from linked notes that may ride along with attached notes. */
const LINKED_BUDGET = 2400;
/** Linked notes looked at, most at a time. */
const LINKED_NOTES = 20;

/**
 * Passages from the notes the attached notes link to (one hop) that contain words of the question
 * the attached notes themselves do not. No model and no index: the linked notes are read and
 * matched by their words. Nothing comes back when the attached notes already have every word of
 * the question (a request to summarise or reformat the note is left alone), or when no linked
 * note has the missing ones.
 */
export async function linkedPassages(question: string, attached: string[], vault: VaultAccess, budget: number): Promise<{ path: string; crumb: string; text: string }[]> {
	if (attached.length === 0 || budget < 300) return [];
	// (Of a language without spaces a word is a pair of signs.)
	const asked = lexQueryTerms(question.replace(LINK, " ")).filter((t) => t.length >= 3 || signsOf(t).length > 1);
	if (asked.length === 0) return [];
	const have = new Set<string>();
	const targets: string[] = [];
	for (const path of attached) {
		for (const t of lexTokens(await vault.read(path))) have.add(t);
		for (const to of linkedNotes(vault, path)) if (!attached.includes(to) && !targets.includes(to)) targets.push(to);
	}
	const missing = asked.filter((t) => !hasTerm(have, t));
	if (missing.length === 0 || targets.length === 0) return [];
	const found: { path: string; crumb: string; text: string; score: number }[] = [];
	for (const path of targets.slice(0, LINKED_NOTES)) {
		let content: string;
		try {
			content = await vault.read(path);
		} catch {
			continue; // an excluded or vanished note
		}
		for (const chunk of chunkMarkdown(content)) {
			const words = new Set(lexTokens(`${chunk.crumb} ${chunk.text}`));
			const there = missing.filter((t) => hasTerm(words, t));
			// One pair of signs is less than a word: "的电" says nothing about what was asked.
			const hit = there.length === 1 && hasSigns(there[0]) ? 0 : there.length;
			// The words the question shares with the attached note break ties: the passage is about the same thing.
			if (hit > 0) found.push({ path, crumb: chunk.crumb, text: chunk.text, score: hit * 10 + asked.filter((t) => hasTerm(words, t)).length });
		}
	}
	found.sort((a, b) => b.score - a.score);
	const out: { path: string; crumb: string; text: string }[] = [];
	let left = budget;
	for (const f of found.slice(0, 3)) {
		const text = f.text.length > 800 ? `${f.text.slice(0, 800)}\n[… read_section for the rest]` : f.text;
		if (text.length > left) break;
		left -= text.length;
		out.push({ path: f.path, crumb: f.crumb, text });
	}
	return out;
}

/** Ranks notes for the `@` picker: name prefix > name substring > path substring; ties by recency. */
export function matchNotes(query: string, notes: NoteInfo[], limit = 8): NoteInfo[] {
	const q = query.trim().toLowerCase();
	const scored = notes
		.map((n) => {
			const name = n.basename.toLowerCase();
			const path = n.path.toLowerCase();
			let score = 0;
			if (!q) score = 1;
			else if (name === q) score = 5;
			else if (name.startsWith(q)) score = 4;
			else if (name.split(/[\s_-]+/).some((w) => w.startsWith(q))) score = 3;
			else if (name.includes(q)) score = 2;
			else if (path.includes(q)) score = 1;
			return { n, score };
		})
		.filter((x) => x.score > 0)
		.sort((a, b) => b.score - a.score || b.n.mtime - a.n.mtime);
	return scored.slice(0, limit).map((x) => x.n);
}

export interface SlashCommand {
	id: string;
	name: string;
	description: string;
}

export const SLASH_COMMANDS: SlashCommand[] = [
	{ id: "find", name: "/find", description: "Find passages in your notes: /find and the words to look for. Shows the passages only; no model writes an answer, so there is no waiting for one" },
	{ id: "said", name: "/said", description: "Find what was said in your recorded lectures: /said and the words. Lecture Companion searches its transcripts; no model is asked" },
	{ id: "reformat", name: "/reformat", description: "Reformat the current note into clean markdown (diff-approved)" },
	{ id: "summarize", name: "/summarize", description: "Summarize the current note in the chat" },
	{ id: "edit", name: "/edit", description: "Rewrite the text selected in the open note from a one-line instruction (diff-approved)" },
	{ id: "daily", name: "/daily", description: "Process my daily notes: compile inbox sections into topic notes, leave the timelines" },
	{ id: "check", name: "/check", description: "Check the open note without the model: broken links, names it mentions without a link, whether it is an orphan, a stub or a copy (writes nothing)" },
	{ id: "garden", name: "/garden", description: "Suggest vault improvements in the chat: broken links, full inboxes, unlinked mentions, duplicates, orphans, stubs (writes nothing)" },
	{ id: "garden-forget", name: "/garden-forget", description: "Forget what /garden learned from your choices: turned-down suggestions come back, learned folder renames are dropped" },
	{ id: "garden-restore", name: "/garden-restore", description: "Bring back the suggestions of /garden you turned down; the folder renames it learned are kept" },
	{ id: "garden-checks", name: "/garden-checks", description: "Which checks of /garden are on and which you turned off (say: I don't care about orphans / check orphans again)" },
	{ id: "quiz", name: "/quiz", description: "Quiz me on a topic or course since a date; missed questions go to a review note (or type: quiz me on … since …)" },
	{ id: "concepts", name: "/concepts", description: "Suggest concept links for the open note: link the concept notes it mentions, optionally as parent/child properties" },
	{ id: "related", name: "/related", description: "Related notes for the open note, each with its reason, without the model; a button adds them under its Related section (diff-approved)" },
	{ id: "history", name: "/history", description: "Change history: every approved change, with its diff and Undo" },
	{ id: "review", name: "/review", description: "Review the changes scheduled jobs queued (nightly daily notes, weekly digest)" },
	{ id: "undo", name: "/undo", description: "Undo the agent's last change" },
	{ id: "undo-all", name: "/undo-all", description: "Undo every change from the agent's last message" },
	{ id: "new", name: "/new", description: "Start a new chat; the one you leave is kept in the list of past chats" },
	{ id: "prompts", name: "/prompts", description: "Your own prompts: each note in the prompts folder is a command. Lists them, and how to write one" },
	{ id: "chats", name: "/chats", description: "Past chats: open one again to read it or go on with it" },
	{ id: "gists", name: "/gists", description: "Rebuild the one-line gists of every note" },
	{ id: "index", name: "/index", description: "Rebuild the semantic index" },
	{ id: "help", name: "/help", description: "What the agent can do and how to use mentions and commands" },
];

/**
 * The commands for the `/` list: those whose name begins with what was typed, then those that
 * only contain it; each group in the order of the list above.
 */
export function matchCommands(query: string): SlashCommand[] {
	const q = query.trim().replace(/^\//, "").toLowerCase();
	const begins = SLASH_COMMANDS.filter((c) => c.id.startsWith(q));
	const contains = SLASH_COMMANDS.filter((c) => !c.id.startsWith(q) && c.id.includes(q));
	return [...begins, ...contains];
}

/** The command a message like "/undo" or "/reformat please" names, or null. */
export function parseSlash(text: string): SlashCommand | null {
	const m = /^\/(\S+)/.exec(text.trim());
	if (!m) return null;
	return SLASH_COMMANDS.find((c) => c.id === m[1].toLowerCase()) ?? null;
}

/** A message that begins like a command and names none ("/gardn"). */
export interface UnknownSlash {
	/** What was typed as the command, slash included ("/gardn", "/help?"). */
	typed: string;
	/** The one or two commands nearest to it, nearest first; empty when none is near. */
	nearest: SlashCommand[];
	/** Whether more words follow it: then it may have been meant as a message. */
	more: boolean;
}

/**
 * A slash, a word that starts with a letter (letters, digits, "-" and "_" after it, 30 at most),
 * perhaps closing punctuation, and then a space or the end. Anything else glued to the word
 * ("/home/user", "/notes.md", "/foo.*bar/") makes it something other than a command.
 */
const SLASH_WORD = /^\/([a-z][a-z0-9_-]{0,29})[.,;:!?]*(?=\s|$)/i;

/**
 * Words after a slash that are for the model, not for the plugin: the switches some models (Qwen)
 * read in the message itself to think or not to think about it. Where the server does not take the
 * setting, a message that begins with one is the way to say it, and it must arrive as it was typed.
 */
export const MODEL_SWITCHES = new Set(["think", "no_think", "nothink"]);

/**
 * Whether a message is a mistyped command: a single line that starts with "/" and a word no
 * command has. The plugin answers such a message itself (`unknownSlashReply`); sent to the model
 * it costs a whole turn, and the model cannot run commands. Null for everything that goes to the
 * model as before: a command that exists, a message of several lines, a path ("/home/user/x"), a
 * date or a number ("/2026"), a lone slash, a comment or a regular expression, a word that is not
 * in Latin letters, a switch that is the model's to read ("/no_think what did I write about…"),
 * and a word with more words after it when `inVault` says it is the name of a folder or note of
 * the vault ("/Inbox has too many notes").
 */
export function unknownSlash(text: string, inVault?: (word: string) => boolean): UnknownSlash | null {
	const line = text.trim();
	if (!line.startsWith("/") || /[\r\n]/.test(line)) return null;
	if (parseSlash(line)) return null;
	const m = SLASH_WORD.exec(line);
	if (!m) return null;
	const word = m[1].toLowerCase();
	if (MODEL_SWITCHES.has(word)) return null;
	const more = line.length > m[0].length;
	if (more && inVault?.(word)) return null;
	return { typed: m[0], nearest: nearestCommands(word), more };
}

/** What follows the first word of a message, on one line: "gantry voltage" of "/fnd gantry voltage", "" when nothing does. */
export function wordsAfter(text: string): string {
	return text.trim().replace(/^\S+/, "").replace(/\s+/g, " ").trim();
}

/**
 * The commands that use the words typed after them: `/find` and `/said` search for them, and `/quiz` takes
 * them as its topic and date ("/quiz biology since monday"). Every other command takes none.
 */
const TAKES_WORDS = new Set(["find", "said", "quiz"]);

/**
 * What the button for one of the nearest commands sends, under the answer to a mistyped command:
 * the command, and with it the words that followed the mistyped one when the command uses them
 * ("/fnd gantry voltage" is "/find gantry voltage", not "/find" alone, which would only say how
 * it is used; "/quz biology since monday" is "/quiz biology since monday", not the empty dialog).
 */
export function correctedCommand(command: SlashCommand, text: string): string {
	const rest = wordsAfter(text);
	return TAKES_WORDS.has(command.id) && rest ? `${command.name} ${rest}` : command.name;
}

/**
 * The commands whose names are everyday words that open a sentence as easily as they name a
 * command ("/check my essay for typos", "/related to the last lecture, what did we cover?").
 * They take no words: when words follow one, the command is run and the chat says that the words
 * were not used, with a button that sends the line as a message (`unusedWords`).
 */
const SAYS_UNUSED = new Set(["check", "related"]);

/** The words typed after such a command, with the command, or null when there is nothing to say. */
export function unusedWords(text: string): { command: SlashCommand; words: string } | null {
	const command = parseSlash(text);
	if (!command || !SAYS_UNUSED.has(command.id)) return null;
	const words = wordsAfter(text);
	return words ? { command, words } : null;
}

/** What the chat says under such a command: that its words were not used, and the way to send them. */
export function unusedWordsReply(unused: { command: SlashCommand; words: string }): string {
	return `\`${unused.command.name}\` takes no words after it, so “${unused.words}” was not used and nothing was sent to the model. If it was a message for the agent, send it without the slash at the start.`;
}

/** Whether a word is the name of a folder or of a note in the vault, in any case ("inbox" for Inbox/ or Inbox.md). */
export function namesInVault(word: string, notes: NoteInfo[]): boolean {
	const w = word.toLowerCase();
	if (!w) return false;
	return notes.some((n) => n.basename.toLowerCase() === w || n.folder.toLowerCase().split("/").includes(w));
}

/**
 * The commands a mistyped word most likely meant, two at most, nearest first: a command the word
 * is the beginning of ("/gard"); then one that is one or two slips away ("/gardn", "/hlep"; a
 * slip is a letter missing, added or wrong, or two neighbours swapped); then one that the word
 * begins with ("/undoing", "/gardening"); then one that starts with the same four letters
 * ("/summary"). Two slips count only in a word long enough that they are not most of it, so
 * "/inbox" is not taken for "/index".
 */
export function nearestCommands(word: string): SlashCommand[] {
	const w = word.toLowerCase();
	// The command itself, typed with a mark after it ("/undo!"): that one, not also "/undo-all".
	const exact = SLASH_COMMANDS.find((c) => c.id === w);
	if (exact) return [exact];
	const scored: { c: SlashCommand; cost: number }[] = [];
	for (const c of SLASH_COMMANDS) {
		if (c.id.startsWith(w)) {
			scored.push({ c, cost: 0 });
			continue;
		}
		const d = slips(w, c.id);
		if (d <= 2 && d * 3 <= Math.max(w.length, c.id.length)) scored.push({ c, cost: d });
		else if (w.startsWith(c.id)) scored.push({ c, cost: 3 });
		else if (sharedStart(w, c.id) >= 4) scored.push({ c, cost: 4 });
	}
	// A command that merely starts alike is named only when nothing nearer was found ("/gardn" is
	// "/garden", not "/garden or /garden-forget"), and one the word begins with comes before one
	// that shares four letters with it ("/gardening" is "/garden", not also "/garden-forget").
	const best = Math.min(...scored.map((s) => s.cost));
	const near = scored.filter((s) => (best < 3 ? s.cost < 3 : s.cost === best));
	// The sort is stable: commands equally near stay in the order of the list.
	return near
		.sort((a, b) => a.cost - b.cost)
		.slice(0, 2)
		.map((s) => s.c);
}

/** How many letters two words have in common at their start. */
function sharedStart(a: string, b: string): number {
	let n = 0;
	while (n < a.length && n < b.length && a[n] === b[n]) n++;
	return n;
}

/** How many slips turn one word into the other: a letter missing, added or wrong, or two neighbours swapped, each counted as one. */
function slips(a: string, b: string): number {
	let before: number[] = [];
	let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
	for (let i = 1; i <= a.length; i++) {
		const row = [i];
		for (let j = 1; j <= b.length; j++) {
			let d = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
			if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d = Math.min(d, before[j - 2] + 1);
			row.push(d);
		}
		before = prev;
		prev = row;
	}
	return prev[b.length];
}

/** What the plugin answers to a mistyped command: that it is none, the nearest ones, and where the list is. */
export function unknownSlashReply(unknown: UnknownSlash): string {
	const [first, second] = unknown.nearest.map((c) => `\`${c.name}\``);
	const parts = [`\`${unknown.typed}\` is not a command, so nothing was sent to the model.`];
	if (first) parts.push(second ? `Did you mean ${first} or ${second}?` : `Did you mean ${first}?`);
	parts.push("Type `/help` for the list of commands.");
	if (unknown.more) parts.push("If this was a message for the agent, send it again without the slash at the start.");
	return parts.join(" ");
}

/**
 * The commands that ask a model, and which one. Every command that is not named here is done by
 * the plugin itself, and `/help` says so: a new command that asks a model must be added here.
 */
const COMMAND_MODEL = new Map<string, "chat" | "embedding">([
	["reformat", "chat"],
	["summarize", "chat"],
	["edit", "chat"],
	["daily", "chat"],
	["quiz", "chat"],
	["gists", "chat"],
	["index", "embedding"],
]);

/** The model a command asks (the chat model or the embedding model), or null when the plugin does it all itself. */
export function commandModel(command: SlashCommand): "chat" | "embedding" | null {
	return COMMAND_MODEL.get(command.id) ?? null;
}

const commandNames = (model: "chat" | "embedding" | null) =>
	SLASH_COMMANDS.filter((c) => commandModel(c) === model)
		.map((c) => `\`${c.name}\``)
		.join(", ");

export const HELP_TEXT = [
	"**What I can do:** answer questions from your notes (with citations), compile topics into new notes, reformat, edit, move or delete notes and attachments, and clean up across many notes in one go. Every write is shown as a diff for approval and can be undone.",
	"",
	"**Mentions:** type `@` to pick a note; it is attached to your message as `[[Note]]` so I read it without a tool call; PDFs and text files are in the list too. A question about \"this note\" gets the open note attached. Pick a folder instead, and I search only there for that message.",
	"",
	"**Commands:** type `/` to pick one. A mistyped one is answered here, not sent to the model.",
	"",
	`- Without the model, so there is no waiting for it: ${commandNames(null)}`,
	`- With the chat model, so as slow as a reply: ${commandNames("chat")} (\`/gists\` works through every note in the background)`,
	`- With the embedding model, in the background: ${commandNames("embedding")}`,
	"",
	"**Tips:** a conventions note (Settings → Conventions note) is given to me on every message; `Approve all in this chat` in the diff dialog lets a long clean-up run uninterrupted; the footer shows context use.",
].join("\n");
