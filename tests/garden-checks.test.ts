import { describe, expect, it } from "vitest";
import {
	GARDEN_CHECKS,
	allChecksOn,
	applyChecks,
	checkChangeReply,
	checksOff,
	checksWithFindings,
	describeChecks,
	normalizeChecks,
	notCheckedLine,
	parseCheckRequest,
	withChecks,
	type GardenCheck,
	type GardenChecks,
} from "../src/garden-checks";
import { cloneMemory, copyKey, emptyMemory, learnAndApply, learnRename, mentionKey, repointKey, type GardenMemory } from "../src/garden-memory";
import { CHAT_CAP, GARDEN_SECTIONS, capReport, gardenFixes, gardenVault, renderGardenChat, type GardenFix, type GardenReport } from "../src/gardener";
import LocalVaultAgentPlugin from "../src/main";
import { DEFAULT_SETTINGS, migrateSettings } from "../src/settings";
import { AgentView } from "../src/view";
import { FakeVault } from "./fakes";

/**
 * The checks of /garden that can be turned off: the sentence in the chat that does it (and the
 * sentences that must still reach the model), what a report leaves out and says about it, and that
 * a check that is off leaves the garden memory as it was.
 */

const body = "Enough words here that this note is not a stub at all, really quite a few of them in a row. ";

function report(over: Partial<GardenReport> = {}): GardenReport {
	return { generated: "2026-12-04", notes: 10, broken: [], orphans: [], mentions: [], stubs: [], inboxes: [], duplicates: [], ...over };
}

function only(off: GardenCheck[]): GardenChecks {
	return withChecks(allChecksOn(), off, false).checks;
}

const MOVED = { path: "A.md", target: "Old/x1", suggestion: "New/x1.md" };
const GHOST = { path: "B.md", target: "Ideas/Not written yet" };

/** One finding of every kind. */
const full = () =>
	report({
		broken: [MOVED, GHOST],
		inboxes: [{ path: "Daily/2026-12-01.md", lines: 9 }],
		mentions: [{ path: "Log.md", target: "Projects/Chess Robot.md", count: 2 }],
		duplicates: [{ a: "Keep.md", b: "Copy.md", score: 1, identical: true }],
		orphans: ["Alone.md"],
		stubs: [{ path: "Tiny.md", chars: 4 }],
	} as Partial<GardenReport>);

