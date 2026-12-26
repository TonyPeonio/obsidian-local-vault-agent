import { describe, expect, it } from "vitest";
import { Code } from "../src/code-in-markdown";
import { ANSWERS } from "./obsidian-answers";
import { each } from "./random";
import { asMarkedReads, asObsidianReads, asThePluginReads, said, tangledLines } from "./readers";

/**
 * What is code in an answer is asked of several readers, and only what all of them take for code is
 * left as it is (src/code-in-markdown.ts). When one of them goes wrong, the others often hide it, so
 * here each is asked by itself. The judges are programs that know nothing of the plugin: Obsidian's
 * own reader, whose answers are written down, and `marked`.
 */

const F = "```";

describe("the reader that does as Obsidian does", () => {
	it("gives Obsidian's own answer for every text of the list", () => {
		expect(ANSWERS.length).toBeGreaterThan(600);
		const other = ANSWERS.flatMap(([text, code, inline, raw]) => {
			const got = asObsidianReads(text);
			const want = { code, inline, raw: raw ?? got?.raw };
			return JSON.stringify(got) === JSON.stringify(want) ? [] : [{ text, got, want }];
		});
		expect(other).toEqual([]);
	});

	it("in a footnote too: its last line has an end only when something follows", () => {
		// Obsidian's answers again. (A formula begins on a line that ends.)
		for (const [text, inline] of [
			["[^1]: $$ `a`", ["a"]],
			["[^1]: b\n    $$ `a`", ["a"]],
			["[^1]: $$ `a`\nc[^1]", []],
			["a[^1]\n\n[^1]: $$ `c` b", ["c"]],
		] as [string, string[]][])
			expect(asObsidianReads(text)?.inline, text).toEqual(inline);
	});

	it("gives up a link whose address is too long to follow, for the address could have the code in it", () => {
		const X = (text: string) => new Code(text).kind(text.indexOf("X"));
		const long = "b".repeat(6000);
		for (const before of ["", "- [ ] a\n  ", "> ", "a *b* "])
			for (const link of ["[a]", "![a]"]) {
				expect(X(`${before}${link}(${long}\`X\`)`), before + link).toBe("doubt");
				expect(X(`${before}${link}(${long}) \`X\``), before + link).toBe("doubt");
				// A short one is followed: what is in the address is no code, what is behind it is.
				expect(X(`${before}${link}(b(c)\`X\`)`), before + link).not.toBe("code");
				expect(X(`${before}${link}(b(c)) \`X\``), before + link).toBe("code");
			}
		// In other paragraphs nothing is lost by it.
		expect(X(`[a](${long})\n\n\`X\``)).toBe("code");
	});
});

