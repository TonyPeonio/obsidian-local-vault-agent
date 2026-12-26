import { describe, expect, it } from "vitest";
import { keywordSearch } from "../src/search";
import { ALL_TOOLS, ToolError, clipLine, clipPassage, missingFolderHint, missingNoteHint, pageWithin, pathHasWords, replaceLine, replaceSectionBody, resolveAny, sectionMatches, tableRowsFor } from "../src/tools";
import type { ApprovalDecision, ToolContext } from "../src/types";
import { FakeVault } from "./fakes";
import { each, markdown } from "./random";

/**
 * What the tools answer, to the letter where the model acts on it: a list that lost its end
 * without saying so, or a page that skips a line, is an answer the model takes for the whole truth.
 */

const tool = (name: string) => ALL_TOOLS.find((x) => x.name === name)!;
const context = (vault: FakeVault, over: Partial<ToolContext> = {}): ToolContext => ({ vault, search: (q, limit) => keywordSearch(vault, q, limit), approve: async () => "approve", maxResultChars: 4000, configDir: ".obsidian", ...over });
const run = (name: string, args: Record<string, unknown>, vault: FakeVault, over: Partial<ToolContext> = {}) => tool(name).execute(args, context(vault, over));

describe("arguments as small models write them", () => {
	const vault = () => new FakeVault({ "2026.md": "one 5 two\ntrue\n", "B.md": "x\n" });

	it("a number or a word for a text, a text for a number, and any case of true", async () => {
		expect(await run("read_note", { path: 2026 }, vault())).toContain("one 5 two");
		expect(await run("grep_vault", { pattern: 5 }, vault())).toContain("one 5 two");
		expect(await run("grep_vault", { pattern: true }, vault())).toContain(": true");
		expect(await run("grep_vault", { pattern: "o.e", regex: "True" }, vault())).toContain("one 5 two");
		expect(await run("grep_vault", { pattern: "o.e", regex: "no" }, vault())).not.toContain("one 5 two");
		expect(await run("list_notes", { limit: "1" }, vault())).toContain("…and 1 more");
		expect(await run("list_notes", { limit: 0 }, vault())).toContain("…and 1 more");
		for (const limit of ["many", null, NaN, [], 2.9]) expect(await run("list_notes", { limit }, vault()), String(limit)).not.toContain("more");
	});

	it("a missing one is named", async () => {
		for (const path of [undefined, null, "", "  "]) await expect(run("read_note", { path }, vault())).rejects.toThrow('Missing required argument "path".');
	});
});

