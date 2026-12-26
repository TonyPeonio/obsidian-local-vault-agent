import { afterEach, describe, expect, it, vi } from "vitest";
import { ApprovalModal } from "../src/approval-modal";
import { describeMemory, emptyMemory, mentionTargetKey, pruneExcluded, relatedKey } from "../src/garden-memory";
import { cosine } from "../src/index";
import LocalVaultAgentPlugin from "../src/main";
import { matchCommands, parseSlash } from "../src/mentions";
import {
	MAX_RELATED,
	MIN_RELATED_SIMILARITY,
	MIN_SHARED_LINKS,
	RELATED_LEAD,
	addRelatedLabel,
	addableRelated,
	planRelatedLinks,
	proposeRelated,
	relatedReasons,
	renderRelated,
	type RelatedProposal,
} from "../src/related";
import type { NoteMetadata } from "../src/types";
import { UndoStack } from "../src/undo";
import { AgentView } from "../src/view";
import { bare, FakeOllama, FakeVault } from "./fakes";
import { Notice } from "./obsidian-mock";

/**
 * "/related" without the model: the notes close to the open one are read off the vault (a name
 * written in the other note, the note vectors, links both have), listed with their reasons, and
 * added under the note's Related section as one diff.
 */

const body = "Some text that is long enough to be a note of its own, with several more words in it. ";

/** A unit vector at `degrees` in a plane: two of them have the cosine of the angle between them. */
const vec = (degrees: number) => new Float32Array([Math.cos((degrees * Math.PI) / 180), Math.sin((degrees * Math.PI) / 180)]);
/** The angle whose cosine is `similarity`. */
const apart = (similarity: number) => (Math.acos(similarity) * 180) / Math.PI;
/** Note vectors that give each path the similarity to `note` it is listed with. */
const vectorsFor = (note: string, scores: Record<string, number>) => new Map<string, Float32Array>([[note, vec(0)], ...Object.entries(scores).map(([p, s]): [string, Float32Array] => [p, vec(apart(s))])]);

const NOTE = "Courses/Kite Design.md";
/** Each listed note with its reasons, as the chat words them. */
const lines = (p: RelatedProposal) => p.related.map((r) => `${r.path}: ${relatedReasons(r).join("; ")}`);

describe("each reason, in plain words", () => {
	const notes = {
		[NOTE]: `${body}The Wind Window decides where it flies. [[Bridle]] [[Spars]]`,
		"Courses/Wind Window.md": `${body}Where a kite can fly.`,
		"Log/Field Day.md": `${body}We tried the Kite Design from class.`,
		"Ideas/Sails.md": `${body}Cloth and seams.`,
		"Ideas/Box Kites.md": `${body}[[Bridle]] and [[Spars]] again.`,
		"Ideas/One Link.md": `${body}[[Bridle]] only.`,
		"Parts/Bridle.md": body,
		"Parts/Spars.md": body,
	};
	const vectors = vectorsFor(NOTE, { "Ideas/Sails.md": 0.82, "Courses/Wind Window.md": 0.2, "Log/Field Day.md": 0.3, "Ideas/Box Kites.md": 0.1, "Ideas/One Link.md": 0.15 });

	it("a note that writes this note's name, a note this one names, a note close by meaning, a note that shares links", async () => {
		const p = await proposeRelated(new FakeVault(notes), NOTE, { noteVectors: vectors });
		expect(lines(p)).toEqual([
			"Courses/Wind Window.md: this note mentions it",
			"Log/Field Day.md: mentions this note by name",
			"Ideas/Sails.md: close by meaning (82%)",
			"Ideas/Box Kites.md: shares 2 links",
		]);
		expect(p).toMatchObject({ note: NOTE, linkedOnly: false, more: 0, semantic: "used", family: null, withheld: 0 });
		const shown = renderRelated(p);
		expect(shown).toContain("**Related notes for [[Courses/Kite Design]]** — worked out from your vault, without the model. Nothing has been changed; the button below adds them under the note's Related section, as a diff you approve.");
		expect(shown).toContain("- [[Courses/Wind Window]] — this note mentions it");
		expect(shown).toContain("- [[Log/Field Day]] — mentions this note by name");
		expect(shown).toContain("- [[Ideas/Sails]] — close by meaning (82%)");
		expect(shown).toContain("- [[Ideas/Box Kites]] — shares 2 links");
		expect(shown).not.toContain("not used");
		expect(addRelatedLabel(p)).toBe("Add these 4 to Related");
	});

	it("nothing is read into or written to the vault by the list", async () => {
		const vault = new FakeVault(notes);
		const before = await vault.read(NOTE);
		await proposeRelated(vault, NOTE, { noteVectors: vectors });
		expect(await vault.read(NOTE)).toBe(before);
		expect(vault.listNotes()).toHaveLength(Object.keys(notes).length);
	});

	it(`by meaning from ${MIN_RELATED_SIMILARITY * 100}%: just above is listed, just below is not`, async () => {
		const at = async (score: number) => lines(await proposeRelated(new FakeVault({ [NOTE]: body, "Ideas/Sails.md": body }), NOTE, { noteVectors: vectorsFor(NOTE, { "Ideas/Sails.md": score }) }));
		expect(await at(MIN_RELATED_SIMILARITY + 0.01)).toEqual(["Ideas/Sails.md: close by meaning (61%)"]);
		expect(await at(MIN_RELATED_SIMILARITY - 0.01)).toEqual([]);
	});

	it(`shared links from ${MIN_SHARED_LINKS}: one link in common is what any two notes of a course have`, async () => {
		const p = await proposeRelated(new FakeVault(notes), NOTE);
		expect(p.related.map((r) => r.path)).not.toContain("Ideas/One Link.md");
		const three = await proposeRelated(new FakeVault({ ...notes, [NOTE]: `${body}[[Bridle]] [[Spars]] [[Sails]]`, "Ideas/Box Kites.md": `${body}[[Bridle]], [[Spars]], [[Sails]], and [[Bridle]] once more.` }), NOTE);
		// A link written twice is one link.
		expect(lines(three)).toContain("Ideas/Box Kites.md: shares 3 links");
	});

	it("a note with every reason says them all on its line, the name first", async () => {
		const vault = new FakeVault({
			[NOTE]: `${body}The Wind Window decides it. [[Bridle]] [[Spars]] [[Cloth]]`,
			"Courses/Wind Window.md": `${body}Needed for the Kite Design. [[Bridle]] [[Spars]] [[Cloth]]`,
			"Parts/Bridle.md": body,
			"Parts/Spars.md": body,
			"Parts/Cloth.md": body,
		});
		const p = await proposeRelated(vault, NOTE, { noteVectors: vectorsFor(NOTE, { "Courses/Wind Window.md": 0.91 }) });
		expect(lines(p)).toEqual(["Courses/Wind Window.md: mentions this note by name; this note mentions it; close by meaning (91%); shares 3 links"]);
		expect(renderRelated(p)).toContain("the button below adds it under the note's Related section");
		expect(addRelatedLabel(p)).toBe("Add this one to Related");
	});
});

