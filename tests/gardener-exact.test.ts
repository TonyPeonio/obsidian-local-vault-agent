import { describe, expect, it } from "vitest";
import {
	CHAT_CAP,
	EXHAUSTIVE_PAIRS,
	Edits,
	LEGACY_SUGGESTIONS_NOTE,
	basenameOf,
	capReport,
	dailyNoteTest,
	findMention,
	gardenFixes,
	gardenVault,
	link,
	maskProse,
	mentionName,
	mentionsIn,
	longerNames,
	namesAlike,
	planCopyRemoval,
	planGardenAction,
	planLinkRepairs,
	planMentionLinks,
	renderGardenChat,
	stripFrontmatter,
	type GardenOptions,
	type GardenReport,
	type GardenSection,
} from "../src/gardener";
import type { Finding } from "../src/garden-memory";
import { GARDEN_CHECKS } from "../src/garden-checks";
import { FakeVault } from "./fakes";
import { each, markdown } from "./random";

/**
 * /garden to the letter: what it lists, what it leaves alone, and what its buttons write into notes.
 * A report with findings that are none is not read a second time, and an edit that is off by a letter
 * spoils the user's text.
 */

const LONG = "Enough words that this note is not a stub at all, really quite a few of them here.";
const garden = (notes: Record<string, string>, opts: GardenOptions = {}) => gardenVault(new FakeVault(notes), opts);
const EMPTY: GardenReport = { generated: "2026-11-07", notes: 3, broken: [], orphans: [], mentions: [], stubs: [], inboxes: [], duplicates: [] };

describe("a name is looked for in sentences only", () => {
	const NAME = { name: "GenKIC", exact: true };

	it.each([
		["a code block", "```\nrun GenKIC now\nand again\n```"],
		["a code block with ~~~", "~~~\nrun GenKIC now\nand again\n~~~"],
		["a comment", "<!-- see GenKIC\nor not -->"],
		["an Obsidian comment", "%% see GenKIC\nor not %%"],
		["code in a line", "`run GenKIC now`"],
		["a link", "[[Tools/GenKIC|the GenKIC]]"],
		["a picture", "![GenKIC at work](img/GenKIC.png)"],
		["an address", "https://example.org/GenKIC?x=1"],
		["an address without the s", "http://example.org/GenKIC?x=1"],
		["the smallest heading", "###### On GenKIC and more"],
		["a row of a table that is indented", "  | GenKIC | closes loops |"],
	])("not in %s, where a link would break it", (_what, block) => {
		expect(findMention(block, NAME)).toBeNull();
		// What comes after it is prose again, and found at its place in the note.
		const note = `${block}\n\nThen GenKIC closes the loop.`;
		expect(findMention(note, NAME)).toEqual({ at: note.lastIndexOf("GenKIC"), text: "GenKIC" });
	});

	it("not in the properties, also of a note that has nothing else; what stands between two rules further down is prose", () => {
		for (const end of ["", "\n", "\nText.", "\r\nText."]) expect(findMention(`---\ntitle: GenKIC\n---${end}`, NAME), JSON.stringify(end)).toBeNull();
		const note = "Intro.\n\n---\n\nHere GenKIC is explained.\n\n---\nEnd.";
		expect(findMention(note, NAME)).toEqual({ at: note.indexOf("GenKIC"), text: "GenKIC" });
	});

	it("also as the very first word of a note", () => {
		expect(findMention("GenKIC closes loops.", NAME)).toEqual({ at: 0, text: "GenKIC" });
		expect(findMention("Meeting Notes from today", { name: "meeting notes", exact: false })).toEqual({ at: 0, text: "Meeting Notes" });
	});

	it("whatever a note holds, nothing in it moves: each letter stays where it is or becomes a space", () =>
		each(300, (r) => {
			const note = `${r.chance(3) ? "---\ntitle: x\n---\n" : ""}${markdown(r)}`;
			const masked = maskProse(note);
			expect(masked).toHaveLength(note.length);
			expect(masked.split("").findIndex((c, i) => c !== note[i] && (c !== " " || note[i] === "\n"))).toBe(-1);
		}));

	it.each([
		["Dr Wu", null],
		["A Team", { name: "A Team", exact: true }],
		[" GenKIC ", { name: "GenKIC", exact: true }],
		["Standup 2026-10-01", { name: "Standup 2026-10-01", exact: true }],
		["1999-2004 travels", { name: "1999-2004 travels", exact: false }],
	])("the name %j: too short to mean anything, or one to look for", (basename, name) => {
		expect(mentionName(basename)).toEqual(name);
	});

	it("a name in small letters is counted however it is written, one with a capital only as it is", () => {
		const text = "Our Meeting Notes, the meeting notes and MEETING NOTES.";
		expect(mentionsIn(text, { name: "meeting notes", exact: false })).toEqual([4, 23, 41]);
		expect(mentionsIn(text, { name: "Meeting Notes", exact: true })).toEqual([4]);
	});

	it.each([
		["two backticks", "Run ``GenKIC`` now"],
		["a block that is never closed", "a\n\n```\nGenKIC\n"],
		["an indented block", "a\n\n    GenKIC\n"],
		["a table whose rows begin without a bar", "Name | Use\n--- | ---\nGenKIC | loops\nmore | of GenKIC"],
		["the head of such a table", "GenKIC | Use\n:-- | --:\na | loops"],
		["the words of a link with its address elsewhere", "See [GenKIC][1] and [GenKIC][].\n\n[1]: https://x.y"],
		["the address of such a link", "text\n\n[1]: files/GenKIC"],
		["brackets, where another link would break them", "see [GenKIC] there"],
		["a footnote", "text [^GenKIC]"],
		["a tag of HTML", '<img alt="GenKIC" src="a.png">'],
		["a formula", "so $GenKIC + 1$ and $$\na GenKIC\n$$"],
		["the address of another program", "obsidian://open?file=GenKIC"],
	])("nor in %s", (_what, text) => {
		expect(findMention(text, NAME)).toBeNull();
	});

	it.each([
		["two prices are no formula", "It costs $5, GenKIC costs $6."],
		["a line with a bar is no table", "this | that\n\nGenKIC"],
		["what comes after a table", "a | b\n--- | ---\n1 | 2\n\nGenKIC"],
		["a comparison is no HTML", "a < b and GenKIC > c"],
		["an item within an item", "- a\n    - GenKIC"],
	])("but where %s", (_what, text) => {
		expect(findMention(text, NAME)?.at).toBe(text.indexOf("GenKIC"));
	});

	it("a name with such a letter in it is found, in the report as in the note", async () => {
		expect((await garden({ "\u0130stanbul Gezisi.md": LONG, "Log.md": "Bug\u00fcn \u0130stanbul Gezisi i\u00e7in bilet ald\u0131m." })).mentions).toEqual([{ path: "Log.md", target: "\u0130stanbul Gezisi.md", count: 1 }]);
	});

	it("at its place also behind a letter that is two in small letters", () => {
		const text = "İİstanbul: the Meeting Notes are here.";
		expect(findMention(text, { name: "meeting notes", exact: false })).toEqual({ at: 15, text: "Meeting Notes" });
	});

	it("a longer name that stands there is another note's", async () => {
		const notes = { "Chess Robot.md": LONG, "Chess Robot Arm.md": LONG, "chess robot arm test.md": LONG, "Classes of Chess Robot.md": LONG };
		const longer = longerNames([...Object.keys(notes), "Chess.md", "Other Robot.md"], { name: "Chess Robot", exact: true });
		expect(longer.map((l) => l.name)).toEqual(["Classes of Chess Robot", "chess robot arm test", "Chess Robot Arm"]);
		const text = "The Chess Robot Arm broke. A Chess Robot Arm Test, then the Chess Robot.";
		const vault = new FakeVault({ ...notes, "Log.md": text });
		expect((await gardenVault(vault, { uncapped: true })).mentions.filter((m) => m.path === "Log.md")).toEqual([
			{ path: "Log.md", target: "chess robot arm test.md", count: 1 },
			{ path: "Log.md", target: "Chess Robot Arm.md", count: 1 },
			{ path: "Log.md", target: "Chess Robot.md", count: 1 },
		]);
		const plan = await planMentionLinks(vault, [{ path: "Log.md", target: "Chess Robot.md" }]);
		expect(plan.changes[0].after).toBe("The Chess Robot Arm broke. A Chess Robot Arm Test, then the [[Chess Robot]].");
		// Also when that note cannot be meant, because two have its name, or is the one it stands in.
		const twice = await garden({ ...notes, "Old/Chess Robot Arm.md": "x", "Log.md": "The Chess Robot Arm broke." });
		expect(twice.mentions.filter((m) => m.path === "Log.md")).toEqual([]);
		expect((await garden({ ...notes, "Chess Robot Arm.md": `The Chess Robot Arm. ${LONG}` })).mentions).toEqual([]);
	});
});

