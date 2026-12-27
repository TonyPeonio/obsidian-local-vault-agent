import { Notice } from "./obsidian-mock";
import { beforeAll, describe, expect, it } from "vitest";
import { Agent, newConversation, type AgentConfig, type Conversation } from "../src/agent";
import { BusyGate } from "../src/busy";
import LocalVaultAgentPlugin from "../src/main";
import { HELP_TEXT, correctedCommand, matchCommands, nearestCommands, parseSlash, SLASH_COMMANDS, unknownSlash } from "../src/mentions";
import { MessageQueue } from "../src/message-queue";
// Lecture Companion's optional methods are read in one place, for /said and for the timestamps of a chat answer alike.
import { canPlayRecording as canPlay, type LectureHit } from "../src/lecture-companion";
import { SAID_LIMIT, readSaid, restoredSaid, saidBlock, saidLinks, saidWords } from "../src/said";
import { isExcluded } from "../src/settings";
import { ALL_TOOLS } from "../src/tools";
import type { ChatMessage } from "../src/types";
import { AgentView } from "../src/view";
import { FakeOllama, FakeVault } from "./fakes";

/**
 * `/said <words>`: what was said in the recorded lectures, found by Lecture Companion's own search
 * (its optional `search`) and shown as cards, on the view's real code. Lecture Companion is a
 * stand-in on `app.plugins.plugins`, read by the plugin's real lookup; the model is a scripted
 * one that must never be asked. Obsidian's elements are the small stand-in below.
 */


/** As much of an element as the view uses. */
class El {
	cls = new Set<string>();
	text = "";
	attrs: Record<string, string> = {};
	children: El[] = [];
	parent: El | null = null;
	disabled = false;
	open = false;
	nodeType = 1;
	private listeners: Record<string, ((e: unknown) => void)[]> = {};

	constructor(
		public tag = "div",
		opts: { cls?: string; text?: string; attr?: Record<string, string> } = {},
	) {
		for (const c of (opts.cls ?? "").split(/\s+/).filter(Boolean)) this.cls.add(c);
		this.text = opts.text ?? "";
		this.attrs = { ...(opts.attr ?? {}) };
	}
	createEl(tag: string, opts?: { cls?: string; text?: string; attr?: Record<string, string> }): El {
		const c = new El(tag, opts);
		this.append(c);
		return c;
	}
	createDiv(opts?: { cls?: string; text?: string; attr?: Record<string, string> }): El {
		return this.createEl("div", opts);
	}
	createSpan(opts?: { cls?: string; text?: string; attr?: Record<string, string> }): El {
		return this.createEl("span", opts);
	}
	append(...nodes: El[]): void {
		for (const n of nodes) {
			n.remove();
			n.parent = this;
			this.children.push(n);
		}
	}
	insertBefore(node: El, ref: El): void {
		node.remove();
		node.parent = this;
		const at = this.children.indexOf(ref);
		this.children.splice(at < 0 ? this.children.length : at, 0, node);
	}
	remove(): void {
		if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this);
		this.parent = null;
	}
	removeChild(node: El): void {
		node.remove();
	}
	empty(): void {
		for (const c of this.children) c.parent = null;
		this.children = [];
		this.text = "";
	}
	setText(text: string): void {
		this.empty();
		this.text = text;
	}
	addClass(c: string): void {
		this.cls.add(c);
	}
	removeClass(c: string): void {
		this.cls.delete(c);
	}
	hasClass(c: string): boolean {
		return this.cls.has(c);
	}
	toggleClass(c: string, on: boolean): void {
		if (on) this.cls.add(c);
		else this.cls.delete(c);
	}
	setAttribute(name: string, value: string): void {
		this.attrs[name] = value;
	}
	getAttribute(name: string): string | null {
		return this.attrs[name] ?? null;
	}
	addEventListener(type: string, fn: (e: unknown) => void): void {
		(this.listeners[type] ??= []).push(fn);
	}
	/** A click as the browser delivers it; a disabled button gets none. */
	click(e: { ctrlKey?: boolean; metaKey?: boolean } = {}): void {
		if (this.disabled) return;
		for (const fn of this.listeners.click ?? []) fn({ ctrlKey: false, metaKey: false, preventDefault: () => undefined, stopPropagation: () => undefined, ...e });
	}
	get firstChild(): El | null {
		return this.children[0] ?? null;
	}
	get childNodes(): El[] {
		return this.children;
	}
	get parentNode(): El | null {
		return this.parent;
	}
	get textContent(): string {
		return [this.text, ...this.children.map((c) => c.textContent)].filter(Boolean).join(" ");
	}
	get innerText(): string {
		return this.textContent;
	}
	isEqualNode(other: El): boolean {
		return this.tag === other.tag && this.textContent === other.textContent;
	}
	/** Every element inside this one, in document order. */
	inside(): El[] {
		return this.children.flatMap((c) => [c, ...c.inside()]);
	}
	/** The elements inside this one that have the class. */
	find(cls: string): El[] {
		return this.inside().filter((e) => e.cls.has(cls));
	}
	/** `.class`, `tag` or `tag.class`: all the view asks for. */
	querySelectorAll(selector: string): El[] {
		const [tag, cls] = selector.split(".");
		return this.inside().filter((e) => (!tag || e.tag === tag) && (!cls || e.cls.has(cls)));
	}
	querySelector(selector: string): El | null {
		return this.querySelectorAll(selector)[0] ?? null;
	}
}

