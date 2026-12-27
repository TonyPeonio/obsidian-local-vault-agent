import type { SelectionEdit } from "./edit-selection";
import { propertiesLength } from "./note-lines";
import { MODEL_SWITCHES, SLASH_COMMANDS, matchCommands } from "./mentions";
import type { NoteInfo } from "./types";

/**
 * The user's own prompts: every note in one folder is a command of the chat. What is sent is the
 * note's text with its placeholders filled in, exactly as if it had been typed. Pure: no Obsidian
 * imports.
 */

export const DEFAULT_PROMPTS_FOLDER = "Prompts";
/** A folder with a whole collection in it must not flood the command palette. */
export const MAX_PROMPTS = 100;

export interface OwnPrompt {
	/** What is typed after the slash. */
	id: string;
	title: string;
	path: string;
}

const tidy = (folder: string) => folder.trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");

/** "Explain simply" is typed as "/explain-simply"; "" for a name without a letter or digit. */
export function promptId(name: string): string {
	return name
		.normalize("NFC")
		.toLowerCase()
		.replace(/[\s-]+/g, "-")
		.replace(/[^\p{L}\p{M}\p{N}_-]/gu, "")
		.replace(/^-+|-+$/g, "");
}

/** The prompts in the folder and the folders in it, by name. A name the plugin or a model uses already gets "my-" before it. */
export function ownPrompts(notes: readonly NoteInfo[], folder: string): OwnPrompt[] {
	const root = tidy(folder).toLowerCase();
	if (!root) return [];
	const reserved = new Set([...SLASH_COMMANDS.map((c) => c.id), ...MODEL_SWITCHES]);
	const taken = new Set(reserved);
	const found: OwnPrompt[] = [];
	const inside = notes.filter((n) => n.path.toLowerCase().startsWith(`${root}/`)).sort((a, b) => a.basename.localeCompare(b.basename) || a.path.localeCompare(b.path));
	for (const n of inside) {
		if (found.length === MAX_PROMPTS) break;
		const plain = promptId(n.basename);
		if (!plain) continue;
		const base = reserved.has(plain) ? `my-${plain}` : plain;
		let id = base;
		for (let i = 2; taken.has(id); i++) id = `${base}-${i}`;
		taken.add(id);
		found.push({ id, title: n.basename, path: n.path });
	}
	return found;
}

/** The prompt a message names, and the words after it (as typed, over several lines too); null for any other message. */
export function parseOwnPrompt(text: string, prompts: readonly OwnPrompt[]): { prompt: OwnPrompt; input: string } | null {
	const m = /^\/(\S+)([\s\S]*)$/.exec(text.trim());
	const id = m?.[1].normalize("NFC").toLowerCase();
	const prompt = prompts.find((p) => p.id === id);
	return m && prompt ? { prompt, input: m[2].trim() } : null;
}

export interface SlashItem {
	/** A command's id, or "own:" and a prompt's. */
	key: string;
	title: string;
	detail: string;
}

/**
 * The list under "/": what begins with the letters typed, then what contains them, the user's own
 * before the plugin's. Before a letter is typed at most three of the own are shown, so that the
 * list still shows a newcomer what the plugin can do.
 */
export function slashItems(query: string, prompts: readonly OwnPrompt[]): SlashItem[] {
	const q = query.normalize("NFC").toLowerCase();
	const own = prompts.map((p) => ({ key: `own:${p.id}`, id: p.id, title: `/${p.id}`, detail: `Your prompt “${p.title}”` }));
	const commands = matchCommands(query).map((c) => ({ key: c.id, id: c.id, title: c.name, detail: c.description }));
	const item = ({ key, title, detail }: SlashItem) => ({ key, title, detail });
	if (!q) return [...own.slice(0, 3), ...commands].map(item);
	const all = [...own.filter((o) => o.id.includes(q)), ...commands];
	return [...all.filter((o) => o.id.startsWith(q)), ...all.filter((o) => !o.id.startsWith(q))].map(item);
}

export interface PromptContext {
	/** The words typed after the command. */
	input: string;
	/** The text selected in the note last worked in. */
	selection: string;
	/** Path of the open note. */
	note: string | null;
}
export type Missing = "empty" | "selection" | "note" | "input";

const PLACEHOLDER = /\{\{\s*(selection|note|input)\s*\}\}/gi;
const body = (content: string) => {
	const text = content.replace(/^\uFEFF/, "");
	return text.slice(propertiesLength(text)).trim();
};

/**
 * Whether the answer to a prompt is to take the place of the selected text, after a diff, instead of
 * being shown in the chat: its note has the property "result: replace selection". Obsidian may write
 * it with capitals, in quotes or as a list. Any other value, and none, is an answer in the chat.
 */
