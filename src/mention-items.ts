import type { SuggestItem } from "./composer-suggest";
import { matchFolders } from "./folder-scope";
import { t } from "./i18n";
import { matchNotes } from "./mentions";
import { hasReadableText } from "./readable";
import type { FileInfo, NoteInfo } from "./types";

/**
 * What the list under `@` offers: notes to attach, folders to limit the question to, and PDFs and text
 * files to attach. The key is what stands in the link.
 */

/** Rows the list has room for, and what folders and files get of it each: always two, up to three. */
const ROWS = 8;
const FEW = 2;
const MOST = 3;

export function mentionItems(query: string, notes: NoteInfo[], files: () => FileInfo[] = () => []): SuggestItem[] {
	const typed = query.trim().toLowerCase();
	const found = matchNotes(query, notes, ROWS);
	const named = found.filter((n) => n.basename.toLowerCase().includes(typed));
	const others = found.filter((n) => !named.includes(n));
	const free = Math.max(0, ROWS - named.length);
	const folders = matchFolders(query, notes, Math.min(MOST, Math.max(FEW, free)));
	const readable = typed ? matchFiles(query, files()).slice(0, Math.min(MOST, Math.max(FEW, free - folders.length))) : [];
	// Folders and files come after the notes that have the name typed, and before the notes that only lie in such a folder.
	return [
		...named.slice(0, ROWS - folders.length - readable.length).map((n) => ({ key: n.path.replace(/\.md$/i, ""), title: n.basename, detail: n.folder || "/" })),
		...folders.map((path) => {
			const cut = path.lastIndexOf("/");
			return { key: `${path}/`, title: `${path.slice(cut + 1)}/`, detail: cut < 0 ? t("picker.folder") : t("picker.folder.in", { parent: path.slice(0, cut) }) };
		}),
		...readable.map((f) => ({ key: f.path, title: f.basename, detail: f.folder || "/" })),
		...others.map((n) => ({ key: n.path.replace(/\.md$/i, ""), title: n.basename, detail: n.folder || "/" })),
	].slice(0, ROWS);
}

/** The PDFs and text files whose name has what was typed, or whose path has it when a slash was typed. A link cannot hold every name. */
function matchFiles(query: string, files: FileInfo[]): NoteInfo[] {
	const typed = query.trim().toLowerCase();
	const readable = files.filter((f) => hasReadableText(f.path) && !/[[\]|#]/.test(f.path)).map((f) => ({ ...f, basename: `${f.basename}.${f.extension}` }));
	return matchNotes(query, readable, ROWS).filter((f) => typed.includes("/") || f.basename.toLowerCase().includes(typed));
}
