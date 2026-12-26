import { describe, expect, it } from "vitest";
import { forDrawing } from "../src/safe-markdown";
import { FakeVault } from "./fakes";
import { stopwatch } from "./spent";

/**
 * A small model can get stuck and write "//////" or "<a <a <a" until it is stopped, and a note can
 * hold anything. A regular expression that is quick on ordinary text can take minutes on such a one,
 * and Obsidian stands still for as long. So every function of the plugin that takes a text is given
 * long awkward ones here, a new function too, without anyone having to think of it.
 */

/** A text of this many signs takes a millisecond or two. What takes longer is given four times as many. */
const SHORT = 1500;
const SUSPICIOUS_MS = 2.5;
/** And this much, with nine times the time for four times the text, is only reached by what grows with the square of it. */
const TOO_LONG_MS = 30;
/**
 * What gets a path, a name, a setting or the words of one search, and never a text: such a thing is short. A
 * function belongs here only when nobody can hand it more than a line or two; make every other one quick.
 */
const NAMES = /path|folder|isConceptNote|isExcluded|commandAllowedOn|dailyNote|findLecture|ownPrompts|examplePrompts|promptsReply|gpuName|parseGpu|keepAliveMs|parseSince|sampleNotes|stripOutlineDecoration|missingNoteHint|looksLikeRegex|sectionMatches|extractSection|replaceSectionBody/i;
/** What waits on purpose, for a file or a server. */
const WAITS = /sleep|probe|find\w*Servers|^readPatiently$/i;
/** The most that a whole reply may take. */
const REPLY_MS = 3000;

const long = (unit: string, n: number) => unit.repeat(Math.ceil(n / unit.length)).slice(0, n);
const UNITS = ["/", "![", "[", "[[", "]]", "<a ", "`", "```\n", "a ", " ", "\n", "\n ", "- ", "> ", "|", "|-", "| a ", "*", "_", "#", "# a\n", "\\", "$", "=", "0", "1.", "12:05 ", "a,", "(", "](", "[a](", '"', "'", "{", '{"a":', "é", "🙂", "\t", "a-", "A", ":", "&", "<", "---\n", "- [ ] a\n", "a: b\n", "^", "\r\n", "2026-01-01 ", "[a]: ", "~~~\n", "a\n", "“", "a@", "#a", "a.", "%%", "Zm9v", "<!--", "](a", "[[a|", "a|", "??", "A a ", "!", ";"];

function time(run: () => unknown): number {
	const spent = stopwatch();
	run();
	return spent();
}

