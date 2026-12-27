import { describe, expect, it } from "vitest";
import { Agent, newConversation, type AgentConfig, type Conversation } from "../src/agent";
import { AS_INSTALLED, cutExcluded, excludedAtBoth, excludedSince } from "../src/excluded-since";
import { DEFAULT_SETTINGS } from "../src/settings";
import { ALL_TOOLS } from "../src/tools";
import type { ChatMessage } from "../src/types";
import { FakeOllama, FakeVault, type Scripted } from "./fakes";

/** A chat that holds text of notes whose folder was excluded afterwards: the model starts afresh with the next question (src/excluded-since.ts). */

const user = (content: string, excluded?: string, more: Partial<ChatMessage> = {}): ChatMessage => ({ role: "user", content, ...(excluded === undefined ? {} : { excluded }), ...more });
const says = (content: string, more: Partial<ChatMessage> = {}): ChatMessage => ({ role: "assistant", content, ...more });

describe("whether something is excluded now that was not then", () => {
	it("is seen however the folder is written", () => {
		for (const [then, now] of [["", "Private"], ["Work", "Work\nPrivate"], ["Private/Old", "Private"], ["Work", "Private"], ["", "Private/Diary.md"], ["\n/", "private/"]]) expect(excludedSince(then, now), `${then} → ${now}`).toBe(true);
	});

	it("is not when it only stands there in another way, lies in what was excluded, or was taken off the list", () => {
		for (const [then, now] of [["", ""], ["Private", "Private"], ["Private", "private/"], ["Private", " /Private "], ["Private", "Private\nPrivate/Diary.md\nPrivate/Old"], ["Private\nWork", "Work"], ["Private", ""], ["", "/"], ["", "\n \n./"], ["Caf\u00e9", "Cafe\u0301"]]) expect(excludedSince(then, now), `${then} → ${now}`).toBe(false);
	});

	it("is told from what was excluded at both moments, when a while lies between a question and its answer", () => {
		for (const [then, now, both] of [["Private", "Private\nWork", "Private"], ["Private\nWork", "private/", "Private\nprivate/"], ["Private", "", ""], ["", "Private", ""], ["Private", "Private/Old", "Private/Old"], ["Work", "Private", ""]]) expect(excludedAtBoth(then, now), `${then} → ${now}`).toBe(both);
	});

	it("is measured by the setting a new install has, for a chat that does not say it", () => {
		expect(DEFAULT_SETTINGS.excludedFolders.every((folder) => folder.toLowerCase() === AS_INSTALLED)).toBe(true);
		expect(excludedSince(AS_INSTALLED, DEFAULT_SETTINGS.excludedFolders.join("\n"))).toBe(false);
	});
});

describe("what the model no longer gets once more is excluded", () => {
	const chat = () => [user("One", ""), says("1"), user("Yes, continue", undefined, { nudge: true }), says("1b"), user("Two", "Private"), says("2"), user("Three", "Private\nWork"), says("3")];
	const cut = (messages: ChatMessage[], now: string) => {
		const gone = cutExcluded(messages, now);
		return [gone.map((m) => m.content), messages.map((m) => m.content)];
	};

	it("is everything up to the last answer from before, and nothing after it", () => {
		expect(cut(chat(), "")).toEqual([[], ["One", "1", "Yes, continue", "1b", "Two", "2", "Three", "3"]]);
		expect(cut(chat(), "Private")).toEqual([["One", "1", "Yes, continue", "1b"], ["Two", "2", "Three", "3"]]);
		expect(cut(chat(), "Private\nWork")).toEqual([["One", "1", "Yes, continue", "1b", "Two", "2"], ["Three", "3"]]);
		expect(cut(chat(), "Private\nWork\nDiary")).toEqual([["One", "1", "Yes, continue", "1b", "Two", "2", "Three", "3"], []]);
		// Allowed for a while: what was read then goes, with all that stands before it.
		expect(cut([user("One", "Private"), says("1"), user("Two", ""), says("2"), user("Three", "Private"), says("3")], "Private")).toEqual([["One", "1", "Two", "2"], ["Three", "3"]]);
	});

	it("is a chat from before 0.18.0 as well, when other folders are excluded than in a new install", () => {
		const old = () => [user("One"), says("1"), user("Two"), says("2")];
		expect(cut(old(), "templates\nTemplates")[0]).toEqual([]);
		expect(cut(old(), "")[0]).toEqual([]);
		expect(cut(old(), "Templates\nPrivate")[0]).toEqual(["One", "1", "Two", "2"]);
		expect(cut([...old(), user("Three", "Private"), says("3")], "Private")).toEqual([["One", "1", "Two", "2"], ["Three", "3"]]);
	});

	it("is not what the plugin says about itself, nor what the chat only shows", () => {
		const shown = () => [user("/help", undefined, { about: true }), says("Commands", { about: true }), user("/find hat", undefined, { aside: true }), says("2 passages", { aside: true })];
		expect(cut(shown(), "Private")[0]).toEqual([]);
		expect(cut([...shown(), user("One", "Private"), says("1")], "Private")[0]).toEqual([]);
		// Between others it goes with them.
		expect(cut([user("One", ""), says("1"), ...shown()], "Private")[1]).toEqual([]);
	});
});

