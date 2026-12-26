import { describe, expect, it } from "vitest";
import { AUTO_CONTINUE_TEXT, QUESTION_FOLLOW_THROUGH_TEXT } from "../src/agent";
import { conversationToMarkdown } from "../src/transcript";
import type { ChatMessage } from "../src/types";

describe("conversationToMarkdown", () => {
	it("renders user, assistant, tool calls and results", () => {
		const messages: ChatMessage[] = [
			{ role: "user", content: "find my notes on gantry" },
			{ role: "assistant", content: "", tool_calls: [{ function: { name: "search_notes", arguments: { query: "gantry" } } }] },
			{ role: "tool", tool_name: "search_notes", content: '[\n {"path": "Projects/Chess Robot.md"}\n]' },
			{ role: "user", content: AUTO_CONTINUE_TEXT },
			{ role: "assistant", content: "It is in [[Projects/Chess Robot]].", thinking: "hidden" },
		];
		const md = conversationToMarkdown(messages);
		expect(md).toContain("**You:** find my notes on gantry");
		expect(md).toContain('> tool: search_notes {"query":"gantry"}');
		expect(md).toContain("> ↳ search_notes: [");
		expect(md).toContain("_(auto-continued");
		expect(md).toContain("**Agent:**\nIt is in [[Projects/Chess Robot]].");
		expect(md).not.toContain("hidden");
	});
	it("does not say of a line the agent sent itself that the person wrote it", () => {
		const md = conversationToMarkdown([{ role: "user", content: "Why?" }, { role: "user", content: QUESTION_FOLLOW_THROUGH_TEXT }, { role: "user", content: "Go on.", nudge: true }]);
		expect(md.match(/\*\*You:\*\*/g)).toHaveLength(1);
		expect(md).toContain("_(Go on.)_");
	});

	it("is empty for an empty conversation", () => {
		expect(conversationToMarkdown([])).toBe("");
	});
});
