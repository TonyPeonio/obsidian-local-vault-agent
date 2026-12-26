import { describe, expect, it } from "vitest";
import { computeDiff, type DiffPiece } from "../src/diff";
import { PartChoice, partlyWritten } from "../src/diff-parts";
import { ALL_TOOLS } from "../src/tools";
import type { ApprovalRequest, ToolContext } from "../src/types";
import { FakeVault } from "./fakes";
import { each, edited, markdown, type Random } from "./random";
import { stopwatch } from "./spent";

/** Leaving parts of a change out: what comes of it is made of the lines of the note and of the change, to the letter. */

const choose = (before: string, after: string) => PartChoice.of(computeDiff(before, after).pieces, before, after);

/** Two texts with the same lines here and there, of few different ones, so that a diff has many ways to go; with every kind of line end. */
function fewWords(r: Random): [string, string] {
	const line = () => r.pick(["", "", "a", "b", "```", " ", "a "]);
	const end = r.pick([["\n"], ["\r\n"], ["\n", "\r\n"]]);
	const text = (lines: string[]) => lines.map((l) => l + r.pick(end)).join("") + r.pick(["", "", "a", " ", "\r", "\n", "\r\n\r\n"]);
	const lines = r.many(0, 14, line);
	const other = lines.flatMap((l) => (r.chance(4) ? r.many(0, 2, line) : [l]));
	return [text(lines), text(other)];
}

