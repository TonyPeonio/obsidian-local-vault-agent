import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AUTO_CONTINUE_TEXT } from "../src/agent";
import LocalVaultAgentPlugin from "../src/main";
import { ATTACHED_OPENING } from "../src/mentions";
import { DEFAULT_PAST_CHATS, PastChats, describeChat, matchPastChats, normalizePastChats, parseChat, savedChat, type ChatStorage, type SavedChat } from "../src/past-chats";
import { KeptFile } from "../src/kept-list";
import { DEFAULT_SETTINGS, migrateSettings } from "../src/settings";
import type { ChatMessage } from "../src/types";
import { Notice } from "./obsidian-mock";
import { bare } from "./fakes";

/** Files in memory; every call takes a moment, as a disk does, so calls can overtake each other. */
class MemoryStorage implements ChatStorage {
	files = new Map<string, string>();
	folders = new Set<string>();
	reads: string[] = [];
	fail: string | null = null;
	private async step(): Promise<void> {
		await Promise.resolve();
		await Promise.resolve();
	}
	async exists(path: string): Promise<boolean> {
		await this.step();
		return this.files.has(path) || this.folders.has(path);
	}
	async read(path: string): Promise<string> {
		await this.step();
		this.reads.push(path);
		const data = this.files.get(path);
		if (data === undefined) throw new Error(`no file ${path}`);
		return data;
	}
	async write(path: string, data: string): Promise<void> {
		await this.step();
		if (this.fail && path.includes(this.fail)) throw new Error("disk full");
		const folder = path.slice(0, path.lastIndexOf("/"));
		if (folder.endsWith("/chats") && !this.folders.has(folder)) throw new Error(`no folder ${folder}`);
		this.files.set(path, data);
	}
	async remove(path: string): Promise<void> {
		await this.step();
		if (!this.files.delete(path)) throw new Error(`no file ${path}`);
	}
	async mkdir(path: string): Promise<void> {
		await this.step();
		this.folders.add(path);
	}
	async list(path: string): Promise<{ files: string[] }> {
		await this.step();
		return { files: [...this.files.keys()].filter((f) => f.startsWith(`${path}/`)) };
	}
	async stat(): Promise<{ mtime: number }> {
		await this.step();
		return { mtime: 777 };
	}
}

const ask = (content: string, more: Partial<ChatMessage> = {}): ChatMessage => ({ role: "user", content, ...more });
const answer = (content: string): ChatMessage => ({ role: "assistant", content });
const chat = (id: string, ...questions: string[]): SavedChat => ({ id: `chat-${id}`, messages: questions.flatMap((q) => [ask(q), answer(`About ${q}`)]) });

function store(limit = 100) {
	const storage = new MemoryStorage();
	const state = { limit };
	return { storage, state, chats: new PastChats(storage, "plugin/chats", () => state.limit) };
}
const titles = async (chats: PastChats) => (await chats.list()).map((c) => c.title);

describe("what a past chat is called", () => {
	it("is the first thing the user asked, without attached text and with the names of links", () => {
		const messages = [ask(`Summarize [[Projects/Chess Robot|Chess Robot]]\nand [[Ideas]]${ATTACHED_OPENING} the following note: secret body`), answer("Done.")];
		const d = describeChat({ id: "chat-a", messages }, 5);
		expect(d).toEqual({ id: "chat-a", title: "Summarize Chess Robot and Ideas", time: 5, asked: 1, words: "Summarize [[Projects/Chess Robot|Chess Robot]] and [[Ideas]]" });
	});

	it("leaves out what the user did not write as a question", () => {
		const messages = [ask("/help", { about: true }), ask("/find gantry", { aside: true }), ask(AUTO_CONTINUE_TEXT), ask("go on", { nudge: true }), ask("Which motor?"), ask("And the supply?")];
		expect(describeChat({ id: "chat-a", messages }, 1)).toMatchObject({ title: "Which motor?", asked: 2 });
	});

	it("is the first edit of selected text where nothing was asked: a new text that found no place is kept with it", () => {
		const messages = [ask("/find gantry", { aside: true }), ask("Edit “pay” in Plan: in capitals", { aside: true }), { ...answer("PAY"), aside: true }];
		expect(describeChat({ id: "chat-a", messages }, 1)).toMatchObject({ title: "Edit “pay” in Plan: in capitals", asked: 1 });
		expect(describeChat({ id: "chat-a", messages: messages.slice(0, 1) }, 1)).toBeNull();
	});

	it("is cut when long; a chat with nothing of the user's in it has no line", () => {
		expect(describeChat(chat("a", "word ".repeat(80)), 1)?.title).toMatch(/^word .{80,100}…$/);
		expect(describeChat({ id: "chat-a", messages: [ask("/help", { about: true }), answer("…")] }, 1)).toBeNull();
		expect(describeChat({ id: "chat-a", messages: [] }, 1)).toBeNull();
	});
});

