import { describe, expect, it } from "vitest";
import {
	CHAT_CAP,
	LEGACY_SUGGESTIONS_NOTE,
	countWordOccurrences,
	findMention,
	gardenFixes,
	gardenVault,
	maskProse,
	mentionName,
	planCopyRemoval,
	planGardenAction,
	planLinkRepairs,
	planMentionLinks,
	renderGardenChat,
	renderPlanResult,
	type GardenReport,
} from "../src/gardener";
import { orphanModelPrompt } from "../src/orphan-homes";
import { FakeVault } from "./fakes";
import { each } from "./random";
import { stopwatch } from "./spent";

function vaultWithProblems(): FakeVault {
	const v = new FakeVault({
		"Projects/Chess Robot.md": "# Chess Robot\n\nThe gantry moves pieces. See [[Ideas/Sensors]] and [[Ideas/Nope]].\n\nMarcus Vale built the frame; the chess robot drags pieces. " + "More text. ".repeat(20),
		"Ideas/Sensors.md": "# Sensors\n\nHall sensors are cheap. The Chess Robot uses them, and the chess robot likes them.\n" + "Detail. ".repeat(30),
		"People/Marcus Vale.md": "# Marcus Vale\n\nFriend from the makerspace.",
		"Ideas/Lonely.md": "# Lonely\n\nNobody links here and I link nowhere, but I have enough words to not be a stub at all, really quite a few of them.",
		"Ideas/Stub.md": "# Stub\n\ntodo",
		"Daily/2026-10-01.md": "# 2026-10-01\n\n## Done\n\n- x\n\n## Capture\n\n- a\n- b\n- c\n- d\n\n## Tomorrow\n",
		"Daily/2026-10-02.md": "# 2026-10-02\n\n## Done\n\n- y\n\n## Capture\n\n- one liner\n",
		"Templates/Daily.md": "# {{date}}",
		[LEGACY_SUGGESTIONS_NOTE]: "# Vault Suggestions\n\n- [ ] [[Ideas/Gone]] old finding",
	});
	return v;
}

const OPTS = { dailyFolder: "Daily", inboxHeading: "Capture", exclude: (p: string) => p.startsWith("Templates/") };

describe("gardenVault", () => {
	it("finds broken links, orphans, unlinked mentions, stubs and full inboxes", async () => {
		const vault = vaultWithProblems();
		const r = await gardenVault(vault, { ...OPTS, now: new Date(2026, 10, 7, 12) });
		expect(r.generated).toBe("2026-11-07");
		expect(r.notes).toBe(7);
		expect(r.broken).toEqual([{ path: "Projects/Chess Robot.md", target: "Ideas/Nope" }]);
		// Marcus Vale is only ever mentioned in prose, never linked, so it is an orphan too.
		expect(r.orphans).toEqual(["Ideas/Lonely.md", "Ideas/Stub.md", "People/Marcus Vale.md"]);
		// "Chess Robot" appears once in Sensors as a name (the lower-case "chess robot" is not counted,
		// nor would a wikilink be) and Marcus Vale once in Chess Robot; a note never mentions itself.
		expect(r.mentions).toEqual([
			{ path: "Ideas/Sensors.md", target: "Projects/Chess Robot.md", count: 1 },
			{ path: "Projects/Chess Robot.md", target: "People/Marcus Vale.md", count: 1 },
		]);
		expect(r.stubs).toEqual([
			{ path: "Ideas/Stub.md", chars: 4 },
			{ path: "People/Marcus Vale.md", chars: 27 },
		]);
		expect(r.inboxes).toEqual([{ path: "Daily/2026-10-01.md", lines: 4 }]);
		expect(r.duplicates).toEqual([]);
	});

	it("recognises daily notes by name when no folder is configured", async () => {
		const vault = new FakeVault({ "2026-01-01.md": "# d\n\n## Capture\n\n- a\n- b\n- c\n", "Note With Name.md": "# n\n\nx" });
		const r = await gardenVault(vault, {});
		expect(r.inboxes).toEqual([{ path: "2026-01-01.md", lines: 3 }]);
		expect(r.orphans).toEqual(["Note With Name.md"]);
		expect(r.stubs.map((s) => s.path)).toEqual(["Note With Name.md"]);
	});

	it("ignores the checklist note older versions wrote", async () => {
		const r = await gardenVault(vaultWithProblems(), OPTS);
		expect(r.broken.map((b) => b.target)).not.toContain("Ideas/Gone");
	});

	it("does not call a note that is one query block a stub", async () => {
		const vault = new FakeVault({ "Master Task List.md": "```tasks\nnot done\nsort by due\ngroup by filename\nhide backlink\n```\n", "Hub.md": "See [[Master Task List]] for everything open. " + "x ".repeat(40) });
		expect((await gardenVault(vault, {})).stubs).toEqual([]);
	});
});