describe("the mention rules are the gardener's", () => {
	const one = async (notes: Record<string, string>, note = NOTE) => lines(await proposeRelated(new FakeVault(notes), note));

	it("a single ordinary word is no name, a distinctive one is", async () => {
		expect(await one({ [NOTE]: `${body}All the classes and the GenKIC run.`, "Classes.md": body, "GenKIC.md": body })).toEqual(["GenKIC.md: this note mentions it"]);
	});

	it("a name two notes share is nobody's, in either direction", async () => {
		expect(await one({ [NOTE]: `${body}The Wind Window.`, "A/Wind Window.md": body, "B/Wind Window.md": body })).toEqual([]);
		expect(await one({ [NOTE]: body, "Other/Kite Design.md": body, "Log.md": `${body}The Kite Design again.` })).toEqual([]);
	});

	it("a name inside a link, a tag, a heading or code is not a mention", async () => {
		const quiet = `# Wind Window\n\n${body}#WindWindow \`Wind Window\` [the Wind Window](https://example.com)\n\n\`\`\`\nWind Window\n\`\`\`\n`;
		expect(await one({ [NOTE]: quiet, "Wind Window.md": body, "WindWindow.md": body })).toEqual([]);
	});

	it("the notes under a folder named after a note all say its name: that is no reason", async () => {
		// The open note is the one the folder is named after...
		expect(await one({ "Kite Design.md": body, "Kite Design/Lesson One.md": `${body}More Kite Design.`, "Log.md": `${body}The Kite Design.` }, "Kite Design.md")).toEqual(["Log.md: mentions this note by name"]);
		// ...or lies under such a folder, or beside a folder note kept inside its folder.
		expect(await one({ "Kite Design.md": body, "Kite Design/Lesson One.md": `${body}More Kite Design.` }, "Kite Design/Lesson One.md")).toEqual([]);
		expect(await one({ "Kite Design/Kite Design.md": body, "Kite Design/Lesson One.md": `${body}More Kite Design.` }, "Kite Design/Lesson One.md")).toEqual([]);
	});

	it('a name no longer linked anywhere it is written ("Link mentions" turned down for it everywhere) is no reason', async () => {
		const notes = { [NOTE]: `${body}The Wind Window.`, "Wind Window.md": body, "Log.md": `${body}The Kite Design.` };
		const dismissed = (path: string) => new Set([mentionTargetKey(path)]);
		expect(lines(await proposeRelated(new FakeVault(notes), NOTE, { dismissed: dismissed("Wind Window.md") }))).toEqual(["Log.md: mentions this note by name"]);
		expect(lines(await proposeRelated(new FakeVault(notes), NOTE, { dismissed: dismissed(NOTE) }))).toEqual(["Wind Window.md: this note mentions it"]);
	});
});

describe("the order: by name first, then the closest by meaning, then the most shared links", () => {
	const notes = {
		[NOTE]: `${body}The Wind Window and the Line Sets. [[Bridle]] [[Spars]] [[Cloth]] [[Knots]]`,
		"Wind Window.md": `${body}For the Kite Design.`,
		"Field Day.md": `${body}We tried the Kite Design.`,
		"Line Sets.md": body,
		"Sails.md": body,
		"Box Kites.md": `${body}[[Bridle]] [[Spars]] [[Cloth]] [[Knots]]`,
		"Tails.md": `${body}[[Bridle]] [[Spars]] [[Cloth]]`,
		"Reels.md": `${body}[[Bridle]] [[Spars]]`,
		"Bridle.md": body,
		"Spars.md": body,
		"Cloth.md": body,
		"Knots.md": body,
	};
	const vectors = vectorsFor(NOTE, { "Sails.md": 0.9, "Field Day.md": 0.75, "Box Kites.md": 0.64 });

	it(`both ways before one way, a closer note before a farther one, and never more than ${MAX_RELATED}`, async () => {
		const p = await proposeRelated(new FakeVault(notes), NOTE, { noteVectors: vectors });
		expect(lines(p)).toEqual([
			"Wind Window.md: mentions this note by name; this note mentions it",
			"Field Day.md: mentions this note by name; close by meaning (75%)",
			"Line Sets.md: this note mentions it",
			"Sails.md: close by meaning (90%)",
			"Box Kites.md: close by meaning (64%); shares 4 links",
		]);
		expect(p.more).toBe(2);
		expect(renderRelated(p)).toContain("*2 more notes had a reason too; these are the 5 with the strongest.*");
		expect(addRelatedLabel(p)).toBe("Add these 5 to Related");
	});

	it("without the vectors the shared links decide among the rest, most first, then the path", async () => {
		const p = await proposeRelated(new FakeVault({ ...notes, "Awnings.md": `${body}[[Bridle]] [[Spars]]` }), NOTE);
		expect(lines(p)).toEqual([
			"Wind Window.md: mentions this note by name; this note mentions it",
			"Field Day.md: mentions this note by name",
			"Line Sets.md: this note mentions it",
			"Box Kites.md: shares 4 links",
			"Tails.md: shares 3 links",
		]);
		expect(p.more).toBe(2);
		const rest = await proposeRelated(new FakeVault({ [NOTE]: notes[NOTE], "Reels.md": notes["Reels.md"], "Awnings.md": notes["Reels.md"], "Bridle.md": body, "Spars.md": body }), NOTE);
		expect(rest.related.map((r) => r.path)).toEqual(["Awnings.md", "Reels.md"]);
	});
});

