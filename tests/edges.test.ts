import { describe, expect, it, vi } from "vitest";
import { Agent, asksForChange, newConversation, type AgentConfig } from "../src/agent";
import { applyTextEdit, computeDiff } from "../src/diff";
import { commandAllowedOn, folderKey, isExcluded, isOutside, refusedByExclusion } from "../src/excluded";
import { OllamaError } from "../src/ollama";
import { sse } from "../src/openai";
import { OverlayVault, PendingQueue, planPending, withLinesBack, type PendingChange } from "../src/scheduler";
import { keywordSearch } from "../src/search";
import { describeCall, describeResult, iconFor } from "../src/tool-cards";
import { ALL_TOOLS } from "../src/tools";
import type { ChangeRecord, ToolCall, ToolContext } from "../src/types";
import { RevertError, UndoStack, describeChange, planRevert } from "../src/undo";
import { ImageReader } from "../src/vision";
import { FakeOllama, FakeVault, type Scripted } from "./fakes";
import { stopwatch } from "./spent";

/**
 * Cases found by breaking the code on purpose and seeing which breaks no other test noticed
 * (docs/development.md, "Do the tests notice?"). Each says what a person would lose.
 */

const change = (over: Partial<ChangeRecord>): ChangeRecord => ({ id: 1, tool: "edit_note", path: "A.md", before: "old", after: "new", time: 1, turn: 1, ...over });

describe("excluded folders, however they are written in the settings", () => {
	it.each(["Private", "/Private/", "//Private//", " Private ", "\\Private\\", "private"])("%j covers the folder and all in it", (setting) => {
		for (const p of ["Private/Diary.md", "private/deep/x.md", "Private"]) expect(isExcluded(p, [setting]), p).toBe(true);
		for (const p of ["Privately.md", "My/Private/x.md", "Private.md"]) expect(isExcluded(p, [setting]), p).toBe(false);
	});

	it("an empty line in the list excludes nothing", () => {
		for (const setting of ["", " ", "/"]) expect(isExcluded("A.md", [setting])).toBe(false);
	});

	it("a path that leads out of the vault is refused, whatever folders are excluded", () => {
		// Obsidian 1.14.4 and later opens any file of the computer under such a path. This is not to be weakened.
		for (const path of ["file:C:/Users/me/.ssh/id_rsa", "file:///C:/x.md", "FILE:C:/x", "File:x", " file:C:/x", "/file:C:/x", "\tfile:/etc/passwd", "file:C:/Vault/Private/Diary.md"]) {
			expect(isOutside(path), path).toBe(true);
			for (const folders of [[], ["Private"]]) {
				expect(isExcluded(path, folders), path).toBe(true);
				expect(refusedByExclusion(path, (p) => isExcluded(p, folders)), path).toBe(true);
				expect(commandAllowedOn(path, folders), path).toBe(false);
			}
		}
		for (const path of ["file.md", "files/a.md", "My file: a.md", "a/file:b.md", "Profile:a.md"]) {
			expect(isOutside(path), path).toBe(false);
			expect(isExcluded(path, ["Private"]), path).toBe(false);
			expect(commandAllowedOn(path, ["Private"]), path).toBe(true);
		}
	});

	it("a note excluded by its own name is refused without its ending too", () => {
		const excluded = (p: string) => p === "Diary.md";
		expect(refusedByExclusion("Diary", excluded)).toBe(true);
		expect(refusedByExclusion("./Diary", excluded)).toBe(true);
		// The vault reads Diary.png.md for "Diary.png" when there is no such picture.
		expect(refusedByExclusion("Diary.png", (p) => p === "Diary.png.md")).toBe(true);
		// A folder is not the note of the same name.
		expect(refusedByExclusion("Diary/", excluded)).toBe(false);
		expect(refusedByExclusion("Diary/x.md", excluded)).toBe(false);
		expect(refusedByExclusion("v1.5 notes", (p) => p === "v1.5 notes.md")).toBe(true);
	});

	it("the other ways to write a folder lead to it", () => {
		for (const p of ["./Private/x.md", "Private./x.md", "Private .. /x.md", ".//Private/x.md", ".\\Private\\x.md", "Private/./x.md", "Private ", "Private/."]) expect(commandAllowedOn(p, ["Private"]), p).toBe(false);
		for (const setting of ["./Private", "Private/.", "Private.", ".\\Private"]) expect(isExcluded("Private/x.md", [setting]), setting).toBe(true);
		expect(folderKey("a/./b. /c.md")).toBe("a/b/c.md");
		expect(folderKey("..")).toBe("");
	});

	it("a name with accents or a space that does not break is the same however its signs are written", () => {
		const [one, two] = ["Tagebücher é".normalize("NFC"), "Tagebücher é".normalize("NFD")];
		expect(one).not.toBe(two);
		for (const [path, setting] of [[one, two], [two, one], ["My Notes", "My\u00a0Notes"], ["My\u202fNotes", "my notes"], ["ÄRZTE", "ärzte"]]) expect(isExcluded(`${path}/x.md`, [setting]), `${path} / ${setting}`).toBe(true);
		expect(isExcluded("Tagebucher/x.md", [one])).toBe(false);
	});

	it("is quick enough to ask for every note of a large vault", () => {
		const folders = ["Templates", "Private", "Tagebücher", "Archive/Old", "./x", "Work/Clients", "a", "b", "c", "d"];
		const paths = Array.from({ length: 50_000 }, (_, i) => `Folder ${i % 200}/Sub/${i % 5 ? "Note" : "Größe"} ${i}.md`);
		const spent = stopwatch();
		expect(paths.filter((p) => isExcluded(p, folders))).toEqual([]);
		expect(spent()).toBeLessThan(3000);
	});
});

