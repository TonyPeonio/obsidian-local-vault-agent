import { describe, expect, it } from "vitest";
import type { App } from "obsidian";
import { ApprovalModal } from "../src/approval-modal";
import {
	applyMemory,
	brokenKey,
	cloneMemory,
	describeMemory,
	dropBaseline,
	emptyMemory,
	forgetDismissal,
	forgetMessage,
	learnAndApply,
	learnFromRefusal,
	learnFromVault,
	learnRename,
	mentionKey,
	mentionTargetKey,
	noteShown,
	parseMemory,
	pruneExcluded,
	recordButton,
	recordDecision,
	repointKey,
	restoreMessage,
	sectionOrder,
	type Finding,
	type GardenMemory,
} from "../src/garden-memory";
import { CHAT_CAP, GARDEN_SECTIONS, capReport, gardenVault, planLinkRepairs, planMentionLinks, renderPlanResult, type GardenFix, type GardenReport } from "../src/gardener";
import LocalVaultAgentPlugin from "../src/main";
import { isExcluded } from "../src/settings";
import type { AgentView } from "../src/view";
import { FakeVault } from "./fakes";
import { Notice } from "./obsidian-mock";

/**
 * The defects a review found in the learning of /garden before it was released, one test each:
 * what the user did, and what must (not) have been learned from it.
 */

const body = "Some text that is long enough not to be a stub at all, with several more words in it. ";

function report(over: Partial<GardenReport> = {}): GardenReport {
	return { generated: "2026-12-04", notes: 10, broken: [], orphans: [], mentions: [], stubs: [], inboxes: [], duplicates: [], ...over };
}

const mentionFinding = (path: string, target: string): Finding => ({ key: mentionKey({ path, target }), label: `${path} → ${target}`, section: "mentions", note: path, target });
const repointFinding = (path: string, from: string, to: string): Finding => ({ key: repointKey({ path, target: from }, to), label: `${path}: ${from} → ${to}`, section: "broken", note: path, from, to });

describe("what was turned down does not use up the report's places", () => {
	it("lists the next findings when the first fifty are mentions of a name left out everywhere", () => {
		const mem = emptyMemory();
		mem.dismissed.push({ key: mentionTargetKey("Data.md"), label: "every mention of [[Data]]", at: "2026-12-01", target: "Data.md" });
		// 80 notes mention "Data" often, so they come first; five other mentions come after them.
		const turnedDown = Array.from({ length: 80 }, (_, i) => ({ path: `Notes/${String(i).padStart(2, "0")}.md`, target: "Data.md", count: 9 }));
		const others = Array.from({ length: 5 }, (_, i) => ({ path: `Other/${i}.md`, target: "Projects/Chess Robot.md", count: 1 }));
		const raw = report({ mentions: [...turnedDown, ...others] });
		// Cut first, as it was: the section is empty although five findings exist.
		expect(applyMemory(capReport(raw), mem, () => false).report.mentions).toEqual([]);
		const v = new FakeVault({});
		const out = learnAndApply(mem, raw, v, "2026-12-04", CHAT_CAP, GARDEN_SECTIONS, capReport);
		expect(out.report.mentions).toEqual(others);
		expect(out.said).toEqual(["Left out 80 suggestions you turned down before; `/garden-restore` brings them back."]);
	});

	it("the vault pass leaves its lists whole when asked, and cuts them otherwise as before", async () => {
		const notes: Record<string, string> = {};
		for (let i = 0; i < 70; i++) notes[`N/${String(i).padStart(2, "0")}.md`] = `${body}[[Gone/${i}]]`;
		const v = new FakeVault(notes);
		expect((await gardenVault(v, {})).broken).toHaveLength(60);
		const whole = await gardenVault(v, { uncapped: true });
		expect(whole.broken).toHaveLength(70);
		expect(capReport(whole).broken).toEqual((await gardenVault(v, {})).broken);
		// A finding past the cut is still broken: it is not taken for one that was fixed.
		const mem = emptyMemory();
		learnAndApply(mem, whole, v, "2026-12-03", CHAT_CAP, GARDEN_SECTIONS, capReport);
		const again = learnAndApply(mem, await gardenVault(v, { uncapped: true }), v, "2026-12-04", CHAT_CAP, GARDEN_SECTIONS, capReport);
		expect(again.said).toEqual([]);
	});
});

