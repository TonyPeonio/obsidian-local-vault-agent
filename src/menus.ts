import { TFile, TFolder, type Editor, type Menu, type MenuItem, type Plugin, type TAbstractFile } from "obsidian";
import { t } from "./i18n";

/**
 * The plugin's entries in Obsidian's right-click menus. On a note (the file explorer, and the
 * other places Obsidian shows a file's menu): ask about it, check it, summarize it. On a folder:
 * check it. In the editor with text selected: ask about the selection, or edit it with an
 * instruction. Nothing else is added, and nothing at all on other files or without a selection.
 *
 * The file that was right-clicked is the one acted on, not the note that happens to be open.
 *
 * Several entries go into one submenu named after the plugin, so a menu gains one line. Submenus
 * are not part of Obsidian's documented API (`setSubmenu` is missing from its type definitions),
 * so it is asked for at run time: where it is not there, or the caller says not to use it, the
 * entries are added to the menu itself, each prefixed with the plugin's name. A single entry is
 * always added that way: a submenu holding one line is one click more for nothing.
 */

/** What the entries do; the plugin supplies these, the tests record them. */
export interface MenuActions {
	ask(path: string): void;
	check(path: string): void;
	summarize(path: string): void;
	checkFolder(path: string): void;
	askSelection(selection: string, path: string | undefined): void;
	/** `editor`: the one that was clicked in, which knows where the selected text stands. */
	editSelection(selection: string, path: string | undefined, editor?: Editor): void;
}

export interface MenuEntry {
	title: string;
	run: () => void;
}

/** The plugin's icon, as on its ribbon button: it marks the submenu, or each entry where there is none. */
const ICON = "bot";

/** The entries for a file or folder: three for a note, one for a folder, none for anything else. */
export function fileMenuEntries(file: TAbstractFile, actions: MenuActions): MenuEntry[] {
	if (file instanceof TFolder) return [{ title: t("menu.checkFolder"), run: () => actions.checkFolder(file.path) }];
	if (!(file instanceof TFile) || file.extension.toLowerCase() !== "md") return [];
	return [
		{ title: t("menu.ask"), run: () => actions.ask(file.path) },
		{ title: t("menu.check"), run: () => actions.check(file.path) },
		{ title: t("menu.summarize"), run: () => actions.summarize(file.path) },
	];
}

/** Whether a path is a markdown note's: the only kind of file the agent edits. */
export function isNotePath(path: string | undefined): path is string {
	return path !== undefined && /\.md$/i.test(path);
}

/**
 * The entries for the editor when text is selected, none otherwise. `path` is the file the editor
 * shows. Asking about the selection only quotes it, so it is offered in any editor; editing it
 * sends the model to that file, so it is offered only where the file is a note: not in an editor
 * that shows no file, and not in one that belongs to another kind of file (a card on a canvas).
 */
export function editorMenuEntries(selection: string, path: string | undefined, actions: MenuActions, editor?: Editor): MenuEntry[] {
	if (!selection.trim()) return [];
	const ask: MenuEntry = { title: t("menu.askSelection"), run: () => actions.askSelection(selection, path) };
	if (!isNotePath(path)) return [ask];
	return [ask, { title: t("menu.editSelection"), run: () => actions.editSelection(selection, path, editor) }];
}

/** The item's submenu, or null where this Obsidian has none. */
function submenuOf(item: MenuItem): Menu | null {
	const make = (item as MenuItem & { setSubmenu?: () => Menu }).setSubmenu;
	return typeof make === "function" ? make.call(item) : null;
}

/**
 * Puts `entries` into `menu`: as a submenu called `name` when there are several and submenus can
 * be used, otherwise as items of the menu itself called "`name`: title".
 */
export function addEntries(menu: Menu, name: string, entries: MenuEntry[], submenus: boolean): void {
	const flat = (item: MenuItem, entry: MenuEntry) => item.setTitle(`${name}: ${entry.title}`).setIcon(ICON).onClick(entry.run);
	let rest = entries;
	if (submenus && entries.length > 1) {
		menu.addItem((item) => {
			const sub = submenuOf(item);
			if (!sub) {
				// No submenus here after all: the item that was to open one becomes the first entry.
				flat(item, entries[0]);
				rest = entries.slice(1);
				return;
			}
			item.setTitle(name).setIcon(ICON);
			for (const entry of entries) sub.addItem((subItem) => subItem.setTitle(entry.title).onClick(entry.run));
			rest = [];
		});
	}
	for (const entry of rest) menu.addItem((item) => flat(item, entry));
}

/**
 * Registers both menus on the plugin, so they go when the plugin is unloaded. `name` is the
 * plugin's name as the menu shows it; `submenus` false keeps every entry in the menu itself.
 */
export function registerMenus(plugin: Pick<Plugin, "app" | "registerEvent">, name: string, actions: MenuActions, submenus: boolean): void {
	plugin.registerEvent(plugin.app.workspace.on("file-menu", (menu, file) => addEntries(menu, name, fileMenuEntries(file, actions), submenus)));
	plugin.registerEvent(
		plugin.app.workspace.on("editor-menu", (menu, editor, info) => addEntries(menu, name, editorMenuEntries(editor.getSelection(), info.file?.path, actions, editor), submenus)),
	);
}
