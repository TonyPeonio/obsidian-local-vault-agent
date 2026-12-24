import { describe, expect, it } from "vitest";
import { AUTO_CONTINUE_TEXT } from "../src/agent";
import { withImages } from "../src/composer-images";
import { changesSince, lastQuestion, questionText } from "../src/edit-question";
import { ATTACHED_OPENING } from "../src/mentions";
import type { ChatMessage } from "../src/types";

const ask = (content: string, more: Partial<ChatMessage> = {}): ChatMessage => ({ role: "user", content, context: "Today is Thursday.", ...more });
const answer = (content = "Yes.", more: Partial<ChatMessage> = {}): ChatMessage => ({ role: "assistant", content, ...more });
const tool = (changes?: number[]): ChatMessage => ({ role: "tool", content: "ok", tool_name: "edit_note", ...(changes ? { changes } : {}) });

describe("the question that can be edited", () => {
	it("is the last one, with or without an answer", () => {
		expect(lastQuestion([])).toBe(-1);
		expect(lastQuestion([ask("A?")])).toBe(0);
		expect(lastQuestion([ask("A?"), answer(), ask("B?"), answer()])).toBe(2);
	});

	it("is the user's, not a line the agent sent for them, and the whole turn goes with it", () => {
		const turn = [ask("A?"), answer(), ask("Fix the links"), answer("", { tool_calls: [] }), tool([4, 5]), answer("Shall I?"), ask(AUTO_CONTINUE_TEXT), tool([6]), ask("Your reply was cut", { nudge: true }), answer("Done.")];
		expect(lastQuestion(turn)).toBe(2);
		expect(changesSince(turn, 2)).toEqual([4, 5, 6]);
		expect(changesSince(turn, 7)).toEqual([6]);
	});

	it("is none when something stands after it that the new answer would not replace", () => {
		const before = [ask("A?"), answer()];
		expect(lastQuestion([...before, { role: "user", content: "/find gantry", aside: true }, answer("…", { aside: true })])).toBe(-1);
		expect(lastQuestion([...before, { role: "user", content: "/help", about: true }, answer("…", { about: true })])).toBe(-1);
		// `/garden`, a quiz answer: written by the plugin, so without a context.
		expect(lastQuestion([...before, { role: "user", content: "Suggest improvements" }, answer("…")])).toBe(-1);
	});

	it("goes back into the box as it was typed, without an attached note", () => {
		expect(questionText(ask(`Summarize [[Plan]]${ATTACHED_OPENING} the following note to this message. secret`))).toBe("Summarize [[Plan]]");
	});

	it("is none when it came with a picture", () => {
		expect(lastQuestion([ask(withImages("What is this?", [{ path: "a.png", text: "a cat" }], 100)), answer()])).toBe(-1);
	});
});
