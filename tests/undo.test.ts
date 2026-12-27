import { describe, expect, it } from "vitest";
import { Agent, newConversation, type AgentConfig } from "../src/agent";
import { attachMentions } from "../src/mentions";
import { keywordSearch } from "../src/search";
import { ALL_TOOLS } from "../src/tools";
import { RevertError, UndoStack, carryOnto, describeChange, planRevert, reverseOnto, stillApplied } from "../src/undo";
import type { ChangeRecord } from "../src/types";
import { FakeOllama, FakeVault } from "./fakes";

const config: AgentConfig = {
	model: "fake",
	numCtx: 8192,
	temperature: 0,
	keepAlive: "1m",
	maxIterations: 6,
	maxToolResultChars: 4000,
	autoApprove: true,
	autoContinue: false,
	extraSystemPrompt: "",
};

function change(partial: Partial<ChangeRecord> & Pick<ChangeRecord, "tool" | "path">): ChangeRecord {
	return { id: 1, before: "", after: "", time: 0, turn: 0, ...partial };
}

describe("a note that was renamed or moved since", () => {
	it("keeps its changes, but for what says itself where something was", () => {
		const stack = new UndoStack();
		let told = 0;
		stack.onChange(() => void told++);
		const push = (tool: string, path: string, more: Partial<ChangeRecord> = {}) => stack.push({ tool, path, before: "1", after: "2", time: 0, turn: 1, ...more });
		push("edit_note", "A.md");
		push("delete_file", "A.md");
		push("move_note", "A.md", { before: "A.md", after: "B.md" });
		push("create_note", "C.md");
		told = 0;
		stack.renamed("A.md", "Old/A.md");
		stack.renamed("Nothing.md", "Of/it.md");
		expect(stack.list().map((c) => c.path)).toEqual(["Old/A.md", "A.md", "A.md", "C.md"]);
		// (What is told is saved.)
		expect(told).toBe(1);
	});
});

describe("stillApplied", () => {
	it("returns one run's own records newest first, whatever turn number they or other turns carry", () => {
		const stack = new UndoStack();
		// After the history is compacted, successive turns are recorded under the same number.
		stack.push({ tool: "edit_note", path: "Old.md", before: "1", after: "2", time: 0, turn: 8, chat: "c" });
		const made = [
			stack.push({ tool: "edit_note", path: "X.md", before: "1", after: "2", time: 1, turn: 8, chat: "c" }),
			stack.push({ tool: "edit_note", path: "Y.md", before: "1", after: "2", time: 1, turn: 8, chat: "c" }),
		];
		expect(stack.forTurn(8, "c").map((c) => c.path)).toEqual(["Y.md", "X.md", "Old.md"]);
		expect(stillApplied(made).map((c) => c.path)).toEqual(["Y.md", "X.md"]);
	});

	it("undoes the undos only when nothing else of the message is left", () => {
		const stack = new UndoStack();
		const base = { before: "1", after: "2", time: 1, turn: 4, chat: "c" };
		const made = [stack.push({ ...base, tool: "create_note", path: "X.md" }), stack.push({ ...base, tool: "edit_note", path: "Y.md" })];
		for (const [i, left] of [[0, ["Y.md"]], [1, ["Y.md", "X.md"]]] as const) {
			stack.markUndone(made[i].id);
			stack.push({ ...base, tool: i ? "undo" : "delete_file", path: made[i].path, undoes: made[i].id });
			expect(stack.forTurn(4, "c").map((c) => c.path)).toEqual(left);
		}
	});

	it("counts a change that was undone and made again as one that was made", () => {
		const stack = new UndoStack();
		const base = { before: "1", after: "2", time: 1, turn: 4, chat: "c" };
		stack.push({ ...base, tool: "edit_note", path: "X.md" });
		let last = stack.push({ ...base, tool: "edit_note", path: "Y.md" });
		for (const left of [["X.md"], ["Y.md", "X.md"], ["X.md"], ["Y.md", "X.md"]]) {
			stack.markUndone(last.id);
			last = stack.push({ ...base, tool: "undo", path: "Y.md", undoes: last.id });
			expect(stack.forTurn(4, "c").map((c) => c.path)).toEqual(left);
		}
		// A damaged file: one that says it undoes itself ends the search.
		stack.load([{ ...base, tool: "undo", path: "X.md", id: 3, undoes: 3 }, { ...base, tool: "undo", path: "Y.md", id: 4, undoes: 9 }]);
		expect(stack.forTurn(4, "c")).toHaveLength(2);
	});

	it("gives no number twice when the list before is lost: a button in an old chat finds nothing then", () => {
		const change = { tool: "edit_note", path: "X.md", before: "1", after: "2", time: 1, turn: 1 };
		for (const lost of [null, [], [{ no: "change" }]]) {
			const stack = new UndoStack();
			stack.load(lost);
			expect(stack.push(change).id).toBeGreaterThan(1e12);
		}
		const stack = new UndoStack();
		stack.load([{ ...change, id: 7 }]);
		expect(stack.push(change).id).toBe(8);
	});

	it("skips a change undone from its card, and never includes the undo's own record", () => {
		const stack = new UndoStack();
		const made = [
			stack.push({ tool: "edit_note", path: "X.md", before: "1", after: "2", time: 1, turn: 4, chat: "c" }),
			stack.push({ tool: "edit_note", path: "Y.md", before: "1", after: "2", time: 1, turn: 4, chat: "c" }),
		];
		// What undoing X does: mark it undone and record the undo under the same turn and chat.
		stack.markUndone(made[0].id);
		stack.push({ tool: "undo", path: "X.md", before: "2", after: "1", time: 2, turn: 4, chat: "c" });
		expect(stack.forTurn(4, "c").map((c) => c.path)).toEqual(["Y.md"]);
		expect(stillApplied(made).map((c) => c.path)).toEqual(["Y.md"]);
	});
});

