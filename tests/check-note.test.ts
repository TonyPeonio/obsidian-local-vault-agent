import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Notice } from "obsidian";
import { ApprovalModal } from "../src/approval-modal";
import { allChecksOn, checkedNoteList, withChecks, type GardenCheck, type GardenChecks } from "../src/garden-checks";
import { cloneMemory, emptyMemory, learnRename, mentionKey, repointKey, type GardenMemory } from "../src/garden-memory";
import { folderPath, inScope, scopeReport, scopedReport, type GardenScope } from "../src/garden-scope";
import { CHAT_CAP, capReport, gardenFixes, gardenVault, renderGardenChat, type GardenFix, type GardenReport } from "../src/gardener";
import { t } from "../src/i18n";
import LocalVaultAgentPlugin from "../src/main";
import { matchCommands, parseSlash } from "../src/mentions";
import { UndoStack } from "../src/undo";
import { AgentView, type OrphanOffer } from "../src/view";
import { bare, FakeVault } from "./fakes";

/**
 * "Check this note" and "Check this folder": the report of /garden cut down to one note or one
 * folder. What is tested: a scope holds its own findings and no others, the checks that are off
 * and what was turned down before are respected, a check records nothing as a report, and the
 * plugin's own code, against a stand-in for Obsidian and the chat, never touches a model.
 */

const body = "Enough words here that this note is not a stub at all, really quite a few of them in a row. ";

const LECTURE = "Courses/ML/Lecture 1.md";
const ALONE = "Courses/ML/Alone.md";
const TINY = "Courses/ML/Tiny.md";
const INDEX = "Courses/ML/Index.md";
const COPY = "Courses/ML/Week 2/Copy.md";
const KEPT = "Archive/Copy.md";
const DAILY = "Daily/2026-12-01.md";
const ROBOT = "Projects/Chess Robot.md";

/** One finding of every kind inside Courses/ML, and the same kinds outside it. */
const NOTES: Record<string, string> = {
	"New/x1.md": `${body}The one that moved. [[Index]]`,
	[INDEX]: `# Index\n\n${body}[[Lecture 1]] [[Tiny]]`,
	[LECTURE]: `${body}[[Old/x1]] and [[Ideas/Not written yet]]. We built the Chess Robot today. [[Index]]`,
	[ALONE]: `${body}Nothing links here and it links nowhere.`,
	[TINY]: "Short. [[Index]]",
	[COPY]: `${body}The same text in two places, word for word. [[Index]]`,
	[KEPT]: `${body}The same text in two places, word for word. [[Index]]`,
	[ROBOT]: `${body}The gantry moves the pieces. [[Index]]`,
	"Other/B.md": `${body}[[Gone/y]] The Chess Robot again. [[Index]]`,
	"Other/Stray.md": `${body}Another note nothing links to.`,
	"Courses/MLX/Near.md": `${body}[[Gone/z]] A folder whose name only begins like the other. [[Index]]`,
	[DAILY]: "## Capture\n- one\n- two\n- three\n",
};

const note = (path: string): GardenScope => ({ kind: "note", path });
const folder = (path: string): GardenScope => ({ kind: "folder", path });
const only = (off: GardenCheck[]): GardenChecks => withChecks(allChecksOn(), off, false).checks;

async function whole(): Promise<{ vault: FakeVault; raw: GardenReport }> {
	const vault = new FakeVault(NOTES);
	return { vault, raw: await gardenVault(vault, { dailyFolder: "Daily", uncapped: true }) };
}

/** Every path a report names as the place of a finding. */
function places(r: GardenReport): string[] {
	return [...r.broken.map((b) => b.path), ...r.mentions.map((m) => m.path), ...r.orphans, ...r.stubs.map((s) => s.path), ...r.inboxes.map((i) => i.path), ...r.duplicates.flatMap((d) => [d.a, d.b])];
}

