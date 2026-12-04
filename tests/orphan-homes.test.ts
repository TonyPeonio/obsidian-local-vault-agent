import { afterEach, describe, expect, it, vi } from "vitest";
import { ApprovalModal } from "../src/approval-modal";
import { applyChecks, normalizeChecks } from "../src/garden-checks";
import { describeMemory, emptyMemory, mentionKey, mentionTargetKey, orphanHomeKey, pruneExcluded } from "../src/garden-memory";
import { CHAT_CAP, findMention, gardenFixes, gardenVault, planGardenAction, renderGardenChat, renderPlanResult, type GardenFix, type GardenReport } from "../src/gardener";
import LocalVaultAgentPlugin from "../src/main";
import {
	HOME_LEAD,
	HUB_LEAD,
	HUB_MIN_LINKS,
	MIN_HOME_SIMILARITY,
	addLinksLabel,
	addRelatedLinks,
	orphanModelPrompt,
	planOrphanLinks,
	proposeOrphanHomes,
	renderOrphanProposal,
	type OrphanHome,
} from "../src/orphan-homes";
import { UndoStack } from "../src/undo";
import type { AgentView } from "../src/view";
import { FakeOllama, FakeVault } from "./fakes";

/**
 * "Suggest links for orphans" without the model: where an orphan belongs is read off the vault
 * (a note that names it, the hub of its folder, the closest note by meaning), shown as a proposal,
 * and added as one diff per home note.
 */

const body = "Some text that is long enough not to be a stub at all, with several more words in it. ";

/** A unit vector at `degrees` in a plane: two of them have the cosine of the angle between them. */
const vec = (degrees: number) => new Float32Array([Math.cos((degrees * Math.PI) / 180), Math.sin((degrees * Math.PI) / 180)]);
/** The angle whose cosine is `similarity`. */
const apart = (similarity: number) => (Math.acos(similarity) * 180) / Math.PI;

const pairs = (homes: OrphanHome[]) => homes.map((h) => `${h.orphan} <- ${h.home} (${h.evidence})`);

/** Two notes that link to each other, so neither is an orphan. */
const linkedPair = { "Notes/Alpha.md": `${body}[[Beta]]`, "Notes/Beta.md": `${body}[[Alpha]]` };

describe("each kind of evidence, strongest first", () => {
	/** An orphan with all three: a note names it, its folder has a folder note, and a note is close by meaning. */
	const notes = {
		...linkedPair,
		"Projects/Chess Robot.md": `${body}The gantry moves pieces.`,
		"Log.md": `${body}Worked on the Chess Robot today. See [[Alpha]].`,
		"Projects/Projects.md": `${body}Everything that is being built. [[Alpha]]`,
		"Ideas/Gantry.md": `${body}A gantry is a frame. [[Alpha]]`,
	};
	const vectors = new Map([
		["Projects/Chess Robot.md", vec(0)],
		["Ideas/Gantry.md", vec(apart(0.86))],
		["Log.md", vec(80)],
		["Projects/Projects.md", vec(85)],
	]);
	const orphan = "Projects/Chess Robot.md";

	it("a note that names the orphan in its prose comes first", async () => {
		const p = await proposeOrphanHomes(new FakeVault(notes), [orphan], { noteVectors: vectors });
		expect(pairs(p.homes)).toEqual(["Projects/Chess Robot.md <- Log.md (mention)"]);
		expect(renderOrphanProposal(p)).toContain("- [[Projects/Chess Robot]] ← [[Log]] — mentions it by name");
		expect(p.homeless).toEqual([]);
	});

	it("then the hub of its folder", async () => {
		const p = await proposeOrphanHomes(new FakeVault({ ...notes, "Log.md": `${body}Nothing about it. [[Alpha]]` }), [orphan], { noteVectors: vectors });
		expect(pairs(p.homes)).toEqual(["Projects/Chess Robot.md <- Projects/Projects.md (hub)"]);
		expect(renderOrphanProposal(p)).toContain("- [[Projects/Chess Robot]] ← [[Projects/Projects]] — the hub of its folder");
	});

	it("then the closest note by meaning, with how close", async () => {
		const { "Projects/Projects.md": _hub, ...rest } = notes;
		const p = await proposeOrphanHomes(new FakeVault({ ...rest, "Log.md": `${body}Nothing about it. [[Alpha]]` }), [orphan], { noteVectors: vectors });
		expect(pairs(p.homes)).toEqual(["Projects/Chess Robot.md <- Ideas/Gantry.md (meaning)"]);
		expect(renderOrphanProposal(p)).toContain("- [[Projects/Chess Robot]] ← [[Ideas/Gantry]] — closest by meaning (86%)");
	});

	it("and otherwise no good home: below the similarity, or without the index", async () => {
		const { "Projects/Projects.md": _hub, ...rest } = notes;
		const vault = new FakeVault({ ...rest, "Log.md": `${body}Nothing about it. [[Alpha]]` });
		const far = new Map(vectors).set("Ideas/Gantry.md", vec(apart(MIN_HOME_SIMILARITY - 0.01)));
		const below = await proposeOrphanHomes(vault, [orphan], { noteVectors: far });
		expect(below.homes).toEqual([]);
		expect(below.homeless).toEqual([orphan]);
		expect(renderOrphanProposal(below)).toBe("**Links for orphans** — worked out from your vault, without the model. Nothing has been changed.\n\nNo good home for [[Projects/Chess Robot]].");
		// At the similarity itself it is a home.
		const at = await proposeOrphanHomes(vault, [orphan], { noteVectors: new Map(vectors).set("Ideas/Gantry.md", vec(apart(MIN_HOME_SIMILARITY + 0.001))) });
		expect(at.homes).toHaveLength(1);
		const none = await proposeOrphanHomes(vault, [orphan]);
		expect(none.homeless).toEqual([orphan]);
		expect(none.semantic).toBe(false);
		expect(renderOrphanProposal(none)).toContain("No good home for [[Projects/Chess Robot]]. Closeness by meaning was not used: semantic search is off or its index is not ready.");
		expect(addLinksLabel(none)).toBe("");
	});

	it("the similarity asked for sits between 'related' (0.6) and 'possibly the same text' (0.9)", () => {
		expect(MIN_HOME_SIMILARITY).toBeGreaterThan(0.6);
		expect(MIN_HOME_SIMILARITY).toBeLessThan(0.9);
	});
});

describe("a note that names the orphan", () => {
	it("a single ordinary word is not a name, as for unlinked mentions", async () => {
		const vault = new FakeVault({
			...linkedPair,
			"School/Classes.md": `${body}My timetable.`,
			"School/Immunology.md": `${body}Lecture notes.`,
			"Tools/GenKIC.md": `${body}A mover.`,
			"Log.md": `${body}Two classes today, then Immunology, then I used GenKIC. [[Alpha]]`,
		});
		const p = await proposeOrphanHomes(vault, ["School/Classes.md", "School/Immunology.md", "Tools/GenKIC.md"]);
		expect(pairs(p.homes)).toEqual(["Tools/GenKIC.md <- Log.md (mention)"]);
		expect(p.homeless).toEqual(["School/Classes.md", "School/Immunology.md"]);
	});

	it("a capitalised name is matched as written, and only in prose", async () => {
		const vault = new FakeVault({
			...linkedPair,
			"Courses/Machine Learning.md": `${body}The course.`,
			"A.md": `${body}I like machine learning in general. [[Alpha]]`,
			"B.md": `${body}\n\n# Machine Learning\n\n\`Machine Learning\` and https://x.example/Machine Learning [[Alpha]]`,
			"C.md": `${body}Signed up for Machine Learning. [[Alpha]]`,
		});
		const p = await proposeOrphanHomes(vault, ["Courses/Machine Learning.md"]);
		expect(pairs(p.homes)).toEqual(["Courses/Machine Learning.md <- C.md (mention)"]);
	});

	it("the note that names it most often is the home; a name two notes share is nobody's", async () => {
		const vault = new FakeVault({
			...linkedPair,
			"Projects/Chess Robot.md": body,
			"Once.md": `${body}The Chess Robot. [[Alpha]]`,
			"Twice.md": `${body}The Chess Robot and again the Chess Robot. [[Alpha]]`,
		});
		expect(pairs((await proposeOrphanHomes(vault, ["Projects/Chess Robot.md"])).homes)).toEqual(["Projects/Chess Robot.md <- Twice.md (mention)"]);
		vault.seed("Old/Chess Robot.md", body);
		expect((await proposeOrphanHomes(vault, ["Projects/Chess Robot.md"])).homes).toEqual([]);
	});
});