describe("broken links", () => {
	it("tells a link whose target moved from one whose target is gone", async () => {
		const vault = new FakeVault({
			"Hub.md": "Tools: [[Old/GenKIC]], [[Old/GenKIC|the mover]] and ![[Old/Vanished]]. Audio: [[Recording 1.m4a]] and [[Lost.m4a]]. " + "x ".repeat(40),
			"New/GenKIC.md": "Generalized kinematic closure. " + "y ".repeat(60),
		});
		vault.seedFile("School/attachments/Recording 1.m4a");
		const r = await gardenVault(vault, {});
		// A bare attachment name resolves wherever the file is, as in Obsidian; [[Old/GenKIC]] does not
		// resolve to New/GenKIC, but that is the one note of that name, so it is what the link meant.
		expect(r.broken).toEqual([
			{ path: "Hub.md", target: "Old/GenKIC", suggestion: "New/GenKIC.md" },
			{ path: "Hub.md", target: "Old/Vanished" },
			{ path: "Hub.md", target: "Lost.m4a" },
		]);
		const md = renderGardenChat(r);
		expect(md).toContain("- [[Hub]] links to `[[Old/GenKIC]]` — it is now [[New/GenKIC]]");
		expect(gardenFixes(r).find((f) => f.action === "repair-links")).toEqual({ action: "repair-links", label: "Repoint 1 moved link" });
	});

	it("does not guess when two notes have the name", async () => {
		const vault = new FakeVault({ "Hub.md": "[[Old/Notes]] " + "x ".repeat(40), "A/Notes.md": "a ".repeat(60), "B/Notes.md": "b ".repeat(60) });
		expect((await gardenVault(vault, {})).broken).toEqual([{ path: "Hub.md", target: "Old/Notes" }]);
	});

	it("repoints every form of the link in one edit per note, keeping aliases and headings", async () => {
		const vault = new FakeVault({
			"Hub.md": "Tools: [[Old/GenKIC]], [[Old/GenKIC|the mover]], [[Old/GenKIC#Tutorial]] and ![[Old/GenKIC]]. Not [[Old/GenKIC2]].",
			"New/GenKIC.md": "x",
		});
		const plan = await planLinkRepairs(vault, [{ path: "Hub.md", target: "Old/GenKIC", suggestion: "New/GenKIC.md" }]);
		expect(plan.skipped).toEqual([]);
		expect(plan.changes).toHaveLength(1);
		expect(plan.changes[0]).toMatchObject({ tool: "edit_note", path: "Hub.md", summary: "Hub.md: [[Old/GenKIC]] → [[New/GenKIC]]" });
		expect(plan.changes[0].after).toBe("Tools: [[New/GenKIC]], [[New/GenKIC|the mover]], [[New/GenKIC#Tutorial]] and ![[New/GenKIC]]. Not [[Old/GenKIC2]].");
	});

	it("skips a repair whose link or target has gone since the report", async () => {
		const vault = new FakeVault({ "Hub.md": "nothing to see", "New/GenKIC.md": "x" });
		const plan = await planLinkRepairs(vault, [
			{ path: "Hub.md", target: "Old/GenKIC", suggestion: "New/GenKIC.md" },
			{ path: "Hub.md", target: "Old/Other", suggestion: "New/Other.md" },
			{ path: "Hub.md", target: "Old/NoIdea" },
		]);
		expect(plan.changes).toEqual([]);
		expect(plan.skipped).toHaveLength(2);
	});
});

