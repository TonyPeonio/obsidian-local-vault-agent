import type { App } from "obsidian";
import { describe, expect, it } from "vitest";
import { isExcluded } from "../../src/excluded";
import { gardenVault, planCopyRemoval, planLinkRepairs, stillStays, type DuplicatePair, type GardenPlan } from "../../src/gardener";
import { linkedNotes } from "../../src/linked-notes";
import { ObsidianVault } from "../../src/obsidian-vault";
import type { VaultAccess } from "../../src/types";
import { FakeVault } from "../fakes";
import { byName, linkedFile, linksIn } from "../links";
import { each, type Random } from "../random";
import { FakeApp } from "./app";

/**
 * Removing identical copies and repairing links, over the layer that talks to Obsidian. The rule for
 * both: whatever is carried out, a link that led to a note leads to that note or to the one that stays
 * in its place. The last group tries it with vaults made at random; it finds what nobody thought of,
 * so when it fails, take its vault as it is and make it one of the cases above.
 */

const real = (notes: Record<string, string>, excluded: string[] = []): [ObsidianVault, FakeApp] => {
	const app = new FakeApp(notes);
	return [new ObsidianVault(app as unknown as App, (p) => isExcluded(p, excluded)), app];
};
const pair = (a: string, b: string): DuplicatePair => ({ a, b, score: 1, identical: true });

/** The text of a note after the plan, and what was removed and kept. */
async function removed(notes: Record<string, string>, pairs: DuplicatePair[], excluded: string[] = []) {
	const [vault] = real(notes, excluded);
	const plan = await planCopyRemoval(vault, pairs);
	const text = (path: string) => plan.changes.find((c) => c.path === path && c.tool === "edit_note")?.after ?? notes[path];
	return { text, gone: plan.changes.filter((c) => c.tool === "delete_file").map((c) => c.path), skipped: plan.skipped, plan };
}

