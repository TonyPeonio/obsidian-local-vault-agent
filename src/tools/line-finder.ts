/**
 * Where in a line a regular expression of the model matches. It runs on the UI thread, where nothing can
 * interrupt it, and RegExp tries every way to divide a line: ".*meeting.*anna.*invoice" on a transcript that is
 * one paragraph of 10,000 characters, with many meetings and no invoice, can take it more than a minute.
 *
 * So what is only words one behind the other, with anything between them, is looked for here without that: the
 * first word, behind it the second, and so on. There is no need to go back, because whatever follows a later
 * place of a word follows the first one too. That takes one look along the line for each word, and says yes to
 * the same lines.
 *
 * For any other expression there are two ways, and both find the same place:
 * - RegExp. It gets a few places of the line at a time, so that it can be stopped between them. looks.ts counts
 *   beforehand that those few cannot take long themselves.
 * - steady-finder.ts, which goes along the line once and follows all ways at the same time.
 * Which one is quicker depends on the expression and on the line: RegExp by a hundred times for two names near each
 * other in a page of prose, and the other one by far more for a padded row of a table. So it is tried. Now and then both
 * get the same line, and whichever was quicker has the next ones. Because both find the same, the clock decides only how
 * long a search takes, and never what it finds.
 *
 * What only RegExp knows, "\1" and a look behind, is left to it alone. When a line takes it too long it gets the first
 * half of it, or the half of that, and so on. Only there the clock has a say in what is found.
 */

import { neededWords, quantifierAt, readExpression } from "./expression";
import { isWide, looksFor } from "./looks";
import { steadyFinder } from "./steady-finder";

/** Except for words with gaps, never more than this much of one line is searched. */
export const MAX_REGEX_LINE = 10_000;
/** RegExp gets a line whole when that cannot take long. Else it gets so many places of it at a time, or fewer when there is much to do in each of them. */
const PLACES = [64, 16, 4, 1];
/** So many looks at a sign it takes in a millisecond, and hardly ever fewer than half of them. */
export const LOOKS_IN_MS = 500_000;
/** What it gets at a time takes no more than this share of the time that is left. Only a single place may take more. */
const STEP = 1 / 4;
/** What a line of no more signs can take at most is counted once for all lines of its length. */
const SHORT = 256;
/** So long RegExp may take for a line that can also be looked through without it. */
const NOT_ALONE_MS = 20;
/** And so long when it cannot. The first half of the line then has half the time, and so on. */
const ALONE_MS = 100;
/** But no part has less than this: a short one is finished in it even while the computer has other things to do. */
const PART_MS = 10;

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
	const expression = readExpression(shorter);
	const byRegExp = regExpInSteps(shorter);
	/** For the first part of a line. What reaches the end of it is no match: neither the line ends there nor, perhaps, a word. */
	const beforeEnd = regExpInSteps(`(?:${shorter})(?=[^])`);
	const steady = expression && steadyFinder(expression);
	const needed = expression ? neededWords(expression.whole).map((word) => new RegExp(word, "i")) : [];
	const walk = (text: string) => steady?.find(text, text.length) ?? -1;
	const either = quickerOf((text) => {
		const { at, seen } = byRegExp(text, NOT_ALONE_MS);
		return at < 0 && seen < text.length ? walk(text) : at;
	}, walk);
	const toEnd = shorter.replace(/\\[^]/g, "").includes("$");
	return (line) => {
		if (words && !(words.takesLineEnd && LINE_END.test(line))) return { at: findWords(words, line), seen: line.length };
		const text = line.length > MAX_REGEX_LINE ? line.slice(0, MAX_REGEX_LINE) : line;
		const seen = text.length;
		// In a search of many notes nearly every line lacks one of them.
		if (needed.some((word) => !word.test(text))) return { at: -1, seen };
		if (!steady) return firstPart(text, seen === line.length ? byRegExp : beforeEnd, beforeEnd);
		// ("$" is not where a line is cut.)
		return { at: seen < line.length && toEnd ? steady.find(line, seen) : either(text), seen };
	};
}

/** What is only made when it is needed. */
function once<T>(make: () => T): () => T {
	let made: { it: T } | undefined;
	return () => (made ??= { it: make() }).it;
}

/** RegExp on a line for so many milliseconds. When they are not enough no match begins before the place up to which it has `seen` the line. */
type InSteps = (text: string, ms: number) => FoundInLine;

