import type { NoteInfo, VaultAccess } from "./types";

/**
 * "What price did we agree in [[Clients/B/]]?": a question limited to a folder. A link that ends in a
 * slash names the folder; for that one message the plugin's own search and the tools that search look
 * nowhere else. Pure: which folders there are, the vault says.
 */

// (Double brackets with a space behind them are a test of a shell, `[[ $dir != */ ]]`.)
const LINK = "\\[\\[(?!\\s)([^\\]|\\n]{0,500}/)\\s*(?:\\|[^\\]\\n]{0,500})?\\]\\]";
const tidy = (folder: string) => folder.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "").trim();

export interface FolderMentions {
	/** The folders named, as the vault writes them, each once. */
	folders: string[];
	/** What is named and is no folder the agent may look into. */
	missing: string[];
}

/** The words before a folder something is to go to: "Move the notes about Ana to", "Create a note in". It is not where to look. */
const PUTS_INTO =
	/\b(?:to|into|onto)\s+(?:(?:the|my|a|new)\s+){0,2}(?:folders?\s+)?$|\b(?:file|archive|put|place|cop(?:y|ies)|sav(?:e|es|ing)|store|creat(?:e|es|ing)|mak(?:e|es|ing)|writ(?:e|es|ing)|draft|start|add|generate|compile|collect|gather|export|new\s+notes?)\b.*\b(?:in|inside|under|within)\s+(?:(?:the|my|a|new)\s+){0,2}(?:folders?\s+)?$/is;
/** "… the links in", "everything in": what is changed lies there already. */
const LIES_IN = /\b(?:\w+s|everything|all|is|are)\s+(?:in|inside|under|within)\s+(?:(?:the|my)\s+){0,2}(?:folders?\s+)?$/i;
const LINKS_BEFORE = new RegExp(`(?:${LINK}\\s*(?:,|and|or|&|/)*\\s*)+$`);

/** `change`: the message asks for a change, so a folder can be where something is to go. That folder may be new, and nothing is looked for in it alone. */
export function folderMentions(text: string, vault: Pick<VaultAccess, "folderAt">, change = false): FolderMentions {
	const folders = new Set<string>();
	const missing = new Set<string>();
	for (const m of text.matchAll(new RegExp(LINK, "g"))) {
		const wanted = tidy(m[1]);
		// "[[/]]" is the whole vault, which is where every question looks.
		if (!wanted) continue;
		const folder = vault.folderAt(wanted);
		const before = change ? text.slice(0, m.index).split(/[.?!;](?=\s)|\n/).pop()!.replace(LINKS_BEFORE, "") : "";
		if (PUTS_INTO.test(before) && !(folder && LIES_IN.test(before))) continue;
		if (folder) folders.add(folder);
		else missing.add(wanted);
	}
	return { folders: Array.from(folders), missing: Array.from(missing) };
}

/** Whether a note lies in one of these folders, at any depth. */
export function inFolders(folders: readonly string[]): (path: string) => boolean {
	const starts = folders.map((f) => `${f.toLowerCase()}/`);
	return (path) => starts.some((s) => path.toLowerCase().startsWith(s));
}

/** "Clients/B/", or "Clients/A/ and Clients/B/". */
export function folderNames(folders: readonly string[]): string {
	return folders.map((f) => `${f}/`).join(" and ");
}

/** What the model is told next to a question that is limited to folders. */
export function folderSentence(folders: readonly string[]): string {
	return `This question is about the folder${folders.length === 1 ? "" : "s"} ${folderNames(folders)} only: for it, search_passages, search_notes and grep_vault look nowhere else.`;
}

const PLACE = new RegExp(`\\s*\\b(?:only\\s+)?(?:in|inside|within|from|under)\\s+(?:(?:the|my)\\s+)?(?:folders?\\s+)?${LINK}(?:\\s*(?:,|and|or|&)\\s*${LINK})*(?:\\s+folders?\\b)?`, "gi");
const AT_START = new RegExp(`^\\s*(?:${LINK}\\s*)+[:,–—-]?\\s*`);
const AT_END = new RegExp(`(\\S+)(?:\\s*${LINK})+\\s*$`);
/** After one of these the folder belongs to the sentence: "What do I know about [[Clients/B/]]". */
const LEADS_ON = /^(?:about|of|on|for|with|without|to|at|by|is|are|was|were|does|do|did|and|or|than|like|the|my)$/i;

/**
 * The words to search for: without the folder where it only says where to look ("… in [[Clients/B/]]?"),
 * since every note in it would match its name, and with the folder's own name where the question is about
 * it ("What do I know about [[Clients/B/]]?").
 */
export function withoutFolders(question: string): string {
	return question
		.replace(PLACE, "")
		.replace(AT_START, "")
		.replace(AT_END, (all, before: string) => (LEADS_ON.test(before) ? all : before))
		.replace(new RegExp(LINK, "g"), (_, folder: string) => tidy(folder).split("/").pop() ?? "")
		.replace(/[ \t]+/g, " ")
		.replace(/ (?=[?.!,])/g, "")
		.trim();
}

/**
 * Links to folders as plain text. Obsidian has no such link: a click on it in an answer or a note would
 * make a new note, and it would count as a link to a note that does not exist.
 */
export function folderLinksAsText(text: string, isFolder: (path: string) => boolean = () => true): string {
	return text.replace(new RegExp(LINK, "g"), (link, folder: string) => (tidy(folder) && isFolder(tidy(folder)) ? `${tidy(folder)}/` : link));
}

/** Folders for the `@` list, best first: those whose own name begins with what was typed, then those that have it in their name or, with a slash typed, in their path. */
export function matchFolders(query: string, notes: readonly NoteInfo[], limit = 3): string[] {
	const q = query.trim().toLowerCase();
	if (!q) return [];
	const all = new Set<string>();
	for (const n of notes) for (let f = n.folder; f && !all.has(f); f = f.includes("/") ? f.slice(0, f.lastIndexOf("/")) : "") all.add(f);
	const score = (folder: string): number => {
		const path = `${folder.toLowerCase()}/`;
		const name = path.slice(path.lastIndexOf("/", path.length - 2) + 1, -1);
		if (name === q || path === q) return 4;
		if (name.startsWith(q)) return 3;
		if (name.split(/[\s_-]+/).some((w) => w.startsWith(q)) || (q.includes("/") && path.startsWith(q))) return 2;
		return name.includes(q) || (q.includes("/") && path.includes(q)) ? 1 : 0;
	};
	return Array.from(all, (folder) => ({ folder, score: score(folder) }))
		// (A link cannot hold these.)
		.filter((x) => x.score > 0 && !/[[\]|]/.test(x.folder))
		.sort((a, b) => b.score - a.score || a.folder.split("/").length - b.folder.split("/").length || a.folder.localeCompare(b.folder))
		.slice(0, limit)
		.map((x) => x.folder);
}