describe("what is never proposed", () => {
	const reasons = "We flew the Kite Design. [[Bridle]] [[Spars]]";
	const notes = {
		[NOTE]: `${body}The Wind Window, the Secret Plan and the Team Rules, as the [[Kite Design]] says. [[Bridle]] [[Spars]]`,
		"Courses/Wind Window.md": body,
		"Private/Secret Plan.md": `${body}${reasons}`,
		"Team Rules.md": `${body}${reasons}`,
		"Daily/2026-12-01.md": `${body}${reasons}`,
		"Ideas/C# Kites.md": `${body}${reasons}`,
		"Vault Suggestions.md": `${body}${reasons}`,
		"Parts/Bridle.md": body,
		"Parts/Spars.md": body,
	};
	const hidden = ["Private/Secret Plan.md", "Team Rules.md", "Daily/2026-12-01.md", "Ideas/C# Kites.md", "Vault Suggestions.md"];
	const vectors = vectorsFor(NOTE, Object.fromEntries(hidden.map((p) => [p, 0.9])));
	const exclude = (p: string) => p.startsWith("Private/") || p === "Team Rules.md";

	it("an excluded folder, the conventions note, a daily note, a name a link cannot carry, the old checklist note, the note itself", async () => {
		const p = await proposeRelated(new FakeVault(notes), NOTE, { noteVectors: vectors, exclude, dailyFolder: "Daily" });
		expect(lines(p)).toEqual(["Courses/Wind Window.md: this note mentions it"]);
		expect(p.family).toBeNull();
		const shown = renderRelated(p);
		for (const name of ["Secret Plan]]", "Team Rules]]", "2026-12-01", "C# Kites", "Vault Suggestions"]) expect(shown, name).not.toContain(name);
	});

	it("each of them has every reason and would be listed were it an ordinary note", async () => {
		const open = await proposeRelated(new FakeVault(notes), NOTE, { noteVectors: vectors });
		expect(open.related.map((r) => r.path)).toContain("Private/Secret Plan.md");
		expect(open.related.map((r) => r.path)).toContain("Team Rules.md");
		expect(lines(open)).toContain("Private/Secret Plan.md: mentions this note by name; this note mentions it; close by meaning (90%); shares 2 links");
	});

	it("without a daily notes folder, a note named like a date is a daily note", async () => {
		const p = await proposeRelated(new FakeVault({ [NOTE]: body, "2026-11-30.md": `${body}${reasons}`, "Log.md": `${body}The Kite Design.` }), NOTE);
		expect(lines(p)).toEqual(["Log.md: mentions this note by name"]);
	});

	it("a link both have to an excluded note is not a shared link", async () => {
		const both = { [NOTE]: `${body}[[Bridle]] [[Team Rules]]`, "Box Kites.md": `${body}[[Bridle]] [[Team Rules]]`, "Bridle.md": body, "Team Rules.md": body };
		expect(lines(await proposeRelated(new FakeVault(both), NOTE))).toEqual(["Box Kites.md: shares 2 links"]);
		expect(lines(await proposeRelated(new FakeVault(both), NOTE, { exclude }))).toEqual([]);
	});
});

describe("close by meaning has to stand out", () => {
	const note = "Lectures/Lecture 1.md";
	const siblings = (n: number) => Array.from({ length: n }, (_, i) => `Lectures/Lecture ${i + 2}.md`);
	const vault = (n: number, extra: Record<string, string> = {}) => new FakeVault({ [note]: body, ...Object.fromEntries(siblings(n).map((s) => [s, body])), ...extra });
	const scores = (n: number, score = 0.93) => Object.fromEntries(siblings(n).map((s, i) => [s, score + (i % 3) * 0.01]));

	it(`more notes about equally near than the list holds (a family from one template) are not listed for it, and the list says so: the lead is ${RELATED_LEAD}`, async () => {
		const p = await proposeRelated(vault(6), note, { noteVectors: vectorsFor(note, scores(6)) });
		expect(p.related).toEqual([]);
		expect(p.family).toMatchObject({ count: 6 });
		const shown = renderRelated(p);
		expect(shown).toContain("Nothing close to it was found: no other note writes its name or is named in it, none shares 2 or more links with it, and none stands out by meaning.");
		expect(shown).toContain(
			"*By meaning, 6 notes are close to it (93–95%) without standing out: each has 5 or more others about equally close. That is what notes made from one template look like (lectures from one slide deck, person notes): a family rather than relatives, so closeness by meaning is not given as a reason for them.*",
		);
		expect(addRelatedLabel(p)).toBe("");
	});

	it("a group about equally near that fits in the list is listed whole, with how close", async () => {
		const p = await proposeRelated(vault(5), note, { noteVectors: vectorsFor(note, scores(5)) });
		expect(p.related).toHaveLength(5);
		expect(p.family).toBeNull();
		for (const l of lines(p)) expect(l).toMatch(/close by meaning \(9[345]%\)$/);
	});

	it("one note well ahead of a family is a relative; the family behind it is still said", async () => {
		const extra = { "Summaries/Week 1.md": body };
		const p = await proposeRelated(vault(6, extra), note, { noteVectors: vectorsFor(note, { ...scores(6, 0.8), "Summaries/Week 1.md": 0.97 }) });
		expect(lines(p)).toEqual(["Summaries/Week 1.md: close by meaning (97%)"]);
		expect(p.family).toMatchObject({ count: 6 });
		expect(renderRelated(p)).toContain("By meaning, 6 notes are close to it (80–82%) without standing out");
	});

	it("a note of the family that has another reason is listed for that reason, without the meaning", async () => {
		const p = await proposeRelated(vault(6, { "Lectures/Lecture 3.md": `${body}As said in Lecture 1.` }), note, { noteVectors: vectorsFor(note, scores(6)) });
		expect(lines(p)).toEqual(["Lectures/Lecture 3.md: mentions this note by name"]);
		expect(p.family).toMatchObject({ count: 6 });
	});

	it("a turned-down note and a note already linked are still part of the family: neither thins it out until the rest fits", async () => {
		const turnedDown = await proposeRelated(vault(6), note, { noteVectors: vectorsFor(note, scores(6)), dismissed: new Set([relatedKey(note, "Lectures/Lecture 2.md")]) });
		expect(turnedDown.related).toEqual([]);
		expect(turnedDown.family).toMatchObject({ count: 6 });
		// It had no reason of its own, so nothing was left out on its account.
		expect(turnedDown.withheld).toBe(0);
		const linked = await proposeRelated(vault(6, { [note]: `${body}[[Lecture 2]]` }), note, { noteVectors: vectorsFor(note, scores(6)) });
		expect(linked.related).toEqual([]);
		expect(linked.family).toMatchObject({ count: 6 });
	});

	it("notes just under the similarity count as about equally near too, and one note alone is said in the singular", async () => {
		const p = await proposeRelated(vault(6), note, { noteVectors: vectorsFor(note, { ...scores(6, 0.57), "Lectures/Lecture 2.md": 0.62, "Lectures/Lecture 5.md": 0.58 }) });
		expect(p.related).toEqual([]);
		expect(p.family).toMatchObject({ count: 1 });
		expect(renderRelated(p)).toContain("*By meaning, 1 note is close to it (62%) without standing out: it has 5 or more others about equally close.");
		expect(renderRelated(p)).toContain("is not given as a reason for it.*");
	});

	it("just outside the lead a note is no longer about equally near", async () => {
		// Five within the lead of the nearest and one just outside it: the nearest has four others about as near, and stands.
		const inside = { ...scores(5, 0.9), "Lectures/Lecture 7.md": 0.92 - RELATED_LEAD - 0.001 };
		const p = await proposeRelated(vault(6), note, { noteVectors: vectorsFor(note, { ...inside, "Lectures/Lecture 2.md": 0.92, "Lectures/Lecture 3.md": 0.92, "Lectures/Lecture 4.md": 0.92, "Lectures/Lecture 5.md": 0.92, "Lectures/Lecture 6.md": 0.92 }) });
		expect(p.related.map((r) => r.path)).toEqual(siblings(5));
		expect(p.family).toBeNull();
	});

	it("the moving window counts as comparing every note with every other does", async () => {
		// Similarities spread over 0.3 to 1 by a fixed sequence, some bunched, some alone.
		let seed = 7;
		const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
		for (const n of [1, 6, 7, 40, 150]) {
			const paths = Array.from({ length: n }, (_, i) => `Mass/Note ${String(i).padStart(3, "0")}.md`);
			const given = Object.fromEntries(paths.map((p, i) => [p, i % 4 === 0 ? 0.88 + next() * 0.04 : 0.3 + next() * 0.7]));
			const vectors = vectorsFor(note, given);
			const actual = paths.map((p) => cosine(vectors.get(note)!, vectors.get(p)!));
			const close = actual.filter((s) => s >= MIN_RELATED_SIMILARITY);
			const stands = close.filter((s) => actual.filter((o) => Math.abs(o - s) < RELATED_LEAD).length - 1 < MAX_RELATED);
			const p = await proposeRelated(new FakeVault({ [note]: body, ...Object.fromEntries(paths.map((q) => [q, body])) }), note, { noteVectors: vectors });
			expect(p.related.length + p.more, `${n} notes`).toBe(stands.length);
			expect(p.family?.count ?? 0, `${n} notes`).toBe(close.length - stands.length);
		}
	});
});

