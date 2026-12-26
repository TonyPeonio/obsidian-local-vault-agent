import { describe, expect, it } from "vitest";
import { chunkMarkdown, stripFrontmatter, unchunkedText } from "../src/chunker";
import { maskProse, stripFrontmatter as bodyOf } from "../src/gardener";
import { CodeFences, headingIn, localDate, propertiesLength, replaceBetween, withoutAtEnd } from "../src/note-lines";
import { addRelatedLinks } from "../src/orphan-homes";
import { hasFrontmatter } from "../src/prompts";
import { extractSection, grepVault, listSections } from "../src/tools";
import { FakeVault } from "./fakes";

/** Where a note's properties end and its code begins: one answer, for everything that reads notes. */

const F = "```";

describe("a heading", () => {
	it.each<[string, { level: number; text: string } | null]>([
		["# Plan", { level: 1, text: "Plan" }],
		["###### Six", { level: 6, text: "Six" }],
		["####### Seven", null],
		["#tag", null],
		[" # A space before it", null],
		["##\tA tab", { level: 2, text: "A tab" }],
		["## Plan ##", { level: 2, text: "Plan" }],
		["## Plan ##  \r", { level: 2, text: "Plan" }],
		// These signs are the name's own.
		["# Learning C#", { level: 1, text: "Learning C#" }],
		["# C# ##", { level: 1, text: "C#" }],
		["# ", { level: 1, text: "" }],
		["# ##", { level: 1, text: "" }],
		["#", null],
		["", null],
	])("%j", (line, expected) => {
		expect(headingIn(line)).toEqual(expected);
	});

	it("whose name ends in # is found by that name, wherever sections are read", async () => {
		const note = "# Languages\n\n## C#\n\nFrom Microsoft.\n\n## C\n\nOlder.\n";
		expect(chunkMarkdown(note).map((c) => `${c.heading}: ${c.text}`)).toEqual(["C#: From Microsoft.", "C: Older."]);
		expect(extractSection(note, "C#")?.text).toContain("Microsoft");
		expect(extractSection(note, "C")?.text).toContain("Older");
		expect(await listSections.execute({ heading: "C#" }, { vault: new FakeVault({ "L.md": note }) } as never)).toContain("Microsoft");
	});
});

describe("cutting a text without looking through it again and again", () => {
	it("the signs at the end, and only there", () => {
		expect(withoutAtEnd("--a--b--", "-_")).toBe("--a--b");
		expect(withoutAtEnd("a", "-")).toBe("a");
		expect(withoutAtEnd("---", "-")).toBe("");
		expect(withoutAtEnd("", "-")).toBe("");
	});

	it("every stretch from one mark to the next one that closes it, as the expression for it does", () => {
		const same = (text: string) => expect(replaceBetween(text, "<!--", "-->", (s) => `(${s.length})`), text).toBe(text.replace(/<!--[^]*?-->/g, (s) => `(${s.length})`));
		for (const text of ["", "a", "a <!-- b --> c", "<!-- a --><!-- b -->", "<!-- a <!-- b --> c -->", "<!-- never closed", "--> <!--", "<!--->", "<!---->", "<!-- a\n\nb -->\n<!-- c"]) same(text);
	});
});

describe("the properties of a note", () => {
	// [the note, its properties, the rest], as Obsidian's own function splits it (1.16.2).
	const NOTES: [string, string, string, string][] = [
		["some", "---\na: b\nc: d\n---\ntext\n", "a: b\nc: d", "text\n"],
		["with the line ends of Windows", "---\r\na: b\r\n---\r\ntext\r\n", "a: b", "text\r\n"],
		["none in the block, and a line across the page later", "---\n---\nText here\n\n---\nmore", "", "Text here\n\n---\nmore"],
		["nothing after them", "---\na: b\n---", "a: b", ""],
		["spaces after the end", "---\na: b\n---  \ntext", "a: b", "text"],
		["a list in them that begins with a line of its own", "---\na:\n  - ---\n---\ntext", "a:\n  - ---", "text"],
		["four signs do not end them", "---\na: b\n----\nc: d\n---\ntext", "a: b\n----\nc: d", "text"],
	];
	const NONE: [string, string][] = [
		["a line across the page", "text\n\n---\nmore\n---\n"],
		["no end", "---\na: b\n"],
		["something after the signs", "--- a\nb\n---\n"],
		["an empty line first", "\n---\na: b\n---\n"],
		["nothing", ""],
	];

	it.each(NOTES)("%s", (_what, note, properties, rest) => {
		expect(note.slice(propertiesLength(note))).toBe(rest);
		expect(stripFrontmatter(note)).toEqual({ frontmatter: properties, body: rest });
		expect(bodyOf(note)).toBe(rest);
		expect(hasFrontmatter(note)).toBe(true);
		// Where no name is linked: every sign of them blank, and all after them in its place.
		const masked = maskProse(note);
		expect(masked).toHaveLength(note.length);
		expect(masked.slice(0, note.length - rest.length).trim()).toBe("");
		expect(chunkMarkdown(note).map((c) => c.text).join("\n\n")).toBe(rest.replace(/\r/g, "").trim());
	});

	it.each(NONE)("none: %s", (_what, note) => {
		expect(propertiesLength(note)).toBe(0);
		expect(stripFrontmatter(note)).toEqual({ frontmatter: "", body: note });
		expect(bodyOf(note)).toBe(note);
		expect(hasFrontmatter(note)).toBe(false);
	});
});

