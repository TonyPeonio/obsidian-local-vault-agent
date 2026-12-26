import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { keyPressed, pointerPressed, stillTyping } from "../src/typing";

/** Whether a diff that opens now would take a key that was meant for something else (src/typing.ts). */

type Key = Parameters<typeof keyPressed>[0];
const note = { tagName: "DIV", isContentEditable: true } as unknown as EventTarget;
const box = { tagName: "TEXTAREA", isContentEditable: false } as unknown as EventTarget;
const button = { tagName: "BUTTON", isContentEditable: false } as unknown as EventTarget;
const press = (key: string, target: EventTarget | null = note, more: Partial<Key> = {}) => keyPressed({ key, ctrlKey: false, metaKey: false, altKey: false, target, ...more });

describe("someone is typing", () => {
	beforeEach(() => {
		vi.useFakeTimers();
		pointerPressed();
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
		for (const end of [() => press("Enter", box), () => press("Escape", box), pointerPressed]) {
			press("a", box);
			end();
			expect(stillTyping()).toBe(false);
		}
	});
});