describe("the size of the change history", () => {
	const big = (stack: UndoStack, path: string, chars: number) => stack.push({ tool: "edit_note", path, before: "b".repeat(chars / 2), after: "a".repeat(chars / 2), time: 0, turn: 1 });
	const paths = (stack: UndoStack) => stack.list().map((c) => c.path);

	it("the oldest changes go, each as a whole, when all of them come to more than the limit", () => {
		const stack = new UndoStack(300, 1000);
		for (const path of ["A.md", "B.md", "C.md"]) big(stack, path, 300);
		expect(paths(stack)).toEqual(["A.md", "B.md", "C.md"]);
		big(stack, "D.md", 100);
		expect(paths(stack)).toEqual(["A.md", "B.md", "C.md", "D.md"]);
		big(stack, "E.md", 2);
		expect(paths(stack)).toEqual(["B.md", "C.md", "D.md", "E.md"]);
		expect(stack.list().map((c) => c.before.length + c.after.length)).toEqual([300, 300, 100, 2]);
	});

	it("the newest stays however large it is, and can be undone", () => {
		const stack = new UndoStack(300, 1000);
		big(stack, "A.md", 10);
		const huge = big(stack, "Transcript.md", 5000);
		expect([paths(stack), stack.latest()]).toEqual([["Transcript.md"], huge]);
		big(stack, "B.md", 10);
		expect(paths(stack)).toEqual(["B.md"]);
	});

	it("a history an older version let grow is cut when it is read, and ids go on after it", () => {
		const old = new UndoStack(300, 1_000_000);
		for (const path of ["A.md", "B.md", "C.md"]) big(old, path, 600);
		const stack = new UndoStack(300, 1000);
		stack.load(JSON.parse(JSON.stringify(old.toJSON())));
		expect(paths(stack)).toEqual(["C.md"]);
		expect(big(stack, "D.md", 10).id).toBe(4);
	});

	it("is about 20 million characters, which 300 changes of ordinary notes never reach", () => {
		const stack = new UndoStack();
		for (let i = 0; i < 300; i++) big(stack, `${i}.md`, 60_000);
		expect(stack.size).toBe(300);
		for (let i = 0; i < 5; i++) big(stack, `Transcript ${i}.md`, 8_000_000);
		expect(paths(stack)).toEqual(["Transcript 3.md", "Transcript 4.md"]);
	});
});