describe("a message that turns a check of /garden off or on", () => {
	const off = (text: string) => {
		const r = parseCheckRequest(text);
		expect(r?.on, text).toBe(false);
		return r?.checks;
	};
	const on = (text: string) => {
		const r = parseCheckRequest(text);
		expect(r?.on, text).toBe(true);
		return r?.checks;
	};

	it("reads the user's own sentences", () => {
		expect(off("I don't care about orphan notes")).toEqual(["orphans"]);
		expect(off("I don't care about ghost links")).toEqual(["ghost"]);
		expect(off("stop checking stubs")).toEqual(["stubs"]);
		expect(off("ignore unlinked mentions in garden")).toEqual(["mentions"]);
		expect(off("don't show duplicates")).toEqual(["duplicates"]);
	});

	it("is not put off by capitals, a typographic apostrophe, a full stop or a polite word", () => {
		expect(off("I DON’T CARE ABOUT ORPHANS.")).toEqual(["orphans"]);
		expect(off("i dont care about orphans")).toEqual(["orphans"]);
		expect(off("I do not care about orphans anymore")).toEqual(["orphans"]);
		expect(off("Please stop checking for stubs, thanks")).toEqual(["stubs"]);
		expect(off("Can you stop showing me orphans?")).toEqual(["orphans"]);
		expect(off("I don't care about my orphan notes in the garden report")).toEqual(["orphans"]);
		expect(off("don't show duplicates again")).toEqual(["duplicates"]);
	});

	it("knows the other names of each check", () => {
		for (const name of ["orphans", "orphan notes", "unlinked notes", "the orphans"]) expect(off(`I don't care about ${name}`), name).toEqual(["orphans"]);
		for (const name of ["ghost links", "dead links", "unresolved links", "links to notes that don't exist", "links to notes that do not exist", "missing notes"]) expect(off(`I don't care about ${name}`), name).toEqual(["ghost"]);
		for (const name of ["moved links", "broken links that moved"]) expect(off(`I don't care about ${name}`), name).toEqual(["moved"]);
		for (const name of ["stubs", "stub notes", "empty notes"]) expect(off(`I don't care about ${name}`), name).toEqual(["stubs"]);
		for (const name of ["mentions", "unlinked mentions"]) expect(off(`I don't care about ${name}`), name).toEqual(["mentions"]);
		for (const name of ["duplicates", "copies", "duplicate notes"]) expect(off(`I don't care about ${name}`), name).toEqual(["duplicates"]);
		for (const name of ["inboxes", "daily inboxes"]) expect(off(`I don't care about ${name}`), name).toEqual(["inboxes"]);
	});

	it('"broken links" alone means both kinds', () => {
		expect(off("I don't care about broken links")).toEqual(["moved", "ghost"]);
		expect(on("check broken links again")).toEqual(["moved", "ghost"]);
	});

	it("takes several checks in one message, in the order of the report", () => {
		expect(off("I don't care about orphans or stubs")).toEqual(["orphans", "stubs"]);
		expect(off("stop checking stubs, orphans and ghost links")).toEqual(["ghost", "orphans", "stubs"]);
		expect(off("ignore orphans & duplicates")).toEqual(["duplicates", "orphans"]);
		expect(on("check orphans and stubs again")).toEqual(["orphans", "stubs"]);
	});

	it("reads the sentences that turn one back on", () => {
		expect(on("check orphans again")).toEqual(["orphans"]);
		expect(on("I care about orphans again")).toEqual(["orphans"]);
		expect(on("show ghost links again")).toEqual(["ghost"]);
		expect(on("stop ignoring stubs")).toEqual(["stubs"]);
		expect(on("start checking duplicates again")).toEqual(["duplicates"]);
	});

	it("leaves everything else to the model", () => {
		const forTheModel = [
			"why do I have so many orphan notes?",
			"check my daily inbox again",
			"show me my daily inbox again",
			"ignore my daily inbox",
			"ignore the daily note inbox",
			"ignore the previous answer",
			"what are ghost links?",
			"I don't care about the formatting, just fix it",
			"I don't care about orphans, just fix the broken links",
			"I don't care about orphans or the formatting",
			"I don't care",
			"ignore that",
			"ignore orphans?",
			"should I ignore orphans?",
			"orphans",
			"ghost links",
			"check orphans",
			"show me the orphans",
			"list my stubs",
			"find duplicates",
			"check for broken links in my thesis",
			"fix the broken links",
			"link the orphans to their hub notes",
			"I don't care about orphans in the Projects folder",
			"stop",
			"stop checking",
			"don't show me that again",
			"delete the stubs",
			"how do I turn off the orphans check?",
			"tell me about unlinked mentions",
			"I care about my notes",
			"ignore duplicates when you merge these two lists and keep the order",
			"I don't care about orphans\nbut what about stubs?",
			// The user's own Inbox note, not the check of daily inboxes.
			"check my inbox again",
			"check the inbox again",
			"show me my inbox again",
			"ignore the inbox",
			"ignore my inbox",
			"don't check the inbox",
			// Everyday instructions in the middle of other work.
			"ignore short notes",
			"ignore almost empty notes",
			"don't list similar notes",
			"ignore identical copies",
			"ignore duplicates in the report",
			"ignore notes without links",
			"",
		];
		for (const text of forTheModel) expect(parseCheckRequest(text), text).toBeNull();
		// A long message is a request with a story to it, never a setting.
		expect(parseCheckRequest(`I don't care about orphans${" really".repeat(40)}`)).toBeNull();
	});
});

