import { describe, expect, it } from "vitest";
import { Code, obsidianSpans } from "../src/code-in-markdown";
import { BLOCKS, LINES, PARAGRAPHS } from "./obsidian-reads";

/** The inline code of a paragraph by our copy of Obsidian's rules, as Obsidian shows it. */
function inline(text: string): string[] | null {
	const spans = obsidianSpans(text, { left: 1_000_000 });
	return spans && spans.map(([s, e]) => text.slice(s, e).replace(/^(`+)([^]*?)\1$/, "$2"));
}
const words = (list: string[]) => list.map((c) => c.replace(/\s+/g, " ").trim());
/** What the text says of the place of its X. */
const kindOfX = (text: string) => new Code(text).kind(text.indexOf("X"));

describe("inline code is found where Obsidian finds it", () => {
	for (const rule of new Set(PARAGRAPHS.map((p) => p[0])))
		it(rule, () => {
			for (const [, text, codes] of PARAGRAPHS.filter((p) => p[0] === rule)) expect(words(inline(text) ?? ["not found out"]), JSON.stringify(text)).toEqual(words(codes));
		});

	it("the table shows enough of both: code, and backticks that are none", () => {
		expect(PARAGRAPHS.filter((p) => p[2].length > 0).length).toBeGreaterThan(100);
		expect(PARAGRAPHS.filter((p) => p[2].length === 0).length).toBeGreaterThan(100);
	});

	it("code that is only indented counts where nobody has it in one paragraph with something else", () => {
		const kind = (text: string) => new Code(text).kind(text.indexOf("X"));
		for (const text of ["    `X`", "a\n\n    `X`\n    b", "# a\n    `X`", "    a\n    `X`\n\nb"]) expect(kind(text), text).toBe("code");
		// For the common standard, and for GitHub, the backtick of the first line has no partner here: a picture in place of the X would load.
		for (const text of ["    a `\n[a]: b\n    X `", "    a `\n[^1]:\n        X `", ">     x\n<b>\n    `X`"]) expect(kind(text), text).toBe("doubt");
	});

	it("a text that is too much to follow is given up, not guessed", () => {
		expect(obsidianSpans("`a` `b`", { left: 3 })).toBeNull();
		const notes = (n: number) => `${"a^[".repeat(n)}\`X\`${"]".repeat(n)}`;
		expect(inline(notes(20))).toEqual(["X"]);
		expect(inline(notes(100))).toBeNull();
		expect(kindOfX(notes(20))).toBe("code");
		expect(kindOfX(notes(100))).toBe("doubt");
		const quotes = (n: number) => `${"> ".repeat(n)}\`\`\`\n${"> ".repeat(n)}X`;
		expect(kindOfX(quotes(20))).toBe("code");
		expect(kindOfX(quotes(100))).toBe("doubt");
	});
});

describe("a formula begins on a line that ends within the same quote or item", () => {
	// Obsidian's answers as well (its reader, 1.16.2).
	it.each([
		["> $$ `X`\n> b", false],
		["> $$ `X`\n>\n> b", false],
		["> > $$ `X`\n> >\n> b", false],
		["- $$ `X`\n  b", false],
		["$$ `X`\n", false],
		["$$ `X`", true],
		["> $$ `X`", true],
		["> $$ `X`\n\nb", true],
		["- $$ `X`\n- b", true],
		["> > $$ `X`\n>\n> b", true],
	])("%j: is the X code? %s", (text, isCode) => {
		if (isCode) expect(kindOfX(text)).not.toBe("text");
		else expect(kindOfX(text)).not.toBe("code");
	});

	it("in an item it depends on whether the empty line after it is one of the item", () => {
		for (const text of ["- $$ `X`\n\n- b", "- $$ `X`\n  \nb"]) expect(kindOfX(text), text).not.toBe("code");
		expect(kindOfX("- $$ `X`\n\n\nb")).toBe("code");
	});
});

