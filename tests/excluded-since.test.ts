import { describe, expect, it } from "vitest";
import { Agent, newConversation, type AgentConfig } from "../src/agent";
import { LEFT_OUT, withoutExcluded } from "../src/excluded-since";
import { ATTACHED_OPENING } from "../src/mentions";
import { ALL_TOOLS } from "../src/tools";
import type { ChatMessage, ToolCall } from "../src/types";
import { FakeOllama, FakeVault } from "./fakes";

/** A chat that holds the text of notes whose folder was excluded afterwards: that text is not sent again (src/excluded-since.ts). */

const call = (name: string, args: Record<string, unknown>): ToolCall => ({ function: { name, arguments: args } });
const user = (content: string, more: Partial<ChatMessage> = {}): ChatMessage => ({ role: "user", content, ...more });
const says = (content: string, ...tool_calls: ToolCall[]): ChatMessage => ({ role: "assistant", content, ...(tool_calls.length ? { tool_calls } : {}) });
const result = (content: string): ChatMessage => ({ role: "tool", tool_name: "x", content });
const attached = (path: string, text: string) => `${ATTACHED_OPENING} the following note to this message.)\n\n--- Attached note: ${path} ---\n${text}`;
const sent = (messages: ChatMessage[], excluded = ["Private", "Work/Pay.md"]) => withoutExcluded(messages, excluded, () => true);