describe("a path that leads nowhere", () => {
	it("a note is found with what the outline writes behind it", () => {
		const v = new FakeVault({ "F/Note.md": "x", "F/a (b).md": "y" });
		for (const p of ["F/Note.md — heading › more", "F/Note.md #tag", "F/Note.md (3 KB)", "Note | alias"]) expect(resolveAny(v, p), p).toBe("F/Note.md");
		expect(resolveAny(v, "F/a (b).md")).toBe("F/a (b).md");
		expect(resolveAny(v, "None (x)")).toBeNull();
	});

	it("the notes of the folder are listed: all of a small one, the nearest ten of a large one", () => {
		const names = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`F/n${String(i).padStart(3, "0")}.md`, "x"]));
		expect(missingNoteHint(new FakeVault({ "F/b.md": "", "F/a.md": "", "G/c.md": "" }), "f/x")).toBe('"f/" has 2 notes: a.md, b.md. Use one of these exact paths; do not guess others.');
		expect(missingNoteHint(new FakeVault({ "F/b.md": "" }), "[[F/x]]")).toBe('"F/" has 1 note: b.md. Use one of these exact paths; do not guess others.');
		expect(missingNoteHint(new FakeVault(names(80)), "F/x")).toContain("has 80 notes: n000.md");
		const near = (x: string) => missingNoteHint(new FakeVault(names(81)), `F/${x}`).match(/n\d\d\d/g);
		expect(near("n040b")).toEqual(["n036", "n037", "n038", "n039", "n040", "n041", "n042", "n043", "n044", "n045"]);
		expect(near("a")?.[0]).toBe("n000");
		expect([near("a")?.length, near("z")?.length, near("z")?.at(-1)]).toEqual([10, 10, "n080"]);
	});

	it("without that folder: the folders there are, and notes of a similar name", () => {
		expect(missingNoteHint(new FakeVault({ "G/Gantry belt.md": "", "H/x.md": "", "root.md": "" }), "F/gantry.md")).toBe('There is no folder "F/" with notes. Similar names: G/Gantry belt.md. Folders with notes: G/, H/. Use list_notes or search_notes to find the exact path; do not guess.');
		expect(missingNoteHint(new FakeVault({ "G/gantry.md": "" }), "Gantry belts")).toContain("Similar names: G/gantry.md.");
		expect(missingNoteHint(new FakeVault({}), "x")).toBe('No note is named "x" in the vault root. Use list_notes or search_notes to find the exact path; do not guess.');
		const many = (n: number) => new FakeVault(Object.fromEntries(Array.from({ length: n }, (_, i) => [`F${String(i).padStart(2, "0")}/n.md`, ""])));
		expect(missingNoteHint(many(40), "X/y")).toContain("F39/. Use");
		expect(missingNoteHint(many(41), "X/y")).toContain("F39/, …. Use");
	});

	it("a folder: the closest first, a typo known from another word", () => {
		const v = new FakeVault({ "Lectures/Physics/a.md": "", "Projects/Robotics/b.md": "", "Archive/Physics/c.md": "", "Daily/d.md": "" });
		expect(missingFolderHint(v, "physics")).toBe('There is no folder "physics/". Closest folders: Archive/Physics/, Lectures/Physics/.');
		expect(missingFolderHint(v, "/Projects/Robotic/")).toBe('There is no folder "Projects/Robotic/". Closest folders: Projects/Robotics/.');
		expect(missingFolderHint(v, "Projcets")).toBe('There is no folder "Projcets/". Closest folders: Projects/.');
		expect(missingFolderHint(v, "Quux")).toBe('There is no folder "Quux/". Top-level folders: Archive/, Daily/, Lectures/, Projects/.');
		for (const there of ["projects", "Projects/Robotics/", "\\Lectures\\Physics", "", " / "]) expect(missingFolderHint(v, there), there).toBeNull();
		expect(missingFolderHint(new FakeVault({ "a.md": "" }), "X")).toBe('There is no folder "X/". The vault has no folders.');
		// Two letters say nothing.
		expect(missingFolderHint(new FakeVault({ "AB/a.md": "" }), "xaby")).toContain("Top-level folders");
	});
});

