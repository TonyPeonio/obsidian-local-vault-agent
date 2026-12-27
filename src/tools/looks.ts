import { isLetter, type Part } from "./expression";

/**
 * How long RegExp can take for a line at most, known before it is asked: how many looks at a sign it can need. It goes
 * one way through an expression after the other, from each place of the line and with each length of each repeat. So
 * the ways that lead to a repeat are multiplied by the lengths it can have, and each of them costs a look: for
 * "\w+ ?\w+ met" in a word of 1,000 letters 1,000 places, times 1,000 lengths, times two, times 1,000 lengths. For
 * "budget.{0,200}agreed" it is never more than the length of the line times 200, and some looks for the words.
 *
 * That is far too many for most lines, so the line is asked as well, when it has to be:
 * - Behind a word only those ways go on that lead to one of the places where it stands: at most as many as there are
 *   ways to the same place, times the number of its places.
 * - A repeat gets no longer than the longest row of its signs: "\w+" is a word in prose, and all of an embedded picture.
 * - When none of its signs can come next, as in "\w+\s", only the whole row leads on, and not each part of it.
 */
export interface Looks {
	/** The most looks for any line of this length; Infinity when there can be more than MOST_LOOKS. */
	atLength(length: number): number;
	/** The most for this line. */
	inLine(line: string): number;
}

/** So many looks RegExp has in some milliseconds: each takes it one to four millionths of one. */
export const FEW_LOOKS = 5_000_000;
/** And so many in less than half a second. More are not counted. */
export const MOST_LOOKS = 100_000_000;

/** More parts than this are not counted, with those of a repeated group in each round: counting must not take long itself. */
const MOST_PARTS = 150;
/** A repeat of up to so many times is not measured in the line. */
const FEW = 10;

/** The ways that lead to one point of the expression: all of them, and how many of them at most to the same place of the line. */
interface Ways {
	all: number;
	same: number;
}
const NONE: Ways = { all: 0, same: 0 };

/** What is known of a line, or the worst when it was not asked. */
interface Line {
	length: number;
	/** In how many places a word stands. */
	places(word: string[]): number;
	/** How many signs in a row this one takes at most. */
	longest(sign: string): number;
	/** Whether no sign of the line is taken by both. */
	apart(sign: string, other: string): boolean;
}

export function looksFor(whole: Part): Looks {
	const words = new Map<string[], RegExp>();
	const seen = new Uint8Array(0x10000);
	const takers = new Map<string, Taker>();
	const taker = (sign: string): Taker => {
		let takes = takers.get(sign);
		if (!takes) takers.set(sign, (takes = takerOf(sign)));
		return takes;
	};
	const placesIn = (line: string, word: string[]): number => {
		// Nearly every sign can be one of a class.
		if (!word.some(isLetter)) return line.length;
		let re = words.get(word);
		if (!re) words.set(word, (re = new RegExp(word.join(""), "gi")));
		return placesOf(line, re, word.length);
	};
	return {
		atLength: (length) => new Count({ length, places: () => length, longest: () => length, apart: () => false }).of(whole),
		inLine: (line) => {
			// The words are found quickly, and are often all that has to be known.
			const known: Line = { length: line.length, places: once((word: string[]) => placesIn(line, word)), longest: () => line.length, apart: () => false };
			const looks = new Count(known).of(whole);
			if (looks <= FEW_LOOKS) return looks;
			known.longest = once((sign: string) => (sign === "." ? line.length : longestRow(line, taker(sign))));
			let signs: number[] | undefined;
			known.apart = (sign, other) => {
				const [a, b] = [taker(sign), taker(other)];
				return !(signs ??= signsIn(line, seen)).some((code) => a(code) && b(code));
			};
			return new Count(known).of(whole);
		},
	};
}

/** One count, for one line. */
class Count {
	private looks = 0;
	private parts = 0;

	constructor(private line: Line) {}

	of(whole: Part): number {
		const start: Ways = { all: this.line.length + 1, same: 1 };
		for (const part of whole.is === "choice" ? whole.parts : [whole]) this.outermost(part.is === "row" ? part.parts : [part], start);
		return this.looks;
	}

	private cost(looks: number): void {
		this.looks += looks;
		if (this.looks > MOST_LOOKS) this.looks = Infinity;
	}

	/** RegExp is done with the first way that comes to the end, so what can be left out there is gone through once. */
	private outermost(row: Part[], start: Ways): void {
		let end = row.length;
		for (let part = row[end - 1]; part?.is === "repeat" && part.min === 0; part = row[end - 1]) end--;
		if (this.along(row.slice(0, end), start, true).all > 0) this.along(row.slice(end), { all: 1, same: 1 });
	}

	/** The ways that go on behind all these parts, of those that lead to the first. */
	private along(row: Part[], ways: Ways, outermost = false): Ways {
		for (let k = 0; k < row.length && ways.all > 0; k++) ways = this.behind(row[k], ways, row.slice(k + 1), outermost);
		return ways;
	}