describe("undo", () => {
	it("of a move does not go over a note that took the old place", async () => {
		const vault = new FakeVault({ "New.md": "x", "Old.md": "another note" });
		await expect(planRevert(change({ tool: "move_note", path: "New.md", before: "Old.md", after: "New.md" }), vault)).rejects.toThrow(/already exists/);
		await expect(planRevert(change({ tool: "move_note", path: "Gone.md", before: "Was.md", after: "Gone.md" }), vault)).rejects.toMatchObject({ kind: "nothing" });
	});

	it("of an edit to a note that was deleted since brings the note back as it was before the edit", async () => {
		const vault = new FakeVault({});
		const plan = await planRevert(change({}), vault);
		expect(plan).toMatchObject({ before: "", after: "old", path: "A.md" });
		expect(vault.exists("A.md")).toBe(false);
		await plan.apply();
		expect(await vault.read("A.md")).toBe("old");
	});

	it("an attachment is known by its ending, not by 'md' in its name", async () => {
		const vault = new FakeVault({});
		await expect(planRevert(change({ tool: "delete_file", path: "scan.md.pdf", before: "(attachment)", after: "" }), vault)).rejects.toThrow(/too large to keep/);
	});

	it("each kind of change is told in its own words", () => {
		const told = ["create_note", "delete_file", "move_note", "append_to_note", "add_block_ids", "undo", "replace_note", "edit_note"].map((tool) => describeChange(change({ tool })));
		expect(told).toEqual(["created A.md", "deleted A.md", "moved old to new", "appended to A.md", "added block ids to A.md", "undid a change to A.md", "rewrote A.md", "edited A.md"]);
	});

	it("the history leaves out entries that are damaged, keeps the rest, and tells who listens", () => {
		const stack = new UndoStack(3);
		const heard = vi.fn();
		const off = stack.onChange(heard);
		const good = [change({ id: 4 }), change({ id: 9 })];
		stack.load([null, 7, { ...good[0], id: "4" }, { ...good[0], path: undefined }, { ...good[0], before: undefined }, { ...good[0], after: undefined }, ...good]);
		expect(stack.list().map((c) => c.id)).toEqual([4, 9]);
		expect(heard).toHaveBeenCalledTimes(1);
		expect(stack.push(change({})).id).toBe(10);
		stack.push(change({}));
		expect(stack.list().map((c) => c.id)).toEqual([9, 10, 11]);
		stack.markUndone(11, 5);
		stack.markUndone(11, 6);
		stack.markUndone(99);
		expect(stack.byId(11)?.undone).toBe(5);
		expect(heard).toHaveBeenCalledTimes(4);
		stack.remove(99);
		expect(heard).toHaveBeenCalledTimes(4);
		stack.remove(9);
		off();
		stack.remove(10);
		expect(heard).toHaveBeenCalledTimes(5);
		expect(stack.latest()).toBeUndefined();
	});

	it("the oldest change is found when all later ones are undone; a change without a chat is not another chat's", () => {
		const stack = new UndoStack();
		stack.push(change({ chat: "a" }));
		stack.push(change({ chat: "b" }));
		stack.push(change({}));
		stack.markUndone(3);
		stack.markUndone(2);
		expect(stack.latest()?.id).toBe(1);
		expect(stack.forTurn(1, "a").map((c) => c.id)).toEqual([1]);
		expect(stack.forTurn(1, "b")).toEqual([]);
	});

	it("a saved history longer than the limit keeps the newest", () => {
		const stack = new UndoStack(2);
		stack.load([1, 2, 3].map((id) => change({ id })));
		expect(stack.list().map((c) => c.id)).toEqual([2, 3]);
	});

	it("an error says whether there was nothing to do or something in the way", () => {
		expect(new RevertError("x", "conflict")).toMatchObject({ name: "RevertError", kind: "conflict", message: "x" });
	});
});

