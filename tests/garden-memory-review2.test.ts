import { afterEach, describe, expect, it, vi } from "vitest";
import { ApprovalModal } from "../src/approval-modal";
import {
	MOVED_BACK,
	applyMemory,
	brokenKey,
	copyKey,
	describeMemory,
	emptyMemory,
	forgetMessage,
	learnAndApply,
	learnFromRefusal,
	learnRename,
	mentionKey,
	noteShown,
	parseMemory,
	recordButton,
	recordDecision,
	repointKey,
	sectionOrder,
	unlearnRename,
	type Finding,
	type LinkSource,
} from "../src/garden-memory";
import { CHAT_CAP, GARDEN_SECTIONS, capReport, planCopyRemoval, type DuplicatePair, type GardenFix, type GardenReport } from "../src/gardener";
import LocalVaultAgentPlugin from "../src/main";
import { UndoStack } from "../src/undo";
import type { AgentView } from "../src/view";
import { FakeVault } from "./fakes";

/**
 * The defects a second review found in the learning of /garden before it was released, one group
 * each: what the user did, and what the next report must (not) do with it.
 */

const body = "Some text that is long enough not to be a stub at all, with several more words in it. ";

function report(over: Partial<GardenReport> = {}): GardenReport {
	return { generated: "2026-12-04", notes: 10, broken: [], orphans: [], mentions: [], stubs: [], inboxes: [], duplicates: [], ...over };
}

/** A vault in which no link resolves: nothing is learned from it, only the report is ordered and cut. */
const noLinks: LinkSource = { getMetadata: () => ({ links: [] }), resolve: () => null, resolveFile: () => null };

const repointFinding = (path: string, from: string, to: string): Finding => ({ key: repointKey({ path, target: from }, to), label: `${path}: ${from} → ${to}`, section: "broken", note: path, from, to });

describe("findings left alone three times stay last when the list is longer than a report carries", () => {
	const mentions = Array.from({ length: 65 }, (_, i) => ({ path: `Notes/m${String(i + 1).padStart(2, "0")}.md`, target: "Data.md", count: 1 }));
	const run = (mem: ReturnType<typeof emptyMemory>) => learnAndApply(mem, report({ mentions }), noLinks, "2026-12-04", CHAT_CAP, GARDEN_SECTIONS, capReport);

	it("keeps their counts while they are behind the cut, so the next findings are reached", () => {
		const mem = emptyMemory();
		for (let i = 0; i < 3; i++) expect(run(mem).report.mentions[0]?.path).toBe("Notes/m01.md");
		// Report 4: the first fifteen go to the end of 65, behind the cut at 50.
		const fourth = run(mem);
		expect(fourth.report.mentions).toHaveLength(50);
		expect(fourth.report.mentions[0]?.path).toBe("Notes/m16.md");
		expect(fourth.report.mentions.some((m) => m.path === "Notes/m01.md")).toBe(false);
		for (const m of mentions.slice(0, 15)) expect(mem.seen[mentionKey(m)]).toBe(3);
		// Report 5 as it was: the fifteen came back to the top with a count of 0.
		expect(run(mem).report.mentions[0]?.path).toBe("Notes/m16.md");
		expect(run(mem).report.mentions[0]?.path).toBe("Notes/m16.md");
		// m16 to m30 were listed three times now: the third group is reached.
		expect(run(mem).report.mentions[0]?.path).toBe("Notes/m31.md");
	});

	it("a finding that is really gone is still forgotten", () => {
		const mem = emptyMemory();
		for (let i = 0; i < 3; i++) run(mem);
		learnAndApply(mem, report({ mentions: mentions.slice(1) }), noLinks, "2026-12-04", CHAT_CAP, GARDEN_SECTIONS, capReport);
		expect(mem.seen[mentionKey(mentions[0]!)]).toBeUndefined();
		expect(mem.seen[mentionKey(mentions[1]!)]).toBe(3);
	});

	it("the report says that findings were moved to the end, and only when some were", () => {
		const mem = emptyMemory();
		const moved = "Broken links, mentions and duplicates listed in 3 reports without being acted on come after the others in their list (broken links with a new home stay ahead of those without).";
		expect(MOVED_BACK).toBe(moved);
		for (let i = 0; i < 3; i++) expect(run(mem).said).not.toContain(moved);
		expect(run(mem).said).toContain(moved);
		// One finding listed three times and nothing else: there is no order to speak of.
		const one = emptyMemory();
		for (let i = 0; i < 5; i++) expect(learnAndApply(one, report({ mentions: mentions.slice(0, 1) }), noLinks, "d", CHAT_CAP, GARDEN_SECTIONS, capReport).said).toEqual([]);
	});

	it("does not say so for a broken link seen three times that is still first, ahead of a link without a new home", () => {
		const old = { path: "A.md", target: "Old/x", suggestion: "New/x.md" };
		const fresh = { path: "B.md", target: "Gone" };
		const freshWithHome = { path: "C.md", target: "Old/y", suggestion: "New/y.md" };
		const go = (broken: GardenReport["broken"]) => {
			const mem = emptyMemory();
			mem.seen[brokenKey(old)] = 3;
			return learnAndApply(mem, report({ broken }), noLinks, "d", CHAT_CAP, GARDEN_SECTIONS, capReport);
		};
		// A link with a new home is listed before one without, whatever its count: nothing was moved.
		const first = go([old, fresh]);
		expect(first.report.broken.map((b) => b.path)).toEqual(["A.md", "B.md"]);
		expect(first.said).not.toContain(MOVED_BACK);
		// Behind another link of its own kind it was moved, and the report says so.
		const second = go([old, fresh, freshWithHome]);
		expect(second.report.broken.map((b) => b.path)).toEqual(["C.md", "A.md", "B.md"]);
		expect(second.said).toContain(MOVED_BACK);
	});
});

