/**
 * Where in a line a regular expression of the model matches. It runs on the UI thread, where nothing can
 * interrupt it, and RegExp tries every way to divide a line: ".*meeting.*anna.*invoice" on a transcript that is
 * one paragraph of 10,000 characters, with many meetings and no invoice, can take it more than a minute.
 *
 * So what is only words one behind the other, with anything between them, is looked for here without that: the
 * first word, behind it the second, and so on. There is no need to go back, because whatever follows a later
 * place of a word follows the first one too. That takes one look along the line for each word, and says yes to
 * the same lines. Any other expression with several repeats, or with one and a long line, is looked for by
 * steady-finder.ts, which does not go back either. What is left is given to RegExp, and when it has several repeats, of
 * a long line as much as it is quick with.
 */

import { SHORT_LINE, quantifierAt, steadyFinder } from "./steady-finder";

/** Except for words with gaps, never more than this much of one line is searched. */
export const MAX_REGEX_LINE = 10_000;
/** With so many repeats in an expression the time RegExp takes can grow with the third power of the length, and each one more adds another. */
const MANY_REPEATS = 2;
/** Then so much of a line is tried first, and after it twice as much each time. */
const FIRST_PART = 50;
/** A part that is likely to take more milliseconds than this is not tried. */
const SLOW_PART_MS = 200;
/** A time below this says nothing about the next part: most of it is the clock's, or that of the first run. */
const SHORT_MS = 0.5;

export interface FoundInLine {
	/** Where in the line the match starts, or -1. */
	at: number;
	/** How much of the line was looked at, from its beginning. */
	seen: number;
}

export type LineFinder = (line: string) => FoundInLine;

/** The finder for a valid expression; upper and lower case are the same to it. */
export function lineFinder(pattern: string): LineFinder {
	const words = wordsOf(pattern);
	const shorter = withoutOpenEnds(pattern);
	const re = new RegExp(shorter, "i");
	const repeats = repeatsIn(shorter);
	const manyRepeats = repeats >= MANY_REPEATS;
	const steady = repeats > 0 ? steadyFinder(shorter) : null;
	const match = (text: string) => re.exec(text)?.index ?? -1;
	const timed = (text: string) => {
		const started = performance.now();
		const at = match(text);
		return { at, ms: performance.now() - started };
	};
	/** What a part took times what twice the length made of it the last time; for a part that is only a little longer, only a little more than it took. */
	const nextPart = (ms: number, before: number, longer: number) => ms * Math.min(ms / before, 2 ** (repeats + 1)) ** Math.log2(Math.min(2, longer));
	return (line) => {
		if (words && !(words.takesLineEnd && LINE_END.test(line))) return { at: findWords(words, line), seen: line.length };
		const most = Math.min(line.length, MAX_REGEX_LINE);
		if (steady && (manyRepeats || most > SHORT_LINE)) return { at: steady(line, most), seen: most };
		let before = 0;
		for (let seen = FIRST_PART; manyRepeats && seen < most; seen *= 2) {
			const part = line.slice(0, seen);
			const { at, ms } = timed(part);
			const nextIsSlow = (took: number) => took > SHORT_MS && nextPart(took, before, most / seen) > SLOW_PART_MS;
			// (Twice, because the computer may have had something else to do the first time.)
			if (nextIsSlow(ms) && nextIsSlow(timed(part).ms)) return { at, seen };
			before = ms;
		}
		return { at: match(line.slice(0, most)), seen: most };
	};
}

/** How many parts of an expression are repeated without an upper limit, or ten times and more. */
function repeatsIn(pattern: string): number {
	const signs = pattern.replace(/\\[^]/g, "x").replace(/\[[^\]]*\]/g, "x");
	return signs.match(/[*+]|\{\d+,(?:\d{2,})?\}/g)?.length ?? 0;
}

/**
 * Without ".*" at its ends: it says nothing about whether a line matches, and lets RegExp go along the rest of
 * the line from every place in it. Of ".+" one sign has to be there.
 */
function withoutOpenEnds(pattern: string): string {
	return pattern
		.replace(/^\.([*+])\??/, (_all, times: string) => (times === "+" ? "." : ""))
		.replace(/^((?:[^\\]|\\[^])*?)\.([*+])\??$/, (_all, before: string, times: string) => before + (times === "+" ? "." : ""));
}

/** One way to write a word, as an expression of a fixed length: what is found first then also ends first. */
interface Spelling {
	source: string;
	length: number;
}

/** A part of an expression: a word in all its spellings, at least so many signs of any kind, one sign repeated, or an end of the line. */
type Part = { spellings: Spelling[] } | { gap: number } | { sign: string; min: number; max: number } | { edge: "^" | "$" };