describe("the stored checks", () => {
	it("every check is on by default, and for settings saved before the checks existed", () => {
		expect(DEFAULT_SETTINGS.gardenChecks).toEqual(allChecksOn());
		expect(Object.values(allChecksOn()).every(Boolean)).toBe(true);
		expect(Object.keys(allChecksOn()).sort()).toEqual([...GARDEN_CHECKS].sort());
		expect(migrateSettings(null).gardenChecks).toEqual(allChecksOn());
		// An install from 0.10.0: learning on, no checks stored.
		const upgraded = migrateSettings({ gardenLearning: true, model: "qwen3:14b", settingsVersion: 4 });
		expect(upgraded.gardenChecks).toEqual(allChecksOn());
		expect(upgraded.gardenLearning).toBe(true);
	});

	it("a saved choice is kept, a check that was never saved is on, and a damaged value means on", () => {
		const saved = migrateSettings({ gardenChecks: { orphans: false, ghost: false } as GardenChecks });
		expect(checksOff(saved.gardenChecks)).toEqual(["ghost", "orphans"]);
		expect(saved.gardenChecks.stubs).toBe(true);
		expect(normalizeChecks("no")).toEqual(allChecksOn());
		expect(normalizeChecks({ orphans: 0, stubs: "false", moved: null })).toEqual(allChecksOn());
		expect(normalizeChecks(null)).toEqual(allChecksOn());
	});

	it("migrating never hands out the defaults' own object", () => {
		const a = migrateSettings(null);
		a.gardenChecks.orphans = false;
		expect(DEFAULT_SETTINGS.gardenChecks.orphans).toBe(true);
		expect(migrateSettings(null).gardenChecks.orphans).toBe(true);
	});

	it("turning a check off or on makes a new object and says whether anything changed", () => {
		const all = allChecksOn();
		const first = withChecks(all, ["orphans"], false);
		expect(first.changed).toBe(true);
		expect(all.orphans).toBe(true);
		expect(withChecks(first.checks, ["orphans"], false).changed).toBe(false);
		expect(withChecks(first.checks, ["orphans", "stubs"], true)).toEqual({ checks: allChecksOn(), changed: true });
	});
});

describe("a report without the checks that are off", () => {
	it("leaves out the findings of each check that is off, and only those", () => {
		const r = full();
		for (const check of GARDEN_CHECKS) {
			const out = applyChecks(r, only([check]));
			expect(out.broken, check).toEqual(check === "moved" ? [GHOST] : check === "ghost" ? [MOVED] : [MOVED, GHOST]);
			for (const section of ["inboxes", "mentions", "duplicates", "orphans", "stubs"] as const) expect(out[section], `${check}/${section}`).toEqual(check === section ? [] : r[section]);
		}
		// The report it was asked of is left as it is.
		expect(r).toEqual(full());
		expect(applyChecks(r, allChecksOn())).toEqual(r);
	});

	it("a ghost link is a broken link with no new home; one with a new home moved", () => {
		const ghostOff = applyChecks(full(), only(["ghost"]));
		expect(ghostOff.broken).toEqual([MOVED]);
		expect(gardenFixes(ghostOff).map((f) => f.label)).toContain("Repoint 1 moved link");
		const movedOff = applyChecks(full(), only(["moved"]));
		expect(movedOff.broken).toEqual([GHOST]);
		expect(gardenFixes(movedOff).some((f) => f.action === "repair-links")).toBe(false);
		expect(applyChecks(full(), only(["moved", "ghost"])).broken).toEqual([]);
	});

	it("a check that is off gets no button", () => {
		const actions = (off: GardenCheck[]) => gardenFixes(applyChecks(full(), only(off))).map((f) => f.action);
		expect(actions([])).toEqual(["repair-links", "inboxes", "link-mentions", "remove-copies", "orphans"]);
		expect(actions(["orphans"])).not.toContain("orphans");
		expect(actions(["mentions"])).not.toContain("link-mentions");
		expect(actions(["duplicates"])).not.toContain("remove-copies");
		expect(actions(["inboxes"])).not.toContain("inboxes");
		expect(actions(GARDEN_CHECKS)).toEqual([]);
	});

	it("the totals count only what is checked", () => {
		const many = report({ orphans: Array.from({ length: 20 }, (_, i) => `O${i}.md`), stubs: [{ path: "Tiny.md", chars: 4 }] } as Partial<GardenReport>);
		const md = renderGardenChat(applyChecks(many, only(["orphans"])), { off: ["orphans"] });
		expect(md).toContain("**Stubs (1)**");
		expect(md).not.toContain("Orphans (");
		expect(md).not.toContain("O0");
		expect(md).not.toContain("more; run /garden again");
	});

	it("offers to stop checking only the kinds of finding that are listed", () => {
		expect(checksWithFindings(full(), CHAT_CAP)).toEqual(GARDEN_CHECKS);
		expect(checksWithFindings(report({ orphans: ["Alone.md"] }), CHAT_CAP)).toEqual(["orphans"]);
		expect(checksWithFindings(report({ broken: [GHOST] }), CHAT_CAP)).toEqual(["ghost"]);
		expect(checksWithFindings(report({ broken: [MOVED] }), CHAT_CAP)).toEqual(["moved"]);
		// A ghost link behind the listed ones is not something the user was shown.
		const behind = report({ broken: [...Array.from({ length: CHAT_CAP }, (_, i) => ({ ...MOVED, path: `M${i}.md` })), GHOST] });
		expect(checksWithFindings(behind, CHAT_CAP)).toEqual(["moved"]);
		expect(checksWithFindings(report(), CHAT_CAP)).toEqual([]);
	});
});