describe("the report of the whole vault, cut down to one note", () => {
	it("the vault of these tests has findings of every kind, inside the folder and outside it", async () => {
		const { raw } = await whole();
		expect(raw.broken.map((b) => b.path).sort()).toEqual(["Courses/ML/Lecture 1.md", "Courses/ML/Lecture 1.md", "Courses/MLX/Near.md", "Other/B.md"]);
		expect(raw.mentions.map((m) => m.path).sort()).toEqual([LECTURE, "Other/B.md"]);
		expect(raw.orphans).toEqual([ALONE, "Other/Stray.md"]);
		expect(raw.stubs.map((s) => s.path)).toEqual([TINY]);
		expect(raw.duplicates).toEqual([{ a: KEPT, b: COPY, score: 1, identical: true }]);
		expect(raw.inboxes.map((i) => i.path)).toEqual([DAILY]);
	});

	it("holds the note's own broken links and mentions, and nothing of any other note", async () => {
		const { raw } = await whole();
		const r = scopeReport(raw, note(LECTURE), 1);
		expect(r.broken).toEqual([
			{ path: LECTURE, target: "Old/x1", suggestion: "New/x1.md" },
			{ path: LECTURE, target: "Ideas/Not written yet" },
		]);
		expect(r.mentions).toEqual([{ path: LECTURE, target: ROBOT, count: 1 }]);
		expect(r.orphans).toEqual([]);
		expect(r.stubs).toEqual([]);
		expect(r.duplicates).toEqual([]);
		expect(new Set(places(r))).toEqual(new Set([LECTURE]));
		expect(r.notes).toBe(1);
	});

	it("says that the note is an orphan, or a stub, and nothing about the other orphan of the vault", async () => {
		const { raw } = await whole();
		const alone = scopeReport(raw, note(ALONE), 1);
		expect(alone.orphans).toEqual([ALONE]);
		expect(places(alone)).toEqual([ALONE]);
		const tiny = scopeReport(raw, note(TINY), 1);
		expect(tiny.stubs).toEqual([{ path: TINY, chars: 16 }]);
		expect(places(tiny)).toEqual([TINY]);
	});

	it("says that the note is a copy, whichever of the two notes is checked", async () => {
		const { raw } = await whole();
		for (const path of [COPY, KEPT]) {
			const r = scopeReport(raw, note(path), 1);
			expect(r.duplicates, path).toEqual([{ a: KEPT, b: COPY, score: 1, identical: true }]);
			expect(r.broken.length + r.mentions.length + r.orphans.length + r.stubs.length + r.inboxes.length, path).toBe(0);
		}
	});

	it("a note with nothing to find gets an empty report, and a daily note is not asked about its inbox", async () => {
		const { raw } = await whole();
		expect(places(scopeReport(raw, note(INDEX), 1))).toEqual([]);
		expect(places(scopeReport(raw, note(DAILY), 1))).toEqual([]);
	});

	it("leaves the report it was made from as it was", async () => {
		const { raw } = await whole();
		const before = JSON.stringify(raw);
		scopeReport(raw, note(LECTURE), 1);
		scopeReport(raw, folder("Courses/ML"), 5);
		expect(JSON.stringify(raw)).toBe(before);
	});
});

describe("the report cut down to one folder", () => {
	it("holds the findings of the notes in it at any depth, and of no folder whose name only begins the same", async () => {
		const { raw } = await whole();
		const r = scopeReport(raw, folder("Courses/ML"), 5);
		expect(r.broken.map((b) => b.target)).toEqual(["Old/x1", "Ideas/Not written yet"]);
		expect(r.mentions).toEqual([{ path: LECTURE, target: ROBOT, count: 1 }]);
		expect(r.orphans).toEqual([ALONE]);
		expect(r.stubs.map((s) => s.path)).toEqual([TINY]);
		// The copy lies in a subfolder; the note it copies is outside and is named with it.
		expect(r.duplicates).toEqual([{ a: KEPT, b: COPY, score: 1, identical: true }]);
		expect(r.inboxes).toEqual([]);
		expect(places(r).filter((p) => !p.startsWith("Courses/ML/") && p !== KEPT)).toEqual([]);
		expect(r.notes).toBe(5);
	});

	it("a folder of daily notes lists its full inboxes; the top of the vault is everything", async () => {
		const { raw } = await whole();
		expect(scopeReport(raw, folder("Daily"), 1).inboxes).toEqual([{ path: DAILY, lines: 3 }]);
		const all = scopeReport(raw, folder(""), raw.notes);
		expect({ ...all }).toEqual({ ...raw });
	});

	it("reads a folder's path as Obsidian gives it, and tells a folder from its neighbour", () => {
		expect(folderPath("/")).toBe("");
		expect(folderPath("Courses/ML/")).toBe("Courses/ML");
		expect(folderPath("\\Courses\\ML")).toBe("Courses/ML");
		expect(inScope(folder("Courses/ML"), "Courses/ML/Week 2/Copy.md")).toBe(true);
		expect(inScope(folder("Courses/ML"), "Courses/MLX/Near.md")).toBe(false);
		expect(inScope(folder("Courses/ML"), "Courses/ML.md")).toBe(false);
		expect(inScope(folder(""), "Anything.md")).toBe(true);
		expect(inScope(note(LECTURE), LECTURE)).toBe(true);
		expect(inScope(note(LECTURE), "Courses/ML/Lecture 10.md")).toBe(false);
	});
});