describe("the name of a note", () => {
	it("loses only the ending, not an .md inside it or in a folder: the link would lead nowhere", () => {
		expect(basenameOf("Tips.md/How .md files work.MD")).toBe("How .md files work");
		expect(link("Tips.md/How .md files work.md")).toBe("[[Tips.md/How .md files work]]");
		expect(link("Scans/plan.md.pdf")).toBe("[[Scans/plan.md.pdf]]");
		// [[Smith.pdf]] would be the PDF.
		expect([link("Papers/Smith.pdf.md"), link("Papers/v1.2.md")]).toEqual(["[[Papers/Smith.pdf.md]]", "[[Papers/v1.2]]"]);
	});

	it.each([
		["Daily", "Daily/x.md", true],
		["/Daily/", "Daily/x.md", true],
		["//Daily//", "Daily/2026/x.md", true],
		["School/Daily", "School/Daily/x.md", true],
		["School/Daily", "SchoolDaily/x.md", false],
		["Daily", "Daily notes/2026-10-01.md", false],
		[undefined, "Log/2026-10-01.md", true],
		["/", "Log/2026-10-01.md", true],
		[undefined, "2026-10-01 Standup.md", false],
		[undefined, "Standup 2026-10-01.md", false],
	])("with the daily folder %j, is %j a daily note? %j", (folder, path, daily) => {
		expect(dailyNoteTest(folder)(path)).toBe(daily);
	});

	it("only properties at the top are taken off a text, not what stands between two rules", () => {
		expect(stripFrontmatter("---\na: 1\n---\ntext")).toBe("text");
		expect(stripFrontmatter("---\r\na: 1\r\n---\r\ntext")).toBe("text");
		expect(stripFrontmatter("---\na: 1\n---")).toBe("");
		expect(stripFrontmatter("one\n---\ntwo\n---\nthree")).toBe("one\n---\ntwo\n---\nthree");
	});
});

describe("notes that are not finished", () => {
	it.each([["![scan](scan.png)"], ["![[scan.png]]"], ["```dataview\nlist\n```"]])("one that is only %j is complete as it is", async (text) => {
		expect((await garden({ "Scan.md": text })).stubs).toEqual([]);
	});

	it.each([
		["the empty bullets of a template", "- \n-\n* [ ]\n1. \n\n", 0],
		["three items", "- a\n- [ ] b\n1. c\n- ", 3],
	])("an inbox with %s", async (_what, text, lines) => {
		expect((await garden({ "2026-10-01.md": `## Capture\n\n${text}` })).inboxes).toEqual(lines ? [{ path: "2026-10-01.md", lines }] : []);
	});

	it.each([[1, "1 note"], [2, "2 notes"]])("a vault of %d: checked %s", async (n, checked) => {
		const notes = Object.fromEntries(Array.from({ length: n }, (_, i) => [`2026-10-0${i + 1}.md`, "x"]));
		expect(renderGardenChat(await garden(notes))).toContain(`checked ${checked} and found nothing`);
	});
});

describe("links that lead nowhere", () => {
	/** Obsidian lists every link with its heading, also one to a heading of the same note; the stand-in leaves headings out. */
	const listed = (vault: FakeVault, note: string, links: string[]) => {
		const real = vault.getMetadata.bind(vault);
		vault.getMetadata = (p) => (p === note ? { ...real(p), links } : real(p));
		return vault;
	};

	it("each is listed once, whatever heading it names, and a link within the note is none", async () => {
		const vault = listed(new FakeVault({ "Hub.md": LONG, "New/GenKIC.md": LONG }), "Hub.md", ["Old/GenKIC#Use", "Old/GenKIC#Why", " Old/GenKIC ", "#Below", "Gone", "Gone|words", "GenKIC#Use"]);
		expect((await gardenVault(vault)).broken).toEqual([
			{ path: "Hub.md", target: "Old/GenKIC", suggestion: "New/GenKIC.md" },
			{ path: "Hub.md", target: "Gone" },
		]);
	});

	it("those that can be repaired come first, so that the button has them; the others keep their order", async () => {
		const r = await garden({ "A.md": `[[Gone]] [[Old/GenKIC]] [[Lost]] [[Old/Belt]] ${LONG}`, "New/GenKIC.md": LONG, "New/Belt.md": LONG });
		expect(r.broken.map((b) => b.target)).toEqual(["Old/GenKIC", "Old/Belt", "Gone", "Lost"]);
	});

	it.each([
		["a note in other letters", "[[Old/GENKIC]]", "New/GenKIC.md"],
		["a note with its ending", "[[Old/GenKIC.md]]", "New/GenKIC.md"],
		["a picture", "![[Old/Plot 1.png]]", "Files/Plot 1.png"],
		["a picture in other letters", "![[Old/plot 1.PNG]]", "Files/Plot 1.png"],
		["a name with dots", "[[Old/Plan v1.2]]", "New/Plan v1.2.md"],
	])("the new home of %s is found", async (_what, was, home) => {
		const vault = new FakeVault({ "Hub.md": `${was} ${LONG}`, "New/GenKIC.md": LONG, "New/Plan v1.2.md": LONG });
		vault.seedFile("Files/Plot 1.png");
		expect((await gardenVault(vault)).broken.map((b) => b.suggestion)).toEqual([home]);
	});

	it("a note that cannot be read is left out, and the rest is still checked", async () => {
		const vault = new FakeVault({ "Locked.md": "[[Gone]]", "Open.md": `[[Lost]] ${LONG}`, "Other.md": LONG });
		const read = vault.read.bind(vault);
		vault.read = (p) => (p === "Locked.md" ? Promise.reject(new Error("EBUSY")) : read(p));
		const r = await gardenVault(vault);
		expect([r.notes, r.broken]).toEqual([2, [{ path: "Open.md", target: "Lost" }]]);
	});

	it("an orphan is a note nothing leads to and that leads nowhere: a template's link and one to its own heading do not count", async () => {
		const notes = { "Lonely.md": LONG, "Self.md": LONG, "From.md": `[[To]] ${LONG}`, "To.md": LONG, "Daily/x.md": LONG, "Templates/Lecture.md": "[[Lonely]]", [LEGACY_SUGGESTIONS_NOTE]: "[[Lonely]]" };
		const r = await gardenVault(listed(new FakeVault(notes), "Self.md", ["#Below"]), { dailyFolder: "Daily", exclude: (p) => p.startsWith("Templates/") });
		expect(r.orphans).toEqual(["Lonely.md", "Self.md"]);
	});
});

