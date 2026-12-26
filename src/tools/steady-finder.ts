/**
 * A regular expression looked for in one walk along the line, however many repeats it has. RegExp tries every way to
 * divide a line among them: on an empty table row of 101 characters,
 * "\|\s*[^|]+\s*\|\s*[^|]+\s*\|\s*[^|]+\s*\|\s*done" kept it busy for ten seconds. Here all ways are followed at the
 * same time: what is known at a place of the line is which steps of the expression can come next, however many ways
 * led there. Which steps the next sign makes of them is worked out once and kept, so that most signs take one look.
 *
 * The walk is from the end of the line to its beginning, and so are the steps: then the last place at which a match
 * is complete is the first one at which a match starts, and what a look ahead asks for has already been seen. Which
 * signs a step takes is still asked of RegExp, so that both say yes to the same lines.
 */

/** Where in the line the first match starts, or -1. Of the line only the first `most` signs are matched. */
export type SteadyFinder = (line: string, most: number) => number;

/** An expression of more steps than this is not taken: "\w{1,300}" has two for each of the 300. */
const MAX_STEPS = 500;
/** So many sets of steps are kept. There can be far more: then it begins anew, and is slower. */
const MAX_SETS = 2000;
/** On a line no longer than this RegExp is quick with an expression that has one repeat. */
export const SHORT_LINE = 1000;

/** What a sign is to the expression: which of its signs and classes take it. */
interface Kind {
	takenBy: boolean[];
	inWord: boolean;
}

/** What is known at one place of the line. */
interface Known {
	/** The steps that can come next, apart from those a match ends with. */
	steps: number[];
	/** Whether the sign behind this place is one of a word. */
	wordBehind: boolean;
	/** Whether the line ends here. */
	atEnd: boolean;
	/** A match starts at the place behind the last sign. */
	found: boolean;
	/** What is known one place further to the left, for each kind of sign there. */
	next: (Known | undefined)[];
}