describe("a check with checks turned off, and with what was turned down before", () => {
	const run = (raw: GardenReport, scope: GardenScope, vault: FakeVault, checks: GardenChecks, memory: GardenMemory | null) =>
		scopedReport(raw, scope, { notes: 1, checks, memory, exists: (p) => vault.resolveFile(p) !== null, cap: CHAT_CAP, cut: capReport });

	it("a check that is off leaves its findings out, for the note and for the folder", async () => {
		const { vault, raw } = await whole();
		const ghostOff = run(raw, note(LECTURE), vault, only(["ghost"]), emptyMemory()).report;
		expect(ghostOff.broken.map((b) => b.target)).toEqual(["Old/x1"]);
		expect(ghostOff.mentions).toHaveLength(1);
		const quiet = run(raw, note(LECTURE), vault, only(["moved", "ghost", "mentions"]), emptyMemory()).report;
		expect(places(quiet)).toEqual([]);
		expect(run(raw, note(ALONE), vault, only(["orphans"]), null).report.orphans).toEqual([]);
		const inFolder = run(raw, folder("Courses/ML"), vault, only(["orphans", "stubs", "duplicates"]), emptyMemory()).report;
		expect(inFolder.orphans).toEqual([]);
		expect(inFolder.stubs).toEqual([]);
		expect(inFolder.duplicates).toEqual([]);
		expect(inFolder.broken).toHaveLength(2);
	});

	it("a mention that was turned down is left out, and the check says so", async () => {
		const { vault, raw } = await whole();
		const memory = emptyMemory();
		memory.dismissed.push({ key: mentionKey({ path: LECTURE, target: ROBOT }), label: "x", at: "2026-12-01" });
		const before = cloneMemory(memory);
		const out = run(raw, note(LECTURE), vault, allChecksOn(), memory);
		expect(out.report.mentions).toEqual([]);
		expect(out.report.broken).toHaveLength(2);
		expect(out.said).toEqual(["Left out 1 suggestion you turned down before; `/garden-restore` brings it back."]);
		// The same rejection says nothing in the check of another note.
		expect(run(raw, note("Other/B.md"), vault, allChecksOn(), memory).said).toEqual([]);
		expect(run(raw, note("Other/B.md"), vault, allChecksOn(), memory).report.mentions).toHaveLength(1);
		// Nothing is recorded: not as shown, not as seen, not as the report the next /garden compares with.
		expect(memory).toEqual(before);
	});

	it("a new home that was turned down is withheld, the link stays listed; a learned rename gives a link its home", async () => {
		const { vault, raw } = await whole();
		const refused = emptyMemory();
		refused.dismissed.push({ key: repointKey({ path: LECTURE, target: "Old/x1" }, "New/x1.md"), label: "x", at: "2026-12-01" });
		const out = run(raw, note(LECTURE), vault, allChecksOn(), refused);
		expect(out.report.broken).toEqual([
			{ path: LECTURE, target: "Old/x1" },
			{ path: LECTURE, target: "Ideas/Not written yet" },
		]);
		expect(out.said).toEqual(["1 broken link is listed without the new home you turned down for it; `/garden-restore` brings it back."]);
		expect(gardenFixes(out.report).map((f) => f.action)).toEqual(["link-mentions"]);

		vault.seed("Drafts/Not written yet.md", `${body}Written after all.`);
		// A second note of that name: the report alone cannot say which is meant, the learned rename can.
		vault.seed("Elsewhere/Not written yet.md", `${body}Another note that happens to share the name.`);
		const taught = emptyMemory();
		learnRename(taught, "Ideas/a", "Drafts/a.md", "2026-12-01");
		const placed = run(await gardenVault(vault, { dailyFolder: "Daily", uncapped: true }), note(LECTURE), vault, allChecksOn(), taught);
		expect(placed.report.broken.find((b) => b.target === "Ideas/Not written yet")).toEqual({ path: LECTURE, target: "Ideas/Not written yet", suggestion: "Drafts/Not written yet.md", learned: true });
	});

	it("with learning off nothing that was learned is applied", async () => {
		const { vault, raw } = await whole();
		const out = run(raw, note(LECTURE), vault, allChecksOn(), null);
		expect(out.report.mentions).toHaveLength(1);
		expect(out.said).toEqual([]);
	});

	it("the lists are cut after the scope, so a folder's findings are not crowded out by the rest of the vault", async () => {
		const notes: Record<string, string> = {};
		for (let i = 0; i < 70; i++) notes[`A/${String(i).padStart(2, "0")}.md`] = `${body}[[Gone/never-${i}]]`;
		notes["Z/last.md"] = `${body}[[Gone/one-more]]`;
		const vault = new FakeVault(notes);
		expect((await gardenVault(vault)).broken.some((b) => b.path === "Z/last.md")).toBe(false);
		const raw = await gardenVault(vault, { uncapped: true });
		expect(run(raw, note("Z/last.md"), vault, allChecksOn(), emptyMemory()).report.broken).toEqual([{ path: "Z/last.md", target: "Gone/one-more" }]);
	});
});