describe("a link to a copy that is removed", () => {
	const COPY = { "Gantry.md": "same", "Old/Gantry copy.md": "same" };
	const PAIR = [pair("Gantry.md", "Old/Gantry copy.md")];

	it.each([
		["in a table", "| a |\n|---|\n| [[Old/Gantry copy\\|x]] |", "| a |\n|---|\n| [[Gantry\\|x]] |"],
		["with a heading that has a space, in angle brackets", "[x](<Old/Gantry copy.md#Drive belt>)", "[x](<Gantry.md#Drive belt>)"],
		["with its spaces as %20", "[x](Old/Gantry%20copy.md#Belt)", "[x](Gantry.md#Belt)"],
		["in a property with double quotes", '---\nup: "[[Gantry copy]]"\n---\n', '---\nup: "[[Gantry]]"\n---\n'],
		["in other letters", "[[old/gantry COPY]]", "[[Gantry]]"],
		["beside code that looks the same", "`[[Gantry copy]]` and [[Gantry copy]]\n\n```\n[[Gantry copy]]\n```\n", "`[[Gantry copy]]` and [[Gantry]]\n\n```\n[[Gantry copy]]\n```\n"],
	])("%s", async (_what, before, after) => {
		const r = await removed({ ...COPY, "Log/Day.md": before }, PAIR);
		expect([r.text("Log/Day.md"), r.gone, r.skipped]).toEqual([after, ["Old/Gantry copy.md"], []]);
	});

	it("an apostrophe in the new name is written twice between single quotes, or the properties could not be read", async () => {
		const r = await removed({ "Bob's gantry.md": "same", "Old/Gantry copy.md": "same", "Day.md": "---\nup: '[[Gantry copy]]'\nseen: ['[[Gantry copy|it]]', \"[[Gantry copy]]\"]\n---\n[[Gantry copy]] isn't it\n" }, [pair("Bob's gantry.md", "Old/Gantry copy.md")]);
		expect(r.text("Day.md")).toBe("---\nup: '[[Bob''s gantry]]'\nseen: ['[[Bob''s gantry|it]]', \"[[Bob's gantry]]\"]\n---\n[[Bob's gantry]] isn't it\n");
		expect(r.gone).toEqual(["Old/Gantry copy.md"]);
	});

	it.each([
		["'[Gantry](Old/Gantry%20copy.md)'", "Bob's gantry.md", "'[Gantry](Bob%27s%20gantry.md)'"],
		["'[Gantry](<Old/Gantry copy.md>)'", "Bob's gantry.md", "'[Gantry](<Bob%27s gantry.md>)'"],
		['"[Gantry](<Old/Gantry copy.md>)"', 'A "big" gantry.md', '"[Gantry](<A %22big%22 gantry.md>)"'],
		['"[[Gantry copy]]"', 'A "big" gantry.md', '"[[A \\"big\\" gantry]]"'],
		['"[Gantry](Old/Gantry%20copy.md)"', "Bob's gantry.md", '"[Gantry](Bob%27s%20gantry.md)"'],
	])("the property %s stays one that can be read when the new name is %s", async (property, name, after) => {
		const r = await removed({ [name]: "same", "Old/Gantry copy.md": "same", "Day.md": `---\nup: ${property}\nstatus: open\n---\ntext` }, [pair(name, "Old/Gantry copy.md")]);
		expect([r.text("Day.md"), r.gone]).toEqual([`---\nup: ${after}\nstatus: open\n---\ntext`, ["Old/Gantry copy.md"]]);
	});

	it("the apostrophe that is written twice in such a property belongs to the old name too", async () => {
		const r = await removed({ "Plan.md": "same", "Old/Bob's plan.md": "same", "Day.md": "---\nup: '[x](Old/Bob''s%20plan.md)'\n---\n" }, [pair("Plan.md", "Old/Bob's plan.md")]);
		expect(r.text("Day.md")).toBe("---\nup: '[x](Plan.md)'\n---\n");
	});

	it("notes on a PDF, named after it, keep their ending in the link: without it that is the PDF", async () => {
		const notes = { "Papers/Smith.pdf.md": "same", "Backup/Smith.pdf.md": "same", "Day.md": "[[Backup/Smith.pdf.md|notes]] [x](Backup/Smith.pdf.md)" };
		const r = await removed(notes, [pair("Papers/Smith.pdf.md", "Backup/Smith.pdf.md")]);
		expect(r.text("Day.md")).toBe("[[Papers/Smith.pdf.md|notes]] [x](Papers/Smith.pdf.md)");
	});

	it("a link to another note of the same name stays", async () => {
		// From Old/ the short name leads to Old/Gantry.md, from elsewhere to the shortest path.
		const notes = { "A/Gantry.md": "same", "Old/Gantry.md": "same", "Other/Deep/Gantry.md": "different", "Other/Deep/Day.md": "[[Gantry]] and [[Old/Gantry]]" };
		const r = await removed(notes, [pair("A/Gantry.md", "Old/Gantry.md")]);
		expect(r.text("Other/Deep/Day.md")).toBe("[[Gantry]] and [[A/Gantry]]");
		expect(r.gone).toEqual(["Old/Gantry.md"]);
	});

	it("the short name is not used where a third note has it", async () => {
		const notes = { "A/Gantry.md": "same", "Old/Gantry.md": "same", "B/Gantry.md": "different", "Old/Day.md": "[[Gantry]]", "B/Day.md": "[[Old/Gantry]]" };
		const r = await removed(notes, [pair("A/Gantry.md", "Old/Gantry.md")]);
		expect([r.text("Old/Day.md"), r.text("B/Day.md")]).toEqual(["[[A/Gantry]]", "[[A/Gantry]]"]);
	});

	it("the note that stays has its own links to the copy moved too, and is not taken for changed because of it", async () => {
		const text = "same, see [[Old/Gantry copy]]";
		const [vault] = real({ "Gantry.md": text, "Old/Gantry copy.md": text });
		const plan = await planCopyRemoval(vault, PAIR);
		expect(plan.changes.map((c) => [c.tool, c.path, c.after])).toEqual([["edit_note", "Gantry.md", "same, see [[Gantry]]"], ["delete_file", "Old/Gantry copy.md", ""]]);
		await vault.modify("Gantry.md", plan.changes[0].after);
		expect(await stillStays(vault, plan.changes[1].stays!)).toBe(true);
	});
});