beforeAll(() => {
	const g = globalThis as unknown as { createDiv?: () => El; Node?: unknown };
	g.createDiv ??= () => new El();
	g.Node ??= class Node {
		static TEXT_NODE = 3;
	};
});

const NOTES = {
	"Lectures/ML 2026-10-02.md": "# ML 2026-10-02\n\n## Transcript\n\n**[12:34]** The isolation forest isolates outliers with random splits.",
	"Lectures/ML 2026-10-09.md": "# ML 2026-10-09\n\n## Transcript\n\n**[1:05]** Contamination is the share of outliers you expect.",
	"Private/Therapy 2026-10-03.md": "# Therapy\n\nThe isolation I feel.",
};

const config: AgentConfig = { model: "fake", numCtx: 8192, temperature: 0, think: undefined, keepAlive: "1m", maxIterations: 4, maxToolResultChars: 4000, autoApprove: false, autoContinue: false, extraSystemPrompt: "", citations: "off" };

const HIT_A: LectureHit = { path: "Lectures/ML 2026-10-02.md", course: "ML", date: "2026-10-02", start: 754, text: "The isolation forest isolates outliers with random splits.", score: 2 };
const HIT_B: LectureHit = { path: "Lectures/ML 2026-10-09.md", course: "ML", date: "2026-10-09", start: 65, text: "Contamination is the share of outliers you expect.", score: 1 };

interface Lc {
	version: number;
	courses(): string[];
	lectures(): never[];
	transcript(): Promise<never[]>;
	transcribe(): Promise<string>;
	ollama(): { url: string; model: string };
	search?(query: string, opts?: { course?: string; limit?: number }): Promise<LectureHit[]>;
	hasRecording?(path: string): boolean;
	play?(path: string, seconds: number): Promise<boolean>;
}

/** Lecture Companion's API as 0.7 has it: no `search`, `hasRecording` or `play`. */
function olderLc(): Lc {
	return { version: 1, courses: () => ["ML"], lectures: () => [], transcript: async () => [], transcribe: async () => "", ollama: () => ({ url: "http://localhost:11434", model: "m" }) };
}