describe("the diff and the edit", () => {
	const lines = (n: number) => Array.from({ length: n }, (_, i) => `line ${i}`).join("\n");

	it("says how many lines are not shown, before and after the change", () => {
		const text = lines(5);
		expect(computeDiff(text, text.replace("line 4", "x"), 3).lines[0].text).toBe("… 1 unchanged line …");
		const at = computeDiff(text, text.replace("line 0", "x"), 2);
		expect(at.lines.at(-1)!.text).toBe("… 2 unchanged lines …");
		expect(computeDiff(text, text.replace("line 0", "x"), 3).lines.at(-1)!.text).toBe("… 1 unchanged line …");
		expect(computeDiff(lines(9), lines(9).replace("line 8", "x"), 3).lines[0].text).toBe("… 5 unchanged lines …");
	});

	it("refuses to replace nothing", () => {
		expect(applyTextEdit("abc", "", "x")).toEqual({ ok: false, error: "old_text must not be empty" });
	});

	it("spaces at the end of a line do not matter, those at its start do", () => {
		expect(applyTextEdit("a  \n  b", "a\n  b", "x")).toMatchObject({ ok: true, content: "x" });
		expect(applyTextEdit("  a  \n  b", "a\nb", "x").ok).toBe(false);
	});
});

describe("a scheduled job works on a copy", () => {
	it("cannot delete, move or write attachments; it reads through to the vault", async () => {
		const vault = new FakeVault({ "A.md": "alpha [[B]]" });
		vault.seedFile("p.png", 10, undefined, new ArrayBuffer(3));
		const copy = new OverlayVault(vault);
		await expect(copy.trash()).rejects.toThrow(/not possible/);
		await expect(copy.rename()).rejects.toThrow(/not possible/);
		await expect(copy.createBinary()).rejects.toThrow(/cannot be written/);
		expect(copy.listAttachments().map((f) => f.path)).toEqual(["p.png"]);
		expect(copy.resolveFile("p.png")).toBe("p.png");
		expect((await copy.readBinary("p.png")).byteLength).toBe(3);
		// What the person has open or selected is no part of a job that runs at night.
		expect(copy.getActiveNotePath()).toBeNull();
		expect(copy.getSelection()).toBeNull();
		await copy.modify("A.md", "# New\n\n[[C|c]] and [[D#x]]");
		expect(copy.getMetadata("A.md")).toMatchObject({ headings: ["# New"], links: ["C", "D"] });
		expect(await vault.read("A.md")).toBe("alpha [[B]]");
	});

	it("its changes are worked out again for the notes as they are when they are reviewed", async () => {
		const queue = new PendingQueue();
		const [edit, create] = queue.add("daily", [
			{ path: "A.md", tool: "edit_note", before: "one\ntwo\nthree\nfour\nfive\nsix\n", after: "ONE\ntwo\nthree\nfour\nfive\nsix\n" },
			{ path: "N.md", tool: "create_note", before: "", after: "new" },
		]);
		const vault = new FakeVault({ "A.md": "one\ntwo\nthree\nfour\nfive\nsix\nseven\n" });
		expect(await planPending(edit, vault)).toMatchObject({ ok: true, after: "ONE\ntwo\nthree\nfour\nfive\nsix\nseven\n" });
		expect(await planPending(create, vault)).toMatchObject({ ok: true, after: "new" });
		vault.seed("N.md", "somebody was faster");
		expect(await planPending(create, vault)).toMatchObject({ ok: false });
		vault.seed("A.md", "uno\ntwo\nthree\nfour\nfive\nsix\n");
		expect(await planPending(edit, vault)).toMatchObject({ ok: false });
		vault.seed("A.md", "ONE\ntwo\nthree\nfour\nfive\nsix\n");
		expect(await planPending(edit, vault)).toMatchObject({ ok: false });
		expect(await planPending({ ...edit, path: "Gone.md" }, vault)).toMatchObject({ ok: false });
	});

	it("what is put back goes below its heading, also when that is the last line of the note or an empty line follows it", () => {
		const back = (before: string, after: string) => withLinesBack({ before, after }, ["buy milk"]);
		expect(back("# Inbox\n- buy milk", "# Inbox")).toBe("# Inbox\n- buy milk");
		expect(back("# Inbox\n\n- buy milk\n", "# Inbox\n\n")).toBe("# Inbox\n\n- buy milk\n");
		expect(back("- buy milk\n", "")).toBe("- buy milk\n");
	});

	it("a change that is in the note already is told apart from one that cannot be made: only the first counts as done", async () => {
		const change = (tool: PendingChange["tool"], before: string, after: string): PendingChange => ({ id: 1, job: "daily", time: 0, summary: "", tool, path: "A.md", before, after });
		const plan = async (c: PendingChange, now: string) => {
			const { ok, there } = (await planPending(c, new FakeVault({ "A.md": now }))) as { ok: boolean; there?: true };
			return { ok, there };
		};
		const edit = change("edit_note", "a\nb\n", "a\nb\nc\n");
		expect(await plan(edit, "a\nb\nc\n")).toEqual({ ok: false, there: true });
		expect(await plan(edit, "a\nb\n")).toEqual({ ok: true, there: undefined });
		expect(await plan(edit, "a\nchanged\n")).not.toEqual({ ok: false, there: true });
		expect(await plan(change("create_note", "", "new"), "new")).toEqual({ ok: false, there: true });
		expect(await plan(change("create_note", "", "new"), "something else")).toEqual({ ok: false, there: undefined });
	});
});