describe("duplicates left alone three times go last too", () => {
	it("lists the pairs behind the first fifteen once those were shown three times", () => {
		const pairs: DuplicatePair[] = Array.from({ length: 25 }, (_, i) => ({ a: `A/${String(i + 1).padStart(2, "0")}.md`, b: `B/${String(i + 1).padStart(2, "0")}.md`, score: 0.8, identical: false }));
		const raw = report({ duplicates: pairs });
		const mem = emptyMemory();
		for (let i = 0; i < 3; i++) noteShown(mem, capReport(applyMemory(raw, mem, () => false).report), CHAT_CAP, undefined, raw);
		const next = capReport(applyMemory(raw, mem, () => false).report).duplicates;
		expect(next).toHaveLength(20);
		expect(next.slice(0, 10).map((d) => d.a)).toEqual(pairs.slice(15).map((d) => d.a));
		expect(next[10]?.a).toBe("A/01.md");
	});
});

describe("a move to the vault root", () => {
	it("teaches no rename and is not announced: it could be neither stored nor applied", () => {
		const mem = emptyMemory();
		expect(learnRename(mem, "Inbox/Idea", "Idea.md", "d")).toBe(false);
		recordDecision(mem, { findings: [repointFinding("A.md", "Inbox/Idea", "Idea.md")] }, "approve", "d");
		expect(mem.renames).toEqual([]);
		// The approval is a choice, which /garden-forget names as the order; no rename is named.
		expect(describeMemory(mem)).toEqual(["The order of the report's sections and findings, from what you acted on and what you left alone."]);
		// What is kept is what comes back from the file.
		learnRename(mem, "Old/x", "New/x.md", "d");
		expect(parseMemory(JSON.parse(JSON.stringify(mem))).renames).toEqual(mem.renames);
	});
});

describe("an identical copy that other notes link to", () => {
	const pair: DuplicatePair = { a: "Physics/Lecture 2026-11-10.md", b: "Physics/Lecture 2026-11-10 (copy).md", score: 1, identical: true };
	const vault = () => new FakeVault({ [pair.a]: body, [pair.b]: body, "Index.md": `${body}[[Physics/Lecture 2026-11-10 (copy)]] and again [[Physics/Lecture 2026-11-10 (copy)|the copy]]` });

	it("rejecting the first diff, which repoints a link to it, turns the copy's removal down and says so", async () => {
		const plan = await planCopyRemoval(vault(), [pair]);
		expect(plan.changes.map((c) => [c.tool, c.path])).toEqual([
			["edit_note", "Index.md"],
			["delete_file", pair.b],
		]);
		// Two links in one note to one copy are one suggestion.
		expect(plan.changes[0]?.findings?.map((f) => f.key)).toEqual([copyKey(pair)]);
		const mem = emptyMemory();
		expect(learnFromRefusal(mem, plan.changes[0]!, false, "d")).toEqual(["I will not suggest removing [[Physics/Lecture 2026-11-10 (copy)]] as a copy again; `/garden-restore` brings back what you turned down."]);
		expect(mem.dismissed.map((d) => d.key)).toEqual([copyKey(pair)]);
		const next = applyMemory(report({ duplicates: [pair] }), mem, () => false);
		expect(next.report.duplicates).toEqual([]);
		expect(next.hidden).toBe(1);
	});

	it("approving the link edit and the deletion counts as acting on the copy once", async () => {
		const plan = await planCopyRemoval(vault(), [pair]);
		const mem = emptyMemory();
		for (const change of plan.changes) recordDecision(mem, change, "approve", "d");
		expect(mem.sections.duplicates).toEqual({ shown: 0, acted: 1 });
	});
});

