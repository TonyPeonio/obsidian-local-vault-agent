import { describe, expect, it, vi } from "vitest";
import { parseMemory, emptyMemory, forgetDismissal, learnFromRefusal, pruneExcluded, describeMemory } from "../src/garden-memory";
import { PastChats, describeChat, matchPastChats, normalizePastChats, parseChat, slimMessages, type PastChat } from "../src/past-chats";
import { PendingQueue, planPending, type PendingChange } from "../src/scheduler";
import { folderList, migrateSettings, DEFAULT_SETTINGS } from "../src/settings";
import { FakeVault } from "./fakes";

/**
 * The files the plugin keeps are read again after a crash, a sync conflict, an older or newer
 * version, or an edit by hand. Whatever is in them: nothing throws, what is whole is kept, and
 * what is broken is left out.
 */

const NONSENSE = [null, undefined, 0, "x", true, [], {}, [null], { a: null }];

describe("changes waiting for review (pending.json)", () => {
	const whole: PendingChange = { id: 7, job: "daily", path: "A.md", tool: "edit_note", before: "a", after: "b", summary: "s", time: 1 };

	it("keeps the whole ones and leaves out each that lacks something", () => {
		const q = new PendingQueue();
		q.load([whole, null, "x", { ...whole, id: "7" }, { ...whole, path: undefined }, { ...whole, before: null }, { ...whole, after: 3 }, {}]);
		expect(q.list()).toEqual([whole]);
		// The next one gets a number of its own.
		expect(q.add("digest", [{ path: "B.md", tool: "create_note", before: "", after: "x" }])[0].id).toBe(8);
	});

	it("is not lost to a file that is no list", () => {
		for (const bad of [null, undefined, 0, "x", {}, { a: 1 }]) {
			const q = new PendingQueue();
			q.load([whole]);
			q.load(bad);
			expect(q.size).toBe(1);
		}
	});

	it("a newer change to the same note by the same job replaces the older, with the text it began from; another job's or note's stays", () => {
		const q = new PendingQueue();
		const seen = vi.fn();
		const stop = q.onChange(seen);
		q.add("daily", [{ path: "A.md", tool: "edit_note", before: "1", after: "2" }, { path: "B.md", tool: "create_note", before: "", after: "b" }]);
		q.add("digest", [{ path: "A.md", tool: "edit_note", before: "1", after: "9" }]);
		q.add("daily", [{ path: "A.md", tool: "edit_note", before: "2", after: "3" }]);
		expect(q.list().map((c) => [c.job, c.path, c.before, c.after])).toEqual([["daily", "B.md", "", "b"], ["digest", "A.md", "1", "9"], ["daily", "A.md", "2", "3"]]);
		expect(new Set(q.list().map((c) => c.id)).size).toBe(3);
		expect(q.list().map((c) => c.summary)).toEqual(["Nightly: process my daily notes: create B.md", "Weekly digest: edit A.md", "Nightly: process my daily notes: edit A.md"]);
		expect(seen).toHaveBeenCalledTimes(3);
		// Nothing added, nothing removed: nobody is told.
		q.add("daily", []);
		q.remove(999);
		expect(seen).toHaveBeenCalledTimes(3);
		const second = q.list()[1].id;
		q.remove(second);
		expect(q.list().map((c) => c.id)).not.toContain(second);
		expect(q.size).toBe(2);
		expect(seen).toHaveBeenCalledTimes(4);
		stop();
		q.remove(q.list()[0].id);
		expect(seen).toHaveBeenCalledTimes(4);
	});

	it("is applied only where it still fits, and says why when it does not", async () => {
		const plan = (change: Partial<PendingChange>, notes: Record<string, string>) => planPending({ ...whole, ...change }, new FakeVault(notes));
		expect(await plan({ before: "one\ntwo", after: "one\n2" }, { "A.md": "one\ntwo" })).toEqual({ ok: true, before: "one\ntwo", after: "one\n2" });
		expect(await plan({ before: "one\ntwo", after: "one\n2" }, {})).toEqual({ ok: false, reason: "A.md no longer exists." });
		expect(await plan({ before: "one\ntwo", after: "one\n2" }, { "A.md": "one\n2" })).toEqual({ ok: false, reason: "A.md already has this change.", there: true });
		expect(await plan({ before: "one\ntwo", after: "one\n2" }, { "A.md": "one\nzwei" })).toEqual({ ok: false, reason: "A.md was edited since the job ran, where the job would change it." });
		expect(await plan({ tool: "create_note", before: "", after: "new" }, {})).toEqual({ ok: true, before: "", after: "new" });
		expect(await plan({ tool: "create_note", before: "", after: "new" }, { "A.md": "mine" })).toEqual({ ok: false, reason: "A.md was created in the meantime." });
	});
});