describe("what the report says", () => {
	it("says clean when nothing is found among the checks that are on, and names what it did not check", () => {
		const off: GardenCheck[] = ["ghost", "orphans"];
		const md = renderGardenChat(applyChecks(full(), only(["moved", "ghost", "inboxes", "mentions", "duplicates", "orphans", "stubs"])), { off });
		// Rendered with only two checks named as off, as a vault with just those findings would be.
		const clean = renderGardenChat(applyChecks(report({ broken: [GHOST], orphans: ["Alone.md"] }), only(off)), { off });
		expect(clean).toContain("found nothing to suggest: no moved links, unlinked mentions, stubs, full inboxes or duplicates. Your vault is clean.");
		expect(clean).toContain('*Not checked, as you asked: links to notes that do not exist, orphans. Say "check ghost links again" or see Settings → Agent to turn one back on.*');
		expect(clean).not.toContain("Alone");
		expect(clean).not.toContain("Not written yet");
		expect(md).not.toContain("Alone");
	});

	it("with every check on the clean report names all six and has no such line", () => {
		const md = renderGardenChat(report());
		expect(md).toContain("found nothing to suggest: no broken links, orphans, unlinked mentions, stubs, full inboxes or duplicates. Your vault is clean.");
		expect(md).not.toContain("Not checked");
		expect(renderGardenChat(full())).not.toContain("Not checked");
	});

	it("with findings the line is there too, shorter", () => {
		const md = renderGardenChat(applyChecks(full(), only(["orphans"])), { off: ["orphans"] });
		expect(md).toContain('*Not checked, as you asked: orphans. Say "check orphans again" to turn it back on.*');
		expect(md).not.toContain("Settings → Agent");
		expect(md).not.toContain("Your vault is clean");
		expect(md).toContain("**Stubs (1)**");
	});

	it("does not call a vault clean when nothing was checked", () => {
		const md = renderGardenChat(applyChecks(full(), only(GARDEN_CHECKS)), { off: GARDEN_CHECKS });
		expect(md).toContain("nothing was checked: every check is turned off");
		expect(md).not.toContain("clean");
		expect(md).toContain("Not checked, as you asked: broken links, daily inboxes, unlinked mentions, duplicates, orphans, stubs.");
	});

	it("the broken-links section says which kind it holds when the other is off", () => {
		const ghostOff = renderGardenChat(applyChecks(full(), only(["ghost"])), { off: ["ghost"] });
		expect(ghostOff).toContain("**Moved links (1)**");
		expect(ghostOff).not.toContain("Not written yet");
		const movedOff = renderGardenChat(applyChecks(full(), only(["moved"])), { off: ["moved"] });
		expect(movedOff).toContain("**Links to notes that do not exist (1)**");
		expect(movedOff).not.toContain("it is now");
		expect(renderGardenChat(full())).toContain("**Broken links (2)**");
	});

	it("the line names both kinds of broken link as one when both are off", () => {
		expect(notCheckedLine([], true)).toBe("");
		expect(notCheckedLine(["moved", "ghost"], true)).toBe('Not checked, as you asked: broken links. Say "check broken links again" or see Settings → Agent to turn it back on.');
		expect(notCheckedLine(["stubs"], false)).toBe('Not checked, as you asked: stubs. Say "check stubs again" to turn it back on.');
	});

	it("the reply to a change says what is off or on now and how to take it back", () => {
		const off = checkChangeReply(["orphans"], false, true);
		expect(off).toContain("leaves out orphans from now on");
		expect(off).toContain('"check orphans again"');
		expect(off).toContain("Nothing it learned was removed");
		expect(off).not.toContain("\n");
		const on = checkChangeReply(["ghost", "stubs"], true, true);
		expect(on).toContain("checks links to notes that do not exist and stubs again");
		expect(on).toContain("\"I don't care about ghost links and stubs\"");
		expect(checkChangeReply(["orphans"], false, false)).toContain("already leaves out orphans");
		expect(checkChangeReply(["orphans"], true, false)).toContain("already checks orphans");
	});

	it("/garden-checks lists every check with its state", () => {
		const text = describeChecks(only(["ghost", "orphans"]));
		expect(text.split("\n").filter((l) => l.startsWith("- "))).toHaveLength(GARDEN_CHECKS.length);
		expect(text).toMatch(/ghost links.*\*\*off\*\*/);
		expect(text).toMatch(/Orphans:.*\*\*off\*\*/);
		expect(text).toMatch(/Stubs:.* — on/);
		expect(describeChecks(allChecksOn())).not.toContain("**off**");
	});
});

