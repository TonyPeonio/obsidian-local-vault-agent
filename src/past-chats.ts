import { isAgentLine } from "./agent";
import { wholeChat } from "./earlier";
import { ATTACHED_OPENING } from "./mentions";
import type { ChatMessage, UsageInfo } from "./types";

/**
 * The chats left behind with "New chat": one file each in a folder of the plugin, and a small list
 * (`index.json`) with what the dialog shows, so opening it does not read every chat. The files are
 * what counts: a list that is missing or behind is made up from them. No Obsidian imports.
 */

/** A chat as it is stored, the current one (`chat.json`) and the past ones alike. */
export interface SavedChat {
	id: string;
	messages: ChatMessage[];
	/** The beginning of a long chat, which the model no longer gets (see earlier.ts). */
	earlier?: ChatMessage[];
	usage?: UsageInfo | null;
	/** When it was last added to. */
	time?: number;
}

/** One line of the list. */
export interface PastChat {
	id: string;
	/** The first thing the user asked. */
	title: string;
	time: number;
	/** How many messages the user wrote. */
	asked: number;
	/** What they said, shortened: the filter looks here too. */
	words: string;
}

/** The parts of Obsidian's vault adapter that are used. */
export interface ChatStorage {
	exists(path: string): Promise<boolean>;
	read(path: string): Promise<string>;
	write(path: string, data: string): Promise<void>;
	remove(path: string): Promise<void>;
	mkdir(path: string): Promise<void>;
	list(path: string): Promise<{ files: string[] }>;
}

/** How many past chats the settings offer to keep; 0 keeps none, as before there was a list. */
export const PAST_CHAT_CHOICES = [0, 20, 100, 500];
export const DEFAULT_PAST_CHATS = 100;

const TITLE_CHARS = 100;
/** Enough for the questions of a long chat: the filter looks at all of them. */
const WORDS_CHARS = 10_000;

/** A saved number of chats to keep; anything that is not one of the choices is the default, never "none". */
export function normalizePastChats(value: unknown): number {
	return typeof value === "number" && PAST_CHAT_CHOICES.includes(value) ? value : DEFAULT_PAST_CHATS;
}

/** What the user wrote themselves: not a line the agent sent in their place, `/find`, `/help`, or the text of an attached note. */
function ownMessages(messages: ChatMessage[]): string[] {
	const out: string[] = [];
	for (const m of messages) {
		if (m.role !== "user" || m.aside || m.about || m.nudge || isAgentLine(m.content)) continue;
		const at = m.content.indexOf(ATTACHED_OPENING);
		const text = (at < 0 ? m.content : m.content.slice(0, at)).replace(/\s+/g, " ").trim();
		if (text) out.push(text);
	}
	return out;
}

function shorten(text: string, max: number): string {
	return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

/** The line of the list for a chat; null when there is nothing of the user's in it, so nothing worth keeping. */
export function describeChat(chat: SavedChat, time: number): PastChat | null {
	const whole = wholeChat(chat);
	const said = ownMessages(whole);
	// Edits of selected text alone: a new text that found no place in its note is nowhere else.
	const own = said.length > 0 ? said : whole.filter((m) => m.role === "user" && m.aside && !m.content.startsWith("/")).map((m) => m.content);
	if (own.length === 0) return null;
	// A link shows as the name of its note.
	const title = own[0].replace(/\[\[(?:[^\]|]{0,500}\|)?([^\]]{1,500})\]\]/g, "$1");
	return { id: chat.id, title: shorten(title, TITLE_CHARS), time, asked: own.length, words: own.join(" ").slice(0, WORDS_CHARS) };
}

/** Thinking and pictures are dropped before a chat is stored: they are large and never shown again. */
export function slimMessages(messages: ChatMessage[]): ChatMessage[] {
	return messages.map((m) => (m.thinking || m.images ? { ...m, thinking: undefined, images: undefined } : m));
}

/** The text of a chat's file. A version that does not know `earlier` passes over it and opens the rest. */
export function chatFile(chat: SavedChat): string {
	return JSON.stringify({ id: chat.id || undefined, time: chat.time, messages: slimMessages(chat.messages), earlier: chat.earlier?.length ? slimMessages(chat.earlier) : undefined, usage: chat.usage ?? undefined });
}

/** Reads a stored chat; null for anything that is none. */
export function parseChat(raw: string): SavedChat | null {
	try {
		return savedChat(JSON.parse(raw));
	} catch {
		return null;
	}
}

/** The chat in what a file held; null when that is no chat. */
export function savedChat(held: unknown): SavedChat | null {
	const data = held as { id?: unknown; messages?: unknown; earlier?: unknown; usage?: Partial<UsageInfo> | null; time?: unknown } | null;
	if (!data || !Array.isArray(data.messages)) return null;
	const u = data.usage;
	const usage = u && typeof u.promptTokens === "number" && typeof u.completionTokens === "number" && typeof u.numCtx === "number" && u.numCtx > 0 ? { promptTokens: u.promptTokens, completionTokens: u.completionTokens, numCtx: u.numCtx } : null;
	// A message that is none is left out: everything that reads a chat counts on a role and a text.
	const valid = (list: unknown[]) => (list as (Partial<ChatMessage> | null)[]).filter((m): m is ChatMessage => typeof m?.role === "string" && typeof m.content === "string");
	const earlier = Array.isArray(data.earlier) ? valid(data.earlier) : [];
	return { id: typeof data.id === "string" ? data.id : "", messages: valid(data.messages), ...(earlier.length > 0 ? { earlier } : {}), usage, ...(typeof data.time === "number" ? { time: data.time } : {}) };
}