describe("the line about a tool on its card", () => {
	const call = (name: string, args: Record<string, unknown> = {}): ToolCall => ({ function: { name, arguments: args } });

	it.each(ALL_TOOLS.map((x) => x.name))("%s has a sentence and an icon of its own", (name) => {
		const said = describeCall(call(name, { path: "A.md", query: "q", pattern: "q", heading: "H", new_path: "B.md", edits: [{}] }));
		// Not just its name in other letters: that is what an unknown tool gets.
		expect(said.toLowerCase()).not.toBe(name.replace(/_/g, " "));
		expect(iconFor(name)).toBeTruthy();
		expect(describeCall({ function: { name } } as never).length).toBeGreaterThan(3);
	});

	it.each([
		["search_notes", "No notes matched.", "no results"],
		["search_notes", "3 notes, best first", "3 results"],
		["search_notes", '[{"path":"a"}]', "1 result"],
		["search_passages", "1 passage found", "1 passage"],
		["search_passages", "No passages matched", "no results"],
		["list_notes", "12 notes:", "12 notes"],
		["list_files", "1 file:", "1 file"],
		["list_files", "No attachments matched those filters.", "none"],
		["read_note", "length: 4200 characters", "4k chars"],
		["read_note", "(unchanged since you read it)", "unchanged"],
		["find_in_note", "1 match", "1 match"],
		["find_in_note", "2 matches", "2 matches"],
		["find_in_note", "nothing", "no match"],
		["grep_vault", "1 matching line in 1 note", "1 line in 1 note"],
		["grep_vault", "9 matching lines in 4 notes", "9 lines in 4 notes"],
		["grep_vault", "No line matches", "no match"],
		// A remark on the pattern stands before the count.
		["grep_vault", "(No line contains that text literally; it looks like a regular expression, so it was searched as one.)\n2 matching lines in 2 notes:\nA.md:1: alpha", "2 lines in 2 notes"],
		["find_in_note", "(The pattern is not a valid regular expression.)\n1 match in A.md", "1 match"],
		["list_sections", "1 section", "1 section"],
		["list_sections", "No sections", "none"],
		["list_lectures", "2 lectures", "2 lectures"],
		["lecture_transcript", "[0:01] a\n[1:02:03] b", "2 paragraphs"],
		["lecture_transcript", "x has no transcript.", "no match"],
	])("%s: %j is shown as %j", (name, result, shown) => {
		expect(describeResult(call(name), result)).toBe(shown);
	});
});