describe("unlinked mentions", () => {
	it("looks only for names that are distinctive", () => {
		// A name with a capital is looked for as written; a lower-case one in any case.
		expect(mentionName("Chess Robot")).toEqual({ name: "Chess Robot", exact: true });
		expect(mentionName("meeting notes")).toEqual({ name: "meeting notes", exact: false });
		expect(mentionName("GenKIC")).toEqual({ name: "GenKIC", exact: true });
		expect(mentionName("HighFold2")).toEqual({ name: "HighFold2", exact: true });
		// Ordinary single words, whatever their case, and dates.
		for (const n of ["Classes", "Bioinformatics", "PROPERTIES", "README", "2026-10-01", "2026-10-01 Standup", "Notes"]) expect(mentionName(n)).toBeNull();
	});

	it("a tag that carries the name is not a mention, and linking never rewrites it", async () => {
		const name = { name: "LitTriage", exact: true };
		expect(findMention("#LitTriage", name)).toBeNull();
		expect(findMention("Filed as #reading/LitTriage and #LitTriage/later.", name)).toBeNull();
		expect(findMention("see #LitTriage and LitTriage", name)).toEqual({ at: 19, text: "LitTriage" });
		expect(findMention("see #project-notes", { name: "project-notes", exact: false })).toBeNull();
		// Blanked at the same length, so offsets hold; a heading and a # that starts no tag are as before.
		const note = "# LitTriage\n\nTagged #LitTriage, issue # LitTriage.\n";
		expect(maskProse(note)).toHaveLength(note.length);
		expect(findMention(note, name)).toEqual({ at: note.lastIndexOf("LitTriage"), text: "LitTriage" });
		// An emoji or a combining mark (a decomposed é) is part of a tag too, and is blanked at its length in UTF-16 units.
		for (const tag of ["#📚/LitTriage", "#🌱LitTriage", "#café/LitTriage", "#👩‍🔬/LitTriage", "#❤️/LitTriage"]) {
			expect(findMention(tag, name), tag).toBeNull();
			expect(findMention(`Filed as ${tag}.`, name), tag).toBeNull();
			const text = `Tagged ${tag}, then LitTriage.`;
			expect(maskProse(text), tag).toHaveLength(text.length);
			expect(findMention(text, name), tag).toEqual({ at: text.lastIndexOf("LitTriage"), text: "LitTriage" });
		}
		const long ="Enough words that this note is not a stub at all, really quite a few of them here.";
		const vault = new FakeVault({ "Personal/LitTriage.md": long, "Reading.md": `${long} Sorted with #LitTriage.` });
		expect((await gardenVault(vault)).mentions).toEqual([]);
	});

	it("leaves out the folder's own note, notes already linked, shared names and ordinary words", async () => {
		const vault = new FakeVault({
			"School/Machine Learning.md": "# Machine Learning\n\nThe course note. " + "x ".repeat(50),
			"School/Machine Learning/2026-09-10.md": "Today in machine learning: supervised machine learning. " + "y ".repeat(50),
			"School/Classes.md": "List of classes this term. " + "z ".repeat(50),
			"School/Bioinformatics/2026-09-11.md": "Two classes of alignment; machine learning comes later (see Machine Learning), and GenKIC is unrelated. genkic in lower case is not the note. " + "w ".repeat(40),
			"Work/GenKIC.md": "Generalized kinematic closure. " + "k ".repeat(60),
			"Work/Chess Robot.md": "The robot. See [[Work/GenKIC]]: GenKIC closes loops. " + "c ".repeat(50),
			"A/Shared Name.md": "a ".repeat(60),
			"B/Shared Name.md": "b ".repeat(60),
			"Log.md": "The shared name appears here. " + "l ".repeat(50),
		});
		const r = await gardenVault(vault, {});
		expect(r.mentions).toEqual([
			{ path: "School/Bioinformatics/2026-09-11.md", target: "School/Machine Learning.md", count: 1 },
			{ path: "School/Bioinformatics/2026-09-11.md", target: "Work/GenKIC.md", count: 1 },
		]);
	});

	it("masks everything that is not prose without moving anything", () => {
		const note = "---\ntitle: Chess Robot\n---\n# Chess Robot\n\n`Chess Robot` and [[Chess Robot]] and [Chess Robot](https://x.y/Chess Robot)\n| Chess Robot | table |\n```\nChess Robot\n```\nReal Chess Robot here.";
		const masked = maskProse(note);
		expect(masked.length).toBe(note.length);
		expect(countWordOccurrences(masked, "Chess Robot")).toBe(1);
		expect(masked.indexOf("Chess Robot")).toBe(note.lastIndexOf("Chess Robot"));
	});

	it("links the first mention as written, one edit per note", async () => {
		const vault = new FakeVault({
			"Ideas/Sensors.md": "# Sensors and the Chess Robot\n\nHall sensors are cheap. The chess robot uses them, and the Chess Robot likes them. GenKIC too. Our meeting Notes say so.",
			"Projects/Chess Robot.md": "x",
			"Work/GenKIC.md": "y",
			"Log/meeting notes.md": "z",
		});
		const plan = await planMentionLinks(vault, [
			{ path: "Ideas/Sensors.md", target: "Projects/Chess Robot.md" },
			{ path: "Ideas/Sensors.md", target: "Work/GenKIC.md" },
			{ path: "Ideas/Sensors.md", target: "Log/meeting notes.md" },
			{ path: "Ideas/Sensors.md", target: "Work/Gone Away.md" },
		]);
		expect(plan.changes).toHaveLength(1);
		// The heading is left alone, and so is the lower-case "chess robot"; a lower-case name is
		// matched in any case, and the words keep theirs as the alias.
		expect(plan.changes[0].after).toBe(
			"# Sensors and the Chess Robot\n\nHall sensors are cheap. The chess robot uses them, and the [[Projects/Chess Robot|Chess Robot]] likes them. [[Work/GenKIC|GenKIC]] too. Our [[Log/meeting notes|meeting Notes]] say so.",
		);
		expect(plan.changes[0].summary).toBe('Ideas/Sensors.md: linked "Chess Robot" to [[Projects/Chess Robot]]; linked "GenKIC" to [[Work/GenKIC]]; linked "meeting Notes" to [[Log/meeting notes]]');
		expect(plan.skipped).toEqual(["[[Ideas/Sensors]]: no plain mention of [[Work/Gone Away]] left"]);
		// Applied, nothing is left to link.
		await vault.modify("Ideas/Sensors.md", plan.changes[0].after);
		expect((await planMentionLinks(vault, [{ path: "Ideas/Sensors.md", target: "Work/GenKIC.md" }])).changes).toEqual([]);
	});
});

describe("countWordOccurrences", () => {
	it("matches whole words only", () => {
		expect(countWordOccurrences("the chess robot and chess robots", "chess robot")).toBe(1);
		expect(countWordOccurrences("sensors, sensors.", "sensors")).toBe(2);
		expect(countWordOccurrences("supersensors", "sensors")).toBe(0);
	});
});

const BODY = (name: string) => `\`${name}\` is useful for the following scenarios:\n\n- Given a structure, one wants to covalently connect new residues.\n- Given a structure, one wants to insert new residues after an anchor.\n- One wants to generate a peptide of known length from scratch.\n`;

function vaultWithCopies(): FakeVault {
	return new FakeVault({
		// A folder that was copied: the same notes twice, each copy linking within its own folder.
		"Work/Tools/PeptideStubMover.md": BODY("PeptideStubMover"),
		"Work/Rosetta Tools/PeptideStubMover.md": BODY("PeptideStubMover"),
		"Work/Tools/GenKIC.md": "Closure. Uses [[Work/Tools/PeptideStubMover]] to add loop residues to a pose that lacks a loop, then closes it.\n" + BODY("GenKIC"),
		"Work/Rosetta Tools/GenKIC.md": "---\ntags: [rosetta]\n---\nClosure. Uses [[Work/Rosetta Tools/PeptideStubMover]] to add loop residues to a pose that lacks a loop, then closes it.\n\n" + BODY("GenKIC"),
		"Work/Rosetta Tools/Code Snippets.md": "Snippets for [[Work/Rosetta Tools/GenKIC]] and [[Work/Rosetta Tools/PeptideStubMover]]. " + "s ".repeat(50),
		"Work/Project.md": "Old links: [[Work/Tools/GenKIC]] and [[Work/Tools/PeptideStubMover|the stub mover]]. " + "p ".repeat(50),
	});
}

