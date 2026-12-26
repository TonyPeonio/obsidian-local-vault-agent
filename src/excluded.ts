import { withoutAtEnd } from "./note-lines";

/**
 * Which paths are off limits: the folders excluded in the settings, and how a path is written.
 * On its own (it needs only how a text is read): the tools and the settings both need it. Pure.
 */

/**
 * A file that is not in the vault. Since 1.14.4 Obsidian opens any file of the computer under "file:C:/…",
 * and gives it to whoever asks for that path as it gives a note: a note of an excluded folder as well, and
 * the files in .obsidian. No folder of a vault can have such a name where Obsidian made it.
 */
export function isOutside(path: string): boolean {
	return /^[\s/]*file:/i.test(path);
}

/** Whether a path or an entry of the settings lies in one of the folders (or is one of them, or one of the notes) in `excluded`. What is outside the vault always is. */
export function isExcluded(path: string, excluded: string[]): boolean {
	if (isOutside(path)) return true;
	const p = compared(path);
	return excluded.some((entry) => {
		const e = compared(entry);
		return e !== "" && (p === e || p.startsWith(`${e}/`));
	});
}

/** Something in a path that can be written in another way as well: a letter with an accent, a "\\", an empty or "." step, a name that begins with a space or ends in one or in a dot. */
const VARIES = /[^ -~]|\\|(?:^|\/)[/ ]|\/$|[. ](?:\/|$)/;

/**
 * The one form in which paths are compared, however they were written: a folder name pasted from macOS
 * can have its accents as signs of their own or a space that does not break, and Obsidian has neither.
 */
function compared(path: string): string {
	if (!VARIES.test(path)) return path.toLowerCase();
	// (A space in front, by which some keep a folder at the top, is not seen in the settings.)
	return folderKey(path.normalize("NFC").replace(/[\u00a0\u202f]/g, " "))
		.replace(/(^|\/) +/g, "$1")
		.toLowerCase();
}

/**
 * The test the vault guard makes before every read and write (`ObsidianVault.guard`), for a
 * normalised vault path and the predicate the vault was given: the path is excluded, or, written
 * without its ".md", the note it names is ("Private/Diary" for Private/Diary.md). A path that ends in
 * a slash is a folder: with only the note Daily.md excluded, "Daily/" is not.
 */
export function refusedByExclusion(path: string, excluded: (path: string) => boolean): boolean {
	return excluded(path) || (!/\.md$|\/$/i.test(path) && (excluded(`${path}.md`) || excluded(`${folderKey(path)}.md`)));
}

/**
 * The folder a written path leads to on disk, for comparing it with one that is off limits: without
 * "." steps, and without the dots and spaces at the end of a name, which Windows drops ("./Private/x"
 * and "Private./x" are both in Private).
 */
export function folderKey(path: string): string {
	return path
		.replace(/\\/g, "/")
		.split("/")
		.map((s) => withoutAtEnd(s, ". "))
		.filter(Boolean)
		.join("/");
}

/**
 * Whether a command of the plugin may act on this note: send its text or its name to the model, or
 * edit it. Not when it is in an excluded folder; the command then does nothing and says so. The
 * agent's tools are held to this by the vault guard; the commands read the open note and the
 * editor's selection from Obsidian directly, so they ask here, and the test is the guard's own.
 */
export function commandAllowedOn(path: string, excludedFolders: string[]): boolean {
	return !refusedByExclusion(path, (p) => isExcluded(p, excludedFolders));
}