/** The chats whose title or questions have every word of the filter. */
export function matchPastChats(chats: PastChat[], filter: string): PastChat[] {
	const wanted = filter.toLowerCase().split(/\s+/).filter(Boolean);
	return chats.filter((c) => {
		const text = `${c.title} ${c.words}`.toLowerCase();
		return wanted.every((w) => text.includes(w));
	});
}

/** An id becomes the name of a file, so it is taken only when it looks like one of ours. */
const VALID_ID = /^chat-[\w-]{1,60}$/;

function isEntry(e: unknown): e is PastChat {
	const c = e as Partial<PastChat> | null;
	return !!c && typeof c.id === "string" && typeof c.title === "string" && typeof c.time === "number" && typeof c.asked === "number" && typeof c.words === "string";
}

export class PastChats {
	/** One thing at a time: two changes of the list at once would each write it without the other's. */
	private last: Promise<unknown> = Promise.resolve();

	constructor(
		private storage: ChatStorage,
		private folder: string,
		private limit: () => number,
	) {}

	private queued<T>(task: () => Promise<T>): Promise<T> {
		const run = this.last.then(task, task);
		this.last = run.catch(() => undefined);
		return run;
	}

	private file(id: string): string {
		return `${this.folder}/${id}.json`;
	}

	/** The list, newest first. */
	list(): Promise<PastChat[]> {
		return this.queued(() => this.readList());
	}

	private async readList(): Promise<PastChat[]> {
		if (!(await this.storage.exists(this.folder))) return [];
		const ids = (await this.storage.list(this.folder)).files.map((f) => f.slice(f.lastIndexOf("/") + 1).replace(/\.json$/, "")).filter((id) => VALID_ID.test(id));
		const known = new Map<string, PastChat>();
		try {
			const raw = JSON.parse(await this.storage.read(`${this.folder}/index.json`)) as unknown;
			for (const e of Array.isArray(raw) ? raw : []) if (isEntry(e)) known.set(e.id, e);
		} catch {
			// No list yet, or a broken one: it is made up from the files below.
		}
		const out: PastChat[] = [];
		for (const id of ids) {
			const entry = known.get(id) ?? (await this.describeFile(id));
			if (entry) out.push(entry);
		}
		return out.sort((a, b) => b.time - a.time);
	}

	private async describeFile(id: string): Promise<PastChat | null> {
		try {
			const chat = parseChat(await this.storage.read(this.file(id)));
			return chat && describeChat({ ...chat, id }, chat.time ?? 0);
		} catch {
			return null;
		}
	}

	private writeList(list: PastChat[]): Promise<void> {
		return this.storage.write(`${this.folder}/index.json`, JSON.stringify(list));
	}

	/**
	 * Keeps a chat that is being left, in place of an earlier state of the same one, and removes the
	 * oldest beyond the limit. Returns whether it was kept: a chat without a question is not, and
	 * none is when the limit is 0.
	 */
	keep(chat: SavedChat, time: number): Promise<boolean> {
		// As it is now: the conversation may go on changing while the files are written.
		const entry = VALID_ID.test(chat.id) ? describeChat(chat, time) : null;
		const data = entry ? chatFile({ ...chat, time }) : "";
		return this.queued(async () => {
			const limit = this.limit();
			const before = await this.readList();
			const keeps = entry !== null && limit > 0;
			if (!keeps && before.length <= limit) return false;
			const list = before.filter((c) => !keeps || c.id !== entry.id);
			if (keeps) {
				if (!(await this.storage.exists(this.folder))) await this.storage.mkdir(this.folder);
				await this.storage.write(this.file(entry.id), data);
				// Before `earlier` was kept, a long chat lost its beginning: its title stays what it was.
				const earlier = before.find((c) => c.id === entry.id);
				list.push(earlier ? { ...entry, title: earlier.title } : entry);
				list.sort((a, b) => b.time - a.time);
			}
			// The one just left stays, even when it was last added to long ago.
			const others = list.filter((c) => !keeps || c.id !== entry.id);
			const gone = new Set(others.slice(Math.max(0, limit - (keeps ? 1 : 0))).map((c) => c.id));
			for (const id of gone) await this.storage.remove(this.file(id));
			await this.writeList(list.filter((c) => !gone.has(c.id)));
			return keeps;
		});
	}

	/** A past chat, or null when its file is gone or broken. It stays in the list. */
	open(id: string): Promise<SavedChat | null> {
		return this.queued(async () => {
			if (!VALID_ID.test(id)) return null;
			try {
				const chat = parseChat(await this.storage.read(this.file(id)));
				return chat && wholeChat(chat).length > 0 ? { ...chat, id } : null;
			} catch {
				return null;
			}
		});
	}

	/** Deletes these chats for good. */
	delete(ids: string[]): Promise<void> {
		return this.queued(async () => {
			const list = await this.readList();
			const gone = new Set(ids);
			for (const c of list) if (gone.has(c.id)) await this.storage.remove(this.file(c.id));
			if (list.length > 0) await this.writeList(list.filter((c) => !gone.has(c.id)));
		});
	}
}