describe("a chat that was kept (chats/*.json)", () => {
	const question = { role: "user" as const, content: "What is in [[Folder/Note|my note]]?" };

	it("is read back; a message, a count or a time that is none is left out", () => {
		const usage = { promptTokens: 1, completionTokens: 2, numCtx: 3 };
		expect(parseChat(JSON.stringify({ id: "chat-1", messages: [question, null, { role: "user" }, { content: "x" }, { role: 1, content: "x" }, "x"], usage, time: 5 }))).toEqual({ id: "chat-1", messages: [question], usage, time: 5 });
		for (const broken of [{ ...usage, promptTokens: "1" }, { ...usage, completionTokens: null }, { ...usage, numCtx: 0 }, { ...usage, numCtx: "3" }, null, "x"]) expect(parseChat(JSON.stringify({ id: 4, messages: [], usage: broken, time: "x" }))).toEqual({ id: "", messages: [], usage: null });
		for (const bad of ["", "{", "null", "1", "[]", "{}", '{"messages":{}}']) expect(parseChat(bad), bad).toBeNull();
	});

	it("is listed under its first question, a link by the name shown, and shortened", () => {
		const chat = (...messages: { role: "user" | "assistant"; content: string; aside?: boolean }[]) => describeChat({ id: "chat-1", messages, usage: null }, 9);
		expect(chat(question, { role: "assistant", content: "A" }, { role: "user", content: "And  now\n?" })).toEqual({ id: "chat-1", title: "What is in my note?", time: 9, asked: 2, words: "What is in [[Folder/Note|my note]]? And now ?" });
		expect(chat({ role: "assistant", content: "A" })).toBeNull();
		expect(chat({ role: "user", content: "   " })).toBeNull();
		expect(chat({ role: "user", content: "x".repeat(100) })?.title).toBe("x".repeat(100));
		expect(chat({ role: "user", content: "x".repeat(101) })?.title).toBe(`${"x".repeat(99)}…`);
		expect(chat({ role: "user", content: "x ".repeat(6000) })?.words.length).toBe(10_000);
	});

	it("goes without pictures and thinking", () => {
		const plain = { role: "user" as const, content: "a" };
		const out = slimMessages([plain, { role: "assistant", content: "b", thinking: "long" }, { role: "user", content: "c", images: ["AAAA"] }]);
		expect(out[0]).toBe(plain);
		expect(JSON.parse(JSON.stringify(out))).toEqual([plain, { role: "assistant", content: "b" }, { role: "user", content: "c" }]);
	});

	it("is found by all the words of the search, in any order and case", () => {
		const list = [{ id: "chat-1", title: "Gantry belts", time: 1, asked: 1, words: "tension of the belt" }, { id: "chat-2", title: "Belts", time: 1, asked: 1, words: "leather" }] as PastChat[];
		expect(matchPastChats(list, "  TENSION   gantry ").map((c) => c.id)).toEqual(["chat-1"]);
		expect(matchPastChats(list, "belts").length).toBe(2);
		expect(matchPastChats(list, " ").length).toBe(2);
		expect(matchPastChats(list, "tension leather")).toEqual([]);
	});

	it("as many are kept as one of the choices says; anything else is the usual number, never none", () => {
		expect([0, 20, 100, 500].map(normalizePastChats)).toEqual([0, 20, 100, 500]);
		for (const v of [...NONSENSE.slice(1), 7, -1, NaN, "20"]) if (v !== 0) expect(normalizePastChats(v)).toBe(100);
	});

	const disk = (files: Record<string, string>) => {
		const all = new Map(Object.entries(files));
		const storage = {
			exists: async (p: string) => all.has(p) || Array.from(all.keys()).some((k) => k.startsWith(`${p}/`)),
			read: async (p: string) => all.get(p) ?? Promise.reject(new Error("gone")),
			write: async (p: string, d: string) => void all.set(p, d),
			mkdir: async () => {},
			remove: async (p: string) => void all.delete(p),
			list: async (p: string) => ({ files: Array.from(all.keys()).filter((k) => k.startsWith(`${p}/`)), folders: [] }),
		};
		return { all, storage };
	};
	const saved = (id: string, time: number, text = `Question ${id}`) => JSON.stringify({ id, time, messages: [{ role: "user", content: text }] });

	it("the list is made again from the chats themselves when it is broken, newest first, without files that are no chat", async () => {
		for (const index of ["{", "null", "{}", JSON.stringify([null, 1, { id: "chat-a" }, { id: "chat-a", title: 1, time: 1, asked: 1, words: "" }, { id: "chat-a", title: "t", time: "1", asked: 1, words: "" }, { id: "chat-a", title: "t", time: 1, asked: "1", words: "" }, { id: "chat-a", title: "t", time: 1, asked: 1 }])]) {
			const { storage } = disk({ "chats/index.json": index, "chats/chat-a.json": saved("chat-a", 1), "chats/chat-b.json": saved("chat-b", 3), "chats/chat-c.json": saved("chat-c", 2), "chats/chat-broken.json": "{", "chats/notes.txt": "x", "chats/evil..json": saved("x", 9) });
			const chats = new PastChats(storage, "chats", () => 100);
			expect((await chats.list()).map((c) => [c.id, c.title]), index).toEqual([["chat-b", "Question chat-b"], ["chat-c", "Question chat-c"], ["chat-a", "Question chat-a"]]);
		}
	});

	it("only the chats asked for are deleted, the oldest beyond the number kept go, and the one just left stays", async () => {
		const { storage, all } = disk({ "chats/chat-a.json": saved("chat-a", 1), "chats/chat-b.json": saved("chat-b", 2), "chats/chat-c.json": saved("chat-c", 3) });
		let limit = 100;
		const chats = new PastChats(storage, "chats", () => limit);
		await chats.delete(["chat-b", "chat-zzz"]);
		expect((await chats.list()).map((c) => c.id)).toEqual(["chat-c", "chat-a"]);
		expect(all.has("chats/chat-b.json")).toBe(false);
		limit = 2;
		expect(await chats.keep({ id: "chat-old", messages: [question], usage: null }, 0)).toBe(true);
		expect((await chats.list()).map((c) => c.id)).toEqual(["chat-c", "chat-old"]);
		expect(await chats.open("chat-a")).toBeNull();
		expect((await chats.open("chat-old"))?.messages).toEqual([question]);
		// A name that is not one of ours is never read as a file.
		all.set("chats/../secret.json", saved("x", 1));
		expect(await chats.open("../secret")).toBeNull();
		all.set("chats/chat-empty.json", JSON.stringify({ messages: [] }));
		expect(await chats.open("chat-empty")).toBeNull();
	});

	it("keeping a chat again keeps its title and puts it on top; a chat without a question is not kept", async () => {
		const { storage } = disk({ "chats/chat-a.json": saved("chat-a", 1, "The first title"), "chats/chat-b.json": saved("chat-b", 2) });
		const chats = new PastChats(storage, "chats", () => 100);
		expect(await chats.keep({ id: "chat-a", messages: [{ role: "user", content: "Later question" }], usage: null }, 5)).toBe(true);
		expect((await chats.list()).map((c) => [c.id, c.title, c.time])).toEqual([["chat-a", "The first title", 5], ["chat-b", "Question chat-b", 2]]);
		expect(await chats.keep({ id: "chat-n", messages: [{ role: "assistant", content: "Hi" }], usage: null }, 6)).toBe(false);
		expect(await chats.keep({ id: "no-chat", messages: [question], usage: null }, 6)).toBe(false);
		expect((await chats.list()).length).toBe(2);
	});
});