describe("what does not fit is cut where the reader can go on, and says so", () => {
	it("the pages of a text put together are the text, whatever is in it", () =>
		each(300, (r) => {
			const text = `${markdown(r, 10)}${"🙂".repeat(r.below(300))}`;
			const limit = 200 + r.below(400);
			let at = 0;
			let all = "";
			for (let n = 0; n < 1000; n++) {
				const page = pageWithin(text, at, limit, r.below(300), (next) => `\n[more from ${next}]`);
				all += page.text;
				// Half an emoji is no text.
				expect(page.text).not.toMatch(/[\ud800-\udbff]$|^[\udc00-\udfff]/);
				expect(page.marker).toBe(page.next === null ? "" : `\n[more from ${page.next}]`);
				if (page.next === null) break;
				expect(page.next).toBeGreaterThan(at);
				at = page.next;
			}
			expect(all).toBe(text);
		}));

	it("a long line is cut around the match, at a word, and marked on each side that lost something", () =>
		each(400, (r) => {
			const line = Array.from({ length: 5 + r.below(120) }, (_, i) => `word${i}`).join(" ");
			const at = Math.max(0, line.indexOf(`word${r.below(125)}`));
			const max = 60 + r.below(200);
			const out = clipLine(line, max, at);
			if (line.length <= max + 40) return expect(out).toBe(line);
			const bare = out.replace(/^…|…$/g, "");
			expect(line).toContain(bare);
			expect(bare.length).toBeLessThanOrEqual(max);
			expect(bare).toContain(line.slice(at, at + 5));
			expect(out.startsWith("…")).toBe(!line.startsWith(bare));
			expect(out.endsWith("…")).toBe(!line.endsWith(bare));
			if (out.startsWith("…") && out.endsWith("…")) expect(bare).toMatch(/^word\d/);
		}));

	it("a passage ends on a whole line or row, and says that it was cut", () => {
		const CUT = "\n[… section truncated; read_section for the rest]";
		expect(clipPassage("abc", 3)).toBe("abc");
		expect(clipPassage("one\ntwo\nthree", 8)).toBe(`one\ntwo${CUT}`);
		expect(clipPassage("a\nlonger than that", 10)).toBe(`a\nlonger t${CUT}`);
		// A row of a table is never shown in part, however short that leaves the passage.
		expect(clipPassage("a\n| one | two | three |", 14)).toBe(`a${CUT}`);
		expect(clipPassage("| one | two | three |\n| 1 | 2 | 3 |", 14)).toBe(`| one | two |${CUT}`);
		expect(clipPassage("| one | two | three", 14)).toBe(`| one | two |${CUT}`);
		expect(clipPassage("no bar here at all\n| a | b |", 8)).toBe(`no bar h${CUT}`);
	});

	it("a list tells how many it left out and what helps", async () => {
		const v = new FakeVault(Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`Some folder/A note with a longer name ${i}.md`, "x"])));
		const short = await run("list_notes", { limit: 300 }, v, { maxResultChars: 1000 });
		expect(short.length).toBeLessThanOrEqual(1000);
		const shown = short.match(/A note with/g)!.length;
		expect(short).toContain(`60 notes:\n`);
		expect(short).toMatch(new RegExp(`…and ${60 - shown} more\\. Narrow the filter\\.$`));
		expect(await run("list_notes", { limit: 5 }, v)).toMatch(/…and 55 more\. Narrow the filter or raise the limit\.$/);
	});
});

describe("a table with many rows", () => {
	const table = (rows: number, extra = "") => `| Day | Load | [[a\\|b]] |\n|---|---|---|\n${Array.from({ length: rows }, (_, i) => `| d${i} | ${i * 10} | x |`).join("\n")}${extra}`;

	it("the rows with the question's words are written out by column, when they single out few", () => {
		expect(tableRowsFor(table(6), "load on d3?")).toBe("\n[The row of this table with the question's words, each value after its column heading:\n- Day: d3; Load: 30; [[a\\|b]]: x]");
		expect(tableRowsFor(table(6), "d3 or d4")).toBe("\n[The rows of this table with the question's words, each value after its column heading:\n- Day: d3; Load: 30; [[a\\|b]]: x\n- Day: d4; Load: 40; [[a\\|b]]: x]");
		expect(tableRowsFor(table(5), "d3")).toBe("");
		expect(tableRowsFor(table(6), "load per day")).toBe("");
		expect(tableRowsFor(table(6), "x")).toBe("");
		expect(tableRowsFor(table(6), "d1 d2 d3 d4")).toBe("");
		expect(tableRowsFor("no table d3", "d3")).toBe("");
		// A row that does not match the heading says nothing about its columns.
		expect(tableRowsFor(table(6, "\n| d9 | 90 |"), "d9")).toBe("");
		expect(tableRowsFor(table(6, "\n| d9 |  | y |"), "d9")).toContain("- Day: d9; Load: (empty); [[a\\|b]]: y]");
	});

	it("of two tables each row stands under the heading of its own", () => {
		const second = "| Name | Load |\n|---|---|\n" + Array.from({ length: 6 }, (_, i) => `| n${i} | ${i} |`).join("\n");
		const out = tableRowsFor(`${table(6)}\n${second}`, "d3 n4");
		expect(out).toBe("\n[The row of the table headed \"Day | Load | [[a\\|b]]\" with the question's words, each value after its column heading:\n- Day: d3; Load: 30; [[a\\|b]]: x]\n[The row of the table headed \"Name | Load\" with the question's words, each value after its column heading:\n- Name: n4; Load: 4]");
	});
});

