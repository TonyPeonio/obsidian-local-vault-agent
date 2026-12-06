import { describe, expect, it } from "vitest";
import { AUTO_CONTINUE_TEXT } from "../src/agent";
import { findTimestamps, linkNoteTimestamps, linkTimestamps, linkTurnTimestamps, modelTurn, parseTimestamp, playAt, playApi, playableNote, turnNotes, type PlayApi, type Timestamp } from "../src/timestamps";
import type { ChatMessage } from "../src/types";

/**
 * Timestamps in a chat answer that play the lecture's recording (Lecture Companion's optional
 * `hasRecording` and `play`). The rendered reply is stood in for by the small node classes below:
 * text nodes that split, elements with children, as much of the DOM as the walk uses.
 */

class FakeText {
	nodeType = 3;
	nodeName = "#text";
	parentNode: FakeEl | null = null;
	childNodes: never[] = [];
	constructor(public data: string) {}
	splitText(offset: number): FakeText {
		const rest = new FakeText(this.data.slice(offset));
		this.data = this.data.slice(0, offset);
		this.parentNode?.insertAfter(rest, this);
		return rest;
	}
}

class FakeEl {
	nodeType = 1;
	parentNode: FakeEl | null = null;
	childNodes: (FakeEl | FakeText)[] = [];
	constructor(
		public nodeName: string,
		children: (FakeEl | FakeText | string)[] = [],
		public label = "",
	) {
		for (const c of children) this.append(typeof c === "string" ? new FakeText(c) : c);
	}
	append(c: FakeEl | FakeText): void {
		c.parentNode = this;
		this.childNodes.push(c);
	}
	insertAfter(c: FakeEl | FakeText, ref: FakeEl | FakeText): void {
		c.parentNode = this;
		this.childNodes.splice(this.childNodes.indexOf(ref) + 1, 0, c);
	}
	replaceChild(c: FakeEl | FakeText, old: FakeEl | FakeText): void {
		c.parentNode = this;
		this.childNodes[this.childNodes.indexOf(old)] = c;
		old.parentNode = null;
	}
	/** The text, with each button as `<label>`. */
	get shown(): string {
		return this.childNodes.map((c) => (c instanceof FakeText ? c.data : c.nodeName === "BUTTON" ? `<${c.label}>` : c.shown)).join("");
	}
}

const asNode = (x: FakeEl) => x as unknown as Node;
const button = (ts: Timestamp, path = "") => new FakeEl("BUTTON", [ts.text], `${ts.seconds}${path ? `@${path}` : ""}`) as unknown as Node;

describe("parseTimestamp and findTimestamps", () => {
	it("reads m:ss, mm:ss and h:mm:ss", () => {
		expect(parseTimestamp("0:05")).toBe(5);
		expect(parseTimestamp("12:34")).toBe(754);
		expect(parseTimestamp("1:02:03")).toBe(3723);
		expect(parseTimestamp("59:59")).toBe(3599);
	});

	it("refuses what is not a time", () => {
		expect(parseTimestamp("99:99")).toBeNull();
		expect(parseTimestamp("1:2")).toBeNull();
		expect(parseTimestamp("60:00")).toBeNull();
		expect(parseTimestamp("1:60:00")).toBeNull();
		expect(parseTimestamp("1:00:60")).toBeNull();
		expect(parseTimestamp("1:2:03")).toBeNull();
		expect(parseTimestamp("123:45")).toBeNull();
		expect(parseTimestamp("ab")).toBeNull();
	});

	it("finds the bracketed times in a text with where they are", () => {
		const found = findTimestamps("At [0:05] and [12:34], later [1:02:03]; not [99:99], [1:2], (3:15) or 4:20.");
		expect(found.map((f) => [f.text, f.label, f.seconds])).toEqual([
			["[0:05]", "0:05", 5],
			["[12:34]", "12:34", 754],
			["[1:02:03]", "1:02:03", 3723],
		]);
		expect(found[0].index).toBe(3);
	});
});