export function replacesSelection(content: string): boolean {
	const text = content.replace(/^\uFEFF/, "");
	const value = /^result[ \t]*:[ \t]*(?:\r?\n[ \t]*-[ \t]+)?([^\r\n]*)/im.exec(text.slice(0, propertiesLength(text)))?.[1] ?? "";
	return /^(["']?)replace[ \t]+selection\1[ \t]*(?:#|$)/i.test(value);
}

/** The value of "result" that the plugin does not know ("replace note"), to be told about it: it would be answered in the chat without a word. Null when there is none. */
export function unknownResult(content: string): string | null {
	if (replacesSelection(content)) return null;
	const text = content.replace(/^\uFEFF/, "");
	const value = /^result[ \t]*:[ \t]*(?:\r?\n[ \t]*-[ \t]+)?([^\r\n]*)/im.exec(text.slice(0, propertiesLength(text)))?.[1].trim() ?? "";
	return /\b(?:replace|selection|insert|append|note)\b/i.test(value) ? value.slice(0, 60) : null;
}

/** Which placeholders a prompt has. */
export function promptUses(content: string): Set<string> {
	return new Set(Array.from(body(content).matchAll(PLACEHOLDER), (m) => m[1].toLowerCase()));
}

/**
 * The prompt's text with the note and the typed words filled in, in the pieces between which the
 * selected text belongs; one piece when the prompt has no place for it. Words typed after a prompt
 * that has no place for them follow its text. What is filled in is not searched for placeholders again.
 */
export function promptPieces(content: string, given: Pick<PromptContext, "note" | "input">): string[] {
	const values: Record<string, string> = { note: given.note ? `[[${given.note.replace(/\.md$/i, "")}]]` : "", input: given.input };
	const pieces = body(content)
		.split(/\{\{\s*selection\s*\}\}/i)
		.map((piece) => piece.replace(PLACEHOLDER, (_, name: string) => values[name.toLowerCase()]));
	if (given.input && !promptUses(content).has("input")) pieces[pieces.length - 1] += `\n\n${given.input}`;
	return pieces;
}

/** The message a prompt makes. */
export interface FilledPrompt {
	text: string;
	/** The message without the selected text, which may be a page of somebody else's: what of it the user said themselves. */
	typed?: string;
	/** The note the selected text is from. */
	from?: string[];
	/** For a prompt whose answer takes the place of the selected text. */
	edit?: SelectionEdit;
}

/** The message a prompt makes, or what it needs and does not have. */
export function fillPrompt(content: string, given: PromptContext): FilledPrompt | { missing: Missing } {
	if (!body(content)) return { missing: "empty" };
	const uses = promptUses(content);
	if ((uses.has("selection") || replacesSelection(content)) && !given.selection.trim()) return { missing: "selection" };
	if (uses.has("note") && !given.note) return { missing: "note" };
	if (uses.has("input") && !given.input) return { missing: "input" };
	const pieces = promptPieces(content, given);
	return { text: pieces.join(given.selection.trim()), ...(pieces.length > 1 ? { typed: pieces.join(' "the selected text" ') } : {}) };
}

/** Four to begin with: one for each placeholder, and one whose answer goes into the note. */
export function examplePrompts(folder: string): { path: string; content: string }[] {
	const at = (name: string) => `${tidy(folder)}/${name}.md`;
	return [
		{ path: at("Translate"), content: 'Translate the text below into {{input}}. Keep the markdown and the links as they are, and reply with the translation only.\n\n"""\n{{selection}}\n"""\n' },
		{ path: at("Explain simply"), content: 'Explain the text below to somebody who has never heard of it: five sentences at most, and one example from everyday life.\n\n"""\n{{selection}}\n"""\n' },
		{ path: at("Open questions"), content: "Read {{note}} and list the questions it leaves open, each with the line it comes from. Do not change the note.\n" },
		{ path: at("Fix spelling and grammar"), content: "---\nresult: replace selection\n---\nCorrect the spelling and the grammar of the text below. Change nothing else: not the choice of words, not the tone, not the links.\n\n{{selection}}\n" },
	];
}

/** What `/prompts` answers. */
export function promptsReply(prompts: readonly OwnPrompt[], folder: string): string {
	const how =
		"A prompt is a note with the text you would otherwise type. In it, `{{selection}}` stands for the text selected in a note, `{{note}}` for the open note and `{{input}}` for the words you type after the command. With the property `result: replace selection` the answer is not shown in the chat: it takes the place of the selected text, after a diff.";
	const f = tidy(folder);
	if (!f) return `**Your own prompts** are switched off: no folder is set for them (Settings → Folder of your prompts). ${how}`;
	if (prompts.length === 0) return `**You have no prompts of your own yet.** Every note in the folder \`${f}\` becomes a command of this chat, and of Obsidian's command palette, where it can have a hotkey. ${how}`;
	const rows = prompts.map((p) => `- \`/${p.id}\` [[${p.path.replace(/\.md$/i, "")}|${p.title.replace(/[[\]|]/g, " ")}]]`);
	const full = prompts.length === MAX_PROMPTS ? [`- (the first ${MAX_PROMPTS} by name)`] : [];
	return [`**Your own prompts**, the notes in \`${f}\`. Each is in Obsidian's command palette too, where it can have a hotkey.`, "", ...rows, ...full, "", how].join("\n");
}
