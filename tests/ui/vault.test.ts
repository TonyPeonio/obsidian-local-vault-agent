import { afterEach, describe, expect, it, vi } from "vitest";
import { linkedNotes } from "../../src/linked-notes";
import { keywordSearch } from "../../src/search";
import { ALL_TOOLS, inKnownFolder, normalizeNotePath } from "../../src/tools";
import type { ChangeRecord, ToolContext, VaultAccess } from "../../src/types";
import { planRevert } from "../../src/undo";
import { FakeVault } from "../fakes";
import { settle, startPlugin, stopPlugin } from "./app";

/**
 * The layer between the tools and Obsidian. Nearly every other test uses `FakeVault` in its place, so
 * the first group asks the same of both: if they answer differently, those tests prove nothing.
 */

afterEach(stopPlugin);

const NOTES = {
	"Ideas/Plan.md": "# Plan\n\nSee [[Robot]] and [[Robot|it]]. #idea\n",
	"Projects/Robot.md": "# Robot\n\n## Motor\n\nNema 17. [[Plan]]\n",
	"Top.md": "alone\n",
};
const real = async (excludedFolders: string[] = [], more: Record<string, string | ArrayBuffer> = {}) => startPlugin({ notes: { ...NOTES, "img/photo.png": new ArrayBuffer(5), ...more }, settings: { excludedFolders } });
const both: [string, () => Promise<VaultAccess>][] = [
	["Obsidian's vault", async () => (await real()).plugin.vault],
	["the stand-in", async () => {
		const v = new FakeVault({ ...NOTES });
		v.seedFile("img/photo.png", 5, undefined, new ArrayBuffer(5));
		return v;
	}],
];

describe.each(both)("%s", (_name, make) => {
	it("lists notes and attachments apart, with their folder", async () => {
		const v = await make();
		expect(v.listNotes().map((n) => [n.path, n.basename, n.folder]).sort()).toEqual([["Ideas/Plan.md", "Plan", "Ideas"], ["Projects/Robot.md", "Robot", "Projects"], ["Top.md", "Top", ""]]);
		expect(v.listAttachments().map((f) => [f.path, f.extension, f.folder, f.size])).toEqual([["img/photo.png", "png", "img", 5]]);
	});

	it("finds a note by path, by name, without its ending and in other letters", async () => {
		const v = await make();
		for (const name of ["Ideas/Plan.md", "Ideas/Plan", "Plan", "plan", "[[Plan]]", "/Ideas/Plan.md"]) expect(v.resolve(name), name).toBe("Ideas/Plan.md");
		for (const name of ["", "  ", "Nothing", "photo.png"]) expect(v.resolve(name), name).toBeNull();
		expect(v.exists("Ideas/Plan.md")).toBe(true);
		expect(v.exists("Ideas/None.md")).toBe(false);
		expect(v.resolveFile("img/photo.png")).toBe("img/photo.png");
		expect(v.resolveFile("img/none.png")).toBeNull();
	});

	it("reads, writes, moves and deletes", async () => {
		const v = await make();
		await v.create("New/Deep/Note.md", "one");
		expect(await v.read("New/Deep/Note.md")).toBe("one");
		await v.modify("New/Deep/Note.md", "two");
		await v.rename("New/Deep/Note.md", "Moved.md");
		expect(await v.read("Moved.md")).toBe("two");
		expect(v.exists("New/Deep/Note.md")).toBe(false);
		await v.trash("Moved.md");
		expect(v.exists("Moved.md")).toBe(false);
		await v.createBinary("img/copy.png", await v.readBinary("img/photo.png"));
		expect((await v.readBinary("img/copy.png")).byteLength).toBe(5);
	});

	it("refuses what is not there, or already is", async () => {
		const v = await make();
		await expect(v.read("None.md")).rejects.toThrow(/not found/i);
		await expect(v.modify("None.md", "x")).rejects.toThrow(/not found/i);
		await expect(v.trash("None.md")).rejects.toThrow(/not found/i);
		await expect(v.rename("None.md", "B.md")).rejects.toThrow(/not found/i);
		await expect(v.readBinary("none.png")).rejects.toThrow(/not found/i);
		await expect(v.create("Top.md", "x")).rejects.toThrow(/exists/i);
		expect(await v.read("Top.md")).toBe("alone\n");
	});

	it("knows headings, tags and links; of a note that is not there, nothing", async () => {
		const v = await make();
		const m = v.getMetadata("Ideas/Plan.md");
		expect(m.headings).toEqual(["# Plan"]);
		expect(m.tags).toEqual(["#idea"]);
		expect(m.links).toEqual(["Robot"]);
		expect(m.backlinks).toEqual(["Projects/Robot.md"]);
		expect(v.getMetadata("None.md")).toEqual({ tags: [], links: [], backlinks: [], headings: [], frontmatter: {} });
	});
});