describe("linkTimestamps", () => {
	it("replaces each timestamp in the text, the words around it kept", () => {
		const root = new FakeEl("DIV", [new FakeEl("P", ["He said it at [0:05], again at ", new FakeEl("STRONG", ["[12:34]"]), " and [1:02:03]."])]);
		expect(linkTimestamps(asNode(root), (ts) => button(ts))).toBe(3);
		expect(root.shown).toBe("He said it at <5>, again at <754> and <3723>.");
	});

	it("leaves code blocks, inline code, links and invalid times untouched", () => {
		const root = new FakeEl("DIV", [
			new FakeEl("PRE", [new FakeEl("CODE", ["log [0:05]"])]),
			new FakeEl("P", ["Run ", new FakeEl("CODE", ["[0:06]"]), ", see ", new FakeEl("A", ["[0:07]"]), ", not [99:99] or [1:2]."]),
		]);
		expect(linkTimestamps(asNode(root), (ts) => button(ts))).toBe(0);
		expect(root.shown).toBe("log [0:05]Run [0:06], see [0:07], not [99:99] or [1:2].");
	});
});

const LECTURE = "Courses/CSCI 470/2026-10-02.md";
const OTHER = "Courses/CSCI 470/2026-09-25.md";
const PLAIN = "Notes/Isolation forests.md";
const FILES = [LECTURE, OTHER, PLAIN];
const resolve = (link: string): string | null => FILES.find((f) => f === link || f.replace(/\.md$/, "") === link || f.endsWith(`/${link}.md`)) ?? null;

function lc(recorded: string[], play: (path: string, s: number) => Promise<boolean> = async () => true) {
	return { version: 1, hasRecording: (path: string) => recorded.includes(path), play };
}

const asked = (text: string): ChatMessage => ({ role: "user", content: text });
const answer = (content: string, tool_calls?: ChatMessage["tool_calls"]): ChatMessage => ({ role: "assistant", content, tool_calls });

describe("turnNotes", () => {
	it("names the notes attached to the question", () => {
		const messages = [asked(`About @2026-10-02\n\n(The user attached the following note to this message. They are already read.)\n\n--- Attached note: ${LECTURE} ---\nbody`), answer("At [0:05].")];
		expect(turnNotes(messages, 1, resolve)).toEqual([LECTURE]);
	});

	it("does not take a line the user typed for an attachment", () => {
		expect(turnNotes([asked(`--- Attached note: ${LECTURE} ---`), answer("At [0:05].")], 1, resolve)).toEqual([]);
	});

	it("names the notes linked in the answers and passed to or read by tools, in that turn only", () => {
		const messages: ChatMessage[] = [
			asked("What did we cover in September?"),
			answer("See [[2026-09-25]] at [3:00]."),
			asked("And the contamination parameter?"),
			answer("", [{ function: { name: "lecture_transcript", arguments: { path: "CSCI 470 2026-10-02", query: "contamination" } } }]),
			{ role: "tool", tool_name: "lecture_transcript", content: `# ${LECTURE} (transcript, CSCI 470, 2026-10-02, 4 paragraphs)\n---\n[12:05] The contamination…` },
			answer("", [{ function: { name: "read_note", arguments: { path: PLAIN } } }]),
			{ role: "tool", tool_name: "read_note", content: "…" },
			{ role: "user", content: AUTO_CONTINUE_TEXT, nudge: true },
			answer("It defaults to 0.05 [12:05], see [[Isolation forests|the note]]."),
		];
		expect(turnNotes(messages, 8, resolve)).toEqual([LECTURE, PLAIN]);
		expect(turnNotes(messages, 1, resolve)).toEqual([OTHER]);
	});

	it("takes nothing from a /said or /find, and is not ended by one answered while the turn ran", () => {
		// A /said answered while the turn ran is saved after it; its line links the lectures it found.
		const said: ChatMessage[] = [
			{ role: "user", content: "/said contamination", aside: true },
			{ role: "assistant", content: "Said in your lectures for “contamination”: [[2026-09-25|CSCI 470, 2026-09-25, 3:00]]", aside: true, said: { cards: [{ path: OTHER, course: "CSCI 470", date: "2026-09-25", start: 180, text: "…" }], more: 0 } },
		];
		const messages: ChatMessage[] = [asked("When did he define contamination?"), answer("At [12:05] in [[2026-10-02]]."), ...said];
		// Asked from the reply, or from the last message (the aside), as at the end of the turn.
		expect(turnNotes(messages, 1, resolve)).toEqual([LECTURE]);
		expect(turnNotes(messages, 3, resolve)).toEqual([LECTURE]);
		// A /said before the turn neither adds its lectures nor stands for the question.
		const before: ChatMessage[] = [...said, asked("And the example?"), answer("At [14:10] in [[2026-10-02]].")];
		expect(turnNotes(before, 3, resolve)).toEqual([LECTURE]);
		expect(turnNotes(said, 1, resolve)).toEqual([]);
	});

	it("leaves out an attached note and a transcript's note that are gone or excluded since, as a linked one", () => {
		// LECTURE's folder was excluded after the chat was saved: resolve no longer finds it.
		const excluded = (link: string) => (resolve(link) === LECTURE ? null : resolve(link));
		const attached = [asked(`About it

(The user attached the following note to this message. They are already read.)

--- Attached note: ${LECTURE} ---
body`), answer("At [0:05].")];
		expect(turnNotes(attached, 1, excluded)).toEqual([]);
		const read: ChatMessage[] = [
			asked("When was contamination defined?"),
			answer("", [{ function: { name: "lecture_transcript", arguments: { query: "contamination" } } }]),
			{ role: "tool", tool_name: "lecture_transcript", content: `# ${LECTURE} (transcript, CSCI 470, 2026-10-02, 4 paragraphs)
---
[12:05] The contamination…` },
			answer("At [12:05]."),
		];
		expect(turnNotes(read, 3, excluded)).toEqual([]);
		expect(turnNotes(read, 3, resolve)).toEqual([LECTURE]);
	});
});

