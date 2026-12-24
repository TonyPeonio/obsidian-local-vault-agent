import { describe, expect, it } from "vitest";
// @ts-expect-error A plain script, without types.
import * as script from "../scripts/bench-quick-verdict.mjs";

interface Reply {
	question: string;
	answerable: boolean;
	right: boolean;
	gaveUp: boolean;
	notClose: boolean;
	first: number;
	total: number;
}
interface Verdict {
	first: { quick: number; full: number };
	right: { quick: number; full: number; of: number };
	honest: { quick: number; full: number; of: number };
	handedOn: number;
	a: boolean;
	b: boolean;
	c: boolean;
}
const { pairs, verdict } = script as { pairs(q: { replies: Reply[] }, f: { replies: Reply[] }): object[]; verdict(p: object[]): Verdict };

const reply = (question: string, more: Partial<Reply> = {}): Reply => ({ question, answerable: true, right: true, gaveUp: false, notClose: false, first: 10, total: 15, ...more });
const judge = (quick: Reply[], full: Reply[]) => verdict(pairs({ replies: quick }, { replies: full }));
const slow = { first: 60, total: 80 };

describe("the verdict on quick answers", () => {
	it("meets all three rules when it is faster and as good", () => {
		expect(judge([reply("A?"), reply("B?", { answerable: false })], [reply("A?", slow), reply("B?", { answerable: false, ...slow })])).toMatchObject({ a: true, b: true, c: true, handedOn: 0 });
	});

	it("counts a question that is handed on as the user meets it: both waits, and the whole assistant's answer", () => {
		const right = judge([reply("A?", { right: false, gaveUp: true })], [reply("A?", slow)]);
		expect(right.first).toEqual({ quick: 75, full: 60 });
		expect(right).toMatchObject({ a: false, b: true, handedOn: 1 });
		// Giving up on a question without an answer is no merit when the whole assistant then makes one up.
		const madeUp = judge([reply("B?", { answerable: false, gaveUp: true })], [reply("B?", { answerable: false, right: false, ...slow })]);
		expect(madeUp.honest).toEqual({ quick: 0, full: 0, of: 1 });
	});

	it("fails on one right answer fewer, on one more made up, and on more than half the time", () => {
		expect(judge([reply("A?", { right: false })], [reply("A?", slow)])).toMatchObject({ a: true, b: false, c: true });
		expect(judge([reply("B?", { answerable: false, right: false })], [reply("B?", { answerable: false, ...slow })])).toMatchObject({ b: true, c: false });
		expect(judge([reply("A?", { first: 30 })], [reply("A?", slow)]).a).toBe(true);
		expect(judge([reply("A?", { first: 31 })], [reply("A?", slow)]).a).toBe(false);
	});

	it("compares each round with the same round, and refuses when one was not asked", () => {
		const full = [reply("A?", { right: true, ...slow }), reply("A?", { right: false, ...slow })];
		expect(judge([reply("A?", { gaveUp: true }), reply("A?", { gaveUp: true })], full).right).toEqual({ quick: 1, full: 1, of: 2 });
		expect(() => judge([reply("A?"), reply("C?")], full)).toThrow("C?");
	});
});
