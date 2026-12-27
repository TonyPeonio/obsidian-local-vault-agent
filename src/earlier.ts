import { ATTACHED_OPENING } from "./mentions";
import type { ChatMessage } from "./types";

/**
 * What a chat keeps for the person after the model stopped getting it. A conversation is cut from the
 * front to fit the model's window (`fitHistory`), or when a folder was excluded (`cutExcluded`), and what was cut there used to be gone from the saved
 * chat, from its copy and from the list of past chats too. It is kept here, beside the conversation, and
 * never sent. No Obsidian imports.
 */

/** Characters kept of what the model no longer gets: the file of a chat is written whole after every reply. */
export const EARLIER_CHARS = 1_000_000;

/** Characters a message takes in the chat's file. */
function size(m: ChatMessage): number {
	return JSON.stringify(m).length;
}

/** A message without its copy of a note: the text of an attached one, or all but the beginning of a tool's result. */
function withoutCopy(m: ChatMessage): ChatMessage {
	if (m.role === "tool" && m.content.length > 500) return { ...m, content: `${m.content.slice(0, 400)}\n[earlier tool result shortened]` };
	const at = m.role === "user" ? m.content.indexOf(ATTACHED_OPENING) : -1;
	return at < 0 ? m : { ...m, content: m.content.slice(0, at) };
}

/**
 * Adds what was just cut from the front of a conversation, in place. Over the limit the copies of notes
 * go first, for the notes are still in the vault; only then whole questions with their answers. Both
 * begin with the oldest.
 */
export function keepEarlier(earlier: ChatMessage[], cut: ChatMessage[], limit = EARLIER_CHARS): void {
	earlier.push(...cut);
	let total = earlier.reduce((n, m) => n + size(m), 0);
	for (let i = 0; i < earlier.length && total > limit; i++) {
		const lighter = withoutCopy(earlier[i]);
		if (lighter === earlier[i]) continue;
		total -= size(earlier[i]) - size(lighter);
		earlier[i] = lighter;
	}
	if (total <= limit) return;
	let gone = 0;
	while (gone < earlier.length && total > limit) total -= size(earlier[gone++]);
	// An answer without its question says nothing.
	while (gone < earlier.length && (earlier[gone].role !== "user" || earlier[gone].nudge)) gone++;
	earlier.splice(0, gone);
}

/** All of a chat, for whoever reads it: what the model no longer gets, and what it does. */
export function wholeChat(chat: { messages: ChatMessage[]; earlier?: ChatMessage[] }): ChatMessage[] {
	return chat.earlier?.length ? [...chat.earlier, ...chat.messages] : chat.messages;
}
