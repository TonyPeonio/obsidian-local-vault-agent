import { isExcluded, refusedByExclusion } from "./excluded";
import { ATTACHED_OPENING } from "./mentions";
import { INVALID_ARGUMENTS, type ChatMessage, type ToolCall, type VaultAccess } from "./types";

/**
 * A chat holds the text of the notes that were attached to it or read in it. When their folder is
 * excluded later, that text would still be sent with every new question. Here it is left out of what
 * is sent. The chat on screen and its file stay as they are, and so does what the person wrote and
 * what the model answered in its own words. No Obsidian imports.
 *
 * Every question carries what was excluded when it was sent (`ChatMessage.excluded`). While that
 * setting stays as it is, nothing is looked for and nothing is taken out: no tool can have read
 * from there. And a message carries the notes its text is from (`ChatMessage.from`): whatever puts
 * text of a note into a chat has to say so there. Chats from before 0.18.0 have neither, and in them
 * the paths are looked for in the text.
 */

export const LEFT_OUT = "(Left out: this came from a folder the user has excluded since.)";
/** What stands for several attached notes together: a note can have in it what looks like the line before the next one. */
export const ALL_LEFT_OUT = "(Left out: the attached notes, because one of them is in a folder the user has excluded since. The others can be read again.)";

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
		if (m.role === "tool") return dropped.has(m) || holds(m, since) ? { ...m, content: LEFT_OUT } : m;
		// What the plugin itself wrote into the chat: related notes, a report, a quiz.
		if ((m.from || m.about) && (m.from?.some(since.off) || since.links(m.content) || since.names(m.content))) return { ...m, content: LEFT_OUT };
		if (!m.tool_calls?.length) return m;
		const now = since;
		// The results stand behind the message, in the order of the calls.
		const calls = m.tool_calls.map((call, n) => {
			const result = messages[i + 1 + n];
			const reads = pathsIn(call.function.arguments ?? {}).some(now.off);
			// (A note can be called by its bare name. Where it is, only the answer says.)
			const told = result?.role === "tool" && holds(result, now);
			if (reads && result?.role === "tool") dropped.add(result);
			return reads || (told && !SEARCHES.test(call.function.name)) ? { ...call, function: { ...call.function, arguments: {} } } : call;
		});
		return { ...m, tool_calls: calls };
	});
}

/** What these return is one note, whose path is in the first line. Below it stands its text, which may have "work/life balance" in it. */
const ONE_NOTE = /^read_(?:note|section)$/;
const firstLine = (text: string) => text.slice(0, (text.indexOf("\n") + 1 || text.length + 1) - 1);

/** Whether what a tool returned is from there. (A call that was repeated is not carried out: the answer says so first, and then how the first one began.) */
function holds(m: ChatMessage, since: Since): boolean {
	return m.from?.some(since.off) || since.names(ONE_NOTE.test(m.tool_name ?? "") && !m.content.startsWith("Not executed") ? firstLine(m.content) : m.content);
}
/** What these are asked for are the user's or the model's own words, and not text of a note. */
const SEARCHES = /^(?:search|grep|list|find)_/;
/** The arguments of a tool that name a note, a file or a folder. */
const IS_PATH = /^(?:(?:new|old)_)?(?:path|paths|folder|folders|note|notes|file|files)$/;