describe("only the Reject button is learned as turning a suggestion down", () => {
	const change = { path: "Log.md", findings: [mentionFinding("Log.md", "Projects/Chess Robot.md")] };

	it("a dialog closed with Esc, the X or a click outside teaches nothing, and the chat says so", () => {
		const mem = emptyMemory();
		const said = learnFromRefusal(mem, change, true, "2026-12-04");
		expect(mem).toEqual(emptyMemory());
		expect(said).toEqual(["You closed the change to [[Log]] without choosing, so nothing was learned from it and it will be suggested again. The Reject button turns a suggestion down for good."]);
		expect(recordDecision(mem, change, "closed", "2026-12-04")).toEqual({ dismissed: 0, targetsDismissed: [] });
		// Twice, in two notes: the name is still suggested everywhere.
		learnFromRefusal(mem, { path: "Other.md", findings: [mentionFinding("Other.md", "Projects/Chess Robot.md")] }, true, "2026-12-04");
		expect(mem.dismissed).toEqual([]);
		// A learned rename keeps its evidence when a repoint that came from it is closed.
		learnRename(mem, "Old/x", "New/x.md", "2026-12-01");
		learnFromRefusal(mem, { path: "A.md", findings: [repointFinding("A.md", "Old/y", "New/y.md")] }, true, "2026-12-04");
		expect(mem.renames).toEqual([{ from: "Old", to: "New", evidence: 1, at: "2026-12-01" }]);
	});

	it("the Reject button is learned", () => {
		const mem = emptyMemory();
		expect(learnFromRefusal(mem, change, false, "2026-12-04")).toEqual(["I will not suggest the change to [[Log]] again; `/garden-restore` brings back what you turned down."]);
		expect(mem.dismissed.map((d) => d.key)).toEqual(["mentions|Log.md|Projects/Chess Robot.md"]);
		// A change that settles no finding (a source repointed while a copy is removed) teaches nothing either way.
		expect(learnFromRefusal(mem, { path: "X.md" }, false, "2026-12-04")).toEqual([]);
	});

	it("the dialog knows whether one of its own choices was made", async () => {
		const open = () => {
			const modal = new ApprovalModal({} as App, { tool: "edit_note", path: "A.md", before: "a", after: "b", summary: "A.md" }, "batch");
			Object.assign(modal, { contentEl: { empty: () => {} }, close: () => modal.onClose() });
			return modal;
		};
		const closed = open();
		closed.onClose();
		expect(await closed.result).toBe("reject");
		expect(closed.closedWithoutChoice).toBe(true);
		const rejected = open();
		(rejected as unknown as { finish(d: "reject"): void }).finish("reject");
		expect(await rejected.result).toBe("reject");
		expect(rejected.closedWithoutChoice).toBe(false);
	});

	it("the result in the chat does not call a closed dialog a rejection", () => {
		const plan = { changes: [{ tool: "edit_note" as const, path: "A.md", before: "a", after: "b", summary: "A.md: x" }], skipped: [] };
		expect(renderPlanResult([], plan, true, true)).toBe("Nothing was changed: you closed the first change without approving it.");
		expect(renderPlanResult([], plan, true)).toBe("Nothing was changed: you rejected the first change.");
	});
});

describe("a fix approved through a button is not learned a second time", () => {
	it("an approved mention link is not 'fixed yourself' at the next report", () => {
		const mem = emptyMemory();
		const m = { path: "Log.md", target: "Projects/Chess Robot.md", count: 1 };
		noteShown(mem, report({ mentions: [m] }), CHAT_CAP);
		recordDecision(mem, { findings: [mentionFinding(m.path, m.target)] }, "approve", "2026-12-04");
		expect(mem.sections.mentions).toEqual({ shown: 1, acted: 1 });
		const out = learnFromVault(mem, report(), () => [{ raw: "Projects/Chess Robot", to: m.target }], "2026-12-05");
		expect(out).toEqual({ fixed: 0, renames: [] });
		expect(mem.sections.mentions).toEqual({ shown: 1, acted: 1 });
	});

	it("one approved repoint is evidence 1, so one turned-down suggestion from that rename drops it", () => {
		const mem = emptyMemory();
		const b = { path: "A.md", target: "Old/x" };
		noteShown(mem, report({ broken: [{ ...b, suggestion: "New/x.md" }] }), CHAT_CAP);
		recordDecision(mem, { findings: [repointFinding("A.md", "Old/x", "New/x.md")] }, "approve", "2026-12-04");
		learnFromVault(mem, report(), () => [{ raw: "New/x", to: "New/x.md" }], "2026-12-05");
		expect(mem.renames).toEqual([{ from: "Old", to: "New", evidence: 1, at: "2026-12-04" }]);
		// The approval is also a recorded choice, which is named as the order.
		expect(describeMemory(mem)).toEqual(["Links to `Old/…` belong in `New/…` (seen in 1 fix).", "The order of the report's sections and findings, from what you acted on and what you left alone."]);
		recordDecision(mem, { findings: [repointFinding("B.md", "Old/y", "New/y.md")] }, "reject", "2026-12-05");
		expect(mem.renames).toEqual([]);
	});
});

