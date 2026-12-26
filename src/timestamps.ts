import { isAgentLine } from "./agent";
import { canPlayRecording, canPlayRecordings, playRecording, type LectureCompanionApi } from "./lecture-companion";
import { ATTACHED_OPENING } from "./mentions";
import type { ChatMessage } from "./types";

/**
 * Timestamps in a chat answer that play the lecture's recording. A `[m:ss]`, `[mm:ss]` or
 * `[h:mm:ss]` in a finished reply becomes a button only when the turn names exactly one lecture
 * note that Lecture Companion has a recording of (attached to the question, linked in the answer,
 * or read with a tool); with none or several it stays text. Only the model's replies get them, not
 * one the plugin wrote itself (`modelTurn`). Lecture Companion's `hasRecording` and
 * `play` are optional (since its 0.8.0) and are read in `src/lecture-companion.ts`, as for the time
 * on a `/said` card: without them nothing here changes the reply. Only what is
 * on screen changes; the saved chat keeps the text as it was. Pure but for the DOM walk, which
 * uses the standard node methods only.
 */

/** A timestamp found in a text: where it is, what it says and the second it stands for. */
export interface Timestamp {
	/** Offset of the opening `[` in the text. */
	index: number;
	/** `[12:34]` as written. */
	text: string;
	/** `12:34`, the time without brackets, for labels. */
	label: string;
	seconds: number;
}

/** The part of Lecture Companion's API this needs. */
export type PlayApi = Required<Pick<LectureCompanionApi, "hasRecording" | "play">>;

const TIMESTAMP = /\[(\d{1,2}):(\d{2})(?::(\d{2}))?\]/g;

/** Seconds of `m:ss`, `mm:ss` or `h:mm:ss`; null when it is not a time (`99:99`, `1:2`). */
export function parseTimestamp(time: string): number | null {
	const m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(time);
	if (!m) return null;
	const [a, b, c] = [Number(m[1]), Number(m[2]), m[3] === undefined ? null : Number(m[3])];
	if (c === null) return b < 60 && a < 60 ? a * 60 + b : null;
	return b < 60 && c < 60 ? a * 3600 + b * 60 + c : null;
}

/** The timestamps written in `text`, in order. */
export function findTimestamps(text: string): Timestamp[] {
	const out: Timestamp[] = [];
	for (const m of text.matchAll(TIMESTAMP)) {
		const label = m[0].slice(1, -1);
		const seconds = parseTimestamp(label);
		if (seconds !== null) out.push({ index: m.index ?? 0, text: m[0], label, seconds });
	}
	return out;
}

/** Lecture Companion's `hasRecording` and `play`, or null when it is not there or too old to have them. */
export function playApi(api: unknown): PlayApi | null {
	return canPlayRecordings(api) ? api : null;
}

/** A user message that starts a turn (not a line the agent sent itself to keep the model going, nor a `/find` or `/said`). */
function opensTurn(m: ChatMessage): boolean {
	return m.role === "user" && !m.aside && !m.nudge && !isAgentLine(m.content);
}