describe("the hub of the folder", () => {
	const orphan = "Clubs/MEAL Club.md";
	const base = { ...linkedPair, [orphan]: `${body}We cook.` };
	const hubOf = async (extra: Record<string, string>, o = orphan) => pairs((await proposeOrphanHomes(new FakeVault({ ...base, ...extra }), [o])).homes);

	it("a folder note inside the folder, or beside it", async () => {
		expect(await hubOf({ "Clubs/Clubs.md": `${body}[[Alpha]]` })).toEqual(["Clubs/MEAL Club.md <- Clubs/Clubs.md (hub)"]);
		expect(await hubOf({ "Clubs.md": `${body}[[Alpha]]` })).toEqual(["Clubs/MEAL Club.md <- Clubs.md (hub)"]);
		// Inside wins over beside, and both over an index note.
		expect(await hubOf({ "Clubs.md": `${body}[[Alpha]]`, "Clubs/Clubs.md": `${body}[[Alpha]]`, "Clubs/Index.md": `${body}[[Alpha]]` })).toEqual(["Clubs/MEAL Club.md <- Clubs/Clubs.md (hub)"]);
	});

	it("an index note by one of its usual names", async () => {
		for (const name of ["Index", "Home", "MOC", "README", "Overview", "Clubs Notes", "clubs moc", "00 Index", "_index"]) {
			expect(await hubOf({ [`Clubs/${name}.md`]: `${body}[[Alpha]]` }), name).toEqual([`Clubs/MEAL Club.md <- Clubs/${name}.md (hub)`]);
		}
		// Not any note that merely has such a word in its name.
		expect(await hubOf({ "Clubs/Index of forbidden books.md": `${body}[[Alpha]]`, "Clubs/Meeting Notes.md": `${body}[[Alpha]]` })).toEqual([]);
	});

	it("the nearest parent folder that has one, but not the vault root for a note in a folder", async () => {
		const deep = "Work/REU/Project/Brainstorming.md";
		const notes = { [deep]: body, "Work/Work.md": `${body}[[Alpha]]`, "Home.md": `${body}[[Alpha]]` };
		expect(await hubOf(notes, deep)).toEqual(["Work/REU/Project/Brainstorming.md <- Work/Work.md (hub)"]);
		expect(await hubOf({ ...notes, "Work/REU/REU.md": `${body}[[Alpha]]` }, deep)).toEqual(["Work/REU/Project/Brainstorming.md <- Work/REU/REU.md (hub)"]);
		const { "Work/Work.md": _work, ...rootOnly } = notes;
		expect(await hubOf(rootOnly, deep)).toEqual([]);
		// A note at the top of the vault has the root as its folder.
		expect(await hubOf({ "Master Task List.md": body, "Home.md": `${body}[[Alpha]]` }, "Master Task List.md")).toEqual(["Master Task List.md <- Home.md (hub)"]);
	});

	it(`failing a name: the note the folder's notes gather on, with at least ${HUB_MIN_LINKS} of them and ${HUB_LEAD} times the runner-up`, async () => {
		const members = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`Clubs/Member ${i + 1}.md`, `${body}[[Roster]]`]));
		// Three notes of the folder link to Roster and to nothing else there.
		expect(await hubOf({ "Clubs/Roster.md": body, ...members(3) })).toEqual(["Clubs/MEAL Club.md <- Clubs/Roster.md (hub)"]);
		// Two are ordinary cross-references.
		expect(await hubOf({ "Clubs/Roster.md": body, ...members(2) })).toEqual([]);
		// Links out count like links in.
		expect(await hubOf({ "Clubs/Roster.md": `${body}[[Member 1]] [[Member 2]] [[Member 3]]`, "Clubs/Member 1.md": body, "Clubs/Member 2.md": body, "Clubs/Member 3.md": body })).toEqual(["Clubs/MEAL Club.md <- Clubs/Roster.md (hub)"]);
		// A rival with more than half as many: neither is "the" hub.
		expect(
			await hubOf({
				"Clubs/Roster.md": body,
				"Clubs/Budget.md": body,
				"Clubs/Member 1.md": `${body}[[Roster]] [[Budget]]`,
				"Clubs/Member 2.md": `${body}[[Roster]] [[Budget]]`,
				"Clubs/Member 3.md": `${body}[[Roster]]`,
			}),
		).toEqual([]);
		// Links to notes outside the folder do not make a note the folder's hub.
		expect(await hubOf({ "Clubs/Roster.md": `${body}[[Alpha]] [[Beta]] [[Outside]]`, "Outside.md": `${body}[[Alpha]]` })).toEqual([]);
	});
});

describe("what is never proposed", () => {
	it("another orphan, listed or not, unless it is the hub of this one's folder", async () => {
		const vault = new FakeVault({
			...linkedPair,
			"Projects/Chess Robot.md": body,
			// Names the orphan, but is an orphan itself.
			"Loose.md": `${body}The Chess Robot again.`,
			"Clubs/MEAL Club.md": body,
			// A folder note nothing links to yet: an orphan, and still the hub.
			"Clubs/Clubs.md": `${body}About the clubs.`,
		});
		const listed = await proposeOrphanHomes(vault, ["Clubs/Clubs.md", "Clubs/MEAL Club.md", "Loose.md", "Projects/Chess Robot.md"]);
		expect(pairs(listed.homes)).toEqual(["Clubs/MEAL Club.md <- Clubs/Clubs.md (hub)"]);
		expect(listed.homeless).toEqual(["Clubs/Clubs.md", "Loose.md", "Projects/Chess Robot.md"]);
		// The report listed fewer than there are: the unlisted orphan is no home either.
		const cut = await proposeOrphanHomes(vault, ["Projects/Chess Robot.md"]);
		expect(cut.homes).toEqual([]);
	});

	it("two orphans pointing at each other", async () => {
		const vault = new FakeVault({ ...linkedPair, "Clubs/Clubs.md": body, "Clubs/Index.md": body, "Clubs/MEAL Club.md": body });
		const p = await proposeOrphanHomes(vault, ["Clubs/Clubs.md", "Clubs/Index.md", "Clubs/MEAL Club.md"]);
		// The folder note is the hub; it gets no home from the notes it is the home of.
		expect(pairs(p.homes)).toEqual(["Clubs/Index.md <- Clubs/Clubs.md (hub)", "Clubs/MEAL Club.md <- Clubs/Clubs.md (hub)"]);
		expect(p.homeless).toEqual(["Clubs/Clubs.md"]);
		for (const h of p.homes) expect(p.homes.some((other) => other.orphan === h.home && other.home === h.orphan)).toBe(false);
	});

	it("the orphan itself", async () => {
		const vault = new FakeVault({ ...linkedPair, "Projects/Chess Robot.md": `${body}This is the Chess Robot.`, "Clubs/Clubs.md": body });
		const p = await proposeOrphanHomes(vault, ["Clubs/Clubs.md", "Projects/Chess Robot.md"], { noteVectors: new Map([["Projects/Chess Robot.md", vec(0)], ["Clubs/Clubs.md", vec(0)]]) });
		expect(p.homes).toEqual([]);
	});

	it("a note in an excluded folder or the conventions note, whatever the evidence", async () => {
		const notes = {
			...linkedPair,
			"Projects/Chess Robot.md": body,
			"Private/Diary.md": `${body}The Chess Robot. [[Alpha]]`,
			"Conventions.md": `${body}The Chess Robot. [[Alpha]]`,
			"Projects/Projects.md": `${body}[[Alpha]]`,
		};
		const vectors = new Map([["Projects/Chess Robot.md", vec(0)], ["Private/Diary.md", vec(1)], ["Conventions.md", vec(2)]]);
		const exclude = (p: string) => p.startsWith("Private/") || p === "Conventions.md";
		const p = await proposeOrphanHomes(new FakeVault(notes), ["Projects/Chess Robot.md"], { exclude, noteVectors: vectors });
		expect(pairs(p.homes)).toEqual(["Projects/Chess Robot.md <- Projects/Projects.md (hub)"]);
		// An excluded folder note is no hub, and an excluded note no home by meaning.
		const { "Projects/Projects.md": _hub, ...rest } = notes;
		const hidden = await proposeOrphanHomes(new FakeVault({ ...rest, "Private/Chess Robot Notes.md": body }), ["Projects/Chess Robot.md"], { exclude: (p) => exclude(p) || p === "Projects/Projects.md", noteVectors: vectors });
		expect(hidden.homes).toEqual([]);
		expect(JSON.stringify(hidden)).not.toContain("Private");
		expect(JSON.stringify(hidden)).not.toContain("Conventions");
	});

	it("by meaning: a daily note or another orphan, however close", async () => {
		const vault = new FakeVault({
			...linkedPair,
			"Projects/Chess Robot.md": body,
			"Daily/2026-10-01.md": `${body}[[Alpha]]`,
			"2026-10-02.md": `${body}[[Alpha]]`,
			"Loose.md": body,
			"Ideas/Gantry.md": `${body}[[Alpha]]`,
		});
		const vectors = new Map([
			["Projects/Chess Robot.md", vec(0)],
			["Daily/2026-10-01.md", vec(1)],
			["Loose.md", vec(2)],
			["Ideas/Gantry.md", vec(apart(0.8))],
		]);
		const p = await proposeOrphanHomes(vault, ["Loose.md", "Projects/Chess Robot.md"], { dailyFolder: "Daily", noteVectors: vectors });
		// Each is nearest to the other and to the daily note; both get the linked note behind those.
		expect(pairs(p.homes)).toEqual(["Loose.md <- Ideas/Gantry.md (meaning)", "Projects/Chess Robot.md <- Ideas/Gantry.md (meaning)"]);
		// With no daily folder known, a note named like a date is one.
		const dated = await proposeOrphanHomes(vault, ["Projects/Chess Robot.md"], { noteVectors: new Map([["Projects/Chess Robot.md", vec(0)], ["2026-10-02.md", vec(1)]]) });
		expect(dated.homes).toEqual([]);
	});

	it("an orphan that was linked or removed since the report is set aside, and said", async () => {
		const vault = new FakeVault({ ...linkedPair, "Was.md": `${body}[[Alpha]]`, "Projects/Projects.md": `${body}[[Alpha]]` });
		const p = await proposeOrphanHomes(vault, ["Gone.md", "Was.md"]);
		expect(p.homes).toEqual([]);
		expect(p.homeless).toEqual([]);
		expect(p.settled).toEqual(["Gone.md", "Was.md"]);
		expect(renderOrphanProposal(p)).toContain("Linked or gone since the report: [[Gone]] and [[Was]].");
	});
});