describe("names written without a link", () => {
	const mentions = async (notes: Record<string, string>) => (await garden(Object.fromEntries(Object.entries(notes).map(([p, t]) => [p, `${t} ${LONG}`])))).mentions.map((m) => `${m.path} > ${m.target} ${m.count}`);

	it("names made of the same words are told apart, and none of them is lost", async () => {
		const r = await mentions({ "Chess Robot.md": "", "Chess-Robot.md": "", "Robot Chess.md": "", "Log.md": "The Chess Robot, the Chess-Robot, and Robot Chess, a Chess Robot again." });
		expect(r).toEqual(["Log.md > Chess Robot.md 2", "Log.md > Chess-Robot.md 1", "Log.md > Robot Chess.md 1"]);
	});

	it("all the words of a name in one note are not the name", async () => {
		expect(await mentions({ "Chess Robot.md": "", "Log.md": "Chess for a Robot. A robot that plays chess." })).toEqual([]);
	});

	it.each([
		["the note itself", { "Chess Robot.md": "The Chess Robot plays." }],
		["a name two notes have, in whatever letters", { "A/Chess Robot.md": "", "B/chess robot.md": "", "Log.md": "The Chess Robot plays." }],
		["the note its folder is named after", { "School/Machine Learning.md": "", "School/machine learning/Day one.md": "Machine Learning again." }],
		["a note that is linked in the same text", { "Work/GenKIC.md": "", "Log.md": "[[Work/GenKIC]]: GenKIC closes loops." }],
	])("not listed: %s", async (_what, notes) => {
		expect(await mentions(notes as Record<string, string>)).toEqual([]);
	});

	it("a folder whose name only begins like the note's is no reason to leave it out", async () => {
		expect(await mentions({ "School/Machine Learning.md": "", "School/Machine Learning exams/Day one.md": "Machine Learning again." })).toEqual(["School/Machine Learning exams/Day one.md > School/Machine Learning.md 1"]);
	});

	it("the most frequent come first, then by path: those are the ones the button takes", async () => {
		expect(await mentions({ "Work/GenKIC.md": "", "B.md": "GenKIC.", "A.md": "GenKIC.", "C.md": "GenKIC and GenKIC." })).toEqual(["C.md > Work/GenKIC.md 2", "A.md > Work/GenKIC.md 1", "B.md > Work/GenKIC.md 1"]);
	});
});

describe("a note with almost nothing in it", () => {
	it.each([
		["its headings do not count", "# A title\n\n## And a part of it\n\n###### and deep down\n\ntodo", 4],
		["a # inside a line is text", "C# is a language", 16],
		["a gap counts as one letter", "one\n\n\n   two\t\tthree", 13],
		["its properties do not count", "---\ntags: [a, b]\nstatus: open\n---\ntodo", 4],
		["properties and nothing else", "---\nstatus: open\n---", 0],
		["what stands between two rules counts", `one\n---\n${LONG}\n---\n`, null],
		["79 letters", "x".repeat(79), 79],
		["80 letters are enough", "x".repeat(80), null],
		["a query with ~~~ is complete", "~~~tasks\nnot done\n~~~", null],
		["so is one embedded file", "The plan:\n![[plan.pdf]]", null],
		["``` in a sentence is no code block", "Type ``` for code", 17],
	])("%s", async (_what, text, chars) => {
		expect((await garden({ "N.md": text })).stubs).toEqual(chars === null ? [] : [{ path: "N.md", chars }]);
	});

	it("the emptiest come first, and daily notes are none", async () => {
		const r = await garden({ "A.md": "three", "B.md": "", "C.md": "one", "Daily/x.md": "one" }, { dailyFolder: "Daily" });
		expect(r.stubs.map((s) => [s.path, s.chars])).toEqual([["B.md", 0], ["C.md", 3], ["A.md", 5]]);
	});
});

describe("daily inboxes", () => {
	const DAY = "2026-10-01.md";

	it.each([
		["Inbox", "Inbox"],
		["## Inbox", "Inbox"],
		["##Inbox", "Inbox"],
		["  Inbox  ", "Inbox"],
		["C# questions", "C# questions"],
	])("the heading of the setting, written as %j, is found", async (setting, heading) => {
		expect((await garden({ [DAY]: `# Day\n\n## ${heading}\n\n- a\n- b\n- c\n\n## Done\n\n- d\n` }, { inboxHeading: setting })).inboxes).toEqual([{ path: DAY, lines: 3 }]);
	});

	it("empty lines are not counted, also those with spaces in them", async () => {
		expect((await garden({ [DAY]: "## Capture\n\n- a\n  \n\t\n- b\n" })).inboxes).toEqual([]);
		expect((await garden({ [DAY]: "## Capture\n\n- a\n  \n- b\n\n- c\n" })).inboxes).toEqual([{ path: DAY, lines: 3 }]);
	});

	it("the fullest come first, then by path; another note with such a heading is none", async () => {
		const inbox = (n: number) => `## Capture\n\n${"- a thing\n".repeat(n)}`;
		const r = await garden({ "Daily/c.md": inbox(3), "Daily/b.md": inbox(4), "Daily/d.md": inbox(9), "Daily/a.md": inbox(4), "How I capture.md": inbox(9) }, { dailyFolder: "Daily" });
		expect(r.inboxes.map((i) => [i.path, i.lines])).toEqual([["Daily/d.md", 9], ["Daily/a.md", 4], ["Daily/b.md", 4], ["Daily/c.md", 3]]);
	});
});

