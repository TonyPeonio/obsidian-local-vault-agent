import { describe, expect, it } from "vitest";
import { Agent, AUTO_CONTINUE_TEXT, compactHistory, fitHistory, historyBudget, newConversation, type AgentConfig } from "../src/agent";
import { EARLIER_CHARS, keepEarlier, wholeChat } from "../src/earlier";
import { ATTACHED_OPENING, attachMentions } from "../src/mentions";
import { chatFile, describeChat, matchPastChats, parseChat } from "../src/past-chats";
import { ALL_TOOLS } from "../src/tools";
import { conversationToMarkdown } from "../src/transcript";
import type { ChatMessage } from "../src/types";
import { FakeOllama, FakeVault } from "./fakes";
import { each, type Random } from "./random";

/** The beginning of a long chat: the model no longer gets it, the person still has it. */

const ask = (content: string, more: Partial<ChatMessage> = {}): ChatMessage => ({ role: "user", content, ...more });
const answer = (content: string): ChatMessage => ({ role: "assistant", content });
const result = (content: string): ChatMessage => ({ role: "tool", content, tool_name: "t" });

/** `fitHistory` and `compactHistory` as they were when what was cut was thrown away. */
function fittedBefore(messages: ChatMessage[], budget: number): void {
	const size = (m: ChatMessage) => m.content.length + (m.context?.length ?? 0) + (m.thinking?.length ?? 0) + (m.tool_calls ? JSON.stringify(m.tool_calls).length : 0);
	const starts = (m: ChatMessage) => m.role === "user" && !m.nudge;
	let total = messages.reduce((n, m) => n + size(m), 0);
	if (total <= budget) return;
	const target = budget * 0.75;
	for (let i = 0, last = messages.findLastIndex(starts); i < last && total > target; i++) {
		const m = messages[i];
		if (m.role !== "tool" || m.content.length <= 500) continue;
		const before = m.content.length;
		m.content = m.content.slice(0, 400) + "\n[earlier tool result shortened]";
		total -= before - m.content.length;
	}
	while (total > target && messages.length > 1) {
		const first = messages.findIndex(starts);
		const next = messages.findIndex((m, i) => i > first && starts(m));
		if (next < 0) break;
		total -= messages.splice(0, next).reduce((n, m) => n + size(m), 0);
	}
	const start = messages.findLastIndex(starts);
	const current = messages.map((m, i) => (i > start && m.role === "tool" ? i : -1)).filter((i) => i >= 0);
	for (let k = 0; k < current.length - 2 && total > target; k++) {
		const m = messages[current[k]];
		if (m.content.length <= 750) continue;
		const before = m.content.length;
		m.content = m.content.slice(0, 600) + "\n[earlier result in this turn shortened to save context; call the tool again if you still need it]";
		total -= before - m.content.length;
	}
	while (messages.length && messages[0].role !== "user") messages.shift();
}
function compactedBefore(messages: ChatMessage[], numCtx: number): void {
	for (const m of messages) if (m.role === "assistant" && m.thinking) delete m.thinking;
	fittedBefore(messages, historyBudget(numCtx));
	while (messages.length && messages[0].role !== "user") messages.shift();
}

function conversation(r: Random): ChatMessage[] {
	const text = (max: number) => `${r.pick(["gantry", "belt", "24V"])} is here. `.repeat(1 + r.below(max / 15));
	return [
		...(r.chance(5) ? [result("no call belongs to this")] : []),
		...r
			.many(1, 6, () => [
				ask(text(400), r.chance(2) ? { context: text(100) } : {}),
				...r.many(0, 4, (): ChatMessage => (r.chance(4) ? ask(AUTO_CONTINUE_TEXT, { nudge: true }) : r.chance(2) ? result(text(r.pick([90, 760, 3000]))) : { ...answer(text(900)), ...(r.chance(3) ? { thinking: text(300) } : {}) })),
			])
			.flat(),
	];
}