describe("nothing false is learned from ordinary edits", () => {
	const vault = () =>
		new FakeVault({
			"Physics/Lecture 2026-11-10.md": body,
			"Calculus/Lecture 2026-11-10.md": body,
			"Physics/Lecture 2026-11-12.md": body,
			"Calculus/Lecture 2026-11-12.md": body,
			// Math was renamed to Calculus. The Physics link was always there and is fine.
			"Weekly review.md": `${body}[[Physics/Lecture 2026-11-10]] and [[Math/Lecture 2026-11-10]]`,
			"Plan.md": `${body}[[Math/Lecture 2026-11-12]]`,
		});
	const run = async (v: FakeVault, mem: GardenMemory, day: string) => learnAndApply(mem, await gardenVault(v, { uncapped: true }), v, day, CHAT_CAP, GARDEN_SECTIONS, capReport);

	it("deleting a dead link next to a link that was always there is not a fix and teaches no rename", async () => {
		const v = vault();
		const mem = emptyMemory();
		const first = await run(v, mem, "2026-12-03");
		expect(first.report.broken.map((b) => b.target)).toEqual(["Math/Lecture 2026-11-10", "Math/Lecture 2026-11-12"]);
		expect(mem.last?.broken.find((b) => b.path === "Weekly review.md")?.had).toEqual(["Physics/Lecture 2026-11-10.md"]);
		await v.modify("Weekly review.md", `${body}[[Physics/Lecture 2026-11-10]]`);
		const second = await run(v, mem, "2026-12-04");
		expect(second.said).toEqual([]);
		expect(mem.renames).toEqual([]);
		expect(mem.sections.broken?.acted).toBe(0);
		// The other Math link is not sent to the Physics note of that date.
		expect(second.report.broken).toEqual([{ path: "Plan.md", target: "Math/Lecture 2026-11-12" }]);
	});

	it("retyping the link to the right folder teaches that folder, not the one already linked", async () => {
		const v = vault();
		const mem = emptyMemory();
		await run(v, mem, "2026-12-03");
		await v.modify("Weekly review.md", `${body}[[Physics/Lecture 2026-11-10]] and [[Calculus/Lecture 2026-11-10]]`);
		const second = await run(v, mem, "2026-12-04");
		expect(mem.renames).toEqual([{ from: "Math", to: "Calculus", evidence: 1, at: "2026-12-04" }]);
		expect(second.said).toEqual([
			"Since the last report you fixed 1 of its findings yourself.",
			"Learned from your fixes: links to `Math/…` now belong in `Calculus/…`.",
			"1 broken link has a new home suggested from your earlier fixes.",
		]);
		expect(second.report.broken).toEqual([{ path: "Plan.md", target: "Math/Lecture 2026-11-12", suggestion: "Calculus/Lecture 2026-11-12.md", learned: true }]);
	});

	it("new links to two folders say which was meant to nobody: fixed, but no rename", () => {
		const mem = emptyMemory();
		noteShown(mem, report({ broken: [{ path: "R.md", target: "Math/L" }] }), CHAT_CAP);
		const out = learnFromVault(
			mem,
			report(),
			() => [
				{ raw: "Physics/L", to: "Physics/L.md" },
				{ raw: "Calculus/L", to: "Calculus/L.md" },
			],
			"2026-12-04",
		);
		expect(out).toEqual({ fixed: 1, renames: [] });
		expect(mem.renames).toEqual([]);
	});

	it("a report made with learning off is not what the next one compares with", () => {
		const mem = emptyMemory();
		noteShown(mem, report({ broken: [{ path: "A.md", target: "Old/x" }] }), CHAT_CAP);
		expect(dropBaseline(mem)).toBe(true);
		expect(dropBaseline(mem)).toBe(false);
		// Repointed while learning was off (by the button, or by hand): nothing is learned afterwards.
		expect(learnFromVault(mem, report(), () => [{ raw: "New/x", to: "New/x.md" }], "2026-12-04")).toEqual({ fixed: 0, renames: [] });
		expect(mem.renames).toEqual([]);
	});
});