describe("modelTurn", () => {
	const context = "Today is 2026-12-05. No note is currently open in the editor.";
	it("is true for a reply to a question the agent was sent (it carries the turn's context), also after the agent's own nudge", () => {
		const messages: ChatMessage[] = [{ role: "user", content: "When?", context }, answer("Reading."), { role: "user", content: AUTO_CONTINUE_TEXT, nudge: true }, answer("At [0:05] in [[2026-10-02]].")];
		expect(modelTurn(messages, 1)).toBe(true);
		expect(modelTurn(messages, 3)).toBe(true);
	});
	it("is false for a reply the plugin wrote itself (a quiz step, /help), and for one without a question", () => {
		const messages: ChatMessage[] = [answer("Hello."), asked("24V"), answer("Correct. **Answer:** [0:05] — [[2026-10-02]]"), { role: "user", content: "/help", about: true }, answer("Commands…", undefined)];
		expect(modelTurn(messages, 0)).toBe(false);
		expect(modelTurn(messages, 2)).toBe(false);
		expect(modelTurn(messages, 4)).toBe(false);
		expect(modelTurn([], 0)).toBe(false);
	});
});

describe("playableNote", () => {
	it("is the one candidate with a recording", () => {
		expect(playableNote([LECTURE, PLAIN], lc([LECTURE]))).toBe(LECTURE);
	});
	it("is null with no candidate, several, a note without a recording, or no Lecture Companion", () => {
		expect(playableNote([], lc([LECTURE]))).toBeNull();
		expect(playableNote([LECTURE, OTHER], lc([LECTURE, OTHER]))).toBeNull();
		expect(playableNote([PLAIN], lc([LECTURE]))).toBeNull();
		expect(playableNote([LECTURE], null)).toBeNull();
	});
	it("treats a hasRecording that throws as no recording", () => {
		const api: PlayApi = {
			hasRecording: () => {
				throw new Error("x");
			},
			play: async () => true,
		};
		expect(playableNote([LECTURE], api)).toBeNull();
	});
});