describe("what is cut from a conversation", () => {
	it("is handed over whole and in order, and what the model still gets is what it always got", () =>
		each(1500, (r) => {
			const before = conversation(r);
			const compact = r.chance(2);
			const limit = compact ? 512 + r.below(6000) : 1500 + r.below(12_000);
			const now = structuredClone(before);
			const then = structuredClone(before);
			const cut: ChatMessage[] = [];
			if (compact) {
				compactHistory(now, limit, (gone) => cut.push(...gone));
				compactedBefore(then, limit);
			} else {
				fitHistory(now, limit, undefined, (gone) => cut.push(...gone));
				fittedBefore(then, limit);
			}
			expect(now).toEqual(then);
			// Nothing is missing and nothing is there twice (a tool's result may be shorter).
			const beginning = (m: ChatMessage) => [m.role, m.content.slice(0, 400)];
			expect([...cut, ...now].map(beginning)).toEqual(before.map(beginning));
		}));
});

const config: AgentConfig = { model: "fake", numCtx: 16384, temperature: 0, keepAlive: "30m", maxIterations: 4, maxToolResultChars: 12_000, autoApprove: false, autoContinue: true, extraSystemPrompt: "", citations: "off" };

describe("ten questions, each with a note, in a small window", () => {
	const question = (n: number) => `What are the three main points of [[Reading/Chapter ${n}]]?`;
	const numbers = Array.from({ length: 10 }, (_, i) => i + 1);
	const asked = (messages: ChatMessage[]) => messages.filter((m) => m.role === "user" && !m.nudge).map((m) => m.content.split(ATTACHED_OPENING)[0]);

	/** `forgets`: what was cut is thrown away after every turn, as it once was. */
	async function study(forgets = false) {
		const vault = new FakeVault(Object.fromEntries(numbers.map((n) => [`Reading/Chapter ${n}.md`, `# Chapter ${n}\n\n${"Some sentence of the chapter. ".repeat(260)}`])));
		const ollama = new FakeOllama(numbers.map((n) => ({ content: `Answer ${n}. ${Array.from({ length: 40 }, (_, i) => `Point ${i} of it is this.`).join(" ")}` })));
		const agent = new Agent({ client: ollama.asClient(), vault, tools: ALL_TOOLS, search: async () => [], approve: async () => "approve", getConfig: () => config, now: () => new Date(2026, 10, 5, 12) });
		const conv = newConversation();
		conv.id = "chat-study";
		for (const n of numbers) {
			await agent.run(conv, (await attachMentions(question(n), vault, 24_000)).message, {});
			if (forgets) delete conv.earlier;
		}
		return { conv, sent: ollama.requests.map((q) => JSON.stringify({ ...q, signal: undefined })) };
	}

	it("the chat has all ten, in order, with their answers", async () => {
		const { conv } = await study();
		expect(asked(conv.messages).length).toBeLessThan(5);
		expect(asked(wholeChat(conv))).toEqual(numbers.map(question));
		const copy = conversationToMarkdown(wholeChat(conv));
		for (const n of numbers) expect(copy).toContain(`Answer ${n}. Point 0 of it`);
	});

	it("what the model is sent is the same to the letter, and holds nothing of what was cut", async () => {
		const [keeps, forgets] = [await study(), await study(true)];
		expect(keeps.sent).toEqual(forgets.sent);
		const left = asked(keeps.conv.messages);
		for (const n of numbers) expect(keeps.sent.at(-1)!.includes(question(n)), question(n)).toBe(left.includes(question(n)));
	});

	it("saved and read again it still has them; its title is the first question and the filter finds every one", async () => {
		const { conv } = await study();
		const read = parseChat(chatFile({ ...conv, time: 5 }))!;
		expect(asked(wholeChat(read))).toEqual(numbers.map(question));
		expect(asked(read.messages)).toEqual(asked(conv.messages));
		const line = describeChat(read, 5)!;
		expect(line).toMatchObject({ title: "What are the three main points of Reading/Chapter 1?", asked: 10 });
		for (const n of numbers) expect(matchPastChats([line], `chapter ${n}]]`)).toHaveLength(1);
	});
});

