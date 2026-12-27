import type { SelectionEdit } from "./edit-selection";

/**
 * Messages sent while the model is busy. They used to be dropped without a word; now they wait
 * here, in the order they were sent, and go out one by one when the running turn has ended. Stop
 * (and a turn that fails) hands them back to the message box instead of sending them: nothing the
 * user typed is lost, and nothing is sent that they may no longer want. Pure: no DOM.
 */

export interface QueuedMessage {
	id: number;
	text: string;
	/** Whether notes linked in the text are attached when it is sent (off for prompts that only list notes). */
	attach: boolean;
	/** Vault paths of images attached in the composer. */
	images: string[];
	/** "Look further" under a quick answer: sent to the whole assistant. */
	thorough?: boolean;
	/** For a message about "this note": the note that was open when it was sent, null when none was. Another may be open by the time the model is free. */
	openNote?: string | null;
	/** An edit of selected text, with its place in the note. `text` asks the whole assistant for the same, and is what goes back into the message box. */
	edit?: SelectionEdit;
	/** What of the text the user said themselves, when a prompt put text of a note into it (see `FilledPrompt`). */
	typed?: string;
	/** The setting *Excluded folders* when it was written (`ChatMessage.excluded`): it is not sent by itself once more is excluded. */
	excluded?: string;
}

export class MessageQueue {
	private items: QueuedMessage[] = [];
	private nextId = 1;

	get size(): number {
		return this.items.length;
	}

	/** The waiting messages, first to be sent first. */
	get list(): readonly QueuedMessage[] {
		return this.items;
	}

	add(text: string, attach = true, images: string[] = [], thorough = false, more: Pick<QueuedMessage, "openNote" | "edit" | "typed" | "excluded"> = {}): QueuedMessage {
		const item: QueuedMessage = { id: this.nextId++, text, attach, images, ...(thorough ? { thorough } : {}), ...(more.openNote !== undefined ? { openNote: more.openNote } : {}), ...(more.edit ? { edit: more.edit } : {}), ...(more.typed !== undefined ? { typed: more.typed } : {}), ...(more.excluded !== undefined ? { excluded: more.excluded } : {}) };
		this.items.push(item);
		return item;
	}

	/** Takes the next message to send off the queue, or null when none waits. */
	next(): QueuedMessage | null {
		return this.items.shift() ?? null;
	}

	/** Puts a message that could not be sent after all back at the front, so the order holds. */
	putBack(item: QueuedMessage): void {
		this.items.unshift(item);
	}

	/** Takes one message out of the queue (the user took it back). */
	remove(id: number): QueuedMessage | null {
		const at = this.items.findIndex((i) => i.id === id);
		return at < 0 ? null : this.items.splice(at, 1)[0];
	}

	/** Empties the queue and returns what was waiting, in order. */
	clear(): QueuedMessage[] {
		const all = this.items;
		this.items = [];
		return all;
	}
}

/**
 * What of a message out of the message box the person said themselves, when it is not all of it: messages were put back there that
 * they had not typed all of. They may have changed those, or deleted them.
 */
export function typedOf(message: string, returned: readonly { text: string; typed: string }[]): string | undefined {
	let typed = message;
	for (const { text, typed: own } of returned) {
		if (typed.includes(text)) typed = typed.replace(text, () => own);
		else {
			// It was changed in the box: a line that was the note's and still is.
			const ownLines = new Set(own.split("\n").map((line) => line.trim()));
			const taken = new Set(text.split("\n").map((line) => line.trim()).filter((line) => line && !ownLines.has(line)));
			typed = typed.split("\n").filter((line) => !taken.has(line.trim())).join("\n");
		}
	}
	return typed === message ? undefined : typed;
}

/**
 * The text for the message box when queued messages are handed back: the queued ones in the order
 * they were sent, then whatever was being typed, one per paragraph.
 */
export function restoredDraft(returned: readonly Pick<QueuedMessage, "text">[], current: string): string {
	return [...returned.map((m) => m.text.trim()), current.trim()].filter((s) => s.length > 0).join("\n\n");
}

/**
 * The text for the message box when a command puts something into it while a message is being
 * typed there: the new text, then the draft, so the draft reads on from it ("About [[Note]]: " and
 * the question that was half typed). The draft alone when there is nothing to add, or when it
 * already begins with the new text (the same entry used twice).
 */
export function withDraft(text: string, draft: string): string {
	if (!draft.trim()) return text;
	if (!text || draft.startsWith(text)) return draft;
	return text + draft;
}

/** One line of a queued message for the list above the message box. */
export function queuePreview(text: string, max = 120): string {
	const line = text.replace(/\s+/g, " ").trim();
	return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
}