describe("what the chat says about a check", () => {
	const empty = (over: Partial<GardenReport> = {}): GardenReport => ({ generated: "2026-12-04", notes: 1, broken: [], orphans: [], mentions: [], stubs: [], inboxes: [], duplicates: [], ...over });

	it("a clean note is one line that names what was checked", () => {
		const line = renderGardenChat(empty(), { hasIndex: true, scope: note(INDEX) });
		expect(line).toBe("**Check of [[Courses/ML/Index]]** — nothing to suggest: no broken links, no unlinked mentions, not an orphan, not a stub and not a copy of another note.");
		expect(line).not.toContain("\n");
	});

	it("without semantic search it says that only exact copies were looked for, still in one line", () => {
		const line = renderGardenChat(empty(), { hasIndex: false, scope: note(INDEX) });
		expect(line).toContain("not an exact copy of another note.");
		expect(line).not.toContain("\n");
	});

	it("names the checks that are off in the same line, and does not name the inbox check for one note", () => {
		const line = renderGardenChat(empty(), { hasIndex: true, off: ["ghost", "inboxes", "orphans"], scope: note(INDEX) });
		expect(line).toBe(
			'**Check of [[Courses/ML/Index]]** — nothing to suggest: no moved links, no unlinked mentions, not a stub and not a copy of another note. Not checked, as you asked: links to notes that do not exist, orphans. Say "check ghost links again" or see Settings → Agent to turn one back on.',
		);
		expect(line).not.toContain("\n");
	});

	it("says what was left out because it was turned down, also in that line", () => {
		const line = renderGardenChat(empty(), { hasIndex: true, learned: ["Left out 1 suggestion you turned down before; `/garden-restore` brings it back."], scope: note(INDEX) });
		expect(line).toContain("not a copy of another note. Left out 1 suggestion you turned down before;");
		expect(line).not.toContain("\n");
	});

	it("does not claim to have asked whether a daily note is an orphan or a stub", () => {
		expect(checkedNoteList(allChecksOn(), { daily: true })).toBe("no broken links, no unlinked mentions and not a copy of another note");
		expect(renderGardenChat(empty(), { hasIndex: true, scope: { kind: "note", path: DAILY, daily: true } })).toBe("**Check of [[Daily/2026-12-01]]** — nothing to suggest: no broken links, no unlinked mentions and not a copy of another note.");
	});

	it("with every check of a note off it says that nothing was checked, not that the note is clean", () => {
		const line = renderGardenChat(empty(), { off: ["moved", "ghost", "mentions", "duplicates", "orphans", "stubs"], scope: note(INDEX) });
		expect(line).toContain("nothing was checked: every check that applies to one note is turned off.");
		expect(line).not.toContain("nothing to suggest");
	});

	it("a note with findings gets the sections of /garden under a first line that names the note", async () => {
		const { raw } = await whole();
		const text = renderGardenChat(scopeReport(raw, note(LECTURE), 1), { hasIndex: true, scope: note(LECTURE) });
		expect(text.split("\n")[0]).toBe(
			"**Check of [[Courses/ML/Lecture 1]]** — Nothing has been changed or written. The buttons below act on what is listed here (each change is shown as a diff first), or tell me what to do with any of it.",
		);
		expect(text).toContain("**Broken links (2)**");
		expect(text).toContain("- [[Courses/ML/Lecture 1]] links to `[[Old/x1]]` — it is now [[New/x1]]");
		expect(text).toContain("**Unlinked mentions (1)**");
		expect(text).toContain("- [[Courses/ML/Lecture 1]] mentions [[Projects/Chess Robot]] once without linking");
		expect(text).not.toContain("Other/");
		expect(text).not.toContain("Vault suggestions");
	});

	it("a folder is named with the number of notes checked, and a clean one says so", async () => {
		const { raw } = await whole();
		const text = renderGardenChat(scopeReport(raw, folder("Courses/ML"), 5), { hasIndex: true, scope: folder("Courses/ML") });
		expect(text.split("\n")[0]).toMatch(/^\*\*Check of the folder `Courses\/ML`\*\* — checked 5 notes\. Nothing has been changed or written\./);
		expect(text).toContain("**Orphans (1)**");
		expect(renderGardenChat(empty({ notes: 1 }), { hasIndex: true, scope: folder("Archive") })).toBe(
			"**Check of the folder `Archive`** — checked 1 note and found nothing to suggest: no broken links, orphans, unlinked mentions, stubs, full inboxes or duplicates. The folder is clean.",
		);
	});

	it("a long list of a folder says to check again, not to run /garden", () => {
		const broken = Array.from({ length: CHAT_CAP + 3 }, (_, i) => ({ path: `F/${i}.md`, target: `Gone/${i}` }));
		const scoped = renderGardenChat(empty({ broken, notes: 18 }), { hasIndex: true, scope: folder("F") });
		expect(scoped).toContain("- …and 3 more; check again once these are dealt with.");
		expect(renderGardenChat(empty({ broken, notes: 18 }), { hasIndex: true })).toContain("- …and 3 more; run /garden again once these are dealt with.");
	});
});

/** What the chat was handed. */
interface Shown {
	markdown: string;
	fixes: GardenFix[];
	report: GardenReport;
	legacy: boolean;
	dismissable: GardenCheck[];
	scoped?: { user: string; homes?: OrphanOffer };
}

const shownNotices = (Notice as unknown as { shown: string[] }).shown;