/** The code of a text as our copy of Obsidian's reader finds it, in the form of the table LINES. */
function read(text: string): [string[], string[]] {
	const code = new Code(text);
	const obsidian = code["readings"][0];
	const end = (n: number) => code.lines[n].start + code.lines[n].text.length;
	const blocks = code.lines
		.map((_, n) => (obsidian.code[n] && !obsidian.opens[n] && !obsidian.closes[n] ? text.slice(obsidian.words[n], end(n)).trim() : ""))
		.filter((l) => l !== "");
	const inlineCode: string[] = [];
	for (const spans of new Set(code.lines.map((_, n) => code["inline"](n, obsidian)[0])))
		for (const [s, e] of spans ?? [[0, 0]]) {
			// Without the marks of the quotes and items in between.
			let words = "";
			for (let n = code.lineAt(s); n <= code.lineAt(Math.max(s, e - 1)); n++) words += text.slice(Math.max(s, obsidian.words[n]), Math.min(e, end(n))) + "\n";
			inlineCode.push(words.trim().replace(/^(`+)([^]*?)\1$/, "$2").replace(/\s+/g, " ").trim());
		}
	return [blocks, inlineCode.filter((c) => c !== "").sort()];
}

describe("the lines of a text are put together as Obsidian does", () => {
	it("texts of all kinds, line by line", () => {
		for (const [text, blocks, inlineCode] of LINES) expect(read(text), JSON.stringify(text)).toEqual([blocks, inlineCode]);
	});

	it("the table has enough of both kinds of code, and of none", () => {
		expect(LINES.filter((l) => l[1].length > 0).length).toBeGreaterThan(150);
		expect(LINES.filter((l) => l[2].length > 0).length).toBeGreaterThan(30);
		expect(LINES.filter((l) => l[1].length + l[2].length === 0).length).toBeGreaterThan(50);
	});

	it("a footnote is not looked at for the start of something else after its first 1,024 characters, and a definition is given up when it is too long", () => {
		const F = "```";
		// (Obsidian's answers: a fence in the middle of a paragraph ends it all the same, but it belongs to the footnote then.)
		expect(read(`[^1]: a\n${F}\nb`)).toEqual([["b"], []]);
		expect(read(`[^1]: ${"a ".repeat(600)}\n> \`b\``)[1]).toEqual(["b"]);
		expect(kindOfX(`[a]: <${"b\n".repeat(3000)}${F}\nX`)).toBe("doubt");
		// What is above it is told as before.
		expect(new Code(`\`X\`\n\n[a]: <${"b\n".repeat(3000)}${F}`).kind(1)).toBe("code");
	});

	it("a line with another kind of space in it is no empty line, and closes no block", () => {
		for (const space of ["\u00a0", "\f", "\v", "\u2028", "\ufeff", "\u3000"]) {
			expect(kindOfX(`\`\`\`\na\n\`\`\`${space}\n\`\`\`\nX`), JSON.stringify(space)).not.toBe("code");
			expect(kindOfX(`~~~\na\n~~~${space}\nX\n~~~`), JSON.stringify(space)).toBe("code");
		}
		for (const space of ["", " ", "\t", "  \t "]) expect(kindOfX(`\`\`\`\na\n\`\`\`${space}\nX`), JSON.stringify(space)).toBe("text");
	});

	it("only what stands together with the rule of a table is read cell by cell", () => {
		const table = "| Syntax | Result |\n|---|---|\n| a | b |";
		expect(kindOfX(`\`a|X\`\n\n${table}`)).toBe("code");
		expect(kindOfX(`${table}\n\nb \`a|X\` c`)).toBe("code");
		expect(kindOfX(`${table}\n| \`a|X\` | b |`)).not.toBe("code");
	});

	it("where the words of its code blocks start", () => {
		const text = "```\n\n  a\n```\n\n- b\n\n      c\n\n> ~~~\n> d";
		expect(new Code(text).wordsOfBlocks().map((at) => text[at])).toEqual(["a", "c", "d"]);
	});
});

describe("a code block is certain only where it is one in Obsidian", () => {
	for (const rule of new Set(BLOCKS.map((b) => b[0])))
		it(rule, () => {
			for (const [, text, isCode] of BLOCKS.filter((b) => b[0] === rule)) {
				// The one mistake that must never be made: to call code what Obsidian draws.
				if (!isCode) expect(kindOfX(text), JSON.stringify(text)).not.toBe("code");
				// The other way round costs a space in the code, so doubt is allowed, but not to miss it.
				else expect(kindOfX(text), JSON.stringify(text)).not.toBe("text");
			}
		});

	it("the way code is mostly written is certain, so it stays to the letter", () => {
		const F = "```";
		for (const text of [
			`${F}\nX\n${F}`,
			`${F}js\nX`,
			`a\n\n${F}js\n\nX\n\n${F}\n\nb`,
			`a:\n${F}\nX\n${F}\nb`,
			`~~~\n${F}\nX\n~~~`,
			`${F}\`md\n${F}\nX\n${F}\n${F}\``,
			`1. a\n   ${F}\n   X\n   ${F}\n2. b`,
			`- a\n\n  ${F}\n  X\n  ${F}`,
			`- [ ] a\n  ${F}\n  X\n  ${F}`,
			`> ${F}\n> X\n> ${F}`,
			`> [!note] a\n> ${F}\n> X\n> ${F}`,
			`# a\n${F}\nX\n${F}`,
			`| a | b |\n|---|---|\n| c | d |\n\n${F}\nX\n${F}`,
			`---\na: b\n---\n${F}\nX\n${F}`,
			`${F}\r\nX\r\n${F}\r\n`,
			"a `X` b",
			"- `X`: b\n- c",
			"| `X` | b |\n|---|---|\n| c | d |",
			"| a | b |\n|---|---|\n| c | `X` |",
			"**a** `X`, [b](c) and `d`",
			"## `X`",
			"> a `X`",
			"it costs $5 or `X`",
		])
			expect(kindOfX(text), JSON.stringify(text)).toBe("code");
	});

	it("nothing in ordinary words is code, nor in doubt", () => {
		for (const text of ["X", "a X b", "a `b` X `c`", "- a\n- X", "```\na\n```\nX", "```\na\n```\n\nX", "> a\n\nX", "| X | b |\n|---|---|\n| c | d |", "# X", "a 'b' X"]) expect(kindOfX(text), JSON.stringify(text)).toBe("text");
	});
});

describe("Code: what the rest of the plugin asks", () => {
	it("lines, whatever ends them", () => {
		expect(new Code("a\nb\r\nc\rd").lines).toEqual([
			{ start: 0, text: "a" },
			{ start: 2, text: "b" },
			{ start: 5, text: "c" },
			{ start: 7, text: "d" },
		]);
		expect(new Code("").lines).toEqual([{ start: 0, text: "" }]);
		expect(new Code("a\n").lines.map((l) => l.text)).toEqual(["a", ""]);
		const code = new Code("ab\n\ncd");
		expect([0, 1, 2, 3, 4, 5, 6].map((at) => code.lineAt(at))).toEqual([0, 0, 0, 1, 2, 2, 2]);
	});

	it("which lines are in a block, with and without the one that opens it", () => {
		const code = new Code("a\n```js\nb\n```\nc");
		expect([0, 1, 2, 3, 4].map((n) => code.inBlock(n))).toEqual([false, true, true, true, false]);
		expect([0, 1, 2, 3, 4].map((n) => code.inBlock(n, true))).toEqual([false, false, true, true, false]);
	});

	it("where the next block starts", () => {
		const text = "a\n```\nb\n```\nc\n```\nd\n```\ne";
		const code = new Code(text);
		expect(code.nextBlock(0)).toBe(2);
		expect(code.nextBlock(text.indexOf("c"))).toBe(text.indexOf("```\nd"));
		expect(code.nextBlock(text.indexOf("e"))).toBe(text.length);
		// Asked for an earlier place again.
		expect(code.nextBlock(0)).toBe(2);
	});

	it("the text of a block; rather too much when its end is not certain", () => {
		expect(new Code("```mermaid\na\nb\n```\nc").blockText(0)).toBe("```mermaid\na\nb");
		expect(new Code("```mermaid\na\nb").blockText(0)).toBe("```mermaid\na\nb");
		expect(new Code("```mermaid\na\n    ```\nb\n```\nc").blockText(0)).toContain("b");
	});

	it("every inline code once, in order", () => {
		const text = "a `b` c\n\n- `d`\n- `` e ``\n\n| `f` | `g` |\n|---|---|\n| h | `i` |";
		expect(new Code(text).allInline().map(([s, e]) => text.slice(s, e))).toEqual(["`b`", "`d`", "`` e ``", "`f`", "`g`", "`i`"]);
	});
});