describe("turning down a new home for a broken link", () => {
	it("keeps the link in the report, without that proposal, and says so", async () => {
		const v = new FakeVault({
			"Archive/Notes.md": body,
			"Daily/2026-11-12.md": `${body}[[Old/Notes]]`,
		});
		const mem = emptyMemory();
		const first = learnAndApply(mem, await gardenVault(v, {}), v, "2026-12-03", CHAT_CAP, GARDEN_SECTIONS);
		expect(first.report.broken).toEqual([{ path: "Daily/2026-11-12.md", target: "Old/Notes", suggestion: "Archive/Notes.md" }]);
		const plan = await planLinkRepairs(v, first.report.broken);
		expect(learnFromRefusal(mem, plan.changes[0]!, false, "2026-12-03")).toEqual(["I will not suggest that new home for the link in [[Daily/2026-11-12]] again; `/garden-restore` brings back what you turned down."]);
		const second = learnAndApply(mem, await gardenVault(v, {}), v, "2026-12-04", CHAT_CAP, GARDEN_SECTIONS);
		// Still broken, still listed; the proposal is gone, so the button does not offer it.
		expect(second.report.broken).toEqual([{ path: "Daily/2026-11-12.md", target: "Old/Notes" }]);
		expect(second.said).toEqual(["1 broken link is listed without the new home you turned down for it; `/garden-restore` brings it back."]);
		expect((await planLinkRepairs(v, second.report.broken)).changes).toEqual([]);
		// Its hand-made fix is still seen: the link stayed in the report the next one compares with.
		expect(mem.last?.broken).toEqual([{ path: "Daily/2026-11-12.md", target: "Old/Notes" }]);
		expect(forgetDismissal(mem)).toBe(1);
		expect(applyMemory(await gardenVault(v, {}), mem, () => true).report.broken[0]?.suggestion).toBe("Archive/Notes.md");
	});

	it("a turned-down learned target is not proposed again, and the next learned rename is tried", () => {
		const mem = emptyMemory();
		learnRename(mem, "CS101/a", "CS102/a.md", "d");
		learnRename(mem, "CS101/b", "CS102/b.md", "d");
		learnRename(mem, "CS101/c", "Archive/CS101/c.md", "d");
		const b = { path: "N.md", target: "CS101/Lecture 3" };
		const exists = (p: string) => p === "CS102/Lecture 3.md" || p === "Archive/CS101/Lecture 3.md";
		expect(applyMemory(report({ broken: [b] }), mem, exists).report.broken[0]?.suggestion).toBe("CS102/Lecture 3.md");
		recordDecision(mem, { findings: [repointFinding("N.md", b.target, "CS102/Lecture 3.md")] }, "reject", "2026-12-04");
		const out = applyMemory(report({ broken: [b] }), mem, exists);
		expect(out.report.broken).toEqual([{ ...b, suggestion: "Archive/CS101/Lecture 3.md", learned: true }]);
		expect(out.withheld).toBe(0);
		recordDecision(mem, { findings: [repointFinding("N.md", b.target, "Archive/CS101/Lecture 3.md")] }, "reject", "2026-12-04");
		const none = applyMemory(report({ broken: [b] }), mem, exists);
		expect(none.report.broken).toEqual([b]);
		expect(none).toMatchObject({ hidden: 0, withheld: 1, learned: 0 });
	});

	it("a memory of the unreleased build that hid the link itself is not kept", () => {
		expect(parseMemory({ dismissed: [{ key: brokenKey({ path: "A.md", target: "Old/x" }), label: "x", at: "d" }] }).dismissed).toEqual([]);
	});
});

