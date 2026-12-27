import type { Expression, Part } from "./expression";

/**
 * How long RegExp can take for a line, known before it is asked: how many looks at a sign it needs from one place of the
 * line. It tries every way through the expression until one comes to its end. For "\w+ ?\w+ met" at the beginning of a
 * word of 1,000 letters that is 1,000 lengths for the first repeat, and for each of them up to 1,000 for the second one.
 *
 * They are added up from the last part of the expression to the first, and for each part from the last place of the line
 * to the first. So what the rest of the expression costs behind a part is always known already:
 * - A letter or a class costs one look, and when it stands there what the rest costs one place further on.
 * - A repeat costs what the rest costs behind each length that it can have there, all of them together.
 * - A choice costs what is in it, all of it together.
 *
 * RegExp can need less, because it stops at the first match, but never more. Where that is not easy to say too much is
 * counted: a look ahead or behind is always fulfilled, "\1" is as long as its group can be, and a group that may be
 * repeated a hundred times may be repeated for ever.
 *
 * To count for every line would take longer than the search. Nearly always it is enough to do it once, for a line in
 * which every sign fits everywhere, and to know how long the line is and how many signs of a kind stand in a row in it:
 * in prose no word has more than thirty letters.
 */
export interface Looks {
	/** No place of this line takes more than this. The signs of the line are only read when its length alone would allow more than `enough`. */
	most(line: string, enough: number): number;
	/** What each place of this line takes. (The next line gets the same list.) */
	each(line: string): Float64Array;
}

/** So many are as good as any number. */
const MANY = 1e9;
/** In a line with a sign that Latin does not have, such as a dash or a curly quote, each sign of a "\1" takes as long as so many looks. */
const WIDE_SAME = 50;
/** The rounds of a repeated group are counted one by one as long as the expression does not have more steps than this. */
const MOST_STEPS = 100;
/** So many groups without a limit may be in each other. Each of them doubles the work of counting. */
const MOST_INSIDE = 2;
/** There is room for a line of so many signs at first. */
const SHORT = 256;

/** Two numbers behind those of all signs: for no sign, at the end of a line, and for one that fits everywhere. */
const NONE = 0x10000;
const ANY = 0x10001;

/** A letter or a class of the expression. */
interface Sign {
	source: string;
	/** 1 at the number of each sign that it takes. */
	takes: Uint8Array;
	/** So many of them stand in a row in the line, at most. */
	row: number;
}

/** Counted for an expression that could not be read, should RegExp learn something new one day: five times any number of any signs. So it gets the first signs of a line, and not a line that takes it minutes. */
const UNREAD: Part = { is: "row", parts: Array.from({ length: 5 }, () => ({ is: "repeat", part: { is: "word", signs: ["[^]"] }, min: 0, max: Infinity })) };

/** Counts what a part of the expression and all behind it takes, from each of the places `to` down to `from`. It is already known for the places behind them, and for what comes behind the part. */
type Step = (from: number, to: number) => void;

/** The looks for an expression, or for null when it could not be read. */
export function looksFor(expression: Expression | null): Looks {
	const whole = expression?.whole ?? UNREAD;
	const signs = new Signs();
	const known = new Map<string, number>();
	let counter = new Counter(whole, SHORT, signs);
	const count = (line: string | null, length: number) => {
		if (length > counter.longest) counter = new Counter(whole, roundedUp(length), signs);
		return counter.count(line, length);
	};
	/** For any line that is not longer and has no longer rows than this one. Both are rounded up to 2, 4, 8 and so on: then most lines are like one that was already counted. */
	const anyLike = (line: string) => {
		const length = roundedUp(line.length);
		for (const sign of signs.repeated) sign.row = Math.min(length, roundedUp(sign.row));
		const key = [length, signs.wide, ...[...signs.repeated].map((sign) => sign.row)].join();
		let most = known.get(key);
		if (most === undefined) known.set(key, (most = count(null, length).reduce((a, b) => Math.max(a, b), 0)));
		return most;
	};
	return {
		most: (line, enough) => {
			for (const sign of signs.repeated) sign.row = Infinity;
			signs.wide = true;
			const most = anyLike(line);
			if (most <= enough) return most;
			signs.read(line);
			return anyLike(line);
		},
		each: (line) => {
			signs.read(line);
			return count(line, line.length);
		},
	};
}

