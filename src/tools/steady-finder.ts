import type { Expression, Part } from "./expression";

/**
 * A regular expression looked for in one walk along the line, however many repeats it has. RegExp tries every way to
 * divide a line among them: on an empty table row of 101 characters,
 * "\|\s*[^|]+\s*\|\s*[^|]+\s*\|\s*[^|]+\s*\|\s*done" kept it busy for ten seconds. Here all ways are followed at the
 * same time: what is known at a place of the line is which signs of the expression can have taken the last sign, however
 * many ways led there. Which can take the next one is worked out once and kept, so that most signs take one look.
 *
 * The walk is from the end of the line to its beginning, and so are the steps: then the last place at which a match
 * is complete is the first one at which a match starts, and what a look ahead asks for has already been seen. Which
 * signs a step takes is still asked of RegExp, so that both say yes to the same lines.
 */

export interface SteadyFinder {
	/** How many steps the expression has. With many of them nearly every sign of a line can make another set. */
	steps: number;
	/** Where in the line the first match starts, or -1. Of the line only the first `most` signs are matched. */
	find(line: string, most: number): number;
}

/** An expression of more steps than this is not taken: "\w{1,1000}" has two for each of the 1,000. */
const MAX_STEPS = 5000;
/** And one with more looks ahead neither. */
const MAX_AHEADS = 20;
/** So many sets of signs are kept. There can be far more: then it begins anew, and is slower. */
const MAX_SETS = 2000;

/** A set of the signs of an expression, one bit for each of them, in the order in which they are written. */
type Signs = Uint32Array;

/** What a sign of the line is to the expression: which of its signs and classes take it. */
interface Kind {
	takenBy: Signs;
	inWord: boolean;
}

/** What is known at one place of the line. */
interface Known {
	/** The signs of the expression that can have taken the last sign. */
	taken: Signs;
	/** Whether the sign behind this place is one of a word. */
	wordBehind: boolean;
	/** Whether the line ends here. */
	atEnd: boolean;
	/** A match starts at the place behind the last sign. */
	found: boolean;
	/** What is known one place further to the left, for each kind of sign there. */
	next: (Known | undefined)[];
}

/** Which signs can come next, when some have been taken, in the expression or in one of its looks ahead. It depends on the place: whether the line ends there, a word does, or what is looked for ahead starts there. */
interface Turn {
	/** The signs it can begin with. */
	first: Signs;
	/** After these the one written next can come. */
	toNext: Signs;
	/** After these the others can. Of ".{0,200}" each sign leads to the next one, and all of them to the same ones behind the repeat. */
	toOthers: { after: Signs; others: Signs }[];
	/** After these it is complete. */
	last: Signs;
	/** It is complete without a sign. */
	empty: boolean;
}