describe("a rejected diff that holds several suggestions", () => {
	it("leaves the note's suggestions out, but never a name everywhere", async () => {
		const v = new FakeVault({
			"Projects/Chess Robot.md": body.repeat(3),
			"People/Paris Hilton.md": body.repeat(3),
			"Log.md": `${body}The Chess Robot met Paris Hilton.`,
			"Other.md": `${body}Paris Hilton saw the Chess Robot.`,
			"Third.md": `${body}Only the Chess Robot here.`,
		});
		const mem = emptyMemory();
		const first = learnAndApply(mem, await gardenVault(v, {}), v, "2026-12-03", CHAT_CAP, GARDEN_SECTIONS);
		const plan = await planMentionLinks(v, first.report.mentions);
		const diff = (path: string) => plan.changes.find((c) => c.path === path)!;
		expect(diff("Log.md").findings).toHaveLength(2);
		// Rejected because of the Paris link, in both notes.
		expect(learnFromRefusal(mem, diff("Log.md"), false, "2026-12-03")).toEqual(["I will not suggest the 2 changes to [[Log]] again; `/garden-restore` brings back what you turned down."]);
		expect(learnFromRefusal(mem, diff("Other.md"), false, "2026-12-03")).toHaveLength(1);
		expect(mem.dismissed.some((d) => d.key.startsWith("mentions-target|"))).toBe(false);
		expect(mem.dismissed.every((d) => d.grouped)).toBe(true);
		// One link turned down on its own afterwards is one note, not the third.
		expect(learnFromRefusal(mem, diff("Third.md"), false, "2026-12-03")).toHaveLength(1);
		expect(mem.dismissed.some((d) => d.key.startsWith("mentions-target|"))).toBe(false);
		// What is stored is read back with the mark.
		expect(parseMemory(JSON.parse(JSON.stringify(mem)))).toEqual(mem);
	});

	it("does not count against the renames behind its repoints", () => {
		const mem = emptyMemory();
		learnRename(mem, "Old/x", "New/x.md", "d");
		const out = recordDecision(mem, { findings: [repointFinding("A.md", "Old/y", "New/y.md"), repointFinding("A.md", "Old/z", "New/z.md")] }, "reject", "2026-12-04");
		expect(out.dismissed).toBe(2);
		expect(mem.renames).toEqual([{ from: "Old", to: "New", evidence: 1, at: "d" }]);
	});
});

describe("the buttons that hand over count as acting on their section", () => {
	it("Process daily inboxes, Suggest links for orphans and Review similar notes are counted; the mechanical ones by their diffs", () => {
		const mem = emptyMemory();
		expect(recordButton(mem, "inboxes")).toBe(true);
		expect(recordButton(mem, "orphans")).toBe(true);
		expect(recordButton(mem, "review-similar")).toBe(true);
		for (const action of ["repair-links", "link-mentions", "remove-copies"] as const) expect(recordButton(mem, action)).toBe(false);
		expect(mem.sections).toEqual({ inboxes: { shown: 0, acted: 1 }, orphans: { shown: 0, acted: 1 }, duplicates: { shown: 0, acted: 1 } });
	});

	it("a section whose button is pressed after every report does not sink below one that is ignored", () => {
		const mem = emptyMemory();
		const r = report({ inboxes: [{ path: "Daily/2026-12-01.md", lines: 5 }], mentions: [{ path: "A.md", target: "B.md", count: 1 }] });
		for (let i = 0; i < 4; i++) {
			noteShown(mem, r, CHAT_CAP);
			recordButton(mem, "inboxes");
		}
		const order = sectionOrder(mem, GARDEN_SECTIONS);
		expect(order.indexOf("inboxes")).toBeLessThan(order.indexOf("mentions"));
		expect(order[0]).toBe("inboxes");
	});
});

describe("forgetting", () => {
	it("the notice of the command and the settings button lists what was forgotten, as plain text", () => {
		const mem = emptyMemory();
		learnRename(mem, "Old/x", "New/x.md", "d");
		recordDecision(mem, { findings: [mentionFinding("Log.md", "T.md")] }, "reject", "d");
		const was = describeMemory(mem);
		expect(forgetMessage(was, true)).toBe(
			["Forgotten. The next /garden report starts fresh. This is what it had learned:", "- Links to Old/… belong in New/… (seen in 1 fix).", "- 1 suggestion you turned down is left out of reports."].join("\n"),
		);
		expect(forgetMessage(was)).toContain("`/garden`");
		expect(forgetMessage(was).split("\n")).toHaveLength(4);
		expect(forgetMessage([], true)).toBe("There was nothing to forget: /garden has not learned anything from your choices yet.");
	});

	it("/garden-restore brings back what was turned down and keeps the renames", () => {
		const mem = emptyMemory();
		learnRename(mem, "Old/x", "New/x.md", "d");
		recordDecision(mem, { findings: [mentionFinding("Log.md", "T.md")] }, "reject", "d");
		mem.sections.broken = { shown: 3, acted: 2 };
		expect(forgetDismissal(mem)).toBe(1);
		expect(mem.dismissed).toEqual([]);
		expect(mem.renames).toHaveLength(1);
		expect(mem.sections.broken).toEqual({ shown: 3, acted: 2 });
		expect(restoreMessage(1)).toBe("1 turned-down suggestion is back in the next `/garden` report. The folder renames it learned are kept.");
		expect(restoreMessage(0)).toContain("nothing to bring back");
	});
});