describe("the reader that does as the common standard says", () => {
	/**
	 * So many of the texts below `marked` reads in another way. All were looked at: it takes lines below an item or
	 * a quote along as raw HTML or code, and lines that go on with a paragraph from deep within. A higher number is a
	 * mistake in the plugin's reader, or a new version of `marked`: compare a few of the shortest by hand
	 * (https://spec.commonmark.org/dingus) before this number is changed.
	 */
	const KNOWN = 95;

	it("says the same as marked, of thousands of tangled texts", { timeout: 60_000 }, async () => {
		const other: string[] = [];
		let asked = 0;
		await each(20_000, (r) => {
			const text = tangledLines(r);
			const marked = asMarkedReads(text);
			if (!marked) return;
			asked++;
			const words = Object.keys(marked).sort();
			const [theirs, ours] = [said(marked, words), said(asThePluginReads(text), words)];
			if (theirs !== ours) other.push(`${JSON.stringify(text)}\n  marked: ${theirs}\n  plugin: ${ours}`);
		});
		expect(asked).toBeGreaterThan(15_000);
		other.sort((a, b) => a.length - b.length);
		expect(other.length, `The shortest:\n${other.slice(0, 15).join("\n")}\n`).toBeLessThanOrEqual(KNOWN);
	});

	/** What is said of line `n` by the common reader, and by the plain one. */
	const common = (text: string, n: number, plain = false) => {
		const all = new Code(text)["readings"];
		const r = plain ? all[all.length - 1] : all.find((o) => !o.obsidian)!;
		return { code: r.code[n], opens: r.opens[n], closes: r.closes[n] ?? false, row: r.row[n], block: r.block[n], comment: r.comments.has(n), raw: r.raw[n] ?? false };
	};

	it("knows which line opens a block and which one closes it", () => {
		for (const plain of [false, true])
			for (const [text, opens, closes] of [
				[`a\n${F}js\nb\n${F}\nc`, [1], [3]],
				[`~~~\n${F}\n~~~\n`, [0], [2]],
				[`> ${F}\n> a\n> ${F}`, [0], [2]],
				[`- a\n  ${F}\n  b\n  ${F}\n- c`, [1], [3]],
				[`${F}\na`, [0], []],
				[`a\nb`, [], []],
			] as [string, number[], number[]][]) {
				const lines = text.split("\n").map((_, n) => common(text, n, plain));
				expect(lines.flatMap((l, n) => (l.opens ? [n] : [])), `${plain} ${text}`).toEqual(opens);
				expect(lines.flatMap((l, n) => (l.closes ? [n] : [])), `${plain} ${text}`).toEqual(closes);
			}
	});

	it("takes a block in a footnote for none, for the standard knows no footnotes", () => {
		expect(common(`[^1]: a\n\n    ${F}\n    b\n    ${F}`, 3).code).toBe(false);
		expect(common(`[^1]: a\n\n    ${F}\n    b\n    ${F}`, 3, true).code).toBe(true);
		expect(common(`a\n\n${F}\nb\n${F}`, 3).code).toBe(true);
		// Its text is indented by four: a tag there is one, whatever the mark takes.
		expect([1, 2, 3].map((n) => common("[^12]: a\n\n    <div>\n    `b`", n).raw)).toEqual([false, true, true]);
		// A list that comes after it is no part of it.
		expect(common(`[^1]: a\n\n- ${F}\n  b\n  ${F}`, 3).code).toBe(true);
		// In the middle of a paragraph none begins.
		expect(common(`a\n[^1]: b\n    ${F}`, 1).block).toBe(common(`a\n[^1]: b\n    ${F}`, 0).block);
	});

	it("remembers a comment that is a block of its own and is closed, and no other tag", () => {
		for (const [text, comment] of [
			["<!-- a -->", true],
			["<!-- a\nb -->\nc", true],
			["<!-- a\n\nb -->\nc", true],
			["<!-- a\nb", false],
			["<div> a </div>", false],
			["<script>a</script>", false],
			["<?a ?>", false],
			["a <!-- b -->", false],
		] as [string, boolean][]) {
			expect(common(text, 0).comment, text).toBe(comment);
			expect(new Code(text).isComment(0), text).toBe(comment);
		}
		expect(new Code("a\n\n<!-- b\n-->").isComment(3)).toBe(true);
		expect(new Code("- <!-- b -->").isComment(2)).toBe(false);
		expect(new Code(`${F}\n<!-- b -->\n${F}`).isComment(4)).toBe(false);
	});

	it("takes the line of an empty item or quote for no code, and lets a list begin right below a table", () => {
		for (const text of ["-\na", ">\na", "1.\na", "- [ ]\na"]) expect(common(text, 0).code, text).toBe(false);
		expect(common(`| a | b |\n|---|---|\n2. ${F}\n   x\n   ${F}`, 3).code).toBe(true);
		expect(common(`| a | b |\n${F}\nx`, 2).code).toBe(true);
	});

	it("reads each row of a table by itself, cell by cell, down to the next empty line or other thing", () => {
		const text = "| a | b |\n|---|---|\n| `c | d` |\n| e | f |\n\ng | h\ni";
		expect([0, 1, 2, 3, 5].map((n) => common(text, n).row)).toEqual([true, true, true, true, false]);
		expect(new Set([0, 2, 3].map((n) => common(text, n).block)).size).toBe(3);
		expect(common(text, 5).block).toBe(common(text, 6).block);
		expect(asThePluginReads("| a | b |\n|---|---|\n| `W0W | W1W` |")).toMatchObject({ W0W: { kind: "text" }, W1W: { kind: "text" } });
		// What ends a table: a list, a quote, a heading, a tag and a fence. A tag that is indented by four does not.
		for (const line of ["- a | b", "> a | b", "# a | b", "<b> a | b", `${F}a`]) expect(common(`| a | b |\n|---|---|\n${line}`, 2).row, line).toBe(false);
		expect(common("| a | b |\n|---|---|\n    <b> a | b", 2).row).toBe(true);
	});

	it("takes the properties on top for code, and what is below them for what it is", () => {
		const text = "---\na: `b`\n---\n# c\n\nd";
		const inCode = [0, 1, 2, 3, 5].map((n) => new Code(text)["readings"].map((r) => r.code[n]));
		// They are read both ways, for what is between two lines can also be an answer.
		for (const line of inCode.slice(0, 3)) expect(line).toContain(true);
		for (const line of inCode.slice(3)) expect(line).not.toContain(true);
		expect(inCode[1]).toContain(false);
	});

	it("says that it cannot tell, of a text with boxes in boxes without end", () => {
		const deep = `${"> ".repeat(300)}\`a\``;
		const code = new Code(deep);
		expect(code["readings"].slice(0, -1).every((r) => r.block[0] === -2)).toBe(true);
		expect(code.kind(deep.indexOf("a"))).toBe("doubt");
		expect(code.mayOpen(0)).toBe(true);
		// Eight are read as ever.
		const few = `${"> ".repeat(8)}\`a\``;
		expect(new Code(few).kind(few.indexOf("a"))).toBe("code");
	});
});