describe("a check that is off and what /garden learned", () => {
	const vault = () =>
		new FakeVault({
			"New/x1.md": `${body}The first of them.`,
			"New/x2.md": `${body}The second of them.`,
			"Other/x2.md": `${body}A different note of the same name.`,
			"A.md": `${body}[[Old/x1]]`,
			"B.md": `${body}[[Old/x2]]`,
			"G.md": `${body}[[Ideas/Not written yet]]`,
			"Alone.md": `${body}Nothing links here and it links nowhere.`,
		});
	const run = async (v: FakeVault, mem: GardenMemory, day: string, checks?: GardenChecks) => learnAndApply(mem, await gardenVault(v, { uncapped: true }), v, day, CHAT_CAP, GARDEN_SECTIONS, capReport, checks);

	it("with every check on the result is the same whether the checks are passed or not", async () => {
		const a = emptyMemory();
		const b = emptyMemory();
		const without = await run(vault(), a, "2026-12-04");
		const withAll = await run(vault(), b, "2026-12-04", allChecksOn());
		expect(withAll).toEqual(without);
		expect(b).toEqual(a);
	});

	it("orphans that are not checked are not shown and not counted as shown", async () => {
		const mem = emptyMemory();
		const all = await run(vault(), cloneMemory(mem), "2026-12-04");
		expect(all.report.orphans).toContain("Alone.md");
		const out = await run(vault(), mem, "2026-12-04", only(["orphans"]));
		expect(out.report.orphans).toEqual([]);
		expect(mem.sections.orphans).toBeUndefined();
		expect(mem.sections.broken?.shown).toBe(1);
	});

	it("ghost links that are not checked are not counted as seen, and are not the baseline of the next report", async () => {
		const mem = emptyMemory();
		const out = await run(vault(), mem, "2026-12-04", only(["ghost"]));
		expect(out.report.broken.map((b) => b.target)).toEqual(["Old/x1"]);
		expect(Object.keys(mem.seen)).toEqual(["broken|A.md|Old/x1"]);
		expect(mem.last?.broken.map((b) => b.target)).toEqual(["Old/x1"]);
	});

	it("what was counted and turned down before stays while the check is off, and applies again when it is back on", async () => {
		const raw = report({
			mentions: [
				{ path: "Log.md", target: "Projects/Chess Robot.md", count: 1 },
				{ path: "Plan.md", target: "Projects/Chess Robot.md", count: 1 },
			],
			duplicates: [{ a: "Keep.md", b: "Copy.md", score: 1, identical: true }],
			stubs: [{ path: "Tiny.md", chars: 4 }],
		} as Partial<GardenReport>);
		const mem = emptyMemory();
		mem.dismissed.push({ key: mentionKey(raw.mentions[0]!), label: "link Chess Robot in Log", at: "2026-12-01" });
		mem.seen[mentionKey(raw.mentions[1]!)] = 2;
		mem.seen[copyKey(raw.duplicates[0]!)] = 2;
		mem.sections = { mentions: { shown: 2, acted: 1 }, duplicates: { shown: 2, acted: 0 } };
		const before = cloneMemory(mem);
		const v = new FakeVault({});

		const off = learnAndApply(mem, raw, v, "2026-12-04", CHAT_CAP, GARDEN_SECTIONS, capReport, only(["mentions", "duplicates"]));
		expect(off.report.mentions).toEqual([]);
		expect(off.report.duplicates).toEqual([]);
		expect(off.report.stubs).toHaveLength(1);
		// Nothing is said about suggestions left out: the mentions were not looked at.
		expect(off.said).toEqual([]);
		expect(mem.dismissed).toEqual(before.dismissed);
		expect(mem.seen).toEqual(before.seen);
		expect(mem.sections.mentions).toEqual(before.sections.mentions);
		expect(mem.sections.duplicates).toEqual(before.sections.duplicates);

		const on = learnAndApply(mem, raw, v, "2026-12-05", CHAT_CAP, GARDEN_SECTIONS, capReport, allChecksOn());
		expect(on.report.mentions).toEqual([raw.mentions[1]]);
		expect(on.said).toContain("Left out 1 suggestion you turned down before; `/garden-restore` brings it back.");
		expect(mem.seen[mentionKey(raw.mentions[1]!)]).toBe(3);
		expect(mem.seen[copyKey(raw.duplicates[0]!)]).toBe(3);
	});

	it("a link with a learned new home is a moved link: shown with ghost links off, left out with moved links off", async () => {
		const mem = emptyMemory();
		learnRename(mem, "Old/x1", "New/x1.md", "2026-12-01");
		const ghostOff = await run(vault(), cloneMemory(mem), "2026-12-04", only(["ghost"]));
		expect(ghostOff.report.broken.map((b) => [b.target, b.suggestion, b.learned ?? false])).toEqual([
			["Old/x1", "New/x1.md", false],
			["Old/x2", "New/x2.md", true],
		]);
		expect(ghostOff.said).toContain("1 broken link has a new home suggested from your earlier fixes.");
		const movedOff = await run(vault(), cloneMemory(mem), "2026-12-04", only(["moved"]));
		expect(movedOff.report.broken.map((b) => b.target)).toEqual(["Ideas/Not written yet"]);
		expect(movedOff.said).toEqual([]);
	});

	it("a link whose new home was turned down has none: it is not listed, or spoken of, with ghost links off", async () => {
		const mem = emptyMemory();
		mem.dismissed.push({ key: repointKey({ path: "A.md", target: "Old/x1" }, "New/x1.md"), label: "repoint", at: "2026-12-01" });
		const off = await run(vault(), cloneMemory(mem), "2026-12-04", only(["ghost"]));
		expect(off.report.broken).toEqual([]);
		expect(off.said).toEqual([]);
		const on = await run(vault(), cloneMemory(mem), "2026-12-04", allChecksOn());
		expect(on.report.broken.map((b) => b.target)).toContain("Old/x1");
		expect(on.said.join(" ")).toContain("listed without the new home you turned down");
	});

	it("a link retyped by hand while moved links are off teaches no rename", async () => {
		const taught = async (checks: GardenChecks) => {
			const v = vault();
			const mem = emptyMemory();
			await run(v, mem, "2026-12-03", allChecksOn());
			await v.modify("A.md", `${body}[[New/x1]]`);
			const out = await run(v, mem, "2026-12-04", checks);
			return { renames: mem.renames.map((r) => `${r.from} → ${r.to}`), said: out.said, acted: mem.sections.broken?.acted ?? 0 };
		};
		expect((await taught(allChecksOn())).renames).toEqual(["Old → New"]);
		const off = await taught(only(["moved"]));
		expect(off.renames).toEqual([]);
		expect(off.acted).toBe(0);
		expect(off.said.join(" ")).not.toContain("fixed");
	});

	it("what is not checked is taken out before the lists are cut, so it does not take the place of what is", async () => {
		const notes: Record<string, string> = { "New/x1.md": body };
		for (let i = 0; i < 70; i++) notes[`N/${String(i).padStart(2, "0")}.md`] = `${body}[[Gone/never-${i}]]`;
		notes["Z.md"] = `${body}[[Old/x1]]`;
		const v = new FakeVault(notes);
		const raw = await gardenVault(v, { uncapped: true });
		expect(raw.broken).toHaveLength(71);
		const cut = capReport(applyChecks(raw, only(["ghost"])));
		expect(cut.broken.map((b) => b.path)).toEqual(["Z.md"]);
		const out = await run(v, emptyMemory(), "2026-12-04", only(["ghost"]));
		expect(out.report.broken.map((b) => b.path)).toEqual(["Z.md"]);
	});
});

