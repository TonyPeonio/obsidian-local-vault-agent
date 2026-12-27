import type { NoteInfo, VaultAccess } from "./types";

/**
 * "What price did we agree in [[Clients/B/]]?": a question limited to a folder. A link that ends in a
 * slash names the folder; for that one message the plugin's own search and the tools that search look
 * nowhere else. Pure: which folders there are, the vault says.
 */

// (Double brackets with a space behind them are a test of a shell, `[[ $dir != */ ]]`.)
const LINK = "\\[\\[(?!\\s)([^\\][|\\n]{0,500}/)\\s*(?:\\|[^\\]\\n]{0,500})?\\]\\]";
const tidy = (folder: string) => folder.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "").trim();

export interface FolderMentions {
	/** The folders named, as the vault writes them, each once. */
	folders: string[];
	/** What is named and is no folder the agent may look into. */
	missing: string[];
}

const FOLDER_WORDS = "(?:(?:the|my|a|an|new|existing|other)\\s+){0,3}(?:(?:sub)?folders?\\s+)?(?:(?:called|named)\\s+)?";
const NOTES = "(?:notes?|files?|pages?|documents?|folders?)";
const FROM_THESE = "(?:each|every|any|all|the|these|those|my|both)";
const THINGS = `(?:${NOTES}|headings?|sections?|tasks?|to-?dos?|lines?|links?)`;
/** The words before a folder that say where: "Move the notes about Ana to", "Create a note in". */
const AFTER_TO = new RegExp(`\\b(?:to|into|onto)\\s+${FOLDER_WORDS}$`, "i");
const AFTER_IN = new RegExp(`\\b(?:in|inside|under|within)\\s+${FOLDER_WORDS}$`, "i");
/** "Create the folder". */
const MADE = new RegExp(`\\b(?:create|make|add|start)\\s+${FOLDER_WORDS}$`, "i");
/** After these "in" says where a thing goes. */
const MAKES = "put|place|sav(?:e|es|ing)|store|creat(?:e|es|ing)|mak(?:e|es|ing)|writ(?:e|es|ing)|draft|start|generate|build|prepare|add|new\\s+note";
/** After these as often where it is: "Archive the notes in". */
const TAKES = "archive|file|mov(?:e|es|ing)|cop(?:y|ies|ying)";
/** After these where it is, when nothing is said to come of it ("into a page in"). */
const READS = "split|convert|merge|combine|compile|collect|gather|export|turn|sort|summari[sz]e|extract|list";
const VERBS = new RegExp(`\\b(?:(${MAKES})|(${TAKES})|${READS})\\b`, "gi");
/** ("Every file in", "the first draft in": these words are nouns as well.) */
const VERB_BEGINS = /(?:^\W*(?:(?:first|next|finally)\W+)?|[,:(–—-]\s*|\b(?:and|or|then|please|pls|kindly|to|you|u|me|us|also|now|just|not|should|let's)\s+)$/i;
/** "… to every note in", "a summary of the calls in": what is changed or read lies there already. */
const OF_WHAT_IS_THERE = new RegExp(
	`\\b(?:of|summari[sz]ing|listing|collecting|combining|merging|comparing)\\s+${FROM_THESE}\\b|\\b(?:to|on|for|from|in|into|at|above|below|with|about|between)\\s+${FROM_THESE}(?:\\s+\\S+){0,8}?\\s+${THINGS}\\b|\\b(?:each|every|all)(?:\\s+\\S+){0,6}?\\s+${THINGS}\\b|\\beverything\\b`,
	"i",
);
/** "Put all my notes about Ana in", "Save a list of my open tasks in": what is put or saved goes there … */
const PUTS = /^(?:put|plac|sav|stor)/i;
/** … unless the words end in the notes that something is done to: "a summary of the notes in", "a heading in every note in". */
const DONE_TO_NOTES = /\b(?:of|to|on|for|from|in|into|at|above|below|with|about|between)\s+(?:\S+\s+){0,3}?(?:notes|files|pages|documents|(?:each|every|any)\s+(?:\S+\s+){0,2}?(?:note|file|page|document))\s*$/i;
/** "Put the tag #recipe on everything in", "Put a date on every entry in", and not "Put my notes on every client in". */
const DONE_TO_EACH = /^(?!\s+(?:\S+\s+){0,3}?notes?\s+on\b).*\b(?:on|to)\s+(?:everything|(?:each|every)\s+(?:\S+\s+){0,2}?\S+)\s*$/i;
/** Before one of these ends what is added: "a status property | to notes", "missing tags". */
const PREPOSITION = /\b(?:to|on|for|from|of|in|into|at|above|below|with|without|about|between|that|which)\b/i;
/** "Look in", "from", "the notes in": where to look, whatever the message asks for. */
const LOOKS_IN = new RegExp(`\\b(?:from|out\\s+of)\\s+${FOLDER_WORDS}$|\\b(?:${THINGS}|everything|all|is|are|look|search|only)\\s+(?:in|inside|under|within)\\s+${FOLDER_WORDS}$`, "i");

/** "Except in", "but not those in", "outside of", "ignore the notes in": the folder that is not meant is none to look in alone. */
const LEAVES_OUT = new RegExp(
	`(?:\\b(?:except(?:ing)?|excluding|exclude|besides|apart\\s+from|aside\\s+from|other\\s+than|outside|without|ignor(?:e|ing)|skip(?:ping)?|leav(?:e|ing)\\s+out|omit(?:ting)?|(?:do\\s+not|don['’]t|never)\\s+(?:touch|change|edit|include|use|search|look)|not|never)|n['’]t)` +
		`\\s+(?:(?:for|to|in|into|inside|from|under|within|of|at|the|those|these|ones?|that|which|are|is|lie|yet|already|only|just|anything|everything|any|all|my|notes?|files?|pages?)\\s+){0,6}${FOLDER_WORDS}$`,
	"i",
);
/** "Don't look outside", "Ignore everything except", "nothing other than": what is left out there is all but the folder. */
const DENIED = new RegExp(
	`(?:\\b(?:do\\s+not|don['’]t|never|not|without|nothing|nowhere)\\s+(?:(?:look|search|read|go|us|touch|chang|edit|includ)(?:e|ing)?\\s+)?|\\b(?:ignor|skip|omit|exclud|leav)[a-z]*\\s+(?:out\\s+)?)` +
		`(?:(?:at|in|for|anything|anywhere|everything|all|any|my|the|other|notes?|files?|pages?|that|which|is|are)\\s+){0,6}(?:is|are)?$`,
	"i",
);
/** "Which lectures did I | skip in", and not "What open tasks do I have, | skip". */
const ASKS_WHAT = /\b(?:did|do|does)\s+(?:I|we|he|she|they)\s+(?:(?:[a-z]+ly|often|sometimes|always|never|ever|also|just|even|not|still|already|first|last|then|once|all|both)\s+)?$/i;
/** "What have I not read | outside", "Is there nothing | outside": asked is what is missing elsewhere, and nothing is forbidden. */
const NO_ORDER = /\b(?:there\s+(?:(?:is|was)\s+)?(?:nothing|not)|(?:have|has|had|did|does)\s+(?:[\w'’]+\s+){0,3}?not(?:\s+[\w'’]+){0,4}?|(?:do|am|are|is|was|were|should|must|may|can|could|shall|would)\s+(?:I|we|you|he|she|they)\s+not(?:\s+[\w'’]+)?)\s+$/i;
/** Whether these words say that the folder behind them is not meant. */
function leavesOut(before: string): boolean {
	const out = LEAVES_OUT.exec(before);
	if (!out) return false;
	const words = before.slice(0, out.index);
	return /^(?:ignore|skip|leave|omit)/i.test(out[0]) ? !ASKS_WHAT.test(words) : !DENIED.test(words) || NO_ORDER.test(words);
}
/** "Which notes should I move to", "What could go into", "Notes that belong in": the ones that are asked for are not there yet. */
const SHOULD_GO = new RegExp(
	`\\b(?:should|could|can|might|may|would|must|shall)\\s+(?!(?:I|we|you|he|she)\\s+(?:\\S+\\s+)?go\\b)(?:\\S+\\s+){0,4}?(?:moved?|go|put|filed?|placed?)\\s+(?:(?:\\S+\\s+){0,5}?(?:to|into)|(?:(?:this|that|it|them|these|those)\\s+)?(?:in|under))\\s+${FOLDER_WORDS}$|\\bbelongs?\\s+(?:in|into|under)\\s+${FOLDER_WORDS}$`,
	"i",
);

/** The words from the beginning of the sentence, or of its last part, to the link that follows. */
function wordsBefore(text: string, at: number): string {
	let before = text
		.slice(Math.max(0, at - 600), at)
		// (No sentence ends in a name or in quotes, or after "Dr.")
		.replace(/\[\[[^\][\n]{0,500}\]\]/g, (link) => (/\/\s*(?:\||\]\]$)/.test(link) ? link : "it"))
		.replace(/"[^"\n]{0,200}"|“[^“”\n]{0,200}”/g, "it")
		.replace(/\b(?:Dr|Mr|Mrs|Ms|Prof|St|vs|No|Nr|e\.g|i\.e|etc)\.(?=\s)/gi, "it");
	before = before.split(/[.?!;](?=\s)|\n/).pop() ?? "";
	// "… to [[A/]] and [[B/]]": the words stand before the first of them.
	for (;;) {
		const cut = before.replace(/(?:\s|,|&|\/|\b(?:and|or))+$/i, "");
		const start = cut.endsWith("]]") ? cut.lastIndexOf("[[") : -1;
		if (start < 0 || !new RegExp(`^${LINK}$`).test(cut.slice(start))) return before;
		before = cut.slice(0, start);
	}
}

/** Whether something is to go into the folder whose link follows these words (and is followed by `after`). */
function isGoal(before: string, after: string): boolean {
	const to = AFTER_TO.exec(before);
	if (to) {
		// "Add a tag to" is about the notes there, "Add a note to" makes a new one.
		const adds = /\b(?:add|tag|append|insert|set)\b(?!.*\b(?:mov|cop|sav|put))(.*)$/i.exec(before.slice(0, to.index));
		return !adds || new RegExp(`^\\s+(?:(?:\\S+\\s+){0,4}?${NOTES}\\b|(?:this|that|it|them|these|those|both)\\s*$|everything\\b)`, "i").test(adds[1]);
	}
	if (MADE.test(before)) return true;
	const at = AFTER_IN.exec(before);
	if (!at) return false;
	// "In [[Clients/New/]], create a note about the call".
	if (!/\w/.test(before.slice(0, at.index))) {
		const then = new RegExp(`^[\\s,:]*(?:please\\s+)?(?:${MAKES})\\s+(?:\\S+\\s+){0,4}?${NOTES}\\b`, "i").exec(after);
		return then !== null && !OF_WHAT_IS_THERE.test(then[0]);
	}
	const words = before.slice(0, at.index);
	const verb = Array.from(words.matchAll(VERBS)).filter((m) => /^new/i.test(m[0]) || VERB_BEGINS.test(words.slice(Math.max(0, m.index - 20), m.index))).pop();
	if (!verb) return false;
	const thing = words.slice(verb.index + verb[0].length);
	// "Move the invoices in [[Clients/B/]] to the archive".
	if ((verb[2] !== undefined && /^\s+(?:to|into|under)\s+(?:\[\[|(?:the|my|an?)\s)/i.test(after)) || (PUTS.test(verb[0]) && /^\s+into\s+\[\[/i.test(after))) return false;
	if (PUTS.test(verb[0])) return !DONE_TO_NOTES.test(thing) && !DONE_TO_EACH.test(thing);
	if (/\b(?:into|to|as)\s+(?:a|an|one|two|three|\d+|several|another|its|their|new)\s+\S/i.test(thing)) return true;
	// "Add a note about the call in", "Add this in", and not "Add missing tags in".
	if (/^add/i.test(verb[0]) && !new RegExp(`\\b${NOTES}\\b|^\\s*(?:this|that|it|them|these|those|both)\\b`, "i").test(thing.split(PREPOSITION)[0])) return false;
	if (verb[1]) return !OF_WHAT_IS_THERE.test(thing);
	// "Move this note in", "File them under", and not "Archive everything in".
	if (/^archive/i.test(verb[0]) && /^\s+(?:everything|all)\b/i.test(thing) && !/^under/i.test(at[0])) return false;
	return verb[2] !== undefined && (/^\s+(?:this|that|it|them)\b/i.test(thing) || /^under/i.test(at[0]) || !new RegExp(`\\b${THINGS}\\b`, "i").test(thing));
}

/**
 * What the message is: a question, or a request for a change. "unsure" is one with a word of moving or making in it that
 * may be either: "Draft an email about the open points in", "Set up a note in".
 */
export type Asked = "question" | "change" | "unsure";
const BEGINS_AS_CHANGE = new RegExp(`^\\s*(?:please\\s+)?(?:(?:copy|export|store|file|new\\s+note)\\b|(?:(?:in|into|inside|under)\\s+${FOLDER_WORDS})?${LINK}[\\s,:–—-]*(?:please\\s+)?(?:create|make|write|add|put|save)\\b)`, "i");
const MOVES_OR_MAKES = new RegExp(`\\b(?:${MAKES}|${TAKES}|${READS}|set\\s+up|drop|bring|transfer|send)\\b`, "i");
/** The same of a message that is no question and was not taken for a request for a change either: "Copy this note to", "In [[New/]] create a note". */
export const changeOfFolder = (text: string): Asked => (BEGINS_AS_CHANGE.test(text) ? "change" : MOVES_OR_MAKES.test(text) ? "unsure" : "question");

/**
 * In a request for a change a folder can be where something is to go. That folder may be new, and nothing is
 * looked for in it alone. When it is not clear which of the two is meant, a folder that is there limits the question, which the
 * line under it says; and one that is not there may be a new one.
 */
export function folderMentions(text: string, vault: Pick<VaultAccess, "folderAt">, asked: Asked = "question"): FolderMentions {
	const folders = new Set<string>();
	const missing = new Set<string>();
	for (const m of text.matchAll(new RegExp(LINK, "g"))) {
		const wanted = tidy(m[1]);
		// "[[/]]" is the whole vault, which is where every question looks.
		if (!wanted) continue;
		const folder = vault.folderAt(wanted);
		const before = wordsBefore(text, m.index);
		if (leavesOut(before)) {
			// Told all the same: the notes in the one that was meant would not be left out.
			if (!folder) missing.add(wanted);
			continue;
		}
		if (folder && SHOULD_GO.test(before)) continue;
		if (asked !== "question") {
			if ((asked === "change" || !folder || AFTER_TO.test(before)) && isGoal(before, text.slice(m.index + m[0].length, m.index + m[0].length + 300))) continue;
			if (!folder && !LOOKS_IN.test(before)) continue;
		}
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
/** After one of these the folder belongs to the sentence: "What do I know about [[Clients/B/]]". */
const LEADS_ON = /^(?:about|of|on|for|with|without|to|at|by|is|are|was|were|does|do|did|and|or|than|like|the|my)$/i;

/**
 * The words to search for: without the folder where it only says where to look ("… in [[Clients/B/]]?"),
 * since every note in it would match its name, and with the folder's own name where the question is about
 * it ("What do I know about [[Clients/B/]]?").
 */
export function withoutFolders(question: string): string {
	return withoutLinksAtEnd(question.replace(/[^\S\n]+/g, " ").replace(/\n\s+/g, "\n").replace(PLACE, "").replace(AT_START, ""))
		.replace(new RegExp(LINK, "g"), (_, folder: string) => tidy(folder).split("/").pop() ?? "")
		.replace(/[ \t]+/g, " ")
		.replace(/ (?=[?.!,])/g, "")
		.trim();
}

/** Without the folders a question ends in, unless the word before them leads on to them. */
function withoutLinksAtEnd(question: string): string {
	const link = new RegExp(`^${LINK}$`);
	let rest = question.trimEnd();
	for (let start = rest.lastIndexOf("[["); start > 0 && rest.endsWith("]]") && link.test(rest.slice(start)); start = rest.lastIndexOf("[[")) rest = rest.slice(0, start).trimEnd();
	return rest === "" || LEADS_ON.test(/\S*$/.exec(rest.slice(-20))![0]) ? question : rest;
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