interface Chat {
	conversation: Conversation;
	messagesEl: El;
	inputEl: { value: string; focus(): void };
	queue: MessageQueue;
	running: boolean;
	send(text: string, attach?: boolean): Promise<void>;
	runSlash(id: string): Promise<void>;
	renderHistory(messages: ChatMessage[]): Promise<void>;
	mustWait(text: string, images?: number): boolean;
}

/** The view with a stand-in for the plugin; Lecture Companion is whatever `lc` is (absent when undefined). */
function chat(opts: { lc?: Lc; turns?: { content: string }[]; agent?: boolean } = {}) {
	const excluded: string[] = [];
	const all = new FakeVault(NOTES);
	const vault = Object.assign(Object.create(all) as FakeVault, {
		listNotes: () => all.listNotes().filter((n) => !isExcluded(n.path, excluded)),
		exists: (p: string) => all.exists(p) && !isExcluded(p, excluded),
	});
	const model = new FakeOllama(opts.turns ?? []);
	const registry: Record<string, { api?: unknown }> = {};
	if (opts.lc) registry["lecture-companion"] = { api: opts.lc };
	const app = {
		plugins: { plugins: registry },
		workspace: { openLinkText: async (link: string, _from: string, newLeaf: boolean) => void opened.push([link, newLeaf]) },
	};
	const proto = LocalVaultAgentPlugin.prototype;
	const saved: ChatMessage[][] = [];
	const opened: [string, boolean][] = [];
	const plugin = {
		app,
		busy: new BusyGate(),
		vault,
		settings: { maxToolResultChars: 4000, showThinking: false, model: "fake", embeddingModel: "nomic-embed-text", excludedFolders: [] },
		client: { provider: "openai" },
		undo: { byId: () => undefined },
		// The plugin's real lookup of Lecture Companion in Obsidian's registry.
		lectureCompanion(this: unknown) {
			return proto.lectureCompanion.call(this as LocalVaultAgentPlugin);
		},
		findPassages: async () => {
			throw new Error("/said searched the notes");
		},
		saveChat: (messages: ChatMessage[]) => void saved.push(JSON.parse(JSON.stringify(messages)) as ChatMessage[]),
		checkOllamaOnce: async () => undefined,
		checkPlacementOnce: async () => undefined,
		countAnswer: async () => false,
		extraTools: () => [],
		lecturesForAgent: () => null,
	} as Record<string, unknown>;
	if (opts.agent) {
		plugin.agent = new Agent({ client: model.asClient(), vault, tools: ALL_TOOLS, search: async () => [], approve: async () => "approve", getConfig: () => config });
	} else {
		Object.defineProperty(plugin, "agent", {
			get: () => {
				throw new Error("the agent was asked");
			},
		});
	}
	const v = Object.create(AgentView.prototype) as Chat & Record<string, unknown>;
	v.conversation = newConversation();
	v.messagesEl = new El();
	v.inputEl = { value: "", focus: () => undefined };
	v.queue = new MessageQueue();
	v.asides = [];
	v.running = false;
	v.gardening = false;
	v.quizBusy = false;
	v.quiz = null;
	v.lease = null;
	v.pendingImages = [];
	v.usage = null;
	v.prefixTokens = null;
	v.outcomes = new WeakMap();
	v.partialOffered = new WeakSet();
	v.plugin = plugin;
	v.app = app;
	v.setSendState = (running: boolean) => void (v.running = running);
	for (const quiet of ["updateStatus", "scrollToBottom", "renderQueue", "renderPending", "autoGrow", "notifyIfAway", "syncApproveAll", "announce", "contentAdded"]) v[quiet] = () => undefined;
	v.populateModels = async () => undefined;
	v.renderMarkdown = async (markdown: string, el: El) => {
		el.empty();
		el.createDiv({ cls: "md", text: markdown });
	};
	return { v, plugin, model, saved, opened, registry, excluded, all };
}

