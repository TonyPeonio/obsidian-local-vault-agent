import { afterEach, describe, expect, it, vi } from "vitest";
import { REGEX_BUDGET_MS, findInNote, grepVault } from "../src/tools";
import { readExpression, type Part } from "../src/tools/expression";
import { LOOKS_IN_MS, lineFinder, quickerOf, regExpInSteps } from "../src/tools/line-finder";
import { looksFor } from "../src/tools/looks";
import { steadyFinder } from "../src/tools/steady-finder";
import type { ToolContext } from "../src/types";
import { FakeVault } from "./fakes";
import { each, Random } from "./random";
import { stopwatch } from "./spent";

/**
 * An expression that RegExp takes minutes for on one long line, and nothing can interrupt it: words with ".*"
 * between them are looked for in another way, and so is any other expression where RegExp takes long. Both have to
 * say yes to exactly the same lines. What only RegExp knows sees as much of a long line as it can look at quickly.
 * And what RegExp does in no time must not take much longer.
 */

function makeCtx(vault: FakeVault): ToolContext {
	return { vault, search: async () => [], approve: async () => "approve", maxResultChars: 12000 };
}

afterEach(() => {
	vi.restoreAllMocks();
});

/** For the comparisons with thousands of made-up expressions: some seconds, and many more on a computer that is busy. */
const A_WHILE = { timeout: 300_000 };

/** A meeting written down as one paragraph: "meeting", "anna", "bob" and "budget" again and again, and no word about an invoice. */
function transcript(length: number): string {
	const words = "we had a meeting with anna about the budget and then a call because bob said that 12 things are open since 2026-10-05 so".split(" ");
	let text = "";
	for (let i = 0; text.length < length; i++) text += `${words[(i * 31 + (i % 7)) % words.length]} `;
	return text.slice(0, length);
}
/** A picture inside a note: one word of 10,000 letters. */
const PICTURE = "QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVphYmNkZWZnaGlqa2xtbm9wcXJzdHV2d3h5ejAxMjM0NTY3ODkr".repeat(200).slice(0, 10_000);

const SIGNS = ["a", "b", "A", "é", "É", "ß", "ẞ", "ſ", "s", "S", "K", "k", "İ", "i", "I", "ı", "ŉ", "Σ", "σ", "ς", "ǆ", "ǅ", "ﬁ", "日", "🙂", "\\.", "\\[", "\\d", "\\w", "\\W", "\\s", "\\S", "\\b", "\\B", "[ab]", "[^a]", "[\\w-]", ".", "1", " ", "-", "\\r", "]", "}", "/"];
const TIMES = ["*", "+", "?", "{2}", "{1,}", "{0,2}", "{2,}", "*?", "+?", "{0}"];
const GAPS = [".*", ".+", ".*?", ".+?", ".{2,}", ".*.+"];
const TEXTS = [..."abAéÉßẞſsSKkKİiIıŉΣσςǆǅﬁ日1 -.[]}/\r\u2028\t", "🙂", "ab", "Ab", "SS", "FI"];

const signs = (r: Random) => r.many(1, 2, () => r.pick(SIGNS) + (r.chance(5) ? r.pick(TIMES) : "")).join("");
const group = (r: Random): string => `${r.pick(["(", "(?:"])}${r.many(1, 3, () => (r.chance(8) ? "" : signs(r))).join("|")})${r.chance(6) ? r.pick(TIMES) : ""}`;
const word = (r: Random) => r.many(1, 3, () => (r.chance(5) ? group(r) : signs(r))).join("");
function expression(r: Random): string {
	const one = () => {
		const words = r.many(0, 3, () => word(r)).reduce((all, w) => `${all}${all && !r.chance(12) ? r.pick(GAPS) : ""}${w}`, "");
		return `${r.chance(6) ? "^" : ""}${r.chance(3) ? r.pick(GAPS) : ""}${words}${r.chance(3) ? r.pick(GAPS) : ""}${r.chance(6) ? "$" : ""}`;
	};
	return r.chance(6) ? `${one()}|${one()}` : one();
}

describe("finding a line", () => {
	it("says yes to exactly the lines RegExp does", A_WHILE, async () => {
		const seen = { yes: 0, no: 0, byWords: 0 };
		await each(6000, (r) => {
			const pattern = expression(r);
			let re: RegExp;
			try {
				re = new RegExp(pattern, "i");
			} catch {
				return;
			}
			const find = lineFinder(pattern);
			// Only words with gaps between them are looked for in the whole of such a line.
			if (r.chance(20) && find("日".repeat(10_001)).seen > 10_000) seen.byWords++;
			for (const most of [4, 8, 24, 24]) {
				const line = r.many(0, most, () => r.pick(TEXTS)).join("");
				const { at } = find(line);
				expect(at >= 0, `/${pattern}/i in ${JSON.stringify(line)}`).toBe(re.test(line));
				expect(at).toBeLessThanOrEqual(line.length);
				seen[at >= 0 ? "yes" : "no"]++;
			}
		});
		expect(seen.yes).toBeGreaterThan(4000);
		expect(seen.no).toBeGreaterThan(4000);
		expect(seen.byWords).toBeGreaterThan(60);
	});

	it.each([
		["capitals and accents", "größe.*müller", "GRÖSSE Größe und dann MÜLLER"],
		["a sign whose small letter has another length", "istanbul.*x", "İstanbul x"],
		["the small letter of it", "i̇stanbul.*x", "İSTANBUL X"],
		["a sign whose capital has another length", "strasse.*x", "Straße x"],
		["the long s, which is no s", "sun.*x", "ſun x"],
		["the sign for Kelvin, which is no k", "k.*x", "K x"],
		["signs before it that become longer in small letters", "b.*c", `${"İ".repeat(9)}b, c`],
		["a word that begins in the one before", "aba.*ba", "ababa"],
		["the shorter of two words, which leaves room for the next", "(abcd|b).*cd", "abcd"],
		["a gap that needs a sign", "a.+b", "ab"],
		["no gap over the end of a line of another program", "a.*b", "a\rb"],
		["a word that is such an end", "a\\s.*b", "a\rb"],
		["both ends of the line", "^a.*b$", "a b\r"],
	])("knows %s", (_what, pattern, line) => {
		expect(lineFinder(pattern)(line).at >= 0).toBe(new RegExp(pattern, "i").test(line));
	});

	it("tells where the words are and not where the line begins", () => {
		expect(lineFinder(".*meeting.*anna.*")("then a Meeting with Anna").at).toBe(7);
		expect(lineFinder("b.*c|a.*c")("xx a b c").at).toBe(3);
		expect(lineFinder(".*\\d+ (euro|dollar)")("it was 12 euro").at).toBe(8);
	});
});