describe("the list of past chats", () => {
	it("is empty and writes nothing before there is a chat", async () => {
		const { storage, chats } = store();
		expect(await chats.list()).toEqual([]);
		expect(await chats.keep({ id: "chat-a", messages: [] }, 1)).toBe(false);
		expect(storage.files.size + storage.folders.size).toBe(0);
	});

	it("keeps chats newest first and gives each back as it was, without thinking and pictures", async () => {
		const { storage, chats } = store();
		const first: SavedChat = { id: "chat-a", messages: [ask("Which motor?", { images: ["AAAA"] }), { role: "assistant", content: "NEMA 17", thinking: "hm" }], usage: { promptTokens: 10, completionTokens: 2, numCtx: 32768 } };
		expect(await chats.keep(first, 100)).toBe(true);
		await chats.keep(chat("b", "Which supply?"), 200);
		expect(await titles(chats)).toEqual(["Which supply?", "Which motor?"]);
		expect(await chats.open("chat-a")).toEqual({ id: "chat-a", time: 100, usage: first.usage, messages: [ask("Which motor?"), answer("NEMA 17")] });
		// The list is read from its own file, not from every chat.
		storage.reads = [];
		await chats.list();
		expect(storage.reads).toEqual(["plugin/chats/index.json"]);
	});

	it("has a chat that was opened and left again once, with its new state and its first title", async () => {
		const { chats } = store();
		await chats.keep(chat("a", "First question", "Second"), 100);
		await chats.keep(chat("b", "Another"), 200);
		// Its beginning was dropped, because it outgrew the context.
		await chats.keep(chat("a", "Second", "Third", "Fourth"), 300);
		const list = await chats.list();
		expect(list.map((c) => [c.title, c.asked, c.time])).toEqual([
			["First question", 3, 300],
			["Another", 1, 200],
		]);
		expect((await chats.open("chat-a"))?.messages).toHaveLength(6);
	});

	it("drops the oldest beyond the limit, but never the one just left", async () => {
		const { storage, chats } = store(2);
		await chats.keep(chat("a", "A"), 100);
		await chats.keep(chat("b", "B"), 200);
		await chats.keep(chat("c", "C"), 300);
		expect(await titles(chats)).toEqual(["C", "B"]);
		expect(storage.files.has("plugin/chats/chat-a.json")).toBe(false);
		// Left after nothing was added to it, so as old as it was.
		await chats.keep(chat("old", "Old"), 1);
		expect(await titles(chats)).toEqual(["C", "Old"]);
	});

	it("keeps none when the limit is 0, and then drops those there were", async () => {
		const { storage, state, chats } = store();
		await chats.keep(chat("a", "A"), 100);
		state.limit = 0;
		expect(await titles(chats)).toEqual(["A"]);
		expect(await chats.keep(chat("b", "B"), 200)).toBe(false);
		expect(await chats.list()).toEqual([]);
		expect([...storage.files.keys()]).toEqual(["plugin/chats/index.json"]);
	});

	it("is made up from the files when the list is missing, broken or behind", async () => {
		const { storage, chats } = store();
		await chats.keep(chat("a", "A"), 100);
		await chats.keep(chat("b", "B"), 200);
		for (const index of [undefined, "{ broken", '[{"id":"chat-b"}, null, 4]', "{}"]) {
			if (index === undefined) storage.files.delete("plugin/chats/index.json");
			else storage.files.set("plugin/chats/index.json", index);
			expect((await chats.list()).map((c) => [c.title, c.time])).toEqual([
				["B", 200],
				["A", 100],
			]);
		}
		// A chat whose file is gone is not listed, a file that is no chat neither.
		await chats.keep(chat("c", "C"), 300);
		storage.files.delete("plugin/chats/chat-a.json");
		storage.files.set("plugin/chats/chat-x.json", "not json");
		storage.files.set("plugin/chats/notes.json", JSON.stringify(chat("n", "N")));
		expect(await titles(chats)).toEqual(["C", "B"]);
	});

	it("deletes the chats it is told to and no other", async () => {
		const { storage, chats } = store();
		for (const [i, id] of ["a", "b", "c"].entries()) await chats.keep(chat(id, id.toUpperCase()), i);
		await chats.delete(["chat-a", "chat-c", "chat-nope"]);
		expect(await titles(chats)).toEqual(["B"]);
		expect([...storage.files.keys()].sort()).toEqual(["plugin/chats/chat-b.json", "plugin/chats/index.json"]);
		expect(await chats.open("chat-a")).toBeNull();
	});

	it("loses none when several are kept at the same moment", async () => {
		const { chats } = store();
		await Promise.all(["a", "b", "c", "d"].map((id, i) => chats.keep(chat(id, id), i)));
		expect(await titles(chats)).toEqual(["d", "c", "b", "a"]);
	});

	it("keeps the chat as it was when it was left, and goes on after an error", async () => {
		const { storage, chats } = store();
		const left = chat("a", "A");
		const kept = chats.keep(left, 1);
		left.messages.push(ask("later"));
		await kept;
		expect((await chats.open("chat-a"))?.messages).toHaveLength(2);
		storage.fail = "chat-b";
		await expect(chats.keep(chat("b", "B"), 2)).rejects.toThrow("disk full");
		storage.fail = null;
		await chats.keep(chat("c", "C"), 3);
		expect(await titles(chats)).toEqual(["C", "A"]);
	});

	it("never makes a path from an id that is not one of ours", async () => {
		const { storage, chats } = store();
		storage.files.set("plugin/data.json", JSON.stringify({ messages: [ask("x")] }));
		for (const id of ["../data", "chat-../../data", "index", ""]) {
			expect(await chats.open(id)).toBeNull();
			expect(await chats.keep({ id, messages: [ask("x")] }, 1)).toBe(false);
			await chats.delete([id]);
		}
		expect([...storage.files.keys()]).toEqual(["plugin/data.json"]);
	});
});