describe("no text makes the plugin stand still", () => {
	/** What stands before and after the awkward part: most expressions begin to look only at a certain sign. */
	const AROUND: [string, string][] = [["", ""], ["x", "\nx"], ["# a", "b"], ["- [ ] a", "b\n"], ["| a", "| b\n| - |"], ["---\na: ", "b\n---\nx"], ["[[a", "b"], ['"a', "b"]];

	type Any = (...args: unknown[]) => unknown;
	/** What a function may want where a text stands: the text, or something that has it. */
	const thing = (t: string) => ({ path: "x.md", basename: "x", folder: "", extension: "md", mtime: 1, ctime: 1, size: 1, text: t, name: t, names: [t], heading: t, content: t, label: t, input: t, selection: t, note: t, question: t, answer: t, quote: t, title: t, before: t, after: t, summary: t, role: "user", tool: "edit_note", kind: "mentioned" });
	const SHAPES: ((t: string) => unknown)[] = [(t) => t, (t) => [t], thing, (t) => [thing(t)], (t) => new FakeVault({ "x.md": t })];
	/** And in its other places. (A helper that says "" also says no: one that always says yes to "is this name taken?" has no end.) */
	const FILLERS: (() => unknown)[] = [() => "x", () => [], () => ["x"], () => thing("x"), () => [thing("x")], () => new FakeVault({ "x.md": "x" }), () => ({}), () => 5, () => () => "", () => new Map(), () => new Set(["x"])];

	/** The arguments with a text in this place that the function does not refuse; null when there are none among these. */
	const callable = (f: Any, place: number): ((text: string) => unknown[]) | null => {
		const others = [0, 1, 2].filter((i) => i !== place && i < Math.max(f.length, 2));
		for (const shape of SHAPES)
			for (let c = 0; c < FILLERS.length ** others.length; c++) {
				const args = (text: string) => {
					const out: unknown[] = [];
					let k = c;
					for (const i of others) {
						out[i] = FILLERS[k % FILLERS.length]();
						k = Math.floor(k / FILLERS.length);
					}
					out[place] = shape(text);
					return out;
				};
				try {
					const made = f(...args("a b"));
					if (made instanceof Promise) made.catch(() => {});
					return args;
				} catch {
					// It takes something else.
				}
			}
		return null;
	};

	/** How long one call takes; the shortest of a few when it is long, for the computer has other things to do too. `waits`: for something that is not there, such as a server. */
	const measured = async (f: Any, args: unknown[]): Promise<{ ms: number; waits: boolean }> => {
		let ms = Infinity;
		for (let i = 0; i < 3 && (i === 0 || (ms > SUSPICIOUS_MS && ms < 500)); i++) {
			const spent = stopwatch();
			try {
				const made = f(...args);
				if (made instanceof Promise) {
					let late: ReturnType<typeof setTimeout> | undefined;
					const done = await Promise.race([made.then(() => true, () => true), new Promise<boolean>((r) => (late = setTimeout(() => r(false), 1000)))]);
					clearTimeout(late);
					if (!done) return { ms, waits: true };
				}
			} catch {
				// It refuses this one.
			}
			ms = Math.min(ms, spent());
		}
		return { ms, waits: false };
	};

	it("whatever function it is given to, and in whatever place", { timeout: 600_000 }, async () => {
		const files = (import.meta as unknown as { glob(p: string): Record<string, () => Promise<Record<string, unknown>>> }).glob("../src/**/*.ts");
		expect(Object.keys(files).length).toBeGreaterThan(60);
		const slow: string[] = [];
		const places = { all: 0, tried: 0 };
		let calls = 0;
		for (const [file, load] of Object.entries(files)) {
			// Files that need a screen are tested in tests/ui, and the two that read a whole reply below.
			const all = await load().catch(() => ({}));
			for (const [name, made] of Object.entries(all)) {
				if (typeof made !== "function" || /^class/.test(Function.prototype.toString.call(made)) || WAITS.test(name) || /^(?:forDrawing|safeMarkdown)$/.test(name)) continue;
				const f = made as Any;
				next: for (let place = 0; place < Math.min(3, Math.max(1, f.length)); place++) {
					const given = callable(f, place);
					places.all++;
					if (!given) continue;
					places.tried++;
					for (const unit of UNITS)
						for (const [before, after] of AROUND) {
							const args = (n: number) => given(before + long(unit, n) + after);
							const first = await measured(f, args(SHORT));
							calls++;
							if (first.waits) break next;
							if (first.ms <= SUSPICIOUS_MS) continue;
							const isName = NAMES.test(name);
							let ms = first.ms;
							let more = Infinity;
							/** Four times the text may take four times as long, not sixteen times. (Who takes this long for the short one is not asked again.) */
							const growsTooFast = async () => {
								more = ms > 200 ? Infinity : (await measured(f, args(4 * SHORT))).ms;
								if (more < (isName ? 10 * TOO_LONG_MS : Math.max(TOO_LONG_MS, 9 * ms))) return false;
								// A search with a limit grows like that too until it reaches the limit.
								return isName || more >= 2000 || (await measured(f, args(16 * SHORT))).ms >= 9 * more;
							};
							if (!(await growsTooFast())) {
								if (isName) break next;
								continue;
							}
							// Once more: while other tests run beside this one, a single long call may be the computer's.
							const again = (await measured(f, args(SHORT))).ms;
							ms = ms > 200 ? Math.min(ms, again) : Math.max(ms, again);
							if (!(await growsTooFast())) continue;
							slow.push(`${name} (${file}), place ${place}, ${JSON.stringify(before)} + ${JSON.stringify(unit)} over and over: ${Math.round(ms)} ms, for four times as much ${more === Infinity ? "far too long" : `${Math.round(more)} ms`}`);
							break next;
						}
				}
			}
		}
		expect(slow).toEqual([]);
		expect(calls).toBeGreaterThan(50_000);
		// The others take a report, a menu or a page: whoever writes one that goes through a text tries it by hand.
		expect(places.tried / places.all).toBeGreaterThan(0.8);
	});

	it("a reply that is checked before it is drawn", { timeout: 300_000 }, () => {
		const n = 12_000;
		const img = "<img src=http://x.invalid>";
		const texts: Record<string, string> = {
			"slashes and then code": `${long("/", n)} ${"`a` ".repeat(500)}${img}`,
			"tags that never end": long("<a ", n),
			"pictures that never end": long("<img ", n),
			"quotes that never end": long('<img alt="', n),
			"images that never end": long("![`", n),
			"image in image": long("![a](", n),
			"targets": `${long("](", n)}\`a\`${img}`,
			"definitions": `${long("[a]: ", n)}![a]`,
			"quotes in quotes, then code blocks": `${"> ".repeat(80)}a\n${long("```js\n", n)}`,
			"quotes in quotes, then drawings": `${"> ".repeat(80)}a\n${long("```mermaid\n", n)}`,
			"a list in a list in a list": `${long("- ", n)}a\n${img}`,
			"code on every line": long("`=a`\n", n),
			"a table's rule": `${long("|-", n)}x\n${img}`,
			"comments": `${long("<!--", n)}\`a\`${img}`,
			"runs of every length": Array.from({ length: 150 }, (_, i) => "`".repeat(i + 1)).join(" ") + img,
			"attributes": `<img ${long("a=b ", n)}`,
			"styles": long("<style>", n),
			"stars": `${long("*a **b ", n)}\`a\`${img}`,
			"stars that close": `${long("*a* **b** ", n)}\`a\`${img}`,
			"lines under words": `${long("_a __b ", n)}\`a\`${img}`,
			"formulas that never end": `${long("$a ", n)}\`a\`${img}`,
			"commands of formulas": long("$\\style{a}{b}$ ", n),
			"marks": `${long("==a ", n)}\`a\`${img}`,
			"deleted": `${long("~~a ", n)}\`a\`${img}`,
			"comments of Obsidian": `${long("%%a ", n)}\`a\`${img}`,
			"notes in notes": `${long("^[", n)}\`a\`${img}`,
			"links in links": `${long("[a", n)}\`a\`${long("](b)", n)}${img}`,
			"links with names": `${long("[a][b", n)}\`a\`${img}`,
			"notes of the vault": `${long("[[a", n)}\`a\`${img}`,
			"addresses": `${long("http://a.b/( ", n)}\`a\`${img}`,
			"one long address": `http://a.b/${long("()", n)}\`a\`${img}`,
			"mails": `${long("a@b.c", n)}\`a\`${img}`,
			"backslashes": `${long("\\", n)}\`a\`${img}`,
			"code that is run": long("`= a` ", n),
			"backticks of two lengths": long("`a``b", n),
			"lines in quotes without marks": `> ${long("a\n", n)}\`a\`${img}`,
			"footnotes": `${long("[^1]: a\n", n)}\`a\`${img}`,
			"cells": long("| `a` ", n) + "\n|-|\n" + img,
			"rows": "| a | b |\n|---|---|\n" + long("| `= a` | <img src=x> |\n", n),
			"HTML in code": long("<code>a</code>", n),
			"attributes that never end": `<b ${long("a='", n)}`,
			"tags in the attributes of tags": long('<a b="', n),
			"numbered characters in them": long('<b a="&#', n),
			"commands": long("<%", n),
			"commands with spaces": `${long("<% ", n)}<%${" ".repeat(n)}`,
			"numbered characters": long("&#0", n) + "%",
			"notes in the reply": long("![[a|", n),
			"formulas in quotes": long("> $$ `a`\n", n),
			"formulas in items": long("- $$ `a`\n\n", n),
			"code that starts with =": long("```\n= a\n```\n", n),
			"marks before indented code": `${long("- ", n)}    = x`,
			"boxes that never end": `${long("[!a]", n)}\n${long("[", n)}    =`,
			"indented code that starts with =": long("a\n\n    = b\n\n", n),
			"settings in a drawing": `\`\`\`mermaid\n${long("%%{", n)}\n\`\`\``,
			"kinds in a drawing": `\`\`\`mermaid\n${long("<<a ", n)}\n\`\`\``,
			"addresses in brackets": long("![a](((", n),
		};
		for (const unit of UNITS) for (const [before, after] of AROUND.slice(0, 2)) texts[`${JSON.stringify(before)} and then ${JSON.stringify(unit)} over and over`] = before + long(unit, n) + after;
		for (const [what, text] of Object.entries(texts)) expect(time(() => forDrawing(text)), what).toBeLessThan(REPLY_MS);
	});
});