describe("what a chat holds of a folder that is excluded by now", () => {
	it("is left out: attached notes, what a tool read, and what it was called with", () => {
		const chat = [
			user(`What does [[Private/Diary]] say?${attached("Private/Diary.md", "secret")}`, { context: "Open note: Private/Diary.md" }),
			says("Let me look.", call("read_note", { path: "Private/Diary" }), call("read_note", { path: "Ideas/Plan.md" }), call("append_to_note", { path: "Work/Pay.md", content: "secret" })),
			result("secret, and no path"),
			result("Ideas/Plan.md\n---\nharmless"),
			result("Appended."),
			says("", call("search_passages", { query: "pay" })),
			result("best first\n--- [1] Work/Pay.md › May (score 0.80)\nsecret"),
			says("Your diary says it rained."),
		];
		const out = sent(chat);
		expect(JSON.stringify(out)).not.toMatch(/secret|Open note/);
		expect(out[0].content).toBe(`What does [[Private/Diary]] say?\n\n${LEFT_OUT}`);
		expect(out[1].tool_calls!.map((c) => c.function.arguments)).toEqual([{}, { path: "Ideas/Plan.md" }, {}]);
		expect(out.slice(2, 5).map((m) => m.content)).toEqual([LEFT_OUT, "Ideas/Plan.md\n---\nharmless", LEFT_OUT]);
		// Its own words are part of the conversation.
		expect(out.at(-1)).toBe(chat.at(-1));
		// The chat itself stays as it is.
		expect(JSON.stringify(chat).match(/secret/g)).toHaveLength(4);
	});

	it("also a passage a command quoted, and a list the plugin made", () => {
		const out = sent([user('Edit this passage of [[Private/Diary]]:\n"""\nsecret\n"""'), { ...says("Close to [[Private/Diary]]: secret"), about: true }]);
		expect(JSON.stringify(out)).not.toContain("secret");
	});

	it("is found however the folder is written in the settings", () => {
		for (const folder of ["private/", "/Private", "PRIVATE", " Private "]) expect(sent([result("--- [1] Private/Diary.md (score 1)\nx")], [folder])[0].content, folder).toBe(LEFT_OUT);
		expect(sent([result("Caf\u00e9 (old)/a.md\nx")], ["Caf\u00e9 (old)"])[0].content).toBe(LEFT_OUT);
	});

	it("nothing else is touched: a folder that only is called alike, and a note that links there", () => {
		const chat = [result("Not Private.md\nMore/Private/x.md\nNonPrivate/y.md\nWork/Payments.md"), result("Ideas/Plan.md\n---\nSee [[Private/Diary]] for it"), user(`About this${attached("Ideas/Plan.md", "See [[Private/Diary]]")}`), user("What is in [[Private/Diary]]?")];
		expect(sent(chat)).toEqual(chat);
		for (const nothing of ["", "/", " // "]) expect(withoutExcluded(chat, [nothing], () => true)).toBe(chat);
	});

	it("nor is anything that only looks alike: a folder that ends in the same word, words with a stroke, a search for the word", () => {
		const chat = [
			user(`When do we leave?${attached("Meeting Notes/Monday.md", "At nine.")}`, { context: "The user currently has this note open: Meeting Notes/Monday.md" }),
			says("", call("read_note", { path: "My templates/Letter.md" }), call("search_passages", { query: "notes" }), call("edit_note", { path: "Ideas/Plan.md", old_text: "Notes", new_text: "Notes/Old.md" })),
			result("# My templates/Letter.md\n---\nDear all"),
			result("1 passage, best first\n--- [1] Ideas/Plan.md (score 0.7)\nA better work/life balance, 2026-Notes/x.md and my Notes/y.md"),
			result("Edited Ideas/Plan.md"),
			user("What does [[Ideas/Plan]] say about work/life balance?" + attached("Ideas/Plan.md", "work/life balance: see [[Notes/Monday]]")),
		];
		expect(sent(chat, ["Notes", "Work", "templates", "/", "./"])).toEqual(chat);
	});

	it("is found by what the tool answered when the model called the note by its bare name", () => {
		const chat = [says("", call("edit_note", { path: "Diary", old_text: "secret one", new_text: "secret two" }), call("edit_notes", { edits: [{ path: "[[Private/Diary]]", old_text: "secret" }] }), call("search_notes", { query: "rain" })), result("Edited Private/Diary.md (1 change)."), result("Done."), result("Private/Diary.md  (2 kB)")];
		const out = sent(chat);
		expect(JSON.stringify(out)).not.toMatch(/secret|Diary/);
		expect(out[0].tool_calls!.map((c) => c.function.arguments)).toEqual([{}, {}, { query: "rain" }]);
	});

	it("only what was excluded since is looked for: a question carries what was excluded then", () => {
		const chat = [user("One", { excluded: "Private\nold" }), result("# Private/Diary.md\nx"), user("Two", { excluded: "Old" }), result("# Private/Diary.md\nx"), user("Yes, continue", { nudge: true }), result("# Private/Diary.md\nx"), user("Three", { excluded: "private/\nOld" }), result("# Private/Diary.md\nx")];
		const out = sent(chat, ["Private", "Old"]).map((m) => m.content === LEFT_OUT);
		expect(out).toEqual([false, false, false, true, false, true, false, false]);
		expect(sent(chat.slice(0, 2), ["Private", "Old"])[1]).toBe(chat[1]);
	});

	it("is not sent by the assistant with the next question; what a tool says in the turn itself is", async () => {
		const config: AgentConfig = { model: "fake", numCtx: 32768, temperature: 0, keepAlive: "30m", maxIterations: 4, maxToolResultChars: 4000, autoApprove: false, autoContinue: true, extraSystemPrompt: "", citations: "off" };
		const ollama = new FakeOllama([{ content: "It rained." }, { tool: "read_note", args: { path: "Private/Diary.md" } }, { content: "I cannot see it." }]);
		let scope = "";
		const agent = new Agent({ client: ollama.asClient(), vault: new FakeVault({ "Ideas/Plan.md": "x" }), tools: ALL_TOOLS, search: async () => [], approve: async () => "approve", getConfig: () => config, scope: () => scope });
		const chat = newConversation();
		await agent.run(chat, `What does this say?${attached("Private/Diary.md", "secret")}`, {});
		scope = "Private";
		await agent.run(chat, "And what else does it say?", {});
		expect(JSON.stringify(ollama.requests[0].messages)).toContain("secret");
		expect(JSON.stringify(ollama.requests.slice(1).map((r) => r.messages))).not.toContain("secret");
		expect(ollama.requests.at(-1)!.messages.at(-1)!.content).toContain("Private/Diary");
		expect(chat.messages[0].content).toContain("secret");
		expect(chat.messages.filter((m) => m.role === "user").map((m) => m.excluded)).toEqual(["", "Private"]);
	});
});
