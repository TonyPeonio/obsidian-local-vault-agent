import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Menu, Modal, Notice, TFile, TFolder } from "obsidian";
import type { Plugin } from "obsidian";
import { t } from "../src/i18n";
import LocalVaultAgentPlugin from "../src/main";
import { addEntries, editorMenuEntries, fileMenuEntries, isNotePath, registerMenus, type MenuActions } from "../src/menus";
import { bare } from "./fakes";

/**
 * The right-click menus, against the stand-in for Obsidian the tests use: what is registered, what
 * a note, a folder, another file and a selection get, that the file that was clicked is the one
 * acted on, and what the menu looks like where there are no submenus.
 */

/** The stand-in's menu: it keeps its items, and an item its title, its submenu and its click. */
interface FakeItem {
	title: string;
	icon: string;
	submenu: FakeMenu | null;
	click(): void;
}
interface FakeMenu {
	items: FakeItem[];
}
const FakeMenuClass = Menu as unknown as { new (): FakeMenu; submenus: boolean };

const NAME = "Local Vault Agent";

const noteFile = (path: string) => Object.assign(new TFile(), { path, extension: path.split(".").pop() ?? "" });
const folderFile = (path: string) => Object.assign(new TFolder(), { path });

function recorder() {
	const calls: [string, ...unknown[]][] = [];
	const actions: MenuActions = {
		ask: (path) => void calls.push(["ask", path]),
		check: (path) => void calls.push(["check", path]),
		summarize: (path) => void calls.push(["summarize", path]),
		checkFolder: (path) => void calls.push(["checkFolder", path]),
		askSelection: (selection, path) => void calls.push(["askSelection", selection, path]),
		editSelection: (selection, path) => void calls.push(["editSelection", selection, path]),
	};
	return { calls, actions };
}

/** A plugin that keeps what was registered on it, and fires the two menu events as Obsidian would. */
function host(submenus = true) {
	const { calls, actions } = recorder();
	const handlers = new Map<string, (...args: unknown[]) => unknown>();
	const registered: unknown[] = [];
	const plugin = {
		app: {
			workspace: {
				on: (name: string, cb: (...args: unknown[]) => unknown) => {
					handlers.set(name, cb);
					return { event: name };
				},
			},
		},
		registerEvent: (ref: unknown) => void registered.push(ref),
	} as unknown as Pick<Plugin, "app" | "registerEvent">;
	registerMenus(plugin, NAME, actions, submenus);
	const fileMenu = (file: unknown): FakeMenu => {
		const menu = new FakeMenuClass();
		handlers.get("file-menu")?.(menu, file, "file-explorer-context-menu");
		return menu;
	};
	const editorMenu = (selection: string, path: string | null): FakeMenu => {
		const menu = new FakeMenuClass();
		handlers.get("editor-menu")?.(menu, { getSelection: () => selection }, { file: path === null ? null : { path } });
		return menu;
	};
	return { calls, handlers, registered, fileMenu, editorMenu };
}

const titles = (menu: FakeMenu) => menu.items.map((i) => i.title);