	/** The ways that go on behind a part; none when there have been too many looks. */
	private behind(part: Part, ways: Ways, rest?: Part[], outermost?: boolean): Ways {
		if (++this.parts > MOST_PARTS) this.looks = Infinity;
		let on = ways;
		if (part.is === "word") {
			// (RegExp compares four letters at a time.)
			this.cost(ways.all * Math.ceil(part.signs.length / 4));
			on = { all: Math.min(ways.all, ways.same * this.line.places(part.signs)), same: ways.same };
		} else if (part.is === "place") {
			this.cost(ways.all);
			if (part.which === "^" || part.which === "$") on = { all: Math.min(ways.all, ways.same), same: ways.same };
		} else if (part.is === "row") on = this.along(part.parts, ways);
		else if (part.is === "ahead") this.behind(part.part, ways);
		else if (part.is === "choice") on = sum(part.parts.map((one) => this.behind(one, ways)));
		else if (part.is === "other") {
			// ("\1" can be as long as the line. What a look behind costs is not known here.)
			this.cost(part.part ? Infinity : ways.all * this.line.length);
			on = { all: ways.all, same: ways.all };
		} else {
			const sign = oneSign(part.part);
			on = sign ? this.repeated(sign, part.min, part.max, ways, rest, outermost) : this.rounds(part.part, part.min, part.max, ways);
		}
		return this.looks === Infinity ? NONE : on;
	}

	private repeated(sign: string, min: number, max: number, ways: Ways, rest?: Part[], outermost?: boolean): Ways {
		const most = max <= FEW ? max : Math.min(max, this.line.longest(sign));
		const lengths = Math.max(0, most - min + 1);
		this.cost(ways.all * (most + 1));
		const same = Math.min(ways.all, ways.same * lengths);
		if (lengths > 1 && rest && this.looks < Infinity) {
			const looking = rest.length === 0 && outermost ? 1 : this.lookingBehind(sign, rest);
			this.cost(ways.all * lengths * looking);
			if (looking > 0) return { all: ways.all, same };
		}
		return { all: ways.all * lengths, same };
	}

	/** When only a whole row of the sign leads on, because what has to come next is something else: how many parts have to look at the next sign to say so. Else none. */
	private lookingBehind(sign: string, rest: Part[]): number {
		let looking = 0;
		for (const part of rest) {
			looking++;
			if (part.is === "place") continue;
			const next = part.is === "word" ? part.signs[0] : part.is === "repeat" ? oneSign(part.part) : null;
			if (next === null || !this.line.apart(sign, next)) return 0;
			if (part.is === "word" || (part.is === "repeat" && part.min > 0)) return looking;
		}
		return 0;
	}

	private rounds(part: Part, min: number, max: number, ways: Ways): Ways {
		const ends = [min === 0 ? ways : NONE];
		for (let round = 1; round <= max && ways.all > 0; round++) {
			ways = this.behind(part, ways);
			if (round >= min) ends.push(ways);
		}
		return sum(ends);
	}
}

const sum = (ways: Ways[]): Ways => ways.reduce((a, b) => ({ all: a.all + b.all, same: a.same + b.same }));

/** The sign that is repeated, when it is only one. */
const oneSign = (part: Part): string | null => (part.is === "word" && part.signs.length === 1 ? part.signs[0] : null);

/** Asks for each thing once. */
function once<T>(ask: (about: T) => number): (about: T) => number {
	const known = new Map<T, number>();
	return (about) => {
		let answer = known.get(about);
		if (answer === undefined) known.set(about, (answer = ask(about)));
		return answer;
	};
}

/** In how many places of a line a word of so many signs stands, those that overlap included: "ana" is in "banana" twice. */
function placesOf(line: string, word: RegExp, length: number): number {
	if (length === 1) return line.match(word)?.length ?? 0;
	let all = 0;
	word.lastIndex = 0;
	for (let found = word.exec(line); found; found = word.exec(line)) {
		all++;
		word.lastIndex = found.index + 1;
	}
	return all;
}

/** Whether the sign with this number is one that is meant. */
export type Taker = (code: number) => boolean;

export function takerOf(sign: string): Taker {
	const re = new RegExp(`^(?:${sign})$`, "i");
	/** 1 for yes and 2 for no, once RegExp was asked. */
	const answers = new Uint8Array(0x10000);
	return (code) => (answers[code] ||= re.test(String.fromCharCode(code)) ? 1 : 2) === 1;
}

/** How many signs in a row are taken at most. It looks from the end of a row that would be the longest so far, so that most of a short one is left out. */
export function longestRow(line: string, takes: Taker): number {
	let longest = 0;
	for (let from = 0; from + longest < line.length; ) {
		let at = from + longest;
		while (at >= from && takes(line.charCodeAt(at))) at--;
		if (at < from) {
			at = from + longest + 1;
			while (at < line.length && takes(line.charCodeAt(at))) at++;
			longest = at - from;
		}
		from = at + 1;
	}
	return longest;
}

/** The different signs of a line. `seen` has a place for each sign there is, all of them empty, and is given back like that. */
function signsIn(line: string, seen: Uint8Array): number[] {
	const signs: number[] = [];
	for (let i = 0; i < line.length; i++) {
		const code = line.charCodeAt(i);
		if (seen[code]) continue;
		seen[code] = 1;
		signs.push(code);
	}
	for (const code of signs) seen[code] = 0;
	return signs;
}