describe("two notes with the same text", () => {
	const both = async (one: string, other: string) => (await garden({ "A/N.md": one, "B/N.md": other })).duplicates.length;

	it.each([
		["the properties", `---\ntags: [a]\n---\n${LONG}`, LONG],
		["the line ends of Windows", `${LONG}\r\nand more\r\n`, `${LONG}\nand more\n`],
		["empty lines and spaces around a line", `${LONG}\n\n  and more  \n\n\n`, `${LONG}\nand more`],
		["the folder of a link with other words", `[[A/Belt|the belt]] ${LONG}`, `[[B/Belt|the belt]] ${LONG}`],
		["the folder of a link to a heading", `[[A/Sub/Belt#Drive]] ${LONG}`, `[[Belt#Drive]] ${LONG}`],
	])("%s may differ in copies", async (_what, one, other) => {
		expect(await both(one, other)).toBe(1);
	});

	it.each([
		["a word", LONG, `${LONG} No.`],
		["the words of a link", `[[Belt|the belt]] ${LONG}`, `[[Belt|a rope]] ${LONG}`],
		["the note of a link", `[[Belt 1]] ${LONG}`, `[[Belt 2]] ${LONG}`],
		["what stands between two rules", `${LONG}\n---\none\n---\nend`, `${LONG}\n---\ntwo\n---\nend`],
	])("%s may not: removing one of them would lose it", async (_what, one, other) => {
		expect(await both(one, other)).toBe(0);
	});

	it("a text of less than a line or two is no copy of another: templates and stubs look the same", async () => {
		expect([await both("x".repeat(79), "x".repeat(79)), await both("x".repeat(80), "x".repeat(80))]).toEqual([0, 1]);
	});

	it.each([
		["the one with more links to it, though its folder is emptier", "B/Plan.md", { "A/Plan.md": LONG, "A/x.md": "x", "A/y.md": "y", "B/Plan.md": LONG, "Hub.md": "[[B/Plan]]" }],
		["links between the copies do not count", "A/Plan.md", { "A/Plan.md": `[[B/Plan]] ${LONG}`, "A/x.md": "x", "A/y.md": "y", "B/Plan.md": `[[B/Plan]] ${LONG}` }],
		["then the one in the fuller folder, though its path is longer", "Archive/Plan.md", { "B/Plan.md": LONG, "Archive/Plan.md": LONG, "Archive/x.md": "x" }],
		["then the one with the shorter path", "Z.md", { "A plan (copy).md": LONG, "Z.md": LONG }],
		["then by the alphabet", "Plan 1.md", { "Plan 2.md": LONG, "Plan 1.md": LONG }],
	])("which one stays: %s", async (_what, stays, notes) => {
		const [d, ...more] = (await garden(notes as Record<string, string>)).duplicates;
		expect([d.a, more]).toEqual([stays, []]);
		expect(Object.keys(notes)).toContain(d.b);
	});

	it.each([
		["Plan", "Old/PLAN", true],
		["Plan", "Plan copy", true],
		["Plan", "Plan 1", true],
		["Plan 1", "Plan 1 (2)", true],
		["Plan", "Plan(1)", true],
		["Plan", "Copy of Plan", true],
		["Plan", "Plan - Kopie (2)", true],
		["Plan", "Plan (Ana's conflicted copy 2026-01-05)", true],
		["Plan", "Plan.sync-conflict-20260105-101112-ABCDEFG", true],
		["Plan", "Plan のコピー", true],
		["2026-01-05", "Old/2026-01-05 1", true],
		["Caf\u00e9", "Cafe\u0301", true],
		["2026-01-05", "2026-01-02", false],
		["2026-01", "2026-01-05", false],
		["Lecture 1", "Lecture 2", false],
		["Lecture 1", "Lecture 10", false],
		["Release 1", "Release 1.2", false],
		["2026-W01", "2026-W02", false],
		["Alice", "Bob", false],
		["Machine", "Machine Learning", false],
		["Plan", "Planning", false],
		["Plan", "Plan for the copier", false],
		["Ads", "Ads copywriting", false],
		["Contract", "Contract copyright", false],
		["Plan", "Plan copy 2", true],
		["Plan", "Plan (copie)", true],
		["Plan", "Plan - copia", true],
		["Plan", "Plan (In Konflikt stehende Kopie von Ana 2026-01-05)", true],
		["Plan", "Plan conflict", true],
	])("the names %j and %j: a copy? %s", (a, b, alike) => {
		expect([namesAlike(`${a}.md`, `X/${b}.md`), namesAlike(`X/${b}.md`, `${a}.md`)]).toEqual([alike, alike]);
	});

	it("notes made from one template and not filled in are no copies of each other", async () => {
		const days = Object.fromEntries(["2026-01-01", "2026-01-02", "2026-01-05"].map((d) => [`Daily/${d}.md`, LONG]));
		expect((await garden(days, { dailyFolder: "Daily" })).duplicates).toEqual([]);
		// One day twice is a copy, in the daily folder too.
		expect((await garden({ ...days, "Daily/2026-01-05 1.md": LONG }, { dailyFolder: "Daily" })).duplicates).toEqual([{ a: "Daily/2026-01-05.md", b: "Daily/2026-01-05 1.md", score: 1, identical: true }]);
		expect((await garden({ "People/Alice.md": `---\nemail: a@x.org\n---\n${LONG}`, "People/Bob.md": `---\nemail: b@x.org\n---\n${LONG}` })).duplicates).toEqual([]);
		// With nothing to tell them apart but the name, the user decides, and no button removes one.
		const two = await garden({ "People/Alice.md": LONG, "People/Bob.md": LONG });
		expect(two.duplicates).toEqual([{ a: "People/Bob.md", b: "People/Alice.md", score: 1, identical: false }]);
		expect(gardenFixes(two).map((f) => f.action)).not.toContain("remove-copies");
		expect((await garden(Object.fromEntries(["Ann", "Ben", "Cem", "Dan"].map((n) => [`People/${n}.md`, LONG])))).duplicates).toEqual([]);
	});

	it.each([
		["the date a plugin keeps", "modified: 2026-12-01", "modified: 2026-12-02"],
		["a tag", "status: open", "status: open\ntags: [x]"],
	])("a copy of which one has another property (%s) is named, and no button removes it", async (_what, first, second) => {
		const [a, b] = [`---\n${first}\n---\n${LONG}`, `---\n${second}\n---\n${LONG}`];
		for (const [path, copy, daily] of [["Plan.md", "Plan (conflicted copy 2026-12-02).md", false], ["Daily/2026-12-02.md", "Daily/2026-12-02 (conflicted copy).md", true]] as const) {
			// The one with less in it is kept by nobody's rule: which goes is not for the plugin to say.
			const r = await garden({ [path]: b, [copy]: a, "Other.md": `${LONG} and more` }, daily ? { dailyFolder: "Daily" } : {});
			const pairs = r.duplicates.filter((d) => !d.identical);
			if (r.duplicates.some((d) => d.identical)) expect(first).toBe("status: open");
			else expect(pairs).toEqual([{ a: path, b: copy, score: 1, identical: false }]);
			const back = await garden({ [path]: a, [copy]: b }, daily ? { dailyFolder: "Daily" } : {});
			expect(back.duplicates).toEqual([{ a: path, b: copy, score: 1, identical: false }]);
			expect(gardenFixes(back).map((f) => f.action)).not.toContain("remove-copies");
			expect(renderGardenChat(back)).toContain("100%");
		}
		// Notes from one template that say who they are in their properties are still none.
		expect((await garden({ "Ann.md": a, "Ben.md": b.replace("---\n", "---\nname: Ben\n") })).duplicates.filter((d) => d.identical)).toEqual([]);
	});

	it("the list of attachments is asked for once, however many notes were copied with their pictures", async () => {
		const notes = Object.fromEntries(Array.from({ length: 30 }, (_, i) => ["Work", "Backup/Work"].map((f) => [`${f}/Note ${i}.md`, `![[${f}/p${i}.png]] ${LONG} ${i}`])).flat());
		const vault = new FakeVault(notes);
		const files = Object.keys(notes).map((n, i) => ({ path: n.replace(/Note (\d+)\.md$/, "p$1.png"), basename: `p${i >> 1}`, extension: "png", folder: "", mtime: 0, ctime: 0, size: 7 }));
		let asked = 0;
		vault.listAttachments = () => (asked++, files);
		const target = vault.linkTarget.bind(vault);
		vault.linkTarget = (l, s) => (l.endsWith(".png") ? l : target(l, s));
		const r = await gardenVault(vault, { uncapped: true });
		expect(r.duplicates.filter((d) => d.identical)).toHaveLength(30);
		// Once for the names of what links can lead to, once for the sizes.
		expect(asked).toBeLessThanOrEqual(2);
		asked = 0;
		expect((await planCopyRemoval(vault, r.duplicates)).changes.filter((c) => c.tool === "delete_file")).toHaveLength(30);
		expect(asked).toBeLessThanOrEqual(1);
	});

	it("an index of another project is no copy, one in a folder that was copied is", async () => {
		const index = (p: string) => `[[${p}/Budget]] [w](${p}/People.md) ![[${p}/plan.png]] ${LONG}`;
		const project = (p: string, budget: string) => ({ [`${p}/Index.md`]: index(p), [`${p}/Budget.md`]: budget, [`${p}/People.md`]: "Ann" });
		const pairs = async (notes: Record<string, string>, sizes = [10, 10]) => {
			const vault = new FakeVault(notes);
			vault.listAttachments = () => ["A", "B"].map((f, i) => ({ path: `${f}/plan.png`, basename: "plan", extension: "png", folder: f, mtime: 0, ctime: 0, size: sizes[i] }));
			const target = vault.linkTarget.bind(vault);
			vault.linkTarget = (l, s) => (l.endsWith(".png") ? l : target(l, s));
			return (await gardenVault(vault)).duplicates.map((d) => [d.a, d.b, d.identical]);
		};
		expect(await pairs({ ...project("A", "100"), ...project("B", "100") })).toEqual([["A/Index.md", "B/Index.md", true]]);
		expect(await pairs({ ...project("A", "100"), ...project("B", "200") })).toEqual([]);
		// Another picture under the same name.
		expect(await pairs({ ...project("A", "100"), ...project("B", "100") }, [10, 11])).toEqual([]);
		// A link of the copy that leads nowhere is no loss; one of the note that stays is.
		const [a, b] = [project("A", "100"), project("B", "100")];
		delete (b as Record<string, string>)["B/Budget.md"];
		expect(await pairs({ ...a, ...b })).toEqual([["A/Index.md", "B/Index.md", true]]);
		expect(await pairs({ ...a, ...b, "Hub.md": "[[B/Index]]" })).toEqual([["B/Index.md", "A/Index.md", true]].slice(1));
	});

	it.each([
		["---\ntags: [a, b]\n---\n", "---\nup: x\ntags:\n  - b\n  - a\n---\n", true],
		["---\ntags: [a, b]\n---\n", "---\ntags: [a]\n---\n", false],
		["---\nemail: 'a@x'\n---\n", "---\nemail: a@x\n---\n", true],
		["---\nemail: a@x\n---\n", "", false],
		["---\nemail:\n---\n", "", true],
		["", "---\nemail: a@x\n---\n", true],
		["---\naddress:\n  town: A\n---\n", "---\naddress:\n  town: B\n---\n", false],
		["---\n- a\n---\n", "", false],
		['---\nup: "[[Old/Hub]]"\n---\n', '---\nup: "[[Hub]]"\n---\n', true],
	])("a copy with the properties %j can go for one with %j: %s", async (goes, stays, can) => {
		const vault = new FakeVault({ "Plan.md": stays + LONG, "Old/Plan copy.md": goes + LONG, "Hub.md": "hub", "Old/Hub.md": "hub" });
		const found = (await gardenVault(vault)).duplicates.filter((d) => d.b.includes("Plan") || d.a.includes("Plan"));
		// With more links to it the one with fewer properties is the one to keep.
		expect(found.some((d) => d.identical && d.b === "Old/Plan copy.md")).toBe(can);
		const plan = await planCopyRemoval(vault, [{ a: "Plan.md", b: "Old/Plan copy.md", score: 1, identical: true }]);
		expect(plan.changes.some((c) => c.path === "Old/Plan copy.md" && c.tool === "delete_file")).toBe(can);
		if (!can) expect(plan.skipped).toEqual(["[[Old/Plan copy]]: no longer identical to [[Plan]]"]);
	});

	it("of three one stays, and with an index each copy is still listed once", async () => {
		const text = Array.from({ length: 5 }, (_, i) => `Line number ${i} of a note that was copied twice.`).join("\n");
		const vault = new FakeVault({ "Plan.md": text, "Plan 1.md": text, "Plan 2.md": text });
		const noteVectors = new Map(vault.listNotes().map((n) => [n.path, new Float32Array([1, 0])]));
		expect((await gardenVault(vault, { noteVectors })).duplicates).toEqual([
			{ a: "Plan.md", b: "Plan 1.md", score: 1, identical: true },
			{ a: "Plan.md", b: "Plan 2.md", score: 1, identical: true },
		]);
	});
});