describe("the file of a chat", () => {
	const messages = [ask("Which motor?"), answer("NEMA 17")];

	it("is the same as ever for a chat that was not cut", () => {
		const as017 = JSON.stringify({ id: "chat-a", time: 5, messages, usage: undefined });
		expect(chatFile({ id: "chat-a", time: 5, messages, usage: null })).toBe(as017);
		expect(chatFile({ id: "chat-a", time: 5, messages, earlier: [], usage: null })).toBe(as017);
		expect(parseChat(as017)).toEqual({ id: "chat-a", time: 5, messages, usage: null });
	});

	it("has what was cut in a field of its own, without thinking and pictures: a version that does not know it reads the rest", () => {
		const earlier = [ask("Which belt?", { images: ["AAAA"] }), { ...answer("GT2"), thinking: "hm" }];
		const file = JSON.parse(chatFile({ id: "chat-a", time: 5, messages, earlier })) as Record<string, unknown>;
		expect(file).toEqual({ id: "chat-a", time: 5, messages, earlier: [ask("Which belt?"), answer("GT2")] });
	});

	it("with a broken field for it is the chat without what is broken", () => {
		for (const earlier of [null, 7, "x", {}, [null, 4, {}]]) expect(parseChat(JSON.stringify({ id: "chat-a", messages, earlier }))).toEqual({ id: "chat-a", messages, usage: null });
		expect(parseChat(JSON.stringify({ messages, earlier: [null, ask("Which belt?")] }))?.earlier).toEqual([ask("Which belt?")]);
	});
});

describe("how much of it is kept", () => {
	const size = (ms: ChatMessage[]) => ms.reduce((n, m) => n + JSON.stringify(m).length, 0);
	const turn = (n: number): ChatMessage[] => [ask(`Question ${n}${ATTACHED_OPENING} a note) ${"copy ".repeat(400)}`), result(`Result ${n} ${"copy ".repeat(400)}`), answer(`Answer ${n}`)];

	it("everything, up to the limit", () => {
		const earlier: ChatMessage[] = [];
		for (let n = 0; n < 20; n++) keepEarlier(earlier, turn(n));
		expect(earlier).toEqual(Array.from({ length: 20 }, (_, n) => turn(n)).flat());
		expect(EARLIER_CHARS).toBe(1_000_000);
	});

	it("over it, the copies of notes go first, the oldest first, and every question and answer stays", () => {
		const earlier: ChatMessage[] = [];
		for (let n = 0; n < 20; n++) keepEarlier(earlier, turn(n), 30_000);
		expect(size(earlier)).toBeLessThanOrEqual(30_000);
		expect(earlier.filter((m) => m.role === "user").map((m) => m.content.split(ATTACHED_OPENING)[0])).toEqual(Array.from({ length: 20 }, (_, n) => `Question ${n}`));
		expect(earlier.filter((m) => m.role === "assistant")).toHaveLength(20);
		expect([earlier[0].content, earlier.at(-3)!.content]).toEqual(["Question 0", turn(19)[0].content]);
		expect(earlier[1].content).toBe(`${turn(0)[1].content.slice(0, 400)}\n[earlier tool result shortened]`);
	});

	it("when those are gone too, whole questions with their answers go, never the newest", () => {
		const earlier: ChatMessage[] = [];
		for (let n = 0; n < 50; n++) keepEarlier(earlier, [ask(`Question ${n} ${"word ".repeat(100)}`), ask("Go on.", { nudge: true }), answer(`Answer ${n}`)], 5000);
		expect(size(earlier)).toBeLessThanOrEqual(5000);
		expect(earlier[0].content).toMatch(/^Question 4\d /);
		expect(earlier.length % 3).toBe(0);
		expect(earlier.at(-1)).toEqual(answer("Answer 49"));
	});
});
