import type { NoteInfo } from "./types";

/**
 * The first questions the empty chat offers, made from the user's own vault: the subject most of
 * their notes link to, the note they last worked on, their open tasks. "What have I written about
 * …?" left it to a new user to think of something; a name they know is one click. No model is
 * involved and nothing is read: names, dates and link counts come from Obsidian's own cache. Pure.
 */

export interface Starter {
	kind: "topic" | "recent" | "tasks";
	/** The note the question is about; "" for the tasks. */
	name: string;
	path: string;
}

export interface StarterInput {
	/** Notes of the vault, without those in excluded folders. */
	notes: NoteInfo[];
	/** How many notes link to each note, by path. */
	linkedFrom: Map<string, number>;
	/** Whether any note has an unchecked box. */
	openTasks: boolean;
	/** Notes that are never a good question: daily notes, the conventions note, the sample notes. */
	skip: (path: string) => boolean;
}

/** Notes that must link to a note before it counts as a subject of the vault. */
const TOPIC_LINKS = 3;
/** Characters a note needs before there is something to summarise. */
const RECENT_CHARS = 600;
/** Longer names make a button nobody reads. */
const NAME_CHARS = 48;

/** Pages that hold links, not a subject: "What do my notes say about Home?" is no question. */
const HUB = /^(?:_?index|home|moc|readme|overview|contents|dashboard|start here|inbox|untitled(?: \d+)?)$|\b(?:moc|index|template)$/i;

/** Whether a note's name reads as a subject in a sentence, and can be linked to. */
function askable(name: string): boolean {
	// A date, a number or a bare code says nothing about what the note is about.
	return name.length >= 3 && name.length <= NAME_CHARS && !/[#^[\]|]/.test(name) && /\p{L}{2}/u.test(name) && !/^\d{4}-\d{2}/.test(name) && !HUB.test(name.trim());
}

/** Up to three starters, best first; none for a vault with too little in it. */
export function starters(input: StarterInput): Starter[] {
	const notes = input.notes.filter((n) => !input.skip(n.path) && askable(n.basename));
	const out: Starter[] = [];
	const links = (n: NoteInfo) => input.linkedFrom.get(n.path) ?? 0;
	// Between two equally linked notes the one touched last; the path decides the rest, so the list does not jump about.
	const topic = notes.filter((n) => links(n) >= TOPIC_LINKS).sort((a, b) => links(b) - links(a) || b.mtime - a.mtime || a.path.localeCompare(b.path))[0];
	if (topic) out.push({ kind: "topic", name: topic.basename, path: topic.path });
	const recent = notes.filter((n) => n !== topic && n.size >= RECENT_CHARS).sort((a, b) => b.mtime - a.mtime || a.path.localeCompare(b.path))[0];
	if (recent) out.push({ kind: "recent", name: recent.basename, path: recent.path });
	if (input.openTasks) out.push({ kind: "tasks", name: "", path: "" });
	return out;
}