/** A Lecture Companion that searches: it gives `hits` (or what `search` returns) and records what it was asked. */
function searchingLc(hits: LectureHit[] | (() => Promise<LectureHit[]>), extra: Partial<Lc> = {}) {
	const asked: [string, { course?: string; limit?: number } | undefined][] = [];
	const lc: Lc = {
		...olderLc(),
		search: async (query, o) => {
			asked.push([query, o]);
			return typeof hits === "function" ? hits() : hits;
		},
		...extra,
	};
	return { lc, asked };
}

/** The cards of a "Said in your lectures" block as the user reads them. */
const cardsOf = (root: El) =>
	root.find("lva-said-card").map((c) => ({
		course: c.find("lva-found-note")[0]?.text,
		date: c.find("lva-found-heading")[0]?.text,
		text: c.find("lva-found-snippet")[0]?.text,
		time: c.find("lva-said-time")[0]?.text,
		plays: c.find("lva-said-time")[0]?.tag === "button",
	}));

/** The lines the chat shows as plain replies. */
const lines = (v: Chat) => v.messagesEl.find("md").map((m) => m.text);

describe("/said in the chat", () => {
	it("shows what Lecture Companion found as cards: course, date, time as m:ss and the paragraph; no model is asked", async () => {
		const { lc, asked } = searchingLc([HIT_A, HIT_B]);
		const { v, model, saved } = chat({ lc });
		await v.send("/said isolation   forest");
		expect(asked.map(([q]) => q)).toEqual(["isolation forest"]);
		expect(model.requests).toEqual([]);
		const block = v.messagesEl.find("lva-said");
		expect(block).toHaveLength(1);
		expect(block[0].find("lva-found-title")[0].text).toBe("Said in your lectures");
		expect(cardsOf(v.messagesEl)).toEqual([
			{ course: "ML", date: "2026-10-02", text: HIT_A.text, time: "12:34", plays: false },
			{ course: "ML", date: "2026-10-09", text: HIT_B.text, time: "1:05", plays: false },
		]);
		expect(v.messagesEl.find("lva-said-more")).toEqual([]);
		expect(lines(v)).toEqual([]);
		expect(v.messagesEl.find("lva-user").map((u) => u.textContent)).toEqual(["/said isolation forest"]);
		// Saved with the chat, as a message that is no part of the conversation with the model.
		expect(v.conversation.messages.map((m) => [m.role, m.aside, !!m.said])).toEqual([
			["user", true, false],
			["assistant", true, true],
		]);
		expect(v.conversation.messages[1].content).toBe("Said in your lectures for “isolation forest”: [[Lectures/ML 2026-10-02|ML, 2026-10-02, 12:34]], [[Lectures/ML 2026-10-09|ML, 2026-10-09, 1:05]]");
		expect(saved.at(-1)?.[1].said?.cards).toHaveLength(2);
	});

	it("opens the lecture note when a card is clicked, in a new tab with Ctrl or Cmd", async () => {
		const { lc } = searchingLc([HIT_A]);
		const { v, opened } = chat({ lc });
		await v.send("/said isolation forest");
		const open = v.messagesEl.find("lva-said-open")[0];
		expect(open.tag).toBe("button");
		open.click();
		open.click({ ctrlKey: true });
		expect(opened).toEqual([
			["Lectures/ML 2026-10-02", false],
			["Lectures/ML 2026-10-02", true],
		]);
	});

	it("makes the time a button that plays the recording from there when Lecture Companion has one, and plain text when it has not", async () => {
		const played: [string, number][] = [];
		const { lc } = searchingLc([HIT_A, HIT_B], {
			hasRecording: (path) => path === HIT_A.path,
			play: async (path, seconds) => {
				played.push([path, seconds]);
				return true;
			},
		});
		const { v, opened } = chat({ lc });
		await v.send("/said outliers");
		expect(cardsOf(v.messagesEl).map((c) => [c.time, c.plays])).toEqual([
			["12:34", true],
			["1:05", false],
		]);
		const play = v.messagesEl.find("lva-said-play")[0];
		// Named after its lecture, as a chat timestamp is after its note: the button is beside the card, not in it.
		expect(play.getAttribute("aria-label")).toBe("Play the recording of ML, 2026-10-02 at 12:34");
		Notice.shown.length = 0;
		play.click();
		await Promise.resolve();
		expect(played).toEqual([[HIT_A.path, 754]]);
		// The time plays; it does not also open the note.
		expect(opened).toEqual([]);
		expect(Notice.shown).toEqual([]);
	});

	it("leaves the time plain text when Lecture Companion has hasRecording but no play, or the other way round", async () => {
		for (const extra of [{ hasRecording: () => true }, { play: async () => true }] as Partial<Lc>[]) {
			const { lc } = searchingLc([HIT_A], extra);
			const { v } = chat({ lc });
			await v.send("/said isolation");
			expect(cardsOf(v.messagesEl)[0].plays).toBe(false);
		}
	});

	it("says so in a short notice when the recording cannot be played, and does not throw when play rejects", async () => {
		let result: () => Promise<boolean> = async () => false;
		const { lc } = searchingLc([HIT_A], { hasRecording: () => true, play: () => result() });
		const { v } = chat({ lc });
		await v.send("/said isolation");
		Notice.shown.length = 0;
		v.messagesEl.find("lva-said-play")[0].click();
		await new Promise((r) => setTimeout(r, 0));
		result = async () => {
			throw new Error("no audio device");
		};
		v.messagesEl.find("lva-said-play")[0].click();
		await new Promise((r) => setTimeout(r, 0));
		expect(Notice.shown).toEqual(["The recording could not be played.", "The recording could not be played."]);
	});

	it("shows eight cards at most, and a line with how many more Lecture Companion found", async () => {
		const many = Array.from({ length: 11 }, (_, i): LectureHit => ({ ...HIT_A, start: i * 60, text: `Isolation, part ${i + 1}.` }));
		const { lc, asked } = searchingLc(many);
		const { v } = chat({ lc });
		await v.send("/said isolation");
		expect(SAID_LIMIT).toBe(8);
		// It asks for more than it shows, so it can tell how many more there are.
		expect(asked[0][1]?.limit).toBeGreaterThan(8);
		expect(cardsOf(v.messagesEl).map((c) => c.time)).toEqual(["0:00", "1:00", "2:00", "3:00", "4:00", "5:00", "6:00", "7:00"]);
		expect(v.messagesEl.find("lva-said-more").map((e) => e.text)).toEqual(["3 more found; add words to narrow the search."]);
		expect(v.conversation.messages[1].said?.more).toBe(3);
	});

	it("names each card's lecture in its time button, so eight buttons from as many lectures can be told apart", async () => {
		const { lc } = searchingLc([HIT_A, HIT_B, { ...HIT_A, course: "", start: 5 }], { hasRecording: () => true, play: async () => true });
		const { v } = chat({ lc });
		await v.send("/said outliers");
		expect(v.messagesEl.find("lva-said-play").map((b) => b.getAttribute("aria-label"))).toEqual([
			"Play the recording of ML, 2026-10-02 at 12:34",
			"Play the recording of ML, 2026-10-09 at 1:05",
			"Play the recording of ML 2026-10-02, 2026-10-02 at 0:05",
		]);
	});

	it("says at least how many more when Lecture Companion stopped at the number asked for, also after a restart", async () => {
		const many = Array.from({ length: 300 }, (_, i): LectureHit => ({ ...HIT_A, start: i, text: `Isolation ${i}.` }));
		// As Lecture Companion does: no more than the limit it was asked for.
		const { lc, asked } = searchingLc(async () => many.slice(0, asked[0][1]?.limit ?? many.length));
		const { v, saved } = chat({ lc });
		await v.send("/said isolation");
		const limit = asked[0][1]?.limit ?? 0;
		expect(limit).toBeLessThan(many.length);
		const line = `At least ${limit - SAID_LIMIT} more found; add words to narrow the search.`;
		expect(v.messagesEl.find("lva-said-more").map((e) => e.text)).toEqual([line]);
		const again = chat();
		await again.v.renderHistory(saved.at(-1)!);
		expect(again.v.messagesEl.find("lva-said-more").map((e) => e.text)).toEqual([line]);
		// Fewer than asked for: the count is exact, as before.
		expect(saidBlock(many.slice(0, 11), "isolation", () => true, SAID_LIMIT, 50)).toMatchObject({ more: 3 });
		expect(saidBlock(many.slice(0, 11), "isolation", () => true, SAID_LIMIT, 50)?.atLeast).toBeUndefined();
	});

	it("says there may be more when Lecture Companion stopped at the number asked for and no hit past the eighth may be shown", async () => {
		const many = Array.from({ length: 50 }, (_, i): LectureHit => ({ ...(i < 8 ? HIT_A : { ...HIT_A, path: "Private/Therapy 2026-10-03.md" }), start: i, text: `Isolation ${i}.` }));
		const { lc, asked } = searchingLc(async () => many.slice(0, asked[0][1]?.limit ?? many.length));
		const { v, excluded } = chat({ lc });
		excluded.push("Private");
		await v.send("/said isolation");
		expect(cardsOf(v.messagesEl)).toHaveLength(8);
		expect(v.messagesEl.find("lva-said-more").map((e) => e.text)).toEqual(["There may be more; add words to narrow the search."]);
	});

	it("says plainly when nothing was said that matches, with no cards", async () => {
		const { lc } = searchingLc([]);
		const { v, model } = chat({ lc });
		await v.send("/said zeppelin");
		expect(v.messagesEl.find("lva-said")).toEqual([]);
		expect(lines(v)).toEqual(["Nothing said in your lectures matches “zeppelin”. Try other words, or fewer."]);
		expect(v.conversation.messages.map((m) => [m.role, m.aside, m.said])).toEqual([
			["user", true, undefined],
			["assistant", true, undefined],
		]);
		expect(model.requests).toEqual([]);
	});

	it("says in one sentence that the search failed when Lecture Companion's search rejects, and goes on working", async () => {
		const { lc } = searchingLc(async () => {
			throw new Error("transcripts are being rebuilt");
		});
		const { v, model } = chat({ lc });
		Notice.shown.length = 0;
		await v.send("/said isolation");
		expect(lines(v)).toEqual(["The search of the lecture transcripts failed: transcripts are being rebuilt"]);
		expect(model.requests).toEqual([]);
		expect(v.running).toBe(false);
		// A later /said is answered as usual.
		(lc as { search: Lc["search"] }).search = async () => [HIT_A];
		await v.send("/said isolation");
		expect(cardsOf(v.messagesEl)).toHaveLength(1);
	});

	it("without Lecture Companion says in one sentence that it is needed, and asks no model", async () => {
		const { v, model } = chat();
		Notice.shown.length = 0;
		await v.send("/said isolation forest");
		expect(lines(v)).toEqual(["`/said` searches the lecture transcripts of Lecture Companion, which is not installed or not turned on, so nothing was searched (and nothing was sent to the model)."]);
		expect(model.requests).toEqual([]);
		expect(Notice.shown).toEqual([]);
		expect(v.conversation.messages.map((m) => [m.role, m.aside])).toEqual([
			["user", true],
			["assistant", true],
		]);
	});

	it("with a Lecture Companion that cannot search yet says so in one sentence, and asks no model", async () => {
		const { v, model } = chat({ lc: olderLc() });
		Notice.shown.length = 0;
		await v.send("/said isolation forest");
		expect(lines(v)).toEqual(["This version of Lecture Companion cannot search its transcripts yet; update it to use `/said` (nothing was sent to the model)."]);
		expect(model.requests).toEqual([]);
		expect(Notice.shown).toEqual([]);
	});

	it("without words says how it is used, and searches nothing; picked from the list it waits for its words", async () => {
		const { lc, asked } = searchingLc([HIT_A]);
		const { v } = chat({ lc });
		await v.send("/said");
		expect(asked).toEqual([]);
		expect(lines(v)[0]).toMatch(/^Type the words to look for after `\/said`/);
		expect(lines(v)[0]).toMatch(/without the model/);
		await v.runSlash("said");
		expect(v.inputEl.value).toBe("/said ");
	});

	it("leaves out a lecture whose note is in an excluded folder, or gone", async () => {
		const secret: LectureHit = { path: "Private/Therapy 2026-10-03.md", course: "Therapy", date: "2026-10-03", start: 5, text: "The isolation I feel.", score: 3 };
		const gone: LectureHit = { ...HIT_B, path: "Lectures/Deleted.md" };
		const { lc } = searchingLc([secret, HIT_A, gone]);
		const { v, excluded } = chat({ lc });
		excluded.push("Private");
		await v.send("/said isolation");
		expect(cardsOf(v.messagesEl).map((c) => c.course)).toEqual(["ML"]);
		expect(v.messagesEl.textContent).not.toMatch(/Therapy|isolation I feel/);
		expect(v.conversation.messages[1].content).not.toMatch(/Therapy/);
	});

	it("is answered at once while a scheduled job has the model, where a question waits", async () => {
		const { lc } = searchingLc([HIT_A]);
		const { v, plugin, model } = chat({ lc });
		const job = (plugin.busy as BusyGate).acquire("job", "Weekly digest")!;
		expect(v.mustWait("What did the professor say about isolation forests?")).toBe(true);
		expect(v.mustWait("/said isolation")).toBe(false);
		await v.send("/said isolation");
		expect(v.queue.size).toBe(0);
		expect(cardsOf(v.messagesEl)).toHaveLength(1);
		expect(model.requests).toEqual([]);
		job.release();
	});

	it("is not given to the model with the next question", async () => {
		const { lc } = searchingLc([HIT_A]);
		const { v, model } = chat({ lc, agent: true, turns: [{ content: "Random splits." }] });
		await v.send("/said isolation");
		expect(model.requests).toEqual([]);
		await v.send("How does it find outliers?");
		await new Promise((r) => setTimeout(r, 60));
		expect(model.requests).toHaveLength(1);
		expect(JSON.stringify(model.requests[0].messages)).not.toContain("random splits");
		expect(JSON.stringify(model.requests[0].messages)).not.toContain("/said");
	});
});