/** The finder for a valid expression; upper and lower case are the same to it. Null when there is something in it that is not known here: "\1", or a look behind. */
export function steadyFinder(pattern: string): SteadyFinder | null {
	const read = new Reader(pattern).read();
	if (!read) return null;
	const { steps, firsts, signs } = read;
	const pieces = read.pieces.map((piece) => new RegExp(piece, "i"));
	const takes = signs.map((source) => new RegExp(`^(?:${source})$`, "i"));

	/** The first kind is the beginning of the line, where there is no sign. */
	const kinds: Kind[] = [{ takenBy: [], inWord: false }];
	const kindNumbers = new Map<string, number>();
	/** The number of the kind for each sign that was asked about, else 0. */
	const kindOf = new Uint16Array(0x10000);
	const newKind = (code: number): number => {
		const sign = String.fromCharCode(code);
		const takenBy = takes.map((one) => one.test(sign));
		const inWord = /\w/.test(sign);
		const name = `${inWord} ${takenBy.join()}`;
		let number = kindNumbers.get(name);
		if (number === undefined) kindNumbers.set(name, (number = kinds.push({ takenBy, inWord }) - 1));
		return (kindOf[code] = number);
	};

	const all = new Map<string, Known>();
	const known = (coming: number[], wordBehind: boolean, atEnd: boolean, found: boolean): Known => {
		const name = String.fromCharCode(Number(wordBehind), Number(atEnd), Number(found), ...coming);
		let one = all.get(name);
		if (!one) {
			if (all.size >= MAX_SETS) all.clear();
			all.set(name, (one = { steps: coming, wordBehind, atEnd, found, next: [] }));
		}
		return one;
	};

	const passed = new Uint8Array(steps.length);
	const next = new Uint8Array(steps.length);
	const goOn = (from: Known, number: number): Known => {
		const kind = kinds[number];
		passed.fill(0);
		next.fill(0);
		/** Whether what this look ahead asks for starts here; the last one is the expression itself. */
		const starts: boolean[] = [];
		const waiting: number[] = [];
		let taken = 0;
		// A look ahead stands before the one it is in, and all of them before the expression.
		for (let k = 0; k < firsts.length; k++) {
			starts.push(false);
			waiting.push(firsts[k]);
			const end = k + 1 < firsts.length ? firsts[k + 1] : steps.length;
			while (taken < from.steps.length && from.steps[taken] < end) waiting.push(from.steps[taken++]);
			while (waiting.length > 0) {
				const n = waiting.pop() as number;
				if (passed[n]) continue;
				passed[n] = 1;
				const step = steps[n];
				let goesOn = true;
				if (step.does === "sign") {
					if (kind.takenBy[step.which]) next[step.next] = 1;
					goesOn = false;
				} else if (step.does === "fork") waiting.push(step.which);
				else if (step.does === "start") goesOn = number === 0;
				else if (step.does === "end") goesOn = from.atEnd;
				else if (step.does === "edge") goesOn = (kind.inWord !== from.wordBehind) === step.wanted;
				else if (step.does === "look") goesOn = starts[step.which] === step.wanted;
				else if (step.does === "found") {
					starts[k] = true;
					goesOn = false;
				}
				if (goesOn) waiting.push(step.next);
			}
		}
		const coming: number[] = [];
		for (let n = 0; n < next.length; n++) if (next[n]) coming.push(n);
		return (from.next[number] = known(coming, kind.inWord, false, starts[firsts.length - 1]));
	};

	return (line, most) => {
		// In a search of many notes nearly every line lacks one of them.
		if (line.length <= SHORT_LINE) for (const piece of pieces) if (!piece.test(line)) return -1;
		const inLine = most < line.length;
		let now = known([], inLine && /\w/.test(line[most]), !inLine, false);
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

/** Writes the steps of a part of the expression, each time it is called: a part that is repeated is written several times. */
type Write = () => void;

/** Reads an expression from left to right and writes its steps from the last to the first. It is known to be valid, so only what has another meaning than here has to be noticed. */
class Reader {
	private i = 0;
	private steps: Step[] = [];
	/** Where the steps of each look ahead begin, and then those of the expression. */
	private firsts: number[] = [];
	private signs: string[] = [];
	/** The expression cut into pieces that have one repeat at most: a line that matches has each of them somewhere. */
	private pieces: string[] = [];
	private repeats = 0;
	private unknown = false;

	constructor(private pattern: string) {}

	read(): { steps: Step[]; firsts: number[]; signs: string[]; pieces: string[] } | null {
		this.whole(this.alternatives(true));
		return this.unknown || this.i < this.pattern.length || this.full() ? null : { steps: this.steps, firsts: this.firsts, signs: this.signs, pieces: this.pieces };
	}

	private full(): boolean {
		return this.steps.length > MAX_STEPS;
	}

	/** A step that goes on to the one written after it, until it is told otherwise. */
	private add(does: Step["does"], which = 0, wanted = true): Step {
		const step: Step = { does, next: this.steps.length + 1, which, wanted };
		this.steps.push(step);
		return step;
	}

	/** Writes the expression, or that of a look ahead, and says which one it is. */
	private whole(write: Write): number {
		const which = this.firsts.push(this.steps.length) - 1;
		write();
		this.add("found");
		return which;
	}

	private alternatives(outermost = false): Write {
		const all = [this.sequence(outermost)];
		while (this.pattern[this.i] === "|") {
			this.i++;
			all.push(this.sequence());
			if (outermost) this.pieces = [];
		}
		const last = all.pop() as Write;
		return () => {
			const ends = all.map((write) => {
				const fork = this.add("fork");
				write();
				const end = this.add("nothing");
				fork.which = this.steps.length;
				return end;
			});
			last();
			for (const end of ends) end.next = this.steps.length;
		};
	}

	private sequence(outermost = false): Write {
		const parts: Write[] = [];
		let piece = "";
		let repeats = 0;
		const endPiece = () => {
			if (outermost && piece && repeats < 2) this.pieces.push(piece);
			[piece, repeats] = ["", 0];
		};
		while (!this.unknown && this.i < this.pattern.length && !"|)".includes(this.pattern[this.i])) {
			const [from, before] = [this.i, this.repeats];
			parts.unshift(this.repeated(this.part()));
			if (repeats + this.repeats - before > 1) endPiece();
			piece += this.pattern.slice(from, this.i);
			repeats += this.repeats - before;
		}
		endPiece();
		return () => parts.forEach((write) => write());
	}

	private part(): Write {
		const rest = this.pattern.slice(this.i);
		const edge = /^(?:\^|\$|\\b|\\B)/.exec(rest)?.[0];
		if (edge) {
			this.i += edge.length;
			return () => this.add(edge === "^" ? "start" : edge === "$" ? "end" : "edge", 0, edge !== "\\B");
		}
		const opening = /^\((?:\?(?:[:=!]|<[^=!>][^>]*>)|(?!\?))/.exec(rest)?.[0];
		if (opening) {
			this.i += opening.length;
			const inside = this.alternatives();
			if (this.pattern[this.i++] !== ")") this.unknown = true;
			if (!/[=!]$/.test(opening)) return inside;
			const which = this.whole(inside);
			return () => this.add("look", which, opening.endsWith("="));
		}
		const source = /^(?:\\(?:[wWdDsStrnfv]|x[\da-fA-F]{2}|u[\da-fA-F]{4}|[^a-zA-Z0-9])|\[\^?(?:\\[^]|[^\]\\])*\]|[^\\[()*+?])/.exec(rest)?.[0];
		if (!source) {
			this.unknown = true;
			return () => {};
		}
		this.i += source.length;
		if (!this.signs.includes(source)) this.signs.push(source);
		const which = this.signs.indexOf(source);
		return () => this.add("sign", which);
	}

	/** The part with the "*", "{2,}" and so on that follow it. */
	private repeated(write: Write): Write {
		const times = quantifierAt(this.pattern, this.i);
		if (!times) return write;
		this.i += times.length;
		if (times.max >= 10) this.repeats++;
		// How much is taken first makes no difference to whether there is a match, or to where it starts.
		if (this.pattern[this.i] === "?") this.i++;
		return () => {
			for (let n = 0; n < times.min && !this.full(); n++) {
				const before = this.steps.length;
				write();
				// "(){9999999}"
				if (this.steps.length === before) return;
			}
			const forks: Step[] = [];
			for (let n = times.min; n < times.max && !this.full(); n++) {
				forks.push(this.add("fork"));
				const round = this.steps.length - 1;
				write();
				if (times.max === Infinity) {
					this.add("nothing").next = round;
					break;
				}
			}
			for (const fork of forks) fork.which = this.steps.length;
		};
	}
}

/** The quantifier at `i` (`*`, `+`, `?`, `{n}`, `{n,}`, `{n,m}`): its length in the pattern and how many rounds it allows. */
export function quantifierAt(pattern: string, i: number): { length: number; min: number; max: number } | null {
	const c = pattern[i];
	if (c === "*") return { length: 1, min: 0, max: Infinity };
	if (c === "+") return { length: 1, min: 1, max: Infinity };
	if (c === "?") return { length: 1, min: 0, max: 1 };
	const m = /^\{(\d+)(?:(,)(\d*))?\}/.exec(pattern.slice(i, i + 24));
	if (!m) return null;
	const min = Number(m[1]);
	return { length: m[0].length, min, max: m[2] ? (m[3] ? Number(m[3]) : Infinity) : min };
}