/** Signs that fit often in a line like `commonLine`, so that expressions with them match in many ways, and the same with repeats. */
const COMMON = ["a", "b", "\\w", ".", "[ab]", "[^b]", "\\s", " ", "\\W", "\\b", "-"];
const REPEATED = ["a", "b", "\\w", ".", "[ab]", "[^b]", "\\s", "-", "\\w+", ".*", ".+", "\\w*?", "\\s?", "[ab]{1,3}", "\\b", "(?:a|b)+"];
/** (With `more` such as a long row of one letter RegExp by itself can take minutes for one of these expressions.) */
const commonLine = (r: Random, ...more: string[]) => r.many(0, 24, () => r.pick(["a", "a", "b", "B", " ", "-", ...more])).join("");

/** An expression of any kind: repeats in groups, looks ahead, edges, classes. */
function anyExpression(r: Random, depth = 2, from = SIGNS): string {
	const item = (): string => {
		if (r.chance(12)) return r.pick(["^", "$", "\\b", "\\B"]);
		const times = r.chance(3) ? r.pick([...TIMES, "{1,3}?", "{0,}", "??", "{0,40}", "{1,35}?"]) : "";
		if (depth === 0 || !r.chance(6)) return r.pick(from === SIGNS ? [...SIGNS, "[]", "[^]", "[\\]a]", "[^\\W]", "\\x61", "\\u0062", "\\t", "{"] : from) + times;
		return `${r.pick(["(", "(?:", "(?=", "(?!", `(?<n${r.below(1e9)}>`])}${r.many(1, 3, () => (r.chance(8) ? "" : anyExpression(r, depth - 1, from))).join("|")})${times}`;
	};
	const all = r.many(1, 4, item).join("");
	return depth === 2 && r.chance(4) ? `${all}|${r.many(1, 3, item).join("")}` : all;
}

/** One with something in it that only RegExp knows: "\1", or a look behind. */
function otherExpression(r: Random, from = REPEATED): string {
	const some = (most: number) => r.many(1, most, () => (r.chance(5) ? anyExpression(r, 1, COMMON) : r.pick(from))).join("");
	const piece = () => (r.chance(2) ? some(1) : "");
	const other = r.pick(["\\1", "\\1", "\\1", "\\2", `(?<=${some(2)})`, `(?<!${some(1)})`, `(?<=\\1${some(1)})`]);
	return `${piece()}(${some(2)})${piece()}${other}${piece()}`;
}

/** An expression that is valid, or null when this one happened not to be. (Behind "(?:)" a ".*" at its beginning is not left out, so that both say the same place.) */
function valid(pattern: string): { pattern: string; re: RegExp } | null {
	try {
		return { pattern: `(?:)${pattern}`, re: new RegExp(`(?:)${pattern}`, "i") };
	} catch {
		return null;
	}
}

const steady = (pattern: string) => {
	const read = readExpression(pattern);
	return read && steadyFinder(read);
};

describe("finding a line in one walk along it", () => {
	it("says the same place as RegExp, whatever the expression is", A_WHILE, async () => {
		const seen = { yes: 0, no: 0, tooMany: 0 };
		await each(1500, (r) => {
			const pattern = anyExpression(r);
			let re: RegExp;
			try {
				re = new RegExp(pattern, "i");
			} catch {
				return;
			}
			const find = steady(pattern)?.find;
			if (!find) {
				// Forty times what is itself repeated forty times is too many steps, and nothing else in here is.
				expect(pattern).toMatch(/\{0,40\}|\{1,35\}/);
				seen.tooMany++;
				return;
			}
			for (let k = 0; k < 6; k++) {
				const line = r.many(0, 9, () => r.pick(TEXTS)).join("");
				const at = re.exec(line)?.index ?? -1;
				expect(find(line, line.length), `/${pattern}/i in ${JSON.stringify(line)}`).toBe(at);
				if (!pattern.includes("$")) expect(find(line + " ".repeat(1000), line.length), `/${pattern}/i in ${JSON.stringify(line)} of a long line`).toBe(at);
				seen[at >= 0 ? "yes" : "no"]++;
			}
		});
		expect(seen.yes).toBeGreaterThan(1500);
		expect(seen.no).toBeGreaterThan(1500);
		expect(seen.tooMany).toBeLessThan(50);
	});

	it("and on a line it cannot remember all of", async () => {
		// Behind each "b" another set of places: more of them than are kept.
		const pattern = "!.{14}a\\s*x*(?:c|ab*)";
		await each(20, (r) => {
			const line = r.many(6000, 6000, () => r.pick(["a", "b"])).join("").split("");
			for (let k = 0; k < 3; k++) line[r.below(line.length)] = "!";
			expect(steady(pattern)?.find(line.join(""), line.length)).toBe(new RegExp(pattern).exec(line.join(""))?.index ?? -1);
		});
	});

	it("knows that the line goes on behind the part it was given", () => {
		const find = (pattern: string, most: number) => steady(pattern)?.find("so late now", most);
		expect(find("late$", 7)).toBe(-1);
		expect(find("la\\w*\\b", 6)).toBe(-1);
		expect(find("la\\w*\\b", 7)).toBe(3);
		expect(find("la\\w*\\B", 6)).toBe(3);
		expect(find("la\\w*\\s*n", 8)).toBe(-1);
		expect(find("la\\w*\\s*n", 9)).toBe(3);
	});

	it("leaves to RegExp what it does not know, and what has too many steps", () => {
		for (const pattern of ["(a+)b+\\1", "(?<x>a+)b+\\k<x>", "(?<=a+)b+", "(?<!a)b+c+", "\\ca+b+", "\\p{L}+b+", "\\w{1,3000}b+", "((a{99}){99}){99}b+"]) expect([pattern, steady(pattern)]).toEqual([pattern, null]);
		// Nothing, as often as you like, is still nothing.
		expect(steady("(){999999999}a+b+")?.find("xaab", 4)).toBe(1);
	});

	it("and RegExp says of those what it always says", () => {
		// (What stands behind "\1", "\cA" and so on is not a word that the line has to have.)
		for (const [pattern, line] of [["(ab)\\1", "x abab"], ["(a)\\12", "aa2 a\n"], ["(a)\\01b", "a\u0001b"], ["(a)\\18", "aa8 a\u00018"], ["a\\cAb", "xa\u0001b"], ["(?<n>a+)-\\k<n>!", "aa-aa!"], ["(?<=a )b+c", "b a bbc"], ["(?<!a )b+c", "a bbc"], ["\\p{2}", "app"], ["a\\0+", "a\0"]]) expect([pattern, lineFinder(pattern)(line).at]).toEqual([pattern, new RegExp(pattern, "i").exec(line)?.index ?? -1]);
	});

	it("whatever else is in them", A_WHILE, async () => {
		const seen = { yes: 0, no: 0 };
		await each(3000, (r) => {
			const from = r.chance(4) ? SIGNS : REPEATED;
			const made = valid(otherExpression(r, from));
			if (!made) return;
			const { pattern, re } = made;
			const find = lineFinder(pattern);
			for (let k = 0; k < 4; k++) {
				const line = from === SIGNS ? r.many(0, 9, () => r.pick(TEXTS)).join("") : commonLine(r);
				const at = re.exec(line)?.index ?? -1;
				expect(find(line), `/${pattern}/i in ${JSON.stringify(line)}`).toEqual({ at, seen: line.length });
				seen[at >= 0 ? "yes" : "no"]++;
			}
		});
		expect(seen.yes).toBeGreaterThan(1500);
		expect(seen.no).toBeGreaterThan(3000);
	});

	it("RegExp says the same a few places at a time, and of a line that it does not finish nothing that is wrong", A_WHILE, async () => {
		// The clock stands still, so only the count of looks stops it, and that on every computer at the same place.
		vi.spyOn(performance, "now").mockReturnValue(0);
		const seen = { yes: 0, no: 0, stopped: 0 };
		await each(2000, (r) => {
			const made = valid(r.chance(2) ? otherExpression(r) : anyExpression(r, 2, COMMON));
			if (!made) return;
			const { pattern, re } = made;
			const find = regExpInSteps(pattern);
			for (const looks of [10, 50, 400, 3000]) {
				const line = commonLine(r);
				const at = re.exec(line)?.index ?? -1;
				const found = find(line, looks / LOOKS_IN_MS);
				const what = `/${pattern}/i in ${JSON.stringify(line)} with ${looks} looks`;
				if (found.at >= 0 || found.seen === line.length) expect(found.at, what).toBe(at);
				else expect(at === -1 || at >= found.seen, what).toBe(true);
				seen[found.at >= 0 ? "yes" : found.seen < line.length ? "stopped" : "no"]++;
			}
		});
		expect(seen.yes).toBeGreaterThan(2000);
		expect(seen.no).toBeGreaterThan(1000);
		expect(seen.stopped).toBeGreaterThan(500);
	});

	it("reads what is seldom written", () => {
		// Nothing, as often as you like: that was counted one by one for a minute.
		expect(lineFinder("(){999999999}a+b+")("xaab")).toEqual({ at: 1, seen: 4 });
		expect(lineFinder("(a)(?:\\b){999}-\\1")("b a-a")).toEqual({ at: 2, seen: 5 });
		// Upper and lower case are the same everywhere already.
		expect(readExpression("(?i:a+)b")).toEqual(readExpression("(?:a+)b"));
		// In "(?s:" and "(?m:" they are not what they are elsewhere, which only RegExp knows.
		expect(readExpression("(?s:(.)a).")).toEqual({ ...readExpression("(?:([^])a)."), other: true });
		expect(readExpression("(?m:^a)^")).toEqual({ ...readExpression("(?:(?=)a)^"), other: true });
		// Two groups of one name: it can be either.
		const [same] = [readExpression("(?:(?<n>a)|(?<n>bb))\\k<n>")?.whole];
		expect(same?.is === "row" && same.parts[1]).toEqual({ is: "other", part: undefined });
	});
});

const fitting = new Map<string, boolean>();
/** Whether one sign of an expression takes one of a line. */
function fits(sign: string, c: string): boolean {
	const name = sign + c;
	const known = fitting.get(name) ?? new RegExp(`^(?:${sign})$`, "i").test(c);
	fitting.set(name, known);
	return known;
}

/**
 * What RegExp does from one place of a line, and how many looks it needs for it: one for each way that comes to a part,
 * and to each round of a repeat, and one for each sign that is compared with a group. For an expression with "\1" or a
 * look behind only the looks are right: a look behind is taken for fulfilled. Null when there are too many of them, or
 * when it is not known what a part is.
 */
function lookedFor(whole: Part, line: string, place: number, most: number): { found: boolean; looks: number } | null {
	let looks = 0;
	let unknown = false;
	/** What each part took the last time. */
	const taken = new Map<Part, string>();
	const takes = (sign: string, at: number) => at >= 0 && at < line.length && fits(sign, line[at]);
	const inWord = (at: number) => at >= 0 && at < line.length && /\w/.test(line[at]);
	const isPlace = (which: string, at: number) => (which === "^" ? at === 0 : which === "$" ? at === line.length : (inWord(at - 1) !== inWord(at)) === (which === "\\b"));
	/** `step` is -1 in a look behind, which RegExp reads from its end to its beginning. */
	const go = (part: Part, at: number, step: 1 | -1, next: (at: number) => boolean): boolean => {
		if (looks > most) return false;
		const then = (to: number) => {
			taken.set(part, line.slice(Math.min(at, to), Math.max(at, to)));
			return next(to);
		};
		const inOrder = <T,>(all: T[]) => (step > 0 ? all : [...all].reverse());
		if (part.is === "word" || part.is === "place" || part.is === "other") looks++;
		if (part.is === "word") return inOrder(part.signs).every((sign, k) => takes(sign, step > 0 ? at + k : at - 1 - k)) && then(at + step * part.signs.length);
		if (part.is === "place") return isPlace(part.which, at) && then(at);
		if (part.is === "choice") return part.parts.some((one) => go(one, at, step, then));
		if (part.is === "ahead") return go(part.part, at, 1, () => true) === part.wanted && then(at);
		if (part.is === "before") {
			go(part.part, at, -1, () => true);
			return then(at);
		}
		if (part.is === "row") {
			const parts = inOrder(part.parts);
			const along = (k: number, now: number): boolean => (k === parts.length ? then(now) : go(parts[k], now, step, (to) => along(k + 1, to)));
			return along(0, at);
		}
		if (part.is === "other") {
			if (!part.part) unknown = true;
			const same = inOrder(((part.part && taken.get(part.part)) ?? "").split(""));
			const end = at + step * same.length;
			if (end < 0 || end > line.length) return false;
			const other = same.findIndex((sign, k) => sign.toUpperCase() !== line[step > 0 ? at + k : at - 1 - k].toUpperCase());
			looks += other < 0 ? same.length : other + 1;
			return other < 0 && then(end);
		}
		const rounds = (n: number, now: number): boolean => (n < part.max && go(part.part, now, step, (to) => (to !== now || n < part.min) && rounds(n + 1, to))) || (n >= part.min && then(now));
		return rounds(0, at);
	};
	const found = go(whole, place, 1, () => true);
	return looks > most || unknown ? null : { found, looks };
}

/** What RegExp does in no time on any paragraph. */
const NEAR = [
	"budget.{0,200}agreed",
	"(meeting|call).{0,200}(open|changed|plan)",
	"budget.{0,100}(agreed|call).{0,100}",
	"meeting.{0,60}anna.{0,60}invoice",
	"\\bbudget\\b[^.]{0,150}\\binvoice\\b",
	".{0,100}budget.{0,100}",
	"meeting\\s+.{0,100}budget",
	"(budget.{0,90}open|open.{0,90}budget)",
	"\\d+\\s*(things|euro).{0,200}budget",
	"\\w+ing\\b.{0,60}\\b\\w+ed\\b",
];
/** What takes RegExp seconds and minutes on a word of 1,000 letters, or on a row of a table. */
const DIVIDING = [
	"([A-Z]\\w+ ?){2}met\\s+[A-Z]\\w+",
	"(?:\\w+ ?){2}met\\s+\\w+",
	"(\\w+,? ?){2}met\\s+(\\w+,? ?)",
	"((\\w+ ?){2},? ?){2}met\\s+\\w+",
	"\\S+ ?\\S+ met \\w+",
	"(?:\\w{1,300} ?){2}met .{0,300}bob",
];

describe("how many looks RegExp can need", () => {
	it("is never more than is counted, whatever the expression is", A_WHILE, async () => {
		const seen = { all: 0, yes: 0, other: 0, many: 0 };
		await each(4000, (r) => {
			const strange = r.chance(3);
			const made = valid(r.chance(2) ? otherExpression(r, strange ? SIGNS : REPEATED) : anyExpression(r, 2, strange ? SIGNS : COMMON));
			if (!made) return;
			const { pattern } = made;
			const read = readExpression(pattern);
			expect(read, pattern).not.toBeNull();
			if (!read) return;
			const looks = looksFor(read);
			for (let k = 0; k < 4; k++) {
				const line = strange ? r.many(0, 9, () => r.pick(TEXTS)).join("") : commonLine(r, "a".repeat(9), "ab".repeat(5));
				const place = r.chance(2) ? 0 : r.below(line.length + 1);
				const needs = lookedFor(read.whole, line, place, 5000);
				if (!needs) continue;
				const what = `/${pattern}/i at ${place} in ${JSON.stringify(line)}`;
				if (!read.other) {
					const re = new RegExp(pattern, "iy");
					re.lastIndex = place;
					expect(needs.found, what).toBe(re.test(line));
				}
				const counted = looks.each(line)[place];
				expect(counted, what).toBeGreaterThanOrEqual(needs.looks);
				// By the length of the line alone, and by the rows of signs in it.
				expect(looks.most(line, Infinity), what).toBeGreaterThanOrEqual(counted);
				expect(looks.most(line, 0), what).toBeGreaterThanOrEqual(counted);
				seen.all++;
				if (needs.found) seen.yes++;
				if (read.other) seen.other++;
				if (needs.looks > 100) seen.many++;
			}
		});
		expect(seen.all).toBeGreaterThan(12_000);
		expect(seen.yes).toBeGreaterThan(2000);
		expect(seen.other).toBeGreaterThan(5000);
		expect(seen.many).toBeGreaterThan(250);
	});

	const looksOf = (pattern: string) => looksFor(readExpression(pattern));
	const count = (pattern: string, line: string) => looksOf(pattern).each(line).slice(0, line.length + 1).reduce((all, one) => all + one, 0);

	it.each(NEAR)("is little for words near each other: %s", (pattern) => {
		for (const length of [300, 1500, 9500]) {
			expect([length, count(pattern, transcript(length)) < 10 * LOOKS_IN_MS]).toEqual([length, true]);
			// That is known without counting for each line.
			expect([length, looksOf(pattern).most(transcript(length), 0) < LOOKS_IN_MS / 10]).toEqual([length, true]);
		}
	});

	it.each(DIVIDING)("is much where one word can be divided in many ways: %s", (pattern) => {
		expect(count(pattern, PICTURE.slice(0, 990))).toBeGreaterThan(100 * LOOKS_IN_MS);
	});

	it("is known of what cannot be counted round by round too", () => {
		// (Such a one was once counted as nothing, and RegExp took hours.)
		for (const pattern of ["(?:([^]*?|\\b)*Q|\\B)+Q", "((a*,?)*;?)*Q", "(?:(?:\\w{0,30} ?){1,30},?){1,30}Q"]) expect([pattern, count(pattern, "a".repeat(40)) > 100 * LOOKS_IN_MS]).toEqual([pattern, true]);
	});

	it("is much for an expression that could not be read, except on a few signs", () => {
		const looks = looksFor(null);
		expect(looks.most("a".repeat(16), 0)).toBeLessThan(LOOKS_IN_MS);
		expect(looks.most("a".repeat(300), 0)).toBeGreaterThan(1000 * LOOKS_IN_MS);
	});

	it("is less for \"\\1\" where its group cannot be", () => {
		const line = `"${"word ".repeat(200)}"`;
		expect(count("([\"'*_]).+?\\1.+?\\1", line)).toBeLessThan(10 * LOOKS_IN_MS);
		expect(count("(.).+?\\1.+?\\1", line)).toBeGreaterThan(100 * LOOKS_IN_MS);
	});

	it("is told by the line, not only by its length", () => {
		// In a word of 9,000 letters there are 9,000 places with up to 9,000 lengths each, and in as many words of one letter only one length.
		expect(count("\\w+x", "a".repeat(9000))).toBeGreaterThan(9000 ** 2 / 2);
		expect(count("\\w+x", "a ".repeat(4500))).toBeLessThan(9000 * 10);
		// "ana" is in "banana" twice, and an expression goes on behind each.
		expect(count("ana.{0,50}x", "banana")).toBeGreaterThan(count("ana.{0,50}x", "bananb"));
	});
});

/** The rows of a table as a plugin for tables writes it: every column as wide as its longest text. */
function rows(widths: number[], ...cells: string[][]): string[] {
	return cells.map((row) => `| ${row.map((c, i) => c.padEnd(widths[i])).join(" | ")} |`);
}
const CELLS = [
	"\\|\\s*[^|]+\\s*\\|\\s*[^|]+\\s*\\|\\s*[^|]+\\s*\\|\\s*done\\s*\\|",
	"^\\|\\s*([^|]*?)\\s*\\|\\s*([^|]*?)\\s*\\|\\s*([^|]*?)\\s*\\|\\s*done\\s*\\|$",
	"^\\|\\s*(.+?)\\s*\\|\\s*(.+?)\\s*\\|\\s*(.+?)\\s*\\|\\s*done",
];

describe("the quicker one of two ways", () => {
	/** Two ways that take so many milliseconds for a line of prose and for a row of a table, and which of them had how many lines. */
	const race = (one: Record<string, number>, other: Record<string, number>) => {
		let clock = 0;
		vi.spyOn(performance, "now").mockImplementation(() => clock);
		const had = { one: 0, other: 0 };
		const way = (name: "one" | "other", takes: Record<string, number>) => (text: string) => {
			clock += takes[text];
			had[name]++;
			return 7;
		};
		const find = quickerOf(way("one", one), way("other", other));
		return (text: string, lines: number) => {
			had.one = had.other = 0;
			const from = clock;
			for (let i = 0; i < lines; i++) expect(find(text)).toBe(7);
			return { ...had, ms: clock - from };
		};
	};

	it("has nearly all lines, whichever it is", () => {
		const slow = { prose: 2, row: 2 };
		const quick = { prose: 0.01, row: 0.01 };
		for (const [one, other, quicker] of [[slow, quick, "other"], [quick, slow, "one"]] as const) {
			const search = race(one, other);
			const had = search("prose", 5000);
			expect(had[quicker]).toBeGreaterThanOrEqual(4999);
			// The other way would have taken ten seconds, and for the quicker one alone it is 50 ms.
			expect(had.ms).toBeLessThan(70);
		}
	});

	it("is not told from the first line, on which both have to get ready", () => {
		// The one that is a hundred times as quick later took twice as long there, and the other had the next second.
		const search = race({ first: 100, prose: 0.01 }, { first: 50, prose: 1 });
		search("first", 1);
		expect(search("prose", 1000).other).toBeLessThan(5);
	});

	it("is another one when the notes become different", () => {
		const search = race({ prose: 0.01, row: 5 }, { prose: 1, row: 0.02 });
		expect(search("prose", 5000).one).toBeGreaterThan(4900);
		expect(search("row", 5000).other).toBeGreaterThan(4900);
		expect(search("prose", 5000).one).toBeGreaterThan(4900);
	});

	it("is not told from one line, for which the clock can be too coarse", () => {
		// Both take less than a tenth of a millisecond, and the clock shows that only once in ten lines.
		const search = race({ prose: 0.09 }, { prose: 0.03 });
		const { one } = search("prose", 1000);
		expect(one).toBeGreaterThan(5);
		expect(one).toBeLessThan(200);
	});
});

describe("how long a search takes", () => {
	/** Long paragraphs of ordinary prose, without a number in them. */
	const proseOf = (r: Random, length: number) => {
		const words = "We had a meeting with Anna Miller about the budget and then a call with Bob because the supplier wrote that everything is open and Maria Lopez agreed to it in her notes from Vienna so they go on".split(" ");
		let text = "";
		while (text.length < length) text += `${r.pick(words)}${r.chance(12) ? "." : ""} `;
		return text;
	};
	const paragraphs = () => {
		const r = new Random(4);
		const [some, long] = [Array.from({ length: 200 }, () => proseOf(r, 1500)), Array.from({ length: 20 }, () => proseOf(r, 9000))];
		return [...Array.from({ length: 5000 }, () => r.pick(some)), ...Array.from({ length: 100 }, () => r.pick(long)), "On 3.4.1979 and 1979-04-03 the balloon of Zoe Zimmer was flying."];
	};

	it("is little for names and years near each other in a thousand notes", () => {
		// It was stopped after three seconds for each of them. RegExp needs milliseconds for the first three, and minutes for the last two.
		const lines = paragraphs();
		for (const [pattern, found] of [
			["\\d{4}\\b.{0,200}[A-Z]\\w+", 1],
			["\\b[A-Z]\\w+\\b.{0,40}\\b[A-Z]\\w+\\b", 5101],
			["[A-Z][a-z]+ [A-Z][a-z]+.{0,60}[A-Z][a-z]+ [A-Z][a-z]+", 5101],
			["[A-Z][a-z]+ [A-Z][a-z]+.{0,80}\\d{4}", 0],
			[".{0,50}.{0,50}\\d{4}", 1],
			// (Here nearly every line has no year, and that is seen first.)
			["[A-Z][a-z]+.{0,100}\\d{4}.{0,100}[A-Z][a-z]+", 1],
			["[A-Z][a-z]+ [A-Z][a-z]+.{0,60}\\d\\d\\d\\d.{0,60}[A-Z][a-z]+ [A-Z][a-z]+", 0],
			["[A-Z]\\w+ .{0,100}\\d+[.,]\\d+.{0,60}[A-Z]\\w+", 1],
		] as const) {
			const spent = stopwatch();
			const find = lineFinder(pattern);
			const all = lines.map((line) => ({ ...find(line), length: line.length }));
			expect(spent(), pattern).toBeLessThan(REGEX_BUDGET_MS);
			expect([pattern, all.filter(({ at }) => at >= 0).length]).toEqual([pattern, found]);
			expect(all.filter(({ seen, length }) => seen < length)).toEqual([]);
		}
	});

	it.each(["(?<=the )budget.{0,50}agreed", "(?<!the )\\bbudget\\b.{0,50}\\bagreed\\b", "(['\"]).{0,80}\\1", "\\b(\\w+)\\b.{0,60}\\b\\1\\b", "budget (?:\\w{1,50} ){1,100}met"])("has the whole of an ordinary line at once: %s", (pattern) => {
		// (Each of these was tried on 200 signs of it first, then on 400, and so on, which took many times as long.)
		const line = proseOf(new Random(5), 1500);
		const find = lineFinder(pattern);
		const had = new Set<string>();
		for (const name of ["exec", "test"] as const) {
			const real = RegExp.prototype[name] as (this: RegExp, text: string) => RegExpExecArray & boolean;
			vi.spyOn(RegExp.prototype, name).mockImplementation(function (this: RegExp, text: string) {
				// (The expression itself is read with RegExp too.)
				if (text.length > 100) had.add(text);
				return real.call(this, text);
			});
		}
		const { seen } = find(line);
		vi.restoreAllMocks();
		expect(seen).toBe(line.length);
		expect([...had]).toEqual([line]);
	});

	it("is no longer for words near each other than it takes RegExp", async () => {
		// To the search in one walk a gap of 200 signs is 400 steps, and nearly every sign of such a text makes another set of them: it was stopped after three seconds, with a third of these notes searched.
		const r = new Random(1);
		const words = "we had a meeting with anna about the budget and then a call because bob agreed that the plan is open and changed since october so they go on with it".split(" ");
		const paragraph = () => r.many(270, 270, () => r.pick(words)).join(" ");
		const paragraphs = Array.from({ length: 300 }, paragraph);
		const vault = new FakeVault({ ...Object.fromEntries(Array.from({ length: 1000 }, (_, i) => [`Calls/${i}.md`, r.many(5, 5, () => r.pick(paragraphs)).join("\n\n")])), "Zeppelin.md": "The zeppelin was agreed on." });
		const count = (pattern: string) => grepVault.execute({ pattern, regex: true, notes_only: true }, makeCtx(vault));
		const spent = stopwatch();
		expect(await count("zeppelin.{0,200}(agreed|plan)")).toBe("1 matching line in 1 note (lines per note):\nZeppelin.md: 1");
		expect(await count("(meeting|call).{0,200}(agreed|changed|plan)")).toMatch(/^5000 matching lines in 1000 notes/);
		expect(await count("budget.{0,100}(agreed|plan).{0,100}")).toMatch(/^[45]\d{3} matching lines in \d{3,4} notes/);
		// None of them has it, so each is looked through to its end.
		expect(await count("(meeting|call).{0,200}(invoice|signed)")).toMatch(/^No note contains/);
		expect(spent()).toBeLessThan(REGEX_BUDGET_MS);
	});

	it.each(DIVIDING)("is not long on a line with a picture either: %s", async (pattern) => {
		// Up to ten seconds for this one line, and then "No match in the notes searched so far".
		const vault = new FakeVault({ "Clip.md": `![](data:image/png;base64,${PICTURE.slice(0, 960)})\nAnna Miller met Bob\n` });
		const spent = stopwatch();
		expect(await grepVault.execute({ pattern, regex: true }, makeCtx(vault))).toBe("1 matching line in 1 note:\nClip.md:2: Anna Miller met Bob");
		expect(await findInNote.execute({ path: "Clip", pattern, regex: true }, makeCtx(vault))).toMatch(/^1 match in Clip\.md/);
		expect(spent()).toBeLessThan(1000);
	});

	it("is short for any of these expressions on any of these lines", () => {
		const lines: Record<string, string> = {
			"prose 300": transcript(300),
			"prose 1500": transcript(1500),
			"prose 9500": transcript(9500),
			row: rows([40, 120, 20, 10], ["Pump 1", "Order the new seals from the supplier", "Anna", "open"])[0],
			"empty row": rows([40, 120, 20, 10], ["", "", "", ""])[0],
			"picture 990": `${PICTURE.slice(0, 990)} met budget done`,
			"picture 9000": `${PICTURE.slice(0, 9000)} met budget done`,
			"picture behind prose": `${transcript(3000)} ${PICTURE.slice(0, 6000)} met budget done`,
			"one letter": `${"a".repeat(9000)} met budget done`,
			spaces: `${" ".repeat(9000)} met budget done`,
		};
		const others = ["\\w+\\s+\\w+\\s+.{0,150}budget x", "[A-Z]\\w+ [A-Z]\\w+.{0,200}(agreed|done) x", "a{0,300}a{0,300}a{0,300}x?done!", ".{0,200}a.{0,200}a.{0,200}done!", "\\w?".repeat(40) + "met!", "[^.]*\\bbudget\\b.{0,100}\\bdone\\b[^.]*\\."];
		const slow: string[] = [];
		for (const pattern of [...NEAR, ...DIVIDING, ...CELLS, ...others])
			for (const [name, line] of Object.entries(lines)) {
				const spent = stopwatch();
				const { seen } = lineFinder(pattern)(line);
				if (spent() > 1000 || seen < line.length) slow.push(`${pattern} on ${name}: ${spent()} ms for ${seen} signs`);
			}
		expect(slow).toEqual([]);
	});
});

describe("a table with columns of equal width", () => {
	const table = rows([40, 120, 20, 10], ...Array.from({ length: 12 }, (_, i) => [`Pump ${i}`, "Order the new seals from the supplier", "Anna", i % 4 === 1 ? "done" : "open"]));

	it.each(CELLS)("has every row that %s matches", async (pattern) => {
		expect(table[0].length).toBe(203);
		const vault = new FakeVault({ "Parts.md": `${table.join("\n")}\n` });
		const out = await grepVault.execute({ pattern, regex: true }, makeCtx(vault));
		expect(out.split("\n").map((l) => l.slice(0, 20))).toEqual(["3 matching lines in ", "Parts.md:2: | Pump 1", "Parts.md:6: | Pump 5", "Parts.md:10: | Pump "]);
		expect(await findInNote.execute({ path: "Parts", pattern, regex: true }, makeCtx(vault))).toMatch(/^3 matches in Parts\.md/);
	});

	it.each(CELLS)("on the slowest computer too: %s", (pattern) => {
		let clock = 0;
		vi.spyOn(performance, "now").mockImplementation(() => (clock += 30));
		expect(lineFinder(pattern)(table[1])).toEqual({ at: 0, seen: table[1].length });
		expect(lineFinder(pattern)(table[0])).toEqual({ at: -1, seen: table[0].length });
	});

	it.each(CELLS)("and a row with nothing in it does not stop Obsidian: %s", (pattern) => {
		const [empty] = rows([23, 23, 23, 23], ["", "", "", ""]);
		const spent = stopwatch();
		// RegExp takes ten seconds for the first of the three, although it is only a hundred characters.
		expect(lineFinder(pattern)(empty)).toEqual({ at: -1, seen: empty.length });
		expect(spent()).toBeLessThan(1000);
	});
});

describe("a paragraph of 10,000 characters", () => {
	it.each([".*meeting.*anna.*invoice.*", "(meeting|call).*(anna|bob).*(budget|cost).*(invoice|receipt)", "\\bmeeting\\b.*\\d{4}-\\d{2}.*[a-z]+ed.*\\binvoices?\\b.*"])("%s answers at once", (pattern) => {
		const line = transcript(10_000);
		const spent = stopwatch();
		expect(lineFinder(pattern)(line)).toEqual({ at: -1, seen: 10_000 });
		expect(spent()).toBeLessThan(200);
		expect(lineFinder(pattern)(`${line} meeting anna 2026-10 budget ended invoice`).at).toBeGreaterThanOrEqual(0);
	});

	it("is searched to its end, however long it is, and the part with the words is shown", async () => {
		const vault = new FakeVault({ "Meetings/One paragraph.md": `${"nothing yet ".repeat(4000)}the meeting where anna asked for the invoice${" and so on".repeat(100)}\n` });
		const out = await grepVault.execute({ pattern: ".*meeting.*anna.*invoice.*", regex: true }, makeCtx(vault));
		expect(out).toMatch(/^1 matching line in 1 note:\nMeetings\/One paragraph\.md:1: ….*the meeting where anna asked for the invoice/);
		expect(await findInNote.execute({ path: "Meetings/One paragraph.md", pattern: ".*meeting.*anna.*invoice.*", regex: true }, makeCtx(vault))).toContain("the meeting where anna asked for the invoice");
	});
});

describe("an expression that is slow on a long line", () => {
	// (RegExp only knows what "\1" is.)
	const slow = "(\\S)\\S* ?\\S+ met (?:\\1|bob)";
	/** The times that the parts of a line take, one after the other. */
	const took = (...ms: number[]) => {
		let clock = 0;
		let looks = 0;
		vi.spyOn(performance, "now").mockImplementation(() => (clock += looks++ % 2 ? (ms.shift() ?? 0) : 0));
	};

	it("does not stop Obsidian when a picture begins behind a page of prose", () => {
		// The time for the prose says nothing about the picture, on which RegExp took minutes.
		const line = `${transcript(3000)} ${PICTURE.slice(0, 6000)} met nobody`;
		for (const pattern of [slow, "([A-Z]\\w+ ?){2}met \\1"]) {
			const spent = stopwatch();
			const { at, seen } = lineFinder(pattern)(line);
			expect(at).toBe(-1);
			expect(seen).toBeGreaterThan(3000);
			expect(seen).toBeLessThan(line.length);
			expect(spent()).toBeLessThan(3000);
		}
	});

	it("nor when the first word of it comes late in the line", () => {
		// Up to there RegExp has nothing to do, so it is quick with 6,400 signs, and took five seconds for all of them.
		const spent = stopwatch();
		const { seen } = lineFinder("anna(.{1,300} ){4}\\1!")(`${PICTURE.slice(0, 6000)} ${transcript(3000)} !`);
		expect(seen).toBeGreaterThan(6000);
		expect(seen).toBeLessThan(9000);
		expect(spent()).toBeLessThan(2000);
	});

	it("nor when it has too many steps to go along the line with", () => {
		const spent = stopwatch();
		const { at, seen } = lineFinder("(?:\\w{1,3000} ?){2}met")(`${PICTURE.slice(0, 9000)} met`);
		// So much of it as does not take long.
		expect(at).toBe(-1);
		expect(seen).toBeGreaterThan(50);
		expect(lineFinder("(?:\\w{1,3000} ?){2}met")(`${PICTURE.slice(0, 5000)} met`)).toEqual({ at: 0, seen: 5004 });
		expect(spent()).toBeLessThan(3000);
		expect(lineFinder("(?:\\w{1,3000} ?){2}met")("Anna Miller met Bob")).toEqual({ at: 0, seen: 19 });
	});

	it.each(["anna (?:\\w{1,50} ){1,100}met", "(\\w{1,50} ){1,100}met", "\\banna\\W(?:\\w{1,30} ){0,100}met", "anna (?:\\S{1,40} ){0,80}(?:met|bob)", "(?:\\w{1,25} ){0,100}met"])("finds short lines however many parts it has: %s", async (pattern) => {
		// (More than 150 parts, and more than 5,000 steps: neither way was tried, not even on a line of a few words.)
		const vault = new FakeVault({ "Calls.md": "Anna Miller met Bob\nand anna wrote the plan for bob and then we met there\nnobody was there\n" });
		expect(await grepVault.execute({ pattern, regex: true, notes_only: true }, makeCtx(vault))).toBe("2 matching lines in 1 note (lines per note):\nCalls.md: 2");
		const line = `${transcript(1500)} anna ${"and so on ".repeat(20)}met`;
		expect(lineFinder(pattern)(line)).toEqual({ at: new RegExp(pattern, "i").exec(line)?.index, seen: line.length });
	});

	it.each([
		["(?<=\\|)\\s*([^|]+)\\b([^|]*?).*?\\1\\s*\\|\\s*\\1\\b", transcript(9000)],
		["(?<!\\w)(.{5,40})(?<=\\s)\\1.*\\1$", `${transcript(600)}${" ".repeat(1500)}${transcript(600)}`],
		["([\"']).{0,100}(.+?)[^.]*\\1$", `"${transcript(8000)}"\u2014`],
		["(\\S+\\s\\S+\\s\\S+).*\\1 !", transcript(9000)],
		["^\\|\\s*(.+?)\\s*\\|\\s*(.+?)\\s*\\|\\s*\\1\\s*\\|", rows([200, 300, 100, 50], ["Pump 1", "Order", "Anna", "Bob"])[0]],
		["(?:([^]*?|\\2\\d{1,}|\\b)*\\1|\\B)+\\1Q", PICTURE],
		// In a line with a dash each sign that is compared with "\\1" takes fifty times as long, and also in a part of it without the dash.
		["(\\w{500}).*\\1", `${"a".repeat(520)} ${`${"a".repeat(499)} `.repeat(18)}\u2014`],
		["(?i:(\\S+ ?)\\S+ ?\\S+ ?\\S+ met)", `${PICTURE.slice(0, 300)} !`],
		["(?s:(\\S+ ?)\\S+ ?\\S+ ?\\S+ met)", `${PICTURE.slice(0, 300)} !`],
	])("never holds the window for long, whatever RegExp would take: %s", (pattern, line) => {
		// (Minutes and hours, each for a line of its own.)
		try {
			new RegExp(pattern);
		} catch {
			// ("(?i:" is new, and an older Node does not know it.)
			return;
		}
		const spent = stopwatch();
		lineFinder(pattern)(line);
		expect(spent()).toBeLessThan(1000);
	});

	it("finds a row of a table in which the same text stands twice", () => {
		for (const row of rows([40, 120, 20, 10], ["Anna", "Order the new seals", "Anna", "open"], ["Anna", "Order the new seals", "Bob", "Anna"])) expect(lineFinder("\\|\\s*([^|]+?)\\s*\\|(?:.*\\|)?\\s*\\1\\s*\\|")(row)).toEqual({ at: 0, seen: row.length });
	});

	it("does not take the place where a line was cut for its end", () => {
		// All of such a line takes too long, so its first part is tried. It was said to match, because "$" was thought to be there.
		const cut = `${"ab".repeat(4000)}!`;
		for (const pattern of ["(\\w)\\w* ?\\w*\\1$", "(\\w)\\w* ?\\w*\\1\\b(?!!)"]) {
			const { at, seen } = lineFinder(pattern)(cut);
			expect([pattern, at]).toEqual([pattern, -1]);
			expect(seen).toBeGreaterThan(20);
			expect(seen).toBeLessThan(cut.length);
		}
		// So also behind the 10,000 signs that are looked at.
		expect(lineFinder("(b)a+\\1$")(`${"x".repeat(9995)}baaab, and on`)).toEqual({ at: -1, seen: 10_000 });
		expect(lineFinder("(b)a+\\1$")(`${"x".repeat(9990)}baaab`)).toEqual({ at: 9990, seen: 9995 });
	});

	it("is not looked for where a word of it is missing", () => {
		expect(lineFinder(slow)(PICTURE)).toEqual({ at: -1, seen: 10_000 });
	});

	it("is searched whole when nothing in it is only known to RegExp", async () => {
		// A part of the text says nothing about how long a picture behind it takes.
		const vault = new FakeVault({ "Clipped.md": `${transcript(3200)} ${PICTURE.slice(0, 1700)} met\nAnna Miller met Bob\n` });
		const spent = stopwatch();
		expect(await grepVault.execute({ pattern: "\\S+ ?\\S+ met", regex: true, notes_only: true }, makeCtx(vault))).toBe("2 matching lines in 1 note (lines per note):\nClipped.md: 2");
		expect(await grepVault.execute({ pattern: "\\S+ ?\\S+ met \\w+", regex: true }, makeCtx(vault))).toBe("1 matching line in 1 note:\nClipped.md:2: Anna Miller met Bob");
		expect(spent()).toBeLessThan(1000);
	});

	it("nor does one with a single repeat stop Obsidian", () => {
		const spent = stopwatch();
		// RegExp takes three seconds.
		expect(lineFinder("[A-Z]\\w+,?\\s?\\w{1,9} met")(PICTURE)).toEqual({ at: -1, seen: 10_000 });
		expect(spent()).toBeLessThan(1000);
	});

	it("is tried on all of a line that is hardly longer than a part that took a while", () => {
		const line = `${"a".repeat(490)} Bertha met A`;
		took(0.1, 0.1, 0.1, 4, 60);
		expect(lineFinder("(\\w)\\w+ ?\\w* met \\1")(line)).toEqual({ at: 0, seen: line.length });
	});

	it("is stopped in the middle of a line, unless the computer was only busy with something else", () => {
		const line = `${"x".repeat(1000)} met y`;
		const find = lineFinder("(\\w)\\w+ ?\\w* met \\1");
		// Every look at the clock is a second later.
		let clock = 0;
		vi.spyOn(performance, "now").mockImplementation(() => (clock += 1000));
		const { at, seen } = find(line);
		expect(at).toBe(-1);
		expect(seen).toBeGreaterThan(0);
		expect(seen).toBeLessThan(line.length);
		// Only one of them is.
		took(0.01, 5000);
		expect(find(line)).toEqual({ at: -1, seen: line.length });
	});

	it("is tried on as much of the line as is quick, and the result says so", async () => {
		const vault = new FakeVault({ "Clipped.md": `${PICTURE.slice(0, 9000)} met nobody\nAnna Miller met Bob\n` });
		const spent = stopwatch();
		const out = await grepVault.execute({ pattern: slow, regex: true }, makeCtx(vault));
		// The whole line would take minutes.
		expect(spent()).toBeLessThan(3000);
		expect(out).toBe("(1 long line was only searched in the first part, because this pattern is slow. Use a simpler pattern.)\n1 matching line in 1 note:\nClipped.md:2: Anna Miller met Bob");
		expect(await findInNote.execute({ path: "Clipped", pattern: slow, regex: true }, makeCtx(vault))).toMatch(/^\(1 long line was only searched in the first part, because this pattern is slow\. Use a simpler pattern\.\)\n1 match in Clipped\.md/);
	});

	it("is tried on all of it when it is not slow there", () => {
		const line = `${transcript(9000)} Anna  Miller 27 euro, ${transcript(500)}`;
		expect(lineFinder("miller\\s+\\d+\\s+\\w+,")(line)).toEqual({ at: line.indexOf("Miller"), seen: line.length });
	});

	it("find_in_note says too when a line was too long", async () => {
		const vault = new FakeVault({ "Long.md": `${"x".repeat(12_000)} late\n` });
		expect(await findInNote.execute({ path: "Long", pattern: "late$", regex: true }, makeCtx(vault))).toMatch(/^\(1 line longer than 10000 characters was only searched up to there\.\)\nNo lines in Long\.md contain "late\$"/);
	});

	it("says so as well when it was not said to be an expression", async () => {
		const vault = new FakeVault({ "Clipped.md": `${PICTURE.slice(0, 9000)} met nobody\n`, "Long.md": `${"x ".repeat(6000)} late\n` });
		const both = "(Searched both as literal text and as a regular expression.)\n";
		expect(await grepVault.execute({ pattern: slow }, makeCtx(vault))).toBe(`${both}(1 line longer than 10000 characters was only searched up to there.)\n(1 long line was only searched in the first part, because this pattern is slow. Use a simpler pattern.)\nNo note contains "${slow}".`);
		expect(await grepVault.execute({ pattern: "late$" }, makeCtx(vault))).toBe(`${both}(1 line longer than 10000 characters was only searched up to there.)\nNo note contains "late$".`);
		expect(await grepVault.execute({ pattern: "early$" }, makeCtx(new FakeVault({ "Short.md": "late\n" })))).toBe(`${both}No note contains "early$".`);
	});

	it("is stopped within a table as well, whose rows are not that long", async () => {
		// Every look at the clock is a tenth of a second later.
		let clock = 0;
		vi.spyOn(performance, "now").mockImplementation(() => (clock += 100));
		const vault = new FakeVault({ "Table.md": `${"| Pump 1".padEnd(195)} | done |\n`.repeat(190) });
		const out = await grepVault.execute({ pattern: "done\\s*\\|$", regex: true, notes_only: true }, makeCtx(vault));
		expect(out).toMatch(/^\(This pattern is slow: the search was stopped after 3 s with 0 of 1 notes searched, so the result is incomplete\..*\)\n\d+ matching lines in 1 note/);
		expect(Number(/(\d+) matching lines/.exec(out)?.[1])).toBeLessThan(40);
		clock = 0;
		expect(await findInNote.execute({ path: "Table", pattern: "done\\s*\\|$", regex: true, limit: 1 }, makeCtx(vault))).toMatch(/^\(This pattern is slow: the search was stopped after 3 s at line \d+ of 191, /);
	});

	it("is stopped within a note of long lines, and what was found there is kept", async () => {
		// Every look at the clock is a tenth of a second later.
		let clock = 0;
		vi.spyOn(performance, "now").mockImplementation(() => (clock += 100));
		const vault = new FakeVault({ "Big.md": `${"needle 1, and more of it".padEnd(600, " .")}\n`.repeat(50) });
		const out = await grepVault.execute({ pattern: "needle \\d+", regex: true, notes_only: true }, makeCtx(vault));
		expect(out).toMatch(/^\(This pattern is slow: the search was stopped after 3 s with 0 of 1 notes searched, so the result is incomplete\..*\)\n\d+ matching lines in 1 note/);
		expect(Number(/(\d+) matching lines/.exec(out)?.[1])).toBeLessThan(40);
		clock = 0;
		expect(await findInNote.execute({ path: "Big", pattern: "needle \\d+", regex: true, limit: 1 }, makeCtx(vault))).toMatch(/^\(This pattern is slow: the search was stopped after 3 s at line \d+ of \d+, /);
	});
});