describe("two notes that mostly say the same", () => {
	/** A note of numbered lines, each long enough to count: notes share the numbers they have in common. */
	const lines = (...numbers: number[]) => numbers.map((n) => `Line number ${n} of a note, and it is long enough to count.`).join("\n");
	const similar = async (notes: Record<string, string>, opts: GardenOptions = {}, vectors: Record<string, number[]> = {}) => {
		const vault = new FakeVault(notes);
		const noteVectors = new Map(vault.listNotes().map((n) => [n.path, new Float32Array(vectors[n.path] ?? [1, 0])]));
		return (await gardenVault(vault, { noteVectors, uncapped: true, ...opts })).duplicates;
	};

	it.each([
		["small first", ["Small.md", "Large.md"]],
		["large first", ["Large.md", "Small.md"]],
	])("the share is of the smaller note, and the fuller one is the one to keep (%s)", async (_what, order) => {
		const texts: Record<string, string> = { "Small.md": lines(1, 2, 3, 9), "Large.md": lines(1, 2, 3, 4, 5, 6, 7, 8) };
		expect(await similar(Object.fromEntries(order.map((p) => [p, texts[p]])))).toEqual([{ a: "Large.md", b: "Small.md", score: 0.75, identical: false }]);
	});

	it("half of the lines is enough, less is not", async () => {
		expect((await similar({ "A.md": lines(1, 2, 3, 4), "B.md": lines(1, 2, 5, 6, 7) })).map((d) => d.score)).toEqual([0.5]);
		expect(await similar({ "A.md": lines(1, 2, 3, 4, 8), "B.md": lines(1, 2, 5, 6, 7) })).toEqual([]);
	});

	it("the pairs that share most come first: only the first are listed", async () => {
		const r = await similar({ "A.md": lines(1, 2, 3, 4, 20), "B.md": lines(1, 2, 3, 21, 22), "C.md": lines(1, 2, 3, 4, 23) });
		expect(r.map((d) => d.score)).toEqual([0.8, 0.6, 0.6]);
		expect([r[0].a, r[0].b]).toEqual(["A.md", "C.md"]);
	});

	const FILL = "short line\n".repeat(30);
	const QUOTE = lines(1, 2, 3, 4, 5).replace(/^/gm, "> ");
	it.each([
		["daily notes, which look alike", { "2026-10-01.md": lines(1, 2, 3, 4, 5), "2026-10-02.md": lines(1, 2, 3, 4, 6) }],
		["two lines in common and nothing else of length", { "A.md": `${lines(1, 2)}\n${FILL}a`, "B.md": `${lines(1, 2)}\n${FILL}b` }],
		["lines too short to tell", { "A.md": `${lines(1, 2, 3, 4)}\n${FILL}`, "B.md": `${lines(5, 6, 7, 8)}\n${FILL}` }],
		["quoted lines, such as the text of slides", { "A.md": `${QUOTE}\n${lines(6, 7, 8)}`, "B.md": `${QUOTE}\n${lines(9, 10, 11)}` }],
		["notes of a few lines", { "A.md": `${lines(1, 2, 3)}\na`, "B.md": `${lines(1, 2, 3)}\nb` }],
	])("not listed: %s", async (_what, notes) => {
		expect(await similar(notes as Record<string, string>)).toEqual([]);
	});

	it("asks the index first: notes on other subjects are not compared, and one it does not know yet is no error", async () => {
		const notes = { "A.md": lines(1, 2, 3, 4, 5), "B.md": lines(1, 2, 3, 4, 6) };
		const pair = [{ a: "A.md", b: "B.md", score: 0.8, identical: false }];
		// 0.8 alike: below what is asked for when nothing else is said.
		expect(await similar(notes, {}, { "B.md": [0.8, 0.6] })).toEqual([]);
		expect(await similar(notes, { duplicateThreshold: 0.7 }, { "B.md": [0.8, 0.6] })).toEqual(pair);
		expect(await similar(notes, { duplicateThreshold: 1 })).toEqual(pair);
		expect(await similar(notes, { noteVectors: new Map([["A.md", new Float32Array([1, 0])]]) })).toEqual([]);
	});

	it.each([
		["as many notes as are compared one by one", EXHAUSTIVE_PAIRS, (51 * 50) / 2],
		["one more: a line that stands in more than 50 notes is a template, and says nothing", EXHAUSTIVE_PAIRS + 1, 0],
	])("in a large vault no pair is lost (%s)", async (_what, size, ofTemplate) => {
		const notes: Record<string, string> = {};
		for (let i = 0; i < 2; i++) notes[`Two/${i}.md`] = lines(31, 32, 33, 34, 4000 + i);
		for (let i = 0; i < 3; i++) notes[`Trio/${i}.md`] = lines(1, 2, 3, 4, 1000 + i);
		for (let i = 0; i < 50; i++) notes[`Fifty/${i}.md`] = lines(11, 12, 13, 14, 2000 + i);
		for (let i = 0; i < 51; i++) notes[`Template/${i}.md`] = lines(21, 22, 23, 24, 3000 + i);
		const vectors: Record<string, number[]> = {};
		for (let i = Object.keys(notes).length; i < size; i++) {
			notes[`Other/${i}.md`] = `${i} `.repeat(60);
			vectors[`Other/${i}.md`] = [0, 1];
		}
		const r = await similar(notes, {}, vectors);
		const within = (folder: string) => r.filter((d) => d.a.startsWith(folder) && d.b.startsWith(folder)).length;
		expect([within("Two/"), within("Trio/"), within("Fifty/"), within("Template/")]).toEqual([1, 3, (50 * 49) / 2, ofTemplate]);
		expect(r).toHaveLength(4 + (50 * 49) / 2 + ofTemplate);
	});
});