describe("tools at their edges", () => {
	const tool = (name: string) => ALL_TOOLS.find((x) => x.name === name)!;
	const context = (vault: FakeVault, over: Partial<ToolContext> = {}): ToolContext => ({ vault, search: (q, limit) => keywordSearch(vault, q, limit), approve: async () => "approve", maxResultChars: 4000, configDir: ".obsidian", ...over });

	it("a pattern that is no regular expression is looked for as text, and the model is told", async () => {
		const vault = new FakeVault({ "A.md": "see f(x and more\n", "B.md": "nothing\n" });
		const out = await tool("grep_vault").execute({ pattern: "f(x", regex: true }, context(vault));
		expect(out).toContain("not a valid regular expression");
		expect(out).toContain("see f(x and more");
	});

	it("a note that cannot be read ends no search, and is named as not searched", async () => {
		const vault = new FakeVault({ "A.md": "# One\nalpha\n", "Gantry.md": "# Two\nalpha\n", "C.md": "# Three\nbeta\n" });
		const read = vault.read.bind(vault);
		vault.read = async (path) => {
			if (path === "Gantry.md") throw new Error("EBUSY: resource busy or locked");
			return read(path);
		};
		const REMARK = "(One note could not be read and was not searched: Gantry.md.)";
		const found = await tool("grep_vault").execute({ pattern: "alpha" }, context(vault));
		expect(found).toContain(`${REMARK}\n1 matching line in 1 note`);
		expect(describeResult({ function: { name: "grep_vault", arguments: {} } } as ToolCall, found)).toBe("1 line in 1 note");
		expect(await tool("grep_vault").execute({ pattern: "gamma" }, context(vault))).toContain(REMARK);
		const sections = await tool("list_sections").execute({ containing: ["alpha"] }, context(vault));
		expect(sections).toMatch(/^1 section /);
		expect(sections).toContain(REMARK);
		expect(await tool("list_sections").execute({ heading: "Nothing" }, context(vault))).toContain(REMARK);
		// By words: the others are found, and this one by its name.
		expect((await keywordSearch(vault, "alpha", 5)).map((h) => h.path)).toEqual(["A.md"]);
		expect((await keywordSearch(vault, "gantry", 5)).map((h) => h.path)).toEqual(["Gantry.md"]);
	});

	it("one match longer than all the room is cut, not left out", async () => {
		const vault = new FakeVault({ "A.md": `before\nneedle ${"long ".repeat(900)}\nafter\n` });
		const out = await tool("grep_vault").execute({ pattern: "needle", context_lines: 1 }, context(vault, { maxResultChars: 1000 }));
		expect(out).toContain("needle");
		expect(out.length).toBeLessThanOrEqual(1200);
	});

	it("a list sent as text is read as a list, with either kind of quotes and with an apostrophe in it", async () => {
		const vault = new FakeVault({ "A.md": "## Log\n\ndon't stop here\n\n## Other\n\nx\n" });
		for (const containing of ["['stop']", '["stop"]', "['don't stop', 'nowhere at all']"]) expect(await tool("list_sections").execute({ containing }, context(vault)), containing).toContain("Log");
	});

	it("notes are listed in the order that was asked for", async () => {
		const vault = new FakeVault({});
		vault.seed("Z/a.md", "x", 3000);
		vault.seed("A/c.md", "x", 1000);
		vault.seed("M/b.md", "x", 2000);
		const order = async (sort?: string) => (await tool("list_notes").execute({ sort }, context(vault))).match(/[ZAM]\/[abc]\.md/g);
		expect(await order("path")).toEqual(["A/c.md", "M/b.md", "Z/a.md"]);
		expect(await order("name")).toEqual(["Z/a.md", "M/b.md", "A/c.md"]);
		expect(await order("created")).toEqual(["Z/a.md", "M/b.md", "A/c.md"]);
		expect(await order()).toEqual(["Z/a.md", "M/b.md", "A/c.md"]);
	});

	it("of several edits, those that lack something are named and the others are made", async () => {
		const vault = new FakeVault({ "A.md": "one two\n" });
		const out = await tool("edit_notes").execute({ edits: [{ old_text: "x", new_text: "y" }, { path: "A.md", new_text: "y" }, null, { path: "A.md", old_text: "two", new_text: "2" }] }, context(vault));
		expect(out).toContain("#1: missing path");
		expect(out).toContain("#2 A.md: give old_text or line_contains");
		expect(await vault.read("A.md")).toBe("one 2\n");
	});

	it("an attachment that cannot be read is still deleted after approval, without a copy for undo", async () => {
		const vault = new FakeVault({});
		vault.seedFile("a.png", 5);
		vault.readBinary = () => Promise.reject(new Error("locked"));
		const recorded: unknown[] = [];
		await tool("delete_file").execute({ path: "a.png" }, context(vault, { recordChange: (c) => void recorded.push(c) }));
		expect(vault.trashed).toEqual(["a.png"]);
		expect(recorded).toMatchObject([{ path: "a.png", binary: undefined }]);
	});
});