describe("playApi", () => {
	it("is there only with both hasRecording and play", () => {
		const full = lc([]);
		expect(playApi(full)).toBe(full);
		expect(playApi(null)).toBeNull();
		expect(playApi({ version: 1 })).toBeNull();
		expect(playApi({ version: 1, hasRecording: () => true })).toBeNull();
		expect(playApi({ version: 1, play: async () => true })).toBeNull();
	});
});

describe("playAt", () => {
	it("plays the note at the second, and says nothing when it played", async () => {
		const calls: [string, number][] = [];
		let failed = 0;
		await playAt(
			lc([LECTURE], async (p, s) => {
				calls.push([p, s]);
				return true;
			}),
			LECTURE,
			725,
			() => failed++,
		);
		expect(calls).toEqual([[LECTURE, 725]]);
		expect(failed).toBe(0);
	});
	it("says so once when play resolves false, rejects, or is gone", async () => {
		let failed = 0;
		await playAt(lc([LECTURE], async () => false), LECTURE, 5, () => failed++);
		expect(failed).toBe(1);
		await playAt(lc([LECTURE], () => Promise.reject(new Error("x"))), LECTURE, 5, () => failed++);
		expect(failed).toBe(2);
		await playAt(null, LECTURE, 5, () => failed++);
		expect(failed).toBe(3);
	});
});

describe("linkTurnTimestamps", () => {
	const turn = (): ChatMessage[] => [asked("When did he define contamination?"), answer(`At [12:05] in [[2026-10-02]], and the example is at [14:10].`)];
	const bubble = () => new FakeEl("DIV", [new FakeEl("P", ["At [12:05] in ", new FakeEl("A", ["2026-10-02"]), ", and the example is at [14:10]."])]);

	it("turns the timestamps of a reply tied to one recorded lecture into buttons for it", () => {
		const b = bubble();
		expect(linkTurnTimestamps([asNode(b)], turn(), 1, lc([LECTURE]), resolve, (ts, path) => button(ts, path))).toBe(2);
		expect(b.shown).toBe(`At <725@${LECTURE}> in 2026-10-02, and the example is at <850@${LECTURE}>.`);
	});

	it("leaves the reply as it is without Lecture Companion, with an older one, or without a recording", () => {
		for (const api of [null, undefined, { version: 1 }, { version: 1, hasRecording: () => true }, lc([])]) {
			const b = bubble();
			const before = b.shown;
			expect(linkTurnTimestamps([asNode(b)], turn(), 1, api, resolve, (ts, path) => button(ts, path))).toBe(0);
			expect(b.shown).toBe(before);
		}
	});

	it("links to the notes it is given, whatever the chat has become since they were taken", () => {
		const b = bubble();
		expect(linkNoteTimestamps([asNode(b)], [LECTURE, PLAIN], lc([LECTURE]), (ts, path) => button(ts, path))).toBe(2);
		expect(b.shown).toBe(`At <725@${LECTURE}> in 2026-10-02, and the example is at <850@${LECTURE}>.`);
		const none = bubble();
		expect(linkNoteTimestamps([asNode(none)], [LECTURE, OTHER], lc([LECTURE, OTHER]), (ts, path) => button(ts, path))).toBe(0);
		expect(linkNoteTimestamps([asNode(none)], [], lc([LECTURE]), (ts, path) => button(ts, path))).toBe(0);
	});

	it("leaves it as it is when the turn names two recorded lectures", () => {
		const messages = [asked("Compare"), answer("At [12:05] in [[2026-10-02]] and [3:00] in [[2026-09-25]].")];
		const b = new FakeEl("DIV", ["At [12:05] and [3:00]."]);
		expect(linkTurnTimestamps([asNode(b)], messages, 1, lc([LECTURE, OTHER]), resolve, (ts, path) => button(ts, path))).toBe(0);
		expect(b.shown).toBe("At [12:05] and [3:00].");
	});
});