describe("a heading, as it is asked for", () => {
	const NOTE = "# Log\n\n## 2026-01-01\n\n### Summary\n\nfirst\n\n## 2026-01-02\n\n### Summary\n\nsecond\n\n```\n# not a heading\n```\n\n## A > B #\n\nodd\n\n# Summary of all\n\nend";
	const texts = (h: string) => sectionMatches(NOTE, h).map((m) => m.crumb);

	it("by its text, by the path to it, by its beginning; the exact one first", () => {
		expect(texts("summary")).toEqual(["Log › 2026-01-01 › Summary", "Log › 2026-01-02 › Summary"]);
		expect(texts("2026-01-02 › Summary")).toEqual(["Log › 2026-01-02 › Summary"]);
		expect(texts("### Log > 2026-01-01 > summ")).toEqual(["Log › 2026-01-01 › Summary"]);
		expect(texts("Log#2026-01-02#Summary")).toEqual(["Log › 2026-01-02 › Summary"]);
		expect(texts("2026-01-02 › Log")).toEqual([]);
		expect(texts("summary of")).toEqual(["Summary of all"]);
		expect(texts("A > B")).toEqual(["Log › A > B"]);
		expect(texts("not a heading")).toEqual([]);
		for (const none of ["", "#", " ## "]) expect(texts(none), none).toEqual([]);
	});

	it("its section goes to the next heading of the same or a higher level", () => {
		expect(sectionMatches(NOTE, "2026-01-01")[0]).toMatchObject({ startLine: 3, endLine: 8, text: "## 2026-01-01\n\n### Summary\n\nfirst" });
		expect(sectionMatches(NOTE, "Summary of all")[0]).toMatchObject({ startLine: 23, endLine: 25 });
	});

	it("a body is put under it, and the rest of the note stays to the letter", () => {
		expect(replaceSectionBody("a\n# H\nold\n# I\nx\n", "H", "\n\n  new\nline  \n")).toBe("a\n# H\n\n  new\nline\n\n# I\nx\n");
		expect(replaceSectionBody("# H\nold", "H", "new")).toBe("# H\n\nnew\n");
		expect(replaceSectionBody("# H\nold\n\n# I", "H", " ")).toBe("# H\n\n# I");
		expect(replaceSectionBody("# H", "J", "x")).toBeNull();
	});

	it("words in a path are whole words", () => {
		for (const [path, text, has] of [["Daily/Ada Lovelace.md", "ada", true], ["Nevada.md", "ada", false], ["Nevada Ada.md", "ada", true], ["Größe.md", "gr", false], ["a-ada-b.md", " ADA ", true], ["x.md", "  ", false]] as const) expect(pathHasWords(path, text), path).toBe(has);
	});
});

describe("one line is replaced", () => {
	it("only when exactly one has the text; an emptied line takes the blank line after it along", () => {
		expect(replaceLine("a\nB needle\nc", "NEEDLE", "x\ny")).toEqual({ ok: true, content: "a\nx\ny\nc" });
		expect(replaceLine("a\n\nneedle\n\nc", "needle", "")).toEqual({ ok: true, content: "a\n\nc" });
		expect(replaceLine("needle\n\nc", "needle", "")).toEqual({ ok: true, content: "c" });
		expect(replaceLine("a\nneedle\n\nc", "needle", "")).toEqual({ ok: true, content: "a\n\nc" });
		expect(replaceLine("a\n\nneedle\nc", "needle", "")).toEqual({ ok: true, content: "a\n\nc" });
		expect(replaceLine("a\n\nneedle", "needle", "")).toEqual({ ok: true, content: "a\n" });
		expect(replaceLine("x\nx", "x", "y")).toEqual({ ok: false, error: '"x" occurs on 2 lines (1, 2); add heading or use a longer text.' });
		expect(replaceLine("# A\nx\n# B\nx\nx", "x", "y", "B")).toEqual({ ok: false, error: '"x" occurs on 2 lines under "B" (4, 5); add heading or use a longer text.' });
		expect(replaceLine("# A\nx\n# B\nz", "x", "y", "B")).toEqual({ ok: false, error: 'no line contains "x" under "B".' });
		expect(replaceLine("# A\nx", "x", "y", "C")).toEqual({ ok: false, error: 'no heading matching "C".' });
		expect(replaceLine("# A\nx\n# B\nx", "x", "y", "B")).toEqual({ ok: true, content: "# A\nx\n# B\ny" });
		// The heading twice: the line settles it.
		expect(replaceLine("# A\nx\n# A\nz", "z", "y", "A")).toEqual({ ok: true, content: "# A\nx\n# A\ny" });
	});
});

