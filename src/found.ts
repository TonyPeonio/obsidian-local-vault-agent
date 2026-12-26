import { headingTarget } from "./citations";
import { queryTerms, snippetNear } from "./search";
import { describePassage } from "./tool-cards";
import type { ChatMessage, FoundBlock, FoundCard, FoundKind, Passage } from "./types";

/**
 * "Found in your notes": the passages a search of the plugin's own found, as the cards the chat
 * shows before (or instead of) an answer of the model. What a card holds, what `/find` is given,
 * what is read back from a saved chat, and which notes a search within some paths covers. Pure: no
 * Obsidian, no model.
 */

/** How many passages `/find` shows. */
export const FIND_LIMIT = 6;
/** The most a search for another plugin returns, whatever it asks for. */
export const FIND_MAX = 20;
/** Characters of a passage on its card: about two lines of the chat panel. */
export const CARD_SNIPPET_CHARS = 160;
/** Cards read back from a saved chat, at most (a file edited by hand must not draw a thousand). */
const MAX_RESTORED_CARDS = 20;

/** What a search of the plugin's own returns: the passages and how they were found. */
export interface FoundPassages {
	passages: Passage[];
	kind: FoundKind;
}

/** By words alone when no passage was ranked by meaning. */
export function foundKind(passages: Passage[]): FoundKind {
	return passages.length > 0 && passages.every((p) => p.by === "words") ? "words" : "meaning";
}

/**
 * A passage as it reads, for its card: links by their text (a note by its name, without the
 * folder), no marks for bold, highlight or code, a dot for a list item and a box for a task, no
 * block id. The card is plain text, and a line of `**24V**` and `[[Projects/…` is not how the note
 * looks. The passage itself, which the model is given, is untouched.
 */
export function readablePassage(text: string): string {
	return text
		.replace(/!?\[\[([^\]|]{0,500})(?:\|([^\]]{0,500}))?\]\]/g, (_all, target: string, shown?: string) => shown?.trim() || target.replace(/^.*\//, "").replace(/#\^?/g, " › ").replace(/^ › /, ""))
		.replace(/!?\[([^\]]{0,1000})\]\((?:[^()\s]|\([^()]*\))*(?:\s+"[^"]*")?\)/g, "$1")
		.replace(/^[ \t]*(?:[-*+]|\d+[.)])[ \t]+\[([^\]])\][ \t]+/gm, (_all, mark: string) => (mark === " " ? "☐ " : "☑ "))
		.replace(/^[ \t]*[-*+][ \t]+/gm, "• ")
		.replace(/^[ \t]*(?:>[ \t]?)+/gm, "")
		.replace(/^#{1,6}[ \t]+/gm, "")
		.replace(/[ \t]\^[A-Za-z0-9-]+[ \t]*$/gm, "")
		.replace(/(\*\*|==|~~)(?=\S)([^\n]*?\S)\1/g, "$2")
		.replace(/`([^`\n]+)`/g, "$1");
}

/** The cards for passages found for `query`, or null when there are none: then nothing is shown. */
export function foundBlock(passages: Passage[], query: string, kind: FoundKind = foundKind(passages)): FoundBlock | null {
	if (passages.length === 0) return null;
	const terms = queryTerms(query);
	const cards = passages.map((p): FoundCard => {
		const crumb = p.crumb && p.crumb !== p.heading ? { crumb: p.crumb } : {};
		return { path: p.path, heading: p.heading, ...crumb, snippet: snippetNear(readablePassage(p.text), terms, CARD_SNIPPET_CHARS) };
	});
	return { kind, cards };
}

/** The words after `/find`, "" when there are none, or null when the message is not that command. */
export function findWords(text: string): string | null {
	const m = /^\/find(?:\s+([\s\S]*))?$/i.exec(text.trim());
	return m ? (m[1] ?? "").replace(/\s+/g, " ").trim() : null;
}

/** Where a click on a card goes (see `headingTarget`). */
export function cardTarget(card: FoundCard): string {
	return headingTarget(card.path, card.heading);
}

/** The cards as one line of links, for the copied conversation and for a build that does not know cards. */
export function foundLinks(block: FoundBlock): string {
	return block.cards
		.map((c) => {
			const { note, where } = describePassage(c);
			return `[[${cardTarget(c)}|${where ? `${note} › ${where}` : note}]]`;
		})
		.filter((link, i, all) => all.indexOf(link) === i)
		.join(", ");
}

/** A block as it was saved, checked field by field: a chat file is read from disk and may hold anything. */
export function readFound(value: unknown): FoundBlock | null {
	if (!value || typeof value !== "object") return null;
	const v = value as { kind?: unknown; cards?: unknown };
	if (!Array.isArray(v.cards)) return null;
	const cards: FoundCard[] = [];
	for (const c of v.cards as unknown[]) {
		if (cards.length >= MAX_RESTORED_CARDS) break;
		if (!c || typeof c !== "object") continue;
		const { path, heading, crumb, snippet } = c as Record<string, unknown>;
		if (typeof path !== "string" || !path || typeof snippet !== "string") continue;
		cards.push({ path, heading: typeof heading === "string" ? heading : "", ...(typeof crumb === "string" && crumb ? { crumb } : {}), snippet: snippet.slice(0, CARD_SNIPPET_CHARS * 3) });
	}
	return cards.length ? { kind: v.kind === "words" ? "words" : "meaning", cards } : null;
}

/**
 * The cards of a saved message to draw again, or null. A card whose note is gone, or is in a
 * folder that has been excluded since, is left out: it could not be opened, and what an excluded
 * note says is not shown again.
 */
export function restoredFound(message: ChatMessage, exists: (path: string) => boolean): FoundBlock | null {
	const block = readFound(message.found);
	if (!block) return null;
	const cards = block.cards.filter((c) => exists(c.path));
	return cards.length ? { kind: block.kind, cards } : null;
}

/**
 * The test for "only in these notes or folders", or undefined when no list was given (the whole
 * vault). An entry is a note's path, with or without `.md`, or a folder: every note inside it.
 * One that ends in a slash is the folder alone, not also a note of its name beside it.
 * Compared without regard to case, as the excluded folders are. A list with nothing usable in it
 * matches no note: asked to search in nothing, the answer is nothing, not the whole vault.
 */
export function pathFilter(paths: unknown): ((path: string) => boolean) | undefined {
	if (!Array.isArray(paths)) return undefined;
	const given = (paths as unknown[]).filter((p): p is string => typeof p === "string").map((p) => p.trim().replace(/\\/g, "/").replace(/^\/+/, "").toLowerCase());
	const wanted = given.map((p) => p.replace(/\/+$/, "")).filter(Boolean);
	const exact = new Set(given.filter((p) => !p.endsWith("/")));
	return (path) => {
		const lower = path.toLowerCase();
		return exact.has(lower) || exact.has(lower.replace(/\.md$/, "")) || wanted.some((w) => lower.startsWith(`${w}/`));
	};
}

/** `limit` as a whole number between 1 and `FIND_MAX`; `fallback` when it is not a number. */
export function findLimit(limit: unknown, fallback = FIND_LIMIT): number {
	if (typeof limit !== "number" || !Number.isFinite(limit)) return fallback;
	return Math.min(FIND_MAX, Math.max(1, Math.floor(limit)));
}