describe("a saved /said, drawn again", () => {
	it("shows the same cards and the line of how many more, the time playing when the recording still can", async () => {
		const many = Array.from({ length: 9 }, (_, i): LectureHit => ({ ...HIT_A, start: i, text: `Isolation ${i}.` }));
		const first = chat({ lc: searchingLc(many).lc });
		await first.v.send("/said isolation");
		const saved = first.saved.at(-1)!;
		const { v, model } = chat({ lc: searchingLc([], { hasRecording: () => true, play: async () => true }).lc });
		await v.renderHistory(saved);
		expect(cardsOf(v.messagesEl).map((c) => [c.course, c.time, c.plays])).toEqual(Array.from({ length: 8 }, (_, i) => ["ML", `0:0${i}`, true]));
		expect(v.messagesEl.find("lva-said-more").map((e) => e.text)).toEqual(["1 more found; add words to narrow the search."]);
		expect(lines(v)).toEqual([]);
		expect(model.requests).toEqual([]);
	});

	it("draws the cards without Lecture Companion too, with the time as plain text", async () => {
		const first = chat({ lc: searchingLc([HIT_A]).lc });
		await first.v.send("/said isolation");
		const { v } = chat();
		await v.renderHistory(first.saved.at(-1)!);
		expect(cardsOf(v.messagesEl)).toEqual([{ course: "ML", date: "2026-10-02", text: HIT_A.text, time: "12:34", plays: false }]);
	});

	it("says in one line that the lectures are gone when none of their notes is left, and draws the one sentence of a /said without hits", async () => {
		const first = chat({ lc: searchingLc([HIT_A]).lc });
		await first.v.send("/said isolation");
		await first.v.send("/said");
		const saved = first.saved.at(-1)!;
		const { v, all } = chat();
		await all.trash(HIT_A.path);
		await v.renderHistory(saved);
		expect(v.messagesEl.find("lva-said-card")).toEqual([]);
		expect(lines(v)[0]).toBe("The lectures this search found are no longer there.");
		expect(lines(v)[1]).toMatch(/^Type the words to look for after `\/said`/);
	});
});