describe("the related section a link is added to", () => {
	const add = (content: string, ...links: string[]) => addRelatedLinks(content, links);

	it("is created at the end when the note has none", () => {
		expect(add("# Hub\n\nSome text.\n", "[[Clubs/MEAL Club]]")).toBe("# Hub\n\nSome text.\n\n## Related\n\n- [[Clubs/MEAL Club]]\n");
	});

	it("keeps a note that ends without a newline ending without one", () => {
		expect(add("# Hub\n\nSome text.", "[[A]]")).toBe("# Hub\n\nSome text.\n\n## Related\n\n- [[A]]");
		expect(add("# Hub\n\n## Related\n\n- [[Old]]", "[[A]]")).toBe("# Hub\n\n## Related\n\n- [[Old]]\n- [[A]]");
	});

	it("keeps CRLF line endings, in a new section and in an existing one", () => {
		expect(add("# Hub\r\n\r\nSome text.\r\n", "[[A]]")).toBe("# Hub\r\n\r\nSome text.\r\n\r\n## Related\r\n\r\n- [[A]]\r\n");
		expect(add("# Hub\r\n\r\n## Related\r\n\r\n- [[Old]]\r\n\r\n## After\r\n\r\nText.\r\n", "[[A]]")).toBe("# Hub\r\n\r\n## Related\r\n\r\n- [[Old]]\r\n- [[A]]\r\n\r\n## After\r\n\r\nText.\r\n");
		expect(add("# Hub\r\n\r\nSome text.", "[[A]]")).not.toMatch(/[^\r]\n/);
	});

	it("uses the section the note already has, at any heading level, and continues its list", () => {
		expect(add("# Hub\n\n## Related\n\n- [[Old]]\n\n## After\n\nText.\n", "[[A]]", "[[B]]")).toBe("# Hub\n\n## Related\n\n- [[Old]]\n- [[A]]\n- [[B]]\n\n## After\n\nText.\n");
		expect(add("# Hub\n\n### See also\n- [[Old]]\n## After\n", "[[A]]")).toBe("# Hub\n\n### See also\n- [[Old]]\n- [[A]]\n\n## After\n");
		for (const heading of ["Related", "related notes", "See also", "Links", "Related concepts"]) expect(add(`# Hub\n\n## ${heading}\n\n- [[Old]]\n`, "[[A]]"), heading).toBe(`# Hub\n\n## ${heading}\n\n- [[Old]]\n- [[A]]\n`);
		// "Related" before any of the others, wherever it stands.
		expect(add("## Links\n\n- [[L]]\n\n## Related\n\n- [[R]]\n", "[[A]]")).toBe("## Links\n\n- [[L]]\n\n## Related\n\n- [[R]]\n- [[A]]\n");
	});

	it("an empty section, or one that ends in prose, gets a blank line before the list", () => {
		expect(add("# Hub\n\n## Related\n", "[[A]]")).toBe("# Hub\n\n## Related\n\n- [[A]]\n");
		expect(add("# Hub\n\n## Related\n\nSee these.\n\n## After\n", "[[A]]")).toBe("# Hub\n\n## Related\n\nSee these.\n\n- [[A]]\n\n## After\n");
	});

	it("a link the section already has is not added twice", () => {
		const note = "# Hub\n\n## Related\n\n- [[Clubs/MEAL Club]]\n";
		expect(add(note, "[[Clubs/MEAL Club]]")).toBe(note);
		expect(add(note, "[[Clubs/MEAL Club]]", "[[B]]")).toBe("# Hub\n\n## Related\n\n- [[Clubs/MEAL Club]]\n- [[B]]\n");
	});

	it("a note that is only frontmatter gets the section after it, never inside", () => {
		expect(add("---\ntags: [hub]\n---\n", "[[A]]")).toBe("---\ntags: [hub]\n---\n\n## Related\n\n- [[A]]\n");
		expect(add("---\ntags: [hub]\n---", "[[A]]")).toBe("---\ntags: [hub]\n---\n\n## Related\n\n- [[A]]");
		// A "## Related" written inside the frontmatter is not a heading.
		expect(add("---\nnote: |\n  ## Related\n---\n\nText.\n", "[[A]]")).toBe("---\nnote: |\n  ## Related\n---\n\nText.\n\n## Related\n\n- [[A]]\n");
		expect(add("", "[[A]]")).toBe("## Related\n\n- [[A]]");
	});

	it("a heading inside a code block is not the section, and nothing goes into a code block", () => {
		const fenced = "# Hub\n\n```md\n## Related\n\n- [[Example]]\n```\n\nText.\n";
		expect(add(fenced, "[[A]]")).toBe(`${fenced}\n## Related\n\n- [[A]]\n`);
		const tilde = "# Hub\n\n~~~\n## Related\n~~~\n";
		expect(add(tilde, "[[A]]")).toBe(`${tilde}\n## Related\n\n- [[A]]\n`);
		// A real section that holds a code block: the link goes after the block, not into it.
		expect(add("## Related\n\n```\n## Not a heading\n```\n\n## After\n", "[[A]]")).toBe("## Related\n\n```\n## Not a heading\n```\n\n- [[A]]\n\n## After\n");
		// A block that is never closed leaves no safe place.
		expect(add("# Hub\n\n```js\nconst a = 1;\n", "[[A]]")).toBeNull();
		expect(add("# Hub\n\n## Related\n\n```js\nconst a = 1;\n", "[[A]]")).toBeNull();
	});
});

describe("the planned edits", () => {
	it("several orphans under one home are one diff", async () => {
		const vault = new FakeVault({ ...linkedPair, "Clubs/Clubs.md": "# Clubs\r\n\r\nAbout the clubs. [[Alpha]]\r\n", "Clubs/MEAL Club.md": body, "Clubs/Chess Club.md": body, "Other.md": `# Other\n\n[[Alpha]]`, "Solo.md": body });
		const plan = await planOrphanLinks(vault, [
			{ orphan: "Clubs/Chess Club.md", home: "Clubs/Clubs.md", evidence: "hub" },
			{ orphan: "Solo.md", home: "Other.md", evidence: "meaning", score: 0.8 },
			{ orphan: "Clubs/MEAL Club.md", home: "Clubs/Clubs.md", evidence: "hub" },
		]);
		expect(plan.changes.map((c) => c.path)).toEqual(["Clubs/Clubs.md", "Other.md"]);
		expect(plan.changes[0]!.after).toBe("# Clubs\r\n\r\nAbout the clubs. [[Alpha]]\r\n\r\n## Related\r\n\r\n- [[Clubs/Chess Club]]\r\n- [[Clubs/MEAL Club]]\r\n");
		expect(plan.changes[0]!.summary).toBe("Clubs/Clubs.md: added [[Clubs/Chess Club]] under its related links; added [[Clubs/MEAL Club]] under its related links");
		expect(plan.changes[0]!.findings!.map((f) => f.key)).toEqual([orphanHomeKey("Clubs/Chess Club.md", "Clubs/Clubs.md"), orphanHomeKey("Clubs/MEAL Club.md", "Clubs/Clubs.md")]);
		expect(plan.changes[0]!.findings!.every((f) => f.section === "orphans" && f.target === undefined)).toBe(true);
		expect(plan.changes[1]!.after).toBe("# Other\n\n[[Alpha]]\n\n## Related\n\n- [[Solo]]");
		expect(plan.changes.every((c) => c.tool === "edit_note")).toBe(true);
		expect(plan.skipped).toEqual([]);
	});

	it("where the home names the orphan in its prose, that mention becomes the link", async () => {
		const vault = new FakeVault({
			...linkedPair,
			"Projects/Chess Robot.md": body,
			"Log.md": "# Log\n\n## Chess Robot\n\nWorked on the chess robot, I mean the Chess Robot, today. [[Alpha]]\n",
			"Clubs/MEAL Club.md": body,
		});
		const plan = await planOrphanLinks(vault, [
			{ orphan: "Projects/Chess Robot.md", home: "Log.md", evidence: "mention" },
			{ orphan: "Clubs/MEAL Club.md", home: "Log.md", evidence: "meaning", score: 0.8 },
		]);
		expect(plan.changes).toHaveLength(1);
		// The first mention in prose as written (not the heading, not the lower-case words), and no Related entry for it.
		expect(plan.changes[0]!.after).toBe("# Log\n\n## Chess Robot\n\nWorked on the chess robot, I mean the [[Projects/Chess Robot|Chess Robot]], today. [[Alpha]]\n\n## Related\n\n- [[Clubs/MEAL Club]]\n");
		expect(plan.changes[0]!.summary).toContain('linked "Chess Robot" to [[Projects/Chess Robot]]');
	});

	it("a hub that happens to name the orphan links the mention too, but not a name two notes share", async () => {
		const notes = { ...linkedPair, "Clubs/MEAL Club.md": body, "Clubs/Clubs.md": `${body}The MEAL Club cooks. [[Alpha]]\n` };
		const one = await planOrphanLinks(new FakeVault(notes), [{ orphan: "Clubs/MEAL Club.md", home: "Clubs/Clubs.md", evidence: "hub" }]);
		expect(one.changes[0]!.after).toContain("The [[Clubs/MEAL Club|MEAL Club]] cooks.");
		expect(one.changes[0]!.after).not.toContain("## Related");
		const two = await planOrphanLinks(new FakeVault({ ...notes, "Old/MEAL Club.md": body }), [{ orphan: "Clubs/MEAL Club.md", home: "Clubs/Clubs.md", evidence: "hub" }]);
		expect(two.changes[0]!.after).toContain("The MEAL Club cooks.");
		expect(two.changes[0]!.after).toContain("## Related\n\n- [[Clubs/MEAL Club]]\n");
	});

	it("what no longer applies is skipped and said: a note gone, a link made meanwhile, no safe place", async () => {
		const vault = new FakeVault({
			...linkedPair,
			"Hub.md": `${body}[[Linked]]\n`,
			"Linked.md": body,
			"Open.md": "# Open\n\n```\nnever closed\n",
			"Solo.md": body,
		});
		const plan = await planOrphanLinks(vault, [
			{ orphan: "Gone.md", home: "Hub.md", evidence: "hub" },
			{ orphan: "Solo.md", home: "Missing.md", evidence: "hub" },
			{ orphan: "Linked.md", home: "Hub.md", evidence: "hub" },
			{ orphan: "Solo.md", home: "Open.md", evidence: "hub" },
		]);
		expect(plan.changes).toEqual([]);
		expect(plan.skipped).toEqual([
			"[[Gone]] ← [[Hub]]: one of the two notes is gone",
			"[[Solo]] ← [[Missing]]: one of the two notes is gone",
			"[[Linked]] ← [[Hub]]: it links there already",
			"[[Solo]] ← [[Open]]: the note ends inside a code block, so there is no safe place for the link",
		]);
		expect(renderPlanResult([], plan, false)).toContain("Nothing to change");
	});

	it("after the links are added the notes are orphans no more", async () => {
		const vault = new FakeVault({ ...linkedPair, "Clubs/Clubs.md": `${body}[[Alpha]]`, "Clubs/MEAL Club.md": body });
		expect((await gardenVault(vault)).orphans).toEqual(["Clubs/MEAL Club.md"]);
		const proposal = await proposeOrphanHomes(vault, ["Clubs/MEAL Club.md"]);
		for (const c of (await planOrphanLinks(vault, proposal.homes)).changes) await vault.modify(c.path, c.after);
		expect((await gardenVault(vault)).orphans).toEqual([]);
	});
});

