import { formatTimestamp } from "./lecture-companion";
import { queryTerms, snippetNear } from "./search";
import type { ChatMessage, SaidBlock, SaidCard } from "./types";

/**
 * `/said <words>`: where something was said in the recorded lectures, found by Lecture Companion's
 * own words-only search of its transcripts (its optional `search`, LC 0.8.0) and shown as cards.
 * No model is asked. What a card holds, the words after the command and what is read back from a
 * saved chat. Lecture Companion's optional methods (`search`, `hasRecording`, `play`) are read in
 * `src/lecture-companion.ts`, as for the timestamps of a chat answer. Pure: no Obsidian, no model.
 */

/** How many cards `/said` shows. */
export const SAID_LIMIT = 8;
/** How many hits `/said` asks Lecture Companion for: more than it shows, so it can say how many more there are. */
export const SAID_ASK = 50;
/** Characters of a transcript paragraph on its card. */
export const SAID_PARAGRAPH_CHARS = 400;
/** Cards read back from a saved chat, at most. */
const MAX_RESTORED_CARDS = 20;

/** The words after `/said`, "" when there are none, or null when the message is not that command. */
export function saidWords(text: string): string | null {
	const m = /^\/said(?:\s+([\s\S]*))?$/i.exec(text.trim());
	return m ? (m[1] ?? "").replace(/\s+/g, " ").trim() : null;
}

/** One card, checked field by field: what comes from another plugin, or from a chat file on disk, may hold anything. */
function readCard(value: unknown, paragraph: (text: string) => string): SaidCard | null {
	if (!value || typeof value !== "object") return null;
	const { path, course, date, start, text } = value as Record<string, unknown>;
	if (typeof path !== "string" || !path || typeof text !== "string") return null;
	return {
		path,
		course: typeof course === "string" ? course : "",
		date: typeof date === "string" ? date : "",
		start: typeof start === "number" && Number.isFinite(start) && start > 0 ? start : 0,
		text: paragraph(text),
	};
}

/**
 * The cards for what Lecture Companion found for `words`, the first `limit` of them, in its order,
 * and how many more it found; null when there is nothing to show. A hit whose note the user may
 * not read (`allowed` is false: excluded, or gone) is left out and not counted. `asked` is how
 * many hits were asked for: when Lecture Companion gave that many it stopped there, and the
 * block says so (`atLeast`), as the real number may be larger.
 */
export function saidBlock(hits: unknown, words: string, allowed: (path: string) => boolean, limit = SAID_LIMIT, asked = Infinity): SaidBlock | null {
	if (!Array.isArray(hits)) return null;
	const terms = queryTerms(words);
	const cards: SaidCard[] = [];
	for (const hit of hits as unknown[]) {
		const card = readCard(hit, (text) => snippetNear(text, terms, SAID_PARAGRAPH_CHARS));
		if (card && allowed(card.path)) cards.push(card);
	}
	if (cards.length === 0) return null;
	const block: SaidBlock = { cards: cards.slice(0, limit), more: Math.max(0, cards.length - limit) };
	if (hits.length >= asked) block.atLeast = true;
	return block;
}

/** Which lecture a card is from: its course (or the note's name) and its date. Its link and its time button both name it. */
export function saidLecture(card: SaidCard): string {
	const name = card.course || (card.path.split("/").pop() ?? card.path).replace(/\.md$/i, "");
	return [name, card.date].filter(Boolean).join(", ");
}

/** What a card's link says: the course, the date and the time. */
export function saidLabel(card: SaidCard): string {
	return [saidLecture(card), formatTimestamp(card.start)].filter(Boolean).join(", ");
}

/** The cards as one line of links, for the copied conversation. */
export function saidLinks(block: SaidBlock): string {
	return block.cards.map((c) => `[[${c.path.replace(/\.md$/i, "")}|${saidLabel(c)}]]`).join(", ");
}

/** A block as it was saved, checked field by field. */
export function readSaid(value: unknown): SaidBlock | null {
	if (!value || typeof value !== "object") return null;
	const v = value as { cards?: unknown; more?: unknown; atLeast?: unknown };
	if (!Array.isArray(v.cards)) return null;
	const cards: SaidCard[] = [];
	for (const c of v.cards as unknown[]) {
		if (cards.length >= MAX_RESTORED_CARDS) break;
		const card = readCard(c, (text) => text.slice(0, SAID_PARAGRAPH_CHARS * 2));
		if (card) cards.push(card);
	}
	const more = typeof v.more === "number" && Number.isFinite(v.more) && v.more > 0 ? Math.floor(v.more) : 0;
	if (cards.length === 0) return null;
	return v.atLeast === true ? { cards, more, atLeast: true } : { cards, more };
}

/** The cards of a saved `/said` to draw again, or null; a card whose note is gone or excluded since is left out. */
export function restoredSaid(message: ChatMessage, exists: (path: string) => boolean): SaidBlock | null {
	const block = readSaid(message.said);
	if (!block) return null;
	const cards = block.cards.filter((c) => exists(c.path));
	return cards.length ? { ...block, cards } : null;
}