/** What a call is about, as the vault writes it: "Diary" is "Private/Diary.md". Asked before the call is carried out, which may move the note. */
export function notesOf(call: ToolCall, vault: Pick<VaultAccess, "resolve" | "resolveFile">): string[] {
	const given = call.function.arguments ?? {};
	const broken = given[INVALID_ARGUMENTS];
	const named = typeof broken === "string" ? Array.from(broken.matchAll(/"(?:new_)?(?:path|folder|note|file)"\s*:\s*"([^"\n]{1,300})"/g), (m) => m[1]) : pathsIn(given);
	return Array.from(new Set(named.map((name) => vault.resolve(name) ?? vault.resolveFile(name) ?? name)));
}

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
	/(?:^|["'“‘`(\x5b,;:·]\s?|^\s*(?:#{1,6}|#\d{1,3}|-{1,3}|\*|\d{1,3}\.)\s+(?:\[\d+\]\s+)?(?:From\s+)?|\b(?:to|in|from|of|and|or|at|by|into|under|is|was|read|edited|created|changed|moved|renamed|deleted|appended|replaced|wrote|rewrote|note|file|folder)\s+)$/iu;
/** As much of a line as is looked at before a path. */
const LEAD = 60;

/** Tests for what lies in one of these places. */
class Since {
	private path: RegExp;

	constructor(private entries: string[]) {
		const paths = entries.map((entry) => {
			const path = entry.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
			// (A folder is named with everything. What matters is a file in it, and "chapter 3.2" is none.)
			return /\.md$/i.test(entry) ? `${path}(?![\\p{L}\\p{N}])` : `${path}/[^\\n]{0,300}?\\.\\p{L}[\\p{L}\\p{N}]{0,7}(?![\\p{L}\\p{N}])`;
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

/** What the plugin writes before selected text: the note it is from. (Before 0.18.0 "Ask about the selected text" did not say it.) */
const QUOTED = /About this selected text(?: from "([^\n]*)")?:\n"""|In the note "([^\n]*)", rewrite the selected passage [^\n]*\n[^\n]*\n\nSelected passage:\n"""/g;
/** The note that was open, in what a message says of the moment it was sent (`turnContext`). */
const OPEN = /note open: (.+?\.md)(?:\s|$)/i;

/** A message without the text of such a note that a command, a button or a prompt put in, and without what was attached to it. */
function withoutAttached(m: ChatMessage, since: Since): ChatMessage {
	const at = m.content.indexOf(ATTACHED_OPENING);
	let own = at < 0 ? m.content : m.content.slice(0, at);
	let attached = at < 0 ? "" : m.content.slice(at);
	if (m.from?.some(since.off)) own = m.typed === undefined ? LEFT_OUT : `${m.typed.trimEnd()}\n\n${LEFT_OUT}`;
	// What an old message does not say was selected in the note that was open.
	const open = m.excluded === undefined && since.off(OPEN.exec(m.context ?? "")?.[1] ?? "");
	own = withoutQuotes(own, (path) => (path === undefined ? open : since.off(path)));
	const heads = Array.from(attached.matchAll(/^--- (?:Attached (?:note|file|image): |From )(.*?)(?: ---$| › |, which )/gm), (head) => head[1]);
	if (heads.some(since.off)) {
		own = `${own.trimEnd()}\n\n`;
		attached = heads.length > 1 ? ALL_LEFT_OUT : LEFT_OUT;
	}
	const content = own + attached;
	const named = since.names(m.context ?? "");
	return content === m.content && !named ? m : { ...m, content, context: named ? undefined : m.context };
}

/** Each quote is its own: what stands before it says where it is from. `off` is asked with nothing for one that does not say it. */
function withoutQuotes(text: string, off: (path: string | undefined) => boolean): string {
	const quotes: { from: number; text: number; path?: string }[] = Array.from(text.matchAll(QUOTED), (m) => ({ from: m.index, text: m.index + m[0].length - 3, path: m[1] ?? m[2] }));
	if (quotes.length === 0) {
		const first = text.indexOf('\n"""') + 1;
		if (first === 0) return text;
		quotes.push({ from: first, text: first });
	}
	let out = text.slice(0, quotes[0].from);
	quotes.forEach((quote, n) => {
		const piece = text.slice(quote.from, quotes[n + 1]?.from);
		// (Up to the last mark: the selected text can have some of its own in it.)
		const begin = quote.text - quote.from;
		const end = piece.lastIndexOf('"""');
		out += off(quote.path) ? `${piece.slice(0, begin).trimEnd()}\n\n${LEFT_OUT}${end > begin ? piece.slice(end + 3) : ""}` : piece;
	});
	return out;
}