const ATTACHED_NOTE = /^--- Attached note: (.+) ---$/gm;
const WIKILINK = /\[\[([^\]|#^]{1,500})(?:[|#^][^\]]{0,500})?\]\]/g;
const TRANSCRIPT_HEAD = /^# (.+?) \(transcript/;

/** Where the turn around `messages[index]` starts: its opening user message, or 0. */
function turnStart(messages: ChatMessage[], index: number): number {
	let from = Math.min(index, messages.length - 1);
	while (from > 0 && !opensTurn(messages[from])) from--;
	return Math.max(0, from);
}

/**
 * Whether the turn around `messages[index]` was the model's: its question was sent to the agent,
 * which gives every question it is sent its `context` (the date and the open note). A reply the
 * plugin wrote itself (a quiz step, `/help`, `/garden`, `/related` and the like) has no such
 * question; its timestamps are never made playable, live or in a restored chat.
 */
export function modelTurn(messages: ChatMessage[], index: number): boolean {
	const first = messages[turnStart(messages, index)];
	return first !== undefined && opensTurn(first) && typeof first.context === "string";
}

/**
 * The notes the turn around `messages[index]` names: attached to its question, linked in its
 * answers, passed as `path` to a tool, or read with lecture_transcript. Each once, in order, and
 * each through `resolve`, which drops a note that is gone or excluded since.
 * A `/find` or `/said` and its cards (`aside`) are no part of any turn: the notes they link are
 * not the turn's, and one that was answered while the turn ran (saved after it) does not end it.
 */
export function turnNotes(messages: ChatMessage[], index: number, resolve: (link: string) => string | null): string[] {
	const from = turnStart(messages, index);
	let to = index + 1;
	while (to < messages.length && !opensTurn(messages[to])) to++;
	const paths = new Set<string>();
	const add = (path: string | null) => {
		if (path) paths.add(path);
	};
	for (const m of messages.slice(from, to)) {
		if (m.aside) continue;
		if (m.role === "user") {
			const at = m.content.indexOf(ATTACHED_OPENING);
			if (at >= 0) for (const a of m.content.slice(at).matchAll(ATTACHED_NOTE)) add(resolve(a[1].trim()));
		} else if (m.role === "assistant") {
			for (const l of m.content.matchAll(WIKILINK)) add(resolve(l[1].trim()));
			for (const call of m.tool_calls ?? []) {
				const path = call.function.arguments?.path;
				if (typeof path === "string" && path.trim()) add(resolve(path.trim()));
			}
		} else if (m.role === "tool" && m.tool_name === "lecture_transcript") {
			const head = TRANSCRIPT_HEAD.exec(m.content)?.[1];
			if (head) add(resolve(head.trim()));
		}
	}
	return Array.from(paths);
}

/** The one note among `candidates` with a recording; null with none, several, or no `play`. */
export function playableNote(candidates: string[], api: PlayApi | null): string | null {
	if (!api) return null;
	const recorded = candidates.filter((path) => canPlayRecording(api, path));
	return recorded.length === 1 ? recorded[0] : null;
}

/**
 * Plays `path` at `seconds`; `failed` is called when it could not be played (no API any more,
 * false, or an error). What a chat timestamp and the time on a `/said` card both do on a click.
 */
export async function playAt(api: unknown, path: string, seconds: number, failed: () => void): Promise<void> {
	if (!(await playRecording(api, path, seconds))) failed();
}

/** Elements whose text is left as it is: code, links and controls. */
const SKIP = new Set(["CODE", "SAMP", "PRE", "A", "BUTTON", "KBD", "SCRIPT", "STYLE", "TEXTAREA"]);

/**
 * Replaces each timestamp in the text under `root` with the node `make` returns for it, except in
 * code, links and controls. Returns how many were replaced.
 */
export function linkTimestamps(root: Node, make: (ts: Timestamp) => Node): number {
	const texts: Text[] = [];
	const walk = (node: Node) => {
		for (const child of Array.from(node.childNodes)) {
			if (child.nodeType === 3) texts.push(child as Text);
			else if (child.nodeType === 1 && !SKIP.has(child.nodeName.toUpperCase())) walk(child);
		}
	};
	walk(root);
	let n = 0;
	for (const text of texts) {
		const found = findTimestamps(text.data);
		// From the last one back: the offsets of the earlier ones stay where they are.
		for (const ts of found.reverse()) {
			const mid = text.splitText(ts.index);
			mid.splitText(ts.text.length);
			mid.parentNode?.replaceChild(make(ts), mid);
			n++;
		}
	}
	return n;
}

/**
 * The timestamps in `bubbles`, the replies of the turn around `messages[index]`, made playable when
 * that turn names exactly one recorded lecture note. `lc` is Lecture Companion's API as found (or
 * null); without `hasRecording` and `play` nothing is touched. Returns how many were replaced.
 */
export function linkTurnTimestamps(
	bubbles: Node[],
	messages: ChatMessage[],
	index: number,
	lc: unknown,
	resolve: (link: string) => string | null,
	make: (ts: Timestamp, path: string) => Node,
): number {
	return linkNoteTimestamps(bubbles, turnNotes(messages, index, resolve), lc, make);
}

/**
 * The timestamps in `bubbles` made playable when exactly one of `candidates` (the notes their turn
 * names, from `turnNotes`) has a recording Lecture Companion can play. The candidates are taken
 * when the turn ends, before anything else can change the chat (a queued message starting the next
 * turn shortens it from the front); whether a note has a recording is asked now, as the replies
 * are drawn. Returns how many were replaced.
 */
export function linkNoteTimestamps(bubbles: Node[], candidates: string[], lc: unknown, make: (ts: Timestamp, path: string) => Node): number {
	const api = playApi(lc);
	if (!api || bubbles.length === 0) return 0;
	const path = playableNote(candidates, api);
	if (!path) return 0;
	let n = 0;
	for (const bubble of bubbles) n += linkTimestamps(bubble, (ts) => make(ts, path));
	return n;
}