describe("which lines are in a code block", () => {
	/** The lines of a note; "+" for each that is in a block, begins or ends one, "-" for each that is not. */
	const NOTES: [string, string[], string][] = [
		["the marks belong to it", ["a", F, "b", F, "c"], "-+++-"],
		["up to three spaces in front of it", ["   " + F, "b", "   " + F, "c"], "+++-"],
		["four are indented code, which opens nothing", ["    " + F, "b"], "--"],
		["nor does a tab", ["a", "", "\t" + F, "", "b"], "-----"],
		["up to three more than the words of an item", ["- a", "     " + F, "     b", "     " + F, "c"], "-+++-"],
		["four more are not", ["- a", "      " + F, "      b"], "---"],
		["the words of an item may stand four columns behind its mark", ["-    a", "        " + F, "        b", "        " + F, "c"], "-+++-"],
		["with five they are code in it, and the item begins one behind the mark", ["-     a", "     " + F, "     b", "     " + F, "c"], "-+++-"],
		["so eight are too many there", ["-     a", "        " + F, "        b"], "---"],
		["one behind the mark of an item", ["- " + F, "  b", "  " + F, "  c"], "+++-"],
		["the next item ends one that has no end", ["- " + F, "  b", "- c"], "++-"],
	];
	it.each(NOTES)("%s", (_what, lines, code) => {
		const fences = new CodeFences();
		const got = lines.map((l) => {
			const is = fences.take(l);
			// After a line that is in none, none is open.
			if (!is) expect(fences.inside).toBe(false);
			return is ? "+" : "-";
		});
		expect(got.join("")).toBe(code);
	});
});

describe("a heading in a code block is none", () => {
	/** A note, and the headings it has. */
	const NOTES: [string, string, string[]][] = [
		["a block", `# A\n\n${F}sh\n# no\n${F}\n\n# B\n\nx`, ["A", "B"]],
		["code on one line, that begins like a block", `# A\n\n${F}npm run dev${F} starts it.\n\n# B\n\nx`, ["A", "B"]],
		["a longer mark around a shorter one", `${F}\u0060\n${F}js\n# no\n${F}\n# no\n${F}\u0060\n\n# B\n\nx`, ["B"]],
		["the other mark in it", `~~~\n${F}\n# no\n~~~\n\n# B\n\nx`, ["B"]],
		["a line in it that begins like its end", `${F}\n${F} a\n# no\n${F}\n\n# B\n\nx`, ["B"]],
		["one between the lines of a list", `- a\n  ${F}\n  # no\n  ${F}\n\n# B\n\nx`, ["B"]],
		["one behind a list mark", `- ${F}sh\n  # no\n  ${F}\n\n# B\n\nx`, ["B"]],
		["one behind a number, with tabs", `1. ${F}sh\n\tnpm\n\t${F}\n\n# B\n\nx`, ["B"]],
		["one behind a task", `- [ ] ${F}sh\n  npm\n  ${F}\n\n# B\n\nx`, ["B"]],
		["one in a list, without an end: it ends with the list", `- a\n  ${F}\n  npm\n\n# B\n\nx`, ["B"]],
		["one behind a list mark, without an end", `- ${F}sh\n  npm\n\n# B\n\nx`, ["B"]],
		["an indented one after a list and another paragraph is in no list", `- a\n\nword\n\n  ${F}\n# no\n  ${F}\n\n# B\n\nx`, ["B"]],
		["one without an end", `# A\n\nx\n\n${F}\n# no\n\n# no\n`, ["A"]],
		["code pasted into a list without its indentation", `- a\n\n  ${F}sh\nnpm install\nnpm start\n  ${F}\n\n# B\n\nx`, ["B"]],
		["a heading in the middle of such code ends the list", `# A\n\n- a\n  ${F}sh\n  npm\n# B\n\nx`, ["A", "B"]],
		["behind a tab, in no list, it is a line of code and opens nothing", `word\n\n\t${F}\n\n# B\n\nx`, ["B"]],
		["not far enough in to belong to the list's item", `1. one\n  ${F}\n# no\n  ${F}\n\n# B\n\nx`, ["B"]],
		["of an item above the one before it", `1. Install:\n    - git and node\n\n    ${F}sh\n    # no\n    ${F}\n\n2. Build.\n\n# B\n\nx`, ["B"]],
		["the same without an empty line, two levels up", `- a\n  - b\n    - c\n  ${F}\n  # no\n  ${F}\n\n# B\n\nx`, ["B"]],
		["in an item with a long number", `10. ten\n\n    ${F}\n    # no\n    ${F}\n\n# B\n\nx`, ["B"]],
		["in a list that is indented with tabs", `1. a\n\t- b\n\t\t${F}\n\t\t# no\n\t\t${F}\n\n# B\n\nx`, ["B"]],
		["a tab does not end a block that stands in no list", `${F}\n\t${F}\n# no\n${F}\n\n# B\n\nx`, ["B"]],
		["waves with a backtick behind them", "~~~ a`b\n# no\n~~~\n\n# B\n\nx", ["B"]],
		["the line ends of Windows", `${F}\r\n# no\r\n${F}\r\n\r\n# B\r\n\r\nx`, ["B"]],
	];

	it.each(NOTES)("%s", async (_what, note, headings) => {
		const fences = new CodeFences();
		expect(note.split("\n").filter((l) => !fences.take(l) && l.startsWith("# ")).map((l) => l.slice(2).trim())).toEqual(headings);
		expect([...new Set(chunkMarkdown(note).map((c) => c.heading))].filter(Boolean)).toEqual(headings.filter((h) => chunkMarkdown(note).some((c) => c.heading === h)));
		expect(unchunkedText(note)).toBe(headings.map((h) => `# ${h}`).join("\n"));
		// The tools the model reads notes with.
		const ctx = { vault: new FakeVault({ "N.md": note }), search: async () => [], approve: async () => "approve" as const, maxResultChars: 4000 };
		const last = headings[headings.length - 1];
		expect(JSON.stringify(extractSection(note, last))).toContain("x");
		expect(extractSection(note, "no")).toBeNull();
		expect(await grepVault.execute({ pattern: "x", limit: 1 }, ctx)).toContain(`[# ${last}]: x`);
		expect(await listSections.execute({ heading: last }, ctx)).toContain("N.md");
		expect(await listSections.execute({ heading: "no" }, ctx)).not.toContain("N.md");
	});
});

