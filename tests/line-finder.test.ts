import { afterEach, describe, expect, it, vi } from "vitest";
import { REGEX_BUDGET_MS, findInNote, grepVault } from "../src/tools";
import { lineFinder } from "../src/tools/line-finder";
import type { ToolContext } from "../src/types";
import { FakeVault } from "./fakes";
import { each, type Random } from "./random";
import { stopwatch } from "./spent";

/**
 * An expression that RegExp takes minutes for on one long line, and nothing can interrupt it: words with ".*"
 * between them are looked for in another way, which has to say yes to exactly the same lines, and any other
 * expression sees as much of a long line as it can look at quickly.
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
	const slow = "\\S+ ?\\S+ met";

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
