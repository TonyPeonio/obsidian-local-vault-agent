import { isExcluded } from "./excluded";
import type { ChatMessage } from "./types";

/**
 * A chat holds text of the notes that were attached to it or read in it, and what was said about them. When a
 * folder is excluded later, the model starts afresh with the next question: what was said before goes to the part
 * of the chat that is kept for the person and never sent (earlier.ts), and a line on screen says from where on the
 * model reads. Nothing is searched for text of that folder: it gets into a chat in more ways than anyone can list.
 *
 * For that, every question and everything the plugin adds itself carries the setting of the moment it was made
 * (`ChatMessage.excluded`), one entry to a line. No Obsidian imports.
 */

/** What is excluded when nobody has changed the setting: taken for the setting of a chat from before 0.18.0, which does not say it. */
export const AS_INSTALLED = "templates";

/** Whether something is excluded now that was not then. */
export function excludedSince(then: string, now: string): boolean {
	const had = then.split("\n");
	// (An empty entry, or "/", is no folder.)
	return now.split("\n").some((entry) => isExcluded(entry, [entry]) && !isExcluded(entry, had));
}

/** What was excluded at both moments: nothing else can be missing from what was read between them. */
export function excludedAtBoth(then: string, now: string): string {
	const [a, b] = [then.split("\n"), now.split("\n")];
	return [...new Set([...a.filter((entry) => isExcluded(entry, b)), ...b.filter((entry) => isExcluded(entry, a))])].join("\n");
}

/** Takes everything up to the last message from before something was excluded out of what the model gets, and returns it. */
export function cutExcluded(messages: ChatMessage[], now: string): ChatMessage[] {
	let old = excludedSince(AS_INSTALLED, now);
	let cut = 0;
	messages.forEach((m, i) => {
		// (What follows a question, up to the next one, belongs to it.)
		if (m.excluded !== undefined) old = excludedSince(m.excluded, now);
		if (old) cut = i + 1;
	});
	// What is only shown is not sent anyway, and what the plugin says about itself is from no note.
	return messages.slice(0, cut).every((m) => m.aside || m.about) ? [] : messages.splice(0, cut);
}