describe("an address with a backtick in it", () => {
	it("is a link for some programs and none for others, so code in it is never certain, on whatever line of the paragraph it stands", () => {
		for (const address of ["http://localhost/`X`", "https://localhost/a?b=`X`", "http://a.b/`X`", "www.a.b/`X`"])
			for (const [before, after] of [["", ""], ["a\n", ""], ["", "\nb"], ["a\n", "\nb"], ["- a\n  ", ""], ["> a\n> ", ""]]) {
				const text = before + address + after;
				expect(new Code(text).kind(text.indexOf("X")), text).not.toBe("code");
			}
		for (const text of ["http://localhost/ `X`", "a\nhttp://a.b `X`", "`X` http://localhost/"]) expect(new Code(text).kind(text.indexOf("X")), text).toBe("code");
	});
});

describe("the plainest reader", () => {
	const plain = (text: string) => {
		const all = new Code(text)["readings"];
		return all[all.length - 1].code.map((c) => (c ? "x" : ".")).join("");
	};
	it("takes a fence for one wherever it stands, but not in the head of a table", () => {
		expect(plain(`a\n${F}\nb\n${F}\nc`)).toBe(".xxx.");
		expect(plain(`- [ ] ${F}\na\n> ${F}\nb`)).toBe("xxx.");
		expect(plain(`${F}\na\n~~~\n${F}\nb`)).toBe("xxxx.");
		expect(plain(`${F}|\n|---|\na`)).toBe("...");
		expect(plain(`${F} a |\nb\n${F}`)).toBe("xxx");
		expect(plain(`a\n\n${F}`)).toBe("..x");
	});

	it("goes by Obsidian's in what is only indented", () => {
		expect(plain("a\n\n    b\n    c\n\nd")).toBe("..xx..");
		expect(plain("a\n    b")).toBe("..");
	});
});

describe("what is in a comment or a formula", () => {
	const kindOf = (text: string, hidden: ("comment" | "formula")[] = []) => new Code(text).kind(text.indexOf("X"), hidden);
	it("is not drawn in Obsidian, so there the other readers decide, when that is what was asked", () => {
		const block = `${F}\nX\n${F}`;
		for (const [text, comment, formula] of [
			[`%%\n${block}\n%%`, "code", "doubt"],
			[`%% a\n${block}\nb %%`, "code", "doubt"],
			[`$$\n${block}\n$$`, "doubt", "code"],
			["%%\na `X` b\n%%", "code", "doubt"],
			// The first and the last line of it as well.
			["%% `X`\nb\n%%", "code", "doubt"],
			["$$\na\n`X` $$", "doubt", "code"],
			// Nobody takes this for code.
			["%%\nX\n%%", "text", "text"],
			["$$\nX\n$$", "text", "text"],
			// Behind it everything is as ever.
			[`%%\na\n%%\n\n${block}`, "code", "code"],
			[`$$\na\n$$\n\n${block}`, "code", "code"],
			// A comment with a footnote is drawn.
			[`%%\na ^[b]\n${block}\n%%`, "doubt", "doubt"],
		] as [string, string, string][]) {
			expect(kindOf(text, ["comment"]), `${text} comment`).toBe(comment);
			expect(kindOf(text, ["formula"]), `${text} formula`).toBe(formula);
			expect(kindOf(text, ["comment", "formula"]), text).toBe([comment, formula].includes("code") ? "code" : comment);
		}
	});

	it("everything after the first comment can be in one, when there is a footnote for Obsidian to show", () => {
		const at = (text: string) => new Code(text).inNotedComment(text.indexOf("X"));
		for (const text of ["%%\na ^[b]\nX\n%%", "%% X ^[b]\n%%", "%%\na ^[b]\n%% X", "%% a ^[X] %%", "%%a%% ^[X]"]) expect(at(text), text).toBe(true);
		for (const text of ["%%\na\nX\n%%", "X ^[b]\n%%\na\n%%", "a ^[X]", "X"]) expect(at(text), text).toBe(false);
	});

	it("a line on which such a comment ends is not all code, whatever stands behind the end", () => {
		for (const end of ["%%\tx", "%%    x", "%%```", "%% ~~~js\na\n~~~"]) {
			for (const [before, inset] of [["", ""], ["a\n\n", ""], ["> ", "> "], ["- ", "  "]]) {
				const text = `${before}%%\n${inset}\`\`\`\n${inset}^[X]${end}`;
				const code = new Code(text);
				const line = code.lineAt(text.indexOf("X"));
				expect(code.kind(text.indexOf("X")), text).not.toBe("code");
				expect(code.inBlock(line), text).toBe(false);
			}
		}
	});
});