describe("nextTurn", () => {
	const push = (stack: UndoStack, turn: number, chat?: string) => stack.push({ tool: "edit_note", path: "A.md", before: "1", after: "2", time: 0, turn, chat });

	it("is the length of the conversation while that grows, and larger than every number of the chat when it does not", () => {
		const stack = new UndoStack();
		expect(stack.nextTurn("c", 0)).toBe(0);
		expect(stack.nextTurn("c", 4)).toBe(4);
		push(stack, 4, "c");
		expect(stack.nextTurn("c", 2)).toBe(5);
		// Given out, though nothing was changed under it yet: a reply that is still being written may.
		expect(stack.nextTurn("c", 2)).toBe(6);
		expect(stack.nextTurn("c", 30)).toBe(30);
	});

	it("goes by the saved history after a restart, each chat for itself", () => {
		const before = new UndoStack();
		push(before, 9, "c");
		push(before, 40, "d");
		push(before, 3);
		const stack = new UndoStack();
		stack.load(JSON.parse(JSON.stringify([...before.toJSON(), { id: 8, tool: "edit_note", path: "Old.md", before: "", after: "", chat: "c" }])));
		expect([stack.nextTurn("c", 2), stack.nextTurn("d", 2), stack.nextTurn(undefined, 0), stack.nextTurn("new", 2)]).toEqual([10, 41, 4, 2]);
	});

	it("every message of a chat that is cut to fit the window has one of its own, so the last one alone is taken back", async () => {
		const vault = new FakeVault({ "Log.md": "Log\n", ...Object.fromEntries([1, 2, 3, 4, 5, 6].map((n) => [`Chapter ${n}.md`, `# Chapter ${n}\n\n${"Some sentence of the chapter. ".repeat(260)}`])) });
		const undo = new UndoStack();
		const ollama = new FakeOllama([1, 2, 3, 4, 5, 6].flatMap((n) => [{ tool: "append_to_note", args: { path: "Log.md", content: `Line ${n}` } }, { content: "Added." }]));
		const agent = new Agent({ client: ollama.asClient(), vault, tools: ALL_TOOLS, search: (q, l) => keywordSearch(vault, q, l), approve: async () => "approve", getConfig: () => ({ ...config, numCtx: 16384 }), undo });
		const conv = newConversation();
		const lengths: number[] = [];
		for (const n of [1, 2, 3, 4, 5, 6]) {
			await agent.run(conv, (await attachMentions(`Add line ${n} about [[Chapter ${n}]] to the log`, vault, 24_000)).message, {});
			lengths.push(conv.messages.length);
		}
		// The conversation was cut, so its length says nothing about the order of the messages.
		expect(new Set(lengths).size).toBeLessThan(6);
		const turns = undo.list().map((c) => c.turn);
		expect(turns).toHaveLength(6);
		expect([...turns].sort((a, b) => a - b)).toEqual(turns);
		expect(new Set(turns).size).toBe(6);
		expect(undo.forTurn(turns[5], conv.id).map((c) => c.after.trim().split("\n").at(-1))).toEqual(["Line 6"]);
	});
});

describe("UndoStack", () => {
	it("records, lists by turn newest first, and removes", () => {
		const stack = new UndoStack();
		const events: number[] = [];
		stack.onChange(() => events.push(stack.size));
		const a = stack.push({ tool: "edit_note", path: "A.md", before: "1", after: "2", time: 0, turn: 3 });
		const b = stack.push({ tool: "edit_note", path: "B.md", before: "1", after: "2", time: 0, turn: 3 });
		stack.push({ tool: "edit_note", path: "C.md", before: "1", after: "2", time: 0, turn: 5 });
		expect(stack.forTurn(3).map((c) => c.path)).toEqual(["B.md", "A.md"]);
		expect(stack.latest()?.path).toBe("C.md");
		stack.remove(b.id);
		expect(stack.byId(b.id)).toBeUndefined();
		expect(stack.byId(a.id)?.path).toBe("A.md");
		expect(events).toEqual([1, 2, 3, 2]);
	});
});