describe("the proposal in the chat", () => {
	it("one line per orphan with a home, the rest in one sentence, and a button that says how many", async () => {
		const vault = new FakeVault({
			...linkedPair,
			"Clubs/Clubs.md": `${body}[[Alpha]]`,
			"Clubs/MEAL Club.md": body,
			"Clubs/Chess Club.md": body,
			"People/Joey.md": body,
			"People/Michele.md": body,
			"Master Task List.md": body,
		});
		const p = await proposeOrphanHomes(vault, ["Clubs/Chess Club.md", "Clubs/MEAL Club.md", "Master Task List.md", "People/Joey.md", "People/Michele.md"]);
		expect(renderOrphanProposal(p)).toBe(
			[
				"**Links for orphans** — worked out from your vault, without the model. Nothing has been changed; the button below adds them, each note as a diff you approve.",
				"",
				"- [[Clubs/Chess Club]] ← [[Clubs/Clubs]] — the hub of its folder",
				"- [[Clubs/MEAL Club]] ← [[Clubs/Clubs]] — the hub of its folder",
				"",
				"No good home for [[Master Task List]], [[People/Joey]] and [[People/Michele]]. Closeness by meaning was not used: semantic search is off or its index is not ready.",
			].join("\n"),
		);
		expect(addLinksLabel(p)).toBe("Add these 2 links");
		expect(addLinksLabel({ ...p, homes: p.homes.slice(0, 1) })).toBe("Add this link");
		// Never a task, like everything /garden says.
		expect(renderOrphanProposal(p)).not.toMatch(/\[ \]/);
	});
});

describe("the question to the model about the ones without a home", () => {
	const notes = {
		...linkedPair,
		"People/Joey Peonio.md": `---\ntags: [person]\n---\n\n# Joey Peonio\n\n${"Brother. Lives in Denver and builds bicycles. ".repeat(12)}`,
		"People/Family.md": `${body}[[Alpha]]`,
		"People/Friends.md": `${body}[[Alpha]] [[Beta]]`,
		"Trips/Denver with Joey.md": `${body}[[Alpha]]`,
		"Empty.md": "",
	};

	it("hands it the opening of each note and three candidates, and forbids searching and reading", async () => {
		const vault = new FakeVault(notes);
		const p = await proposeOrphanHomes(vault, ["Empty.md", "People/Joey Peonio.md"]);
		expect(p.homes).toEqual([]);
		// The best-connected notes of its folder, then a note that shares a word of its title.
		expect(p.candidates).toEqual({ "People/Joey Peonio.md": ["People/Friends.md", "People/Family.md", "Trips/Denver with Joey.md"] });
		const ask = (await orphanModelPrompt(vault, p))!;
		expect(ask.label).toBe("Ask the model about the one without a home");
		expect(ask.count).toBe(1);
		expect(ask.prompt).toContain("1. [[People/Joey Peonio]]");
		expect(ask.prompt).toContain("Candidates: [[People/Friends]], [[People/Family]], [[Trips/Denver with Joey]]");
		// About 200 characters of the note, without its frontmatter, on one line.
		const begins = /Begins: "(.*)"/.exec(ask.prompt)![1]!;
		expect(begins.startsWith("# Joey Peonio Brother. Lives in Denver")).toBe(true);
		expect(begins.length).toBe(201);
		expect(ask.prompt).not.toContain("tags:");
		expect(ask.prompt).toContain("Do not search, do not read any note, call no tool.");
		expect(ask.prompt).toContain("`[[orphan]] ← [[one of its candidates]] — a few words why`, or `[[orphan]] — no good home`");
		expect(ask.prompt).not.toContain("search_notes");
		// The orphan with nothing to choose among is not asked about.
		expect(ask.prompt).not.toContain("[[Empty]]");
	});

	it("is not offered when every orphan has a home, or none has a candidate", async () => {
		const placed = new FakeVault({ ...linkedPair, "Clubs/Clubs.md": `${body}[[Alpha]]`, "Clubs/MEAL Club.md": body });
		expect(await orphanModelPrompt(placed, await proposeOrphanHomes(placed, ["Clubs/MEAL Club.md"]))).toBeNull();
		const bare = new FakeVault({ "Solo.md": body, "Other.md": body });
		const p = await proposeOrphanHomes(bare, ["Solo.md"]);
		expect(p.candidates).toEqual({});
		expect(await orphanModelPrompt(bare, p)).toBeNull();
	});

	it("with the index, the candidates are the closest notes that were not close enough, never an orphan or a daily note", async () => {
		const vault = new FakeVault({ ...notes, "2026-10-01.md": `${body}[[Alpha]]`, "Loose.md": body });
		const vectors = new Map([
			["People/Joey Peonio.md", vec(0)],
			["Trips/Denver with Joey.md", vec(apart(0.7))],
			["Notes/Alpha.md", vec(apart(0.6))],
			["Notes/Beta.md", vec(apart(0.5))],
			["People/Family.md", vec(apart(0.4))],
			["2026-10-01.md", vec(1)],
			["Loose.md", vec(2)],
		]);
		const p = await proposeOrphanHomes(vault, ["People/Joey Peonio.md"], { noteVectors: vectors });
		expect(p.homeless).toEqual(["People/Joey Peonio.md"]);
		expect(p.candidates["People/Joey Peonio.md"]).toEqual(["Trips/Denver with Joey.md", "Notes/Alpha.md", "Notes/Beta.md"]);
	});
});

/** The plugin's own code around the planner, against a stand-in for Obsidian. Neither a model nor an agent is there to be called. */
function standIn(opts: { learning?: boolean; autoApprove?: boolean; notes?: Record<string, string>; gardenChecks?: Record<string, boolean>; excludedFolders?: string[]; conventionsNote?: string } = {}) {
	const vault = new FakeVault(
		opts.notes ?? {
			...linkedPair,
			"Projects/Chess Robot.md": `${body}The gantry moves pieces.`,
			"Log.md": `${body}Worked on the Chess Robot today. See [[Alpha]].\n`,
			"Projects/Projects.md": `# Projects\n\nEverything that is being built. [[Alpha]]\n`,
		},
	);
	const ollama = new FakeOllama([]);
	const untouchable = (what: string) =>
		new Proxy(
			{},
			{
				get: (_t, prop) => {
					throw new Error(`${what}.${String(prop)} was used: the model is not needed for this`);
				},
			},
		);
	const shown: { markdown: string; fixes: GardenFix[]; report: GardenReport }[] = [];
	const view = {
		showGardenReport: async (markdown: string, fixes: GardenFix[], report: GardenReport) => {
			shown.push({ markdown, fixes, report });
			return true;
		},
	} as unknown as AgentView;
	const p = Object.assign(Object.create(LocalVaultAgentPlugin.prototype) as LocalVaultAgentPlugin, {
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
		dailyFolder: "",
		gardenMemory: emptyMemory(),
		gardenMemoryPath: "plugin/garden-memory.json",
		app: { vault: { getFileByPath: () => null, adapter: { write: async () => {} } } },
		agent: untouchable("agent"),
		client: untouchable("client"),
	});
	return { p, vault, view, shown, ollama };
}