describe("the parts of a change", () => {
	it("all of them are the proposed text and none of them the note as it was, to the letter", () => each(4000, (r) => {
		let [before, after] = r.chance(2) ? fewWords(r) : ["", ""];
		if (!before) {
			before = markdown(r);
			after = edited(r, before);
			if (r.chance(3)) before = before.replace(/\n/g, "\r\n");
			if (r.chance(3)) after = after.replace(/\n/g, "\r\n");
		}
		// Now and then as if the shortest diff had taken too long.
		const diff = r.chance(3) ? computeDiff(before, after, 3, -1) : computeDiff(before, after);
		expect(diff.pieces.map((p) => p.before).join("")).toBe(before);
		expect(diff.pieces.map((p) => p.after).join("")).toBe(after);
		expect(diff.pieces.filter((p) => p.part !== undefined).map((p) => p.part)).toEqual(Array.from({ length: diff.parts }, (_, i) => i));
		// Neighbouring changed lines are one part.
		expect(diff.pieces.some((p, i) => p.part !== undefined && diff.pieces[i + 1]?.part !== undefined)).toBe(false);

		const choice = PartChoice.of(diff.pieces, before, after);
		expect(choice?.count ?? Math.min(diff.parts, 1)).toBe(diff.parts);
		if (!choice) return;
		expect([choice.text(), choice.lines(), choice.result().leftOut]).toEqual([after, { added: diff.added, removed: diff.removed }, []]);
		for (let i = 0; i < choice.count; i++) choice.take(i, false);
		expect([choice.text(), choice.taken, choice.lines()]).toEqual([before, 0, { added: 0, removed: 0 }]);
		// Any choice between has no line that is in neither of the two, so none is cut or run together with the next.
		for (let i = 0; i < choice.count; i++) choice.take(i, r.chance(2));
		const known = new Set([...before.split("\n"), ...after.split("\n")]);
		expect(choice.text().split("\n").filter((l) => !known.has(l))).toEqual([]);
		// Ticked again one by one, it is the whole change again.
		for (let i = 0; i < choice.count; i++) choice.take(i, true);
		expect(choice.text()).toBe(after);
	}));

	it("those that are ticked come into the note at their place, the others leave it as it was", () => each(3000, (r) => {
		// Every line is another one, so there is one way only to see what was changed: the one it was made in.
		let n = 0;
		const eol = r.pick(["\n", "\r\n"]);
		const lines = (min: number, max: number) => r.many(min, max, () => `line ${n++}${r.pick(["", "  ", "\t"])}${eol}`).join("");
		const made: Pick<DiffPiece, "before" | "after">[] = [];
		const changed = () => {
			const before = lines(0, 3);
			made.push({ before, after: lines(before ? 0 : 1, 3) });
		};
		const same = () => {
			const text = lines(1, 3);
			made.push({ before: text, after: text });
		};
		if (r.chance(2)) same();
		for (let i = 2 + r.below(6); i > 0; i--) (changed(), same());
		if (r.chance(2)) made.pop();
		// The note, the new text or both without a line end at the end.
		const last = made[made.length - 1];
		const cut = (text: string) => text.slice(0, text.length - eol.length);
		if (last.before === last.after) {
			if (r.chance(2)) last.before = last.after = cut(last.before);
		} else {
			if (last.before && r.chance(2)) last.before = cut(last.before);
			if (last.after && r.chance(2)) last.after = cut(last.after);
		}
		const before = made.map((p) => p.before).join("");
		const after = made.map((p) => p.after).join("");
		const diff = r.chance(3) ? computeDiff(before, after, 3, -1) : computeDiff(before, after);
		expect(diff.pieces.map(({ before, after }) => ({ before, after }))).toEqual(made);
		const choice = PartChoice.of(diff.pieces, before, after);
		if (!choice) return;
		const on = choice.parts.map(() => r.chance(2));
		on.forEach((yes, part) => choice.take(part, yes));
		let part = 0;
		expect(choice.text()).toBe(made.map((p) => (p.before === p.after || on[part++] ? p.after : p.before)).join(""));
		expect(choice.result()).toEqual({ text: choice.text(), count: on.length, leftOut: made.filter((p) => p.before !== p.after).filter((_, i) => !on[i]) });
	}));

	it("a line that moved and is left out at one end is told of, also a short one and one of another script", () => {
		for (const line of ["- [ ] call Ana", "买牛奶", "Budget"]) {
			const choice = choose(`${line}\n\none\ntwo\n`, `one\ntwo\n\n${line}\n`)!;
			choice.take(0, false);
			expect(choice.torn(), line).not.toBeNull();
		}
		// These say nothing about where a text went.
		for (const line of ["---", "- [ ]", "- [x] ok", "```typescript", "* * *", "## Notes"]) {
			const choice = choose(`${line}\n\none\ntwo\n`, `one\ntwo\n\n${line}\n`)!;
			choice.take(0, false);
			expect(choice.torn(), line).toBeNull();
		}
	});

	it("one block of changed lines is no choice, nor are pieces that are not the two texts", () => {
		expect(choose("a\nb\nc\n", "a\nB\nC\n")).toBeNull();
		expect(choose("", "a\n\nb\n")).toBeNull();
		expect(choose("a\n", "a\n")).toBeNull();
		const { pieces } = computeDiff("a\nb\nc\n", "A\nb\nC\n");
		expect(PartChoice.of(pieces, "a\nb\nc\n", "A\nb\nC\n")?.count).toBe(2);
		expect(PartChoice.of(pieces, "a\nb\nc\n", "A\nb\nC")).toBeNull();
		expect(PartChoice.of(pieces, "a\nb\nc", "A\nb\nC\n")).toBeNull();
	});

	it("many small changes all over a long note stay many parts, and are cut up and put together at once", () => {
		// (The shortest diff of these takes twenty seconds.)
		const lines = Array.from({ length: 6000 }, (_, i) => (i % 2 ? "" : `Line ${i} of the note, with some words in it.`));
		const before = lines.join("\n");
		const after = lines.map((l, i) => (i % 6 === 2 ? `${l} And more.` : l)).join("\n");
		const spent = stopwatch();
		const choice = choose(before, after)!;
		expect(choice.count).toBe(1000);
		expect(choice.lines()).toEqual({ added: 1000, removed: 1000 });
		for (let i = 0; i < 100; i++) {
			choice.take(i, false);
			choice.text();
		}
		expect(spent()).toBeLessThan(3000);
	});
});