describe("/garden-forget names the order it learned", () => {
	it("does not say there was nothing to forget when only the order was learned", () => {
		const mem = emptyMemory();
		expect(describeMemory(mem)).toEqual([]);
		mem.sections.mentions = { shown: 2, acted: 1 };
		const order = "The order of the report's sections and findings, from what you acted on and what you left alone.";
		expect(describeMemory(mem)).toEqual([order]);
		expect(forgetMessage(describeMemory(mem), true)).toBe(`Forgotten. The next /garden report starts fresh. This is what it had learned:\n- ${order}`);
		const seen = emptyMemory();
		seen.seen[mentionKey({ path: "Log.md", target: "T.md" })] = 3;
		expect(describeMemory(seen)).toEqual([order]);
		// One report shown and nothing done: the next report is as it would be without the memory.
		const once = emptyMemory();
		noteShown(once, report({ mentions: [{ path: "Log.md", target: "T.md", count: 1 }] }), CHAT_CAP);
		expect(describeMemory(once)).toEqual([]);
	});

	it("names the order as soon as a choice was recorded, before any report has changed", () => {
		// One report, three mention links approved and the inbox button pressed: no order has moved yet.
		const mem = emptyMemory();
		const mentions = [1, 2, 3].map((i) => ({ path: `Log${i}.md`, target: "T.md", count: 1 }));
		noteShown(mem, report({ mentions, inboxes: [{ path: "Daily/2026-12-03.md", lines: 2 }] }), CHAT_CAP);
		for (const m of mentions) recordDecision(mem, { findings: [{ key: mentionKey(m), label: m.path, section: "mentions", note: m.path, target: m.target }] }, "approve", "d");
		recordButton(mem, "inboxes");
		expect(mem.sections.mentions).toEqual({ shown: 1, acted: 3 });
		expect(mem.sections.inboxes).toEqual({ shown: 1, acted: 1 });
		expect(sectionOrder(mem, GARDEN_SECTIONS)).toEqual(GARDEN_SECTIONS);
		const order = "The order of the report's sections and findings, from what you acted on and what you left alone.";
		expect(describeMemory(mem)).toEqual([order]);
		expect(forgetMessage(describeMemory(mem))).not.toContain("nothing to forget");
		// Forgetting is not nothing: with the choices kept, mentions lead once they were shown again.
		noteShown(mem, report({ mentions }), CHAT_CAP);
		expect(sectionOrder(mem, GARDEN_SECTIONS)[0]).toBe("mentions");
	});
});

describe("the report says when the sections are in a learned order", () => {
	const sentence = "The sections are in the order of how often you act on their findings.";
	const both = report({ broken: [{ path: "A.md", target: "Gone" }], mentions: [{ path: "Log.md", target: "T.md", count: 1 }] });
	const learnedOrder = () => {
		const mem = emptyMemory();
		mem.sections.broken = { shown: 4, acted: 0 };
		mem.sections.mentions = { shown: 4, acted: 4 };
		return mem;
	};

	it("says so when sections with findings changed places", () => {
		const out = learnAndApply(learnedOrder(), both, noLinks, "d", CHAT_CAP, GARDEN_SECTIONS, capReport);
		expect(out.order.indexOf("mentions")).toBeLessThan(out.order.indexOf("broken"));
		expect(out.said).toEqual([sentence]);
	});

	it("says nothing when the order is the usual one, or only one of the sections has findings", () => {
		expect(learnAndApply(emptyMemory(), both, noLinks, "d", CHAT_CAP, GARDEN_SECTIONS, capReport).said).toEqual([]);
		expect(learnAndApply(learnedOrder(), report({ mentions: both.mentions }), noLinks, "d", CHAT_CAP, GARDEN_SECTIONS, capReport).said).toEqual([]);
	});
});