/** The diff dialog, answered with one of its buttons, or left with Esc. */
const answer = (how: "approve" | "reject" | "close") =>
	vi.spyOn(ApprovalModal.prototype, "open").mockImplementation(function (this: ApprovalModal) {
		Object.assign(this, { contentEl: { empty: () => {} }, close: () => this.onClose() });
		if (how === "close") this.onClose();
		else (this as unknown as { finish(d: "approve" | "reject"): void }).finish(how);
	});

const ORPHAN = "Projects/Chess Robot.md";
const report = (orphans: string[]): GardenReport => ({ generated: "2026-12-04", notes: 5, broken: [], orphans, mentions: [], stubs: [], inboxes: [], duplicates: [] });

describe("the button, through the plugin", () => {
	afterEach(() => vi.restoreAllMocks());

	it("shows the proposal at once and changes nothing; the links are added only by the second button", async () => {
		const h = standIn();
		const before = await h.vault.read("Log.md");
		const out = await h.p.proposeOrphanLinks(report([ORPHAN]));
		expect(out.markdown).toContain("- [[Projects/Chess Robot]] ← [[Log]] — mentions it by name");
		expect(out.ask).toBeNull();
		expect(await h.vault.read("Log.md")).toBe(before);
		expect(h.p.undo.list()).toHaveLength(0);
		expect(h.p.gardenMemory).toEqual(emptyMemory());

		answer("approve");
		const result = await h.p.applyOrphanLinks(out.proposal!.homes, 7, "chat");
		expect(result).toBe('Done, without the model: 1 note changed. `/undo-all` takes all of it back.\n\n- [[Log]] — linked "Chess Robot" to [[Projects/Chess Robot]]');
		expect(await h.vault.read("Log.md")).toContain("Worked on the [[Projects/Chess Robot|Chess Robot]] today.");
		expect((await gardenVault(h.vault)).orphans).toEqual([]);
		expect(h.ollama.requests).toEqual([]);
	});

	it("an approved link counts the orphans section as acted on, and /undo-all takes the batch back", async () => {
		const h = standIn({
			notes: { ...linkedPair, "Clubs/Clubs.md": `${body}[[Alpha]]\n`, "Clubs/MEAL Club.md": body, "Clubs/Chess Club.md": body, "Projects/Projects.md": `${body}[[Alpha]]\n`, "Projects/Gantry.md": body },
		});
		const out = await h.p.proposeOrphanLinks(report(["Clubs/Chess Club.md", "Clubs/MEAL Club.md", "Projects/Gantry.md"]));
		expect(out.proposal!.homes).toHaveLength(3);
		answer("approve");
		const result = await h.p.applyOrphanLinks(out.proposal!.homes, 7, "chat");
		expect(result).toContain("2 notes changed");
		// One per link, as for mentions: three orphans were given a home.
		expect(h.p.gardenMemory.sections.orphans).toEqual({ shown: 0, acted: 3 });
		expect(h.p.gardenMemory.dismissed).toEqual([]);
		expect(h.p.undo.list().map((c) => [c.path, c.turn, c.chat])).toEqual([
			["Clubs/Clubs.md", 7, "chat"],
			["Projects/Projects.md", 7, "chat"],
		]);
		await h.p.revertTurn(7, "chat");
		expect(await h.vault.read("Clubs/Clubs.md")).toBe(`${body}[[Alpha]]\n`);
		expect(await h.vault.read("Projects/Projects.md")).toBe(`${body}[[Alpha]]\n`);
		expect((await gardenVault(h.vault)).orphans).toEqual(["Clubs/Chess Club.md", "Clubs/MEAL Club.md", "Projects/Gantry.md"]);
	});

	it("Reject is remembered: that home is not proposed for that orphan again, the next-best is, and the proposal says what it left out", async () => {
		const h = standIn();
		const first = await h.p.proposeOrphanLinks(report([ORPHAN]));
		answer("reject");
		const result = await h.p.applyOrphanLinks(first.proposal!.homes, 7, "chat");
		expect(result).toBe("Nothing was changed: you rejected the first change.\n\nI will not suggest [[Log]] as the home of [[Projects/Chess Robot]] again; `/garden-restore` brings back what you turned down.");
		expect(h.p.gardenMemory.dismissed.map((d) => d.key)).toEqual([orphanHomeKey(ORPHAN, "Log.md")]);
		// A turned-down home is about that note, not about the orphan's name everywhere.
		expect(h.p.gardenMemory.dismissed[0]!.target).toBeUndefined();
		expect(await h.vault.read("Log.md")).not.toContain("[[Projects/Chess Robot");

		const second = await h.p.proposeOrphanLinks(report([ORPHAN]));
		expect(second.proposal!.homes).toEqual([{ orphan: ORPHAN, home: "Projects/Projects.md", evidence: "hub" }]);
		expect(second.markdown).toContain("- [[Projects/Chess Robot]] ← [[Projects/Projects]] — the hub of its folder");
		expect(second.markdown).toContain("*Left out 1 home you turned down before; `/garden-restore` brings it back.*");

		// The hub turned down as well: nothing is left, and both are counted.
		await h.p.applyOrphanLinks(second.proposal!.homes, 8, "chat");
		const third = await h.p.proposeOrphanLinks(report([ORPHAN]));
		expect(third.proposal!.homes).toEqual([]);
		expect(third.proposal!.homeless).toEqual([ORPHAN]);
		expect(third.markdown).toContain("*Left out 2 homes you turned down before; `/garden-restore` brings them back.*");
		expect(describeMemory(h.p.gardenMemory)).toContain("2 suggestions you turned down are left out of reports.");
	});

	it("/garden-restore and /garden-forget bring a turned-down home back", async () => {
		for (const how of ["restore", "forget"] as const) {
			const h = standIn();
			answer("reject");
			await h.p.applyOrphanLinks((await h.p.proposeOrphanLinks(report([ORPHAN]))).proposal!.homes, 7, "chat");
			expect((await h.p.proposeOrphanLinks(report([ORPHAN]))).proposal!.homes[0]!.home).toBe("Projects/Projects.md");
			if (how === "restore") expect(await h.p.restoreGardenSuggestions()).toContain("1 turned-down suggestion is back");
			else expect(await h.p.forgetGardenLearning()).toContain("1 suggestion you turned down is left out of reports.");
			const again = await h.p.proposeOrphanLinks(report([ORPHAN]));
			expect(again.proposal!.homes[0]!.home, how).toBe("Log.md");
			expect(again.markdown).not.toContain("Left out");
		}
	});

	it("closing the dialog teaches nothing: the same home is proposed again", async () => {
		const h = standIn();
		const first = await h.p.proposeOrphanLinks(report([ORPHAN]));
		answer("close");
		const result = await h.p.applyOrphanLinks(first.proposal!.homes, 7, "chat");
		expect(result).toContain("Nothing was changed: you closed the first change without approving it.");
		expect(result).toContain("nothing was learned from it and it will be suggested again");
		expect(h.p.gardenMemory.dismissed).toEqual([]);
		expect(h.p.gardenMemory.sections.orphans).toBeUndefined();
		expect((await h.p.proposeOrphanLinks(report([ORPHAN]))).proposal).toEqual(first.proposal);
	});

	it("a rejected diff that held several orphans leaves that home out for each of them", async () => {
		const h = standIn({ notes: { ...linkedPair, "Clubs/Clubs.md": `${body}[[Alpha]]\n`, "Clubs/MEAL Club.md": body, "Clubs/Chess Club.md": body } });
		const orphans = ["Clubs/Chess Club.md", "Clubs/MEAL Club.md"];
		answer("reject");
		const result = await h.p.applyOrphanLinks((await h.p.proposeOrphanLinks(report(orphans))).proposal!.homes, 7, "chat");
		expect(result).toContain("I will not suggest [[Clubs/Clubs]] as the home of [[Clubs/Chess Club]], [[Clubs/MEAL Club]] again");
		const next = await h.p.proposeOrphanLinks(report(orphans));
		expect(next.proposal!.homes).toEqual([]);
		expect(next.markdown).toContain("Left out 2 homes you turned down before");
	});

	it("with learning off nothing is remembered and nothing remembered is applied", async () => {
		const h = standIn({ learning: false });
		h.p.gardenMemory.dismissed.push({ key: orphanHomeKey(ORPHAN, "Log.md"), label: "x", at: "2026-12-01" });
		const first = await h.p.proposeOrphanLinks(report([ORPHAN]));
		expect(first.proposal!.homes[0]!.home).toBe("Log.md");
		answer("reject");
		await h.p.applyOrphanLinks(first.proposal!.homes, 7, "chat");
		expect(h.p.gardenMemory.dismissed).toHaveLength(1);
		answer("approve");
		await h.p.applyOrphanLinks(first.proposal!.homes, 8, "chat");
		expect(h.p.gardenMemory.sections.orphans).toBeUndefined();
	});

	it("what was learned about a home in a folder that is excluded now is dropped with the rest", () => {
		const mem = emptyMemory();
		mem.dismissed.push({ key: orphanHomeKey("Projects/Chess Robot.md", "Private/Diary.md"), label: "x", at: "d" }, { key: orphanHomeKey("Private/Plan.md", "Log.md"), label: "y", at: "d" }, { key: orphanHomeKey("A.md", "B.md"), label: "z", at: "d" });
		expect(pruneExcluded(mem, (p) => p.startsWith("Private/"))).toBe(2);
		expect(mem.dismissed.map((d) => d.label)).toEqual(["z"]);
	});

	it("the excluded folders and the conventions note of the settings are the planner's boundary too", async () => {
		const notes = {
			...linkedPair,
			"Projects/Chess Robot.md": body,
			"Private/Diary.md": `${body}The Chess Robot. [[Alpha]]`,
			"Conventions.md": `${body}The Chess Robot twice, the Chess Robot. [[Alpha]]`,
		};
		const open = await standIn({ notes }).p.proposeOrphanLinks(report([ORPHAN]));
		expect(open.proposal!.homes[0]!.home).toBe("Conventions.md");
		const closed = await standIn({ notes, excludedFolders: ["Private"], conventionsNote: "Conventions" }).p.proposeOrphanLinks(report([ORPHAN]));
		expect(closed.proposal!.homes).toEqual([]);
		expect(closed.markdown).not.toContain("Private");
		expect(closed.markdown).not.toContain("Conventions");
		expect(closed.ask?.prompt ?? "").not.toContain("Private");
	});

	it("only the orphans the chat listed are placed", async () => {
		const notes: Record<string, string> = { ...linkedPair, "Clubs/Clubs.md": `${body}[[Alpha]]` };
		const orphans = Array.from({ length: CHAT_CAP + 5 }, (_, i) => `Clubs/Club ${String(i).padStart(2, "0")}.md`);
		for (const o of orphans) notes[o] = body;
		const out = await standIn({ notes }).p.proposeOrphanLinks(report(orphans));
		expect(out.proposal!.homes.map((x) => x.orphan)).toEqual(orphans.slice(0, CHAT_CAP));
	});
});