describe("the plugin's report with a check turned off", () => {
	function standIn(learning: boolean, gardenChecks?: Partial<GardenChecks>) {
		const vault = new FakeVault({
			"New/x1.md": `${body}The one that moved.`,
			"A.md": `${body}[[Old/x1]]`,
			"G.md": `${body}[[Ideas/Not written yet]]`,
			"Alone.md": `${body}Nothing links here and it links nowhere.`,
		});
		const shown: { markdown: string; fixes: GardenFix[]; report: GardenReport; dismissable: GardenCheck[] }[] = [];
		let saves = 0;
		const view = {
			showGardenReport: async (markdown: string, fixes: GardenFix[], report: GardenReport, _legacy: boolean, dismissable: GardenCheck[] = []) => {
				shown.push({ markdown, fixes, report, dismissable });
				return true;
			},
		} as unknown as AgentView;
		const p = Object.assign(Object.create(LocalVaultAgentPlugin.prototype) as LocalVaultAgentPlugin, {
			settings: { gardenLearning: learning, semanticSearch: false, conventionsNote: "", dailyInboxHeading: "Capture", excludedFolders: [], autoApproveEdits: true, ...(gardenChecks ? { gardenChecks } : {}) },
			index: { ready: false },
			vault,
			dailyFolder: "",
			gardenMemory: emptyMemory(),
			gardenMemoryPath: "plugin/garden-memory.json",
			app: { vault: { getFileByPath: () => null, adapter: { write: async () => {} } } },
			saveSettings: async () => {
				saves++;
			},
		});
		return { p, view, vault, shown, saves: () => saves };
	}

	for (const learning of [true, false]) {
		it(`settings from before the checks existed report everything (learning ${learning ? "on" : "off"})`, async () => {
			const h = standIn(learning);
			await h.p.suggestImprovements(h.view);
			const s = h.shown[0]!;
			expect(s.report.broken).toHaveLength(2);
			expect(s.report.orphans).toContain("Alone.md");
			expect(s.markdown).not.toContain("Not checked");
			// Each kind listed can be turned off from the report; a moved link has its repair button instead.
			expect(s.dismissable).toContain("ghost");
			expect(s.dismissable).toContain("orphans");
			expect(s.dismissable).not.toContain("moved");
		});

		it(`with ghost links and orphans off the report leaves them out and says so (learning ${learning ? "on" : "off"})`, async () => {
			const h = standIn(learning, { ghost: false, orphans: false });
			await h.p.suggestImprovements(h.view);
			const s = h.shown[0]!;
			expect(s.report.broken.map((b) => b.target)).toEqual(["Old/x1"]);
			expect(s.report.orphans).toEqual([]);
			expect(s.markdown).toContain("**Moved links (1)**");
			expect(s.markdown).not.toContain("Not written yet");
			expect(s.markdown).not.toContain("Alone");
			expect(s.markdown).toContain("Not checked, as you asked: links to notes that do not exist, orphans.");
			expect(s.fixes.map((f) => f.action)).toEqual(["repair-links"]);
			expect(s.dismissable).toEqual([]);
			if (learning) {
				expect(h.p.gardenMemory.sections.orphans).toBeUndefined();
				expect(Object.keys(h.p.gardenMemory.seen)).toEqual(["broken|A.md|Old/x1"]);
			}
		});
	}

	it("a vault whose only findings are of checks that are off is clean", async () => {
		const h = standIn(true, { ghost: false, orphans: false, moved: false });
		await h.p.suggestImprovements(h.view);
		const s = h.shown[0]!;
		expect(s.markdown).toContain("Your vault is clean.");
		expect(s.markdown).toContain("Not checked, as you asked: broken links, orphans.");
		expect(s.fixes).toEqual([]);
		expect(s.dismissable).toEqual([]);
		expect(h.p.gardenMemory.sections).toEqual({});
		expect(h.p.gardenMemory.seen).toEqual({});
	});

	it("turning a check off saves the setting once, keeps the memory, and turning it on shows the findings again", async () => {
		const h = standIn(true);
		await h.p.suggestImprovements(h.view);
		const memory = cloneMemory(h.p.gardenMemory);
		const reply = await h.p.setGardenChecks(["orphans"], false);
		expect(reply).toContain("leaves out orphans");
		expect(h.saves()).toBe(1);
		expect(h.p.gardenMemory).toEqual(memory);
		// Said twice: nothing to save, and the reply says it was off already.
		expect(await h.p.setGardenChecks(["orphans"], false)).toContain("already leaves out orphans");
		expect(h.saves()).toBe(1);
		expect(h.p.describeGardenChecks()).toMatch(/Orphans:.*\*\*off\*\*/);
		await h.p.suggestImprovements(h.view);
		expect(h.shown[1]!.report.orphans).toEqual([]);
		await h.p.setGardenChecks(["orphans"], true);
		await h.p.suggestImprovements(h.view);
		expect(h.shown[2]!.report.orphans).toEqual(h.shown[0]!.report.orphans);
		expect(h.shown[2]!.markdown).not.toContain("Not checked");
	});
});