describe("duplicates", () => {
	it("finds identical copies without an index and keeps the one the vault points at", async () => {
		const r = await gardenVault(vaultWithCopies(), {});
		// Frontmatter, blank lines and the folder inside a wikilink do not make two notes different.
		expect(r.duplicates).toEqual([
			{ a: "Work/Rosetta Tools/PeptideStubMover.md", b: "Work/Tools/PeptideStubMover.md", score: 1, identical: true },
			{ a: "Work/Rosetta Tools/GenKIC.md", b: "Work/Tools/GenKIC.md", score: 1, identical: true },
		]);
		const md = renderGardenChat(r, { hasIndex: false });
		expect(md).toContain("- [[Work/Tools/GenKIC]] is a copy of [[Work/Rosetta Tools/GenKIC]] (identical text)");
		expect(md).toContain("Only exact copies are detected without semantic search");
		expect(gardenFixes(r).map((f) => f.label)).toContain("Remove 2 identical copies");
	});

	it("does not report notes the index calls similar unless they share their lines", async () => {
		const slides = "> [!note]- Slide text\n> Machine learning is a field of inquiry devoted to understanding methods that learn.\n> Programs learn patterns from data, not hard-coded rules.\n";
		const lecture = (date: string, body: string) => `---\ncourse: Machine Learning\ndate: ${date}\n---\n\n## Slides\n\n${slides}\n## Summary\n\n${body}\n`;
		const vault = new FakeVault({
			"School/ML/2026-09-10.md": lecture("2026-09-10", "- Linear regression fits a line by least squares to the training data.\n- The bias term shifts the line away from the origin.\n- Gradient descent follows the slope of the loss downhill."),
			"School/ML/2026-09-17.md": lecture("2026-09-17", "- Logistic regression squashes a linear score through the sigmoid.\n- Cross-entropy is the loss that goes with the sigmoid output.\n- A decision boundary is where the score crosses zero."),
			"Notes/Regression.md": "# Regression\n\n- Linear regression fits a line by least squares to the training data.\n- The bias term shifts the line away from the origin.\n- Gradient descent follows the slope of the loss downhill.\n- Regularisation keeps the weights small.\n",
		});
		const same = new Float32Array([1, 0]);
		const vectors = new Map([...vault.listNotes().map((n) => [n.path, same] as const)]);
		// No daily folder is set, so dated names would be skipped as daily notes; name one.
		const r = await gardenVault(vault, { dailyFolder: "Daily", noteVectors: vectors });
		// The two lectures share a template and a slide deck, not their content. The regression note
		// repeats one lecture's three points.
		expect(r.duplicates).toEqual([{ a: "Notes/Regression.md", b: "School/ML/2026-09-10.md", score: 1, identical: false }]);
		expect(renderGardenChat(r)).toContain("- [[School/ML/2026-09-10]] shares 100% of its lines with [[Notes/Regression]]");
		const review = gardenFixes(r).find((f) => f.action === "review-similar")!;
		expect(review.prompt).toContain("[[School/ML/2026-09-10]] shares 100% of its lines with [[Notes/Regression]]");
		expect(review.prompt).toContain("Change nothing yet");
	});

	it("repoints links to the copy, then moves it to the trash", async () => {
		const vault = vaultWithCopies();
		const r = await gardenVault(vault, {});
		const plan = (await planGardenAction(vault, "remove-copies", r))!;
		expect(plan.skipped).toEqual([]);
		expect(plan.changes.map((c) => `${c.tool} ${c.path}`)).toEqual(["edit_note Work/Project.md", "delete_file Work/Tools/GenKIC.md", "delete_file Work/Tools/PeptideStubMover.md"]);
		// The copy that is itself going is not edited but goes before the one it links to; the note that stays is untouched.
		expect(plan.changes[0].after).toContain("Old links: [[Work/Rosetta Tools/GenKIC]] and [[Work/Rosetta Tools/PeptideStubMover|the stub mover]].");
		expect(plan.changes[2]).toMatchObject({ after: "", summary: "Delete Work/Tools/PeptideStubMover.md (identical to Work/Rosetta Tools/PeptideStubMover.md; moved to the trash)" });
	});

	it("moves a link to the copy however it is written; a link to another note stays as it is", async () => {
		const plan = async (link: string, notes: Record<string, string> = {}, a = "Gantry.md", b = "Old/Gantry copy.md", source = "Log/Day.md") => {
			const vault = new FakeVault({ [a]: "same text", [b]: "same text", [source]: `before ${link} after`, ...notes });
			const p = await planCopyRemoval(vault, [{ a, b, score: 1, identical: true }]);
			const text = p.changes.find((c) => c.path === source)?.after ?? `before ${link} after`;
			return { link: text.slice(7, -6), removed: p.changes.some((c) => c.tool === "delete_file"), skipped: p.skipped };
		};
		for (const [was, now] of [
			["[[Old/Gantry copy]]", "[[Gantry]]"],
			["[[Gantry copy]]", "[[Gantry]]"],
			["[[gantry copy.md]]", "[[Gantry]]"],
			["![[Gantry copy#Belt|the belt]]", "![[Gantry#Belt|the belt]]"],
			["[[../Old/Gantry copy|x]]", "[[Gantry|x]]"],
			["[words](../Old/Gantry%20copy.md)", "[words](Gantry.md)"],
			["[words](<Old/Gantry copy.md>)", "[words](<Gantry.md>)"],
			["[words](Old/Gantry%20copy.md#Belt)", "[words](Gantry.md#Belt)"],
			["[[Gantry copy]] and [[Gantry copy|again]]", "[[Gantry]] and [[Gantry|again]]"],
			["[[Gantry copy]], not [[Gantry copy 2]] or [[Belt]] or [x](https://example.org/Old/Gantry%20copy.md)", "[[Gantry]], not [[Gantry copy 2]] or [[Belt]] or [x](https://example.org/Old/Gantry%20copy.md)"],
		]) expect(await plan(was), was).toEqual({ link: now, removed: true, skipped: [] });
		// The short name of the note that stays is used only where it leads there; brackets in a name are written so that the link holds.
		expect((await plan("[[Copy]]", {}, "B/Gantry (1).md", "Copy.md")).link).toBe("[[Gantry (1)]]");
		expect((await plan("[x](Copy.md)", {}, "B/Gantry (1).md", "Copy.md")).link).toBe("[x](Gantry%20%281%29.md)");
		expect((await plan("[[Copy]]", { "A/Gantry.md": "another" }, "Z/Gantry.md", "Copy.md")).link).toMatch(/^\[\[(Z\/)?Gantry\]\]$/);
		// Two notes of one name: the short name leads to the one that is left.
		expect(await plan("[[Gantry]]", {}, "Gantry.md", "Old/Gantry.md")).toEqual({ link: "[[Gantry]]", removed: true, skipped: [] });
	});

	it("keeps a copy when a note links to it in a way that cannot be changed", async () => {
		const vault = new FakeVault({ "Gantry.md": "same text", "Gantry copy.md": "same text", "Day.md": "no link that can be seen" });
		vault.getMetadata = () => ({ tags: [], links: [], backlinks: ["Day.md"], headings: [], frontmatter: {} });
		const plan = await planCopyRemoval(vault, [{ a: "Gantry.md", b: "Gantry copy.md", score: 1, identical: true }]);
		expect(plan.changes).toEqual([]);
		expect(plan.skipped).toEqual(["[[Gantry copy]]: kept, because [[Day]] links to it in a way that could not be changed here"]);
	});

	it("two index notes are no copies when their links are written with signs for letters and lead to other notes", async () => {
		const index = (link: string) => `# Index\n\n${"What there is to do in this one, in the order it has to be done. ".repeat(3)}\n\nSee ${link} for all of it.\n`;
		const files = (link: string) => ({ "Haus/Index.md": index(link), "Boot/Index.md": index(link), "Haus/Übersicht.md": "Dach und Keller\n", "Boot/Übersicht.md": "Mast und Segel\n" });
		for (const link of ["[Übersicht](%C3%9Cbersicht.md)", "[Übersicht](<Übersicht.md>)", "[Übersicht](%C3%9Cbersicht.md#Teil%20eins)"]) {
			const vault = new FakeVault(files(link));
			vault.linkTarget = (l, from) => (/^Übersicht(\.md)?$/.test(l) ? `${from.split("/")[0]}/Übersicht.md` : null);
			expect((await gardenVault(vault)).duplicates.filter((d) => d.identical), link).toEqual([]);
		}
		// One that is written wrong is looked for as it stands.
		const odd = new FakeVault(files("[a](100%.md)"));
		const asked: string[] = [];
		odd.linkTarget = (l) => (asked.push(l), null);
		expect((await gardenVault(odd)).duplicates).toHaveLength(1);
		expect(new Set(asked)).toEqual(new Set(["100%.md"]));
	});

	it("notes of two projects are no copies when the index they lead to is another one: by its properties, or by where its own links lead", async () => {
		const project = (name: string, index: string, client = "Client") => ({
			[`${name}/Index.md`]: `---\nproject: ${index}\n---\n# Index\n\nEverything about this project starts here, whoever is new reads it from top to bottom.\n\n- [[${name}/Tasks]]\n- [[${name}/Client]]\n`,
			[`${name}/Tasks.md`]: `# Tasks\n\nBack to [[${name}/Index]].\nAsk for the drawings before anything is ordered, and for the plan of the pipes before the first wall is touched.\n`,
			[`${name}/Client.md`]: `${client} wants everything in writing, and twice, because the last builder kept no record of anything.\n`,
		});
		const copies = async (notes: Record<string, string>) => (await gardenVault(new FakeVault(notes))).duplicates.filter((d) => d.identical).map((d) => [d.a, d.b].sort().join(" = ")).sort();
		expect(await copies({ ...project("Alpha", "Alpha"), ...project("Beta", "Beta") })).toEqual(["Alpha/Client.md = Beta/Client.md"]);
		expect(await copies({ ...project("Alpha", "x"), ...project("Beta", "x", "Somebody else") })).toEqual([]);
		// The whole folder was copied: every note of it is one.
		expect(await copies({ ...project("Alpha", "x"), ...project("Beta", "x") })).toEqual(["Client", "Index", "Tasks"].map((n) => `Alpha/${n}.md = Beta/${n}.md`));
	});

	it("a note whose property links lead to notes that differ is no exact copy, one whose links lead to the same is", async () => {
		const project = (name: string, about: string, target = `${name}/Index`) => ({
			[`${name}/Tasks.md`]: `---\nup: "[[${target}]]"\n---\nAsk for the drawings before anything is ordered, and for the plan of the pipes before the first wall is touched.\n`,
			[`${name}/Index.md`]: `${about}\n`,
		});
		const kinds = async (notes: Record<string, string>) => (await gardenVault(new FakeVault(notes))).duplicates.filter((d) => /Tasks/.test(d.a)).map((d) => d.identical);
		expect(await kinds({ ...project("Alpha", "The house by the lake."), ...project("Beta", "The barn on the hill.") })).toEqual([false]);
		expect(await kinds({ ...project("Alpha", "The house by the lake."), ...project("Beta", "The house by the lake.") })).toEqual([true]);
		expect(await kinds({ ...project("Alpha", "The house by the lake."), ...project("Beta", "The barn on the hill.", "Alpha/Index") })).toEqual([true]);
		// Over a note between them as well: Plan leads to Tasks, and the property of Tasks to the index.
		const plan = (name: string) => ({ [`${name}/Plan.md`]: `What has to be done this month, and by whom, stands in the note on the tasks, not here.\n[[${name}/Tasks]]\n` });
		const plans = async (notes: Record<string, string>) => (await gardenVault(new FakeVault(notes))).duplicates.filter((d) => /Plan/.test(d.a)).map((d) => d.identical);
		expect(await plans({ ...plan("Alpha"), ...plan("Beta"), ...project("Alpha", "The house by the lake."), ...project("Beta", "The barn on the hill.") })).not.toContain(true);
		expect(await plans({ ...plan("Alpha"), ...plan("Beta"), ...project("Alpha", "The house by the lake."), ...project("Beta", "The house by the lake.") })).toEqual([true]);
	});

	it("the links of two properties are not taken for each other: whose homework it is stands in one, what it is near in the other", async () => {
		const homes = { "Math/Index.md": "What the maths course is about, week for week.", "Physics/Index.md": "What the physics course is about, with the rules of the laboratory.", "Math copy/Index.md": "What the maths course is about, week for week." };
		const work = (properties: string) => `---\n${properties}\n---\nRead the script once more, redo the last two sheets, sleep well and bring the student card along.\n`;
		const removed = async (one: string, other: string, folder = "Physics") => {
			const vault = new FakeVault({ ...homes, "Math/Homework.md": work(one), [`${folder}/Homework.md`]: work(other) });
			const { duplicates } = await gardenVault(vault);
			return (await planCopyRemoval(vault, duplicates)).changes.filter((c) => c.tool === "delete_file").map((c) => c.path).filter((p) => /Homework/.test(p));
		};
		const [math, physics, copy] = ["[[Math/Index]]", "[[Physics/Index]]", "[[Math copy/Index]]"];
		const both = `related:\n  - "${math}"\n  - "${physics}"`;
		expect(await removed(`up: "${math}"\n${both}`, `up: "${physics}"\n${both}`)).toEqual([]);
		expect(await removed(`course: "${math}"\nsee also: "${physics}"`, `course: "${physics}"\nsee also: "${math}"`)).toEqual([]);
		expect(await removed(`related: ["${math}", "${physics}"]\nup: "${math}"`, `related: ["${math}", "${physics}"]\nup: "${physics}"`)).toEqual([]);
		// In the same property, in another order and in a copied folder too, they are copies.
		expect(await removed(`up: "${math}"\n${both}`, `related:\n- "${math}"\n- "${physics}"\nup: "${math}"`)).toHaveLength(1);
		expect(await removed(`up: "${math}"\n${both}`, `up: "${copy}"\nrelated:\n  - "${copy}"\n  - "${physics}"`, "Math copy")).toHaveLength(1);
	});

	it("a note with a link into an excluded folder is no exact copy: nobody can say here where the link leads", async () => {
		const text = "Ask for the drawings before anything is ordered, and for the plan of the pipes before the first wall. [[Secret]]\n";
		const vault = new FakeVault({ "A/Tasks.md": text, "B/Tasks.md": text });
		expect((await gardenVault(vault)).duplicates.map((d) => d.identical)).toEqual([true]);
		vault.leadsToHidden = (link?: string) => link === "Secret";
		expect((await gardenVault(vault)).duplicates.map((d) => d.identical)).not.toContain(true);
	});

	it("a long row of notes that lead to one another is compared in a moment, also when only the last ones differ", async () => {
		const row = (folder: string, last: string) => Object.fromEntries(Array.from({ length: 250 }, (_, i) => [`${folder}/L${i}.md`, `# Lecture\n\nWhat was said in lecture ${i} of this course, with the questions that came at the end of the hour.\nNext: [[${folder}/L${i + 1}]]\n`]).concat([[`${folder}/L250.md`, last]]));
		const spent = stopwatch();
		const report = await gardenVault(new FakeVault({ ...row("A", "The exam is on Monday, bring a pencil, and something to eat for the break after the first ninety minutes."), ...row("B", "The exam is on Friday, bring a pencil, and something to eat for the break after the first ninety minutes.") }));
		expect(report.duplicates.filter((d) => d.identical)).toEqual([]);
		expect(spent()).toBeLessThan(5000);
	});

	it("a copied journal whose days lead to the day before and after is gone through once, whichever day was changed since", async () => {
		const n = 300;
		const days = (folder: string, changed = -1) =>
			Object.fromEntries(Array.from({ length: n }, (_, i) => [`${folder}/Day ${i}x.md`, `Day ${i} was a day like any other, with a walk in the morning and${i === changed ? " no" : ""} work in the afternoon.\n[[${folder}/Day ${i - 1}x]] [[${folder}/Day ${i + 1}x]]\n`]));
		for (const changed of [-1, 0, 150, n - 1]) {
			const vault = new FakeVault({ ...days("Journal"), ...days("Backup/Journal", changed) });
			let asked = 0;
			const target = vault.linkTarget.bind(vault);
			vault.linkTarget = (l, from) => (asked++, target(l, from));
			const identical = (await gardenVault(vault)).duplicates.filter((d) => d.identical).length;
			// Each day leads to the changed one, over the days between.
			expect(identical > 0, String(changed)).toBe(changed < 0);
			expect(asked, String(changed)).toBeLessThan(n * 40);
		}
	});

	it("two people whose notes look the same do not keep the copy of a meeting with both from being one", async () => {
		for (const text of ["", "# Notes\n"]) {
			const club = (folder: string) => ({
				[`${folder}/Meeting.md`]: `---\npeople:\n  - "[[${folder}/Anna]]"\n  - "[[${folder}/Bernd]]"\n---\nWe spoke about the summer party, who brings the tables, and who asks for the key of the hall.\n`,
				[`${folder}/Anna.md`]: `---\nphone: 1\n---\n${text}`,
				[`${folder}/Bernd.md`]: `---\nphone: 2\n---\n${text}`,
			});
			const report = await gardenVault(new FakeVault({ ...club("Club"), ...club("Backup/Club") }));
			expect(report.duplicates.map((d) => [d.a, d.b, d.identical])).toEqual([["Club/Meeting.md", "Backup/Club/Meeting.md", true]]);
		}
	});

	it("finds exactly the copies in made-up vaults: notes with one text whose links lead to one note or again to copies", () =>
		each(200, async (r) => {
			const names = Array.from({ length: 2 + r.below(7) }, (_, i) => `Note ${String.fromCharCode(97 + i)}`);
			const links = new Map(names.map((name) => [name, r.many(0, 3, () => r.pick(names))]));
			const notes = new Map<string, { text: string; to: string[] }>();
			for (const folder of ["One", "Two"])
				for (const name of names) {
					// Most links lead to the note of the own folder, and few notes were changed.
					const to = links.get(name)!.map((l) => `${!r.chance(10) ? folder : folder === "One" ? "Two" : "One"}/${l}.md`);
					notes.set(`${folder}/${name}.md`, { to, text: `${name} says something of its own that takes a line or two to be more than a stub of a note${folder === "Two" && r.chance(8) ? ", and was changed" : ""}.` });
				}
			// Said anew and slowly: all pairs with one text are copies, until one is left out because a link leads to two that are none.
			const copies = new Set<string>();
			for (const [x, a] of notes) for (const [y, b] of notes) if (x !== y && a.text === b.text) copies.add(`${x} = ${y}`);
			for (let before = -1; before !== copies.size; ) {
				before = copies.size;
				for (const pair of [...copies]) {
					const [x, y] = pair.split(" = ").map((p) => notes.get(p)!);
					if (!x.to.every((to, i) => to === y.to[i] || copies.has(`${to} = ${y.to[i]}`))) copies.delete(pair);
				}
			}
			const vault = new FakeVault(Object.fromEntries(Array.from(notes, ([path, n]) => [path, `${n.text}\n${n.to.map((l) => `- [[${l.replace(/\.md$/, "")}]]`).join("\n")}\n`])));
			const found = (await gardenVault(vault)).duplicates.filter((d) => d.identical).map((d) => [d.a, d.b].sort().join(" = "));
			expect(found.sort()).toEqual([...copies].filter((pair) => pair.startsWith("One")).sort());
		}));

	it("a copied folder whose notes all link back to a long index takes no longer than one without", async () => {
		const folder = (back: string) => {
			const files: Record<string, string> = {};
			const n = 1500;
			for (const dir of ["Work", "Work 2"]) {
				files[`${dir}/Index.md`] = Array.from({ length: n }, (_, i) => `- [[${dir}/Note ${i}|Note ${i}]]: what it is about, in a few words of its own`).join("\n");
				files[`${dir}/Short.md`] = "short\n";
				for (let i = 0; i < n; i++) files[`${dir}/Note ${i}.md`] = `Note ${i} says something of its own that takes a line or two to be more than a stub of a note. [[${dir}/${back}]]\n`;
			}
			return new FakeVault(files);
		};
		const time = async (back: string) => {
			const vault = folder(back);
			vault.linkTarget = (l) => `${l}.md`;
			const spent = stopwatch();
			const found = (await gardenVault(vault)).duplicates.filter((d) => d.identical).length;
			return { found, ms: spent() };
		};
		const [short, long] = [await time("Short"), await time("Index")];
		// (The report lists the first 20.)
		expect([short.found, long.found]).toEqual([20, 20]);
		expect(long.ms).toBeLessThan(short.ms * 2 + 400);
	}, 30_000);

	it("skips a pair that is no longer identical or no longer there", async () => {
		const vault = vaultWithCopies();
		const r = await gardenVault(vault, {});
		await vault.modify("Work/Tools/GenKIC.md", (await vault.read("Work/Tools/GenKIC.md")) + "\nA line only this copy has.\n");
		await vault.trash("Work/Tools/PeptideStubMover.md");
		const plan = await planCopyRemoval(vault, r.duplicates);
		expect(plan.changes).toEqual([]);
		expect(plan.skipped).toEqual(["[[Work/Tools/PeptideStubMover]]: one of the two notes is already gone", "[[Work/Tools/GenKIC]]: no longer identical to [[Work/Rosetta Tools/GenKIC]]"]);
	});
});