/** The plugin's own code against a stand-in for Obsidian and the chat. Neither a model nor an agent is there to be called. */
function standIn(opts: { active?: string | null; learning?: boolean; autoApprove?: boolean; gardenChecks?: Partial<GardenChecks>; excludedFolders?: string[]; conventionsNote?: string; busy?: boolean } = {}) {
	const vault = new FakeVault(NOTES);
	const untouchable = (what: string) =>
		new Proxy(
			{},
			{
				get: (_t, prop) => {
					throw new Error(`${what}.${String(prop)} was used: the model is not needed for this`);
				},
			},
		);
	const shown: Shown[] = [];
	const sent: string[] = [];
	const prefilled: string[] = [];
	let saves = 0;
	let activated = 0;
	const view = {
		showGardenReport: async (markdown: string, fixes: GardenFix[], report: GardenReport, legacy: boolean, dismissable: GardenCheck[] = [], scoped?: Shown["scoped"]) => {
			if (opts.busy) return false;
			shown.push({ markdown, fixes, report, legacy, dismissable, scoped });
			return true;
		},
		send: async (m: string) => void sent.push(m),
		prefill: (m: string) => void prefilled.push(m),
	} as unknown as AgentView;
	const active = opts.active ?? null;
	const p = bare(LocalVaultAgentPlugin, {
		settings: {
			gardenLearning: opts.learning ?? true,
			semanticSearch: false,
			conventionsNote: opts.conventionsNote ?? "",
			dailyInboxHeading: "Capture",
			excludedFolders: opts.excludedFolders ?? [],
			autoApproveEdits: opts.autoApprove ?? false,
			...(opts.gardenChecks ? { gardenChecks: opts.gardenChecks } : {}),
		},
		index: { ready: false },
		vault,
		undo: new UndoStack(),
		dailyFolder: "Daily",
		gardenMemory: emptyMemory(),
		gardenFile: { write: async () => void saves++ },
		app: {
			workspace: { getActiveFile: () => (active ? { path: active, extension: active.split(".").pop() } : null) },
			vault: {
				getFileByPath: () => null,
				adapter: {
					write: async () => {
						saves++;
					},
				},
			},
		},
		activateView: async () => {
			activated++;
			return view;
		},
		agent: untouchable("agent"),
		client: untouchable("client"),
	});
	return { p, vault, view, shown, sent, prefilled, saves: () => saves, activated: () => activated };
}

/** The diff dialog, answered with one of its buttons. */
const answer = (how: "approve" | "reject") =>
	vi.spyOn(ApprovalModal.prototype, "open").mockImplementation(function (this: ApprovalModal) {
		Object.assign(this, { contentEl: { empty: () => {} }, close: () => this.onClose() });
		(this as unknown as { finish(d: "approve" | "reject"): void }).finish(how);
	});