const NOTE = "Work/Plan.md";
const TEXT = "# Plan\r\n\r\nfirst\r\nsecond\r\nthird\r\n\r\n## Next\r\n\r\none\r\ntwo\r\nthree";

/** One call of every tool that changes the text of a note, with a change in two parts (but what is added at the end is always one). */
const CALLS: Record<string, Record<string, unknown>> = {
	edit_note: { path: NOTE, old_text: "first\r\nsecond\r\nthird", new_text: "FIRST\r\nsecond\r\nTHIRD" },
	edit_notes: { edits: [{ path: NOTE, old_text: "first", new_text: "FIRST" }, { path: NOTE, old_text: "one", new_text: "ONE" }] },
	append_to_note: { path: NOTE, content: "added" },
	replace_section: { path: NOTE, heading: "Next", new_text: "ONE\r\ntwo\r\nTHREE" },
	replace_note: { path: NOTE, content: "# Plan\r\n\r\nFIRST\r\nsecond\r\nTHIRD\r\n\r\n## Next\r\n\r\none\r\ntwo\r\nthree" },
};

function context(answer: (req: ApprovalRequest) => "approve" | "reject" | "approve-all", notes: Record<string, string> = { [NOTE]: TEXT }) {
	const vault = new FakeVault(notes);
	const recorded: { path: string; before: string; after: string }[] = [];
	const ctx: ToolContext = { vault, search: async () => [], approve: async (req) => answer(req), maxResultChars: 12000, recordChange: (c) => void recorded.push(c) };
	return { vault, recorded, ctx };
}
/** Leaves one part of the change out, as the dialog does. */
function without(req: ApprovalRequest, part: number) {
	const choice = choose(req.before, req.after);
	choice?.take(part, false);
	const taken = choice?.result() ?? { text: `${req.before}\nhalf`, count: 2, leftOut: [{ before: "", after: "added" }] };
	req.onParts!(taken);
	return taken;
}
const tool = (name: string) => ALL_TOOLS.find((x) => x.name === name)!;