/** One finding of each kind. */
const ONE: Pick<GardenReport, GardenSection> = {
	broken: [{ path: "A.md", target: "Gone" }],
	inboxes: [{ path: "Daily/x.md", lines: 4 }],
	mentions: [{ path: "A.md", target: "Work/GenKIC.md", count: 1 }],
	duplicates: [{ a: "A.md", b: "B.md", score: 1, identical: true }],
	orphans: ["Lonely.md"],
	stubs: [{ path: "S.md", chars: 3 }],
};
const KINDS = Object.keys(ONE) as GardenSection[];
const titles = (md: string) => Array.from(md.matchAll(/^\*\*([^*]+) \(\d+\)\*\*/gm), (m) => m[1]);

describe("the report in the chat", () => {
	const FOLDER = { kind: "folder" as const, path: "School" };
	const NOTE = { kind: "note" as const, path: "A.md", daily: false };

	it("a vault with findings is never called clean, whichever two kinds they are of", () => {
		for (const x of KINDS)
			for (const y of KINDS)
				for (const scope of [undefined, FOLDER, NOTE]) {
					const md = renderGardenChat({ ...EMPTY, [x]: ONE[x], [y]: ONE[y] }, { scope });
					expect(md, `${x} and ${y}`).not.toMatch(/clean|nothing to suggest|nothing was checked/);
					expect(titles(md), `${x} and ${y}`).toHaveLength(x === y ? 1 : 2);
				}
	});

	it("each finding is written out with the notes it is about", () => {
		const bullets = (r: Partial<GardenReport>) => renderGardenChat({ ...EMPTY, ...r }).split("\n").filter((l) => l.startsWith("- "));
		expect(bullets({ broken: [{ path: "A.md", target: "Old/X", suggestion: "New/X.md" }, { path: "A.md", target: "Old/Y", suggestion: "New/Y.md", learned: true }, { path: "B.md", target: "Gone" }] })).toEqual([
			"- [[A]] links to `[[Old/X]]` — it is now [[New/X]]",
			"- [[A]] links to `[[Old/Y]]` — it is now [[New/Y]] (from your earlier fixes)",
			"- [[B]] links to `[[Gone]]`",
		]);
		expect(bullets({ mentions: [{ path: "A.md", target: "Work/GenKIC.md", count: 3 }, { path: "B.md", target: "Work/GenKIC.md", count: 1 }] })).toEqual(["- [[A]] mentions [[Work/GenKIC]] 3 times without linking", "- [[B]] mentions [[Work/GenKIC]] once without linking"]);
		expect(bullets({ duplicates: [...ONE.duplicates, { a: "A.md", b: "C.md", score: 0.666, identical: false }] })).toEqual(["- [[B]] is a copy of [[A]] (identical text)", "- [[C]] shares 67% of its lines with [[A]]"]);
	});

	it("a full section has no line about more, one finding later it has", () => {
		const orphans = (n: number) => renderGardenChat({ ...EMPTY, orphans: Array.from({ length: n }, (_, i) => `N${i}.md`) });
		expect(orphans(CHAT_CAP)).not.toContain("more");
		expect(orphans(CHAT_CAP + 1)).toContain("- …and 1 more");
	});

	it("the sections come in the order that was learned", () => {
		const order: GardenSection[] = ["stubs", "orphans", "broken", "mentions", "inboxes", "duplicates"];
		expect(titles(renderGardenChat({ ...EMPTY, ...ONE }, { order }))).toEqual(["Stubs", "Orphans", "Broken links", "Unlinked mentions", "Daily inboxes with content", "Duplicates"]);
	});

	it("with one kind of broken link turned off only that section has another name", () => {
		const moved = { ...EMPTY, ...ONE, broken: [{ path: "A.md", target: "Old/X", suggestion: "New/X.md" }] };
		const others = ["Daily inboxes with content", "Unlinked mentions", "Duplicates", "Orphans", "Stubs"];
		expect(titles(renderGardenChat(moved, { off: ["ghost"] }))).toEqual(["Moved links", ...others]);
		expect(titles(renderGardenChat({ ...EMPTY, ...ONE }, { off: ["moved"] }))).toEqual(["Links to notes that do not exist", ...others]);
	});

	it("a folder: clean, with findings, or not checked at all is said as it is", () => {
		const said = (r: Partial<GardenReport>, off = GARDEN_CHECKS.slice(0, 0)) => renderGardenChat({ ...EMPTY, notes: 1, ...r }, { scope: FOLDER, off }).split("\n")[0];
		expect(said({})).toMatch(/^\*\*Check of the folder `School`\*\* — checked 1 note and found nothing to suggest: no .*The folder is clean\.$/);
		expect(said({ orphans: ONE.orphans })).toMatch(/^\*\*Check of the folder `School`\*\* — checked 1 note\. Nothing has been changed/);
		expect(said({}, GARDEN_CHECKS)).toBe("**Check of the folder `School`** — nothing was checked: every check is turned off.");
	});

	it("every list of a long report is cut, but not below what the chat shows, and the report itself stays whole", () => {
		const whole = { ...EMPTY, ...Object.fromEntries(KINDS.map((k) => [k, Array.from({ length: 500 }, () => ONE[k][0])])) };
		const cut = capReport(whole);
		for (const k of KINDS) {
			expect(cut[k].length, k).toBeGreaterThan(CHAT_CAP);
			expect(cut[k].length, k).toBeLessThanOrEqual(100);
			expect(whole[k], k).toHaveLength(500);
		}
	});
});

