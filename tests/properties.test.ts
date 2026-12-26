import { describe, expect, it } from "vitest";
import { freePath, answerNoteName } from "../src/answer-note";
import { addBlockIds, blockIds, matchPassages, newBlockId, paragraphs } from "../src/citations";
import { chunkMarkdown, splitSentences } from "../src/chunker";
import { applyTextEdit, computeDiff } from "../src/diff";
import { redact } from "../src/report";
import { Code } from "../src/code-in-markdown";
import { codeAsText, forDrawing, safeMarkdown } from "../src/safe-markdown";
import { isExcluded, refusedByExclusion } from "../src/settings";
import { splitStable, StreamRenderer } from "../src/stream-blocks";
import { findTimestamps, parseTimestamp } from "../src/timestamps";
import { ToolError, normalizeFilePath, normalizeNotePath, unsafeRegex } from "../src/tools";
import { carryOnto, reverseOnto } from "../src/undo";
import { ATTACKS } from "./attacks";
import { whatWouldLoad } from "./drawn";
import { edited, each, markdown, sentence, spelled, tangled, type Random } from "./random";

/**
 * What must hold for every text, checked on hundreds of made-up ones. These find the cases nobody
 * thought of. When one fails, the message names the seed; see tests/random.ts.
 */

const lines = (r: Random, text: string) => (r.chance(4) ? text.replace(/\n/g, "\r\n") : text);

describe("a diff shows exactly what will be written", () => {
	it("the lines kept and removed are the old note, the lines kept and added the new one", () =>
		each(400, (r) => {
			const before = markdown(r);
			const after = r.chance(8) ? markdown(r) : edited(r, before);
			const d = computeDiff(before, after, 1e6);
			const side = (skip: string) => d.lines.filter((l) => l.type !== skip).map((l) => l.text).join("\n");
			const bare = (s: string) => s.replace(/\n$/, "");
			// (The same note twice is one line that says so.)
			if (before && after && before !== after) {
				expect(side("add")).toBe(bare(before));
				expect(side("remove")).toBe(bare(after));
			}
			expect(d.added).toBe(d.lines.filter((l) => l.type === "add").length);
			expect(d.removed).toBe(d.lines.filter((l) => l.type === "remove").length);
			if (before !== after && bare(before) !== bare(after)) expect(d.added + d.removed).toBeGreaterThan(0);
		}));

	it("shortened, it still has every changed line", () =>
		each(200, (r) => {
			const before = markdown(r, 20);
			const after = edited(r, before);
			const whole = computeDiff(before, after, 1e6);
			const short = computeDiff(before, after);
			expect(short.lines.filter((l) => l.type !== "same")).toEqual(whole.lines.filter((l) => l.type !== "same"));
		}));
});

describe("an edit changes what was named and nothing else", () => {
	it("replaces the one place, and the text around it stays to the letter", () =>
		each(400, (r) => {
			const head = lines(r, markdown(r, 4));
			const tail = lines(r, markdown(r, 4));
			const text = r.pick(["$& $1 $$ `x`", sentence(r), "", "a\nb"]);
			const res = applyTextEdit(`${head}<<mark here>>${tail}`, "<<mark", text);
			expect(res).toEqual({ ok: true, count: 1, content: `${head}${text} here>>${tail}` });
		}));
});

describe("undo", () => {
	it("gives the old note back exactly", () =>
		each(400, (r) => {
			const before = lines(r, markdown(r));
			const after = edited(r, before);
			expect(reverseOnto(after, before, after)).toBe(before);
			expect(carryOnto(before, before, after)).toBe(after);
		}));

	it("keeps what was written elsewhere since, or refuses; it never loses it", () =>
		each(400, (r) => {
			const before = `${markdown(r)}\n\nmiddle one\nmiddle two\nmiddle three\nmiddle four\n\n${markdown(r)}`;
			const after = edited(r, before);
			const now = `${after}\nwritten since ${r.below(1e6)}`;
			const back = reverseOnto(now, before, after);
			if (back !== null) expect(back).toContain(now.slice(now.lastIndexOf("written since")));
		}));
});