describe("the assistant, asked again after a folder was excluded", () => {
	const config: AgentConfig = { model: "fake", numCtx: 32768, temperature: 0, keepAlive: "30m", maxIterations: 9, maxToolResultChars: 4000, autoApprove: false, autoContinue: true, extraSystemPrompt: "", citations: "off" };
	const SECRET = "The zebra ate my hat.";
	const start = (turns: Scripted[]) => {
		const ollama = new FakeOllama(turns);
		const set = { scope: "" };
		const vault = new FakeVault({ "Ideas/Plan.md": "Buy a hat.", "Private/Diary.md": SECRET });
		const agent = new Agent({ client: ollama.asClient(), vault, tools: ALL_TOOLS, search: async () => [], approve: async () => "reject", getConfig: () => config, scope: () => set.scope });
		const ask = (chat: Conversation, text: string) => agent.run(chat, text, {});
		return { ollama, set, ask, sent: () => JSON.stringify(ollama.requests.at(-1)!.messages) };
	};

	it("sends none of what was said before, keeps it with the chat, and goes on from there", async () => {
		const { ollama, set, ask, sent } = start([{ tool: "read_note", args: { path: "Diary" } }, { content: "A zebra ate it." }, { content: "Blue." }, { content: "I said blue." }]);
		const chat = newConversation();
		await ask(chat, "Where is my hat?");
		expect(sent()).toContain(SECRET);
		const before = JSON.stringify(chat.messages);
		set.scope = "Private";
		await ask(chat, "What colour is the sea?");
		expect(ollama.requests.at(-1)!.messages.map((m) => m.role)).toEqual(["system", "user"]);
		expect(sent()).not.toMatch(/zebra|my hat/);
		expect(JSON.stringify(chat.earlier)).toBe(before);
		expect(chat.messages.map((m) => m.excluded)).toEqual(["Private", undefined]);
		// The question after that one is an ordinary one, and the names of the folders are no part of a request.
		await ask(chat, "What did you say?");
		expect(sent()).toContain("What colour is the sea?");
		expect(sent()).not.toMatch(/zebra|"excluded"/);
		expect(JSON.stringify(chat.earlier)).toBe(before);
	});

	it("sends all of it when nothing was excluded, or a folder is allowed again", async () => {
		const { set, ask, sent } = start([{ content: "One." }, { content: "Two." }, { content: "Three." }]);
		const chat = newConversation();
		set.scope = "Private\nWork";
		await ask(chat, "First?");
		await ask(chat, "Second?");
		set.scope = "Work";
		await ask(chat, "Third?");
		expect(sent()).toMatch(/First\?.*One\..*Second\?.*Two\..*Third\?/);
		expect(chat.earlier ?? []).toEqual([]);
	});
});