describe("Check this note, through the plugin", () => {
	beforeEach(() => {
		shownNotices.length = 0;
	});
	afterEach(() => vi.restoreAllMocks());

	it("reports the open note's findings with the buttons of /garden, and nothing about any other note", async () => {
		const h = standIn({ active: LECTURE });
		await h.p.checkNote(h.view);
		expect(h.shown).toHaveLength(1);
		const s = h.shown[0]!;
		expect(new Set(places(s.report))).toEqual(new Set([LECTURE]));
		expect(s.markdown).toContain("**Check of [[Courses/ML/Lecture 1]]**");
		expect(s.markdown).not.toContain("Other/");
		expect(s.markdown).not.toContain("Stray");
		expect(s.fixes.map((f) => f.label)).toEqual(["Repoint 1 moved link", "Link 1 mention"]);
		// A ghost link and a mention can be turned off from the report, as under /garden.
		expect(s.dismissable).toEqual(["ghost", "mentions"]);
		expect(s.legacy).toBe(false);
		expect(s.scoped).toEqual({ user: "Check this note: [[Courses/ML/Lecture 1]]", homes: undefined });
		expect(shownNotices).toEqual([]);
	});

	it("the note that was right-clicked is checked, not the one that is open", async () => {
		const h = standIn({ active: LECTURE });
		await h.p.checkNote(null, TINY);
		expect(h.activated()).toBe(1);
		const s = h.shown[0]!;
		expect(s.report.stubs).toEqual([{ path: TINY, chars: 16 }]);
		expect(places(s.report)).toEqual([TINY]);
		expect(s.scoped?.user).toBe("Check this note: [[Courses/ML/Tiny]]");
		// A stub has no button: only the user knows what belongs there.
		expect(s.fixes).toEqual([]);
	});

	it("a clean note is said to be clean in one line, with no buttons", async () => {
		const h = standIn({ active: INDEX });
		await h.p.checkNote(h.view);
		const s = h.shown[0]!;
		expect(s.markdown).toBe("**Check of [[Courses/ML/Index]]** — nothing to suggest: no broken links, no unlinked mentions, not an orphan, not a stub and not an exact copy of another note.");
		expect(s.fixes).toEqual([]);
		expect(s.dismissable).toEqual([]);
		expect(s.scoped?.homes).toBeUndefined();
	});

	it("with no note open it says so, and the chat is not opened", async () => {
		const h = standIn({ active: null });
		await h.p.checkNote();
		expect(shownNotices).toEqual([t("notice.check.noNote")]);
		expect(h.shown).toEqual([]);
		expect(h.activated()).toBe(0);
		// A picture or a PDF in the active tab is no note either.
		const pdf = standIn({ active: "Slides/Deck.pdf" });
		await pdf.p.checkNote();
		expect(shownNotices).toEqual([t("notice.check.noNote"), t("notice.check.noNote")]);
		expect(pdf.shown).toEqual([]);
	});

	it("a file that is not a note is not checked", async () => {
		const h = standIn();
		await h.p.checkNote(null, "Slides/Deck.pdf");
		expect(shownNotices).toEqual([t("notice.check.notNote")]);
		expect(h.shown).toEqual([]);
	});

	it("a note in an excluded folder is not checked, and the conventions note is said to be left out", async () => {
		const h = standIn({ active: LECTURE, excludedFolders: ["Courses/ML"] });
		const read = vi.spyOn(h.vault, "read");
		await h.p.checkNote(h.view);
		expect(shownNotices).toEqual([t("notice.excludedNote")]);
		expect(h.shown).toEqual([]);
		expect(read).not.toHaveBeenCalled();

		const c = standIn({ active: INDEX, conventionsNote: "Courses/ML/Index" });
		await c.p.checkNote();
		expect(shownNotices).toEqual([t("notice.excludedNote"), t("notice.check.leftOut")]);
		expect(c.shown).toEqual([]);
		expect(c.activated()).toBe(0);
	});

	it("an orphan is told where its home would be at once, with the proposal's own button in place of the report's", async () => {
		const h = standIn({ active: ALONE, autoApprove: true });
		await h.p.checkNote(h.view);
		const s = h.shown[0]!;
		expect(s.report.orphans).toEqual([ALONE]);
		expect(s.markdown).toContain("**Orphans (1)**");
		expect(s.markdown).toContain("- [[Courses/ML/Alone]] ← [[Courses/ML/Index]] — the hub of its folder");
		expect(s.markdown).not.toContain("Stray");
		expect(s.fixes.map((f) => f.action)).not.toContain("orphans");
		expect(s.scoped?.homes?.proposal?.homes).toEqual([{ orphan: ALONE, home: INDEX, evidence: "hub" }]);
		// Nothing was changed by the check; the button under it adds the link as a diff.
		expect(await h.vault.read(INDEX)).toBe(NOTES[INDEX]);
		const result = await h.p.applyOrphanLinks(s.scoped!.homes!.proposal!.homes, 3, "chat");
		expect(result).toContain("1 note changed");
		expect(await h.vault.read(INDEX)).toContain("- [[Courses/ML/Alone]]");
		expect(h.p.gardenMemory.sections.orphans).toEqual({ shown: 0, acted: 1 });
	});

	it("checks that are turned off are left out and named", async () => {
		const h = standIn({ active: LECTURE, gardenChecks: { ghost: false, mentions: false } });
		await h.p.checkNote(h.view);
		const s = h.shown[0]!;
		expect(s.report.broken.map((b) => b.target)).toEqual(["Old/x1"]);
		expect(s.report.mentions).toEqual([]);
		expect(s.markdown).toContain("**Moved links (1)**");
		expect(s.markdown).toContain("Not checked, as you asked: links to notes that do not exist, unlinked mentions.");
		expect(s.fixes.map((f) => f.action)).toEqual(["repair-links"]);

		const o = standIn({ active: ALONE, gardenChecks: { orphans: false } });
		await o.p.checkNote(o.view);
		expect(o.shown[0]!.markdown).toBe(
			'**Check of [[Courses/ML/Alone]]** — nothing to suggest: no broken links, no unlinked mentions, not a stub and not an exact copy of another note. Not checked, as you asked: orphans. Say "check orphans again" or see Settings → Agent to turn it back on.',
		);
		expect(o.shown[0]!.scoped?.homes).toBeUndefined();
	});

	it("a check is not recorded as a report: nothing is counted as seen and nothing is saved", async () => {
		const h = standIn({ active: LECTURE });
		await h.p.checkNote(h.view);
		expect(h.p.gardenMemory).toEqual(emptyMemory());
		expect(h.saves()).toBe(0);
		// ...and after a /garden, the report it left for the next one to compare with stays as it was.
		await h.p.suggestImprovements(h.view);
		const after = cloneMemory(h.p.gardenMemory);
		expect(after.last?.broken).toHaveLength(4);
		const saved = h.saves();
		await h.p.checkNote(h.view);
		await h.p.checkFolder("Courses/ML", h.view);
		expect(h.p.gardenMemory).toEqual(after);
		expect(h.saves()).toBe(saved);
	});

	it("Reject on a diff from a check is remembered, by the next check and by /garden", async () => {
		const h = standIn({ active: LECTURE });
		await h.p.checkNote(h.view);
		answer("reject");
		const result = await h.p.applyGardenAction("link-mentions", h.shown[0]!.report, 3, "chat");
		expect(result).toContain("I will not suggest the change to [[Courses/ML/Lecture 1]] again");
		expect(h.p.gardenMemory.dismissed.map((d) => d.key)).toEqual([mentionKey({ path: LECTURE, target: ROBOT })]);
		expect(await h.vault.read(LECTURE)).toBe(NOTES[LECTURE]);

		await h.p.checkNote(h.view);
		const again = h.shown[1]!;
		expect(again.report.mentions).toEqual([]);
		expect(again.markdown).toContain("*Left out 1 suggestion you turned down before; `/garden-restore` brings it back.*");
		expect(again.fixes.map((f) => f.action)).toEqual(["repair-links"]);

		await h.p.suggestImprovements(h.view);
		expect(h.shown[2]!.report.mentions.map((m) => m.path)).toEqual(["Other/B.md"]);
	});

	it("an approved fix from a check changes that note only, can be undone, and teaches the folder rename", async () => {
		const h = standIn({ active: LECTURE });
		await h.p.checkNote(h.view);
		answer("approve");
		const result = await h.p.applyGardenAction("repair-links", h.shown[0]!.report, 5, "chat");
		expect(result).toContain("Done, without the model: 1 note changed.");
		expect(await h.vault.read(LECTURE)).toContain("[[New/x1]] and [[Ideas/Not written yet]]");
		for (const other of ["Other/B.md", "Courses/MLX/Near.md"]) expect(await h.vault.read(other)).toBe(NOTES[other]);
		expect(h.p.undo.list().map((c) => [c.path, c.turn, c.chat])).toEqual([[LECTURE, 5, "chat"]]);
		expect(h.p.gardenMemory.renames).toEqual([{ from: "Old", to: "New", evidence: 1, at: expect.any(String) as string }]);
		expect(h.p.gardenMemory.sections.broken).toEqual({ shown: 0, acted: 1 });
	});

	it("with learning off what was turned down is not applied", async () => {
		const h = standIn({ active: LECTURE, learning: false });
		h.p.gardenMemory.dismissed.push({ key: mentionKey({ path: LECTURE, target: ROBOT }), label: "x", at: "2026-12-01" });
		await h.p.checkNote(h.view);
		expect(h.shown[0]!.report.mentions).toHaveLength(1);
		expect(h.shown[0]!.markdown).not.toContain("Left out");
	});

	it("while the chat is busy nothing is shown, as for /garden", async () => {
		const h = standIn({ active: LECTURE, busy: true });
		await h.p.checkNote(h.view);
		expect(h.shown).toEqual([]);
		expect(h.p.gardenMemory).toEqual(emptyMemory());
	});
});

