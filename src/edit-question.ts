import { isAgentLine, ownWords } from "./agent";
import type { ChatMessage } from "./types";

/**
 * "Edit and ask again": which message of a chat that may be, and what goes with it. Only the last
 * question can be taken back, and only when nothing else was added after its answer, so nothing
 * of the chat is lost that the new answer does not replace. Pure: no Obsidian imports.
 */

const WITH_PICTURE = /\n--- Attached image: /;

/**
 * Where the last question is, or -1 when there is none to edit: the chat ends with something the
 * plugin wrote itself (`/find`, `/help`, `/garden`, a quiz), or the question came with a picture,
 * which would not be in the message box again.
 */
export function lastQuestion(messages: readonly ChatMessage[]): number {
	for (let i = messages.length - 1; i >= 0; i--) {
		const m = messages[i];
		if (m.aside || m.about) return -1;
		// A line the agent sent in the user's place belongs to the turn it is in.
		if (m.role !== "user" || m.nudge || isAgentLine(m.content)) continue;
		// Every question the agent was asked has its context; what the plugin answered has none (see `modelTurn`).
		return typeof m.context === "string" && !WITH_PICTURE.test(m.content) ? i : -1;
	}
	return -1;
}

/** What the user typed, without the notes attached to it. */
export function questionText(message: ChatMessage): string {
	return ownWords(message.content).trim();
}

/** Ids of the changes to notes that the turn beginning at `at` made. */
export function changesSince(messages: readonly ChatMessage[], at: number): number[] {
	return messages.slice(at).flatMap((m) => (m.role === "tool" ? (m.changes ?? []) : []));
}