describe("an approved repoint that is undone", () => {
	afterEach(() => vi.restoreAllMocks());

	it("unlearnRename takes back one fix's evidence and drops a rename with none left, without a dismissal", () => {
		const mem = emptyMemory();
		learnRename(mem, "Old/x1", "New/x1.md", "d");
		learnRename(mem, "Old/x2", "New/x2.md", "d");
		expect(unlearnRename(mem, "Old/x1", "New/x1.md")).toBe(true);
		expect(mem.renames).toEqual([expect.objectContaining({ from: "Old", to: "New", evidence: 1 })]);
		expect(unlearnRename(mem, "Old/x2", "New/x2.md")).toBe(true);
		expect(mem.renames).toEqual([]);
		expect(mem.dismissed).toEqual([]);
		expect(unlearnRename(mem, "Old/x2", "New/x2.md")).toBe(false);
	});

	function standIn(learning: boolean) {
		const vault = new FakeVault({
			"New/x1.md": body,
			"New/x2.md": body,
			"Other/x2.md": `${body}A different note of the same name.`,
			"A.md": `${body}[[Old/x1]]`,
			"C.md": `${body}See [[Old/x1]] too.`,
			"B.md": `${body}[[Old/x2]]`,
		});
		const shown: { markdown: string; fixes: GardenFix[] }[] = [];
		const view = {
			showGardenReport: async (markdown: string, fixes: GardenFix[]) => {
				shown.push({ markdown, fixes });
				return true;
			},
		} as unknown as AgentView;
		const p = Object.assign(Object.create(LocalVaultAgentPlugin.prototype) as LocalVaultAgentPlugin, {
			// Auto-approve stands for "Approve all" on the batch.
			settings: { gardenLearning: learning, semanticSearch: false, conventionsNote: "", dailyInboxHeading: "Capture", excludedFolders: [], autoApproveEdits: true },
			index: { ready: false },
			vault,
			undo: new UndoStack(),
			dailyFolder: "",
			gardenMemory: emptyMemory(),
			gardenMemoryPath: "plugin/garden-memory.json",
			app: { vault: { getFileByPath: () => null, adapter: { write: async () => {} } } },
		});
		return { p, view, vault, shown };
	}

	const twoRepoints = report({
		broken: [
			{ path: "A.md", target: "Old/x1", suggestion: "New/x1.md" },
			{ path: "C.md", target: "Old/x1", suggestion: "New/x1.md" },
		],
	});

	/** The undo dialog, answered with Approve. */
	const approveUndo = () =>
		vi.spyOn(ApprovalModal.prototype, "open").mockImplementation(function (this: ApprovalModal) {
			Object.assign(this, { contentEl: { empty: () => {} }, close: () => this.onClose() });
			(this as unknown as { finish(d: "approve"): void }).finish("approve");
		});

	it("/undo-all takes the folder rename back, so the next report proposes nothing from it", async () => {
		const h = standIn(true);
		await h.p.applyGardenAction("repair-links", twoRepoints, 7, "plugin");
		expect(await h.vault.read("A.md")).toContain("[[New/x1]]");
		expect(h.p.gardenMemory.renames).toEqual([expect.objectContaining({ from: "Old", to: "New", evidence: 2 })]);
		// What is needed for that is on the undo records, and survives the history file.
		const saved: unknown = JSON.parse(JSON.stringify(h.p.undo.toJSON()));
		h.p.undo.load(saved);
		expect(h.p.undo.list().map((c) => c.repoints)).toEqual([[{ from: "Old/x1", to: "New/x1.md" }], [{ from: "Old/x1", to: "New/x1.md" }]]);
		approveUndo();
		await h.p.revertTurn(7, "plugin");
		expect(await h.vault.read("A.md")).toContain("[[Old/x1]]");
		expect(h.p.gardenMemory.renames).toEqual([]);
		expect(h.p.gardenMemory.dismissed).toEqual([]);
		// The records the undo left carry nothing to unlearn a second time.
		expect(h.p.undo.list().filter((c) => c.tool === "undo").every((c) => c.repoints === undefined)).toBe(true);
		await h.p.suggestImprovements(h.view);
		expect(h.shown[0]?.markdown).toContain("[[B]] links to `[[Old/x2]]`");
		expect(h.shown[0]?.markdown).not.toContain("from your earlier fixes");
	});

	it("undoing one of two leaves the evidence of the other", async () => {
		const h = standIn(true);
		await h.p.applyGardenAction("repair-links", twoRepoints, 7, "plugin");
		approveUndo();
		await h.p.undoLast();
		expect(h.p.gardenMemory.renames).toEqual([expect.objectContaining({ from: "Old", to: "New", evidence: 1 })]);
	});

	it("with learning off nothing is kept on the undo record, so an undo takes nothing back", async () => {
		const h = standIn(false);
		learnRename(h.p.gardenMemory, "Old/q", "New/q.md", "d");
		await h.p.applyGardenAction("repair-links", twoRepoints, 7, "plugin");
		expect(h.p.undo.list().every((c) => c.repoints === undefined)).toBe(true);
		approveUndo();
		await h.p.revertTurn(7, "plugin");
		expect(h.p.gardenMemory.renames).toEqual([expect.objectContaining({ evidence: 1 })]);
	});
});
