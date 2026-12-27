import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { keyPressed, pointerPressed, stillTyping } from "../src/typing";

/** Whether a diff that opens now would take a key that was meant for something else (src/typing.ts). */

type Key = Parameters<typeof keyPressed>[0];
const note = { tagName: "DIV", isContentEditable: true } as unknown as EventTarget;
const box = { tagName: "TEXTAREA", isContentEditable: false, isConnected: true, value: "a" };
const button = { tagName: "BUTTON", isContentEditable: false } as unknown as EventTarget;
const press = (key: string, target: unknown = note, more: Partial<Key> = {}) => keyPressed({ key, ctrlKey: false, metaKey: false, altKey: false, target: target as EventTarget | null, ...more });

describe("someone is typing", () => {
	beforeEach(() => {
		vi.useFakeTimers();
		pointerPressed();
		box.value = "a";
		box.isConnected = true;
	});
	afterEach(() => vi.useRealTimers());

	it("after a sign in a note or a box, for as long as a pause in a sentence", () => {
		for (const target of [note, box]) {
			press("a", target);
			expect(stillTyping()).toBe(true);
			vi.advanceTimersByTime(3900);
			expect(stillTyping()).toBe(true);
			vi.advanceTimersByTime(200);
			expect(stillTyping()).toBe(false);
		}
	});

	it("also when a sign is taken back, is being put together, or needs AltGr", () => {
		for (const [key, more] of [["Backspace", {}], ["Dead", {}], ["Process", {}], ["@", { ctrlKey: true, altKey: true }], [" ", {}]] as const) {
			pointerPressed();
			press(key, note, more);
			expect(stillTyping(), key).toBe(true);
		}
	});

	it("not after a shortcut, a key that writes nothing, or a key on a button", () => {
		press("s", note, { ctrlKey: true });
		press("s", note, { metaKey: true });
		for (const key of ["ArrowDown", "Shift", "Control", "Tab", "F5", "PageUp"]) press(key);
		press("a", button);
		press("a", null);
		expect(stillTyping()).toBe(false);
	});

	it("not once they sent it, left it or clicked: what opens then is the answer to that", () => {
		const sent = () => (press("Enter", box), (box.value = ""));
		// (A command was chosen from the palette, a dialog was left.)
		const gone = (key: string) => () => (press(key, box), (box.isConnected = false));
		for (const end of [sent, gone("Enter"), gone("Escape"), pointerPressed, () => press("Enter", button)]) {
			box.value = "a";
			box.isConnected = true;
			press("a", box);
			end();
			expect(stillTyping()).toBe(false);
		}
	});

	it("after Enter as well when that begins a new line, takes a word from an input method, or picks from a list", () => {
		for (const enter of [() => press("Enter"), () => press("Enter", box, { shiftKey: true }), () => press("Enter", box, { isComposing: true }), () => press("Enter", box), () => press("Escape", box), () => press("Escape")]) {
			press("a", box);
			enter();
			expect(stillTyping()).toBe(true);
		}
	});
});