describe("several edits in one call", () => {
	const notes = () => new FakeVault({ "A.md": "one two two\n", "B.md": "# H\nthree\n", "C.md": "four\n" });
	const edit = (path: string, old_text: string, new_text: string) => ({ path, old_text, new_text });

	it("each note is one diff; what was done and what not is told by number", async () => {
		const vault = notes();
		const asked: string[] = [];
		const out = await run("edit_notes", { edits: [edit("A.md", "one", "1"), edit("B.md", "three", "3"), edit("A.md", "two", "2"), edit("Z.md", "x", "y"), { path: "B.md", line_contains: " # h ", heading: " ", new_text: "# I" }, edit("C.md", "four", "four")] }, vault, { approve: async (r) => (asked.push(r.summary), "approve") });
		expect(asked).toEqual(["Edit A.md (1 change)", "Edit B.md (2 changes)"]);
		expect(out).toMatch(/^3 of 6 edits applied\.\n/);
		expect(out).toContain('#4 Z.md: No note found for "Z.md".');
		expect(out).toMatch(/#3 A\.md: .*2/);
		expect(out).toContain("A.md: applied edit #1.");
		expect(out).toContain("B.md: applied edits #2, #5.");
		expect([await vault.read("A.md"), await vault.read("B.md")]).toEqual(["1 two two\n", "# I\n3\n"]);
	});

	it("a rejected diff ends the call; a note that changed meanwhile is skipped and the rest goes on", async () => {
		const answers: ApprovalDecision[] = ["approve", "reject"];
		const vault = notes();
		const out = await run("edit_notes", { edits: [edit("A.md", "one", "1"), edit("B.md", "three", "3"), edit("C.md", "four", "4")] }, vault, { approve: async () => answers.shift()! });
		expect(out).toMatch(/^1 of 3 edits applied\./);
		expect(out).toContain("Stopped: the user rejected a change.");
		expect([await vault.read("B.md"), await vault.read("C.md")]).toEqual(["# H\nthree\n", "four\n"]);

		const other = notes();
		const late = await run("edit_notes", { edits: [edit("A.md", "one", "1"), edit("C.md", "four", "4")] }, other, { approve: async (r) => (r.path === "A.md" && (await other.modify("A.md", "mine\n")), "approve") });
		expect(late).toMatch(/^1 of 2 edits applied\./);
		expect(late).toContain("A.md: A.md changed while the change was waiting for approval, so nothing was written.");
		expect(late).not.toContain("Stopped");
		expect([await other.read("A.md"), await other.read("C.md")]).toEqual(["mine\n", "4\n"]);

		const stop = new AbortController();
		const stopped = notes();
		const third = await run("edit_notes", { edits: [edit("A.md", "one", "1"), edit("C.md", "four", "4")] }, stopped, { signal: stop.signal, approve: async () => (stop.abort(), "approve") });
		expect(third).toMatch(/^0 of 2 edits applied\./);
		expect([await stopped.read("A.md"), await stopped.read("C.md")]).toEqual(["one two two\n", "four\n"]);
	});

	it("forty at most, and at least one", async () => {
		const forty = Array.from({ length: 40 }, () => edit("Z.md", "a", "b"));
		expect(await run("edit_notes", { edits: forty }, notes())).toMatch(/^0 of 40 edits/);
		await expect(run("edit_notes", { edits: [...forty, edit("Z.md", "a", "b")] }, notes())).rejects.toThrow(ToolError);
		for (const edits of [[], undefined, "x", {}]) await expect(run("edit_notes", { edits }, notes())).rejects.toThrow("non-empty array");
	});
});

describe("one note is written", () => {
	it("an addition stands one empty line below what is there", async () => {
		for (const [before, after] of [["", "new\n"], ["a", "a\n\nnew\n"], ["a\n", "a\n\nnew\n"], ["a\n\n", "a\n\nnew\n"], ["\n\na", "\n\na\n\nnew\n"]]) {
			const v = new FakeVault({ "A.md": before });
			await run("append_to_note", { path: "A.md", content: "new \n\n" }, v);
			expect(await v.read("A.md"), JSON.stringify(before)).toBe(after);
		}
	});

	it("a long note is not replaced by a stub, nor given properties it never had", async () => {
		const write = async (before: string, content: string) => {
			const v = new FakeVault({ "A.md": before });
			return run("replace_note", { path: "A.md", content }, v).then(() => "written", (e: Error) => e.message.slice(0, 20));
		};
		expect(await write("x".repeat(401), "y".repeat(120))).toBe("The new content (120");
		expect(await write("x".repeat(401), "y".repeat(121))).toBe("written");
		expect(await write("x".repeat(400), "y")).toBe("written");
		expect(await write("text", "---\ntags: x\n---\n")).toBe("The note has no YAML");
		expect(await write("---\na: 1\n---\n", "---\ntags: x\n---\n")).toBe("written");
		expect(await write("text", "text")).toBe("written");
	});
});

describe("which notes are listed", () => {
	const vault = () => {
		const v = new FakeVault({});
		const day = (d: number) => new Date(2026, 0, d).getTime();
		v.seed("P/a.md", "#robot/arm x", day(1));
		v.seed("P/Q/b.md", "#robotics x", day(2));
		v.seed("c gantry.md", "#Robot x", day(3));
		return v;
	};
	const names = async (args: Record<string, unknown>) => (await run("list_notes", args, vault())).match(/^.*\.md/gm)?.sort() ?? [];

	it("by folder, tag with its sub-tags, name and day, each exactly", async () => {
		expect(await names({ folder: "p" })).toEqual(["P/Q/b.md", "P/a.md"]);
		expect(await names({ tag: "#robot" })).toEqual(["P/a.md", "c gantry.md"]);
		expect(await names({ name_contains: "GANTRY" })).toEqual(["c gantry.md"]);
		expect(await names({ name_contains: "P" })).toEqual([]);
		expect(await names({ modified_after: "2026-01-02" })).toEqual(["P/Q/b.md", "c gantry.md"]);
		expect(await names({ modified_before: "2026-01-02" })).toEqual(["P/a.md"]);
		// A folder that is there with nothing in it that fits is no error; one that is not there is.
		expect(await names({ folder: "P", modified_after: "2027-01-01" })).toEqual([]);
		await expect(names({ folder: "Pp" })).rejects.toThrow("There is no folder");
	});

	it("the map of the vault counts by top folder and by tag, most first", async () => {
		const out = await run("vault_overview", {}, vault());
		expect(out).toContain("Total notes: 3");
		expect(out).toMatch(/P\/ {2}\(2\)\n {2}\(root\)\/ {2}\(1\)/);
		const v = new FakeVault({ "a.md": "#x", "b.md": "#y", "c.md": "#y" });
		expect(await run("vault_overview", {}, v)).toMatch(/#y \(2\).*#x \(1\)/);
	});
});

describe("small things in an answer that the model acts on", () => {
	const parts = () => new FakeVault({ "A.md": "# Parts\n\n## Motors\n\nred belt\nblue belt\n\n## Belts\n\nred\n\n### Red ones\n\nred and blue\n", "P.md": "one\ntwo\nlast" });

	it("the sections with every text are counted and named, also when the list came as a text", async () => {
		for (const containing of [["red", "blue"], "['red', 'blue']", '["red","blue"]']) {
			const all = await run("list_sections", { containing }, parts());
			expect(all).toContain("Sections with EVERY text (2):\nA.md\n  ## Motors: red yes, blue yes → all\n  ### Red ones: red yes, blue yes → all\n");
			expect(all).toContain('\n2 sections marked "→ all" have every text.');
			expect(all).toMatch(/A\.md › Motors\nA\.md › Red ones$/);
		}
		// One text is one text, with or without a bracket.
		expect(await run("list_sections", { containing: "red" }, parts())).toBe("2 sections (flags per text, in order):\nA.md\n  ## Motors: red yes\n  ### Red ones: red yes");
	});

	it("only the sections of a level are listed when one is asked for", async () => {
		const two = await run("list_sections", { containing: ["red", "blue"], level: 2 }, parts());
		expect(two).toContain('1 section marked "→ all" has every text.');
		expect(two).not.toContain("Red ones");
		expect(await run("list_sections", { heading: "Motors", level: 2 }, parts())).toContain("## Motors (2 lines, 18 chars): red belt");
		expect(await run("list_sections", { heading: "Motors", level: 3 }, parts())).toBe('No section headed "motors".');
	});

	it("a match in the first or last line has no line before or after it", async () => {
		const head = '1 match in P.md (3 lines). The matching line is marked with ">".\n';
		expect(await run("find_in_note", { path: "P.md", pattern: "one" }, parts())).toBe(`${head}>    1 | one\n     2 | two`);
		expect(await run("find_in_note", { path: "P.md", pattern: "last" }, parts())).toBe(`${head}     2 | two\n>    3 | last`);
	});

	it("a number for the new text is written as it is, and an edit without a path is named by its place in the list", async () => {
		const vault = parts();
		await run("edit_note", { path: "P.md", old_text: "two", new_text: 2 }, vault);
		expect(await vault.read("P.md")).toBe("one\n2\nlast");
		// Nothing but spaces is a text too: a blank between two words.
		await run("edit_note", { path: "P.md", old_text: "\n2\n", new_text: " " }, vault);
		expect(await vault.read("P.md")).toBe("one last");
		expect(await run("edit_notes", { edits: [{ old_text: "one", new_text: "1" }, { path: "P.md", old_text: "last", new_text: "3" }] }, vault)).toBe("1 of 2 edits applied.\n#1: missing path.\nP.md: applied edit #2.");
	});

	it("the pictures of a note are named when they can be looked at, and only then", async () => {
		const vault = () => new FakeVault({ "One.md": "![[a.png]]\n", "Two.md": "![[a.png]] ![[b.jpg]]\n", "None.md": "x\n" });
		const eyes: Partial<ToolContext> = { describeImage: async () => "a belt" };
		const said = async (path: string, over: Partial<ToolContext>) => /\[This note embeds .*/.exec(await run("read_note", { path }, vault(), over))?.[0];
		const rest = "Its text cannot see them; if what they show matters, read one with read_image.]";
		expect([await said("One.md", eyes), await said("Two.md", eyes), await said("None.md", eyes), await said("One.md", {})]).toEqual([`[This note embeds 1 image (a.png). ${rest}`, `[This note embeds 2 images (a.png, b.jpg). ${rest}`, undefined, undefined]);
	});

	it("the heading row of a table right below another one is no row of the first", () => {
		const table = (name: string) => `| ${name} | Price |\n| --- | --- |\n${["belt", "motor", "oil", "gear", "chain", "wheel"].map((x, i) => `| ${x} ${i} | ${i} |`).join("\n")}`;
		const said = tableRowsFor(`${table("Shop")}\n${table("Shed")}`, "price of a motor shed");
		expect(said.match(/headed "[^"]*"/g)).toEqual(['headed "Shop | Price"', 'headed "Shed | Price"']);
		expect(said).not.toContain("Shop: Shed");
	});

	it("words that no note has are named: one, or several", async () => {
		const passages = async () => [{ path: "A.md", heading: "Motors", text: "red belt", score: 0.9 }];
		const said = async (absent: string[]) => /No note in the vault contains .*? say the notes/.exec(await run("search_passages", { query: "red" }, parts(), { searchPassages: passages, absentWords: async () => absent } as unknown as Partial<ToolContext>))?.[0];
		expect([await said([]), await said(["zorp"]), await said(["zorp", "blim"])]).toEqual([undefined, 'No note in the vault contains "zorp" (nor a word that starts the same way), so these passages are about the rest of the question. If the question is about that, say the notes', 'No note in the vault contains "zorp" or "blim" (nor a word that starts the same way), so these passages are about the rest of the question. If the question is about those, say the notes']);
	});
});