describe("a tool whose change was approved in part", () => {
	it.each(Object.entries(CALLS))("%s writes what was ticked, records that, and says what was left out", async (name, args) => {
		for (const part of [0, 1]) {
			let taken = { text: "", count: 0, leftOut: [] as { before: string; after: string }[] };
			let proposed = "";
			const c = context((req) => {
				proposed = req.after;
				taken = without(req, part);
				return "approve";
			});
			const said = await tool(name).execute(args, c.ctx);
			const now = await c.vault.read(NOTE);
			expect(taken.leftOut).toHaveLength(1);
			expect(now).toBe(taken.text);
			expect([TEXT, proposed]).not.toContain(now);
			expect(c.recorded).toEqual([{ tool: name === "edit_notes" ? "edit_note" : name, path: NOTE, before: TEXT, after: now }]);
			// Nothing of the usual result, which tells of the whole change.
			expect(said).not.toMatch(/replacements? applied|: applied edit|^Appended|^Replaced|^Rewrote/m);
			expect(said).toContain(partlyWritten(NOTE, taken));
			const [{ before, after }] = taken.leftOut;
			expect(now.includes(before)).toBe(true);
			if (after.trim()) expect(said).toContain(after.trim().split("\n")[0].trim());
		}
	});

	it.each(Object.entries(CALLS))("%s says and writes what it always did when all parts were taken", async (name, args) => {
		const c = context(() => "approve");
		const said = await tool(name).execute(args, c.ctx);
		expect(said).toMatch({ edit_note: /^Edited Work\/Plan\.md: 1 replacement applied\.$/, edit_notes: /^2 of 2 edits applied\.\nWork\/Plan\.md: applied edits #1, #2\.$/, append_to_note: /^Appended \d+ characters to Work\/Plan\.md\.$/, replace_section: /^Replaced the "Next" section of Work\/Plan\.md \(\d+ characters\)\.$/, replace_note: /^Rewrote Work\/Plan\.md \(\d+ → \d+ characters\)\.$/ }[name]!);
		expect(c.recorded[0].after).toBe(await c.vault.read(NOTE));
	});

	it.each(Object.entries(CALLS))("%s writes no part over a note that changed while its diff was open, nor after a rejection", async (name, args) => {
		const c = context((req) => (without(req, 0), "approve"));
		const approve = c.ctx.approve;
		c.ctx.approve = async (req) => {
			await c.vault.modify(NOTE, "written meanwhile");
			return approve(req);
		};
		await tool(name).execute(args, c.ctx).catch(() => undefined);
		const no = context(() => "reject");
		await tool(name).execute(args, no.ctx).catch(() => undefined);
		expect([await c.vault.read(NOTE), c.recorded, await no.vault.read(NOTE), no.recorded]).toEqual(["written meanwhile", [], TEXT, []]);
	});

	it("what is added at the end of a note is one part, whatever the note ends with", () => each(500, async (r) => {
		const before = `${markdown(r)}${r.pick(["", " ", "\n", "\r\n", "\n\n\n"])}`;
		let parts = 0;
		const c = context((req) => ((parts = computeDiff(req.before, req.after).parts), "approve"), { "A.md": before });
		await tool("append_to_note").execute({ path: "A.md", content: `${before.slice(-40)}${markdown(r)} x` }, c.ctx);
		expect(parts).toBe(1);
	}));

	it("a new note, a move and a deletion are not offered in parts", async () => {
		const offered: string[] = [];
		const c = context((req) => (req.onParts && offered.push(req.tool), "approve"));
		await tool("create_note").execute({ path: "New", content: "a\n\nb" }, c.ctx);
		await tool("move_note").execute({ path: "New", new_path: "Old" }, c.ctx);
		await tool("delete_file").execute({ path: "Old" }, c.ctx);
		expect(offered).toEqual([]);
	});

	it("several notes in one call: only the one with a part left out is told of in part, and the others are written", async () => {
		const c = context((req) => (req.path === "A.md" && without(req, 1), "approve"), { "A.md": "one\n\ntwo\n", "B.md": "three\n" });
		const said = await tool("edit_notes").execute({ edits: [{ path: "A.md", old_text: "one", new_text: "1" }, { path: "A.md", old_text: "two", new_text: "2" }, { path: "B.md", old_text: "three", new_text: "3" }] }, c.ctx);
		expect(said).toBe('1 of 3 edits applied, 2 more in part.\nA.md: edits #1, #2 in part. Changed A.md, but not all of it: in the approval dialog the user left out 1 of the 2 parts of this change. The other one is written. Do not make the part left out again, or a variant of it, and do not say it was made. Left out:\n- still "two", not "2"\nB.md: applied edit #3.');
		expect([await c.vault.read("A.md"), await c.vault.read("B.md")]).toEqual(["1\n\ntwo\n", "3\n"]);
	});

	it("what was left out is quoted, but no more of it than the model needs", () => {
		const said = partlyWritten("A.md", { text: "", count: 9, leftOut: [{ before: "", after: "new\n  line\n" }, { before: "old\n", after: "" }, { before: "\n", after: "x\n" }, ...Array.from({ length: 4 }, () => ({ before: "word ".repeat(900), after: "other ".repeat(900) }))] });
		expect(said.split("\n").slice(0, 4)).toEqual([
			"Changed A.md, but not all of it: in the approval dialog the user left out 7 of the 9 parts of this change. The other 2 are written. Do not make the parts left out again, or a variant of them, and do not say they were made. Left out:",
			'- not added: "new line"',
			'- not taken out: "old"',
			'- still an empty line, not "x"',
		]);
		expect(said.split("\n").at(-1)).toBe("- and 2 more");
		expect(said.length).toBeLessThan(1200);
	});
});