describe("the right-click menus", () => {
	beforeEach(() => {
		FakeMenuClass.submenus = true;
	});
	afterEach(() => {
		FakeMenuClass.submenus = true;
	});

	it("are two events, both registered on the plugin so they go when it is unloaded", () => {
		const h = host();
		expect(Array.from(h.handlers.keys())).toEqual(["file-menu", "editor-menu"]);
		expect(h.registered).toEqual([{ event: "file-menu" }, { event: "editor-menu" }]);
	});

	it("a note gets one line: a submenu with ask, check and summarize", () => {
		const h = host();
		const menu = h.fileMenu(noteFile("Courses/ML/Lecture 1.md"));
		expect(titles(menu)).toEqual([NAME]);
		expect(menu.items[0]!.icon).toBe("bot");
		expect(titles(menu.items[0]!.submenu!)).toEqual(["Ask about this note", "Check this note", "Summarize this note"]);
		// The line that opens the submenu does nothing by itself.
		menu.items[0]!.click();
		expect(h.calls).toEqual([]);
	});

	it("each entry acts on the note that was right-clicked", () => {
		const h = host();
		const sub = h.fileMenu(noteFile("Courses/ML/Lecture 1.md")).items[0]!.submenu!;
		for (const item of sub.items) item.click();
		expect(h.calls).toEqual([
			["ask", "Courses/ML/Lecture 1.md"],
			["check", "Courses/ML/Lecture 1.md"],
			["summarize", "Courses/ML/Lecture 1.md"],
		]);
		// Another note, another target: nothing is remembered from the menu before.
		h.fileMenu(noteFile("Other/B.md")).items[0]!.submenu!.items[1]!.click();
		expect(h.calls[3]).toEqual(["check", "Other/B.md"]);
	});

	it("a folder gets one entry in the menu itself, named after the plugin", () => {
		const h = host();
		const menu = h.fileMenu(folderFile("Courses/ML"));
		expect(titles(menu)).toEqual(["Local Vault Agent: Check this folder"]);
		expect(menu.items[0]!.submenu).toBeNull();
		menu.items[0]!.click();
		expect(h.calls).toEqual([["checkFolder", "Courses/ML"]]);
	});

	it("a file that is not a note gets nothing", () => {
		const h = host();
		for (const path of ["Slides/Deck.pdf", "Pictures/Board.png", "Boards/Plan.canvas"]) expect(titles(h.fileMenu(noteFile(path))), path).toEqual([]);
		expect(titles(h.fileMenu(noteFile("Notes/SHOUTING.MD")))).toEqual([NAME]);
		expect(h.calls).toEqual([]);
	});

	it("a selection in the editor gets a submenu with ask and edit, which are handed the selection and its note", () => {
		const h = host();
		const menu = h.editorMenu("the selected words", "Courses/ML/Lecture 1.md");
		expect(titles(menu)).toEqual([NAME]);
		expect(titles(menu.items[0]!.submenu!)).toEqual(["Ask about the selection", "Edit the selection with an instruction"]);
		for (const item of menu.items[0]!.submenu!.items) item.click();
		expect(h.calls).toEqual([
			["askSelection", "the selected words", "Courses/ML/Lecture 1.md"],
			["editSelection", "the selected words", "Courses/ML/Lecture 1.md"],
		]);
	});

	it("without a selection the editor's menu gets nothing", () => {
		const h = host();
		expect(titles(h.editorMenu("", "A.md"))).toEqual([]);
		expect(titles(h.editorMenu("  \n ", "A.md"))).toEqual([]);
		// An editor that shows no file (a new, unsaved view) offers to ask about the selection, which
		// only quotes it; the path is then not known. Editing needs a note, so it is not offered there.
		const menu = h.editorMenu("words", null);
		expect(titles(menu)).toEqual(["Local Vault Agent: Ask about the selection"]);
		menu.items[0]!.click();
		expect(h.calls).toEqual([["askSelection", "words", undefined]]);
	});

	it("an editor whose file is not a note (a card on a canvas) is offered no edit of the selection", () => {
		const h = host();
		for (const path of ["Boards/Plan.canvas", "Slides/Deck.pdf", "Notes/no-extension"]) {
			const menu = h.editorMenu("words on a card", path);
			expect(titles(menu), path).toEqual(["Local Vault Agent: Ask about the selection"]);
			expect(menu.items[0]!.submenu, path).toBeNull();
		}
		expect(h.calls).toEqual([]);
		// A note is a note whatever the case of its extension.
		expect(titles(h.editorMenu("words", "Notes/SHOUTING.MD").items[0]!.submenu!)).toEqual(["Ask about the selection", "Edit the selection with an instruction"]);
		const { actions } = recorder();
		expect(editorMenuEntries("x", "Boards/Plan.canvas", actions).map((e) => e.title)).toEqual([t("menu.askSelection")]);
		expect(editorMenuEntries("x", undefined, actions).map((e) => e.title)).toEqual([t("menu.askSelection")]);
		expect(isNotePath("A.md")).toBe(true);
		expect(isNotePath("Boards/Plan.canvas")).toBe(false);
		expect(isNotePath(undefined)).toBe(false);
	});

	it("where menu items have no submenu the entries go into the menu itself, each named after the plugin, and none is a dead line", () => {
		FakeMenuClass.submenus = false;
		const h = host();
		const menu = h.fileMenu(noteFile("A.md"));
		expect(titles(menu)).toEqual(["Local Vault Agent: Ask about this note", "Local Vault Agent: Check this note", "Local Vault Agent: Summarize this note"]);
		expect(menu.items.every((i) => i.submenu === null && i.icon === "bot")).toBe(true);
		for (const item of menu.items) item.click();
		expect(h.calls.map((c) => c[0])).toEqual(["ask", "check", "summarize"]);
		expect(titles(h.editorMenu("words", "A.md"))).toEqual(["Local Vault Agent: Ask about the selection", "Local Vault Agent: Edit the selection with an instruction"]);
		expect(titles(h.fileMenu(folderFile("Courses")))).toEqual(["Local Vault Agent: Check this folder"]);
	});

	it("the same when the plugin says not to use submenus (a phone)", () => {
		const h = host(false);
		const menu = h.fileMenu(noteFile("A.md"));
		expect(titles(menu)).toEqual(["Local Vault Agent: Ask about this note", "Local Vault Agent: Check this note", "Local Vault Agent: Summarize this note"]);
		expect(menu.items.every((i) => i.submenu === null)).toBe(true);
		menu.items[1]!.click();
		expect(h.calls).toEqual([["check", "A.md"]]);
	});

	it("nothing is added for an empty list, and the titles are the ones the translations hold", () => {
		const menu = new FakeMenuClass();
		addEntries(menu as unknown as Menu, NAME, [], true);
		expect(menu.items).toEqual([]);
		const { actions } = recorder();
		expect(fileMenuEntries(noteFile("A.md") as never, actions).map((e) => e.title)).toEqual([t("menu.ask"), t("menu.check"), t("menu.summarize")]);
		expect(fileMenuEntries(folderFile("F") as never, actions).map((e) => e.title)).toEqual([t("menu.checkFolder")]);
		expect(editorMenuEntries("x", "A.md", actions).map((e) => e.title)).toEqual([t("menu.askSelection"), t("menu.editSelection")]);
	});
});