export function regExpInSteps(source: string): InSteps {
	const looks = once(() => looksFor(readExpression(source)));
	const made = (pattern: string, flags: string) =>
		once(() => {
			const re = new RegExp(pattern, flags);
			// It is translated into what the processor understands when it is used for the second time. Until then it is ten times as slow.
			re.test("");
			return re;
		});
	const whole = made(source, "gi");
	/** Where the first match begins that is not before this place. */
	const firstFrom = (text: string, place: number) => {
		whole().lastIndex = place;
		return whole().exec(text)?.index ?? -1;
	};
	/** Each tells whether a match begins at `lastIndex` or at one of the next places, so many together. */
	const near = PLACES.map((places) => made(`[^]{0,${places - 1}}?(?:${source})`, "iy"));
	const compares = /\\[1-9k]/.test(source);
	/** The looks from a place of any line of so many signs. */
	const short: number[] = [];
	return (line, ms) => {
		// Most lines of a vault are short, and RegExp has nearly every one of them faster than it is looked at more closely.
		if (line.length <= SHORT) {
			const any = (short[line.length] ??= looks().most(line, Infinity));
			if (any * (line.length + 1) <= ms * LOOKS_IN_MS * STEP) return { at: firstFrom(line, 0), seen: line.length };
		}
		// "\1" takes fifty times as long in a line that is kept in two bytes a sign, and each line of a note is when there is one dash in the note. Put together anew it is not.
		const text = compares && !isWide(line) ? line.split("").join("") : line;
		const { length } = text;
		const step = ms * LOOKS_IN_MS * STEP;
		const most = looks().most(text, step / PLACES[0]);
		if (most * (length + 1) <= step) return { at: firstFrom(text, 0), seen: length };
		let each: Float64Array | null = null;
		/** The looks from so many places together, this one and the next. */
		const looksFrom = (place: number, places: number) => {
			if (!each) return places * most;
			let all = 0;
			for (let at = place; at < place + places && at <= length; at++) all += each[at];
			return all;
		};
		let left = ms;
		let now = performance.now();
		for (let place = 0; place <= length; ) {
			const may = left * LOOKS_IN_MS;
			// To count for each place takes a while itself, and is only needed when a single one could be too much.
			if (most > may) each ??= looks().each(text);
			const few = PLACES.findIndex((places) => looksFrom(place, places) <= may * STEP);
			const k = few < 0 ? PLACES.length - 1 : few;
			const needs = looksFrom(place, PLACES[k]);
			// (A match can also begin behind the last sign. When there is no time for that place, not all of the line was seen.)
			if (needs > may) return { at: -1, seen: Math.max(0, Math.min(place, length - 1)) };
			const re = near[k]();
			re.lastIndex = place;
			if (re.test(text)) return { at: firstFrom(text, place), seen: length };
			place += PLACES[k];
			const before = now;
			now = performance.now();
			// (When it took much longer than so many looks can, the computer had something else to do.)
			left -= Math.min(now - before, (2 * needs) / LOOKS_IN_MS);
		}
		return { at: -1, seen: length };
	};
}

/** As much of a line as RegExp is quick with: all of it, or its first half, and so on. */
function firstPart(text: string, byRegExp: InSteps, beforeEnd: InSteps): FoundInLine {
	let most = 0;
	for (let part = text, ms = ALONE_MS; ; part = part.slice(0, part.length >> 1), ms = Math.max(ms / 2, PART_MS)) {
		const { at, seen } = (part === text ? byRegExp : beforeEnd)(part, ms);
		if (at >= 0) return { at, seen: text.length };
		most = Math.max(most, seen);
		if (seen === part.length) return { at, seen: most };
	}
}

type Find = (text: string) => number;

/** Both have the same lines until they took so many milliseconds for them: a clock may be right only to a tenth of one. */
const BOTH_MS = 1;
/** Then the quicker one has the lines for so many times as long as that took. */
const TIMES_ALONE = 10;

/**
 * Two ways to look for the same thing as one: whichever was quicker when both had the same lines. That is tried again
 * all the time, because the next note can be a table and not prose, but it never takes more than a tenth of the time.
 */
export function quickerOf(one: Find, other: Find): Find {
	let [quicker, slower] = [one, other];
	let isFirst = true;
	/** How long each took for the lines that both had. */
	let [took, slowerTook] = [0, 0];
	/** For so many milliseconds of its work the quicker one still has the lines alone. */
	let alone = 0;
	return (text) => {
		const started = performance.now();
		const at = quicker(text);
		const done = performance.now();
		if (alone > 0) {
			alone -= done - started;
			return at;
		}
		slower(text);
		// The first line says nothing: most of its time went into getting ready.
		if (isFirst) {
			isFirst = false;
			return at;
		}
		took += done - started;
		slowerTook += performance.now() - done;
		if (took + slowerTook < BOTH_MS) return at;
		alone = (took + slowerTook) * TIMES_ALONE;
		if (slowerTook < took) [quicker, slower] = [slower, quicker];
		took = slowerTook = 0;
		return at;
	};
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