describe("what /garden learned (garden-memory.json)", () => {
	it("anything that is none is an empty memory", () => {
		for (const bad of NONSENSE) expect(parseMemory(bad)).toEqual(emptyMemory());
		expect(parseMemory({ dismissed: {}, renames: "x", sections: 1, seen: null, last: { broken: 1, mentions: [] } })).toEqual(emptyMemory());
	});

	it("whole entries are kept and broken ones left out", () => {
		const m = parseMemory({
			dismissed: [null, {}, { key: "" }, { key: "broken|x" }, { key: "orphan|A.md" }, { key: "k", label: "L", at: "d", target: "T.md", grouped: true }, { key: "g", grouped: "yes" }],
			renames: [null, { from: "a" }, { from: "", to: "b" }, { from: "a", to: "a" }, { from: "a", to: "b" }, { from: "c", to: "d", evidence: 2.7, at: "d" }, { from: "e", to: "f", evidence: -1 }, { from: "g", to: "h", evidence: 0 }],
			sections: { broken: { shown: 2, acted: 1 }, mentions: { shown: "2", acted: 1 }, stubs: { shown: 1 }, orphans: null, duplicates: { shown: -3, acted: -1 } },
			seen: { a: 1, b: 0, c: "2", d: -1 },
			last: { broken: [{ path: "A.md", target: "B", had: ["x", 1, ""] }, { path: "A.md", target: "C" }, { path: "A.md" }, { target: "B" }, null], mentions: [{ path: "A.md", target: "B.md", more: 1 }, { path: "", target: "B" }, 3] },
		});
		expect(m.dismissed).toEqual([{ key: "orphan|A.md", label: "orphan|A.md", at: "" }, { key: "k", label: "L", at: "d", target: "T.md", grouped: true }, { key: "g", label: "g", at: "" }]);
		expect(m.renames).toEqual([{ from: "a", to: "b", evidence: 1, at: "" }, { from: "c", to: "d", evidence: 2, at: "d" }, { from: "e", to: "f", evidence: 1, at: "" }, { from: "g", to: "h", evidence: 1, at: "" }]);
		expect(m.sections).toEqual({ broken: { shown: 2, acted: 1 }, duplicates: { shown: 0, acted: 0 } });
		expect(m.seen).toEqual({ a: 1 });
		expect(m.last).toEqual({ broken: [{ path: "A.md", target: "B", had: ["x"] }, { path: "A.md", target: "C" }], mentions: [{ path: "A.md", target: "B.md" }] });
	});

	it("one suggestion is taken back alone, or all of them", () => {
		const m = parseMemory({ dismissed: [{ key: "a" }, { key: "b" }, { key: "c" }] });
		expect(forgetDismissal(m, "b")).toBe(1);
		expect(m.dismissed.map((d) => d.key)).toEqual(["a", "c"]);
		expect(forgetDismissal(m, "zzz")).toBe(0);
		expect(forgetDismissal(m)).toBe(2);
		expect(m.dismissed).toEqual([]);
	});

	it("nothing about a folder that is excluded now stays, and everything else does", () => {
		const m = parseMemory({
			dismissed: [{ key: "mentions|Private/A.md|B.md" }, { key: "mentions|A.md|B.md" }, { key: "x", target: "Private/C.md" }],
			renames: [{ from: "Private", to: "b" }, { from: "a", to: "Private" }, { from: "a", to: "b" }],
			seen: { "orphans|Private/A.md": 1, "orphans|A.md": 1 },
			last: { broken: [{ path: "Private/A.md", target: "x" }, { path: "A.md", target: "Private/x" }, { path: "A.md", target: "x", had: ["Private/x.md", "y.md"] }], mentions: [{ path: "Private/A.md", target: "B.md" }, { path: "A.md", target: "Private/B.md" }, { path: "A.md", target: "B.md" }] },
		});
		expect(pruneExcluded(m, (p) => p.startsWith("Private"))).toBe(9);
		expect(JSON.stringify(m)).not.toContain("Private");
		expect([m.dismissed.length, m.renames.length, Object.keys(m.seen).length, m.last?.broken.length, m.last?.mentions.length]).toEqual([1, 1, 1, 1, 1]);
		expect(m.last?.broken[0].had).toEqual(["y.md"]);
		expect(pruneExcluded(m, () => false)).toBe(0);
	});

	it("says what it learned in plain words, one and several", () => {
		const m = parseMemory({ dismissed: [{ key: "a" }], renames: [{ from: "a", to: "b", evidence: 1 }, { from: "c", to: "d", evidence: 2 }] });
		expect(describeMemory(m)).toEqual(["Links to `a/…` belong in `b/…` (seen in 1 fix).", "Links to `c/…` belong in `d/…` (seen in 2 fixes).", "1 suggestion you turned down is left out of reports."]);
		m.dismissed.push({ key: "b", label: "b", at: "" }, { key: "mentions-target|T.md", label: "every mention of [[T]]", at: "" });
		expect(describeMemory(m).slice(2)).toEqual(["Not suggesting links for every mention of [[T]].", "2 suggestions you turned down are left out of reports."]);
	});

	it("after links to one note are turned down in enough notes, the chat says they are no longer suggested", () => {
		const m = emptyMemory();
		const said: string[] = [];
		for (const n of ["A", "B", "C", "D", "E"]) said.push(...learnFromRefusal(m, { path: `${n}.md`, findings: [{ key: `mentions|${n}.md|T.md`, label: "l", section: "mentions", note: `${n}.md`, target: "T.md" }] }, false, "d"));
		expect(said.filter((s) => /^You have turned down links to \[\[T\]\] in \d notes, so mentions of it are no longer suggested anywhere\.$/.test(s))).toHaveLength(1);
		expect(learnFromRefusal(m, { path: "A.md" }, false, "d")).toEqual([]);
	});
});

