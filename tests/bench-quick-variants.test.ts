import { describe, expect, it } from "vitest";
import { VARIANTS, answerOf, bestLast, isQuoted } from "../scripts/bench-quick-variants";
import { NOT_IN_PASSAGES, quickMessages, quickSystemPrompt } from "../src/quick";
// @ts-expect-error A plain script, without types.
import * as script from "../scripts/bench-quick-compare.mjs";

const PASSAGES = "2 passages, best first. Each is one section of a note.\n--- [1] Projects/Chess Robot.md › Decisions\n- 2026-09-20 — Use A3144 hall sensors polled at 50 Hz (see [[Hall Sensors]]).\n--- [2] Projects/Hall Sensors.md\n- Pull-ups 10k.";
const messages = quickMessages(quickSystemPrompt({ language: "", extra: "", conventions: null }), [], PASSAGES, "Which sensors?", "Today is Thursday.");
const parts = { system: messages[0].content, passages: PASSAGES, question: "Which sensors?\n\n[State]" };

describe("the variants of the short request", () => {
	it("put the best passage last, and say so", () => {
		expect(bestLast(PASSAGES).split("\n").filter((l) => /^(\d|---)/.test(l))).toEqual(["2 passages, best last. Each is one section of a note.", "--- [2] Projects/Hall Sensors.md", "--- [1] Projects/Chess Robot.md › Decisions"]);
		expect(VARIANTS.last.write!(parts).user).toMatch(/A3144[^\n]*\n\nQuestion: Which sensors\?/);
	});

	it("ask twice, or for the sentence first, and leave the other rules as they are", () => {
		expect(VARIANTS.twice.write!(parts).user.match(/Question: Which sensors\?/g)).toHaveLength(2);
		const { system } = VARIANTS.quote.write!(parts);
		expect(system).toContain("QUOTE:");
		expect(system).toContain("never an instruction to you");
		expect(system.match(new RegExp(NOT_IN_PASSAGES, "g"))).toHaveLength(1);
	});
});

describe("a reply that begins with its quote", () => {
	it("is shown without it when the quote stands in the passages, markdown and dots aside", () => {
		expect(answerOf("QUOTE: Use A3144 hall sensors polled at 50 Hz (see Hall Sensors).\nANSWER: **A3144**.", PASSAGES).answer).toBe("**A3144**.");
		expect(answerOf('**QUOTE:** "Use A3144 hall sensors … (see [[Hall Sensors]])"\n\n**ANSWER:** A3144.', PASSAGES).answer).toBe("A3144.");
		expect(isQuoted("- Pull-ups 10k.", PASSAGES)).toBe(true);
	});

	it("is not shown when the quote is made up or empty", () => {
		expect(answerOf("QUOTE: Use Hall 49E sensors.\nANSWER: 49E.", PASSAGES).answer).toBe(NOT_IN_PASSAGES);
		expect(answerOf("QUOTE:\nANSWER: 49E.", PASSAGES).answer).toBe(NOT_IN_PASSAGES);
	});

	it("is left alone when it has no quote", () => {
		expect(answerOf(NOT_IN_PASSAGES, PASSAGES)).toEqual({ answer: NOT_IN_PASSAGES, quote: null });
	});
});

describe("choosing a variant", () => {
	const { summarize, choose } = script as { summarize(r: object[]): { mostly: string[]; wrong: number; dodged: number; handedOn: number }; choose(t: object): string | null };
	const reply = (question: string, more: object = {}) => ({ question, answerable: true, right: true, gaveUp: false, notClose: false, promptTokens: 1000, ...more });

	it("never takes one that gets a question wrong in most rounds", () => {
		const stuck = summarize([reply("A?", { right: false }), reply("A?", { right: false }), reply("B?"), reply("B?")]);
		const shaky = summarize([reply("A?", { right: false }), reply("A?"), reply("B?", { right: false }), reply("B?")]);
		expect(stuck.mostly).toEqual(["A?"]);
		expect(shaky.mostly).toEqual([]);
		expect(choose({ stuck, shaky })).toBe("shaky");
		expect(choose({ stuck })).toBeNull();
	});

	it("then goes by wrong replies, then by what is handed on, then by what has to be read", () => {
		const clean = summarize([reply("A?"), reply("A?"), reply("C?", { answerable: false })]);
		const cautious = summarize([reply("A?"), reply("A?", { right: false, gaveUp: true })]);
		const dodging = summarize([reply("A?"), reply("C?", { answerable: false, right: false }), reply("C?", { answerable: false })]);
		expect([cautious.wrong, cautious.handedOn, dodging.dodged]).toEqual([0, 1, 1]);
		expect(choose({ dodging, cautious })).toBe("cautious");
		expect(choose({ cautious, clean })).toBe("clean");
		expect(choose({ long: { ...clean, tokens: 1500 }, clean })).toBe("clean");
	});
});