const roundedUp = (n: number): number => (n > 1 && n < Infinity ? 2 ** Math.ceil(Math.log2(n)) : n);

/** The signs of an expression, and what is known of them for a line. */
class Signs {
	private all = new Map<string, Sign>();
	/** Those that are repeated. */
	readonly repeated = new Set<Sign>();
	/** Whether the line has a sign that Latin does not have. */
	wide = true;
	/** 1 at the numbers that were looked up for all of them. */
	private known = new Uint8Array(ANY + 1);

	get(source: string): Sign {
		let sign = this.all.get(source);
		if (!sign) {
			sign = { source, takes: new Uint8Array(ANY + 1), row: Infinity };
			sign.takes[ANY] = 1;
			this.all.set(source, sign);
		}
		return sign;
	}

	/** Looks up which signs of a line they take, and how many of them in a row. */
	read(line: string): void {
		this.wide = isWide(line);
		for (let at = 0; at < line.length; at++) {
			const number = line.charCodeAt(at);
			if (this.known[number]) continue;
			this.known[number] = 1;
			for (const { source, takes } of this.all.values()) if (new RegExp(`^(?:${source})$`, "i").test(line[at])) takes[number] = 1;
		}
		for (const sign of this.repeated) {
			const { takes } = sign;
			let [row, longest] = [0, 0];
			for (let at = 0; at < line.length; at++) {
				row = takes[line.charCodeAt(at)] ? row + 1 : 0;
				if (row > longest) longest = row;
			}
			sign.row = longest;
		}
	}
}

class Counter {
	private steps: Step[] = [];
	/** Those of parts for which it does not matter what comes behind them. They are counted before the others. */
	private apart: Step[] = [];
	/** Where the group of a "\1" can be. */
	private places = new Map<Part, Float64Array>();
	/** So many there are, with those of repeated groups. */
	private made = 0;
	private first: Float64Array;
	/** The numbers of the signs of the line, and how many there are. */
	private line: Uint32Array;
	private length = 0;
	/** One for each look behind, which reads the line the other way round. */
	private others: Counter[] = [];
	/** So many groups that are repeated without a limit are around the part that is read. */
	private inside = 0;

	constructor(whole: Part, readonly longest: number, private signs: Signs, private reversed = false) {
		this.line = new Uint32Array(longest + 1);
		this.first = this.before(whole, this.list());
	}

	/** The looks from each place of a line whose signs were read, or for null of one with any sign everywhere. */
	count(text: string | null, length: number): Float64Array {
		const { line, first } = this;
		this.length = length;
		for (let at = 0; at < length; at++) line[at] = text === null ? ANY : text.charCodeAt(this.reversed ? length - 1 - at : at);
		line[length] = NONE;
		for (const other of this.others) other.count(text, length);
		first.fill(0);
		for (const count of this.apart) count(0, length);
		for (const count of this.steps) count(0, length);
		return first;
	}

	private list(): Float64Array {
		return new Float64Array(this.longest + 3);
	}

	/** Adds a step and gives the list that it fills. (Each kind of step has a loop of its own: one loop that calls a function for each place is ten times as slow.) */
	private step(count: (looks: Float64Array, from: number, to: number) => void): Float64Array {
		const looks = this.list();
		this.steps.push((from, to) => count(looks, from, to));
		this.made++;
		return looks;
	}

	/** For what cannot be counted. */
	private tooMany(): Float64Array {
		return this.step((looks, from, to) => looks.fill(MANY, from, to + 1));
	}

	/** The looks of two together. */
	private both(one: Float64Array, other: Float64Array): Float64Array {
		return this.step((looks, from, to) => {
			for (let at = from; at <= to; at++) looks[at] = Math.min(MANY, one[at] + other[at]);
		});
	}