describe("/said among the commands", () => {
	it("is in the / list after /find, takes its words through a typo, and is listed by /help as working without the model", () => {
		expect(matchCommands("sa").map((c) => c.id)[0]).toBe("said");
		expect(parseSlash("/said isolation forest")?.id).toBe("said");
		expect(SLASH_COMMANDS.findIndex((c) => c.id === "said")).toBe(SLASH_COMMANDS.findIndex((c) => c.id === "find") + 1);
		const typo = unknownSlash("/siad isolation forest")!;
		expect(typo.nearest.map((c) => c.id)).toContain("said");
		expect(correctedCommand(nearestCommands("siad")[0], "/siad isolation forest")).toBe("/said isolation forest");
		const without = HELP_TEXT.split("\n").find((l) => l.startsWith("- Without the model")) ?? "";
		expect(without).toContain("`/said`");
	});
});

describe("the pure parts of /said", () => {
	it("reads the words after the command", () => {
		expect(saidWords("/said  isolation\n forest ")).toBe("isolation forest");
		expect(saidWords("/said")).toBe("");
		expect(saidWords("/saidx")).toBeNull();
		expect(saidWords("/find x")).toBeNull();
	});

	it("keeps only well-formed hits from Lecture Companion, in its order", () => {
		const block = saidBlock([null, { path: 3 }, { ...HIT_A, start: -5, course: 7 }, HIT_B, "x"], "isolation", () => true);
		expect(block?.cards.map((c) => [c.path, c.course, c.start])).toEqual([
			[HIT_A.path, "", 0],
			[HIT_B.path, "ML", 65],
		]);
		expect(saidBlock("not a list", "x", () => true)).toBeNull();
		expect(saidBlock([HIT_A], "x", () => false)).toBeNull();
		expect(saidLinks({ cards: [{ ...HIT_A, course: "" }], more: 0 })).toBe("[[Lectures/ML 2026-10-02|ML 2026-10-02, 2026-10-02, 12:34]]");
	});

	it("reads a saved block field by field, and drops cards whose note is gone", () => {
		expect(readSaid({ cards: [HIT_A, { nope: 1 }], more: "many" })).toEqual({ cards: [{ path: HIT_A.path, course: "ML", date: "2026-10-02", start: 754, text: HIT_A.text }], more: 0 });
		expect(readSaid({ cards: [] })).toBeNull();
		const message: ChatMessage = { role: "assistant", content: "", said: { cards: [HIT_A, HIT_B], more: 2 } };
		expect(restoredSaid(message, (p) => p === HIT_B.path)?.cards.map((c) => c.path)).toEqual([HIT_B.path]);
	});

	it("never throws when asking whether a recording can be played", () => {
		expect(canPlay(null, "x")).toBe(false);
		expect(
			canPlay(
				{
					hasRecording: () => {
						throw new Error("boom");
					},
					play: async () => true,
				},
				"x",
			),
		).toBe(false);
		expect(canPlay({ hasRecording: () => true, play: async () => true }, "x")).toBe(true);
	});
});