describe("with the orphans check off", () => {
	it("there is no section and no button", async () => {
		const h = standIn({ gardenChecks: { orphans: false } });
		await h.p.suggestImprovements(h.view);
		const s = h.shown[0]!;
		expect(s.report.orphans).toEqual([]);
		expect(s.markdown).not.toContain("Orphans (");
		expect(s.markdown).toContain("Not checked, as you asked: orphans.");
		expect(s.fixes.map((f) => f.action)).not.toContain("orphans");
		expect(h.p.gardenMemory.sections.orphans).toBeUndefined();
		// The same from the report alone.
		const raw = await gardenVault(h.vault);
		expect(raw.orphans).toEqual([ORPHAN]);
		const off = applyChecks(raw, normalizeChecks({ orphans: false }));
		expect(gardenFixes(off).some((f) => f.action === "orphans")).toBe(false);
		expect(renderGardenChat(off, { off: ["orphans"] })).not.toContain("Orphans (");
	});

	it("with it on there is one button, which carries no prompt for the model", async () => {
		const h = standIn();
		await h.p.suggestImprovements(h.view);
		const fix = h.shown[0]!.fixes.find((f) => f.action === "orphans")!;
		expect(fix).toEqual({ action: "orphans", label: "Suggest links for orphans" });
		expect(h.shown[0]!.markdown).toContain("**Orphans (1)**");
		// Not one of the fixes that are planned from the report alone: its proposal is shown first.
		expect(await planGardenAction(h.vault, "orphans", h.shown[0]!.report)).toBeNull();
	});

	it("a button of a report shown before the check was turned off proposes nothing", async () => {
		const h = standIn();
		await h.p.suggestImprovements(h.view);
		h.p.settings.gardenChecks = normalizeChecks({ orphans: false });
		const out = await h.p.proposeOrphanLinks(h.shown[0]!.report);
		expect(out.proposal).toBeNull();
		expect(out.ask).toBeNull();
		expect(out.markdown).toBe('Orphans are not checked any more, so there is nothing to propose. Say "check orphans again" to turn the check back on.');
	});
});

/**
 * The orphans of the vault this was reported from. A small local model given this list ran
 * fourteen searches, read every note and reached its length limit without a proposal.
 */
describe("the reported vault: twelve orphans, no model", () => {
	const ORPHANS = [
		"Clubs/Events & Workshops.md",
		"Clubs/MEAL Club.md",
		"Clubs/Society of Quantum Engineers.md",
		"Master Task List.md",
		"People/Joey Peonio.md",
		"People/Michele Claiborne.md",
		"Personal/LitTriage.md",
		"Special Lectures/Immunology.md",
		"Work/Carr Research Project/Carr Research Project Notes.md",
		"Work/Carr Research Project/SLM Research.md",
		"Work/Rosetta Commons REU/Rosetta Project/Project Brainstorming.md",
		"Work/Rosetta Commons REU/Rosetta Tools/Code Snippets.md",
	];
	const notes = (): Record<string, string> => ({
		...Object.fromEntries(ORPHANS.map((o) => [o, `# ${o.split("/").pop()!.replace(/\.md$/, "")}\n\n${body}`])),
		// The rest of the vault: notes that link to each other, as most of it does.
		"Work/Rosetta Commons REU/Rosetta Commons REU.md": `# Rosetta Commons REU\n\nThe summer. [[Rosetta Project Plan]]\n`,
		"Work/Rosetta Commons REU/Rosetta Project/Rosetta Project Plan.md": `# Plan\n\n${body}Back to [[Rosetta Commons REU]]. Mentor meetings with Michele Claiborne on Fridays.\n`,
		"School/Immunology lecture 1.md": `${body}Immunology again, sorted with LitTriage afterwards. [[School Schedule]]\n`,
		"School/School Schedule.md": `${body}[[Immunology lecture 1]]\n`,
	});

	it("the report lists them, and its button for them asks the model nothing", async () => {
		const r = await gardenVault(new FakeVault(notes()));
		expect(r.orphans).toEqual(ORPHANS);
		expect(gardenFixes(r).find((f) => f.action === "orphans")).toEqual({ action: "orphans", label: "Suggest links for orphans" });
	});

	it("each gets the home the vault shows, or none", async () => {
		const p = await proposeOrphanHomes(new FakeVault(notes()), ORPHANS);
		expect(pairs(p.homes)).toEqual([
			// Named in the plan note.
			"People/Michele Claiborne.md <- Work/Rosetta Commons REU/Rosetta Project/Rosetta Project Plan.md (mention)",
			// One distinctive word, named in a lecture note.
			"Personal/LitTriage.md <- School/Immunology lecture 1.md (mention)",
			// "<Folder> Notes" is the hub of its folder, though an orphan itself.
			"Work/Carr Research Project/SLM Research.md <- Work/Carr Research Project/Carr Research Project Notes.md (hub)",
			// No hub in their own folders: the folder note one level up.
			"Work/Rosetta Commons REU/Rosetta Project/Project Brainstorming.md <- Work/Rosetta Commons REU/Rosetta Commons REU.md (hub)",
			"Work/Rosetta Commons REU/Rosetta Tools/Code Snippets.md <- Work/Rosetta Commons REU/Rosetta Commons REU.md (hub)",
		]);
		expect(p.homeless).toEqual([
			// Clubs/ has no folder note, no index note and no links: nothing to go on.
			"Clubs/Events & Workshops.md",
			"Clubs/MEAL Club.md",
			"Clubs/Society of Quantum Engineers.md",
			"Master Task List.md",
			"People/Joey Peonio.md",
			// "Immunology" is an ordinary word: the lecture that says it does not "name" the note.
			"Special Lectures/Immunology.md",
			// The hub of its folder has its home further up, and Work/ has no hub.
			"Work/Carr Research Project/Carr Research Project Notes.md",
		]);
		for (const h of p.homes) expect(p.homes.some((o) => o.orphan === h.home && o.home === h.orphan)).toBe(false);
	});

	it("with the index, the clubs get the note they are closest to, when it is close enough", async () => {
		const vault = new FakeVault({ ...notes(), "School/Quantum Computing.md": `${body}[[School Schedule]]\n` });
		const vectors = new Map([
			["Clubs/Society of Quantum Engineers.md", vec(0)],
			["School/Quantum Computing.md", vec(apart(0.82))],
			["Clubs/MEAL Club.md", vec(90)],
			["School/School Schedule.md", vec(90 + apart(0.7))],
			// Another club is closest of all, and is an orphan.
			["Clubs/Events & Workshops.md", vec(-20)],
		]);
		const p = await proposeOrphanHomes(vault, ORPHANS, { noteVectors: vectors });
		expect(pairs(p.homes)).toContain("Clubs/Society of Quantum Engineers.md <- School/Quantum Computing.md (meaning)");
		expect(p.homeless).toContain("Clubs/MEAL Club.md");
		expect(p.homeless).toContain("Clubs/Events & Workshops.md");
		expect(renderOrphanProposal(p)).toContain("- [[Clubs/Society of Quantum Engineers]] ← [[School/Quantum Computing]] — closest by meaning (82%)");
	});

	it("a folder note for the Carr project or for Work gives the rest of that folder a home", async () => {
		const p = await proposeOrphanHomes(new FakeVault({ ...notes(), "Work/Work.md": `${body}[[School Schedule]]\n` }), ORPHANS);
		expect(pairs(p.homes)).toContain("Work/Carr Research Project/Carr Research Project Notes.md <- Work/Work.md (hub)");
		expect(pairs(p.homes)).toContain("Work/Carr Research Project/SLM Research.md <- Work/Carr Research Project/Carr Research Project Notes.md (hub)");
	});

	it("from the button to the links in the notes, the model is never asked", async () => {
		const h = standIn({ notes: notes(), autoApprove: true });
		await h.p.suggestImprovements(h.view);
		const shown = h.shown[0]!;
		expect(shown.report.orphans).toEqual(ORPHANS);
		const out = await h.p.proposeOrphanLinks(shown.report);
		expect(out.proposal!.homes).toHaveLength(5);
		expect(out.markdown.split("\n").filter((l) => l.startsWith("- [["))).toHaveLength(5);
		expect(out.markdown).toContain("No good home for [[Clubs/Events & Workshops]], [[Clubs/MEAL Club]], [[Clubs/Society of Quantum Engineers]], [[Master Task List]], [[People/Joey Peonio]], [[Special Lectures/Immunology]] and [[Work/Carr Research Project/Carr Research Project Notes]].");
		const result = await h.p.applyOrphanLinks(out.proposal!.homes, 3, "chat");
		// Five links in four notes: the two under the REU folder note are one diff.
		expect(result).toContain("Done, without the model: 4 notes changed.");
		expect(await h.vault.read("Work/Rosetta Commons REU/Rosetta Commons REU.md")).toBe(
			"# Rosetta Commons REU\n\nThe summer. [[Rosetta Project Plan]]\n\n## Related\n\n- [[Work/Rosetta Commons REU/Rosetta Project/Project Brainstorming]]\n- [[Work/Rosetta Commons REU/Rosetta Tools/Code Snippets]]\n",
		);
		expect(await h.vault.read("Work/Rosetta Commons REU/Rosetta Project/Rosetta Project Plan.md")).toContain("Mentor meetings with [[People/Michele Claiborne|Michele Claiborne]] on Fridays.");
		expect(await h.vault.read("School/Immunology lecture 1.md")).toContain("sorted with [[Personal/LitTriage|LitTriage]] afterwards");
		expect(h.p.gardenMemory.sections.orphans).toEqual({ shown: 1, acted: 5 });
		// The stand-in's agent and client throw when touched, and the stand-in for the server saw nothing.
		expect(h.ollama.requests).toEqual([]);
		expect(h.ollama.embedCalls).toEqual([]);
		// What is left is what had no home, less the hub that now links to a note.
		expect((await gardenVault(h.vault)).orphans).toEqual([
			"Clubs/Events & Workshops.md",
			"Clubs/MEAL Club.md",
			"Clubs/Society of Quantum Engineers.md",
			"Master Task List.md",
			"People/Joey Peonio.md",
			"Special Lectures/Immunology.md",
		]);
	});
});