interface Step {
	/** At least so many signs of any kind stand between this word and the one before; null when it is the first and none may. */
	gap: number | null;
	spellings: { length: number; next: RegExp; here: RegExp }[];
}

/** Words that follow each other in a line. */
interface Chain {
	/** The match begins where the line does, and ends where it does. */
	start: boolean;
	end: boolean;
	steps: Step[];
	/** At least so many signs behind the last word; null when none may. */
	rest: number | null;
}

interface Words {
	/** One of them is enough: "a.*b|c.*d". */
	chains: Chain[];
	/** A word can be a sign that ends a line, and "." none: such a line is left to RegExp. */
	takesLineEnd: boolean;
}

/** The signs "." does not take. (A line feed is in no line.) */
const LINE_END = /[\r\u2028\u2029]/;
/** More spellings of one word than this are not looked for one by one: "(a|b)(c|d)" has four, and "notes?" two. */
const MAX_SPELLINGS = 64;

/** What an expression says when it is only words with gaps between them, and null for any other. */
function wordsOf(pattern: string): Words | null {
	const read = new Reader(pattern);
	const chains: Chain[] = [];
	for (const parts of read.alternatives(false) ?? []) {
		const chain = chainOf(parts);
		if (!chain) return null;
		chains.push(chain);
	}
	return chains.length > 0 && read.gaps ? { chains, takesLineEnd: read.takesLineEnd } : null;
}

/** Reads an expression from left to right; null from any of its functions means that it is more than words and gaps. */
class Reader {
	private i = 0;
	takesLineEnd = false;
	gaps = false;

	constructor(private pattern: string) {}

	/** What stands between the "|" up to the end, or up to the ")" of a group. */
	alternatives(inGroup: boolean): Part[][] | null {
		const all: Part[][] = [];
		for (;;) {
			const parts = this.sequence();
			if (!parts) return null;
			all.push(parts);
			const c = this.pattern[this.i++];
			if (c === (inGroup ? ")" : undefined)) return all;
			if (c !== "|") return null;
		}
	}

	private sequence(): Part[] | null {
		const parts: Part[] = [];
		while (this.i < this.pattern.length && !"|)".includes(this.pattern[this.i])) {
			const part = this.part();
			if (!part) return null;
			parts.push(part);
		}
		return parts;
	}

	private part(): Part | null {
		const c = this.pattern[this.i];
		if (c === "^" || c === "$") {
			this.i++;
			return { edge: c };
		}
		if (c === "(") return this.group();
		const sign = this.sign();
		if (!sign) return null;
		const times = quantifierAt(this.pattern, this.i);
		if (!times) return { spellings: [sign] };
		this.i += times.length;
		if (this.pattern[this.i] === "?") this.i++;
		if (sign.length === 0) return null;
		if (times.min === times.max) return { spellings: [repeated(sign.source, times.min)] };
		if (sign.source !== "." || times.max !== Infinity) return { sign: sign.source, min: times.min, max: times.max };
		this.gaps = true;
		return { gap: times.min };
	}