describe("notes it already links to, or that link to it", () => {
	const notes = {
		[NOTE]: `${body}See [[Wind Window]] and [[Bridle]]. The Line Sets matter.`,
		"Wind Window.md": `${body}About the Kite Design.`,
		"Field Day.md": `${body}[[Kite Design]] was flown.`,
		"Bridle.md": `${body}Part of the [[Kite Design]], the Kite Design.`,
		"Line Sets.md": body,
	};
	const vectors = vectorsFor(NOTE, { "Field Day.md": 0.8 });

	it("are left out while anything else is found", async () => {
		const p = await proposeRelated(new FakeVault(notes), NOTE, { noteVectors: vectors });
		expect(lines(p)).toEqual(["Line Sets.md: this note mentions it"]);
		expect(p.linkedOnly).toBe(false);
		expect(p.more).toBe(0);
	});

	it("are listed when nothing else is, and the list says so and which way each is linked", async () => {
		const { "Line Sets.md": _fresh, ...rest } = notes;
		const p = await proposeRelated(new FakeVault(rest), NOTE, { noteVectors: vectors });
		expect(p.linkedOnly).toBe(true);
		expect(lines(p)).toEqual(["Bridle.md: mentions this note by name", "Wind Window.md: mentions this note by name", "Field Day.md: close by meaning (80%)"]);
		const shown = renderRelated(p);
		expect(shown).toContain("Nothing has been changed.\n\nNothing new was found. The closest notes are ones it already links to or that link to it:");
		expect(shown).toContain("- [[Bridle]] — mentions this note by name; linked both ways already");
		expect(shown).toContain("- [[Wind Window]] — mentions this note by name; this note links to it already");
		expect(shown).toContain("- [[Field Day]] — close by meaning (80%); it links to this note already");
		// Only a note this one does not link to yet can be added.
		expect(addableRelated(p)).toEqual(["Field Day.md"]);
		expect(addRelatedLabel(p)).toBe("Add this one to Related");
		expect(shown).toContain("The button below adds the one it does not link to yet under its Related section, as a diff you approve.");
	});

	it("with every one of them linked from this note there is nothing to add and no button", async () => {
		const p = await proposeRelated(new FakeVault({ [NOTE]: `${body}See [[Wind Window]].`, "Wind Window.md": `${body}About the Kite Design.` }), NOTE);
		expect(p.linkedOnly).toBe(true);
		expect(addRelatedLabel(p)).toBe("");
		expect(renderRelated(p)).not.toContain("The button below");
	});

	it("nothing at all is said as that, not as an empty list", async () => {
		const p = await proposeRelated(new FakeVault({ [NOTE]: body, "Other.md": body }), NOTE);
		expect(p).toMatchObject({ related: [], linkedOnly: false, more: 0, withheld: 0 });
		expect(renderRelated(p)).toContain("Nothing close to it was found: no other note writes its name or is named in it, none shares 2 or more links with it.");
		expect(addRelatedLabel(p)).toBe("");
	});
});

describe("semantic search off, or the index not ready", () => {
	const notes = {
		[NOTE]: `${body}The Wind Window. [[Bridle]] [[Spars]]`,
		"Wind Window.md": body,
		"Box Kites.md": `${body}[[Bridle]] [[Spars]]`,
		"Sails.md": body,
		"Bridle.md": body,
		"Spars.md": body,
	};

	it("still works from names and shared links, and says that meaning was not used", async () => {
		const p = await proposeRelated(new FakeVault(notes), NOTE);
		expect(p.semantic).toBe("off");
		expect(lines(p)).toEqual(["Wind Window.md: this note mentions it", "Box Kites.md: shares 2 links"]);
		expect(renderRelated(p)).toContain("*Closeness by meaning was not used: semantic search is off or its index is not ready. Names and shared links were.*");
	});

	it("a note the index has not reached yet says so, and the other notes' vectors are not used", async () => {
		const p = await proposeRelated(new FakeVault(notes), NOTE, { noteVectors: new Map([["Sails.md", vec(0)]]) });
		expect(p.semantic).toBe("unindexed");
		expect(lines(p)).toEqual(["Wind Window.md: this note mentions it", "Box Kites.md: shares 2 links"]);
		expect(renderRelated(p)).toContain("*Closeness by meaning was not used: this note is not in the semantic index yet. Names and shared links were.*");
	});

	it("and with nothing found it does not claim that meaning was looked at", async () => {
		const shown = renderRelated(await proposeRelated(new FakeVault({ [NOTE]: body, "Sails.md": body }), NOTE));
		expect(shown).not.toContain("stands out by meaning");
		expect(shown).toContain("Closeness by meaning was not used");
	});
});