describe("Check this folder, through the plugin", () => {
	beforeEach(() => {
		shownNotices.length = 0;
	});

	it("is the report of /garden for the notes of that folder, with its buttons", async () => {
		const h = standIn({ active: "Other/B.md" });
		await h.p.checkFolder("Courses/ML");
		expect(h.activated()).toBe(1);
		const s = h.shown[0]!;
		expect(s.markdown.split("\n")[0]).toMatch(/^\*\*Check of the folder `Courses\/ML`\*\* — checked 5 notes\./);
		expect(places(s.report).filter((p) => !p.startsWith("Courses/ML/") && p !== KEPT)).toEqual([]);
		expect(s.fixes.map((f) => f.action)).toEqual(["repair-links", "link-mentions", "remove-copies", "orphans"]);
		expect(s.scoped).toEqual({ user: "Check this folder: Courses/ML", homes: undefined });
		expect(s.markdown).not.toContain("Other/");
		expect(s.markdown).not.toContain("MLX");
	});

	it("an excluded folder is not checked, a folder with an excluded folder inside is checked without it, an empty one says so", async () => {
		const h = standIn({ excludedFolders: ["Courses/ML"] });
		await h.p.checkFolder("Courses/ML/Week 2");
		expect(shownNotices).toEqual([t("notice.excludedFolder")]);
		expect(h.shown).toEqual([]);
		await h.p.checkFolder("Courses");
		expect(h.shown[0]!.markdown.split("\n")[0]).toContain("checked 1 note.");
		expect(places(h.shown[0]!.report).filter((p) => p.startsWith("Courses/ML/"))).toEqual([]);
		await h.p.checkFolder("Nothing here");
		expect(shownNotices).toEqual([t("notice.excludedFolder"), t("notice.check.emptyFolder")]);
		expect(h.shown).toHaveLength(1);
	});

	it("the top of the vault is the whole vault", async () => {
		const h = standIn();
		await h.p.checkFolder("/");
		const s = h.shown[0]!;
		expect(s.report.orphans).toEqual([ALONE, "Other/Stray.md"]);
		expect(s.report.inboxes).toEqual([{ path: DAILY, lines: 3 }]);
		expect(s.markdown.split("\n")[0]).toContain(`**Check of the folder \`/\`** — checked ${Object.keys(NOTES).length} notes.`);
	});
});