describe("a tag is not a mention", () => {
	const orphan = "Personal/LitTriage.md";

	it("a note that only carries the name as a tag gives no evidence, and the tag is never turned into a link", async () => {
		for (const tag of ["#LitTriage", "#reading/LitTriage"]) {
			const home = `${body}Sorted later ${tag}. [[Alpha]]\n`;
			const vault = new FakeVault({ ...linkedPair, [orphan]: body, "Reading.md": home });
			const p = await proposeOrphanHomes(vault, [orphan]);
			expect(p.homes, tag).toEqual([]);
			expect(p.homeless, tag).toEqual([orphan]);
			// As a home on other evidence, the note gets the link under Related and keeps its tag.
			for (const evidence of ["hub", "mention"] as const) {
				const plan = await planOrphanLinks(vault, [{ orphan, home: "Reading.md", evidence }]);
				expect(plan.changes[0]!.after, `${tag} ${evidence}`).toBe(`${home}\n## Related\n\n- [[Personal/LitTriage]]\n`);
			}
		}
	});

	it("nor a tag with an emoji or a combining mark in it", async () => {
		const name = { name: "LitTriage", exact: true };
		for (const tag of ["#📚/LitTriage", "#🌱LitTriage", "#café/LitTriage"]) {
			expect(findMention(tag, name), tag).toBeNull();
			expect(findMention(`Sorted later ${tag}.`, name), tag).toBeNull();
			const home = `${body}Sorted later ${tag}. [[Alpha]]\n`;
			const vault = new FakeVault({ ...linkedPair, [orphan]: body, "Reading.md": home });
			const p = await proposeOrphanHomes(vault, [orphan]);
			expect(p.homes, tag).toEqual([]);
			expect(p.homeless, tag).toEqual([orphan]);
			for (const evidence of ["hub", "mention"] as const) {
				const plan = await planOrphanLinks(vault, [{ orphan, home: "Reading.md", evidence }]);
				expect(plan.changes[0]!.after, `${tag} ${evidence}`).toBe(`${home}\n## Related\n\n- [[Personal/LitTriage]]\n`);
			}
		}
	});

	it("nor is a hyphenated name inside a tag", async () => {
		const home = `${body}Filed under #project-notes. [[Alpha]]\n`;
		const vault = new FakeVault({ ...linkedPair, "project-notes.md": body, "Log.md": home });
		expect((await proposeOrphanHomes(vault, ["project-notes.md"])).homes).toEqual([]);
		const plan = await planOrphanLinks(vault, [{ orphan: "project-notes.md", home: "Log.md", evidence: "hub" }]);
		expect(plan.changes[0]!.after).toBe(`${home}\n## Related\n\n- [[project-notes]]\n`);
	});

	it("the name written in the prose beside its tag is still a mention, and that is what becomes the link", async () => {
		const vault = new FakeVault({ ...linkedPair, [orphan]: body, "Reading.md": `${body}#LitTriage first, then LitTriage itself. [[Alpha]]\n` });
		const p = await proposeOrphanHomes(vault, [orphan]);
		expect(pairs(p.homes)).toEqual(["Personal/LitTriage.md <- Reading.md (mention)"]);
		expect((await planOrphanLinks(vault, p.homes)).changes[0]!.after).toBe(`${body}#LitTriage first, then [[Personal/LitTriage|LitTriage]] itself. [[Alpha]]\n`);
	});
});

describe("a note whose name a link cannot carry", () => {
	const orphan = "Programming/C# Notes.md";
	const vault = () => new FakeVault({ ...linkedPair, [orphan]: body, "Programming/Index.md": `${body}About C# Notes and more. [[Alpha]]\n`, "Programming/Other.md": `${body}[[Index]]` });

	it("gets no home, is not counted on the button and is not put to the model", async () => {
		const v = vault();
		const p = await proposeOrphanHomes(v, [orphan]);
		expect(p.homes).toEqual([]);
		expect(p.homeless).toEqual([orphan]);
		expect(p.candidates).toEqual({});
		expect(addLinksLabel(p)).toBe("");
		expect(await orphanModelPrompt(v, p)).toBeNull();
		const text = renderOrphanProposal(p);
		expect(text).toContain("No link can point to `Programming/C# Notes`: its name contains a character a link cannot carry (# ^ [ ] |). Renaming it is the way out.");
		expect(text).not.toContain("No good home");
		expect(text).not.toContain("[[Programming/C# Notes]]");
	});

	it("the other characters too, and an ordinary orphan beside it is placed as before", async () => {
		const names = ["Programming/Notes [draft].md", "Programming/Block^ref.md", "Programming/C# Notes.md"];
		const v = new FakeVault({ ...linkedPair, "Programming/Index.md": `${body}[[Alpha]]\n`, "Programming/Plain.md": body, ...Object.fromEntries(names.map((n) => [n, body])) });
		const p = await proposeOrphanHomes(v, ["Programming/Plain.md", ...names]);
		expect(pairs(p.homes)).toEqual(["Programming/Plain.md <- Programming/Index.md (hub)"]);
		expect(p.homeless).toEqual(names);
		expect(renderOrphanProposal(p)).toContain("their names contain a character a link cannot carry (# ^ [ ] |). Renaming them is the way out.");
	});

	it("no edit is planned for one, by the related section or by a mention", async () => {
		for (const evidence of ["hub", "mention"] as const) {
			const plan = await planOrphanLinks(vault(), [{ orphan, home: "Programming/Index.md", evidence }]);
			expect(plan.changes, evidence).toEqual([]);
			expect(plan.skipped, evidence).toEqual(["`Programming/C# Notes` ← [[Programming/Index]]: its name contains a character a link cannot carry (# ^ [ ] |)"]);
		}
	});
});