describe("planRevert", () => {
	it("restores an edited note to its previous content", async () => {
		const vault = new FakeVault({ "A.md": "new text" });
		const plan = await planRevert(change({ tool: "edit_note", path: "A.md", before: "old text", after: "new text" }), vault);
		expect(plan).toMatchObject({ path: "A.md", before: "new text", after: "old text" });
		expect(plan.summary).toBe("Undo: edited A.md");
		await plan.apply();
		expect(await vault.read("A.md")).toBe("old text");
	});

	it("deletes a note the agent created, and recreates a deleted note", async () => {
		const vault = new FakeVault({ "New.md": "hello" });
		const created = await planRevert(change({ tool: "create_note", path: "New.md", after: "hello" }), vault);
		expect(created.after).toBe("");
		await created.apply();
		expect(vault.exists("New.md")).toBe(false);

		const restore = await planRevert(change({ tool: "delete_file", path: "Gone.md", before: "was here" }), vault);
		expect(restore.before).toBe("");
		await restore.apply();
		expect(await vault.read("Gone.md")).toBe("was here");
	});

	it("restores a deleted attachment from the kept bytes", async () => {
		const vault = new FakeVault();
		const bytes = new Uint8Array([1, 2, 3]).buffer;
		const plan = await planRevert(change({ tool: "delete_file", path: "rec.webm", before: "(attachment)", binary: bytes }), vault);
		await plan.apply();
		expect(vault.listAttachments().map((f) => f.path)).toEqual(["rec.webm"]);
		expect(new Uint8Array(await vault.readBinary("rec.webm"))).toEqual(new Uint8Array([1, 2, 3]));
		await expect(planRevert(change({ tool: "delete_file", path: "big.webm", before: "(attachment)" }), vault)).rejects.toThrow(/too large/);
	});

	it("refuses when there is nothing left to undo", async () => {
		const vault = new FakeVault({ "A.md": "old" });
		await expect(planRevert(change({ tool: "edit_note", path: "A.md", before: "old", after: "new" }), vault)).rejects.toThrow(/already/);
		await expect(planRevert(change({ tool: "create_note", path: "Missing.md" }), vault)).rejects.toThrow(/no longer exists/);
		await expect(planRevert(change({ tool: "delete_file", path: "A.md", before: "x" }), vault)).rejects.toThrow(/already exists/);
	});

	it("describes changes", () => {
		expect(describeChange(change({ tool: "append_to_note", path: "A.md" }))).toBe("appended to A.md");
		expect(describeChange(change({ tool: "replace_note", path: "A.md" }))).toBe("rewrote A.md");
		expect(describeChange(change({ tool: "delete_file", path: "A.md" }))).toBe("deleted A.md");
	});
});

describe("agent records approved writes", () => {
	it("pushes one record per write with the turn and reports it to the UI", async () => {
		const vault = new FakeVault({ "Ideas/Sensors.md": "Hall sensors are cheap." });
		const undo = new UndoStack();
		const ollama = new FakeOllama([
			{ tool: "edit_note", args: { path: "Ideas/Sensors", old_text: "cheap", new_text: "pricey" } },
			{ content: "ok" },
			{ tool: "create_note", args: { path: "Out", content: "x" } },
			{ content: "done" },
		]);
		const agent = new Agent({
			client: ollama.asClient(),
			vault,
			tools: ALL_TOOLS,
			search: (q, l) => keywordSearch(vault, q, l),
			approve: async () => "approve",
			getConfig: () => config,
			undo,
		});
		const seen: string[] = [];
		const conv = newConversation();
		await agent.run(conv, "first", {});
		await agent.run(conv, "second", { onChange: (c, call) => seen.push(`${call.function.name}:${c.path}`) });
		// The turn id is the index of the user message that started the run.
		expect(undo.list().map((c) => [c.tool, c.path, c.turn])).toEqual([
			["edit_note", "Ideas/Sensors.md", 0],
			["create_note", "Out.md", 4],
		]);
		expect(seen).toEqual(["create_note:Out.md"]);
		expect(undo.list()[0].before).toBe("Hall sensors are cheap.");
	});
});

describe("planRevert for moves", () => {
	it("moves the file back", async () => {
		const vault = new FakeVault({ "Archive/A.md": "a" });
		const plan = await planRevert(change({ tool: "move_note", path: "Archive/A.md", before: "Projects/A.md", after: "Archive/A.md" }), vault);
		expect(plan.summary).toBe("Undo: move Archive/A.md back to Projects/A.md");
		await plan.apply();
		expect(vault.exists("Projects/A.md")).toBe(true);
		expect(vault.exists("Archive/A.md")).toBe(false);
		await expect(planRevert(change({ tool: "move_note", path: "Archive/A.md", before: "Projects/A.md", after: "Archive/A.md" }), vault)).rejects.toThrow(/no longer there/);
	});
});