describe.each([
	["Obsidian's vault", async (notes: Record<string, string>) => (await startPlugin({ notes })).plugin.vault],
	["the stand-in", async (notes: Record<string, string>) => new FakeVault(notes)],
] as [string, (notes: Record<string, string>) => Promise<VaultAccess>][])("two notes of one name, in %s", (_name, make) => {
	it("a link with the path of one is no link to the other", async () => {
		const v = await make({ "A/Gantry.md": "a", "B/Gantry.md": "b", "Log.md": "[[B/Gantry]]" });
		expect([v.getMetadata("A/Gantry.md").backlinks, v.getMetadata("B/Gantry.md").backlinks]).toEqual([[], ["Log.md"]]);
	});
});

const made: [string, (notes: Record<string, string>) => Promise<VaultAccess>][] = [
	["Obsidian's vault", async (notes) => (await startPlugin({ notes })).plugin.vault],
	["the stand-in", async (notes) => new FakeVault(notes)],
];

describe.each(made)("where a path and a link lead, in %s", (_name, make) => {
	const TWO = { "A/Gantry.md": "a [[Plan]] [[Plan#Aim|aim]] ![[Plan]] [[#Here]] [[Gone]]", "B/Gantry.md": "b", "A/Plan.md": "p", "Plan.md": "q [[A/Gantry]]", "B/Log.md": "[[Gantry]] and [[Plan]]" };

	it("of two notes with one name a link takes the one nearer to it", async () => {
		const v = await make(TWO);
		expect([v.linkTarget("Gantry", "A/Plan.md"), v.linkTarget("Gantry", "B/Log.md"), v.linkTarget("A/Gantry", "B/Log.md"), v.linkTarget("gantry#Motor", "B/Log.md")]).toEqual(["A/Gantry.md", "B/Gantry.md", "A/Gantry.md", "B/Gantry.md"]);
		expect([v.linkTarget("Plan", "B/Log.md"), v.linkTarget("Gone", "Plan.md"), v.linkTarget("#Here", "Plan.md"), v.linkTarget("", "Plan.md")]).toEqual(["Plan.md", null, null, null]);
		// A note whose whole path is what the link says comes before a nearer one: that is one at the top of the vault.
		expect(linkedNotes(v, "A/Gantry.md")).toEqual(["Plan.md"]);
		expect(linkedNotes(v, "B/Log.md").sort()).toEqual(["B/Gantry.md", "Plan.md"]);
		expect([v.linkCount("A/Gantry.md", "Plan.md"), v.linkCount("A/Gantry.md", "A/Plan.md"), v.linkCount("None.md", "Plan.md")]).toEqual([3, 0, 0]);
	});

	it("a path is looked up as it is written, but for its letters' case: a note of that name elsewhere is not it", async () => {
		const v = await make(TWO);
		expect([v.fileAt("a/gantry.md"), v.fileAt("/A/Gantry.md"), v.fileAt("Gantry.md"), v.fileAt("C/Gantry.md"), v.fileAt("A/Gantry"), v.fileAt("")]).toEqual(["A/Gantry.md", "A/Gantry.md", null, null, null, null]);
		const none = new Set<string>();
		expect([v.hasOwnName("A/Gantry.md", none), v.hasOwnName("A/Gantry.md", new Set(["B/Gantry.md"])), v.hasOwnName("B/Log.md", none), v.hasOwnName("New/log.md", none)]).toEqual([false, true, true, false]);
	});

	it("a new path takes the letters that its folder has", async () => {
		const v = await make({ "Ideas/Deep Work/Plan.md": "p", "Top.md": "t" });
		expect(["ideas/New.md", "IDEAS/deep work/x/New.md", "New.md", "Other/ideas/New.md", "Ideas/Deep Work/New.md"].map((p) => inKnownFolder(v, p))).toEqual(["Ideas/New.md", "Ideas/Deep Work/x/New.md", "New.md", "Other/ideas/New.md", "Ideas/Deep Work/New.md"]);
	});

	it("a folder is found in any letters, and nothing but a folder", async () => {
		const v = await make({ "Ideas/Deep Work/Plan.md": "p", "Top.md": "t" });
		expect(["ideas", "IDEAS/deep work", "Ideas/Deep", "Deep Work", "Top.md", "ideas/deep work/plan.md"].map((p) => v.folderAt(p))).toEqual(["Ideas", "Ideas/Deep Work", null, null, null, null]);
	});

	const context = (vault: VaultAccess): ToolContext & { changes: ChangeRecord[] } => {
		const changes: ChangeRecord[] = [];
		return { vault, search: (q, limit) => keywordSearch(vault, q, limit), approve: async () => "approve", maxResultChars: 4000, configDir: ".obsidian", changes, recordChange: (c) => void changes.push({ id: changes.length + 1, time: 1, turn: 1, ...c } as ChangeRecord) };
	};
	const run = (name: string, args: Record<string, unknown>, ctx: ToolContext) => ALL_TOOLS.find((x) => x.name === name)!.execute(args, ctx);
	const paths = (v: VaultAccess) => v.listNotes().map((n) => n.path).sort();

	it.each([
		["to the top of the vault, with a note of its name elsewhere", "Plan.md", "Plan.md"],
		["to a folder", "Archive/", "Archive/Plan.md"],
		["to the vault itself", "/", "Plan.md"],
		["to a folder whose name was written in small letters", "work/Plan", "Work/Plan.md"],
		["to other letters of its own name", "Ideas/PLAN.md", "Ideas/PLAN.md"],
	])("a note can be moved %s, and that can be undone", async (_what, new_path, to) => {
		const v = await make({ "Ideas/Plan.md": "p", "Else/Plan.md": "e", "Work/Log.md": "l" });
		const ctx = context(v);
		await run("move_note", { path: "Ideas/Plan.md", new_path }, ctx);
		expect(paths(v)).toEqual(["Else/Plan.md", "Work/Log.md", to].sort());
		expect(await v.read(to)).toBe("p");
		await (await planRevert(ctx.changes[0], v)).apply();
		expect(paths(v)).toEqual(["Else/Plan.md", "Ideas/Plan.md", "Work/Log.md"]);
		expect(await v.read("Ideas/Plan.md")).toBe("p");
	});

	it("not onto another note, in whatever letters, nor to a path without a name", async () => {
		const v = await make({ "Ideas/Plan.md": "p", "Work/Log.md": "l" });
		const ctx = context(v);
		await expect(run("move_note", { path: "Ideas/Plan.md", new_path: "work/log" }, ctx)).rejects.toThrow('"Work/Log.md" already exists');
		await expect(run("create_note", { path: "work/LOG.md", content: "x" }, ctx)).rejects.toThrow('"Work/Log.md" already exists');
		for (const path of [".md", "Work/.md", "Work/"]) await expect(run("create_note", { path, content: "x" }, ctx), path).rejects.toThrow(/has no name for the note/);
		expect(() => normalizeNotePath("Work/")).toThrow(/has no name/);
		await run("create_note", { path: "work/New", content: "x" }, ctx);
		expect(paths(v)).toEqual(["Ideas/Plan.md", "Work/Log.md", "Work/New.md"]);
		expect(ctx.changes.map((c) => c.path)).toEqual(["Work/New.md"]);
	});

	it("a deleted note comes back though another one has its name", async () => {
		const v = await make({ "Ideas/Plan.md": "p", "Else/Plan.md": "e" });
		const ctx = context(v);
		await run("delete_file", { path: "Ideas/Plan.md" }, ctx);
		expect(paths(v)).toEqual(["Else/Plan.md"]);
		await (await planRevert(ctx.changes[0], v)).apply();
		expect(await v.read("Ideas/Plan.md")).toBe("p");
	});
});