describe("edits to one note are one diff", () => {
	const finding = (key: string): Finding => ({ key, label: key, section: "mentions", note: "A.md" });

	it("from the text it had to the last one, with what was done; what changed nothing is not named", async () => {
		const edits = new Edits(new FakeVault({ "A.md": "one", "B.md": "same" }));
		expect(await edits.read("None.md")).toBeNull();
		await edits.read("A.md");
		await edits.read("B.md");
		edits.write("A.md", "two", "first", finding("x"));
		edits.write("A.md", "two", "nothing", finding("nothing"));
		edits.write("A.md", "three", "again", finding("x"));
		edits.write("A.md", "four", "other", finding("y"));
		edits.write("A.md", "five", "last");
		expect(await edits.read("A.md")).toBe("five");
		expect(edits.changes()).toEqual([{ tool: "edit_note", path: "A.md", before: "one", after: "five", summary: "A.md: first; again; other; last", findings: [finding("x"), finding("y")] }]);
	});

	it("a note that was never read is not written, and one that is back to its old text is no change", async () => {
		const edits = new Edits(new FakeVault({ "A.md": "one", "B.md": "two" }));
		edits.write("B.md", "lost", "blind");
		await edits.read("A.md");
		edits.write("A.md", "two", "there");
		edits.write("A.md", "one", "and back");
		expect(edits.changes()).toEqual([]);
	});
});

describe("repairing links", () => {
	const repair = async (text: string, name: string) => {
		const vault = new FakeVault({ "Day.md": text, [`New/${name}.md`]: "x" });
		const plan = await planLinkRepairs(vault, [{ path: "Day.md", target: `Old/${name}`, suggestion: `New/${name}.md` }]);
		return plan.changes[0]?.after ?? plan.skipped;
	};

	it.each([
		["spaces beside the name", "Plan", "[[ Old/Plan |the plan]]", "[[New/Plan|the plan]]"],
		["round brackets in the name", "Plan (v1) (final)", "[w](Old/Plan%20(v1)%20(final).md), more", "[w](New/Plan%20%28v1%29%20%28final%29.md), more"],
		["a title", "Plan", '[w](Old/Plan.md "The plan")', '[w](New/Plan.md "The plan")'],
		["a title after two spaces", "Plan", "[w](Old/Plan.md  'The plan')", "[w](New/Plan.md  'The plan')"],
		["angle brackets and a title", "My plan", '[w](<Old/My plan.md> "The plan")', '[w](<New/My plan.md> "The plan")'],
		["a heading", "Plan", "[w](Old/Plan.md#The%20end)", "[w](New/Plan.md#The%20end)"],
		["a percent sign that is only that", "50% done", "[w](<Old/50% done.md>)", "[w](<New/50%25 done.md>)"],
		["a colon further on", "Part: one", "[w](Old/Part:%20one.md)", "[w](New/Part:%20one.md)"],
	])("a link with %s leads to the new place, and nothing around it changes", async (_what, name, before, after) => {
		const around = "[[Old/Other]] [w](Old/Other.md) [w](#Old/Plan) [w](https://example.org/Old/Plan.md) `[[Old/Plan]]`";
		expect(await repair(`${around} ${before} ${around}`, name)).toBe(`${around} ${after} ${around}`);
	});

	// Between single quotes an apostrophe is written twice, or Obsidian can no longer read the properties; anywhere else it is not.
	const HIS = "[[Old/Bob's plan]]";
	const QUOTED = "[[Old/Bob''s plan]]";
	it.each([
		["single quotes", `---\nup: '${QUOTED}'\n---\n`],
		["double quotes", `---\nup: "${HIS}"\n---\n`],
		["a list in one line", `---\nup: ['${QUOTED}', "${HIS}", '${QUOTED}']\n---\n`],
		["a list with a line for each", `---\nup:\n  - "${HIS}"\n  - '${QUOTED}'\n---\n`],
		["words with an apostrophe before it", `---\nup: 'it''s ${QUOTED}'\nof: "it's ${HIS}"\nnote: it's ${HIS}\n---\n`],
		["a quote that is part of the text", `---\nup: "a \\"b\\" isn't ${HIS}"\n---\n`],
		["a text with quotes of its own", `---\nup: "\\"why\\": '${HIS}'"\n---\n`],
		["a value after one that was closed", `---\nup: ['a', "${HIS}"]\nof: ['a', ${HIS}]\n---\n`],
		["a value after a folder of Windows", `---\nup: ['C:\\', '${QUOTED}']\n---\n`],
		["a value on the line below its name", `---\nup:\n'${QUOTED}'\n---\n`],
		["properties without a text behind them", `---\nup: '${QUOTED}'\n---`],
		["line ends of Windows", `---\r\nup: '${QUOTED}'\r\n---\r\n'${HIS}'\r\n`],
		["the text, where quotes are only quotes", `---\na: 1\n---\n'${HIS}' and\n- '${HIS}'\n`],
		["what stands between two rules of the text", `Intro\n\n---\nup: '${HIS}'\n\n---\n`],
	])("in %s the note can be read as before", async (_what, text) => {
		expect(await repair(text, "Bob's plan")).toBe(text.replaceAll("Old/", "New/"));
	});

	it("a note that is gone, or a new place that is gone too, is skipped and said", async () => {
		const vault = new FakeVault({ "Day.md": "[[Old/Plan]]" });
		const plan = await planLinkRepairs(vault, [
			{ path: "Gone.md", target: "Old/Plan", suggestion: "Day.md" },
			{ path: "Day.md", target: "Old/Plan", suggestion: "New/Plan.md" },
		]);
		expect(plan).toEqual({ changes: [], skipped: ["[[Gone]] → `[[Old/Plan]]`: the link or its new target is no longer there", "[[Day]] → `[[Old/Plan]]`: the link or its new target is no longer there"] });
	});

	it("a file keeps its ending, and the learning gets where the link led and where it leads now", async () => {
		const vault = new FakeVault({ "Day.md": "![[Old/plan.md.pdf]]" });
		vault.seedFile("New/plan.md.pdf");
		const plan = await planLinkRepairs(vault, [{ path: "Day.md", target: "Old/plan.md.pdf", suggestion: "New/plan.md.pdf" }]);
		expect(plan.changes[0]).toMatchObject({ after: "![[New/plan.md.pdf]]", summary: "Day.md: [[Old/plan.md.pdf]] → [[New/plan.md.pdf]]", findings: [{ section: "broken", note: "Day.md", from: "Old/plan.md.pdf", to: "New/plan.md.pdf" }] });
	});

	it("the button leaves the links alone that have no new place", async () => {
		const vault = new FakeVault({ "Day.md": "[[Old/Plan]] [[Gone]]", "New/Plan.md": "x" });
		const r = { ...EMPTY, broken: [{ path: "Day.md", target: "Old/Plan", suggestion: "New/Plan.md" }, { path: "Day.md", target: "Gone" }] };
		expect(gardenFixes(r).map((f) => f.label)).toEqual(["Repoint 1 moved link"]);
		const plan = (await planGardenAction(vault, "repair-links", r))!;
		expect([plan.changes.map((c) => c.after), plan.skipped]).toEqual([["[[New/Plan]] [[Gone]]"], []]);
	});

	it("an accent typed as a letter of its own is the same name", async () => {
		const vault = new FakeVault({ "Day.md": "[[Old/Cafe\u0301]]", "New/Caf\u00e9.md": "x" });
		const plan = await planGardenAction(vault, "repair-links", { ...EMPTY, broken: [{ path: "Day.md", target: "Old/Cafe\u0301", suggestion: "New/Caf\u00e9.md" }] });
		expect(plan!.changes.map((c) => c.after)).toEqual(["[[New/Caf\u00e9]]"]);
	});
});