describe("the diff", () => {
	const others = ["Courses/Wind Window.md", "Log/Field Day.md"];
	const vault = (note: string, extra: Record<string, string> = {}) => new FakeVault({ [NOTE]: note, "Courses/Wind Window.md": body, "Log/Field Day.md": body, ...extra });

	it("one change of the note: a new Related section at its end, a link per note, each its own finding", async () => {
		const plan = await planRelatedLinks(vault("# Kite Design\n\nText.\n"), NOTE, others);
		expect(plan.skipped).toEqual([]);
		expect(plan.changes).toHaveLength(1);
		const change = plan.changes[0]!;
		expect(change).toMatchObject({ tool: "edit_note", path: NOTE, before: "# Kite Design\n\nText.\n" });
		expect(change.after).toBe("# Kite Design\n\nText.\n\n## Related\n\n- [[Courses/Wind Window]]\n- [[Log/Field Day]]\n");
		expect(change.summary).toBe("Courses/Kite Design.md: added [[Courses/Wind Window]] and [[Log/Field Day]] under its related links");
		expect(change.findings).toEqual([
			{ key: relatedKey(NOTE, others[0]!), label: "[[Courses/Wind Window]] as related to [[Courses/Kite Design]]", section: "related", note: NOTE, related: others[0] },
			{ key: relatedKey(NOTE, others[1]!), label: "[[Log/Field Day]] as related to [[Courses/Kite Design]]", section: "related", note: NOTE, related: others[1] },
		]);
	});

	it("an existing section is continued, whatever it is called, and the rest of the note is left as it is", async () => {
		const plan = await planRelatedLinks(vault("# Kite Design\n\n## See also\n\n- [[Sails]]\n\n## Log\n\nFlown twice.\n", { "Sails.md": body }), NOTE, others);
		expect(plan.changes[0]!.after).toBe("# Kite Design\n\n## See also\n\n- [[Sails]]\n- [[Courses/Wind Window]]\n- [[Log/Field Day]]\n\n## Log\n\nFlown twice.\n");
	});

	it("a note with Windows line endings keeps them, and a note without a final newline gets none", async () => {
		expect((await planRelatedLinks(vault("# Kite Design\r\n\r\nText.\r\n"), NOTE, others)).changes[0]!.after).toBe("# Kite Design\r\n\r\nText.\r\n\r\n## Related\r\n\r\n- [[Courses/Wind Window]]\r\n- [[Log/Field Day]]\r\n");
		expect((await planRelatedLinks(vault("Text."), NOTE, others)).changes[0]!.after).toBe("Text.\n\n## Related\n\n- [[Courses/Wind Window]]\n- [[Log/Field Day]]");
	});

	it("worked out from the notes as they are now: a note that is gone or linked meanwhile is skipped and named", async () => {
		const plan = await planRelatedLinks(vault("Text. [[Wind Window]]\n"), NOTE, [...others, "Gone.md"]);
		expect(plan.changes[0]!.after).toBe("Text. [[Wind Window]]\n\n## Related\n\n- [[Log/Field Day]]\n");
		expect(plan.changes[0]!.findings!.map((f) => f.key)).toEqual([relatedKey(NOTE, "Log/Field Day.md")]);
		expect(plan.skipped).toEqual(["[[Courses/Wind Window]]: [[Courses/Kite Design]] links to it already", "[[Gone]]: the note is gone"]);
	});

	it("a link already under the section is not written twice, even while Obsidian has not read the note again", async () => {
		/** A vault whose link cache lags behind the text, as Obsidian's does right after a write. */
		class Lagging extends FakeVault {
			override getMetadata(path: string): NoteMetadata {
				return { ...super.getMetadata(path), links: [] };
			}
		}
		const v = new Lagging({ [NOTE]: "Text.\n\n## Related\n\n- [[Courses/Wind Window]]\n", "Courses/Wind Window.md": body, "Log/Field Day.md": body });
		const plan = await planRelatedLinks(v, NOTE, others);
		expect(plan.changes[0]!.after).toBe("Text.\n\n## Related\n\n- [[Courses/Wind Window]]\n- [[Log/Field Day]]\n");
		expect(plan.skipped).toEqual(["[[Courses/Wind Window]]: it is listed there already"]);
	});

	it("properties with empty lines and with a comment that looks like the heading are no part of the text", async () => {
		const before = "---\n\n# Related\ntags: kite\n\n---\n\n# Kite\n\nText.\n";
		const vault = new FakeVault({ [NOTE]: before, "Courses/Wind Window.md": body });
		const plan = await planRelatedLinks(vault, NOTE, ["Courses/Wind Window.md"]);
		expect(plan.changes[0].after).toBe(`${before}\n## Related\n\n- [[Courses/Wind Window]]\n`);
	});

	it("a contents page that names a thousand notes gets its list at once, with the names that are nowhere else", { timeout: 20_000 }, async () => {
		const names = Array.from({ length: 1000 }, (_, i) => `Gantry Part ${String(i).padStart(4, "0")}`);
		const vault = new FakeVault({ "Contents.md": `# Contents\n\n${names.map((n) => `- ${n} is described here`).join("\n")}\n`, ...Object.fromEntries(names.map((n) => [`Parts/${n}.md`, `${body}About a part.`])) });
		// It read and searched the whole page again for every name: minutes for this one.
		const p = await proposeRelated(vault, "Contents.md");
		expect(p.related).toHaveLength(MAX_RELATED);
		expect(p.related.every((r) => /^Parts\/Gantry Part 000\d\.md$/.test(r.path) && relatedReasons(r).length === 1)).toBe(true);
	});

	it("nothing is planned for a note that ends inside a code block, a name a link cannot carry, or a note that is gone", async () => {
		const open = await planRelatedLinks(vault("Text.\n\n```\nnever closed\n"), NOTE, others);
		expect(open.changes).toEqual([]);
		expect(open.skipped).toEqual(["[[Courses/Kite Design]]: the note ends inside a code block, so there is no safe place for the links"]);
		const sharp = await planRelatedLinks(vault("Text.\n", { "Ideas/C# Kites.md": body }), NOTE, ["Ideas/C# Kites.md"]);
		expect(sharp.changes).toEqual([]);
		expect(sharp.skipped).toEqual(["`Ideas/C# Kites`: its name contains a character a link cannot carry (# ^ [ ] |)"]);
		expect(await planRelatedLinks(new FakeVault({ "Other.md": body }), NOTE, ["Other.md"])).toEqual({ changes: [], skipped: ["[[Courses/Kite Design]]: the note is gone"] });
		expect(await planRelatedLinks(vault("Text.\n"), NOTE, [])).toEqual({ changes: [], skipped: [] });
	});
});