	/** "(a|b)", "(?:a|b)" and "(a|b)?": the spellings of all that is in it. A group that is repeated, or has a gap in it, is more than a word. */
	private group(): Part | null {
		const opening = /^\((?:\?:|(?!\?))/.exec(this.pattern.slice(this.i, this.i + 3));
		if (!opening) return null;
		this.i += opening[0].length;
		const all = this.alternatives(true);
		if (!all) return null;
		const perhaps = /^\?\??/.exec(this.pattern.slice(this.i, this.i + 2))?.[0].length ?? 0;
		this.i += perhaps;
		if (quantifierAt(this.pattern, this.i)) return null;
		const spellings: Spelling[] = perhaps ? [{ source: "", length: 0 }] : [];
		for (const parts of all) {
			const word = spelledOut(parts);
			if (!word || spellings.length + word.length > MAX_SPELLINGS) return null;
			spellings.push(...word);
		}
		return { spellings };
	}

	/** One sign, a class of signs, or the place between a word and what is none. */
	private sign(): Spelling | null {
		const source = /^(?:\\(?:[bBwWdDsStrnfv]|[^a-zA-Z0-9])|\[\^?(?:\\[^]|[^\]\\])+\]|[^\\[(){*+?])/.exec(this.pattern.slice(this.i))?.[0];
		if (!source) return null;
		this.i += source.length;
		if (/^\\b$/i.test(source)) return { source, length: 0 };
		if (["\r", "\u2028", "\u2029"].some((end) => new RegExp(`^${source}$`, "i").test(end))) this.takesLineEnd = true;
		return { source, length: 1 };
	}
}

const repeated = (sign: string, times: number): Spelling => ({ source: `${sign}{${times}}`, length: times });

/** The spellings of words that stand directly behind each other, or null when there is something else among them. */
function spelledOut(parts: Part[]): Spelling[] | null {
	let all: Spelling[] = [{ source: "", length: 0 }];
	for (const part of parts) {
		let next: Spelling[];
		if ("spellings" in part) next = part.spellings;
		else if ("sign" in part && part.max - part.min < MAX_SPELLINGS) next = Array.from({ length: part.max - part.min + 1 }, (_, n) => repeated(part.sign, part.min + n));
		else return null;
		if (all.length * next.length > MAX_SPELLINGS) return null;
		all = all.flatMap((a) => next.map((b) => ({ source: a.source + b.source, length: a.length + b.length })));
	}
	return all;
}

/** The parts between two "|" as words with gaps between them, or null. */
function chainOf(all: Part[]): Chain | null {
	const parts = [...all];
	const isEdge = (part: Part | undefined, edge: string) => part !== undefined && "edge" in part && part.edge === edge;
	const start = isEdge(parts[0], "^");
	if (start) parts.shift();
	const end = isEdge(parts[parts.length - 1], "$");
	if (end) parts.pop();
	// Beside a gap, or an end that is open, more of a repeated sign is no more than what may stand there anyway: "\d+.*" is "\d.*".
	const open = (k: number) => (k < 0 ? !start : k === parts.length ? !end : "gap" in parts[k]);
	for (let k = 0; k < parts.length; k++) {
		const part = parts[k];
		if (!("sign" in part) || !(open(k - 1) || open(k + 1))) continue;
		parts.splice(k, 1, ...(part.min > 0 ? [{ spellings: [repeated(part.sign, part.min)] }] : []));
		// The one before may stand beside the gap now.
		k = -1;
	}
	const chain: Chain = { start, end, steps: [], rest: null };
	for (let k = 0; k < parts.length; ) {
		const from = k;
		let gap = 0;
		for (let part = parts[k]; part && "gap" in part; part = parts[++k]) gap += part.gap;
		const between = k > from ? gap : null;
		const word = k;
		while (k < parts.length && !("gap" in parts[k])) k++;
		if (k === word) {
			chain.rest = between;
			break;
		}
		const spellings = spelledOut(parts.slice(word, k));
		if (!spellings) return null;
		chain.steps.push({ gap: between, spellings: spellings.map((s) => ({ length: s.length, next: new RegExp(s.source, "gi"), here: new RegExp(s.source, "iy") })) });
	}
	return chain;
}

/** Where the first of the chains begins in the line, or -1. */
function findWords(words: Words, line: string): number {
	let first = -1;
	for (const chain of words.chains) {
		const at = findChain(chain, line);
		if (at >= 0 && (first < 0 || at < first)) first = at;
	}
	return first;
}

function findChain(chain: Chain, line: string): number {
	if (!LINE_END.test(line)) return findIn(chain, line);
	// No gap reaches over the end of a line, and no word has one.
	for (let from = 0; from <= line.length && !(chain.start && from > 0); ) {
		const next = line.slice(from).search(LINE_END);
		const end = next < 0 ? line.length : from + next;
		const at = chain.end && end < line.length ? -1 : findIn(chain, line.slice(from, end));
		if (at >= 0) return from + at;
		from = end + 1;
	}
	return -1;
}

function findIn(chain: Chain, text: string): number {
	let first = -1;
	let at = 0;
	for (const [k, step] of chain.steps.entries()) {
		const from = at + (step.gap ?? 0);
		const atStart = k === 0 && chain.start && step.gap === null;
		const atEnd = k === chain.steps.length - 1 && chain.end && chain.rest === null;
		let begins = -1;
		let ends = Infinity;
		for (const spelling of step.spellings) {
			let place: number;
			if (atStart || atEnd) {
				place = atEnd ? text.length - spelling.length : 0;
				spelling.here.lastIndex = Math.max(0, place);
				if (place < from || (atStart && place !== 0) || !spelling.here.test(text)) continue;
			} else {
				spelling.next.lastIndex = from;
				const found = spelling.next.exec(text);
				if (!found) continue;
				place = found.index;
			}
			if (place + spelling.length < ends) [begins, ends] = [place, place + spelling.length];
		}
		if (begins < 0) return -1;
		if (k === 0) first = begins;
		at = ends;
	}
	if (at + (chain.rest ?? 0) > text.length) return -1;
	// "^$" is the empty line only.
	if (chain.steps.length === 0 && chain.start && chain.end && chain.rest === null && text !== "") return -1;
	return Math.max(0, first);
}
