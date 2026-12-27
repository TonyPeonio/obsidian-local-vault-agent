import { isExcluded, refusedByExclusion } from "./excluded";
import { ATTACHED_OPENING } from "./mentions";
import type { ChatMessage } from "./types";

/**
 * A chat holds the text of the notes that were attached to it or read in it. When their folder is
 * excluded later, that text would still be sent with every new question. Here it is left out of what
 * is sent. The chat on screen and its file stay as they are, and so does what the person wrote and
 * what the model answered in its own words. No Obsidian imports.
 *
 * Every question carries what was excluded when it was sent (`ChatMessage.excluded`). While that
 * setting stays as it is, nothing is looked for and nothing is taken out: no tool can have read
 * from there. Only chats from before 0.18.0 do not say it.
 */

export const LEFT_OUT = "(Left out: this came from a folder the user has excluded since.)";

/** The entries of the setting as paths. ("/" is no folder: nothing is excluded by it.) */
const entriesOf = (excluded: readonly string[]) =>
	excluded.map((e) => e.split(/[\\/]/).map((step) => step.trim()).filter((step) => step && step !== ".").join("/").normalize("NFC")).filter(Boolean);

/** `earlier`: whether a message is from before this turn. In the turn itself every tool keeps to the folders, and says of a note that it is excluded. */
export function withoutExcluded(messages: ChatMessage[], excluded: readonly string[], earlier: (m: ChatMessage) => boolean): ChatMessage[] {
	const entries = entriesOf(excluded);
	if (entries.length === 0) return messages;
	let since: Since | null = new Since(entries);
	let then: string | undefined;
	const dropped = new Set<ChatMessage>();
	return messages.map((m, i) => {
		if (m.excluded !== undefined && m.excluded !== then) {
			then = m.excluded;
			const had = new Set(entriesOf(then.split("\n")).map((e) => e.toLowerCase()));
			const added = entries.filter((e) => !had.has(e.toLowerCase()));
			since = added.length > 0 ? new Since(added) : null;
		}
		if (!since || !earlier(m)) return m;
		if (m.role === "user") return withoutAttached(m, since);
		if (m.role === "tool") return dropped.has(m) || since.names(m.content) ? { ...m, content: LEFT_OUT } : m;
		// (What the plugin itself wrote into the chat: related notes, a report.)
		if (m.about && (since.links(m.content) || since.names(m.content))) return { ...m, content: LEFT_OUT };
		if (!m.tool_calls?.length) return m;
		const { names, off } = since;
		// The results stand behind the message, in the order of the calls.
		const calls = m.tool_calls.map((call, n) => {
			const result = messages[i + 1 + n];
			const reads = pathsIn(call.function.arguments ?? {}).some(off);
			// (A note can be called by its bare name. Where it is, only the answer says.)
			const told = result?.role === "tool" && names(result.content);
			if (reads && result?.role === "tool") dropped.add(result);
			return reads || (told && !SEARCHES.test(call.function.name)) ? { ...call, function: { ...call.function, arguments: {} } } : call;
		});
		return { ...m, tool_calls: calls };
	});
}

/** What these are asked for are the user's or the model's own words, and not text of a note. */
const SEARCHES = /^(?:search|grep|list|find)_/;
/** The arguments of a tool that name a note, a file or a folder. */
const IS_PATH = /^(?:(?:new|old)_)?(?:path|paths|folder|folders|note|notes|file|files)$/;

function pathsIn(given: unknown, isPath = false): string[] {
	if (typeof given === "string") return isPath && given.length < 1000 ? [given] : [];
	if (Array.isArray(given)) return given.flatMap((v) => pathsIn(v, isPath));
	if (given && typeof given === "object") return Object.entries(given).flatMap(([key, v]) => pathsIn(v, IS_PATH.test(key)));
	return [];
}

/**
 * What stands before a path where a tool writes one: the start of a line, a mark, a quote, or one of the words around a path
 * ("Moved a.md to b.md"). Any other word before it is a part of the folder's own name: "Meeting Notes/Monday.md" is not in
 * "Notes", and "a better work/life balance" is nowhere.
 */
const BEFORE_A_PATH =
	/(?:^|["'“‘`(\x5b,;:]\s?|^\s*(?:#{1,6}|-{1,3}|\*|\d{1,3}\.)\s+(?:\[\d+\]\s+)?(?:From\s+)?|\b(?:to|in|from|of|and|or|at|by|into|under|is|was|read|edited|created|changed|moved|renamed|deleted|appended|replaced|wrote|note|file|folder)\s+)$/iu;
/** As much of a line as is looked at before a path. */
const LEAD = 60;

/** Tests for what lies in one of these places. */
class Since {
	private path: RegExp;

	constructor(private entries: string[]) {
		const paths = entries.map((entry) => {
			const path = entry.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
			// (A folder is named with everything. What matters is a file in it.)
			return /\.md$/i.test(entry) ? `${path}(?![\\p{L}\\p{N}])` : `${path}/[^\\n]{0,300}?\\.[\\p{L}\\p{N}]{1,8}(?![\\p{L}\\p{N}])`;
		});
		this.path = new RegExp(`(?:${paths.join("|")})`, "giu");
	}

	/** Whether this path, or a link with it, leads there. */
	off = (path: string): boolean => refusedByExclusion(path.replace(/^\[\[|(?:[#|].*)?\]\]$/g, "").trim(), (p) => isExcluded(p, this.entries));

	/** Whether a file there is named in the text, as a tool writes it. (A link in a note that may be read is no text of the other one.) */
	names = (text: string): boolean => {
		for (const m of text.matchAll(this.path)) {
			const line = text.lastIndexOf("\n", m.index - 1) + 1;
			const before = line < m.index - LEAD ? `…${text.slice(m.index - LEAD, m.index)}` : text.slice(line, m.index);
			if (!before.endsWith("[[") && BEFORE_A_PATH.test(before)) return true;
		}
		return false;
	};

	/** Whether a link in the text leads there. */
	links = (text: string): boolean => Array.from(text.matchAll(/\[\[[^\][\n]{1,1000}\]\]/g)).some((m) => this.off(m[0]));
}

/** Behind the person's own words: the text of an attached note, or a block that a command quoted from one. */
function withoutAttached(m: ChatMessage, since: Since): ChatMessage {
	const { context, content } = m;
	const attached = content.indexOf(ATTACHED_OPENING);
	const quoted = content.slice(0, attached < 0 ? undefined : attached).indexOf('\n"""');
	const heads = attached < 0 ? [] : Array.from(content.slice(attached).matchAll(/^--- (?:Attached (?:note|file|image): |From )(.*?)(?: ---$| › |, which )/gm), (head) => head[1]);
	const at = quoted >= 0 && since.links(content.slice(0, quoted)) ? quoted : heads.some(since.off) ? attached : -1;
	const text = at >= 0 ? `${content.slice(0, at).trimEnd()}\n\n${LEFT_OUT}` : content;
	const state = context && since.names(context) ? undefined : context;
	return text === content && state === context ? m : { ...m, content: text, context: state };
}