describe("change history", () => {
	it("keeps undone changes marked, skips them for latest/forTurn, filters by chat and caps its size", () => {
		const stack = new UndoStack(3);
		const a = stack.push({ tool: "edit_note", path: "A.md", before: "1", after: "2", time: 0, turn: 1, chat: "c1" });
		stack.push({ tool: "edit_note", path: "B.md", before: "1", after: "2", time: 0, turn: 1, chat: "c2" });
		const c = stack.push({ tool: "edit_note", path: "C.md", before: "1", after: "2", time: 0, turn: 1, chat: "c1" });
		expect(stack.forTurn(1, "c1").map((x) => x.path)).toEqual(["C.md", "A.md"]);
		stack.markUndone(c.id, 99);
		expect(stack.latest()?.path).toBe("B.md");
		expect(stack.byId(c.id)?.undone).toBe(99);
		expect(stack.forTurn(1, "c1").map((x) => x.path)).toEqual(["A.md"]);
		stack.push({ tool: "edit_note", path: "D.md", before: "", after: "", time: 0, turn: 2 });
		expect(stack.list().map((x) => x.path)).toEqual(["B.md", "C.md", "D.md"]);
		expect(stack.byId(a.id)).toBeUndefined();
	});

	it("round-trips through JSON without attachment bytes, and continues the ids", () => {
		const stack = new UndoStack();
		stack.push({ tool: "delete_file", path: "rec.webm", before: "(attachment)", after: "", binary: new ArrayBuffer(4), time: 5, turn: 0 });
		stack.push({ tool: "edit_note", path: "A.md", before: "1", after: "2", time: 6, turn: 0, summary: "Edit A" });
		const saved = JSON.parse(JSON.stringify(stack.toJSON())) as unknown;
		const loaded = new UndoStack();
		loaded.load(saved);
		loaded.load("garbage");
		expect(loaded.list().map((c) => [c.id, c.path, c.binary, c.summary])).toEqual([
			[1, "rec.webm", undefined, undefined],
			[2, "A.md", undefined, "Edit A"],
		]);
		expect(loaded.push({ tool: "edit_note", path: "B.md", before: "", after: "", time: 0, turn: 0 }).id).toBe(3);
	});
});

describe("reverseOnto / carryOnto", () => {
	const before = "# Note\n\nalpha\nbeta\ngamma\n\n## Later\none\ntwo\n";
	const after = "# Note\n\nalpha\nBETA\ngamma\n\n## Later\none\ntwo\n";

	it("restores directly when nothing changed since", () => {
		expect(reverseOnto(after, before, after)).toBe(before);
		expect(carryOnto(before, before, after)).toBe(after);
	});

	it("keeps later edits elsewhere in the note", () => {
		const current = after.replace("two\n", "two\nthree\n");
		expect(reverseOnto(current, before, after)).toBe(before.replace("two\n", "two\nthree\n"));
	});

	it("refuses when later edits overlap the change", () => {
		expect(reverseOnto(after.replace("BETA", "BETA!"), before, after)).toBeNull();
	});
});

describe("planRevert conflicts", () => {
	it("a new note that was written to while the dialog was open is not deleted", async () => {
		const vault = new FakeVault({ "New.md": "hello" });
		const plan = await planRevert(change({ tool: "create_note", path: "New.md", after: "hello" }), vault);
		await vault.modify("New.md", "hello\n\nand what I added");
		await expect(plan.apply()).rejects.toMatchObject({ kind: "conflict" });
		expect(await vault.read("New.md")).toBe("hello\n\nand what I added");
		await (await planRevert(change({ tool: "create_note", path: "New.md", after: "hello\n\nand what I added" }), vault)).apply();
		expect(vault.exists("New.md")).toBe(false);
	});

	it("undoes only the change in a note edited since, and refuses overlaps", async () => {
		const vault = new FakeVault({ "A.md": "a\nB\nc\nd\ne\nf\nextra\n" });
		const plan = await planRevert(change({ tool: "edit_note", path: "A.md", before: "a\nb\nc\nd\ne\nf\n", after: "a\nB\nc\nd\ne\nf\n" }), vault);
		expect(plan.after).toBe("a\nb\nc\nd\ne\nf\nextra\n");
		expect(plan.summary).toMatch(/later edits kept/);
		await plan.apply();
		expect(await vault.read("A.md")).toBe("a\nb\nc\nd\ne\nf\nextra\n");

		await vault.modify("A.md", "a\nX\nc\n");
		await expect(planRevert(change({ tool: "edit_note", path: "A.md", before: "a\nb\nc\n", after: "a\nB\nc\n" }), vault)).rejects.toMatchObject({ kind: "conflict" });
	});

	it("will not delete a created note that was written to since", async () => {
		const vault = new FakeVault({ "New.md": "hello\nmy own words" });
		await expect(planRevert(change({ tool: "create_note", path: "New.md", after: "hello" }), vault)).rejects.toMatchObject({ kind: "conflict" });
		await expect(planRevert(change({ tool: "create_note", path: "Gone.md", after: "x" }), vault)).rejects.toBeInstanceOf(RevertError);
	});

	it("refuses to apply when the note changed while the diff was open", async () => {
		const vault = new FakeVault({ "A.md": "new" });
		const plan = await planRevert(change({ tool: "edit_note", path: "A.md", before: "old", after: "new" }), vault);
		await vault.modify("A.md", "newer");
		await expect(plan.apply()).rejects.toThrow(/changed while/);
	});
});