describe("the settings (data.json)", () => {
	it("a value of the wrong kind is replaced by the usual one, whatever it is", () => {
		for (const bad of NONSENSE) expect(() => migrateSettings(bad as never)).not.toThrow();
		for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) {
			if (value === null) continue;
			for (const wrong of [null, 5, "x", true, ["x"], { a: 1 }]) {
				const kind = (v: unknown) => (Array.isArray(v) ? "list" : v === null ? "null" : typeof v);
				if (kind(wrong) === kind(value)) continue;
				const got = (migrateSettings({ [key]: wrong }) as unknown as Record<string, unknown>)[key];
				expect(kind(got), `${key} was ${JSON.stringify(wrong)}`).toBe(kind(value));
			}
		}
	});

	it.each([
		["Private", ["Private"]],
		["Private\r\n  Work/Clients \n\n", ["Private", "Work/Clients"]],
		[2024, ["2024"]],
		[["Private", null, 2024, { a: 1 }, ["Health"], true], ["Private", "2024", "Health"]],
		["", []],
		[[], []],
		[null, null],
		[{ Private: true }, null],
		[true, null],
		[undefined, null],
	])("the folders in %j are %j: a folder kept from the model does not open because its name was written another way", (saved, folders) => {
		expect(folderList(saved)).toEqual(folders);
		for (const key of ["excludedFolders", "conceptFolders"] as const) {
			const got = migrateSettings({ [key]: saved } as never)[key];
			expect(got).toEqual(folders ?? DEFAULT_SETTINGS[key]);
			// A list of its own: adding to it does not change what the next install starts with.
			expect(got).not.toBe(DEFAULT_SETTINGS[key]);
		}
	});
});