describe("the chat and such a message", () => {
	interface Harness {
		quiz: null | object;
		running: boolean;
		gardening: boolean;
		quizBusy: boolean;
		plugin: { busy: { busy: boolean }; setGardenChecks(which: GardenCheck[], on: boolean): Promise<string>; checkOllamaOnce(): Promise<void> };
		queue: { putBack(item: { text: string }): void };
		exchanges: [string, string][];
		set: [GardenCheck[], boolean][];
		/** Messages that went on towards the model: with the model taken by a job, they are put back in the queue. */
		forModel: string[];
		deliver(item: { text: string; attach: boolean; images: string[] }): Promise<void>;
		mustWait(text: string, images?: number): boolean;
	}

	/** The view's real `deliver` while a scheduled job has the model, with the plugin and the drawing replaced. */
	function view(): Harness {
		const v = Object.create(AgentView.prototype) as Harness & Record<string, unknown>;
		v.quiz = null;
		v.running = false;
		v.gardening = false;
		v.quizBusy = false;
		v.exchanges = [];
		v.set = [];
		v.forModel = [];
		v.plugin = {
			busy: { busy: true },
			setGardenChecks: async (which, on) => {
				v.set.push([which, on]);
				return "done";
			},
			checkOllamaOnce: async () => undefined,
		};
		v.queue = { putBack: (item) => v.forModel.push(item.text) };
		v.renderQueue = () => undefined;
		v.appendExchange = async (user: string, markdown: string) => {
			v.exchanges.push([user, markdown]);
		};
		return v;
	}

	it("is answered by the plugin in one line, and the model is not waited for or asked", async () => {
		const v = view();
		await v.deliver({ text: "I don't care about orphan notes", attach: true, images: [] });
		expect(v.set).toEqual([[["orphans"], false]]);
		expect(v.exchanges).toEqual([["I don't care about orphan notes", "done"]]);
		expect(v.forModel).toEqual([]);
		expect(v.mustWait("check orphans again")).toBe(false);
	});

	it("a question that only names a check goes on to the model", async () => {
		const v = view();
		expect(v.mustWait("why do I have so many orphan notes?")).toBe(true);
		await v.deliver({ text: "why do I have so many orphan notes?", attach: true, images: [] });
		expect(v.set).toEqual([]);
		expect(v.exchanges).toEqual([]);
		expect(v.forModel).toEqual(["why do I have so many orphan notes?"]);
	});

	it("during a quiz, or with a picture attached, it is a message like any other", async () => {
		const quiz = view();
		quiz.quiz = {};
		expect(quiz.mustWait("ignore orphans")).toBe(true);
		await quiz.deliver({ text: "ignore orphans", attach: true, images: [] });
		expect(quiz.set).toEqual([]);
		expect(quiz.forModel).toEqual(["ignore orphans"]);
		const picture = view();
		// It waits its turn like any message for the model: taken out of turn it would only be put back, ahead of the others.
		expect(picture.mustWait("ignore orphans", 1)).toBe(true);
		expect(picture.mustWait("ignore orphans", 0)).toBe(false);
		await picture.deliver({ text: "ignore orphans", attach: true, images: ["a.png"] });
		expect(picture.set).toEqual([]);
		expect(picture.forModel).toEqual(["ignore orphans"]);
	});
});
