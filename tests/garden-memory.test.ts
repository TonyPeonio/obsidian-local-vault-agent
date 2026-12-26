import { describe, expect, it } from "vitest";
import {
	TARGET_DISMISS_AFTER,
	applyMemory,
	describeMemory,
	emptyMemory,
	forgetAll,
	forgetDismissal,
	learnAndApply,
	learnFromVault,
	learnRename,
	linksOf,
	mentionKey,
	noteShown,
	parseMemory,
	recordDecision,
	repointKey,
	sectionOrder,
} from "../src/garden-memory";
import { CHAT_CAP, GARDEN_SECTIONS, gardenFixes, gardenVault, planGardenAction, planLinkRepairs, planMentionLinks, renderGardenChat, type GardenReport } from "../src/gardener";
import { FakeVault } from "./fakes";

const OLD = "School/Lectures - CSCI 370";
const NEW = "School/Advanced Software Engineering";

function report(over: Partial<GardenReport> = {}): GardenReport {
	return { generated: "2026-11-17", notes: 10, broken: [], orphans: [], mentions: [], stubs: [], inboxes: [], duplicates: [], ...over };
}

describe("garden memory", () => {
	it("learns a folder rename from a fix and uses it for a link it could not place before", () => {
		const mem = emptyMemory();
		expect(learnRename(mem, `${OLD}/2026-08-26`, `${NEW}/2026-08-26.md`, "2026-11-17")).toBe(true);
		expect(learnRename(mem, `${OLD}/2026-08-28`, `${NEW}/2026-08-28.md`, "2026-11-18")).toBe(true);
		expect(mem.renames).toEqual([{ from: OLD, to: NEW, evidence: 2, at: "2026-11-18" }]);
		// Same folder, or a different name: nothing to learn.
		expect(learnRename(mem, `${NEW}/a`, `${NEW}/a.md`, "x")).toBe(false);
		expect(learnRename(mem, `${OLD}/a`, `${NEW}/b.md`, "x")).toBe(false);
		expect(learnRename(mem, "bare", `${NEW}/bare.md`, "x")).toBe(false);

		// The Daily Note's link: 2026-08-24 exists in several courses, so /garden had no suggestion.
		const r = report({ broken: [{ path: "Daily Notes/2026-08-24.md", target: `${OLD}/2026-08-24` }, { path: "X.md", target: `${OLD}/2026-12-01` }] });
		const files = new Set([`${NEW}/2026-08-24.md`, "School/Algorithms/2026-08-24.md"]);
		const out = applyMemory(r, mem, (p) => files.has(p));
		expect(out.learned).toBe(1);
		expect(out.report.broken[0]).toEqual({ path: "Daily Notes/2026-08-24.md", target: `${OLD}/2026-08-24`, suggestion: `${NEW}/2026-08-24.md`, learned: true });
		// No note of that name in the new folder: no suggestion.
		expect(out.report.broken[1]?.suggestion).toBeUndefined();
		// The input report is not changed.
		expect(r.broken[0]?.suggestion).toBeUndefined();
	});

	it("sees fixes made by hand between two reports, and learns a rename only from a link with its folder", () => {
		const mem = emptyMemory();
		const first = report({
			broken: [
				{ path: "Daily Notes/2026-08-31.md", target: `${OLD}/2026-08-31` },
				{ path: "Daily Notes/2026-09-04.md", target: `${OLD}/2026-09-04` },
				{ path: "Gone.md", target: "Nowhere/x" },
			],
			mentions: [{ path: "A.md", target: "People/Sam.md", count: 1 }],
		});
		noteShown(mem, first, 15);
		const second = report({ broken: [{ path: "Gone.md", target: "Nowhere/x" }] });
		const links: Record<string, { raw: string; to: string }[]> = {
			"Daily Notes/2026-08-31.md": [{ raw: `${NEW}/2026-08-31`, to: `${NEW}/2026-08-31.md` }],
			// A bare link: fixed, but it does not say which folder was meant.
			"Daily Notes/2026-09-04.md": [{ raw: "2026-09-04", to: "School/Algorithms/2026-09-04.md" }],
			"A.md": [{ raw: "Sam", to: "People/Sam.md" }],
		};
		const out = learnFromVault(mem, second, (p) => links[p] ?? [], "2026-11-18");
		expect(out.fixed).toBe(3);
		expect(out.renames).toEqual([`links to \`${OLD}/…\` now belong in \`${NEW}/…\``]);
		expect(mem.renames).toEqual([{ from: OLD, to: NEW, evidence: 1, at: "2026-11-18" }]);
		expect(mem.sections.broken).toEqual({ shown: 1, acted: 2 });
		expect(mem.sections.mentions).toEqual({ shown: 1, acted: 1 });
		// Without a previous report there is nothing to compare with.
		expect(learnFromVault(emptyMemory(), second, () => [], "x")).toEqual({ fixed: 0, renames: [] });
	});

	it("does not suggest a fix again after its diff was rejected, until forgotten", () => {
		const mem = emptyMemory();
		const m = { path: "School/Machine Learning/2026-08-27.md", target: "Concepts/Gradient Descent.md", count: 16 };
		recordDecision(mem, { findings: [{ key: mentionKey(m), label: "x", section: "mentions", note: m.path, target: m.target }] }, "reject", "2026-11-17");
		const r = report({ mentions: [m, { path: "B.md", target: "C.md", count: 1 }] });
		const out = applyMemory(r, mem, () => false);
		expect(out.hidden).toBe(1);
		expect(out.report.mentions.map((x) => x.path)).toEqual(["B.md"]);
		forgetDismissal(mem);
		expect(applyMemory(r, mem, () => false).report.mentions).toHaveLength(2);
	});

	it("stops suggesting a name everywhere once links to it were turned down in two notes", () => {
		const mem = emptyMemory();
		const target = "School/Machine Learning/Machine Learning.md";
		const mention = (n: number) => ({ path: `Notes/${n}.md`, target, count: 1 });
		const reject = (n: number) => recordDecision(mem, { findings: [{ key: mentionKey(mention(n)), label: "x", section: "mentions", note: mention(n).path, target }] }, "reject", "2026-11-17");
		expect(TARGET_DISMISS_AFTER).toBe(2);
		expect(reject(1).targetsDismissed).toEqual([]);
		expect(reject(1).targetsDismissed).toEqual([]); // the same note again does not count twice
		expect(reject(2).targetsDismissed).toEqual([target]);
		expect(reject(3).targetsDismissed).toEqual([]); // said once
		const r = report({ mentions: [mention(1), mention(2), mention(7), mention(8), { path: "Notes/7.md", target: "Other.md", count: 1 }] });
		const out = applyMemory(r, mem, () => false);
		expect(out.report.mentions).toEqual([{ path: "Notes/7.md", target: "Other.md", count: 1 }]);
		expect(out.hidden).toBe(4);
		expect(describeMemory(mem)).toContain("Not suggesting links for every mention of [[School/Machine Learning/Machine Learning]].");
	});

	it("a mention an older version listed is not taken for fixed: its link can have stood in the properties all along", () => {
		const seen = report({ mentions: [{ path: "Meeting.md", target: "Chess Robot.md", count: 1 }] });
		const links = () => [{ raw: "Chess Robot", to: "Chess Robot.md" }];
		const mem = emptyMemory();
		noteShown(mem, seen, 15);
		const saved = JSON.parse(JSON.stringify(mem)) as { last: { mentions: { props?: true }[] } };
		expect(learnFromVault(parseMemory(saved), report({}), links, "2026-12-27").fixed).toBe(1);
		for (const m of saved.last.mentions) delete m.props;
		expect(learnFromVault(parseMemory(saved), report({}), links, "2026-12-27").fixed).toBe(0);
	});

	it("learns renames from approved repoints, and drops one whose suggestions are turned down", () => {
		const mem = emptyMemory();
		const b = { path: "School/Algorithms/Algorithms.md", target: "School/Fall 2026 ALGORITHMS (CSCI-406-A)/2026-08-25" };
		const finding = { key: repointKey(b, "School/Algorithms/2026-08-25.md"), label: "x", section: "broken" as const, note: b.path, from: b.target, to: "School/Algorithms/2026-08-25.md" };
		recordDecision(mem, { findings: [finding] }, "approve", "2026-11-17");
		expect(mem.renames).toEqual([{ from: "School/Fall 2026 ALGORITHMS (CSCI-406-A)", to: "School/Algorithms", evidence: 1, at: "2026-11-17" }]);
		expect(mem.sections.broken?.acted).toBe(1);
		expect(mem.dismissed).toEqual([]);
		// A change without findings (a source repointed while removing a copy) teaches nothing.
		recordDecision(mem, {}, "reject", "x");
		expect(mem.dismissed).toEqual([]);
		recordDecision(mem, { findings: [{ ...finding, key: "repoint|Other.md|x|y" }] }, "reject", "2026-11-18");
		expect(mem.renames).toEqual([]);
	});

	it("puts findings you keep ignoring last, and sections you act on first", () => {
		const mem = emptyMemory();
		const stale = { path: "Old.md", target: "T.md", count: 9 };
		const fresh = { path: "New.md", target: "T.md", count: 1 };
		for (let i = 0; i < 3; i++) noteShown(mem, report({ mentions: [stale] }), 15);
		expect(applyMemory(report({ mentions: [stale, fresh] }), mem, () => false).report.mentions.map((m) => m.path)).toEqual(["New.md", "Old.md"]);
		mem.sections = { broken: { shown: 4, acted: 4 }, mentions: { shown: 4, acted: 0 } };
		expect(sectionOrder(mem, ["broken", "inboxes", "mentions", "duplicates"])).toEqual(["broken", "inboxes", "duplicates", "mentions"]);
		// With nothing known, the order is the default.
		expect(sectionOrder(emptyMemory(), GARDEN_SECTIONS)).toEqual(GARDEN_SECTIONS);
	});

	it("forgets the seen-count of findings that were fixed, and everything on forgetAll", () => {
		const mem = emptyMemory();
		const m = { path: "A.md", target: "B.md", count: 1 };
		noteShown(mem, report({ mentions: [m] }), 15);
		expect(mem.seen[mentionKey(m)]).toBe(1);
		noteShown(mem, report(), 15);
		expect(mem.seen[mentionKey(m)]).toBeUndefined();
		learnRename(mem, "A/x", "B/x.md", "d");
		forgetAll(mem);
		expect(mem).toEqual(emptyMemory());
		expect(describeMemory(mem)).toEqual([]);
	});

	it("reads a stored memory and drops what is malformed", () => {
		const mem = parseMemory({
			version: 1,
			dismissed: [{ key: "a", label: "A", at: "2026-11-17", target: "T.md" }, { nope: 1 }],
			renames: [{ from: "X", to: "Y", evidence: 2, at: "d" }, { from: "Z", to: "Z" }],
			sections: { broken: { shown: 2, acted: 1 }, mentions: { shown: "x" } },
			seen: { k: 2, bad: -1 },
			last: { broken: [{ path: "p", target: "t" }, {}], mentions: [] },
		});
		expect(mem.dismissed).toEqual([{ key: "a", label: "A", at: "2026-11-17", target: "T.md" }]);
		expect(mem.renames).toEqual([{ from: "X", to: "Y", evidence: 2, at: "d" }]);
		expect(mem.sections).toEqual({ broken: { shown: 2, acted: 1 } });
		expect(mem.seen).toEqual({ k: 2 });
		expect(mem.last).toEqual({ broken: [{ path: "p", target: "t" }], mentions: [] });
		expect(parseMemory("garbage")).toEqual(emptyMemory());
		expect(parseMemory(null)).toEqual(emptyMemory());
		// What is stored is read back unchanged.
		expect(parseMemory(JSON.parse(JSON.stringify(mem)))).toEqual(mem);
	});
});

