/**
 * Whether someone is in the middle of typing. A diff can open at any moment while a person writes in a
 * note or in the message box, and it takes the keyboard: the Enter or Space that was meant for the text
 * would be an answer to a change nobody has read. No Obsidian imports.
 */

/** A pause for thought in the middle of a sentence is about as long. */
const PAUSE_MS = 4000;

/** When the last key was pressed that wrote something, or null when whatever was typed is finished. */
let typedAt: number | null = null;

/** To be told of every key pressed in a window of Obsidian. */
export function keyPressed(e: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "altKey" | "target">): void {
	// Enter ends what was typed: a message, a command's name, a line. So does Esc.
	if (e.key === "Enter" || e.key === "Escape") typedAt = null;
	else if (writes(e) && takesText(e.target)) typedAt = Date.now();
}

/** A click is something else than typing: what opens after it was asked for. */
export function pointerPressed(): void {
	typedAt = null;
}

export function stillTyping(): boolean {
	return typedAt !== null && Date.now() - typedAt < PAUSE_MS;
}

/** A sign (with AltGr as well, which some systems report as Ctrl and Alt), a sign that is still being put together, or one that is taken back. */
function writes({ key, ctrlKey, metaKey, altKey }: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "altKey">): boolean {
	if (key.length === 1) return !metaKey && (!ctrlKey || altKey);
	return key === "Backspace" || key === "Dead" || key === "Process" || key === "Unidentified";
}

function takesText(target: EventTarget | null): boolean {
	const el = target as Partial<HTMLElement> | null;
	return !!el && (el.isContentEditable === true || /^(?:input|textarea)$/i.test(el.tagName ?? ""));
}
