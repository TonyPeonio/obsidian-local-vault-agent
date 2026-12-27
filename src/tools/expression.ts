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
	/** What has to stand before it, or must not: a look behind. Only RegExp knows this and the next one. */
	| { is: "before"; part: Part }
	/** "\1", with the group it repeats when that is known, and what else there is. */
	| { is: "other"; part?: Part };

export interface Expression {
	whole: Part;
	/** Whether something in it is known to RegExp only. */
	other: boolean;
}

/** The parts of a valid expression; null when it is not one. */
export function readExpression(pattern: string): Expression | null {
	const reader = new Reader(pattern);
	const whole = reader.choice();
	return reader.done() ? { whole, other: reader.other } : null;
}

/** What every line with a match has in it: expressions for its words, for a choice of words, "agreed|plan", and for signs of one kind, "\d{4}". They all have a fixed length, so to look for one takes no time. */
export function neededWords(whole: Part): string[] {
	const isAny = (sign: string) => sign === "." || sign === "[^]";
	const wordIn = (part: Part): string | null => {
		if (part.is === "word") return part.signs.every(isAny) ? null : part.signs.join("");
		if (part.is === "repeat" && part.min > 0 && part.part.is === "word" && part.part.signs.length === 1) {
			const [sign] = part.part.signs;
			return isAny(sign) ? null : `${sign}{${Math.min(part.min, 10)}}`;
		}
		if (part.is === "row") return part.parts.length === 1 ? wordIn(part.parts[0]) : null;
		if (part.is !== "choice") return null;
		const all = part.parts.map(wordIn);
		return all.includes(null) ? null : all.join("|");
	};
	return (whole.is === "row" ? whole.parts : [whole]).flatMap((part) => wordIn(part) ?? []);
}

/** Reads an expression from left to right. */
class Reader {
	private i = 0;
	private lost = false;
	/** The groups by their numbers and names. For a name that two groups have there is none: "\k<name>" can be either. */
	private groups = new Map<string, Part | undefined>();
	private opened = 0;
	/** The letters of all groups like "(?s:" around this place. */
	private flags = "";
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
			const part = this.repeated(this.one());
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
			// In "(?m:" that can be in the middle of the line too. (A look ahead for nothing is always fulfilled.)
			if (this.flags.includes("m") && place.length === 1) return { is: "ahead", part: { is: "row", parts: [] }, wanted: true };
			return { is: "place", which: place };
		}
		const opening = /^\((?:\?(?:[a-z-]*:|[=!]|<[=!]|<[^>]*>)|(?!\?))/.exec(rest)?.[0];
		if (opening) {
			this.i += opening.length;
			const flags = this.flags;
			this.flags += /^\(\?([a-z-]+):$/.exec(opening)?.[1] ?? "";
			// Upper and lower case are the same in all of it, so "(?i:" is no more than "(?:". The others are left to RegExp.
			if (/[^i]/.test(this.flags)) this.other = true;
			const name = /^\(\?<([^=!>]+)>$/.exec(opening)?.[1];
			const number = name || opening === "(" ? ++this.opened : 0;
			const part = this.choice();
			this.flags = flags;
			if (this.pattern[this.i++] !== ")") this.lost = true;
			if (number) this.groups.set(String(number), part);
			if (name) this.groups.set(name, this.groups.has(name) ? undefined : part);
			if (/<[=!]$/.test(opening)) {
				this.other = true;
				return { is: "before", part };
			}
			return /[=!]$/.test(opening) ? { is: "ahead", part, wanted: opening.endsWith("=") } : part;
		}
		const sign = /^(?:\\(?:[wWdDsStrnfv]|x[\da-fA-F]{2}|u[\da-fA-F]{4}|[^a-zA-Z0-9])|\[\^?(?:\\[^]|[^\]\\])*\]|[^\\[()*+?])/.exec(rest)?.[0];
		if (sign) {
			this.i += sign.length;
			return { is: "word", signs: [sign === "." && this.flags.includes("s") ? "[^]" : sign] };
		}
		const other = /^\\(?:(\d+)|c[a-zA-Z]|k<([^>]*)>|[^])/.exec(rest);
		if (other) this.i += other[0].length;
		else this.lost = true;
		this.other = true;
		return { is: "other", part: this.groups.get(other?.[1] ?? other?.[2] ?? "") };
	}

	/** The part with the "*", "{2,}" and so on that follow it. */
	private repeated(part: Part): Part {
		const times = quantifierAt(this.pattern, this.i);
		if (!times) return part;
		this.i += times.length;
		// How much is taken first makes no difference to whether there is a match, or to where it starts.
		if (this.pattern[this.i] === "?") this.i++;
		// "(){999999999}": nothing is not more when it is there many times.
		const most = takesNothing(part) ? 1 : Infinity;
		return { is: "repeat", part, min: Math.min(times.min, most), max: Math.min(times.max, most) };
	}
}

/** Whether a part never takes a sign of the line. */
function takesNothing(part: Part): boolean {
	if (part.is === "word" || part.is === "other") return false;
	if (part.is === "row" || part.is === "choice") return part.parts.every(takesNothing);
	return part.is !== "repeat" || part.max === 0 || takesNothing(part.part);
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