describe("a copy is kept", () => {
	const COPY = { "Gantry.md": "same", "Old/Gantry copy.md": "same" };
	const PAIR = [pair("Gantry.md", "Old/Gantry copy.md")];

	it("when only some of the links to it in a note could be found", async () => {
		const vault = new FakeVault({ ...COPY, "Day.md": "[[Gantry copy]] and one written in a way nobody knows" });
		vault.linkCount = () => 2;
		const plan = await planCopyRemoval(vault, PAIR);
		expect(plan).toEqual({ changes: [], skipped: ["[[Old/Gantry copy]]: kept, because [[Day]] links to it in a way that could not be changed here"] });
	});

	it("when a canvas shows it", async () => {
		const r = await removed({ ...COPY, "Board.canvas": JSON.stringify({ nodes: [{ id: "1", type: "file", file: "Old/Gantry copy.md" }] }) }, PAIR);
		expect([r.gone, r.skipped]).toEqual([[], ["[[Old/Gantry copy]]: kept, because [[Board.canvas]] links to it in a way that could not be changed here"]]);
	});

	it("when a note in an excluded folder links to it, and that note is not named", async () => {
		const r = await removed({ ...COPY, "Private/Diary.md": "[[Gantry copy]]" }, PAIR, ["Private"]);
		expect(r.gone).toEqual([]);
		expect(r.skipped).toEqual(["[[Old/Gantry copy]]: kept, because not every link to it could be changed here"]);
		expect(r.skipped.join()).not.toMatch(/Private|Diary|excluded/);
	});

	it("when the note that is to stay is itself a copy that goes", async () => {
		const notes = { "A.md": "same", "B.md": "same", "C.md": "same" };
		const r = await removed(notes, [pair("A.md", "B.md"), pair("B.md", "C.md")]);
		expect([r.gone, r.skipped]).toEqual([["B.md"], ["[[C]]: kept, because [[B]] is a copy that is removed"]]);
		// Two that point at each other: one of them stays.
		expect((await removed(notes, [pair("A.md", "B.md"), pair("B.md", "A.md")])).gone).toHaveLength(1);
	});

	it("its own links to other copies are moved then", async () => {
		// K is kept for the canvas's sake; it links to the copy of G.
		const notes = { "G.md": "gantry", "Old/G copy.md": "gantry", "K.md": "see [[G copy]]", "Old/K copy.md": "see [[G copy]]", "Board.canvas": JSON.stringify({ nodes: [{ id: "1", type: "file", file: "Old/K copy.md" }] }) };
		const r = await removed(notes, [pair("G.md", "Old/G copy.md"), pair("K.md", "Old/K copy.md")]);
		expect(r.gone).toEqual(["Old/G copy.md"]);
		expect([r.text("Old/K copy.md"), r.text("K.md")]).toEqual(["see [[G]]", "see [[G]]"]);
	});
});

describe("what stays in place of a copy", () => {
	it("is asked again before the copy goes", async () => {
		const [vault, app] = real({ "Gantry.md": "same text", "Copy.md": "same text" });
		const { stays } = (await planCopyRemoval(vault, [pair("Gantry.md", "Copy.md")])).changes[0];
		expect(await stillStays(vault, stays!)).toBe(true);
		app.edit("Gantry.md", "---\ntag: x\n---\nsame text\n");
		expect(await stillStays(vault, stays!)).toBe(true);
		app.edit("Gantry.md", "same tex");
		expect(await stillStays(vault, stays!)).toBe(false);
		const [other, app2] = real({ "Gantry.md": "---\nmass: 4\n---\nsame text", "Copy.md": "---\nmass: 4\n---\nsame text" });
		const plan = await planCopyRemoval(other, [pair("Gantry.md", "Copy.md")]);
		app2.edit("Gantry.md", "same text");
		// What the copy says of it stands nowhere else now.
		expect(await stillStays(other, plan.changes[0].stays!)).toBe(false);
		app.removeNote("Gantry.md");
		expect(await stillStays(vault, stays!)).toBe(false);
	});
});

