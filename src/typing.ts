/**
 * Whether someone is in the middle of typing. A diff can open at any moment while a person writes in a
 * note or in the message box, and it takes the keyboard: the Enter or Space that was meant for the text
 * would be an answer to a change nobody has read. No Obsidian imports.
 */

/** A pause for thought in the middle of a sentence is about as long. */
const PAUSE_MS = 4000;

type Key = Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "altKey" | "target"> & Partial<Pick<KeyboardEvent, "shiftKey" | "isComposing">>;

/** When the last key was pressed that wrote something, or null when whatever was typed is finished. */
let typedAt: number | null = null;
/** The field in which Enter or Esc was pressed last. What was typed there is finished once the field is empty or gone: the message was sent, the command chosen. */
let left: HTMLInputElement | null = null;

/** How often a pointer was pressed. */
let presses = 0;
export const pointerPresses = (): number => presses;

/** To be told of every key pressed in a window of Obsidian. */
export function keyPressed(e: Key): void {
	const el = e.target as Partial<HTMLElement> | null;
	const field = /^(?:input|textarea)$/i.test(el?.tagName ?? "");
	const note = el?.isContentEditable === true;
	const ends = (e.key === "Enter" || e.key === "Escape") && !e.isComposing;
	// Enter on a button is a click on it.
	if (!field && !note) {
		if (ends && /^(?:button|a)$/i.test(el?.tagName ?? "")) typedAt = null;
		return;
	}
	if (ends && field && !e.shiftKey) {
		left = el as HTMLInputElement;
		return;
	}
	// Enter begins a new line in a note, and takes a word from an input method. That is when people pause, and go on.
	if (writes(e) || e.key === "Enter") {
		typedAt = Date.now();
		left = null;
	}
}

/** A click is something else than typing: what opens after it was asked for. */
export function pointerPressed(): void {
	presses++;
	typedAt = null;
}

export function stillTyping(): boolean {
	if (left && (!left.isConnected || left.value === "")) return false;
	return typedAt !== null && Date.now() - typedAt < PAUSE_MS;
}

/** A sign (with AltGr as well, which some systems report as Ctrl and Alt), a sign that is still being put together, or one that is taken back. */
function writes({ key, ctrlKey, metaKey, altKey }: Key): boolean {
	if (key.length === 1) return !metaKey && (!ctrlKey || altKey);
	return key === "Backspace" || key === "Dead" || key === "Process" || key === "Unidentified";
}