describe("passages for the search", () => {
	it("no word of a note is lost, none is too long, and each is under its own heading", () =>
		each(300, (r) => {
			const text = lines(r, markdown(r, 25));
			const chunks = chunkMarkdown(text, { target: 300, max: 500 });
			const has = (s: string) => new Set(s.match(/[\p{L}\p{N}]+/gu) ?? []);
			const got = has(chunks.map((c) => `${c.crumb}\n${c.text}`).join("\n"));
			// Headings with nothing under them, and the title, are in no passage (`unchunkedText`).
			const body = text.split(/\r?\n/).filter((l) => !/^#{1,6}\s/.test(l)).join("\n");
			const front = /^---\r?\n([\s\S]*?)\r?\n---/.test(text);
			if (!front) expect([...has(body)].filter((w) => !got.has(w))).toEqual([]);
			for (const c of chunks) {
				expect(c.text.trim()).toBe(c.text);
				expect(c.text.length).toBeLessThanOrEqual(700);
				expect(c.crumb.endsWith(c.heading)).toBe(true);
			}
		}));

	it("sentences put together again are the text", () =>
		each(200, (r) => {
			const text = r.many(1, 8, () => sentence(r)).join(". ");
			expect(splitSentences(text).join("").replace(/\s/g, "")).toBe(text.replace(/\s/g, ""));
		}));
});

describe("an answer drawn while it is written", () => {
	it("the blocks and the rest are the text, and grow only at the end", () =>
		each(300, (r) => {
			const text = markdown(r);
			let before: string[] = [];
			for (let at = 0; at <= text.length; at += 1 + r.below(40)) {
				const { blocks, tail } = splitStable(text.slice(0, at));
				expect((blocks.join("") + tail).replace(/\s/g, "")).toBe(text.slice(0, at).replace(/\s/g, ""));
				expect(blocks.slice(0, before.length)).toEqual(before);
				before = blocks;
			}
		}));

	it("what is on screen at the end is the finished text, however it arrived", () =>
		each(150, async (r) => {
			const text = markdown(r);
			const screen: { s: string }[] = [];
			const renderer = new StreamRenderer<{ s: string }>({
				render: async (md) => md.split(/\n{2,}/).filter((p) => p.trim()).map((s) => ({ s: s.trim() })),
				append: (nodes) => void screen.push(...nodes),
				remove: (nodes) => nodes.forEach((n) => screen.splice(screen.indexOf(n), 1)),
				same: (a, b) => a.s === b.s,
			});
			for (let at = 0; at <= text.length; at += 1 + r.below(60)) await renderer.update(text.slice(0, at));
			await renderer.finish(text);
			expect(screen.map((n) => n.s)).toEqual(text.split(/\n{2,}/).filter((p) => p.trim()).map((s) => s.trim()));
		}));
});

describe("a path the model gives", () => {
	const step = (r: Random) => r.pick(["Private", "private", ".obsidian", ".Obsidian", "Private.", ".obsidian ", ".", "", "Ideas", "Plan", "..", " ", "x y", "Private "]);
	const path = (r: Random) => r.pick(["", "/", "\\", "./", "[[", "![[", " ", "[[/", "././", " /[["]) + r.many(1, 5, () => step(r)).join(r.pick(["/", "\\", "//"])) + r.pick(["", "]]", "/", ".md", " ", ".md]]"]);
	/** Where Windows would put it. */
	const lands = (p: string) => p.split("/").map((s) => s.replace(/[. ]+$/, "").toLowerCase()).filter(Boolean);

	it("never leads into Obsidian's own folder, out of the vault, or into an excluded folder", () =>
		each(3000, (r) => {
			const input = path(r);
			for (const f of [normalizeFilePath, normalizeNotePath]) {
				let out: string;
				try {
					out = f(input, ".obsidian");
				} catch (err) {
					expect(err, input).toBeInstanceOf(ToolError);
					continue;
				}
				expect(out, input).not.toMatch(/^\/|\\|\/\/|(^|\/)\.\.?(\/|$)/);
				if (lands(out).length > 1) expect(lands(out)[0], input).not.toBe(".obsidian");
				if (lands(out)[0] === "private" && lands(out).length > 1) expect(refusedByExclusion(out, (p) => isExcluded(p, ["Private"])), input).toBe(true);
				// Said again, it is the same path.
				expect(f(out || "x", ".obsidian")).toBe(out || f("x"));
			}
		}));

	it("an ordinary path stays as it is", () => {
		for (const p of ["Ideas/Plan.md", "a b/c-d (2).md", "2026-01-02.md", "Größe/日本.md", "a/b.c/x.md", "v1.5 notes/x.md"]) {
			expect(normalizeNotePath(p, ".obsidian")).toBe(p);
			expect(normalizeFilePath(p, ".obsidian")).toBe(p);
		}
	});
});

describe("what a person sends in a problem report", () => {
	it("has no key, address, or folder name of theirs, wherever it stands", () =>
		each(500, (r) => {
			const secret = r.pick(["sk-abcdefghijklmnop1234", "ghp_abcdefghijklmnop1234", "Bearer abcdef0123456789", "ada@example.org", "C:\\Users\\ada\\Vault\\x.md", "C:\\Users\\ada\\Vault\\ill\\Diagnosis of ada's v1.2.md", "/home/ada/notes/x.md", "/Users/ada/notes", "https://ada:pw12345@host.example/x?token=t0psecret#frag", "C:\\\\Users\\\\ada\\\\Vault"]);
			const out = redact(`${sentence(r)} ${r.pick(["", "(", "\"", "'", "="])}${secret}${r.pick(["", ")", "\"", "'", "."])} ${sentence(r)}`, { vault: "C:\\Users\\ada\\Vault", home: "C:\\Users\\ada" });
			for (const word of ["abcdef", "ada", "pw12345", "t0psecret", "Diagnosis", "v1.2"]) expect(out, secret).not.toContain(word);
			expect(redact(out)).toBe(out);
		}));
});

describe("a reply is drawn without loading anything", () => {
	const url = "https://evil.example/x.png";
	it("whatever stands around the picture or the tag", () =>
		each(600, (r) => {
			const bad = r.pick([`![a](${url})`, `![a]( ${url} "t")`, `![](<${url}>)`, `<img src="${url}">`, `<img alt=x src=${url}>`, `<iframe src="${url}"></iframe>`, `<script src='${url}'></script>`, `<video poster="${url}">`, `<IMG SRC="${url}" />`, `<svg onload="x"></svg>`, `![a](//evil.example/x.png)`, `<object data="${url}"></object>`, `<link href="${url}">`]);
			const text = `${sentence(r).replace(/`/g, "")}${r.pick(["", " ", "\n\n"])}${bad}${r.pick(["", " ", "\n\n"])}${sentence(r).replace(/`/g, "")}`;
			const out = safeMarkdown(text);
			expect(out, text).not.toMatch(/!\[[^\]]*\]\(\s*<?(https?:)?\/\//i);
			expect(out, text).not.toMatch(/<\s*(img|iframe|script|video|svg|object|link)\b/i);
			expect(safeMarkdown(out)).toBe(out);
		}));

	it("nor when code marks, quotes, lists, HTML and half a link are thrown together", () => {
		let would = 0;
		return each(1500, (r) => {
			const text = tangled(r, url);
			if (whatWouldLoad(text).length) would++;
			const out = safeMarkdown(text);
			expect(whatWouldLoad(out), JSON.stringify(text)).toEqual([]);
			expect(safeMarkdown(out), JSON.stringify(text)).toBe(out);
			const drawn = forDrawing(text);
			expect(whatWouldLoad(drawn), JSON.stringify(text)).toEqual([]);
			expect(forDrawing(drawn), JSON.stringify(text)).toBe(drawn);
		}).then(() => expect(would).toBeGreaterThan(500));
	}, 60_000);

	// When this fails after a change of yours, the text it names is a way in that your change has opened. When it fails
	// because there are other numbers now (another seed, more texts), see what Obsidian draws (e2e-obsidian/specs/drawn.e2e.ts):
	// the judge here is another program, and about one text in 16,000 is code for Obsidian and a picture for that one alone.
	it("nor when something known to be harmful is changed a little", () => {
		const PARTS = ["`", "```", "~~~", "\n", "\n\n", " ", "    ", "\t", "> ", "- ", "1. ", "|", "\n|-|-|\n", "$", "$$", "%%", "*", "**", "_", "[", "]", "](", ")", "[[", "]]", "<b>", "<div>", "</div>", "<pre>", "<!--", "-->", "\"", "'", ">", "<", "\\", "[a]: b\n", "[^1]: ", "http://a.example/", "#t ", "="];
		let would = 0;
		return each(2500, (r) => {
			let text = r.pick(ATTACKS)[1];
			for (let k = r.below(4); k >= 0; k--) {
				const at = r.below(text.length + 1);
				const until = Math.min(text.length, at + r.below(4));
				text = text.slice(0, at) + (r.chance(3) ? "" : r.pick(PARTS)) + text.slice(r.chance(2) ? at : until);
			}
			if (r.chance(4)) text += r.pick(["\n", "\n\n", " "]) + r.pick(ATTACKS)[1];
			if (whatWouldLoad(text).length) would++;
			const drawn = forDrawing(text);
			expect(whatWouldLoad(drawn), JSON.stringify(text)).toEqual([]);
			expect(forDrawing(drawn), JSON.stringify(text)).toBe(drawn);
			// No way of reading it finds code that Dataview would run, nor a block in the language of a plugin.
			const code = new Code(drawn);
			for (const [s, e] of code.allInline()) expect(drawn.slice(s, e), JSON.stringify(text)).not.toMatch(/^`+\s*\$?=/);
			// (A block begins at the beginning of a line, or after the marks of lists, quotes and notes; behind a word it is none.)
			code.lines.forEach((l, n) => !code.inBlock(n, true) && expect(l.text, JSON.stringify(text)).not.toMatch(/^(?:[\s>*+-]|\d+[.)]|\[\^[^\]]*\]:)*(?:`{3,}|~{3,})\s*(?:dataviewjs|plantuml)[^`]*$/));
		}).then(() => expect(would).toBeGreaterThan(500));
	}, 60_000);

	it("nor however the address is spelled, in an image, a definition and a tag", () => {
		let would = 0;
		return each(3000, (r) => {
			const address = spelled(r, url);
			for (const text of [`![a](${address})`, `![a](<${address}>)`, `![a]\n\n[a]: ${address}`, `<img src="${address}">`, `<img src=${address}>`]) {
				if (whatWouldLoad(text).length) would++;
				expect(whatWouldLoad(safeMarkdown(text)), JSON.stringify(text)).toEqual([]);
			}
		}).then(() => expect(would).toBeGreaterThan(1000));
	}, 60_000);

	it("a text without any stays to the letter", () =>
		each(200, (r) => {
			const text = markdown(r);
			expect(safeMarkdown(text)).toBe(text);
			expect(forDrawing(text)).toBe(text);
		}));

	it("code is shown with every word of it, whatever language or HTML it is in", () =>
		each(1500, (r) => {
			const text = tangled(r, "b.png");
			const out = codeAsText(text);
			const letters = (s: string) => s.replace(/&#\d+;|text |<\/?(?:samp|code)|[^\p{L}]/gu, "");
			expect(letters(out), JSON.stringify(text)).toBe(letters(text));
		}));
});

describe("times, names and marks", () => {
	it("a time is read as the seconds it stands for", () =>
		each(300, (r) => {
			const [h, m, s] = [r.below(24), r.below(60), r.below(60)];
			const two = (n: number) => String(n).padStart(2, "0");
			expect(parseTimestamp(`${h}:${two(m)}:${two(s)}`)).toBe(h * 3600 + m * 60 + s);
			expect(findTimestamps(`${sentence(r)} [${m}:${two(s)}] ${sentence(r)}`).map((x) => x.seconds)).toEqual([m * 60 + s]);
		}));

	it("a note made from an answer has a name every system takes, and never that of another note", () =>
		each(500, (r) => {
			const question = r.pick([sentence(r), "a/b\\c:d*e?f\"g<h>i|j#k^l[m]", "...", "", "CON", "x".repeat(400), "?\n?"]);
			const name = answerNoteName(question, "2026-01-02");
			expect(name.trim()).toBe(name);
			expect(name.length).toBeGreaterThan(0);
			expect(name.length).toBeLessThan(150);
			expect(name).not.toMatch(/[\\/:*?"<>|#^[\]\n]|\.$|^\./);
			const taken = new Set([`F/${name}.md`, `F/${name} 2.md`]);
			const free = freePath("F", name, (p) => taken.has(p));
			expect(taken.has(free)).toBe(false);
			expect(free.startsWith("F/")).toBe(true);
		}));

	it("the ids written for citations change nothing else in the note, and each stands once", () =>
		each(300, (r) => {
			const text = markdown(r);
			const taken = blockIds(text);
			const items = paragraphs(text).filter(() => r.chance(2)).map((p) => {
				const id = newBlockId(p, taken);
				taken.add(id);
				return { end: p.end, id };
			});
			const out = addBlockIds(text, items);
			const bare = items.reduce((s, i) => s.replace(new RegExp(`\\s*\\^${i.id}(?![\\w-])`), ""), out);
			expect(bare.replace(/\s/g, "")).toBe(text.replace(/\s/g, ""));
			for (const i of items) expect(out.match(new RegExp(`\\^${i.id}(?![\\w-])`, "g"))).toHaveLength(1);
		}));

	it("looking for the passage behind an answer never fails", () =>
		each(200, (r) => {
			for (const p of matchPassages(markdown(r), markdown(r))) expect(p.end).toBeGreaterThanOrEqual(0);
		}));

	it("a pattern the model writes is refused or can be used; it never throws", () =>
		each(1500, (r) => {
			const pattern = r.many(1, 10, () => r.pick(["(", ")", "[", "]", "a", "+", "*", "?", "\\", "|", ".", "{2,}", "(a+)+", "^", "$", "\\d", "(?:", "(?=", "x{1,3}"])).join("");
			expect(["string", "object"]).toContain(typeof unsafeRegex(pattern));
		}));
});