/** The finder for an expression; upper and lower case are the same to it. Null when there is something in it that is not known here, "\1" or a look behind, and when it has too many steps. */
export function steadyFinder(expression: Expression): SteadyFinder | null {
	const written = new Writer();
	if (expression.other) return null;
	written.whole(expression.whole);
	if (written.full() || written.firsts.length > MAX_AHEADS) return null;
	const { steps, firsts, signs } = written;
	const takes = signs.map((source) => new RegExp(`^(?:${source})$`, "i"));
	/** The steps that take a sign, and the number of each among them. */
	const taking: number[] = [];
	const numbers = steps.map((step, n) => (step.does === "sign" ? taking.push(n) - 1 : -1));
	const noSigns = (): Signs => new Uint32Array((taking.length >> 5) + 1);
	const add = (to: Signs, number: number) => {
		to[number >> 5] |= 1 << (number & 31);
	};

	/** The first kind is the beginning of the line, where there is no sign. */
	const kinds: Kind[] = [{ takenBy: noSigns(), inWord: false }];
	const kindNumbers = new Map<string, number>();
	/** The number of the kind for each sign that was asked about, else 0. */
	const kindOf = new Uint16Array(0x10000);
	const newKind = (code: number): number => {
		const sign = String.fromCharCode(code);
		const taken = takes.map((one) => one.test(sign));
		const inWord = /\w/.test(sign);
		const name = `${inWord} ${taken.join()}`;
		let number = kindNumbers.get(name);
		if (number === undefined) {
			const takenBy = noSigns();
			taking.forEach((n, k) => taken[steps[n].which] && add(takenBy, k));
			kindNumbers.set(name, (number = kinds.push({ takenBy, inWord }) - 1));
		}
		return (kindOf[code] = number);
	};

	/** By a number made of all that is known. When two have the same number the later one stays: the other is only worked out again. */
	const all = new Map<number, Known>();
	const known = (taken: Signs, wordBehind: boolean, atEnd: boolean, found: boolean): Known => {
		let name = Number(wordBehind) * 4 + Number(atEnd) * 2 + Number(found);
		for (let i = 0; i < taken.length; i++) {
			name = Math.imul(name ^ taken[i], 0x9e3779b1);
			name ^= name >>> 15;
		}
		const one = all.get(name);
		if (one && one.wordBehind === wordBehind && one.atEnd === atEnd && one.found === found && one.taken.every((bits, i) => bits === taken[i])) return one;
		if (all.size >= MAX_SETS) all.clear();
		const fresh: Known = { taken, wordBehind, atEnd, found, next: [] };
		all.set(name, fresh);
		return fresh;
	};

	/** The signs that can come next from this step on, and whether it can also be complete. `starts` says which looks ahead are fulfilled here. */
	const from = (first: number, atEdge: boolean, atStart: boolean, atEnd: boolean, starts: boolean[]): { signs: number[]; complete: boolean } => {
		const passed = new Set<number>();
		const found: number[] = [];
		const waiting = [first];
		let complete = false;
		while (waiting.length > 0) {
			const n = waiting.pop() as number;
			if (passed.has(n)) continue;
			passed.add(n);
			const step = steps[n];
			let goesOn = true;
			if (step.does === "sign") {
				found.push(numbers[n]);
				goesOn = false;
			} else if (step.does === "fork") waiting.push(step.which);
			else if (step.does === "start") goesOn = atStart;
			else if (step.does === "end") goesOn = atEnd;
			else if (step.does === "edge") goesOn = atEdge === step.wanted;
			else if (step.does === "look") goesOn = starts[step.which] === step.wanted;
			else if (step.does === "found") {
				complete = true;
				goesOn = false;
			}
			if (goesOn) waiting.push(step.next);
		}
		return { signs: found.sort((a, b) => a - b), complete };
	};

	const turns = new Map<number, Turn>();
	/** The turn of the expression that begins with this one of `firsts`, at a place like this. */
	const turnAt = (k: number, atEdge: boolean, atStart: boolean, atEnd: boolean, starts: boolean[]): Turn => {
		const name = starts.reduce((sum, start) => sum * 2 + Number(start), Number(atEdge) * 4 + Number(atStart) * 2 + Number(atEnd)) * firsts.length + k;
		let turn = turns.get(name);
		if (turn) return turn;
		const beginning = from(firsts[k], atEdge, atStart, atEnd, starts);
		turn = { first: noSigns(), toNext: noSigns(), toOthers: [], last: noSigns(), empty: beginning.complete };
		for (const number of beginning.signs) add(turn.first, number);
		const together = new Map<string, Signs>();
		for (let n = firsts[k]; n < (firsts[k + 1] ?? steps.length); n++) {
			if (numbers[n] < 0) continue;
			const next = from(steps[n].next, atEdge, atStart, atEnd, starts);
			if (next.complete) add(turn.last, numbers[n]);
			if (next.signs.includes(numbers[n] + 1)) add(turn.toNext, numbers[n]);
			const others = next.signs.filter((number) => number !== numbers[n] + 1);
			if (others.length === 0) continue;
			let after = together.get(others.join());
			if (!after) {
				together.set(others.join(), (after = noSigns()));
				const same = noSigns();
				for (const number of others) add(same, number);
				turn.toOthers.push({ after, others: same });
			}
			add(after, numbers[n]);
		}
		turns.set(name, turn);
		return turn;
	};

	const someOf = (a: Signs, b: Signs): boolean => {
		for (let i = 0; i < a.length; i++) if (a[i] & b[i]) return true;
		return false;
	};
	const goOn = (before: Known, number: number): Known => {
		const { taken, wordBehind, atEnd } = before;
		const kind = kinds[number];
		const coming = noSigns();
		/** Whether what this look ahead asks for starts here; the last one is the expression itself. */
		const starts: boolean[] = [];
		// A look ahead stands before the one it is in, and all of them before the expression.
		for (let k = 0; k < firsts.length; k++) {
			const { first, toNext, toOthers, last, empty } = turnAt(k, kind.inWord !== wordBehind, number === 0, atEnd, starts);
			let over = 0;
			for (let i = 0; i < coming.length; i++) {
				const on = taken[i] & toNext[i];
				coming[i] |= first[i] | (on << 1) | over;
				over = on >>> 31;
			}
			for (const { after, others } of toOthers) if (someOf(taken, after)) for (let i = 0; i < coming.length; i++) coming[i] |= others[i];
			starts.push(empty || someOf(taken, last));
		}
		for (let i = 0; i < coming.length; i++) coming[i] &= kind.takenBy[i];
		return (before.next[number] = known(coming, kind.inWord, false, starts[firsts.length - 1]));
	};

	const find = (line: string, most: number): number => {
		const inLine = most < line.length;
		let now = known(noSigns(), inLine && /\w/.test(line[most]), !inLine, false);
		let at = -1;
		for (let place = most; place >= 0; place--) {
			let kind = 0;
			if (place > 0) {
				const code = line.charCodeAt(place - 1);
				kind = kindOf[code] || newKind(code);
			}
			now = now.next[kind] ?? goOn(now, kind);
			if (now.found) at = place;
		}
		return at;
	};
	return { steps: steps.length, find };
}