describe("the filter and the setting", () => {
	it("finds chats by every word, in the title or in later questions", async () => {
		const { chats } = store();
		await chats.keep(chat("a", "Which motor?", "And the Gantry supply?"), 1);
		await chats.keep(chat("b", "Gantry plans"), 2);
		const list = await chats.list();
		expect(matchPastChats(list, "").length).toBe(2);
		expect(matchPastChats(list, "gantry").map((c) => c.id)).toEqual(["chat-b", "chat-a"]);
		expect(matchPastChats(list, " SUPPLY motor ").map((c) => c.id)).toEqual(["chat-a"]);
		expect(matchPastChats(list, "zeppelin")).toEqual([]);
	});

	it("a saved number that is none of the choices is the default, never none", () => {
		for (const bad of [undefined, null, "", "20", 7, -1, NaN]) expect(normalizePastChats(bad)).toBe(DEFAULT_PAST_CHATS);
		expect(normalizePastChats(0)).toBe(0);
		expect(DEFAULT_SETTINGS.pastChats).toBe(DEFAULT_PAST_CHATS);
		expect(migrateSettings({ model: "x" }).pastChats).toBe(DEFAULT_PAST_CHATS);
		expect(migrateSettings({ pastChats: 0 }).pastChats).toBe(0);
	});

	it("reads what earlier versions saved, and nothing that is no chat", () => {
		expect(parseChat('{"messages":[]}')).toEqual({ id: "", messages: [], usage: null });
		expect(parseChat('{"id":"chat-a","messages":[],"usage":{"promptTokens":1}}')?.usage).toBeNull();
		for (const raw of ["", "null", "[]", '{"messages":4}', "{"]) expect(parseChat(raw)).toBeNull();
	});
});