describe("garden learning, end to end on a vault", () => {
	const body = "Some text that is long enough not to be a stub at all, with several more words in it. ";
	const vault = () =>
		new FakeVault({
			// The course folder was renamed from "Lectures - CSCI 370"; two notes still link to the old name.
			[`${NEW}/2026-08-24.md`]: body,
			[`${NEW}/2026-08-26.md`]: body,
			"School/Algorithms/2026-08-24.md": body, // the same date in another course: 2026-08-24 is ambiguous
			"Daily Notes/A.md": `${body}[[${OLD}/2026-08-26]]`, // one note named 2026-08-26: has a suggestion
			"Daily Notes/B.md": `${body}[[${OLD}/2026-08-24]]`, // two notes named 2026-08-24: no suggestion
		});

	it("an approved repoint teaches the rename, and the next report places the link it could not place", async () => {
		const v = vault();
		const mem = emptyMemory();
		const first = learnAndApply(mem, await gardenVault(v, {}), v, "2026-11-17", CHAT_CAP, GARDEN_SECTIONS);
		expect(first.said).toEqual([]);
		expect(first.report.broken.map((b) => [b.path, b.suggestion])).toEqual([
			["Daily Notes/A.md", `${NEW}/2026-08-26.md`],
			["Daily Notes/B.md", undefined],
		]);
		expect(gardenFixes(first.report).find((f) => f.action === "repair-links")?.label).toBe("Repoint 1 moved link");

		// The user presses the button and approves the diff.
		const plan = await planGardenAction(v, "repair-links", first.report);
		expect(plan?.changes).toHaveLength(1);
		const change = plan!.changes[0]!;
		expect(change.findings).toEqual([
			{ key: `repoint|Daily Notes/A.md|${OLD}/2026-08-26|${NEW}/2026-08-26.md`, label: `[[Daily Notes/A]] → [[${NEW}/2026-08-26]]`, section: "broken", note: "Daily Notes/A.md", from: `${OLD}/2026-08-26`, to: `${NEW}/2026-08-26.md` },
		]);
		await v.modify(change.path, change.after);
		recordDecision(mem, change, "approve", "2026-11-17");
		expect(mem.renames).toEqual([{ from: OLD, to: NEW, evidence: 1, at: "2026-11-17" }]);

		const second = learnAndApply(mem, await gardenVault(v, {}), v, "2026-11-18", CHAT_CAP, GARDEN_SECTIONS);
		expect(second.report.broken).toEqual([{ path: "Daily Notes/B.md", target: `${OLD}/2026-08-24`, suggestion: `${NEW}/2026-08-24.md`, learned: true }]);
		// A was fixed through the button, which is not "fixed yourself": it is not counted a second time.
		expect(second.said).toEqual(["1 broken link has a new home suggested from your earlier fixes."]);
		expect(mem.renames).toEqual([{ from: OLD, to: NEW, evidence: 1, at: "2026-11-17" }]);
		expect(mem.sections.broken?.acted).toBe(1);
		const chat = renderGardenChat(second.report, { order: second.order, learned: second.said });
		expect(chat).toContain(`- [[Daily Notes/B]] links to \`[[${OLD}/2026-08-24]]\` — it is now [[${NEW}/2026-08-24]] (from your earlier fixes)`);
		expect(chat).toContain("*1 broken link has a new home suggested from your earlier fixes.*");
		// And the learned suggestion is repaired like any other.
		const plan2 = await planLinkRepairs(v, second.report.broken);
		expect(plan2.changes[0]?.after).toContain(`[[${NEW}/2026-08-24]]`);
	});

	it("a link repointed by hand teaches the rename too", async () => {
		const v = vault();
		const mem = emptyMemory();
		learnAndApply(mem, await gardenVault(v, {}), v, "2026-11-17", CHAT_CAP, GARDEN_SECTIONS);
		await v.modify("Daily Notes/A.md", `${body}[[${NEW}/2026-08-26]]`);
		const second = learnAndApply(mem, await gardenVault(v, {}), v, "2026-11-18", CHAT_CAP, GARDEN_SECTIONS);
		expect(second.said).toEqual([
			"Since the last report you fixed 1 of its findings yourself.",
			`Learned from your fixes: links to \`${OLD}/…\` now belong in \`${NEW}/…\`.`,
			"1 broken link has a new home suggested from your earlier fixes.",
		]);
		expect(second.report.broken[0]).toMatchObject({ path: "Daily Notes/B.md", suggestion: `${NEW}/2026-08-24.md`, learned: true });
	});

	it("a rejected mention link is left out next time, and the report says so", async () => {
		const v = new FakeVault({
			"Projects/Chess Robot.md": body.repeat(3),
			"Log.md": `${body}The Chess Robot moved a pawn today.`,
			"Other.md": `${body}Chess Robot again.`,
		});
		const mem = emptyMemory();
		const first = learnAndApply(mem, await gardenVault(v, {}), v, "2026-11-17", CHAT_CAP, GARDEN_SECTIONS);
		expect(first.report.mentions).toHaveLength(2);
		const plan = await planMentionLinks(v, first.report.mentions);
		const rejected = plan.changes.find((c) => c.path === "Log.md")!;
		expect(rejected.findings?.[0]).toMatchObject({ key: "mentions|Log.md|Projects/Chess Robot.md", section: "mentions", target: "Projects/Chess Robot.md" });
		recordDecision(mem, rejected, "reject", "2026-11-17");
		const second = learnAndApply(mem, await gardenVault(v, {}), v, "2026-11-18", CHAT_CAP, GARDEN_SECTIONS);
		expect(second.report.mentions.map((m) => m.path)).toEqual(["Other.md"]);
		expect(second.said).toEqual(["Left out 1 suggestion you turned down before; `/garden-restore` brings it back."]);
		expect(gardenFixes(second.report).find((f) => f.action === "link-mentions")?.label).toBe("Link 1 mention");
	});

	it("reads a note's links the way the report does: a link with a folder only counts in that folder", () => {
		const v = vault();
		expect(linksOf(v, "Daily Notes/B.md")).toEqual([]);
		expect(linksOf(v, `${NEW}/2026-08-24.md`)).toEqual([]);
	});
});

describe("folder notes kept inside their folder", () => {
	it("does not report every lecture as mentioning its own course note", async () => {
		const v = new FakeVault({
			"School/Machine Learning/Machine Learning.md": "## Lectures\n\n- [[School/Machine Learning/2026-09-10|2026-09-10 lecture]]\n" + "x ".repeat(50),
			"School/Machine Learning/2026-09-10.md": "Today in Machine Learning: supervised machine learning. " + "y ".repeat(50),
			"School/Bioinformatics/2026-09-11.md": "Alignment first; Machine Learning comes later. " + "w ".repeat(40),
		});
		const r = await gardenVault(v, {});
		expect(r.mentions).toEqual([{ path: "School/Bioinformatics/2026-09-11.md", target: "School/Machine Learning/Machine Learning.md", count: 1 }]);
	});
});