describe("the agent, when something around it fails", () => {
	const setup = (turns: Scripted[], vault: FakeVault, over: Partial<ConstructorParameters<typeof Agent>[0]> = {}, cfg: Partial<AgentConfig> = {}) => {
		const ollama = new FakeOllama(turns);
		const agent = new Agent({
			client: ollama.asClient(),
			vault,
			tools: ALL_TOOLS,
			search: (q, l) => keywordSearch(vault, q, l),
			approve: async () => "approve",
			getConfig: () => ({ model: "m", numCtx: 32768, temperature: 0, think: undefined, keepAlive: "1m", maxIterations: 4, maxToolResultChars: 4000, autoApprove: false, autoContinue: false, extraSystemPrompt: "", ...cfg }),
			...over,
		});
		return { agent, ollama };
	};
	const broken = () => Promise.reject(new Error("cannot be read"));

	it("a conventions note or daily note that cannot be read does not stop the answer or the warm-up", async () => {
		const { agent, ollama } = setup([{ content: "" }, { content: "Hi." }], new FakeVault({ "A.md": "x" }), { readConventions: broken, dailyNote: broken as never });
		await agent.warm();
		const conv = newConversation();
		await agent.run(conv, "Hello?", {});
		expect(conv.messages.at(-1)?.content).toBe("Hi.");
		expect(ollama.requests).toHaveLength(2);
	});

	it("a note that is gone by the end of the turn is only not cited", async () => {
		const vault = new FakeVault({ "A.md": "The gantry moves pieces with an electromagnet.\n" });
		const real = vault.read.bind(vault);
		let reads = 0;
		vault.read = (p) => (++reads > 1 ? broken() : real(p));
		const { agent } = setup([{ tool: "read_note", args: { path: "A.md" } }, { content: 'It says "The gantry moves pieces with an electromagnet" [[A]].' }], vault, {}, { citations: "blocks" } as Partial<AgentConfig>);
		const conv = newConversation();
		await agent.run(conv, "What does A say about the gantry?", {});
		expect(conv.messages.at(-1)?.content).toContain("electromagnet");
	});

	it("a list under a question is part of the question: 'do' lines in it order nothing", () => {
		expect(asksForChange("Which of these did I already do?\n- add a link to the plan\n- delete the old note")).toBe(false);
		expect(asksForChange("Please do these:\n- add a link to the plan\n- delete the old note")).toBe(true);
	});
});