const EMPTY: GardenReport = { generated: "2026-11-07", notes: 3, broken: [], orphans: [], mentions: [], stubs: [], inboxes: [], duplicates: [] };

describe("renderGardenChat", () => {
	it("says one line and one character where there is one", () => {
		const md = renderGardenChat({ ...EMPTY, stubs: [{ path: "Templates/Person.md", chars: 1 }], inboxes: [{ path: "Daily/2026-10-01.md", lines: 1 }] }, { hasIndex: false });
		expect(md).toContain("- [[Templates/Person]] — 1 character\n");
		expect(md).toContain("- [[Daily/2026-10-01]] — 1 line\n");
	});

	it("lists each section as plain bullets, never as tasks", async () => {
		const r = await gardenVault(vaultWithProblems(), { ...OPTS, now: new Date("2026-11-07") });
		const md = renderGardenChat(r, { hasIndex: false });
		expect(md).toMatch(/^\*\*Vault suggestions\*\* — checked 7 notes\. Nothing has been changed or written\./);
		expect(md).toContain("**Broken links (1)**");
		expect(md).toContain("- [[Projects/Chess Robot]] links to `[[Ideas/Nope]]`");
		expect(md).toContain("**Daily inboxes with content (1)**");
		expect(md).toContain("- [[Daily/2026-10-01]] — 4 lines");
		expect(md).toContain("- [[Ideas/Sensors]] mentions [[Projects/Chess Robot]] once without linking");
		expect(md).toContain("**Orphans (3)**");
		expect(md).toContain("- [[Ideas/Stub]] — 4 characters");
		// A checkbox anywhere would land in every task query over the vault if the text were pasted into a note.
		expect(md).not.toMatch(/\[ \]|\[x\]/i);
		expect(md).not.toMatch(/^#/m);
	});

	it("caps a long section and says how many are left", () => {
		const orphans = Array.from({ length: CHAT_CAP + 5 }, (_, i) => `Ideas/N${String(i).padStart(2, "0")}.md`);
		const md = renderGardenChat({ ...EMPTY, orphans });
		expect(md).toContain(`**Orphans (${CHAT_CAP + 5})**`);
		expect(md.split("\n").filter((l) => l.startsWith("- [[Ideas/N")).length).toBe(CHAT_CAP);
		expect(md).toContain("- …and 5 more");
	});

	it("says so when there is nothing to suggest", () => {
		expect(renderGardenChat(EMPTY)).toContain("found nothing to suggest");
	});
});

describe("gardenFixes", () => {
	it("needs the model only where judgment is needed", async () => {
		const r = await gardenVault(vaultWithProblems(), OPTS);
		const fixes = gardenFixes(r);
		// The broken link has no note to point at and stubs get no action.
		expect(fixes.map((f) => f.action)).toEqual(["inboxes", "link-mentions", "orphans"]);
		// Since 0.11.0 the homes of orphans are worked out from the vault (orphan-homes.ts): that button carries no prompt either.
		expect(fixes.filter((f) => f.prompt).map((f) => f.action)).toEqual([]);
		expect(fixes.find((f) => f.action === "link-mentions")!.label).toBe("Link 2 mentions");
	});

	it("never asks for tasks, and only asks for a proposal", async () => {
		const fixes = gardenFixes({ ...EMPTY, orphans: ["D.md"], duplicates: [{ a: "A.md", b: "C.md", score: 0.8, identical: false }] });
		expect(fixes.map((f) => f.action)).toEqual(["review-similar", "orphans"]);
		// The two prompts there are since 0.11.0: similar notes, and the question about the orphans
		// nothing in the vault places (the button for orphans itself asks the model nothing).
		expect(fixes.find((f) => f.action === "orphans")!.prompt).toBeUndefined();
		const vault = new FakeVault({ "D.md": "A note nothing links to.", "E.md": "x" });
		const ask = await orphanModelPrompt(vault, { homes: [], homeless: ["D.md"], settled: [], withheld: 0, semantic: false, candidates: { "D.md": ["E.md"] } });
		for (const prompt of [fixes.find((f) => f.action === "review-similar")!.prompt, ask!.prompt]) {
			expect(prompt).toContain("Never add checkboxes, tasks or TODO items");
			expect(prompt).toContain("Change nothing yet");
			expect(prompt).not.toMatch(/\[ \]/);
		}
	});

	it("acts on the findings that are listed, no more", async () => {
		const mentions = Array.from({ length: CHAT_CAP + 10 }, (_, i) => ({ path: `N${i}.md`, target: "Projects/Chess Robot.md", count: 1 }));
		const r = { ...EMPTY, mentions };
		expect(gardenFixes(r)[0].label).toBe(`Link ${CHAT_CAP} mentions`);
		const vault = new FakeVault({ "Projects/Chess Robot.md": "x", ...Object.fromEntries(mentions.map((m) => [m.path, "The Chess Robot again."])) });
		expect((await planGardenAction(vault, "link-mentions", r))!.changes).toHaveLength(CHAT_CAP);
		expect(await planGardenAction(vault, "orphans", r)).toBeNull();
	});

	it("offers nothing when there is nothing to fix", () => {
		expect(gardenFixes(EMPTY)).toEqual([]);
		expect(gardenFixes({ ...EMPTY, stubs: [{ path: "S.md", chars: 3 }], broken: [{ path: "A.md", target: "Gone" }] })).toEqual([]);
	});
});

describe("renderPlanResult", () => {
	it("reports what was done, what was skipped and where it stopped", async () => {
		const vault = vaultWithCopies();
		const plan = (await planGardenAction(vault, "remove-copies", await gardenVault(vault, {})))!;
		const all = renderPlanResult(plan.changes, plan, false);
		expect(all).toMatch(/^Done, without the model: 3 notes changed\. `\/undo-all` takes all of it back\./);
		expect(all).toContain("- [[Work/Project]] — [[Work/Tools/PeptideStubMover]] → [[Work/Rosetta Tools/PeptideStubMover]]; [[Work/Tools/GenKIC]] → [[Work/Rosetta Tools/GenKIC]]");
		expect(all).toContain("- [[Work/Tools/GenKIC]] moved to the trash");
		expect(renderPlanResult(plan.changes.slice(0, 1), plan, true)).toContain("Stopped at the change you rejected; 2 planned changes not applied.");
		expect(renderPlanResult([], plan, true)).toBe("Nothing was changed: you rejected the first change.");
		expect(renderPlanResult([], { changes: [], skipped: ["[[A]]: gone"] }, false)).toBe("Nothing to change: none of the listed findings still applies.\n\nSkipped:\n- [[A]]: gone");
		expect(all).not.toMatch(/\[ \]/);
	});
});
