import type { Passage } from "./types";

/**
 * A note the index has not got as it is now (the server refused it, or it was written since) is found
 * by its words, and its passages take their places among those the index found. Pure.
 */

/** The share of the question's words a passage has. */
const share = (p: Passage): number => (p.words && p.words.terms > 0 ? p.words.matched / p.words.terms : 0);

/**
 * Among passages found by their words, best first: before the first that has fewer of them. What the
 * index found in such a note is its earlier text, and gives way to what it says now.
 */
export function amongWords(found: Passage[], unread: Passage[], limit: number): Passage[] {
	if (unread.length === 0) return found;
	const read = new Set(unread.map((p) => p.path));
	const out = found.filter((p) => !read.has(p.path));
	for (const p of unread) {
		const at = out.findIndex((q) => share(q) < share(p));
		out.splice(at < 0 ? out.length : at, 0, p);
	}
	return out.slice(0, limit);
}

/** Among passages ranked by meaning: after those at the front that have every word of the question. They take no more than half of the places. */
export function amongMeaning(found: Passage[], unread: Passage[], limit: number): Passage[] {
	if (unread.length === 0) return found;
	const at = found.findIndex((p) => share(p) < 1);
	const first = at < 0 ? found.length : at;
	return [...found.slice(0, first), ...unread.slice(0, Math.ceil(limit / 2)), ...found.slice(first)].slice(0, limit);
}
