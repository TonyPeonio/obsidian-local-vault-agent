/**
 * A regular expression taken to pieces, for those that have to know what is in it: steady-finder.ts, which looks for
 * it without RegExp, and looks.ts, which says beforehand how long RegExp can take.
 */

export type Part =
	/** Signs one behind the other, none of them repeated. A sign is a letter or a class: "a", "\d", "[^|]". */
	| { is: "word"; signs: string[] }
	/** "^", "$", "\b" or "\B". */
	| { is: "place"; which: string }
	/** What has to follow, or must not. */
	| { is: "ahead"; part: Part; wanted: boolean }
	| { is: "row"; parts: Part[] }
	| { is: "choice"; parts: Part[] }
	| { is: "repeat"; part: Part; min: number; max: number }
	/** What only RegExp knows: "\1", or a look behind and what is in it. */
	| { is: "other"; part?: Part };

export interface Expression {
	whole: Part;
	/** How many repeats without an upper limit, or of ten times and more, a match goes through: "(\w+ ){2}" has two, because the group is taken twice. */
	repeats: number;
	/** Whether something in it is known to RegExp only. */
	other: boolean;
}

/** The parts of a valid expression; null when it is not one. */
export function readExpression(pattern: string): Expression | null {
	const reader = new Reader(pattern);
	const whole = reader.choice();
	return reader.done() ? { whole, repeats: reader.repeats, other: reader.other } : null;
}

/** Whether a sign is one letter, and no class of them. */
export const isLetter = (sign: string): boolean => !/^(?:\.|\[|\\[wWdDsS])/.test(sign);

/** What every line with a match has in it: expressions for its words, or for a choice of words, "agreed|plan". */
export function neededWords(whole: Part): string[] {
	const wordIn = (part: Part): string | null => {
		if (part.is === "word") return part.signs.some(isLetter) ? part.signs.join("") : null;
		if (part.is === "row") return part.parts.length === 1 ? wordIn(part.parts[0]) : null;
		if (part.is !== "choice") return null;
		const all = part.parts.map(wordIn);
		return all.includes(null) ? null : all.join("|");
	};
	return (whole.is === "row" ? whole.parts : [whole]).flatMap((part) => wordIn(part) ?? []);
}

/** So many times is as good as any number. */
const MANY_TIMES = 10;

/** The signs that are repeated ten times and more, or as often as there are. */
export function repeatedSigns(part: Part): string[] {
	if (part.is === "row" || part.is === "choice") return part.parts.flatMap(repeatedSigns);
	if (part.is === "repeat" && part.max >= MANY_TIMES && part.part.is === "word") return part.part.signs;
	return "part" in part && part.part ? repeatedSigns(part.part) : [];
}

/** Reads an expression from left to right. */
class Reader {
	private i = 0;
	private lost = false;
	repeats = 0;
	other = false;

	constructor(private pattern: string) {}

	done(): boolean {
		return !this.lost && this.i === this.pattern.length;
	}

	/** What stands between the "|" up to the end, or up to the ")" of a group. */
	choice(): Part {
		const parts = [this.row()];
		while (this.pattern[this.i] === "|") {
			this.i++;
			parts.push(this.row());
		}
		return parts.length > 1 ? { is: "choice", parts } : parts[0];
	}

	private row(): Part {
		const parts: Part[] = [];
		while (!this.lost && this.i < this.pattern.length && !"|)".includes(this.pattern[this.i])) {
			const before = this.repeats;
			const part = this.repeated(this.one(), before);
			const last = parts[parts.length - 1];
			if (part.is === "word" && last?.is === "word") last.signs.push(...part.signs);
			else parts.push(part);
		}
		return { is: "row", parts };
	}

	private one(): Part {
		const rest = this.pattern.slice(this.i);
		const place = /^(?:\^|\$|\\b|\\B)/.exec(rest)?.[0];
		if (place) {
			this.i += place.length;
			return { is: "place", which: place };
		}
		const opening = /^\((?:\?(?:[:=!]|<[=!]|<[^>]*>)|(?!\?))/.exec(rest)?.[0];
		if (opening) {
			this.i += opening.length;
			const part = this.choice();
			if (this.pattern[this.i++] !== ")") this.lost = true;
			if (/<[=!]$/.test(opening)) return this.unknown(part);
			return /[=!]$/.test(opening) ? { is: "ahead", part, wanted: opening.endsWith("=") } : part;
		}
		const sign = /^(?:\\(?:[wWdDsStrnfv]|x[\da-fA-F]{2}|u[\da-fA-F]{4}|[^a-zA-Z0-9])|\[\^?(?:\\[^]|[^\]\\])*\]|[^\\[()*+?])/.exec(rest)?.[0];
		if (sign) {
			this.i += sign.length;
			return { is: "word", signs: [sign] };
		}
		const other = /^\\(?:\d+|c[a-zA-Z]|k<[^>]*>|[^])/.exec(rest)?.[0];
		if (other) this.i += other.length;
		else this.lost = true;
		return this.unknown();
	}

	private unknown(part?: Part): Part {
		this.other = true;
		return { is: "other", part };
	}

	/** The part with the "*", "{2,}" and so on that follow it. There were `before` repeats before it. */
	private repeated(part: Part, before: number): Part {
		const times = quantifierAt(this.pattern, this.i);
		if (!times) return part;
		this.i += times.length;
		// How much is taken first makes no difference to whether there is a match, or to where it starts.
		if (this.pattern[this.i] === "?") this.i++;
		// What is repeated in a group is repeated in each round of it.
		this.repeats = before + (this.repeats - before) * Math.max(1, Math.min(times.max, MANY_TIMES)) + (times.max >= MANY_TIMES ? 1 : 0);
		return { is: "repeat", part, min: times.min, max: times.max };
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
