import { afterEach, describe, expect, it, vi } from "vitest";
import { REGEX_BUDGET_MS, findInNote, grepVault } from "../src/tools";
import { lineFinder } from "../src/tools/line-finder";
import { steadyFinder } from "../src/tools/steady-finder";
import type { ToolContext } from "../src/types";
import { FakeVault } from "./fakes";
import { each, type Random } from "./random";
import { stopwatch } from "./spent";

/**
 * An expression that RegExp takes minutes for on one long line, and nothing can interrupt it: words with ".*"
 * between them are looked for in another way, and so is any other expression with several repeats. Both have to say
 * yes to exactly the same lines. What neither of them knows sees as much of a long line as it can look at quickly.
 */

function makeCtx(vault: FakeVault): ToolContext {
	return { vault, search: async () => [], approve: async () => "approve", maxResultChars: 12000 };
}

afterEach(() => {
	vi.restoreAllMocks();
});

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
	it("says yes to exactly the lines RegExp does", async () => {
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

/** An expression of any kind: repeats in groups, looks ahead, edges, classes. */
function anyExpression(r: Random, depth = 2): string {
	const item = (): string => {
		if (r.chance(12)) return r.pick(["^", "$", "\\b", "\\B"]);
		const times = r.chance(3) ? r.pick([...TIMES, "{1,3}?", "{0,}", "??"]) : "";
		if (depth === 0 || !r.chance(6)) return r.pick([...SIGNS, "[]", "[^]", "[\\]a]", "[^\\W]", "\\x61", "\\u0062", "\\t", "{"]) + times;
		return `${r.pick(["(", "(?:", "(?=", "(?!", `(?<n${r.below(1e9)}>`])}${r.many(1, 3, () => (r.chance(8) ? "" : anyExpression(r, depth - 1))).join("|")})${times}`;
	};
	const all = r.many(1, 4, item).join("");
	return depth === 2 && r.chance(4) ? `${all}|${r.many(1, 3, item).join("")}` : all;
}

describe("finding a line in one walk along it", () => {
	it("says the same place as RegExp, whatever the expression is", async () => {
		const seen = { yes: 0, no: 0 };
		await each(1500, (r) => {
			const pattern = anyExpression(r);
			let re: RegExp;
			try {
				re = new RegExp(pattern, "i");
			} catch {
				return;
			}
			const find = steadyFinder(pattern);
			for (let k = 0; k < 6; k++) {
				const line = r.many(0, 9, () => r.pick(TEXTS)).join("");
				const at = re.exec(line)?.index ?? -1;
				expect(find?.(line, line.length), `/${pattern}/i in ${JSON.stringify(line)}`).toBe(at);
				// In a long line it is not RegExp that says which cannot match.
				if (!pattern.includes("$")) expect(find?.(line + " ".repeat(1000), line.length), `/${pattern}/i in ${JSON.stringify(line)} of a long line`).toBe(at);
				seen[at >= 0 ? "yes" : "no"]++;
			}
		});
		expect(seen.yes).toBeGreaterThan(1500);
		expect(seen.no).toBeGreaterThan(1500);
	});

	it("and on a line it cannot remember all of", async () => {
		// Behind each "b" another set of places: more of them than are kept.
		const pattern = "!.{14}a\\s*x*(?:c|ab*)";
		await each(20, (r) => {
			const line = r.many(6000, 6000, () => r.pick(["a", "b"])).join("").split("");
			for (let k = 0; k < 3; k++) line[r.below(line.length)] = "!";
			expect(steadyFinder(pattern)?.(line.join(""), line.length)).toBe(new RegExp(pattern).exec(line.join(""))?.index ?? -1);
		});
	});

	it("knows that the line goes on behind the part it was given", () => {
		const find = (pattern: string, most: number) => steadyFinder(pattern)?.("so late now", most);
		expect(find("late$", 7)).toBe(-1);
		expect(find("la\\w*\\b", 6)).toBe(-1);
		expect(find("la\\w*\\b", 7)).toBe(3);
		expect(find("la\\w*\\B", 6)).toBe(3);
		expect(find("la\\w*\\s*n", 8)).toBe(-1);
		expect(find("la\\w*\\s*n", 9)).toBe(3);
	});

	it("leaves to RegExp what it does not know, and what has too many steps", () => {
		for (const pattern of ["(a+)b+\\1", "(?<x>a+)b+\\k<x>", "(?<=a+)b+", "(?<!a)b+c+", "\\ca+b+", "\\p{L}+b+", "\\w{1,400}b+", "((a{99}){99}){99}b+"]) expect([pattern, steadyFinder(pattern)]).toEqual([pattern, null]);
		// Nothing, as often as you like, is still nothing.
		expect(steadyFinder("(){999999999}a+b+")?.("xaab", 4)).toBe(1);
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
		const line = `${"a".repeat(190)} Bertha met A`;
		took(0.1, 4, 60);
		expect(lineFinder("(\\w)\\w+ ?\\w* met \\1")(line)).toEqual({ at: 0, seen: line.length });
	});

	it("is not tried on a part that will take long, unless the computer was only busy with something else", () => {
		const line = "x".repeat(1000);
		took(0.1, 4, 60, 60);
		expect(lineFinder("(\\w)\\w+ ?\\w* met \\1")(line)).toEqual({ at: -1, seen: 200 });
		took(0.1, 0.2, 60, 0.4);
		expect(lineFinder("(\\w)\\w+ ?\\w* met \\1")(line)).toEqual({ at: -1, seen: 1000 });
	});

	it("is tried on as much of the line as is quick, and the result says so", async () => {
		const vault = new FakeVault({ "Clipped.md": `${PICTURE}\nAnna Miller met Bob\n` });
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
		const vault = new FakeVault({ "Clipped.md": `${PICTURE}\n`, "Long.md": `${"x ".repeat(6000)} late\n` });
		const both = "(Searched both as literal text and as a regular expression.)\n";
		expect(await grepVault.execute({ pattern: slow }, makeCtx(vault))).toBe(`${both}(1 line longer than 10000 characters was only searched up to there.)\n(1 long line was only searched in the first part, because this pattern is slow. Use a simpler pattern.)\nNo note contains "${slow}".`);
		expect(await grepVault.execute({ pattern: "late$" }, makeCtx(vault))).toBe(`${both}(1 line longer than 10000 characters was only searched up to there.)\nNo note contains "late$".`);
		expect(await grepVault.execute({ pattern: "early$" }, makeCtx(new FakeVault({ "Short.md": "late\n" })))).toBe(`${both}No note contains "early$".`);
	});

	it("is stopped within a table as well, whose rows are not that long", async () => {
		// Every look at the clock is a second later.
		let clock = 0;
		vi.spyOn(performance, "now").mockImplementation(() => (clock += 1000));
		const vault = new FakeVault({ "Table.md": `${"| Pump 1".padEnd(195)} | done |\n`.repeat(190) });
		const out = await grepVault.execute({ pattern: "done\\s*\\|$", regex: true, notes_only: true }, makeCtx(vault));
		expect(out).toMatch(/^\(This pattern is slow: the search was stopped after 3 s with 0 of 1 notes searched, so the result is incomplete\..*\)\n\d matching lines in 1 note/);
		clock = 0;
		expect(await findInNote.execute({ path: "Table", pattern: "done\\s*\\|$", regex: true, limit: 1 }, makeCtx(vault))).toMatch(/^\(This pattern is slow: the search was stopped after 3 s at line \d of 191, /);
	});

	it("is stopped within a note of long lines, and what was found there is kept", async () => {
		// Every look at the clock is a second later.
		let clock = 0;
		vi.spyOn(performance, "now").mockImplementation(() => (clock += 1000));
		const vault = new FakeVault({ "Big.md": `${"needle 1, and more of it".padEnd(600, " .")}\n`.repeat(50) });
		const seconds = REGEX_BUDGET_MS / 1000;
		const out = await grepVault.execute({ pattern: "needle \\d+", regex: true, notes_only: true }, makeCtx(vault));
		expect(out).toMatch(/^\(This pattern is slow: the search was stopped after 3 s with 0 of 1 notes searched, so the result is incomplete\..*\)\n\d+ matching lines in 1 note/);
		expect(Number(/(\d+) matching lines/.exec(out)?.[1])).toBeLessThanOrEqual(seconds + 1);
		clock = 0;
		expect(await findInNote.execute({ path: "Big", pattern: "needle \\d+", regex: true, limit: 1 }, makeCtx(vault))).toMatch(/^\(This pattern is slow: the search was stopped after 3 s at line \d of \d+, /);
	});
});