describe("leaving a chat", () => {
	beforeEach(() => {
		vi.useFakeTimers();
		vi.stubGlobal("window", globalThis);
		Notice.shown = [];
	});
	afterEach(() => {
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});

	function plugin(storage = new MemoryStorage()) {
		const p = bare(LocalVaultAgentPlugin, {
			app: { vault: { adapter: storage } },
			settings: { ...DEFAULT_SETTINGS },
			chatPath: "plugin/chat.json",
			chatFile: new KeptFile(storage, "plugin/chat.json", () => {}, (data) => savedChat(data) !== null),
			chatSaveTimer: null,
			chatTime: 0,
			chatWrites: Promise.resolve(),
			pastChats: new PastChats(storage, "plugin/chats", () => 100),
		});
		const settled = async () => {
			await vi.advanceTimersByTimeAsync(2000);
			await (p as unknown as { chatWrites: Promise<void> }).chatWrites;
		};
		const current = () => (storage.files.has("plugin/chat.json") ? parseChat(storage.files.get("plugin/chat.json")!) : null);
		return { p, storage, settled, current, past: () => (p as unknown as { pastChats: PastChats }).pastChats.list() };
	}

	it("puts it into the list and does not bring it back after a restart", async () => {
		const h = plugin();
		const a = chat("a", "A");
		h.p.saveChat(a.messages, a.id, null);
		// Left within the half second before it would have been saved.
		h.p.leaveChat(a.messages, a.id, null);
		await h.settled();
		expect(h.current()).toBeNull();
		expect((await h.past()).map((c) => c.title)).toEqual(["A"]);
	});

	it("does not take the file of the next chat with it", async () => {
		const h = plugin();
		const a = chat("a", "A");
		const b = { ...chat("b", "B"), time: 42 };
		h.p.saveChat(a.messages, a.id, null);
		await h.settled();
		h.p.leaveChat(a.messages, a.id, null);
		h.p.takeUpChat(b);
		await h.settled();
		expect(h.current()?.messages).toEqual(b.messages);
		// Opening a chat is not adding to it: left again, it is as old as it was.
		h.p.leaveChat(b.messages, b.id, null);
		await h.settled();
		expect((await h.past()).find((c) => c.id === b.id)?.time).toBe(42);
	});

	it("gives a chat saved by an earlier version the time of its file", async () => {
		const h = plugin();
		h.storage.files.set("plugin/chat.json", JSON.stringify({ id: "chat-a", messages: chat("a", "A").messages }));
		const messages = await h.p.loadChat();
		expect(h.p.lastChatId).toBe("chat-a");
		h.p.leaveChat(messages!, "chat-a", null);
		await h.settled();
		expect((await h.past()).map((c) => c.time)).toEqual([777]);
	});

	it("says so and leaves the saved chat alone when it cannot be kept", async () => {
		const h = plugin();
		const a = chat("a", "A");
		h.p.saveChat(a.messages, a.id, null);
		await h.settled();
		h.storage.fail = "chats/";
		h.p.leaveChat(a.messages, a.id, null);
		await h.settled();
		expect(Notice.shown).toEqual(["The chat you left could not be kept: disk full"]);
		expect(h.current()?.messages).toEqual(a.messages);
		expect(await h.past()).toEqual([]);
	});
});