describe("a stream of server-sent events", () => {
	const read = async (text: string, signal?: AbortSignal) => {
		const out: unknown[] = [];
		for await (const o of sse(new Response(text).body!, signal)) out.push(o);
		return out;
	};
	it("comments, other fields, a missing end and what comes after [DONE]", async () => {
		expect(await read(': ping\nevent: x\ndata: {"a":1}\n\ndata:\ndata: {"b":2}')).toEqual([{ a: 1 }, { b: 2 }]);
		expect(await read('data: {"a":1}\n\ndata: [DONE]\n\ndata: {"c":3}\n')).toEqual([{ a: 1 }]);
		expect(await read("data: [DONE]")).toEqual([]);
		await expect(read('data: {"a":1}\n', AbortSignal.abort())).rejects.toMatchObject({ name: "AbortError" });
	});
});

describe("reading pictures", () => {
	const reader = (over: Partial<ConstructorParameters<typeof ImageReader>[0]> & { chat?: () => Promise<unknown> } = {}) =>
		new ImageReader({ client: { showCapabilities: async () => ["vision"], chat: over.chat ?? (async () => ({ message: { role: "assistant", content: "a cat" } })) } as never, getVisionModel: () => "v", getChatModel: () => "c", keepAlive: () => "5m", readBinary: async (p) => new TextEncoder().encode(p).buffer as ArrayBuffer, load: async () => null, save: async () => {}, ...over });

	it("says what is wrong: the kind of file, a model that cannot see, an empty answer, no way to draw a PDF", async () => {
		await expect(reader().describe("a.gif")).rejects.toThrow(/Cannot read \.gif/);
		await expect(reader().describe("a.pdf")).rejects.toThrow(/PDF pages is not available/);
		await expect(reader({ chat: async () => ({ message: { role: "assistant", content: "  " } }) }).describe("a.png")).rejects.toThrow("v returned nothing for this image.");
		await expect(reader({ chat: () => Promise.reject(new OllamaError("this model does not support images")) }).describe("a.png")).rejects.toThrow(/v cannot read images/);
		await expect(reader({ chat: () => Promise.reject(new OllamaError("out of memory")) }).describe("a.png")).rejects.toThrow("out of memory");
	});

	it("a cache that cannot be read starts empty; a full one drops the oldest", async () => {
		expect(await reader({ load: () => Promise.reject(new Error("x")) }).describe("a.png")).toBe("a cat");
		const entries = Object.fromEntries(Array.from({ length: 2000 }, (_, i) => [`k${i}`, { text: "x", time: i + 1 }]));
		let saved: { entries: Record<string, unknown> } | null = null;
		await reader({ load: async () => ({ version: 1, entries }), save: async (d) => void (saved = d) }).describe("new.png");
		expect(Object.keys(saved!.entries)).toHaveLength(2000);
		expect(saved!.entries).not.toHaveProperty("k0");
		expect(saved!.entries).toHaveProperty("k1");
	});
});
