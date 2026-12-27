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
	/** The notes a prompt or a button of the plugin took text for it from (`ChatMessage.from`). */
	from?: string[];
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

	add(text: string, attach = true, images: string[] = [], thorough = false, more: Pick<QueuedMessage, "openNote" | "edit" | "typed" | "from"> = {}): QueuedMessage {
		const item: QueuedMessage = { id: this.nextId++, text, attach, images, ...(thorough ? { thorough } : {}), ...(more.openNote !== undefined ? { openNote: more.openNote } : {}), ...(more.edit ? { edit: more.edit } : {}), ...(more.typed !== undefined ? { typed: more.typed } : {}), ...(more.from ? { from: more.from } : {}) };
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

/** Three words in a row, from each place of a text: what two texts share of these, one of them has from the other. */
const threes = (text: string): Set<string> => {
	const words = text.split(/\s+/).filter(Boolean);
	return new Set(words.length < 3 ? [words.join(" ")] : words.slice(2).map((_, i) => words.slice(i, i + 3).join(" ")));
};

/**
 * For a message out of the message box, into which messages were put back that the person had not typed all of: what of it they
 * said themselves, when that is not all, and the notes the rest is from. They may have changed it there, or deleted it.
 */
export function takenFrom(message: string, returned: readonly Pick<QueuedMessage, "text" | "typed" | "from">[]): Pick<QueuedMessage, "typed" | "from"> {
	let typed = message;
	const from = new Set<string>();
	const said = threes(message);
	for (const item of returned) {
		const own = item.typed ?? "";
		const ownWords = threes(own);
		if (item.from && Array.from(threes(item.text)).some((words) => !ownWords.has(words) && said.has(words))) for (const path of item.from) from.add(path);
		if (item.typed === undefined) continue;
		if (typed.includes(item.text)) typed = typed.replace(item.text, () => own);
		else {
			// It was changed in the box: a line that was the note's and still is.
			const ownLines = new Set(own.split("\n").map((line) => line.trim()));
			const taken = new Set(item.text.split("\n").map((line) => line.trim()).filter((line) => line && !ownLines.has(line)));
			typed = typed.split("\n").filter((line) => !taken.has(line.trim())).join("\n");
		}
	}
	return { ...(typed === message ? {} : { typed }), ...(from.size ? { from: Array.from(from) } : {}) };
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
