import type { SuggestItem } from "./composer-suggest";
import { matchFolders } from "./folder-scope";
import { t } from "./i18n";
import { matchNotes } from "./mentions";
import type { NoteInfo } from "./types";

/** What the list under `@` offers: notes to attach, and folders to limit the question to. The key is what stands in the link. */

/** Rows the list has room for. */
const ROWS = 8;

export function mentionItems(query: string, notes: NoteInfo[]): SuggestItem[] {
	const found = matchNotes(query, notes, ROWS);
	const folders = matchFolders(query, notes);
	const note = (n: NoteInfo): SuggestItem => ({ key: n.path.replace(/\.md$/i, ""), title: n.basename, detail: n.folder || "/" });
	const folder = (path: string): SuggestItem => {
		const cut = path.lastIndexOf("/");
		return { key: `${path}/`, title: `${path.slice(cut + 1)}/`, detail: cut < 0 ? t("picker.folder") : t("picker.folder.in", { parent: path.slice(0, cut) }) };
	};
	// A folder comes after the notes that have the name typed, and before the notes that only lie in it.
	const typed = query.trim().toLowerCase();
	const named = found.filter((n) => n.basename.toLowerCase().includes(typed));
	const others = found.filter((n) => !named.includes(n));
	return [...named.slice(0, ROWS - folders.length).map(note), ...folders.map(folder), ...others.map(note)].slice(0, ROWS);
}