/** The plugin's own code around the planner, against a stand-in for Obsidian. Neither a model nor an agent is there to be called. */
function standIn(opts: { learning?: boolean; autoApprove?: boolean; notes?: Record<string, string>; excludedFolders?: string[]; conventionsNote?: string; active?: string | null; index?: unknown; semanticSearch?: boolean } = {}) {
	const vault = new FakeVault(
		opts.notes ?? {
			[NOTE]: "# Kite Design\n\nThe Wind Window and the Line Sets decide it.\n",
			"Courses/Wind Window.md": body,
			"Courses/Line Sets.md": body,
			"Log/Field Day.md": `${body}We tried the Kite Design from class.`,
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
	const shown: { markdown: string; proposal: RelatedProposal }[] = [];
	const view = {
		showRelated: async (markdown: string, proposal: RelatedProposal) => {
			shown.push({ markdown, proposal });
			return true;
		},
	} as unknown as AgentView;
	const active = opts.active === undefined ? NOTE : opts.active;
	const p = bare(LocalVaultAgentPlugin, {
		settings: {
			gardenLearning: opts.learning ?? true,
			semanticSearch: opts.semanticSearch ?? false,
			conventionsNote: opts.conventionsNote ?? "",
			dailyInboxHeading: "Capture",
			excludedFolders: opts.excludedFolders ?? [],
			autoApproveEdits: opts.autoApprove ?? false,
		},
		index: opts.index ?? { ready: false },
		vault,
		undo: new UndoStack(),
		dailyFolder: "",
		gardenMemory: emptyMemory(),
		gardenMemoryPath: "plugin/garden-memory.json",
		app: { workspace: { getActiveFile: () => (active ? { path: active, extension: "md" } : null) }, vault: { getFileByPath: () => null, adapter: { write: async () => {} } } },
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

const THREE = ["Courses/Line Sets.md", "Courses/Wind Window.md", "Log/Field Day.md"];
const paths = (out: { proposal: RelatedProposal }) => out.proposal.related.map((r) => r.path);

describe("the command and the button, through the plugin", () => {
	afterEach(() => {
		vi.restoreAllMocks();
		Notice.shown.length = 0;
	});

	it("the command shows the list for the open note at once and changes nothing; no model is asked", async () => {
		const h = standIn();
		const before = await h.vault.read(NOTE);
		await h.p.relatedNotes(h.view);
		expect(h.shown).toHaveLength(1);
		expect(paths(h.shown[0]!)).toEqual(THREE);
		expect(h.shown[0]!.markdown).toContain("**Related notes for [[Courses/Kite Design]]**");
		expect(h.shown[0]!.markdown).toContain("- [[Log/Field Day]] — mentions this note by name");
		expect(h.shown[0]!.markdown).toContain("Closeness by meaning was not used: semantic search is off or its index is not ready.");
		expect(await h.vault.read(NOTE)).toBe(before);
		expect(h.p.undo.list()).toHaveLength(0);
		expect(h.p.gardenMemory).toEqual(emptyMemory());
		expect(h.ollama.requests).toEqual([]);
		expect(h.ollama.embedCalls).toEqual([]);
	});

	it("without an open note, or on a note in an excluded folder, it says so and shows nothing", async () => {
		const none = standIn({ active: null });
		await none.p.relatedNotes(none.view);
		expect(none.shown).toEqual([]);
		expect(Notice.shown).toEqual(["Open a note first."]);
		Notice.shown.length = 0;
		const excluded = standIn({ excludedFolders: ["Courses"] });
		await excluded.p.relatedNotes(excluded.view);
		expect(excluded.shown).toEqual([]);
		expect(Notice.shown).toHaveLength(1);
		expect(Notice.shown[0]).toMatch(/excluded/i);
	});

	it("with the index ready the note vectors are asked; with semantic search off or the index not ready they are not", async () => {
		const vectors = vectorsFor(NOTE, { "Courses/Wind Window.md": 0.84 });
		const ready = standIn({ semanticSearch: true, index: { ready: true, noteVectors: () => vectors } });
		const out = await ready.p.proposeRelatedNotes(NOTE);
		expect(out.markdown).toContain("- [[Courses/Wind Window]] — this note mentions it; close by meaning (84%)");
		expect(out.markdown).not.toContain("not used");
		const never = () => {
			throw new Error("the note vectors were asked for");
		};
		for (const h of [standIn({ semanticSearch: false, index: { ready: true, noteVectors: never } }), standIn({ semanticSearch: true, index: { ready: false, noteVectors: never } })]) {
			const off = await h.p.proposeRelatedNotes(NOTE);
			expect(paths(off)).toEqual(THREE);
			expect(off.markdown).toContain("Closeness by meaning was not used");
			expect(off.markdown).not.toContain("%");
		}
	});

	it("the button adds the links as one approved diff, recorded for undo; /undo-all takes it back", async () => {
		const h = standIn();
		const out = await h.p.proposeRelatedNotes(NOTE);
		answer("approve");
		const result = await h.p.applyRelatedLinks(NOTE, addableRelated(out.proposal), 7, "chat");
		expect(result).toBe("Done, without the model: 1 note changed. `/undo-all` takes all of it back.\n\n- [[Courses/Kite Design]] — added [[Courses/Line Sets]], [[Courses/Wind Window]] and [[Log/Field Day]] under its related links");
		expect(await h.vault.read(NOTE)).toBe("# Kite Design\n\nThe Wind Window and the Line Sets decide it.\n\n## Related\n\n- [[Courses/Line Sets]]\n- [[Courses/Wind Window]]\n- [[Log/Field Day]]\n");
		expect(h.p.undo.list().map((c) => [c.path, c.turn, c.chat, c.tool])).toEqual([[NOTE, 7, "chat", "edit_note"]]);
		// Related notes are no section of the /garden report: nothing is counted as acted on, nothing turned down.
		expect(h.p.gardenMemory.sections).toEqual({});
		expect(h.p.gardenMemory.dismissed).toEqual([]);

		// Asked again, they are the notes it links to already, and there is nothing left to add.
		const again = await h.p.proposeRelatedNotes(NOTE);
		expect(again.proposal.linkedOnly).toBe(true);
		expect(again.markdown).toContain("Nothing new was found.");
		expect(addRelatedLabel(again.proposal)).toBe("");

		await h.p.revertTurn(7, "chat");
		expect(await h.vault.read(NOTE)).toBe("# Kite Design\n\nThe Wind Window and the Line Sets decide it.\n");
		expect(paths(await h.p.proposeRelatedNotes(NOTE))).toEqual(THREE);
		expect(h.ollama.requests).toEqual([]);
	});

	it("with edits approved automatically no dialog is opened and the links are added", async () => {
		const h = standIn({ autoApprove: true });
		const open = vi.spyOn(ApprovalModal.prototype, "open");
		await h.p.applyRelatedLinks(NOTE, THREE, 7, "chat");
		expect(open).not.toHaveBeenCalled();
		expect(await h.vault.read(NOTE)).toContain("## Related\n\n- [[Courses/Line Sets]]");
	});

	it("Reject is remembered: those notes are not proposed for this note again, others still are, and the list says what it left out", async () => {
		const h = standIn();
		const first = await h.p.proposeRelatedNotes(NOTE);
		answer("reject");
		const result = await h.p.applyRelatedLinks(NOTE, addableRelated(first.proposal), 7, "chat");
		expect(result).toBe(
			"Nothing was changed: you rejected the first change.\n\nI will not suggest [[Courses/Line Sets]], [[Courses/Wind Window]], [[Log/Field Day]] as related to [[Courses/Kite Design]] again; `/garden-restore` brings back what you turned down.",
		);
		expect(h.p.gardenMemory.dismissed.map((d) => d.key)).toEqual(THREE.map((o) => relatedKey(NOTE, o)));
		// About these two notes together, not about a name everywhere.
		expect(h.p.gardenMemory.dismissed.every((d) => d.target === undefined)).toBe(true);
		expect(await h.vault.read(NOTE)).not.toContain("## Related");
		expect(h.p.undo.list()).toHaveLength(0);

		const second = await h.p.proposeRelatedNotes(NOTE);
		expect(paths(second)).toEqual([]);
		expect(second.markdown).toContain("Nothing close to it was found");
		expect(second.markdown).toContain("*Left out 3 notes you turned down before; `/garden-restore` brings them back.*");
		expect(describeMemory(h.p.gardenMemory)).toContain("3 suggestions you turned down are left out of reports.");

		// A note that turns up later is proposed; the three stay out. For another note nothing was turned down.
		h.vault.seed("Log/Second Day.md", `${body}The Kite Design flew again.`);
		const third = await h.p.proposeRelatedNotes(NOTE);
		expect(paths(third)).toEqual(["Log/Second Day.md"]);
		expect(third.markdown).toContain("Left out 3 notes you turned down before");
		h.vault.seed("Courses/Flying.md", `${body}The Line Sets again.`);
		expect(paths(await h.p.proposeRelatedNotes("Courses/Flying.md"))).toEqual(["Courses/Line Sets.md"]);
	});

	it("one rejected link is said in the singular", async () => {
		const h = standIn();
		answer("reject");
		const result = await h.p.applyRelatedLinks(NOTE, ["Log/Field Day.md"], 7, "chat");
		expect(result).toContain("I will not suggest [[Log/Field Day]] as related to [[Courses/Kite Design]] again;");
		const next = await h.p.proposeRelatedNotes(NOTE);
		expect(paths(next)).toEqual(["Courses/Line Sets.md", "Courses/Wind Window.md"]);
		expect(next.markdown).toContain("*Left out 1 note you turned down before; `/garden-restore` brings it back.*");
	});

	it("/garden-restore and /garden-forget bring the turned-down notes back", async () => {
		for (const how of ["restore", "forget"] as const) {
			const h = standIn();
			answer("reject");
			await h.p.applyRelatedLinks(NOTE, THREE, 7, "chat");
			expect(paths(await h.p.proposeRelatedNotes(NOTE))).toEqual([]);
			if (how === "restore") expect(await h.p.restoreGardenSuggestions()).toContain("3 turned-down suggestions are back");
			else expect(await h.p.forgetGardenLearning()).toContain("3 suggestions you turned down are left out of reports.");
			const again = await h.p.proposeRelatedNotes(NOTE);
			expect(paths(again), how).toEqual(THREE);
			expect(again.markdown).not.toContain("Left out");
			expect(h.p.gardenMemory.dismissed).toEqual([]);
		}
	});

	it("closing the dialog teaches nothing: the same notes are proposed again", async () => {
		const h = standIn();
		const first = await h.p.proposeRelatedNotes(NOTE);
		answer("close");
		const result = await h.p.applyRelatedLinks(NOTE, THREE, 7, "chat");
		expect(result).toContain("Nothing was changed: you closed the first change without approving it.");
		expect(result).toContain("nothing was learned from it and it will be suggested again");
		expect(h.p.gardenMemory.dismissed).toEqual([]);
		expect((await h.p.proposeRelatedNotes(NOTE)).proposal).toEqual(first.proposal);
	});

	it("with learning off nothing is remembered and nothing remembered is applied", async () => {
		const h = standIn({ learning: false });
		h.p.gardenMemory.dismissed.push({ key: relatedKey(NOTE, "Log/Field Day.md"), label: "x", at: "2026-12-01" }, { key: mentionTargetKey("Courses/Wind Window.md"), label: "y", at: "2026-12-01", target: "Courses/Wind Window.md" });
		const first = await h.p.proposeRelatedNotes(NOTE);
		expect(paths(first)).toEqual(THREE);
		expect(first.markdown).not.toContain("Left out");
		answer("reject");
		const result = await h.p.applyRelatedLinks(NOTE, THREE, 7, "chat");
		expect(result).toBe("Nothing was changed: you rejected the first change.");
		expect(h.p.gardenMemory.dismissed).toHaveLength(2);
		expect(paths(await h.p.proposeRelatedNotes(NOTE))).toEqual(THREE);
		// With learning on, both of those are applied.
		const on = standIn();
		on.p.gardenMemory.dismissed.push(...h.p.gardenMemory.dismissed);
		const applied = await on.p.proposeRelatedNotes(NOTE);
		expect(paths(applied)).toEqual(["Courses/Line Sets.md"]);
		expect(applied.proposal.withheld).toBe(1);
	});

	it("the excluded folders and the conventions note of the settings are its boundary too", async () => {
		const h = standIn({ excludedFolders: ["Log"], conventionsNote: "Line Sets" });
		const out = await h.p.proposeRelatedNotes(NOTE);
		expect(paths(out)).toEqual(["Courses/Wind Window.md"]);
		expect(out.markdown).not.toContain("Field Day");
		expect(out.markdown).not.toContain("Line Sets");
	});

	it("what was turned down about a note in a folder that is excluded now is dropped with the rest", () => {
		const mem = emptyMemory();
		mem.dismissed.push({ key: relatedKey(NOTE, "Private/Diary.md"), label: "x", at: "d" }, { key: relatedKey("Private/Plan.md", "Log.md"), label: "y", at: "d" }, { key: relatedKey("A.md", "B.md"), label: "z", at: "d" });
		expect(pruneExcluded(mem, (p) => p.startsWith("Private/"))).toBe(2);
		expect(mem.dismissed.map((d) => d.label)).toEqual(["z"]);
	});
});

describe("in the chat", () => {
	afterEach(() => {
		Notice.shown.length = 0;
	});

	it("/related is a command of the composer", () => {
		expect(parseSlash("/related")?.id).toBe("related");
		expect(parseSlash("/related please")?.id).toBe("related");
		expect(matchCommands("rel").map((c) => c.name)).toContain("/related");
	});

	interface El {
		tag?: string;
		cls?: string;
		text?: string;
		disabled: boolean;
		attrs: Record<string, string>;
		children: El[];
		click?: () => void;
		createDiv(o?: { cls?: string }): El;
		createEl(tag: string, o?: { cls?: string; text?: string }): El;
		setAttribute(name: string, value: string): void;
		addEventListener(event: string, fn: () => void): void;
	}
	/** As much of an element as the reply's button needs. */
	const el = (init: Partial<El> = {}): El => {
		const me: El = {
			disabled: false,
			attrs: {},
			children: [],
			createDiv: (o) => {
				const c = el({ cls: o?.cls });
				me.children.push(c);
				return c;
			},
			createEl: (tag, o) => {
				const c = el({ tag, cls: o?.cls, text: o?.text });
				me.children.push(c);
				return c;
			},
			setAttribute: (name, value) => {
				me.attrs[name] = value;
			},
			addEventListener: (event, fn) => {
				if (event === "click") me.click = fn;
			},
			...init,
		};
		return me;
	};
	const buttons = (root: El): El[] => root.children.flatMap((c) => (c.tag === "button" ? [c] : buttons(c)));

	function chat() {
		const exchanges: [string, string][] = [];
		const applied: unknown[][] = [];
		const asked: unknown[] = [];
		const roots: El[] = [];
		const v = Object.assign(Object.create(AgentView.prototype) as Record<string, unknown>, {
			running: false,
			gardening: false,
			conversation: { id: "chat", messages: [{}, {}, {}] },
			appendExchange: async (user: string, markdown: string) => {
				exchanges.push([user, markdown]);
				const root = el();
				roots.push(root);
				return root;
			},
			scrollToBottom: () => undefined,
			scheduleDrain: () => undefined,
			plugin: {
				relatedNotes: async (view: unknown) => {
					asked.push(view);
				},
				undo: new UndoStack(),
				applyRelatedLinks: async (...args: unknown[]) => {
					applied.push(args);
					return "Done.";
				},
			},
		});
		/** `state` is the same object: the two flags that say the chat is busy are private to the view. */
		return { v: v as unknown as AgentView, state: v as unknown as { running: boolean; gardening: boolean }, exchanges, applied, asked, roots };
	}

	const proposal = async () => proposeRelated(new FakeVault({ [NOTE]: `${body}The Wind Window.`, "Wind Window.md": body, "Log.md": `${body}The Kite Design.` }), NOTE);

	it("typing /related asks the plugin for the open note's list, in this chat", async () => {
		const c = chat();
		await c.v.runSlash("related");
		expect(c.asked).toEqual([c.v]);
	});

	it("the list is the plugin's own reply, with one button that adds exactly the notes listed", async () => {
		const c = chat();
		const p = await proposal();
		expect(await c.v.showRelated(renderRelated(p), p)).toBe(true);
		expect(c.exchanges).toEqual([["/related", renderRelated(p)]]);
		const [btn, ...rest] = buttons(c.roots[0]!);
		// The other one opens the panel that keeps such a list beside the note.
		expect(rest.map((b) => b.text)).toEqual(["Keep a list like this beside my notes"]);
		expect(btn!.text).toBe("Add these 2 to Related");
		expect(btn!.attrs["aria-label"]).toContain("shown as a diff first");

		btn!.click!();
		expect(btn!.disabled).toBe(true);
		await new Promise((r) => setTimeout(r, 0));
		// The note, the notes, and the turn and chat the change is recorded under for /undo-all.
		expect(c.applied).toEqual([[NOTE, ["Log.md", "Wind Window.md"], 3, "chat"]]);
		expect(c.exchanges[1]).toEqual(["Add these 2 to Related", "Done."]);
		expect(c.state.gardening).toBe(false);
	});

	it("there is no button that adds when there is nothing to add, and nothing is shown while the chat is busy", async () => {
		const c = chat();
		const none = await proposeRelated(new FakeVault({ [NOTE]: body }), NOTE);
		await c.v.showRelated(renderRelated(none), none);
		expect(buttons(c.roots[0]!).map((b) => b.text)).toEqual(["Keep a list like this beside my notes"]);

		const busy = chat();
		busy.state.running = true;
		const p = await proposal();
		expect(await busy.v.showRelated(renderRelated(p), p)).toBe(false);
		expect(busy.exchanges).toEqual([]);
		expect(Notice.shown).toHaveLength(1);
	});

	it("a button of an earlier list does nothing while another change is being approved", async () => {
		const c = chat();
		const p = await proposal();
		await c.v.showRelated(renderRelated(p), p);
		c.state.gardening = true;
		const btn = buttons(c.roots[0]!)[0]!;
		btn.click!();
		await new Promise((r) => setTimeout(r, 0));
		expect(c.applied).toEqual([]);
		expect(btn.disabled).toBe(false);
	});
});