describe("the excluded folders are a boundary for what was learned", () => {
	const excluded = (p: string) => isExcluded(p, ["Private"]);

	it("drops what the memory holds about a folder that is excluded now, and names none of it", () => {
		const mem = emptyMemory();
		learnRename(mem, "Private/Old/x", "Work/x.md", "d");
		learnRename(mem, "Old/x", "Private/New/x.md", "d");
		learnRename(mem, "Old/y", "New/y.md", "d");
		recordDecision(mem, { findings: [mentionFinding("Private/Diary.md", "U.md")] }, "reject", "d");
		recordDecision(mem, { findings: [mentionFinding("Log.md", "Private/Plan B.md")] }, "reject", "d");
		recordDecision(mem, { findings: [mentionFinding("Log.md", "T.md")] }, "reject", "d");
		noteShown(
			mem,
			report({ broken: [{ path: "Private/Diary.md", target: "Gone/x" }, { path: "A.md", target: "Gone/y" }], mentions: [{ path: "A.md", target: "Private/Plan B.md", count: 1 }] }),
			CHAT_CAP,
			() => [{ raw: "y", to: "Private/y.md" }],
		);
		expect(pruneExcluded(mem, excluded)).toBeGreaterThan(0);
		expect(JSON.stringify(mem)).not.toContain("Private");
		expect(mem.renames).toEqual([{ from: "Old", to: "New", evidence: 1, at: "d" }]);
		expect(mem.dismissed.map((d) => d.key)).toEqual(["mentions|Log.md|T.md"]);
		expect(mem.last).toEqual({ broken: [{ path: "A.md", target: "Gone/y", had: [] }], mentions: [] });
		expect(describeMemory(mem).join(" ")).not.toContain("Private");
		expect(pruneExcluded(mem, excluded)).toBe(0);
	});

	it("learns no rename into an excluded folder: the vault does not show the link's target", () => {
		// What ObsidianVault does with an excluded path: it does not resolve.
		const source = {
			getMetadata: () => ({ links: ["Private/New/x"] }),
			resolve: () => null,
			resolveFile: () => null,
		};
		const mem = emptyMemory();
		noteShown(mem, report({ broken: [{ path: "A.md", target: "Old/x" }] }), CHAT_CAP);
		const out = learnAndApply(mem, report(), source, "2026-12-04", CHAT_CAP, GARDEN_SECTIONS);
		expect(out.said).toEqual([]);
		expect(mem.renames).toEqual([]);
	});
});

