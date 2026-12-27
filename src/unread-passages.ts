import { LexicalIndex, dateTerms } from "./retrieval";
import type { Passage } from "./types";

/**
 * A note the index has not got as it is now (the server refused it, or it was written since) is found
 * by its words, and its passages take their places among those the index found. Pure.
 */

/** The share of the question's words a passage has. */
const share = (p: Passage): number => (p.words && p.words.terms > 0 ? p.words.matched / p.words.terms : 0);

/**
 * What the question's words in a passage are worth, 0 without any: the more the fewer notes of `among`
 * have them. Two passages with one word of two are not alike when every note has the one and no other
 * note the other. Of passages from several indexes, each of which knows only its own notes.
 */
export function worthOf(passages: Passage[], query: string, among: LexicalIndex[], now = new Date()): (p: Passage) => number {
	const lex = new LexicalIndex();
	passages.forEach((p, i) => lex.setFile(String(i), [{ heading: p.crumb ?? p.heading, text: p.text }], (p.path.split("/").pop() ?? "").replace(/\.md$/i, "")));
	const hits = lex.search(query, passages.length, (i) => passages[Number(i)].text, dateTerms(query, now), undefined, among);
	const worth = new Map(hits.map((h) => [passages[Number(h.path)], h.score]));
	return (p) => worth.get(p) ?? 0;
}

/**
 * Among passages found by their words, best first: before the first whose words are worth less
 * (`worthOf`). What the index found in such a note is its earlier text, and gives way to what it says now.
 */
export function amongWords(found: Passage[], unread: Passage[], limit: number, worth: (p: Passage) => number): Passage[] {
	if (unread.length === 0) return found;
	const read = new Set(unread.map((p) => p.path));
	const out = found.filter((p) => !read.has(p.path));
	for (const p of unread) {
		const at = out.findIndex((q) => worth(q) < worth(p));
		out.splice(at < 0 ? out.length : at, 0, p);
	}
	return out.slice(0, limit);
}

/**
 * Among passages ranked by meaning, those of notes the index lacks. With every word of the question: after those at the front that
 * have every word as well. The others may be there by chance, for a small word or the 23 of a date, and it takes no list of such words to
 * live with that: they begin at the second place, when the first passage is `close` to the question. Together they take no more than half
 * of the places.
 */
export function amongMeaning(found: Passage[], unread: Passage[], limit: number, close: boolean): Passage[] {
	if (unread.length === 0) return found;
	const half = Math.ceil(limit / 2);
	const whole = unread.filter((p) => share(p) === 1).slice(0, half);
	const others = unread.filter((p) => share(p) < 1).slice(0, half - whole.length);
	const at = found.findIndex((p) => share(p) < 1);
	const front = found.slice(0, at < 0 ? found.length : at);
	const rest = found.slice(front.length);
	const best = close && front.length === 0 ? rest.splice(0, 1) : [];
	return [...front, ...whole, ...best, ...others, ...rest].slice(0, limit);
}