describe("many copies in a large vault", () => {
	it("are planned with every note read once or twice, though one note links to all of them and to thousands more", async () => {
		const notes: Record<string, string> = {};
		for (let i = 0; i < 15; i++) notes[`A/Note ${i}.md`] = notes[`Old/Note ${i}.md`] = `the text of ${i}`;
		notes["Index.md"] = `---\nup: "[[A/Note 1]]"\n---\n${Array.from({ length: 3000 }, (_, i) => `- [[${i % 200 ? `Other ${i}` : `Old/Note ${i / 200}`}]]`).join("\n")}`;
		const vault = new FakeVault(notes);
		const reads = new Map<string, number>();
		const read = vault.read.bind(vault);
		vault.read = (path) => (reads.set(path, (reads.get(path) ?? 0) + 1), read(path));
		let looked = 0;
		const target = vault.linkTarget.bind(vault);
		vault.linkTarget = (link, source) => (looked++, target(link, source));
		const plan = await planCopyRemoval(vault, Array.from({ length: 15 }, (_, i) => pair(`A/Note ${i}.md`, `Old/Note ${i}.md`)));
		// (Counted, not timed: a busy computer takes as long as it likes. The index was once gone through for each copy.)
		expect(reads.get("Index.md")).toBeLessThanOrEqual(2);
		expect(Math.max(...reads.values())).toBeLessThanOrEqual(3);
		expect(looked).toBeLessThan(4 * 3000);
		expect(plan.changes).toHaveLength(16);
	});
});

describe("links in the properties", () => {
	it("count: a note with one is no orphan, and a broken one is reported and repaired", async () => {
		const text = "Enough words that this note is not a stub at all, really quite a few of them here.";
		const [vault] = real({ "MOC.md": text, "A.md": `---\nup: "[[MOC]]"\n---\n${text}`, "B.md": `---\nup: "[[Gone/MOC]]"\n---\n${text}` });
		const r = await gardenVault(vault);
		expect(r.orphans).toEqual([]);
		expect(r.broken).toEqual([{ path: "B.md", target: "Gone/MOC", suggestion: "MOC.md" }]);
		expect((await planLinkRepairs(vault, r.broken)).changes[0].after).toContain('up: "[[MOC]]"\n');
		expect(linkedNotes(vault, "A.md")).toEqual(["MOC.md"]);
	});
});

describe("links whose note moved", () => {
	it("are repaired in a table, a property and as a markdown link", async () => {
		const [vault] = real({ "New/Bob's plan.md": "x", "Day.md": "---\nup: '[[Old/Bob''s plan]]'\n---\n| [[Old/Bob's plan\\|it]] |\n\n[w](Old/Bob's%20plan.md#Now) `[[Old/Bob's plan]]`\n" });
		const plan = await planLinkRepairs(vault, [{ path: "Day.md", target: "Old/Bob's plan", suggestion: "New/Bob's plan.md" }]);
		expect(plan.changes[0]?.after).toBe("---\nup: '[[New/Bob''s plan]]'\n---\n| [[New/Bob's plan\\|it]] |\n\n[w](New/Bob's%20plan.md#Now) `[[Old/Bob's plan]]`\n");
	});

	it("a link into an excluded folder works, so it is not reported", async () => {
		const [vault] = real({ "Private/Diary.md": "x", "Day.md": "[[Diary]] [[Private/Diary]] [[Nowhere]]" }, ["Private"]);
		expect((await gardenVault(vault)).broken).toEqual([{ path: "Day.md", target: "Nowhere" }]);
	});

	it("is judged from the note it stands in", async () => {
		const [vault] = real({ "A/Plan.md": "x", "A/Day.md": "[[./Plan]] [[Plan]]", "B/Day.md": "[[./Plan]] [[Plan]]" });
		expect((await gardenVault(vault)).broken).toEqual([{ path: "B/Day.md", target: "./Plan", suggestion: "A/Plan.md" }]);
	});
});

/* ---------------------------------------------------------------------- made at random --- */

const FOLDERS = ["", "A/", "Old/", "A/Sub/", "Old/A/"];
const NAMES = ["Gantry", "Gantry copy", "Bob's plan", "Belt (1)", "Plan v1.2", "A"];