describe("/garden in the plugin", () => {
	function standIn(opts: { learning: boolean; shows: boolean; excluded?: string[] }) {
		const vault = new FakeVault({
			"New/x1.md": body,
			"New/x2.md": body,
			"Other/x2.md": `${body}A different note of the same name.`,
			"A.md": `${body}[[Old/x1]]`,
			"B.md": `${body}[[Old/x2]]`,
		});
		const shownReports: { markdown: string; fixes: GardenFix[] }[] = [];
		const saved: string[] = [];
		const view = {
			showGardenReport: async (markdown: string, fixes: GardenFix[]) => {
				if (!opts.shows) return false;
				shownReports.push({ markdown, fixes });
				return true;
			},
		} as unknown as AgentView;
		const p = Object.assign(Object.create(LocalVaultAgentPlugin.prototype) as LocalVaultAgentPlugin, {
			settings: { gardenLearning: opts.learning, semanticSearch: false, conventionsNote: "", dailyInboxHeading: "Capture", excludedFolders: opts.excluded ?? [], autoApproveEdits: false },
			index: { ready: false },
			vault,
			dailyFolder: "",
			gardenMemory: emptyMemory(),
			gardenMemoryPath: "plugin/garden-memory.json",
			app: { vault: { getFileByPath: () => null, adapter: { write: async (_path: string, data: string) => void saved.push(data) } } },
		});
		return { p, view, vault, shownReports, saved };
	}

	it("a report the busy chat did not show is not recorded as seen and uses up nothing", async () => {
		const h = standIn({ learning: true, shows: false });
		noteShown(h.p.gardenMemory, report({ broken: [{ path: "A.md", target: "Old/x1" }] }), CHAT_CAP);
		await h.vault.modify("A.md", `${body}[[New/x1]]`);
		const before = cloneMemory(h.p.gardenMemory);
		for (let i = 0; i < 3; i++) await h.p.suggestImprovements(h.view);
		expect(h.p.gardenMemory).toEqual(before);
		expect(h.saved).toEqual([]);
		// The report that is shown still says what was learned from the fix made by hand.
		const shown = standIn({ learning: true, shows: true });
		noteShown(shown.p.gardenMemory, report({ broken: [{ path: "A.md", target: "Old/x1" }] }), CHAT_CAP);
		await shown.vault.modify("A.md", `${body}[[New/x1]]`);
		await shown.p.suggestImprovements(shown.view);
		expect(shown.shownReports[0]?.markdown).toContain("Learned from your fixes: links to `Old/…` now belong in `New/…`.");
		expect(shown.shownReports[0]?.markdown).toContain("it is now [[New/x2]] (from your earlier fixes)");
		expect(shown.p.gardenMemory.renames).toEqual([expect.objectContaining({ from: "Old", to: "New", evidence: 1 })]);
		expect(shown.saved).toHaveLength(1);
		expect(JSON.parse(shown.saved[0]!)).toEqual(shown.p.gardenMemory);
	});

	it("with learning off the report is as without the feature, and the previous report is dropped", async () => {
		const h = standIn({ learning: false, shows: true });
		h.p.gardenMemory.dismissed.push({ key: repointKey({ path: "A.md", target: "Old/x1" }, "New/x1.md"), label: "x", at: "d" });
		noteShown(h.p.gardenMemory, report({ broken: [{ path: "B.md", target: "Old/x2" }] }), CHAT_CAP);
		await h.p.suggestImprovements(h.view);
		expect(h.shownReports[0]?.markdown).toContain("[[A]] links to `[[Old/x1]]` — it is now [[New/x1]]");
		expect(h.shownReports[0]?.markdown).not.toContain("turned down");
		expect(h.p.gardenMemory.last).toBeUndefined();
		expect(h.p.gardenMemory.dismissed).toHaveLength(1);
		await h.p.dropGardenBaseline();
		expect(h.saved).toHaveLength(1);
	});

	it("/garden-forget during a report does not come back with it, and its notice lists what was forgotten", async () => {
		const h = standIn({ learning: true, shows: true });
		learnRename(h.p.gardenMemory, "Old/q", "New/q.md", "d");
		const view = {
			showGardenReport: async () => {
				await h.p.forgetGardenLearningNotice();
				return true;
			},
		} as unknown as AgentView;
		Notice.shown.length = 0;
		await h.p.suggestImprovements(view);
		expect(h.p.gardenMemory).toEqual(emptyMemory());
		expect(Notice.shown).toEqual(["Forgotten. The next /garden report starts fresh. This is what it had learned:\n- Links to Old/… belong in New/… (seen in 1 fix)."]);
	});

	it("what was learned about a folder that is excluded now is neither applied nor named when forgetting", async () => {
		const h = standIn({ learning: true, shows: true, excluded: ["Private"] });
		learnRename(h.p.gardenMemory, "Old/q", "Private/q.md", "d");
		await h.p.suggestImprovements(h.view);
		expect(h.shownReports[0]?.markdown).not.toContain("Private");
		expect(h.p.gardenMemory.renames).toEqual([]);
		learnRename(h.p.gardenMemory, "Old/q", "Private/q.md", "d");
		expect(await h.p.forgetGardenLearning()).not.toContain("Private");
	});

	it("the buttons that hand over are counted only while learning is on", async () => {
		const on = standIn({ learning: true, shows: true });
		await on.p.gardenButtonUsed("inboxes");
		await on.p.gardenButtonUsed("repair-links");
		expect(on.p.gardenMemory.sections).toEqual({ inboxes: { shown: 0, acted: 1 } });
		expect(on.saved).toHaveLength(1);
		const off = standIn({ learning: false, shows: true });
		await off.p.gardenButtonUsed("inboxes");
		expect(off.p.gardenMemory.sections).toEqual({});
	});
});