describe("a folder that is excluded", () => {
	const SECRET = { "Private/Diary.md": "my secret [[Plan]]\n", "Private/scan.png": new ArrayBuffer(3) };

	it.each(["Private/Diary.md", "Private/Diary", "private/diary.md", "/Private/Diary.md", "./Private/Diary.md", "Private//Diary.md", "Private./Diary.md", "Private\\Diary.md"])("is closed for every operation on %s", async (path) => {
		const p = await real(["Private"], SECRET);
		const v = p.plugin.vault;
		await expect(v.read(path)).rejects.toThrow(/excluded/);
		await expect(v.modify(path, "x")).rejects.toThrow(/excluded/);
		await expect(v.create(path, "x")).rejects.toThrow(/excluded/);
		await expect(v.trash(path)).rejects.toThrow(/excluded/);
		await expect(v.rename(path, "Out.md")).rejects.toThrow(/excluded/);
		await expect(v.rename("Top.md", path)).rejects.toThrow(/excluded/);
		await expect(v.readBinary(path)).rejects.toThrow(/excluded/);
		await expect(v.createBinary(path, new ArrayBuffer(1))).rejects.toThrow(/excluded/);
		expect(v.exists(path)).toBe(false);
		expect(v.resolve(path)).toBeNull();
		expect(v.resolveFile(path)).toBeNull();
		expect(v.getMetadata(path).links).toEqual([]);
		expect(p.app.text("Private/Diary.md")).toBe(SECRET["Private/Diary.md"]);
		expect(p.app.trashed).toEqual([]);
	});

	it("is in no list, and named by no other note", async () => {
		const p = await real(["Private"], SECRET);
		const v = p.plugin.vault;
		expect(v.listNotes().map((n) => n.path).join()).not.toContain("Private");
		expect(v.listAttachments().map((n) => n.path)).toEqual(["img/photo.png"]);
		for (const name of ["Diary", "[[Diary]]", "diary"]) expect(v.resolve(name), name).toBeNull();
		expect(v.resolveFile("scan.png")).toBeNull();
		expect(v.getMetadata("Ideas/Plan.md").backlinks).toEqual(["Projects/Robot.md"]);
	});

	it("does not hide a note of the same name, and a link into it is known as one", async () => {
		const p = await real(["Private"], { ...SECRET, "Work/Old/Diary.md": "of the machine\n", "Work/scan.png": new ArrayBuffer(4), "Private/Log.md": "[[Top]]\n", "Shared.md": "[[Private/Diary]] and [[Diary]]\n" });
		const v = p.plugin.vault;
		for (const name of ["Diary", "[[Diary]]", "diary.md"]) expect(v.resolve(name), name).toBe("Work/Old/Diary.md");
		expect(v.resolveFile("scan.png")).toBe("Work/scan.png");
		expect([v.fileAt("Private/Diary.md"), v.fileAt("private/diary.md")]).toEqual([null, null]);
		expect([v.linkTarget("Private/Diary", "Shared.md"), v.leadsToHidden("Private/Diary", "Shared.md"), v.leadsToHidden("Top", "Shared.md"), v.leadsToHidden("Gone", "Shared.md")]).toEqual([null, true, false, false]);
		expect([v.linkedFromHidden("Top.md"), v.linkedFromHidden("Ideas/Plan.md"), v.linkedFromHidden("Projects/Robot.md")]).toEqual([true, true, false]);
		expect(v.getMetadata("Top.md").backlinks).toEqual([]);
	});

	it("no path goes up out of the vault or round the comparison", async () => {
		const v = (await real(["Private"], SECRET)).plugin.vault;
		for (const path of ["Ideas/../Private/Diary.md", "../x.md", "Ideas/.. /Private/Diary.md", "..\\x.md"]) {
			await expect(v.read(path), path).rejects.toThrow(/may not contain|excluded/);
			await expect(v.create(path, "x"), path).rejects.toThrow(/may not contain|excluded/);
			await expect(v.rename("Top.md", path), path).rejects.toThrow(/may not contain|excluded/);
		}
	});

	// Obsidian 1.14.4 and later give any file of the computer for such a path, also one of an excluded folder.
	it("nothing outside the vault is there: not the files of the computer, and not the vault's own by their full address", async () => {
		const p = await real(["Private"], SECRET);
		const v = p.plugin.vault;
		const here = "file:C:/Users/me/Vault";
		for (const [path, text] of [["Private/Diary.md", "my diary"], [".obsidian/plugins/x/data.json", "a key"], [".trash/Gone.md", "gone"], ["Top.md", "top"]]) p.app.outside.set(`${here}/${path}`, text);
		p.app.outside.set("file:C:/Users/me/.ssh/id_rsa", "another key");
		p.app.outside.set("file:C:/Users/me/x.png", "a picture");
		for (const file of p.app.outside.keys()) {
			// (That Obsidian would give it.)
			expect(p.app.vault.getFileByPath(file)?.path).toBe(file);
			for (const path of [file, `[[${file}]]`, ` ${file}`, `/${file}`, file.replace(/\.md$/, "")]) {
				expect([v.resolve(path), v.resolveFile(path), v.exists(path), v.fileAt(path), v.linkTarget(path, "Top.md"), v.getMetadata(path).tags.length], path).toEqual([null, null, false, null, null, 0]);
				await expect(v.read(path), path).rejects.toThrow(/not in this vault|not found/);
				await expect(v.readBinary(path), path).rejects.toThrow(/not in this vault|not found/);
				await expect(v.modify(path, "x"), path).rejects.toThrow(/not in this vault|not found/);
				await expect(v.trash(path), path).rejects.toThrow(/not in this vault|not found/);
				await expect(v.rename(path, "Mine.md"), path).rejects.toThrow(/not in this vault|not found/);
				await expect(p.plugin.readAttachmentText(path), path).rejects.toThrow(/not found|excluded/);
				expect(p.plugin.attachmentPreview(path), path).toBeNull();
			}
			await expect(v.create(file, "x")).rejects.toThrow("not in this vault");
			await expect(v.rename("Top.md", file)).rejects.toThrow("not in this vault");
			for (const [name, args] of [["read_note", { path: file }], ["read_file", { path: file }], ["find_in_note", { path: file, pattern: "." }], ["edit_note", { path: file, old_text: "a", new_text: "b" }], ["delete_file", { path: file }], ["create_note", { path: file, content: "x" }], ["move_note", { path: "Top.md", new_path: file }]] as const) {
				let answer = "";
				try {
					answer = await ALL_TOOLS.find((x) => x.name === name)!.execute({ ...args }, { vault: v, search: async () => [], approve: async () => "approve", maxResultChars: 4000, configDir: ".obsidian" });
				} catch (err) {
					answer = (err as Error).message;
				}
				expect(answer, `${name} ${file}`).not.toMatch(/my diary|a key|gone$|another key|^top/);
				expect(answer, `${name} ${file}`).toMatch(/not in this vault|No note|No file|not found|does not exist/i);
			}
		}
		expect(Array.from(p.app.outside.values())).toEqual(["my diary", "a key", "gone", "top", "another key", "a picture"]);
	});

	it("a command on an open file that is not in the vault does nothing and says so", async () => {
		const p = await real();
		p.app.outside.set("file:C:/other/Note.md", "of somebody else");
		const file = p.app.vault.getFileByPath("file:C:/other/Note.md")!;
		vi.spyOn(p.app.workspace, "getActiveFile").mockReturnValue(file);
		expect(p.plugin.vault.getActiveNotePath()).toBeNull();
		await p.plugin.reformatCurrentNote();
		expect(p.notices.at(-1)).toContain("not in your vault");
		expect(p.server.chats).toEqual([]);
	});

	it("a folder with a space in front of its name is excluded as well", async () => {
		const v = (await real([" Hidden", "Work"], { " Hidden/x.md": "x", " Work/y.md": "y", "Top.md": "t" })).plugin.vault;
		expect(v.listNotes().map((n) => n.path).filter((p) => /hidden|work/i.test(p))).toEqual([]);
	});

	it("whether a file is at a path is found out without a list of all files: it is asked for hundreds of links in a row", async () => {
		const p = await real();
		const list = vi.spyOn(p.app.vault, "getFiles");
		for (let i = 0; i < 300; i++) expect(p.plugin.vault.fileAt(`ideas/None ${i}.md`)).toBeNull();
		expect(p.plugin.vault.fileAt("ideas/plan.md")).toBe("Ideas/Plan.md");
		expect(list).not.toHaveBeenCalled();
	});

	it("is not 'the open note', and what is selected there stays there", async () => {
		const p = await real(["Private"], SECRET);
		p.app.open("Private/Diary.md", "secret");
		expect(p.plugin.vault.getActiveNotePath()).toBeNull();
		expect(p.plugin.vault.getSelection()).toBeNull();
		p.app.open("Top.md", "alone");
		expect(p.plugin.vault.getActiveNotePath()).toBe("Top.md");
		expect(p.plugin.vault.getSelection()).toBe("alone");
		p.app.open("Top.md");
		expect(p.plugin.vault.getSelection()).toBeNull();
	});

	it("Obsidian's own folder is closed without being in the list", async () => {
		const v = (await real()).plugin.vault;
		for (const path of [".obsidian/app.json", "./.obsidian/app.json", ".obsidian./x.md", ".Obsidian/x.md"]) {
			await expect(v.create(path, "x"), path).rejects.toThrow(/off limits/);
			await expect(v.readBinary(path), path).rejects.toThrow(/off limits/);
			await expect(v.rename("Top.md", path), path).rejects.toThrow(/off limits/);
		}
	});
});

describe("links to a note", () => {
	it("are looked up again a moment after they changed", async () => {
		const p = await real();
		expect(p.plugin.vault.getMetadata("Top.md").backlinks).toEqual([]);
		p.app.edit("Ideas/Plan.md", "now to [[Top]]\n");
		await settle(1100);
		expect(p.plugin.vault.getMetadata("Top.md").backlinks).toEqual(["Ideas/Plan.md"]);
	});
});