	/** The looks for a part and what comes behind it, when those for what comes behind it are `rest`. */
	private before(part: Part, rest: Float64Array): Float64Array {
		if (part.is === "row") return part.parts.reduceRight((behind, one) => this.before(one, behind), rest);
		if (part.is === "word") return this.word(part.signs, rest);
		if (part.is === "place") return this.place(part.which, rest);
		if (part.is === "choice") return part.parts.map((one) => this.before(one, rest)).reduce((all, one) => this.both(all, one));
		if (part.is === "ahead") return this.both(this.alone(part.part, 0), rest);
		if (part.is === "before") {
			const other = new Counter(otherWayRound(part.part), this.longest, this.signs, !this.reversed);
			this.others.push(other);
			return this.step((looks, from, to) => {
				for (let at = to; at >= from; at--) looks[at] = Math.min(MANY, other.first[this.length - at] + rest[at]);
			});
		}
		if (part.is === "other") return this.sameAs(part.part, rest);
		const sign = oneSign(part.part);
		return sign ? this.repeated(sign, part.min, part.max, rest) : this.rounds(part.part, part.min, part.max, rest);
	}

	/** The looks for a part when so many come behind it in every place. */
	private alone(part: Part, behind: number): Float64Array {
		const { steps, inside } = this;
		[this.steps, this.inside] = [[], 0];
		const looks = this.before(part, this.list().fill(behind));
		this.apart.push(...this.steps);
		[this.steps, this.inside] = [steps, inside];
		return looks;
	}

	private word(signs: string[], rest: Float64Array): Float64Array {
		const { line } = this;
		const takes = signs.map((sign) => this.signs.get(sign).takes);
		return this.step((looks, from, to) => {
			for (let at = to; at >= from; at--) {
				let k = 0;
				while (k < takes.length && takes[k][line[at + k]]) k++;
				looks[at] = k < takes.length ? k + 1 : Math.min(MANY, k + rest[at + k]);
			}
		});
	}

	private place(which: string, rest: Float64Array): Float64Array {
		const { line } = this;
		const inWord = this.signs.get("\\w").takes;
		return this.step((looks, from, to) => {
			const any = line[0] === ANY;
			let behind = inWord[line[to]];
			for (let at = to; at >= from; at--) {
				const before = at > 0 ? inWord[line[at - 1]] : 0;
				const isHere = which === "^" ? at === 0 : which === "$" ? at === this.length : (before !== behind) === (which === "\\b");
				looks[at] = any || isHere ? Math.min(MANY, 1 + rest[at]) : 1;
				behind = before;
			}
		});
	}

	/** One sign that is repeated. */
	private repeated(source: string, min: number, max: number, rest: Float64Array): Float64Array {
		const { line } = this;
		const sign = this.signs.get(source);
		this.signs.repeated.add(sign);
		/** How many of the sign there are from a place on, and what the rest costs from there and from all places behind it, together. */
		const [rows, sums] = [this.list(), this.list()];
		return this.step((looks, from, to) => {
			if (to === this.length) rows[to + 1] = sums[to + 1] = sums[to + 2] = 0;
			for (let at = to; at >= from; at--) {
				// (Not yet for this place: in a repeated group `rest` can still change here.)
				if (at < this.length) sums[at + 1] = rest[at + 1] + sums[at + 2];
				const row = (rows[at] = sign.takes[line[at]] ? Math.min(sign.row, rows[at + 1] + 1) : 0);
				const most = Math.min(row, max);
				looks[at] = most < min ? most + 1 : Math.min(MANY, most + 1 + (min === 0 ? rest[at] : 0) + sums[at + Math.max(1, min)] - sums[at + most + 1]);
			}
		});
	}

	/** "\1": it is compared with as many signs as its group can be long. It can only be where that could be too, and then it ends where the rest is dearest. */
	private sameAs(group: Part | undefined, rest: Float64Array): Float64Array {
		/** MANY where the group can be. */
		const couldBe = group && (this.places.get(group) ?? this.alone(group, MANY));
		if (group && couldBe) this.places.set(group, couldBe);
		/** The most that the rest costs from a place or one behind it. */
		const dearest = this.list();
		let [longest, sign] = [Infinity, 1];
		return this.step((looks, from, to) => {
			if (to === this.length) {
				dearest[to + 1] = 0;
				if (group) longest = this.longestOf(group);
				sign = this.signs.wide ? WIDE_SAME : 1;
			}
			for (let at = to; at >= from; at--) {
				if (at < this.length) dearest[at + 1] = Math.max(rest[at + 1], dearest[at + 2]);
				const isHere = !couldBe || couldBe[at] === MANY;
				looks[at] = Math.min(MANY, 1 + Math.min(longest, this.length - at) * sign + Math.max(rest[at], isHere ? dearest[at + 1] : 0));
			}
		});
	}