describe("a note with mixed line endings", () => {
	const add = (content: string, ...links: string[]) => addRelatedLinks(content, links);

	it("keeps every line's own ending when a link joins its related section", () => {
		// Before: every lone LF of the note became CRLF for one added line.
		expect(add("intro\r\ntext\n## Related\n- [[a]]\n", "[[B]]")).toBe("intro\r\ntext\n## Related\n- [[a]]\n- [[B]]\n");
		expect(add("a\nb\r\n## Related\r\n- [[a]]\r\n\r\n## After\ntext\n", "[[B]]")).toBe("a\nb\r\n## Related\r\n- [[a]]\r\n- [[B]]\r\n\r\n## After\ntext\n");
		expect(add("x\r\ny\n## Related\n- [[a]]", "[[B]]")).toBe("x\r\ny\n## Related\n- [[a]]\n- [[B]]");
		// The text before and after the insertion is the note's own, byte for byte.
		const note = "one\r\ntwo\n\n## See also\n\nProse.\r\n\n# Next\r\nlast\n";
		const out = add(note, "[[B]]")!;
		const at = note.indexOf("\n# Next");
		expect(out.startsWith(note.slice(0, at))).toBe(true);
		expect(out.endsWith(note.slice(at))).toBe(true);
		// The new lines end the way the line before them does (CRLF here).
		expect(out.slice(at, out.length - (note.length - at))).toBe("\r\n- [[B]]\r\n");
	});

	it("a new Related section at the end takes the ending of the note's last line of text, and that line keeps its own", () => {
		// Before: the last line's LF became CRLF because the note has a CRLF somewhere.
		expect(add("intro\r\ntext\n", "[[B]]")).toBe("intro\r\ntext\n\n## Related\n\n- [[B]]\n");
		expect(add("intro\ntext\r\n", "[[B]]")).toBe("intro\ntext\r\n\r\n## Related\r\n\r\n- [[B]]\r\n");
		expect(add("intro\r\ntext\nlast", "[[B]]")).toBe("intro\r\ntext\nlast\n\n## Related\n\n- [[B]]");
	});
});

describe("closest by meaning has to stand out", () => {
	const orphan = "People/Joey Peonio.md";
	const others = ["People/Ann Able.md", "People/Bob Baker.md", "People/Cy Cole.md", "People/Di Dane.md"];
	const vault = () => new FakeVault({ ...linkedPair, [orphan]: body, ...Object.fromEntries(others.map((o) => [o, `${body}[[Alpha]]`])) });
	const propose = (scores: number[], refused?: (orphan: string, home: string) => boolean) =>
		proposeOrphanHomes(vault(), [orphan], { noteVectors: new Map([[orphan, vec(0)], ...scores.map((s, i): [string, Float32Array] => [others[i]!, vec(apart(s))])]), refused });

	it(`several notes about equally near (a family from one template) give no home: the lead is ${HOME_LEAD}`, async () => {
		const p = await propose([0.93, 0.93, 0.93, 0.93]);
		expect(p.homes).toEqual([]);
		expect(p.homeless).toEqual([orphan]);
		// They are still what the model is offered to choose among.
		expect(p.candidates[orphan]).toEqual(others.slice(0, 3));
		expect((await propose([0.93, 0.92, 0.9, 0.5])).homes).toEqual([]);
	});

	it("one note well ahead of the rest is the home; so is the nearer of two", async () => {
		expect(pairs((await propose([0.9, 0.6, 0.6, 0.6])).homes)).toEqual(["People/Joey Peonio.md <- People/Ann Able.md (meaning)"]);
		// Measured against the third, so two good homes do not cancel each other.
		expect(pairs((await propose([0.9, 0.89, 0.6, 0.6])).homes)).toEqual(["People/Joey Peonio.md <- People/Ann Able.md (meaning)"]);
		expect(pairs((await propose([0.9, 0.9])).homes)).toEqual(["People/Joey Peonio.md <- People/Ann Able.md (meaning)"]);
		expect(pairs((await propose([0.9, 0.9 - HOME_LEAD - 0.001, 0.9 - HOME_LEAD - 0.001])).homes)).toHaveLength(1);
	});

	it("a turned-down note is still part of the family: refusing one of three about equally near does not bring up the next", async () => {
		const p = await propose([0.92, 0.9, 0.89, 0.6], (_o, home) => home === others[0]);
		expect(p.homes).toEqual([]);
		expect(p.homeless).toEqual([orphan]);
		expect(p.withheld).toBe(1);
	});

	it("with the nearest turned down and only the next about as near, the next is the home", async () => {
		const p = await propose([0.92, 0.9, 0.6, 0.6], (_o, home) => home === others[0]);
		expect(pairs(p.homes)).toEqual(["People/Joey Peonio.md <- People/Bob Baker.md (meaning)"]);
		expect(p.withheld).toBe(1);
	});
});

describe("a hub by its links counts the notes of that folder only", () => {
	const books = { "Books/Book 1.md": `${body}[[Book 2]]`, "Books/Book 2.md": body, "Books/Book 3.md": body };

	it("a well-linked note at the top of the vault is not the hub of the top", async () => {
		const vault = new FakeVault({ ...books, "Master Task List.md": body, "Reading List.md": `${body}[[Book 1]] [[Book 2]] [[Book 3]]` });
		const p = await proposeOrphanHomes(vault, ["Master Task List.md"]);
		expect(p.homes).toEqual([]);
		expect(p.homeless).toEqual(["Master Task List.md"]);
	});

	it("three other top-level notes gathered on one still make it the hub", async () => {
		const vault = new FakeVault({ "Master Task List.md": body, "Reading List.md": body, "One.md": `${body}[[Reading List]]`, "Two.md": `${body}[[Reading List]]`, "Three.md": `${body}[[Reading List]]` });
		expect(pairs((await proposeOrphanHomes(vault, ["Master Task List.md"])).homes)).toEqual(["Master Task List.md <- Reading List.md (hub)"]);
	});

	it("nor is a note of a parent folder that links into one project the hub for another", async () => {
		const vault = new FakeVault({
			"Work/Planning.md": `${body}[[Step 1]] [[Step 2]] [[Step 3]]`,
			"Work/Project A/Step 1.md": body,
			"Work/Project A/Step 2.md": body,
			"Work/Project A/Step 3.md": body,
			"Work/Project B/Deep/Stray.md": body,
		});
		expect((await proposeOrphanHomes(vault, ["Work/Project B/Deep/Stray.md"])).homes).toEqual([]);
	});
});

describe("a mention turned down under Link mentions", () => {
	afterEach(() => vi.restoreAllMocks());

	it("does not come back as the orphan's home: the next evidence is used and the proposal counts it", async () => {
		const h = standIn();
		const r = await gardenVault(h.vault);
		expect(r.mentions).toEqual([{ path: "Log.md", target: ORPHAN, count: 1 }]);
		answer("reject");
		await h.p.applyGardenAction("link-mentions", r, 6, "chat");
		expect(h.p.gardenMemory.dismissed.map((d) => d.key)).toEqual([mentionKey({ path: "Log.md", target: ORPHAN })]);

		const out = await h.p.proposeOrphanLinks(report([ORPHAN]));
		expect(out.proposal!.homes).toEqual([{ orphan: ORPHAN, home: "Projects/Projects.md", evidence: "hub" }]);
		expect(out.proposal!.withheld).toBe(1);
		expect(out.markdown).toContain("*Left out 1 home you turned down before; `/garden-restore` brings it back.*");
		// And /garden-restore brings it back here as it does there.
		await h.p.restoreGardenSuggestions();
		expect((await h.p.proposeOrphanLinks(report([ORPHAN]))).proposal!.homes[0]!.home).toBe("Log.md");
	});

	it("turned down after the proposal was shown: the words are left alone and the link goes under Related", async () => {
		const h = standIn();
		const first = await h.p.proposeOrphanLinks(report([ORPHAN]));
		expect(first.proposal!.homes[0]).toEqual({ orphan: ORPHAN, home: "Log.md", evidence: "mention" });
		answer("reject");
		await h.p.applyGardenAction("link-mentions", await gardenVault(h.vault), 6, "chat");
		vi.restoreAllMocks();
		answer("approve");
		await h.p.applyOrphanLinks(first.proposal!.homes, 7, "chat");
		const log = await h.vault.read("Log.md");
		expect(log).toContain("Worked on the Chess Robot today.");
		expect(log).toContain("## Related\n\n- [[Projects/Chess Robot]]\n");
	});

	it("a name no longer linked anywhere is no evidence, but its folder's hub is still its home, by the related section", async () => {
		const h = standIn({
			notes: { ...linkedPair, [ORPHAN]: body, "Log.md": `${body}Worked on the Chess Robot today. See [[Alpha]].\n`, "Projects/Projects.md": `${body}The Chess Robot is one of them. [[Alpha]]\n` },
		});
		h.p.gardenMemory.dismissed.push({ key: mentionTargetKey(ORPHAN), label: "every mention of [[Projects/Chess Robot]]", at: "2026-12-04", target: ORPHAN });
		const out = await h.p.proposeOrphanLinks(report([ORPHAN]));
		expect(out.proposal!.homes).toEqual([{ orphan: ORPHAN, home: "Projects/Projects.md", evidence: "hub" }]);
		answer("approve");
		await h.p.applyOrphanLinks(out.proposal!.homes, 7, "chat");
		const hub = await h.vault.read("Projects/Projects.md");
		expect(hub).toContain("The Chess Robot is one of them.");
		expect(hub).toContain("## Related\n\n- [[Projects/Chess Robot]]\n");
		// With learning off, what was turned down is not applied.
		const off = standIn({ learning: false });
		off.p.gardenMemory.dismissed.push({ key: mentionKey({ path: "Log.md", target: ORPHAN }), label: "x", at: "2026-12-04" });
		expect((await off.p.proposeOrphanLinks(report([ORPHAN]))).proposal!.homes[0]!.home).toBe("Log.md");
	});
});
