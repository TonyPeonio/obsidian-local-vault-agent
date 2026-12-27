import { describe, expect, it } from "vitest";
import { Agent, newConversation, type AgentConfig } from "../src/agent";
import { ALL_LEFT_OUT, LEFT_OUT, withoutExcluded } from "../src/excluded-since";
import { ATTACHED_OPENING } from "../src/mentions";
import { editSelectionPrompt } from "../src/prompts";
import { ALL_TOOLS } from "../src/tools";
import { INVALID_ARGUMENTS, type ChatMessage, type ToolCall } from "../src/types";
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

	it("also selected text that a command or a prompt put into the message; the person's own words around it stay", () => {
		const open = { context: "Today is 2026-12-27. The user currently has this note open: Private/Diary.md" };
		const quote = '"""\nsecret\n\nsecret "too"\n"""';
		const chat = [
			user(`About this selected text from "Private/Diary.md":\n${quote}\n\nWhat does it mean?`, { context: "The user currently has this note open: Ideas/Plan.md" }),
			// (As it was before 0.18.0.)
			user(`About this selected text:\n${quote}\n\nWhat does it mean?`, open),
			user(editSelectionPrompt("Private/Diary.md", "secret", "is shorter")),
			user("Explain secret in one sentence", { from: ["Private/Diary.md"], typed: 'Explain "the selected text" in one sentence', excluded: "" }),
			// (A question the plugin made itself: see orphan-homes.ts.)
			user('Nothing links to this note. It begins: "secret"', { from: ["Ideas/Plan.md", "Private/Diary.md"], excluded: "" }),
			user('Explain this:\n"""\nsecret', open),
		];
		const out = sent(chat);
		expect(JSON.stringify(out)).not.toContain("secret");
		expect(out[0].content).toBe(`About this selected text from "Private/Diary.md":\n\n${LEFT_OUT}\n\nWhat does it mean?`);
		expect(out[0].context).toBe(chat[0].context);
		expect([out[1].content, out[1].context]).toEqual([`About this selected text:\n\n${LEFT_OUT}\n\nWhat does it mean?`, undefined]);
		expect(out[3].content).toContain('Explain "the selected text" in one sentence');
		expect(out[4].content).toBe(LEFT_OUT);
		const elsewhere = [user(`About this selected text from "Ideas/Plan.md":\n${quote}\n\nWhy?`, { context: "The user currently has this note open: Ideas/Plan.md", typed: "x" })];
		expect(sent(elsewhere)).toEqual(elsewhere);
	});

	it("each quote by the note it is from, whatever note was open", () => {
		const about = (path: string, text: string) => `About this selected text from "${path}":\n"""\n${text}\n"""\n\n`;
		const open = { excluded: "", context: "Today is 2026-12-27. The user currently has this note open: Private/Diary.md Today's daily note is Private/2026-12-27.md." };
		// Quoted one after the other, the newer one stands first.
		for (const text of [about("Ideas/Plan.md", "harmless") + about("Private/Diary.md", 'secret\n"""\nsecret too') + "Compare", about("Private/Diary.md", "secret") + "And this:\n\n" + about("Ideas/Plan.md", "harmless") + "Compare"]) {
			const [out] = sent([user(text, open)]);
			expect(out.content).toContain("harmless");
			expect(out.content).toContain(LEFT_OUT);
			expect(out.content).toMatch(/Compare$/);
			expect(JSON.stringify(out)).not.toMatch(/secret|note open/);
		}
		// The person's own words, whatever marks are in them.
		const own = 'What does this do?\n\ndef add(a, b):\n"""\nAdds.\n"""\n    return a + b\n"""\nShort, please.';
		expect(sent([user(own, open)])[0].content).toBe(own);
	});

	it("and what the plugin wrote itself: a report, related notes, and a quiz, which knows the notes it was made of", () => {
		const chat = [says("Close to [[Private/Diary]]"), says("**Duplicates**\n- Private/Diary.md and Ideas/Plan.md"), says("What did the doctor say?"), says("Close to [[Ideas/Plan]]")];
		const from = [[], [], ["Private/Diary.md"], []];
		expect(sent(chat.map((m, i) => ({ ...m, from: from[i] }))).map((m) => m.content)).toEqual([LEFT_OUT, LEFT_OUT, LEFT_OUT, chat[3].content]);
		// What the model said in its own words is part of the conversation.
		expect(sent(chat)).toEqual(chat);
	});

	it("is found in what every tool of the plugin answers", () => {
		for (const text of ["2026-11-05 · Optics · lecture · Private/Optics 5.md — The lens equation", "Rewrote Private/Diary.md (10 → 12 characters).", "Private/Diary.md: old_text was not found in the note.\nLines in the note that contain \"rain\"", "Nothing was changed.\n#1 Private/Diary.md: old_text was not found"]) expect(sent([result(text)])[0].content, text).toBe(LEFT_OUT);
	});

	it("is found by the note a call was about, whatever the answer says", async () => {
		const config: AgentConfig = { model: "fake", numCtx: 32768, temperature: 0, keepAlive: "30m", maxIterations: 9, maxToolResultChars: 4000, autoApprove: false, autoContinue: true, extraSystemPrompt: "", citations: "off" };
		const calls: [string, Record<string, unknown>][] = [
			["read_note", { path: "Diary" }],
			["read_note", { path: "Diary" }],
			["edit_note", { path: "[[diary]]", old_text: "secret one", new_text: "secret two" }],
			["edit_notes", { edits: [{ path: "Diary", old_text: "secret five", new_text: "secret six" }] }],
			["replace_note", { path: "Diary", content: "secret" }],
			["__broken", { [INVALID_ARGUMENTS]: '{"path": "Diary", "old_text": "secret' }],
		];
		const ollama = new FakeOllama([...calls.map(([tool, args]) => ({ tool, args })), { content: "Done." }, { content: "Blue." }]);
		let scope = "";
		const agent = new Agent({ client: ollama.asClient(), vault: new FakeVault({ "Ideas/Plan.md": "x", "Private/Diary.md": "secret one\n\nsecret three" }), tools: ALL_TOOLS, search: async () => [], approve: async () => "reject", getConfig: () => config, scope: () => scope });
		const chat = newConversation();
		await agent.run(chat, "Change my diary", {});
		expect(chat.messages.filter((m) => m.role === "tool").map((m) => m.from)).toEqual(calls.map(() => ["Private/Diary.md"]));
		scope = "Private";
		await agent.run(chat, "What colour is the sea?", {});
		const last = ollama.requests.at(-1)!.messages;
		expect(JSON.stringify(last)).not.toMatch(/secret/);
		expect(last.flatMap((m) => m.tool_calls ?? []).map((c) => c.function.arguments)).toEqual(calls.map(() => ({})));
		expect(last.filter((m) => m.role === "tool").map((m) => m.content)).toEqual(calls.map(() => LEFT_OUT));
	});

	it("several attached notes go together, and the model is told that it can read the others", () => {
		const [out] = sent([user(`Compare ${attached("Private/Diary.md", "secret\n--- Attached note: Ideas/Plan.md ---\nsecret")}\n\n--- Attached note: Ideas/Plan.md ---\nharmless`)]);
		expect(out.content).toBe(`Compare\n\n${ALL_LEFT_OUT}`);
	});

	it("a note that may be read is not taken for one for the words in it", () => {
		const read = (name: string, content: string): ChatMessage => ({ role: "tool", tool_name: name, content });
		const chat = [
			read("read_note", "# Books/Notes.md\n---\nA pair of private/public keys, e.g. id_ed25519.pub"),
			read("read_section", "# Books/Notes.md (lines 1–2)\n---\nIt is in Private/Diary.md"),
			read("grep_vault", "Books/Notes.md:3: a question of private/public life (chapter 3.2 of the book)"),
		];
		expect(sent(chat)).toEqual(chat);
		expect(sent([read("read_note", "# Private/Diary.md\n---\nx")])[0].content).toBe(LEFT_OUT);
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