	/** So many signs a part can take in this line, at most. */
	private longestOf(part: Part): number {
		if (part.is === "word") return part.signs.length;
		if (part.is === "row") return part.parts.reduce((all, one) => all + this.longestOf(one), 0);
		if (part.is === "choice") return Math.max(...part.parts.map((one) => this.longestOf(one)));
		if (part.is === "other") return part.part ? this.longestOf(part.part) : Infinity;
		if (part.is !== "repeat" || part.max === 0) return 0;
		const sign = oneSign(part.part);
		return sign ? Math.min(part.max, this.signs.get(sign).row) : part.max * (this.longestOf(part.part) || 1);
	}

	/** A group that is repeated. */
	private rounds(part: Part, min: number, max: number, rest: Float64Array): Float64Array {
		const fits = (rounds: number) => this.made + rounds * stepsOf(part) <= MOST_STEPS;
		let looks = rest;
		if (fits(max)) {
			for (let n = min; n < max; n++) looks = this.both(rest, this.before(part, looks));
		} else {
			looks = this.manyRounds(part, rest);
			// The rounds that have to be are among them. Only when such a round may take nothing there can be more.
			if (!fits(min)) return canBeNothing(part) ? this.tooMany() : looks;
		}
		for (let n = 0; n < min; n++) looks = this.before(part, looks);
		return looks;
	}

	/** A group that is repeated as often as there is one: behind each round comes the rest, or another round. */
	private manyRounds(part: Part, rest: Float64Array): Float64Array {
		if (this.inside === MOST_INSIDE) return this.tooMany();
		this.inside++;
		const { steps } = this;
		const looks = this.list();
		this.steps = [];
		const round = this.before(part, looks);
		const inRound = this.steps;
		this.steps = steps;
		this.inside--;
		steps.push((from, to) => {
			for (let at = to; at >= from; at--) {
				// A round that took nothing is the last: from the place where it began there is no other one.
				looks[at] = 0;
				for (const count of inRound) count(at, at);
				looks[at] = Math.min(MANY, rest[at] + round[at]);
				// But there is for those that began before it and come to this place.
				for (const count of inRound) count(at, at);
			}
		});
		return looks;
	}
}

/** Whether a line has a sign that Latin does not have. */
export const isWide = (line: string): boolean => /[^\0-\xff]/.test(line);

const oneSign = (part: Part): string | null => (part.is === "word" && part.signs.length === 1 ? part.signs[0] : null);

/** What a look behind asks for, as it is read from there to the beginning of the line. */
function otherWayRound(part: Part): Part {
	if (part.is === "word") return { is: "word", signs: [...part.signs].reverse() };
	if (part.is === "row") return { is: "row", parts: part.parts.map(otherWayRound).reverse() };
	if (part.is === "choice") return { is: "choice", parts: part.parts.map(otherWayRound) };
	if (part.is === "repeat") return { ...part, part: otherWayRound(part.part) };
	if (part.is === "ahead") return { is: "before", part: otherWayRound(part.part) };
	if (part.is === "before") return { is: "ahead", part: otherWayRound(part.part), wanted: true };
	if (part.is === "place") return { is: "place", which: part.which === "^" ? "$" : part.which === "$" ? "^" : part.which };
	return { is: "other", part: part.part && otherWayRound(part.part) };
}

/** With so many steps a part is counted at most. */
function stepsOf(part: Part): number {
	if (part.is === "row") return part.parts.reduce((all, one) => all + stepsOf(one), 0);
	if (part.is === "choice") return part.parts.reduce((all, one) => all + stepsOf(one) + 1, 0);
	if (part.is === "ahead") return stepsOf(part.part) + 1;
	if (part.is === "repeat" && !oneSign(part.part)) return Math.min(MOST_STEPS, part.max * (stepsOf(part.part) + 1));
	return 1;
}

/** Whether a part can match without taking a sign. */
function canBeNothing(part: Part): boolean {
	if (part.is === "word") return false;
	if (part.is === "row") return part.parts.every(canBeNothing);
	if (part.is === "choice") return part.parts.some(canBeNothing);
	return part.is !== "repeat" || part.min === 0 || canBeNothing(part.part);
}