interface Step {
	/** Take a sign, go two ways, be at the start or the end of the line, at the edge of a word, look ahead, be done, or only go on. */
	does: "sign" | "fork" | "start" | "end" | "edge" | "look" | "found" | "nothing";
	next: number;
	/** The number of the sign or of the look ahead, or the second way of a fork. */
	which: number;
	/** False for "\B" and "(?!". */
	wanted: boolean;
}

/** Writes the steps of an expression from the last to the first. */
class Writer {
	steps: Step[] = [];
	/** Where the steps of each look ahead begin, and then those of the expression. */
	firsts: number[] = [];
	signs: string[] = [];
	private aheads = new Map<Part, number>();

	full(): boolean {
		return this.steps.length > MAX_STEPS;
	}

	/** Writes the expression, or that of a look ahead, and says which one it is. */
	whole(part: Part): number {
		this.aheadsIn(part);
		const which = this.firsts.push(this.steps.length) - 1;
		this.write(part);
		this.add("found");
		return which;
	}

	private aheadsIn(part: Part): void {
		if (part.is === "ahead") this.aheads.set(part, this.whole(part.part));
		else if (part.is === "repeat") this.aheadsIn(part.part);
		else if (part.is === "row" || part.is === "choice") for (const one of part.parts) this.aheadsIn(one);
	}

	/** A step that goes on to the one written after it, until it is told otherwise. */
	private add(does: Step["does"], which = 0, wanted = true): Step {
		const step: Step = { does, next: this.steps.length + 1, which, wanted };
		this.steps.push(step);
		return step;
	}

	/** A part that is repeated is written several times. */
	private write(part: Part): void {
		if (part.is === "word") {
			for (const sign of [...part.signs].reverse()) {
				if (!this.signs.includes(sign)) this.signs.push(sign);
				this.add("sign", this.signs.indexOf(sign));
			}
		} else if (part.is === "place") this.add(part.which === "^" ? "start" : part.which === "$" ? "end" : "edge", 0, part.which !== "\\B");
		else if (part.is === "ahead") this.add("look", this.aheads.get(part), part.wanted);
		else if (part.is === "row") for (const one of [...part.parts].reverse()) this.write(one);
		else if (part.is === "choice") this.choice(part.parts);
		else if (part.is === "repeat") this.repeat(part.part, part.min, part.max);
	}

	private choice(parts: Part[]): void {
		const ends = parts.slice(0, -1).map((part) => {
			const fork = this.add("fork");
			this.write(part);
			const end = this.add("nothing");
			fork.which = this.steps.length;
			return end;
		});
		this.write(parts[parts.length - 1]);
		for (const end of ends) end.next = this.steps.length;
	}

	private repeat(part: Part, min: number, max: number): void {
		for (let n = 0; n < min && !this.full(); n++) {
			const before = this.steps.length;
			this.write(part);
			// "(){9999999}"
			if (this.steps.length === before) return;
		}
		const forks: Step[] = [];
		for (let n = min; n < max && !this.full(); n++) {
			forks.push(this.add("fork"));
			const round = this.steps.length - 1;
			this.write(part);
			if (max === Infinity) {
				this.add("nothing").next = round;
				break;
			}
		}
		for (const fork of forks) fork.which = this.steps.length;
	}
}