/** A vault with copies in it and links written in every way there is. */
function randomVault(r: Random): Record<string, string> {
	const pick = <T,>(from: readonly T[]): T => r.pick(from);
	const paths = Array.from(new Set(Array.from({ length: 3 + r.below(7) }, () => `${pick(FOLDERS)}${pick(NAMES)}.md`)));
	const link = () => {
		const path = pick(paths).replace(/\.md$/, "");
		const short = path.slice(path.lastIndexOf("/") + 1);
		const to = pick([path, path, short, short, `/${path}`, `../${path}`, `./${short}`, path.split("/").slice(-2).join("/"), path.toUpperCase(), `${path}.md`]);
		const file = /\.md$/i.test(to) ? to : `${to}.md`;
		return pick([`[[${to}]]`, `[[${to}|words]]`, `![[${to}#Drive belt]]`, `[w](${encodeURI(file).replace(/[()]/g, (c) => (c === "(" ? "%28" : "%29"))})`, `[w](<${file}#Drive belt>)`, `[w](${encodeURI(file).replace(/[()]/g, (c) => (c === "(" ? "%28" : "%29"))} "title")`, `\`[[${to}]]\``]);
	};
	const property = () => {
		const path = pick(paths).replace(/\.md$/, "");
		return pick([`"[[${path}]]"`, `'[[${path.replace(/'/g, "''")}]]'`]);
	};
	const line = () => pick([() => `See ${link()} and ${link()}.`, () => `- [ ] ${link()}`, () => `| a | b |\n|---|---|\n| ${link().replace("|", "\\|")} | x |`, () => `> ${link()}`, () => "Nothing."])();
	const text = () => `${pick([0, 1]) ? `---\nup: ${property()}\nseen: [${property()}, ${property()}]\n---\n` : ""}${r.many(1, 4, line).join("\n\n")}\n\n${"The same words stand in every one of these notes, so that it is long enough. ".repeat(2)}`;
	const texts = [text(), text()];
	return Object.fromEntries(paths.map((p) => [p, r.chance(4) ? text() : pick(texts)]));
}

/** Every link of every note, and the file it leads to. */
const where = (notes: Record<string, string>) => {
	const names = byName(Object.keys(notes));
	return Object.fromEntries(Object.entries(notes).map(([path, text]) => [path, linksIn(text).map((l) => linkedFile(names, l.link, path))]));
};

/** What became of a link that did not lead where it should, after each step of the plan; empty when all is well. */
function wrongAfter(notes: Record<string, string>, plan: GardenPlan): string[] {
	const stays = new Map(plan.changes.flatMap((c) => (c.stays ? [[c.path, c.stays.path] as const] : [])));
	// While not every copy is gone yet a name can lead to another one of them: the same text, and no wrong place.
	const text = (path: string | null) => (path === null ? null : (stays.get(path) ?? path));
	const before = where(notes);
	const now = { ...notes };
	const wrong: string[] = [];
	plan.changes.forEach((c, step) => {
		if (now[c.path] !== c.before) wrong.push(`step ${step}: the diff of ${c.path} does not start from its text`);
		if (c.tool === "delete_file") delete now[c.path];
		else now[c.path] = c.after;
		for (const [path, targets] of Object.entries(where(now))) {
			if (targets.length !== before[path].length) wrong.push(`step ${step}: ${path} had ${before[path].length} links and has ${targets.length}`);
			targets.forEach((to, i) => {
				const was = before[path][i];
				if (text(to) !== text(was)) wrong.push(`step ${step}: a link in ${path} led to ${was}, now to ${to}`);
			});
		}
	});
	return wrong;
}

describe.each([
	["Obsidian's vault", (notes: Record<string, string>): VaultAccess => real(notes)[0]],
	["the stand-in", (notes: Record<string, string>): VaultAccess => new FakeVault(notes)],
])("copies in vaults made at random, in %s", (_name, make) => {
	it("no link is left dead or leads to another note, wherever the user stops", async () => {
		let gone = 0;
		let kept = 0;
		await each(400, async (r) => {
			const notes = randomVault(r);
			const vault = make(notes);
			// Also those of the same text under different names, which the report leaves to the user.
			const plan = await planCopyRemoval(vault, (await gardenVault(vault)).duplicates.map((d) => ({ ...d, identical: d.score === 1 })));
			expect(wrongAfter(notes, plan), `${JSON.stringify(notes, null, 1)}\n${plan.changes.map((c) => `${c.tool} ${c.path}`).join("\n")}\n`).toEqual([]);
			gone += plan.changes.filter((c) => c.tool === "delete_file").length;
			// Not counted: two whose links lead to different notes, and a copy of one that goes itself, which
			// comes only from the pairs added here.
			kept += plan.skipped.filter((s) => !/no longer identical|is a copy that is removed/.test(s)).length;
		});
		// The test would say nothing if copies were hardly ever removed.
		expect(gone).toBeGreaterThan(500);
		expect(kept).toBeLessThan(gone / 20);
	});
});