describe("/check in the chat", () => {
	it("is a command of the chat, found by its name before the other commands that contain it", () => {
		expect(parseSlash("/check")?.id).toBe("check");
		expect(parseSlash("/check this please")?.id).toBe("check");
		expect(matchCommands("check")[0]?.id).toBe("check");
		expect(parseSlash("/garden-checks")?.id).toBe("garden-checks");
	});

	it("runs the plugin's check of the open note for this chat, and does not wait for the model", async () => {
		const calls: unknown[] = [];
		const v = Object.create(AgentView.prototype) as { runSlash(id: string): Promise<void>; mustWait(text: string): boolean } & Record<string, unknown>;
		v.plugin = { busy: { busy: true }, checkNote: async (view: unknown) => void calls.push(view) };
		v.running = false;
		v.gardening = false;
		v.quizBusy = false;
		v.quiz = null;
		expect(v.mustWait("/check")).toBe(false);
		await v.runSlash("check");
		expect(calls).toEqual([v]);
	});
});

/** A stand-in for the elements the chat draws a report into: it keeps the buttons, so a test can press one. */
interface FakeEl {
	text: string;
	disabled: boolean;
	children: FakeEl[];
	createDiv(o?: { text?: string }): FakeEl;
	createEl(tag: string, o?: { text?: string }): FakeEl;
	createSpan(o?: { text?: string }): FakeEl;
	setAttribute(): void;
	addEventListener(type: string, fn: () => void): void;
	click(): void;
}

function fakeEl(text = ""): FakeEl {
	let handler: (() => void) | null = null;
	const el: FakeEl = {
		text,
		disabled: false,
		children: [],
		createDiv: (o) => el.createEl("div", o),
		createSpan: (o) => el.createEl("span", o),
		createEl: (_tag, o) => {
			const child = fakeEl(o?.text ?? "");
			el.children.push(child);
			return child;
		},
		setAttribute: () => undefined,
		addEventListener: (_type, fn) => {
			handler = fn;
		},
		click: () => handler?.(),
	};
	return el;
}

const buttons = (el: FakeEl): FakeEl[] => el.children.flatMap((c) => [...(c.text ? [c] : []), ...buttons(c)]);

describe("the chat draws a check", () => {
	function chat() {
		const root = fakeEl();
		const exchanges: [string, string][] = [];
		const added: unknown[] = [];
		const v = Object.create(AgentView.prototype) as Record<string, unknown> & {
			showGardenReport(markdown: string, fixes: GardenFix[], report: GardenReport, legacy: boolean, dismissable?: GardenCheck[], scoped?: { user: string; homes?: OrphanOffer }): Promise<boolean>;
		};
		v.running = false;
		v.gardening = false;
		v.conversation = { messages: [], id: "chat-1" };
		v.queue = { size: 0 };
		v.scrollToBottom = () => undefined;
		v.appendExchange = async (user: string, markdown: string) => {
			exchanges.push([user, markdown]);
			return exchanges.length === 1 ? root : fakeEl();
		};
		v.plugin = {
			settings: { excludedFolders: [] },
			undo: new UndoStack(),
			applyOrphanLinks: async (homes: unknown, turn: number, id: string) => {
				added.push([homes, turn, id]);
				return "Done.";
			},
		};
		return { v, root, exchanges, added };
	}
	const report: GardenReport = { generated: "2026-12-04", notes: 1, broken: [], orphans: [ALONE], mentions: [], stubs: [], inboxes: [], duplicates: [] };
	const homes: OrphanOffer = {
		proposal: { homes: [{ orphan: ALONE, home: INDEX, evidence: "hub" }], homeless: [], settled: [], withheld: 0, semantic: false, candidates: {} },
		ask: null,
	};

	it("under the line the user is shown as having asked, with the button that adds the orphan's link", async () => {
		const c = chat();
		expect(await c.v.showGardenReport("the check", [], report, false, ["orphans"], { user: "Check this note: [[Courses/ML/Alone]]", homes })).toBe(true);
		expect(c.exchanges).toEqual([["Check this note: [[Courses/ML/Alone]]", "the check"]]);
		expect(buttons(c.root).map((b) => b.text)).toEqual(["Add this link", "Don't check these again:", "orphans"]);
		buttons(c.root)[0]!.click();
		await new Promise((r) => setTimeout(r, 0));
		expect(c.added).toEqual([[homes.proposal!.homes, 0, "chat-1"]]);
		expect(c.exchanges[1]).toEqual(["Add this link", "Done."]);
	});

	it("a report of /garden is drawn as before", async () => {
		const c = chat();
		await c.v.showGardenReport("the report", [{ action: "orphans", label: "Suggest links for orphans" }], report, false);
		expect(c.exchanges).toEqual([["/garden", "the report"]]);
		expect(buttons(c.root).map((b) => b.text)).toEqual(["Suggest links for orphans"]);
	});
});