describe("a note no link can name, because of a # in its folder or its name", () => {
	const notes = () => ({ "C#/Plan.md": LONG, "Backup/Plan.md": LONG, "C.md": "another note", "Day.md": "see [[Backup/Plan]] now", "C#/Chess Robot.md": `about it ${LONG}`, "Log.md": "The Chess Robot runs. [[Old place/Moved]]", "C#/Moved.md": `moved ${LONG}` });

	it("is not offered as the place of a link or a mention", async () => {
		const r = await garden(notes());
		expect(r.broken).toEqual([{ path: "Log.md", target: "Old place/Moved" }]);
		expect(r.mentions).toEqual([]);
	});

	it("and nothing that asks for it all the same writes one: it is skipped, and said why", async () => {
		const vault = new FakeVault(notes());
		for (const plan of [
			await planLinkRepairs(vault, [{ path: "Log.md", target: "Old place/Moved", suggestion: "C#/Moved.md" }]),
			await planMentionLinks(vault, [{ path: "Log.md", target: "C#/Chess Robot.md" }]),
			await planCopyRemoval(vault, [{ a: "C#/Plan.md", b: "Backup/Plan.md", score: 1, identical: true }]),
		]) {
			expect(plan.changes).toEqual([]);
			expect(plan.skipped).toHaveLength(1);
			expect(plan.skipped[0]).toContain("a character a link cannot carry");
		}
		// A copy nothing links to can go: no link has to be written for it.
		await vault.modify("Day.md", "nothing");
		expect((await planCopyRemoval(vault, [{ a: "C#/Plan.md", b: "Backup/Plan.md", score: 1, identical: true }])).changes.map((c) => c.path)).toEqual(["Backup/Plan.md"]);
	});
});

describe("linking a name", () => {
	it("a note at the top of the vault is linked by its name alone, one in a folder keeps the words", async () => {
		const vault = new FakeVault({ "Chess Robot.md": "x", "Work/GenKIC.md": "x", "Day.md": "Chess Robot with GenKIC." });
		const plan = await planMentionLinks(vault, [{ path: "Day.md", target: "Chess Robot.md" }, { path: "Day.md", target: "Work/GenKIC.md" }]);
		expect(plan.changes[0].after).toBe("[[Chess Robot]] with [[Work/GenKIC|GenKIC]].");
		expect(plan.changes[0].findings).toMatchObject([{ section: "mentions", note: "Day.md", target: "Chess Robot.md" }, { section: "mentions", note: "Day.md", target: "Work/GenKIC.md" }]);
	});

	it("wherever the name stands in a note, the note reads as before, with one link more", () =>
		each(200, async (r) => {
			const text = r.many(1, 4, () => `${markdown(r, 3)}${r.pick(["\n\nGenKIC", " GenKIC", "GenKIC.", "`GenKIC`", "\n\n- the GenKIC"])}`).join("\n\n");
			const target = "Work/GenKIC.md";
			const [change] = (await planMentionLinks(new FakeVault({ "Day.md": text, [target]: "x" }), [{ path: "Day.md", target }])).changes;
			expect(change === undefined).toBe(mentionsIn(text, { name: "GenKIC", exact: true }).length === 0);
			if (!change) return;
			expect(change.after.split("[[Work/GenKIC|GenKIC]]")).toHaveLength(2);
			expect(change.after.replace("[[Work/GenKIC|GenKIC]]", "GenKIC")).toBe(text);
		}));

	it.each([
		["the note with the name is gone", "Gone.md", "Work/GenKIC.md"],
		["the note it names is gone, and the link would lead nowhere", "Day.md", "Work/HighFold2.md"],
		["the name is an ordinary word by now", "Day.md", "Work/Classes.md"],
	])("skipped and said when %s", async (_what, path, target) => {
		const vault = new FakeVault({ "Work/GenKIC.md": "x", "Work/Classes.md": "x", "Day.md": "HighFold2 and Classes." });
		expect(await planMentionLinks(vault, [{ path, target }])).toEqual({ changes: [], skipped: [`${link(path)}: no plain mention of ${link(target)} left`] });
	});
});

describe("removing copies", () => {
	it("a link by the name both have is right once one of them is gone: nothing is shown for it but the removal", async () => {
		const vault = new FakeVault({ "Work/Gantry.md": LONG, "Old/Gantry.md": LONG, "Old/Day.md": "[[Gantry]]", "Log.md": "[[Old/Gantry]]" });
		const plan = await planCopyRemoval(vault, [{ a: "Work/Gantry.md", b: "Old/Gantry.md", score: 1, identical: true }]);
		expect(plan.changes.map((c) => [c.tool, c.path, c.after])).toEqual([["edit_note", "Log.md", "[[Work/Gantry]]"], ["delete_file", "Old/Gantry.md", ""]]);
		expect(plan.skipped).toEqual([]);
	});

	it("a note that is only similar is never removed, whatever list it comes in", async () => {
		const vault = new FakeVault({ "A.md": LONG, "B.md": LONG, "C.md": LONG });
		const pairs = [{ a: "A.md", b: "B.md", score: 0.9, identical: false }, { a: "A.md", b: "C.md", score: 1, identical: true }];
		const plan = await planCopyRemoval(vault, pairs);
		expect([plan.changes.map((c) => c.path), plan.skipped]).toEqual([["C.md"], []]);
		expect(await planCopyRemoval(vault, pairs.slice(0, 1))).toEqual({ changes: [], skipped: [] });
	});
});
