import { isExcluded, refusedByExclusion } from "./excluded";
import { ATTACHED_OPENING } from "./mentions";
import type { ChatMessage } from "./types";

/**
 * A chat holds the text of the notes that were attached to it or read in it. When their folder is
 * excluded later, that text would still be sent with every new question. Here it is left out of what
 * is sent. The chat on screen and its file stay as they are, and so does what the person wrote and
 * what the model answered in its own words. No Obsidian imports.
 */

export const LEFT_OUT = "(Left out: this came from a folder the user has excluded since.)";

/** `earlier`: whether a message is from before this turn. In the turn itself every tool keeps to the folders, and says of a note that it is excluded. */
export function withoutExcluded(messages: ChatMessage[], excluded: readonly string[], earlier: (m: ChatMessage) => boolean): ChatMessage[] {
	// ("/" is no folder: nothing is excluded by it.)
	const entries = excluded.map((e) => e.split(/[\\/]/).map((step) => step.trim()).filter(Boolean).join("/")).filter(Boolean);
	if (entries.length === 0) return messages;
	const { names, links } = named(entries);
	const off = (path: string) => refusedByExclusion(path.replace(/^\[\[|(?:[#|].*)?\]\]$/g, "").trim(), (p) => isExcluded(p, entries));
	const dropped = new Set<ChatMessage>();
	return messages.map((m, i) => {
		if (!earlier(m)) return m;
		if (m.role === "user") return withoutAttached(m, names, links);
		if (m.role === "tool") return dropped.has(m) || names.test(m.content) ? { ...m, content: LEFT_OUT } : m;
		// (What the plugin itself wrote into the chat: related notes, a report.)
		if (m.about && links.test(m.content)) return { ...m, content: LEFT_OUT };
		if (!m.tool_calls?.length) return m;
		// The results stand behind the message, in the order of the calls.
		const calls = m.tool_calls.map((call, n) => {
			const given = Object.values(call.function.arguments ?? {});
			if (!given.some((v) => typeof v === "string" && v.length < 1000 && off(v)) && !names.test(JSON.stringify(given))) return call;
			const result = messages[i + 1 + n];
			if (result?.role === "tool") dropped.add(result);
			return { ...call, function: { ...call.function, arguments: {} } };
		});
		return { ...m, tool_calls: calls };
	});
}

/** Tests for a path in one of them: as a tool or the head of an attached note writes it, or in a link as well. A link in a note that may be read is no text of the other one. */
function named(entries: string[]): { names: RegExp; links: RegExp } {
	const paths = entries.map((entry) => {
		const path = entry.normalize("NFC").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
		return /\.md$/i.test(path) ? `${path}(?![\\p{L}\\p{N}])` : `${path}/`;
	});
	const any = `(?:${paths.join("|")})`;
	return { names: new RegExp(`(?:^|[^\\p{L}\\p{N}/[])${any}`, "imu"), links: new RegExp(`(?:^|[^\\p{L}\\p{N}/])${any}`, "imu") };
}

/** Behind the person's own words: the text of an attached note, or a block that a command quoted from one. */
function withoutAttached(m: ChatMessage, names: RegExp, links: RegExp): ChatMessage {
	const { context, content } = m;
	const from = [ATTACHED_OPENING, '\n"""'].map((mark) => content.indexOf(mark)).filter((at) => at >= 0);
	const at = from.length ? Math.min(...from) : -1;
	const heads = at < 0 ? "" : (content.slice(at).match(/^--- (?:Attached|From) .*$/gm) ?? []).join("\n");
	const text = at >= 0 && (names.test(heads) || links.test(content.slice(0, at))) ? `${content.slice(0, at)}\n\n${LEFT_OUT}` : content;
	const state = context && links.test(context) ? undefined : context;
	return text === content && state === context ? m : { ...m, content: text, context: state };
}