const shown = (Notice as unknown as { shown: string[] }).shown;
const opened = (Modal as unknown as { opened: unknown[] }).opened;

/** The plugin's methods the entries call, on a stand-in with one note open and a chat that records what it is given. */
function standIn(active: string, editorSelection = "") {
	const sent: string[] = [];
	const prefilled: string[] = [];
	/** Whether each prefill asked for what is being typed in the message box to be kept. */
	const kept: boolean[] = [];
	const view = {
		send: async (m: string) => void sent.push(m),
		prefill: (m: string, keepDraft = false) => {
			prefilled.push(m);
			kept.push(keepDraft);
		},
	};
	const file = (path: string) => ({ path, extension: "md" });
	const p = bare(LocalVaultAgentPlugin, {
		app: { workspace: { getActiveFile: () => file(active) } },
		settings: { excludedFolders: ["Private"] },
		vault: { resolve: (path: string) => (path.startsWith("Private/") ? null : path) },
		activateView: async () => view,
		activeEditorView: () => ({ file: file(active), editor: { getSelection: () => editorSelection } }),
	});
	return { p, sent, prefilled, kept };
}

describe("what the entries do, through the plugin", () => {
	const OPEN = "Notes/Open.md";
	const CLICKED = "Courses/ML/Lecture 1.md";

	beforeEach(() => {
		shown.length = 0;
		opened.length = 0;
	});

	it("Summarize this note asks for a summary of the note that was clicked, not of the open one", async () => {
		const x = standIn(OPEN);
		await x.p.summarizeNote(CLICKED);
		expect(x.sent).toHaveLength(1);
		expect(x.sent[0]).toContain(CLICKED);
		expect(x.sent[0]).not.toContain(OPEN);
		// The command for the open note still means the open note.
		await x.p.summarizeCurrentNote();
		expect(x.sent[1]).toContain(OPEN);
	});

	it("Ask about this note opens the chat with that note attached", async () => {
		const x = standIn(OPEN);
		await x.p.askAboutNote(CLICKED);
		expect(x.prefilled).toEqual(["About [[Courses/ML/Lecture 1]]: "]);
	});

	it("Ask about this note and Ask about the selection keep a message that is half typed in the chat", async () => {
		const x = standIn(OPEN);
		await x.p.askAboutNote(CLICKED);
		await x.p.askAboutSelection("the selected words", CLICKED);
		// Nothing selected: nothing to add, and nothing of the draft to throw away.
		await x.p.askAboutSelection("", CLICKED);
		expect(x.prefilled).toEqual(["About [[Courses/ML/Lecture 1]]: ", 'About this selected text from "Courses/ML/Lecture 1.md":\n"""\nthe selected words\n"""\n\n', ""]);
		expect(x.kept).toEqual([true, true, true]);
	});

	it("Edit the selection is not started on a file that is not a note, whatever called it", async () => {
		const x = standIn(OPEN, "something");
		await x.p.editSelection(null, { selection: "words on a card", path: "Boards/Plan.canvas" });
		expect(opened).toHaveLength(0);
		expect(x.sent).toEqual([]);
		expect(shown).toEqual(["Select some text in a note first."]);
	});

	it("Edit the selection uses the selection and the note of the editor that was clicked in", async () => {
		const x = standIn(OPEN, "the open note's own selection");
		const running = x.p.editSelection(null, { selection: "CLICKED words", path: CLICKED });
		await Promise.resolve();
		expect(opened).toHaveLength(1);
		(opened[0] as { resolve(s: string): void }).resolve("make it shorter");
		await running;
		expect(x.sent).toHaveLength(1);
		expect(x.sent[0]).toContain("CLICKED words");
		expect(x.sent[0]).toContain(CLICKED);
		expect(x.sent[0]).not.toContain("the open note's own selection");
		expect(x.sent[0]).not.toContain(OPEN);
	});

	it("Edit the selection without a note behind the editor, or with nothing selected, says to select text first", async () => {
		const x = standIn(OPEN, "something");
		await x.p.editSelection(null, { selection: "words", path: undefined });
		await x.p.editSelection(null, { selection: "  ", path: CLICKED });
		expect(opened).toHaveLength(0);
		expect(x.sent).toEqual([]);
		expect(shown).toEqual(["Select some text in a note first.", "Select some text in a note first."]);
	});

	it("on a note in an excluded folder every entry does nothing and says why", async () => {
		const x = standIn(OPEN, "something");
		const PRIVATE = "Private/Diary.md";
		await x.p.summarizeNote(PRIVATE);
		await x.p.askAboutNote(PRIVATE);
		await x.p.checkNote(null, PRIVATE);
		await x.p.editSelection(null, { selection: "CANARY", path: PRIVATE });
		await x.p.askAboutSelection("CANARY", PRIVATE);
		await x.p.checkFolder("Private");
		expect(x.sent).toEqual([]);
		expect(x.prefilled).toEqual([]);
		expect(opened).toHaveLength(0);
		expect(shown).toEqual([...Array.from({ length: 5 }, () => t("notice.excludedNote")), t("notice.excludedFolder")]);
	});
});