describe("where a link is added to a note", () => {
	it("its code and its properties are seen as such, so the link stands in the text", () => {
		const link = ["[[X]]"];
		// Code on one line opens no block, which would leave no place for a link at the end.
		expect(addRelatedLinks(`${F}npm i${F} installs it.`, link)).toBe(`${F}npm i${F} installs it.\n\n## Related\n\n- [[X]]`);
		expect(addRelatedLinks("---\n---\ntext\n\n---\n## Related\n\n- [[A]]\n", link)).toBe("---\n---\ntext\n\n---\n## Related\n\n- [[A]]\n- [[X]]\n");
		expect(addRelatedLinks(`- ${F}sh\n  npm\n  ${F}\n\n## Related\n\n- [[A]]\n`, link)).toBe(`- ${F}sh\n  npm\n  ${F}\n\n## Related\n\n- [[A]]\n- [[X]]\n`);
		expect(addRelatedLinks(`text\n\n${F}\ncode`, link)).toBeNull();
	});

	it("no name in code is linked, however the code is marked", () => {
		for (const note of [`${F}\nHere is Motor\n`, `${F}\u0060\n${F}\nMotor\n${F}\nMotor\n${F}\u0060`, `~~~\nMotor ${F}\nMotor\n~~~`, `- ${F}\n  Motor\n  ${F}`, `${F}Motor${F} x`, "a `Motor` b"]) expect(maskProse(note), note).not.toContain("Motor");
		expect(maskProse(`- ${F}\n  code\n\nMotor`)).toContain("Motor");
	});
});

describe("the day it is", () => {
	it("is the one where the user is, whatever it is in Greenwich", () => {
		const before = process.env.TZ;
		try {
			for (const [zone, day] of [["America/New_York", "2026-11-18"], ["UTC", "2026-11-19"], ["Asia/Tokyo", "2026-11-19"]]) {
				process.env.TZ = zone;
				expect(localDate(Date.UTC(2026, 10, 19, 1)), zone).toBe(day);
				expect(localDate(new Date(Date.UTC(2026, 10, 19, 1))), zone).toBe(day);
			}
			process.env.TZ = "Asia/Tokyo";
			expect(localDate(Date.UTC(2026, 11, 31, 20))).toBe("2027-01-01");
		} finally {
			if (before === undefined) delete process.env.TZ;
			else process.env.TZ = before;
		}
	});
});
