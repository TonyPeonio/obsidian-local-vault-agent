import { Notice } from "./obsidian-mock";
import { beforeAll, describe, expect, it } from "vitest";
import { Agent, newConversation, type AgentConfig, type Conversation } from "../src/agent";
import { BusyGate } from "../src/busy";
import { SemanticIndex, weakMatchThreshold, type IndexData } from "../src/index";
import LocalVaultAgentPlugin from "../src/main";
import { MessageQueue } from "../src/message-queue";
import type { ChatRequest, ChatResponse } from "../src/ollama";
import { isExcluded } from "../src/settings";
import { ALL_TOOLS } from "../src/tools";
import type { ChatMessage, FoundCard, Passage } from "../src/types";
import { AgentView } from "../src/view";
import { WordIndex } from "../src/word-index";
import { FakeOllama, FakeVault, type Scripted } from "./fakes";

/**
 * The chat panel and the passages the plugin finds itself, on the view's real code: `/find` from
 * the message box to the cards, the cards under a question while the model has yet to answer,
 * "That's enough", and a saved chat drawn again. Obsidian's elements are replaced by the small
 * stand-in below (what the view creates, in order, with its text, classes and click handlers);
 * nothing here opens a window, and the only model is the scripted one.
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
	/** `old`'s place given to `node`, as a timestamp becomes its button. */
	replaceChild(node: El, old: El): void {
		node.remove();
		const at = this.children.indexOf(old);
		node.parent = this;
		this.children[at] = node;
		old.parent = null;
	}
	insertAfter(node: El, ref: El): void {
		node.remove();
		node.parent = this;
		this.children.splice(this.children.indexOf(ref) + 1, 0, node);
	}
	get nodeName(): string {
		return this.nodeType === 3 ? "#text" : this.tag.toUpperCase();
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

/** A text node, where a reply's timestamps are found: its text splits around one, as in a browser. */
class Txt extends El {
	override nodeType = 3;
	constructor(data: string) {
		super("#text", { text: data });
	}
	get data(): string {
		return this.text;
	}
	splitText(offset: number): Txt {
		const rest = new Txt(this.text.slice(offset));
		this.text = this.text.slice(0, offset);
		this.parent?.insertAfter(rest, this);
		return rest;
	}
}

beforeAll(() => {
	// What Obsidian adds to the window, used where a reply is drawn block by block.
	const g = globalThis as unknown as { createDiv?: () => El; createEl?: (tag: string, opts?: { cls?: string; text?: string; attr?: Record<string, string> }) => El; Node?: unknown };
	g.createDiv ??= () => new El();
	g.createEl ??= (tag, opts) => new El(tag, opts);
	// A class, as in a browser: the test runner itself asks `instanceof Node` of what it compares.
	g.Node ??= class Node {
		static TEXT_NODE = 3;
	};
});

const NOTES = {
	"Projects/Chess Robot.md": "# Chess Robot\n\nThe robot plays chess on a wooden board.\n\n## Decisions\n\nSwitch the gantry supply to 24V after the brownouts in March.\n\n## Parts\n\nThe gantry belts are GT2, six millimetres wide.",
	"Projects/Greenhouse.md": "# Greenhouse\n\n## Watering\n\nThe pump runs for ten minutes at dawn.",
	"Ideas/Sensors.md": "Hall sensors are cheap and detect the chess pieces from below.",
	"Private/Diary.md": "# Diary\n\nThe gantry supply decision kept me awake. I told nobody about the zanzibar trip.",
};

const config: AgentConfig = { model: "fake", numCtx: 8192, temperature: 0, think: undefined, keepAlive: "1m", maxIterations: 4, maxToolResultChars: 4000, autoApprove: false, autoContinue: false, extraSystemPrompt: "", citations: "off" };

/** A model that has been asked and writes nothing until it is stopped: the minute a laptop spends reading the prompt. */
class SilentModel extends FakeOllama {
	private tell: () => void = () => undefined;
	/** Resolves when the model has been asked. */
	readonly asked = new Promise<void>((resolve) => (this.tell = resolve));
	override async chat(req: ChatRequest): Promise<ChatResponse> {
		this.requests.push(req);
		this.tell();
		return new Promise<ChatResponse>((_, reject) => {
			req.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
		});
	}
}

interface Chat {
	conversation: Conversation;
	messagesEl: El;
	inputEl: { value: string; focus(): void };
	queue: MessageQueue;
	asides: ChatMessage[];
	running: boolean;
	send(text: string, attach?: boolean): Promise<void>;
	runSlash(id: string): Promise<void>;
	renderHistory(messages: ChatMessage[]): Promise<void>;
	openFound(card: FoundCard, newLeaf?: boolean): void;
	mustWait(text: string, images?: number): boolean;
	prefill(text: string, keepDraft?: boolean): void;
	beginRestore(): void;
	whenRestored(): Promise<void>;
}

/**
 * An embedding model whose vectors are known: a text points the way of the subjects it names
 * (the gantry, the pump, the sensors, the chess robot), and a text that names none points
 * somewhere of its own, a note one way and a question another. So a question about nothing in the
 * vault is at cosine 0 from every passage, and one about the gantry is close to the gantry's.
 */
class TopicModel extends FakeOllama {
	/** Embedding requests answered before the server stops answering (a build cut short). */
	limit = Infinity;
	override async embed(_model: string, inputs: string[]): Promise<number[][]> {
		if (this.embedCalls.length >= this.limit) throw new Error("the embedding server stopped");
		this.embedCalls.push(inputs);
		return inputs.map((input) => {
			const text = input.toLowerCase();
			const v = [/gantry|supply|24v|belts/g, /pump|watering|greenhouse|dawn/g, /sensors?|hall/g, /chess|robot|board/g].map((subject) => (text.match(subject) ?? []).length);
			const none = v.every((n) => n === 0);
			const note = text.startsWith("search_document:");
			return [...v, none && note ? 1 : 0, none && !note ? 1 : 0];
		});
	}
}

/** The view with a stand-in for the plugin: the search, the index, the word index, the gate and the agent are the real ones. */
async function chat(opts: { semantic?: boolean; model?: FakeOllama; turns?: Scripted[]; agent?: boolean; notes?: Record<string, string>; lc?: unknown; textNodes?: boolean; renderMs?: number } = {}) {
	const excluded: string[] = [];
	const all = new FakeVault({ ...NOTES, ...opts.notes });
	const vault = Object.assign(Object.create(all) as FakeVault, {
		listNotes: () => all.listNotes().filter((n) => !isExcluded(n.path, excluded)),
		exists: (p: string) => all.exists(p) && !isExcluded(p, excluded),
	});
	const shouldIndex = (p: string) => p.endsWith(".md") && !isExcluded(p, excluded);
	const model = opts.model ?? new FakeOllama(opts.turns ?? []);
	let stored: IndexData | null = null;
	const index = new SemanticIndex(model.asClient(), vault, { load: async () => stored, save: async (d) => void (stored = d) }, { getModel: () => "nomic-embed-text", isEnabled: () => opts.semantic ?? false, shouldIndex });
	if (opts.semantic) await index.syncAll();
	const words = new WordIndex(vault, { shouldIndex });
	const proto = LocalVaultAgentPlugin.prototype;
	const saved: ChatMessage[][] = [];
	const opened: [string, boolean][] = [];
	const searches: string[] = [];
	const plugin = {
		busy: new BusyGate(),
		vault,
		index,
		words,
		settings: { maxToolResultChars: 4000, showThinking: false, model: "fake", embeddingModel: "nomic-embed-text", excludedFolders: [] },
		// Not Ollama: the view then does not ask the server which model is in memory.
		client: { provider: "openai" },
		undo: { byId: () => undefined },
		draft: { load: async () => "" },
		findPassages(this: unknown, query: string, o?: Parameters<typeof proto.findPassages>[1]) {
			searches.push(query);
			return proto.findPassages.call(this as LocalVaultAgentPlugin, query, o);
		},
		saveChat: (messages: ChatMessage[]) => void saved.push(JSON.parse(JSON.stringify(messages)) as ChatMessage[]),
		checkOllamaOnce: async () => undefined,
		checkPlacementOnce: async () => undefined,
		countAnswer: async () => false,
		lectureCompanion: () => opts.lc ?? null,
	} as Record<string, unknown>;
	if (opts.agent) {
		plugin.agent = new Agent({
			client: model.asClient(),
			vault,
			tools: ALL_TOOLS,
			search: async () => [],
			// As main.ts wires it.
			searchPassages: async (q, limit): Promise<Passage[]> => (await proto.findPassages.call(plugin as unknown as LocalVaultAgentPlugin, q, { limit })).passages,
			weakMatchBelow: () => weakMatchThreshold("nomic-embed-text"),
			approve: async () => "approve",
			getConfig: () => config,
		});
	} else {
		// `/find` must not come near the agent.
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
	v.app = { workspace: { openLinkText: async (link: string, _from: string, newLeaf: boolean) => void opened.push([link, newLeaf]) } };
	// What needs a real window: the send button, the status line, scrolling, the model picker, a notice for a user who is away.
	v.setSendState = (running: boolean) => void (v.running = running);
	for (const quiet of ["updateStatus", "scrollToBottom", "renderQueue", "renderPending", "autoGrow", "notifyIfAway", "syncApproveAll", "announce", "contentAdded"]) v[quiet] = () => undefined;
	v.populateModels = async () => undefined;
	v.renderMarkdown = async (markdown: string, el: El) => {
		// A rendering that takes its time, as a long reply's does: the turn can be over before its last render is.
		if (opts.renderMs) await new Promise((r) => setTimeout(r, opts.renderMs));
		el.empty();
		// With `textNodes` the text is a text node, as Obsidian's rendering gives it, so its timestamps can become buttons.
		if (opts.textNodes) el.createDiv({ cls: "md" }).append(new Txt(markdown));
		else el.createDiv({ cls: "md", text: markdown });
	};
	/** The public API's `searchPassages`, as another plugin calls it. */
	const api = (query: string, o?: { paths?: string[]; limit?: number }) => proto.searchPassagesForPlugins.call(plugin as unknown as LocalVaultAgentPlugin, query, o);
	return { v, plugin: plugin as { busy: BusyGate }, model, index, words, excluded, saved, opened, searches, all, api };
}

/** Lets what the view started without waiting for it (drawing a finished reply, a zero-delay timer) run. */
const settle = () => new Promise((r) => setTimeout(r, 60));

/** The cards of a "Found in your notes" block as the user reads them. */
const cardsOf = (block: El) => block.find("lva-found-card").map((c) => ({ note: c.find("lva-found-note")[0]?.text, heading: c.find("lva-found-heading")[0]?.text, snippet: c.find("lva-found-snippet")[0]?.text }));

describe("/find in the chat", () => {
	it("shows the passages as cards and asks no model: no chat request, and without an embedding index no request at all", async () => {
		const { v, model, saved, searches } = await chat();
		await v.send("/find gantry supply");
		expect(searches).toEqual(["gantry supply"]);
		expect(model.requests).toEqual([]);
		expect(model.embedCalls).toEqual([]);
		const blocks = v.messagesEl.find("lva-found");
		expect(blocks).toHaveLength(1);
		expect(blocks[0].find("lva-found-title")[0].text).toBe("Found in your notes");
		expect(blocks[0].find("lva-found-kind")[0].text).toBe("by words only");
		expect(cardsOf(blocks[0])[0]).toEqual({ note: "Chess Robot", heading: "Decisions", snippet: "Switch the gantry supply to 24V after the brownouts in March." });
		// Only the passages: no reply of a model under them, and nothing to stop.
		expect(v.messagesEl.find("lva-found-enough")).toEqual([]);
		expect(v.messagesEl.find("md")).toEqual([]);
		expect(v.messagesEl.find("lva-user").map((u) => u.textContent)).toEqual(["/find gantry supply"]);
		// Kept with the chat, marked as not being part of the conversation with the model.
		expect(v.conversation.messages.map((m) => [m.role, m.aside, !!m.found])).toEqual([
			["user", true, false],
			["assistant", true, true],
		]);
		expect(v.conversation.messages[1].content).toContain("[[Projects/Chess Robot#Decisions|Chess Robot › Decisions]]");
		expect(saved.at(-1)?.[1].found?.kind).toBe("words");
	});

	it("goes by meaning and words when the embedding index is ready and nothing has the model: one embedding, still no chat request", async () => {
		const { v, model } = await chat({ semantic: true });
		const before = model.embedCalls.length;
		await v.send("/find gantry supply");
		expect(model.embedCalls.length).toBe(before + 1);
		expect(model.requests).toEqual([]);
		const block = v.messagesEl.find("lva-found")[0];
		expect(block.find("lva-found-kind")[0].text).toBe("by meaning and words");
		expect(cardsOf(block).some((c) => c.note === "Chess Robot" && c.heading === "Decisions")).toBe(true);
	});

	it("opens the note at the heading when a card is clicked, in a new tab with Ctrl or Cmd", async () => {
		const { v, opened } = await chat();
		await v.send("/find gantry supply");
		const card = v.messagesEl.find("lva-found-card")[0];
		expect(card.tag).toBe("button");
		card.click();
		card.click({ ctrlKey: true });
		expect(opened).toEqual([
			["Projects/Chess Robot#Decisions", false],
			["Projects/Chess Robot#Decisions", true],
		]);
	});

	it("does not create a note by a click on a card whose note is gone or excluded since", async () => {
		const { v, opened, all, excluded } = await chat();
		await v.send("/find gantry supply");
		await v.send("/find pump dawn");
		await all.trash("Projects/Greenhouse.md");
		excluded.push("Projects");
		Notice.shown.length = 0;
		for (const card of v.messagesEl.find("lva-found-card")) card.click();
		expect(opened.filter(([link]) => link.startsWith("Projects/"))).toEqual([]);
		expect(Notice.shown).toContain("That note is no longer there.");
		v.openFound({ path: "Ideas/Sensors.md", heading: "", snippet: "x" });
		expect(opened.at(-1)).toEqual(["Ideas/Sensors", false]);
	});

	it("says plainly when nothing was found, with no cards", async () => {
		const { v, model } = await chat();
		await v.send("/find zeppelin");
		expect(v.messagesEl.find("lva-found")).toEqual([]);
		expect(v.messagesEl.find("md").map((m) => m.text)).toEqual(["Nothing in your notes matches “zeppelin”. Try other words, or fewer."]);
		expect(v.conversation.messages.map((m) => [m.role, m.aside, m.found])).toEqual([
			["user", true, undefined],
			["assistant", true, undefined],
		]);
		expect(model.requests).toEqual([]);
	});

	it("without words says how it is used, and searches nothing", async () => {
		const { v, searches } = await chat();
		await v.send("/find");
		expect(searches).toEqual([]);
		expect(v.messagesEl.find("md")[0].text).toMatch(/^Type the words to look for after `\/find`/);
		expect(v.messagesEl.find("md")[0].text).toMatch(/without the model/);
		// Picked from the list of commands, it waits in the message box for its words.
		await v.runSlash("find");
		expect(v.inputEl.value).toBe("/find ");
	});

	it("never returns a passage of an excluded folder", async () => {
		const { v, excluded } = await chat();
		excluded.push("Private");
		await v.send("/find zanzibar gantry supply decision");
		const cards = v.conversation.messages[1].found?.cards ?? [];
		expect(cards.length).toBeGreaterThan(0);
		expect(cards.filter((c) => c.path.startsWith("Private/"))).toEqual([]);
		expect(v.messagesEl.textContent).not.toMatch(/Diary|zanzibar trip|kept me awake/);
	});

	it("is answered at once while a scheduled job has the model, where a question waits; even the embedding model is left alone", async () => {
		const { v, plugin, model } = await chat({ semantic: true });
		const before = model.embedCalls.length;
		const job = plugin.busy.acquire("job", "Weekly digest")!;
		expect(v.mustWait("What did I decide about the gantry?")).toBe(true);
		expect(v.mustWait("/find gantry")).toBe(false);
		await v.send("/find gantry supply");
		expect(v.queue.size).toBe(0);
		const block = v.messagesEl.find("lva-found")[0];
		expect(block.find("lva-found-kind")[0].text).toBe("by words only");
		expect(cardsOf(block)[0]).toMatchObject({ note: "Chess Robot", heading: "Decisions" });
		expect(model.embedCalls.length).toBe(before);
		expect(model.requests).toEqual([]);
		expect(job.stopped).toBe(false);
		job.release();
	});

	it("tells the user when the search itself fails, and adds nothing to the chat", async () => {
		const { v, plugin } = await chat();
		(plugin as unknown as { findPassages: () => Promise<never> }).findPassages = async () => {
			throw new Error("disk on fire");
		};
		Notice.shown.length = 0;
		await v.send("/find gantry");
		expect(Notice.shown).toEqual(["The search of your notes failed: disk on fire"]);
		expect(v.conversation.messages).toEqual([]);
		expect(v.messagesEl.children).toEqual([]);
	});
});

const QUESTION = "What did I decide about the gantry supply?";

describe("a question, and the passages found before the model answers", () => {
	it("shows the cards while the model is still reading, with a button that stops the turn and keeps them", async () => {
		const model = new SilentModel([]);
		const { v, saved } = await chat({ model, agent: true });
		const turn = v.send(QUESTION);
		await model.asked;
		// The model has been asked and has written nothing. The passages are already there.
		expect(model.requests).toHaveLength(1);
		expect(v.running).toBe(true);
		const block = v.messagesEl.find("lva-found")[0];
		expect(block.find("lva-found-title")[0].text).toBe("Found in your notes");
		expect(block.find("lva-found-kind")[0].text).toBe("by words only");
		const cards = cardsOf(block);
		expect(cards[0]).toEqual({ note: "Chess Robot", heading: "Decisions", snippet: "Switch the gantry supply to 24V after the brownouts in March." });
		// Under the card of the search that found them, in the same message.
		expect(block.parent?.find("lva-tool")).toHaveLength(1);
		const enough = block.find("lva-found-enough");
		expect(enough.map((b) => b.text)).toEqual(["That's enough"]);

		enough[0].click();
		await turn;
		expect(v.running).toBe(false);
		// The existing Stop path: the turn is marked as stopped, nothing more was asked of the model.
		expect(v.messagesEl.find("lva-note").map((n) => n.text)).toContain("Stopped.");
		expect(model.requests).toHaveLength(1);
		// The cards stay, the button does not.
		const after = v.messagesEl.find("lva-found");
		expect(after).toHaveLength(1);
		expect(cardsOf(after[0])).toEqual(cards);
		expect(v.messagesEl.find("lva-found-enough")).toEqual([]);
		// And they are in what was saved.
		const last = saved.at(-1)!;
		expect(last.map((m) => m.role)).toEqual(["user", "assistant", "tool"]);
		expect(last[1].found?.cards[0]).toMatchObject({ path: "Projects/Chess Robot.md", heading: "Decisions" });
	});

	it("lets the answer follow as before, and takes the button away when the turn is over", async () => {
		const { v, model } = await chat({ agent: true, turns: [{ content: "You moved the gantry supply to 24V." }] });
		await v.send(QUESTION);
		await settle();
		expect(model.requests).toHaveLength(1);
		expect(v.messagesEl.find("lva-found")).toHaveLength(1);
		expect(v.messagesEl.find("lva-found-enough")).toEqual([]);
		// The block comes before the answer in the chat.
		const order = v.messagesEl.inside().filter((e) => e.cls.has("lva-found") || e.cls.has("md"));
		// (The agent adds its line of sources to an answer that links nothing, as it did before.)
		expect(order.map((e) => (e.cls.has("lva-found") ? "found" : e.text.split("\n")[0]))).toEqual(["found", "You moved the gantry supply to 24V."]);
		expect(v.messagesEl.find("lva-note").map((n) => n.text)).not.toContain("Stopped.");
	});

	it("shows no block when the search found nothing", async () => {
		const { v } = await chat({ agent: true, turns: [{ content: "I found nothing on zeppelins." }] });
		await v.send("What do my notes say about zeppelins?");
		await settle();
		expect(v.messagesEl.find("lva-found")).toEqual([]);
		expect(v.conversation.messages.some((m) => m.found)).toBe(false);
	});

	it("answers a /find typed while the model is busy with the turn, and keeps the turn's own messages together", async () => {
		const model = new SilentModel([]);
		const { v, saved } = await chat({ model, agent: true });
		const turn = v.send(QUESTION);
		await model.asked;
		// A second question would wait in the queue; /find does not.
		await v.send("/find pump dawn");
		expect(v.queue.size).toBe(0);
		const blocks = v.messagesEl.find("lva-found");
		expect(blocks).toHaveLength(2);
		expect(cardsOf(blocks[1])[0]).toMatchObject({ note: "Greenhouse", heading: "Watering" });
		// The turn was not stopped by it, and the model was asked nothing more.
		expect(v.running).toBe(true);
		expect(model.requests).toHaveLength(1);
		// Not yet among the turn's messages: a tool call stays next to its result.
		expect(v.conversation.messages.map((m) => m.role)).toEqual(["user", "assistant", "tool"]);
		expect(v.asides).toHaveLength(2);

		v.messagesEl.find("lva-found-enough")[0].click();
		await turn;
		expect(v.asides).toEqual([]);
		expect(v.conversation.messages.map((m) => [m.role, !!m.aside])).toEqual([
			["user", false],
			["assistant", false],
			["tool", false],
			["user", true],
			["assistant", true],
		]);
		expect(saved.at(-1)?.map((m) => m.role)).toEqual(["user", "assistant", "tool", "user", "assistant"]);
		expect(saved.at(-1)?.[4].found?.cards[0].path).toBe("Projects/Greenhouse.md");
	});

	it("sends the model nothing of an earlier /find with the next question", async () => {
		const { v, model } = await chat({ agent: true, turns: [{ content: "It runs at dawn." }] });
		await v.send("/find gantry supply");
		await v.send("When does the greenhouse pump run?");
		await settle();
		const sent = model.requests[0].messages;
		expect(sent.map((m) => m.role)).toEqual(["system", "user", "assistant", "tool"]);
		expect(sent[1].content.startsWith("When does the greenhouse pump run?")).toBe(true);
		expect(sent.map((m) => m.content).join("\n")).not.toMatch(/\/find|gantry supply to 24V/);
	});
});

describe("a chat that is restored", () => {
	it("draws the cards of the question and of /find again, clickable, with nothing to stop", async () => {
		const first = await chat({ agent: true, turns: [{ content: "You moved the gantry supply to 24V." }] });
		await first.v.send(QUESTION);
		await first.v.send("/find pump dawn");
		await first.v.send("/find zeppelin");
		await settle();
		// What main.ts wrote to chat.json, read back in a new session.
		const messages = JSON.parse(JSON.stringify(first.saved.at(-1))) as ChatMessage[];
		expect(messages.map((m) => m.role)).toEqual(["user", "assistant", "tool", "assistant", "user", "assistant", "user", "assistant"]);

		const second = await chat();
		second.v.conversation = { id: "chat-restored", messages, approveAll: false };
		await second.v.renderHistory(messages);
		const blocks = second.v.messagesEl.find("lva-found");
		expect(blocks).toHaveLength(2);
		expect(blocks[0].find("lva-found-kind")[0].text).toBe("by words only");
		expect(cardsOf(blocks[0])[0]).toEqual({ note: "Chess Robot", heading: "Decisions", snippet: "Switch the gantry supply to 24V after the brownouts in March." });
		expect(cardsOf(blocks[1])[0]).toMatchObject({ note: "Greenhouse", heading: "Watering" });
		expect(second.v.messagesEl.find("lva-found-enough")).toEqual([]);
		// The cards of the question sit with the card of its search, before the answer; the answer and the "nothing found" line are text.
		expect(blocks[0].parent?.find("lva-tool")).toHaveLength(1);
		expect(second.v.messagesEl.find("md").map((m) => m.text.split("\n")[0])).toEqual(["You moved the gantry supply to 24V.", "Nothing in your notes matches “zeppelin”. Try other words, or fewer."]);
		expect(second.v.messagesEl.find("lva-user").map((u) => u.textContent)).toEqual([QUESTION, "/find pump dawn", "/find zeppelin"]);
		blocks[1].find("lva-found-card")[0].click();
		expect(second.opened).toEqual([["Projects/Greenhouse#Watering", false]]);
		// Drawing a chat again asks nobody anything.
		expect(second.model.requests).toEqual([]);
		expect(second.model.embedCalls).toEqual([]);
		expect(second.searches).toEqual([]);
	});

	it("leaves out the cards of a folder that was excluded in between", async () => {
		const first = await chat();
		await first.v.send("/find zanzibar");
		await first.v.send("/find gantry supply decision");
		const messages = JSON.parse(JSON.stringify(first.saved.at(-1))) as ChatMessage[];
		expect(messages[1].found?.cards.map((c) => c.path)).toEqual(["Private/Diary.md"]);

		const second = await chat();
		second.excluded.push("Private");
		await second.v.renderHistory(messages);
		const text = second.v.messagesEl.find("lva-found").map((b) => b.textContent).join("\n");
		expect(text).toContain("Chess Robot");
		expect(text).not.toMatch(/Diary|zanzibar trip|kept me awake/);
		// The block that held only that note is not drawn at all.
		expect(second.v.messagesEl.find("lva-found")).toHaveLength(1);
	});

	it("draws a chat saved before there were cards as it always was", async () => {
		const old: ChatMessage[] = [
			{ role: "user", content: "What did I decide?" },
			{ role: "assistant", content: "", tool_calls: [{ function: { name: "search_passages", arguments: { query: "What did I decide?", limit: 4 } } }] },
			{ role: "tool", content: "1 passage, best first.\n--- [1] Projects/Chess Robot.md › Decisions (score 0.80)\nSwitch.", tool_name: "search_passages" },
			{ role: "assistant", content: "24V." },
		];
		const { v } = await chat();
		await v.renderHistory(old);
		expect(v.messagesEl.find("lva-found")).toEqual([]);
		expect(v.messagesEl.find("lva-tool")).toHaveLength(1);
		expect(v.messagesEl.find("md").map((m) => m.text)).toEqual(["24V."]);
	});

	it("draws one plain line, and no link, for a /find whose notes are all gone or excluded since", async () => {
		const first = await chat();
		await first.v.send("/find zanzibar");
		await first.v.send("/find pump dawn");
		await first.v.send("/find zeppelin");
		const messages = JSON.parse(JSON.stringify(first.saved.at(-1))) as ChatMessage[];
		// What was saved with the cards names the notes as links: for the copied conversation.
		expect(messages[1].content).toContain("[[Private/Diary#Diary|Diary › Diary]]");
		expect(messages[3].content).toContain("[[Projects/Greenhouse#Watering|Greenhouse › Watering]]");

		const second = await chat();
		second.excluded.push("Private");
		await second.all.trash("Projects/Greenhouse.md");
		await second.v.renderHistory(messages);
		expect(second.v.messagesEl.find("lva-found")).toEqual([]);
		// Not the saved line: a click on its link would create the deleted note, and it names the excluded one.
		expect(second.v.messagesEl.find("md").map((m) => m.text)).toEqual([
			"The notes this search found are no longer there.",
			"The notes this search found are no longer there.",
			"Nothing in your notes matches “zeppelin”. Try other words, or fewer.",
		]);
		expect(second.v.messagesEl.textContent).not.toMatch(/\[\[|Diary|Greenhouse|Watering/);
		// The saved chat itself is left as it was.
		expect(messages[1].content).toContain("[[Private/Diary#Diary|Diary › Diary]]");
	});
});

describe("a message sent while the saved chat is still being read", () => {
	const OLD: ChatMessage[] = [
		{ role: "user", content: "What did I decide yesterday?" },
		{ role: "assistant", content: "You moved the gantry supply to 24V." },
	];

	/** A panel that has just been opened: the chat file is being read, and `release` lets the read finish. */
	async function opening() {
		const c = await chat();
		let release: () => void = () => undefined;
		const read = new Promise<void>((resolve) => (release = resolve));
		Object.assign(c.plugin, {
			lastChatId: "chat-of-yesterday",
			lastChatUsage: null,
			loadChat: async () => {
				await read;
				return JSON.parse(JSON.stringify(OLD)) as ChatMessage[];
			},
		});
		c.v.beginRestore();
		return { ...c, release };
	}

	it("comes after the saved chat, which is drawn and kept: a command run right after the panel opens", async () => {
		const { v, saved, release } = await opening();
		// As a right-click entry or a command does it: the panel was opened for it a moment ago.
		const sending = v.send("/find pump dawn");
		await Promise.resolve();
		expect(v.conversation.messages).toEqual([]);
		release();
		await sending;
		expect(v.conversation.id).toBe("chat-of-yesterday");
		expect(v.conversation.messages.map((m) => m.content.split(" (")[0])).toEqual(["What did I decide yesterday?", "You moved the gantry supply to 24V.", "/find pump dawn", "Found in your notes for “pump dawn”"]);
		// Drawn in that order too, and what is written to disk still holds yesterday's chat.
		expect(v.messagesEl.find("lva-user").map((u) => u.textContent)).toEqual(["What did I decide yesterday?", "/find pump dawn"]);
		expect(saved.at(-1)?.map((m) => m.role)).toEqual(["user", "assistant", "user", "assistant"]);
		expect(saved.at(-1)?.[1].content).toBe("You moved the gantry supply to 24V.");
	});

	it("the same for a command picked from the list, and for whoever waits for the panel to be ready", async () => {
		const { v, release } = await opening();
		const picked = v.runSlash("find");
		const ready = v.whenRestored();
		let done = false;
		void ready.then(() => (done = true));
		await Promise.resolve();
		expect(done).toBe(false);
		expect(v.inputEl.value).toBe("");
		release();
		await Promise.all([picked, ready]);
		expect(v.conversation.messages).toHaveLength(2);
		expect(v.inputEl.value).toBe("/find ");
	});

	it("is not kept waiting for good by a chat that cannot be drawn", async () => {
		const c = await chat();
		Object.assign(c.plugin, {
			loadChat: async () => {
				throw new Error("chat.json is unreadable");
			},
		});
		c.v.beginRestore();
		await c.v.whenRestored();
		await c.v.send("/find pump dawn");
		expect(c.v.messagesEl.find("lva-found")).toHaveLength(1);
		// A view that never read a chat (the tests above this group) waits for nothing.
		const plain = await chat();
		await plain.v.whenRestored();
	});
});

describe("what is put into the message box from outside the chat", () => {
	it("goes before a message that is half typed there, when asked to keep it", async () => {
		const { v } = await chat();
		v.inputEl.value = "what is the main point here?";
		v.prefill("About [[Projects/Chess Robot]]: ", true);
		expect(v.inputEl.value).toBe("About [[Projects/Chess Robot]]: what is the main point here?");
		// The same entry used twice adds nothing, and nothing to add leaves the draft alone.
		v.prefill("About [[Projects/Chess Robot]]: ", true);
		v.prefill("", true);
		expect(v.inputEl.value).toBe("About [[Projects/Chess Robot]]: what is the main point here?");
		// An empty box takes the text as it is; a sample question chosen in the chat itself replaces what is there, as before.
		v.inputEl.value = "  ";
		v.prefill("About [[Ideas/Sensors]]: ", true);
		expect(v.inputEl.value).toBe("About [[Ideas/Sensors]]: ");
		v.prefill("What did I write this week?");
		expect(v.inputEl.value).toBe("What did I write this week?");
	});
});

describe("/find and the embedding index", () => {
	it("says that nothing matches when the index is ready and no passage is close: not six cards about something else", async () => {
		const { v, model, excluded } = await chat({ semantic: true, model: new TopicModel([]) });
		// (Without the diary, whose one passage is about the gantry supply too.)
		excluded.push("Private");
		const before = model.embedCalls.length;
		await v.send("/find zeppelinquark");
		// The embedding model was asked, and by meaning there is always a nearest passage.
		expect(model.embedCalls.length).toBe(before + 1);
		expect(v.messagesEl.find("lva-found")).toEqual([]);
		expect(v.messagesEl.find("md").map((m) => m.text)).toEqual(["Nothing in your notes matches “zeppelinquark”. Try other words, or fewer."]);
		expect(v.conversation.messages[1].found).toBeUndefined();
		// A word the notes have is found as before, by meaning and words.
		await v.send("/find gantry supply");
		const block = v.messagesEl.find("lva-found")[0];
		expect(block.find("lva-found-kind")[0].text).toBe("by meaning and words");
		expect(cardsOf(block)[0]).toMatchObject({ note: "Chess Robot", heading: "Decisions" });
	});

	it("falls back to the words when the meaning is far and some note has one of them", async () => {
		const { v } = await chat({ semantic: true, model: new TopicModel([]) });
		await v.send("/find zeppelinquark zanzibar");
		const block = v.messagesEl.find("lva-found")[0];
		expect(block.find("lva-found-kind")[0].text).toBe("by words only");
		expect(cardsOf(block).map((c) => c.note)).toEqual(["Diary"]);
	});

	it("searches the whole vault by its words while the index is being built, and by meaning once it holds the vault", async () => {
		const model = new TopicModel([]);
		// The embedding server answers for one note and then no more: a build that is under way.
		model.limit = 1;
		const { v, index, words, api } = await chat({ semantic: true, model });
		expect(index.status().indexedFiles).toBe(1);
		expect(index.ready).toBe(true);
		expect(index.whole).toBe(false);
		const asked = model.embedCalls.length;

		// The note about the pump is not in the index yet. It is found all the same, and the block says how.
		await v.send("/find pump dawn");
		const block = v.messagesEl.find("lva-found")[0];
		expect(block.find("lva-found-kind")[0].text).toBe("by words only");
		expect(cardsOf(block)[0]).toMatchObject({ note: "Greenhouse", heading: "Watering" });
		expect(model.embedCalls.length).toBe(asked);
		// The same for another plugin, and what was read for the words is kept while the build goes on.
		expect((await api("hall sensors")).map((p) => p.path)).toEqual(["Ideas/Sensors.md"]);
		expect(words.size).toBe(4);

		// The build finishes: by meaning and words now, and the copy read for the words is let go.
		model.limit = Infinity;
		await index.syncAll();
		expect(index.status().indexedFiles).toBe(4);
		expect(index.whole).toBe(true);
		await v.send("/find pump dawn");
		const after = v.messagesEl.find("lva-found")[1];
		expect(after.find("lva-found-kind")[0].text).toBe("by meaning and words");
		expect(cardsOf(after)[0]).toMatchObject({ note: "Greenhouse", heading: "Watering" });
		expect(words.size).toBe(0);
	});

	it("gives another plugin the passage's closeness by meaning as its score, in an order that also counts the words", async () => {
		const { api, excluded } = await chat({ semantic: true, model: new TopicModel([]) });
		excluded.push("Private");
		const found = await api("gantry belts");
		// The passage with both words comes first; the one that is closer by meaning alone comes after it.
		expect(found.slice(0, 2).map((p) => p.heading)).toEqual(["Parts", "Decisions"]);
		expect(found[0].score).toBeCloseTo(2 / Math.sqrt(8), 5);
		expect(found[1].score).toBeCloseTo(3 / Math.sqrt(13), 5);
		expect(found[1].score).toBeGreaterThan(found[0].score);
		// Nothing close, and no note with the word: nothing, as /find says.
		expect(await api("zeppelinquark")).toEqual([]);
	});
});

describe("the passages found before the model answers, when none is close", () => {
	it("are given to the model with the remark that none is close, and not shown as found in the notes", async () => {
		const model = new TopicModel([{ content: "I can search, compile and edit your notes." }]);
		const { v, saved } = await chat({ semantic: true, agent: true, model });
		await v.send("What can you do?");
		await settle();
		// The search was made and its result handed over, as before.
		const sent = model.requests[0].messages;
		expect(sent.map((m) => m.role)).toEqual(["system", "user", "assistant", "tool"]);
		expect(sent[3].content).toMatch(/^\d passages, best first/);
		expect(sent[3].content).toContain("None of these is a close match");
		// The chat shows the card of the search, and no "Found in your notes" under it.
		expect(v.messagesEl.find("lva-tool")).toHaveLength(1);
		expect(v.messagesEl.find("lva-found")).toEqual([]);
		expect(v.conversation.messages.some((m) => m.found)).toBe(false);
		expect(saved.at(-1)?.some((m) => m.found)).toBe(false);
	});

	it("are not shown either when a section happens to have the message's filler words", async () => {
		// "What can you do?" is searched by "can" and "you", and this section has both: it has every
		// word of the question and is ranked first for it. It says nothing about what was asked.
		const notes = { "Garden/Plants.md": "# Plants\n\n## Care\n\nYou can water the plants at dawn." };
		for (const text of ["What can you do?", "Who are you?"]) {
			const model = new TopicModel([{ content: "I can search, compile and edit your notes." }]);
			const { v, saved, index } = await chat({ semantic: true, agent: true, model, notes });
			// The search does return that section with every word matched: only the test of closeness stands between it and a card.
			const first = (await index.searchPassages(text, 4, 3))[0];
			expect(first, text).toMatchObject({ path: "Garden/Plants.md", heading: "Care" });
			expect(first.words?.matched, text).toBe(first.words?.terms);
			await v.send(text);
			await settle();
			const sent = model.requests[0].messages;
			expect(sent.map((m) => m.role), text).toEqual(["system", "user", "assistant", "tool"]);
			expect(sent[3].content, text).toContain("Garden/Plants.md");
			expect(sent[3].content, text).toContain("None of these is a close match");
			expect(v.messagesEl.find("lva-found"), text).toEqual([]);
			expect(v.conversation.messages.some((m) => m.found), text).toBe(false);
			expect(saved.at(-1)?.some((m) => m.found), text).toBe(false);
		}
	});

	it("are shown as before when one is close", async () => {
		const model = new TopicModel([{ content: "You moved the gantry supply to 24V." }]);
		const { v, excluded } = await chat({ semantic: true, agent: true, model });
		excluded.push("Private");
		await v.send(QUESTION);
		await settle();
		expect(model.requests[0].messages[3].content).not.toContain("None of these is a close match");
		const block = v.messagesEl.find("lva-found")[0];
		expect(block.find("lva-found-kind")[0].text).toBe("by meaning and words");
		expect(cardsOf(block)[0]).toMatchObject({ note: "Chess Robot", heading: "Decisions" });
	});
});

describe("timestamps that play the recording", () => {
	/** Lecture Companion with `hasRecording` and `play`, which says which notes it was asked about. */
	const recorder = () => {
		const asked: string[] = [];
		return {
			asked,
			lc: {
				version: 1,
				hasRecording: (path: string) => {
					asked.push(path);
					return false;
				},
				play: async () => true,
			},
		};
	};

	it("asks Lecture Companion about the note a restored answer links to", async () => {
		const { asked, lc } = recorder();
		const { v } = await chat({ lc });
		await v.renderHistory([
			// A question the agent was sent: it carries the turn's context (the date, the open note).
			{ role: "user", content: "When was the supply decided?", context: CONTEXT },
			{ role: "assistant", content: "At [0:05], see [[Chess Robot]]." },
		]);
		expect(asked).toEqual(["Projects/Chess Robot.md"]);
		expect(v.messagesEl.find("md").map((m) => m.text)).toEqual(["At [0:05], see [[Chess Robot]]."]);
	});

	it("asks once the reply is finished", async () => {
		const { asked, lc } = recorder();
		const { v } = await chat({ agent: true, lc, turns: [{ content: "At [0:05], see [[Chess Robot]]." }] });
		await v.send(QUESTION);
		await settle();
		expect(asked).toEqual(["Projects/Chess Robot.md"]);
	});
});

/** What the agent adds to every question it is sent (`Agent.run`): what marks a reply as the model's. */
const CONTEXT = "Today is 2026-12-05. No note is currently open in the editor.";

describe("a timestamp in a chat answer as a button", () => {
	const ROBOT = "Projects/Chess Robot.md";
	const GREENHOUSE = "Projects/Greenhouse.md";
	/** Lecture Companion with a recording of `recorded`; `play` answers `result()` and says what it was asked to play. */
	const player = (recorded: string[]) => {
		const played: [string, number][] = [];
		const state = { result: async (): Promise<boolean> => true };
		const lc = {
			version: 1,
			hasRecording: (path: string) => recorded.includes(path),
			play: async (path: string, seconds: number) => {
				played.push([path, seconds]);
				return state.result();
			},
		};
		return { lc, played, state };
	};
	const buttons = (v: Chat) => v.messagesEl.find("lva-timestamp");
	/** Until the view has drawn what it started without waiting (a slow render), at most a second. */
	const until = async (done: () => boolean) => {
		for (let i = 0; i < 50 && !done(); i++) await new Promise((r) => setTimeout(r, 20));
	};

	it("is a button named after its note in a restored answer, and a click plays the recording from that second", async () => {
		const { lc, played } = player([ROBOT]);
		const { v } = await chat({ lc, textNodes: true });
		await v.renderHistory([
			{ role: "user", content: "When was the supply decided?", context: CONTEXT },
			{ role: "assistant", content: "At [0:05], see [[Chess Robot]]." },
		]);
		const [btn] = buttons(v);
		expect(btn.tag).toBe("button");
		expect(btn.text).toBe("[0:05]");
		expect(btn.getAttribute("aria-label")).toBe("Play the recording of Chess Robot at 0:05");
		// The words around it stay as they were.
		expect(v.messagesEl.find("md")[0].textContent).toBe("At  [0:05] , see [[Chess Robot]].");
		Notice.shown.length = 0;
		btn.click();
		await settle();
		expect(played).toEqual([[ROBOT, 5]]);
		expect(Notice.shown).toEqual([]);
	});

	it("is a button in a finished reply, and says in the notice a /said card uses when the recording cannot be played", async () => {
		const { lc, played, state } = player([ROBOT]);
		const { v } = await chat({ agent: true, lc, textNodes: true, turns: [{ content: "At [0:05], see [[Chess Robot]]." }] });
		await v.send(QUESTION);
		await until(() => buttons(v).length > 0);
		const [btn] = buttons(v);
		expect(btn.getAttribute("aria-label")).toBe("Play the recording of Chess Robot at 0:05");
		state.result = async () => false;
		Notice.shown.length = 0;
		btn.click();
		await settle();
		state.result = async () => {
			throw new Error("no audio device");
		};
		btn.click();
		await settle();
		expect(played).toEqual([
			[ROBOT, 5],
			[ROBOT, 5],
		]);
		expect(Notice.shown).toEqual(["The recording could not be played.", "The recording could not be played."]);
	});

	it("is not made in a restored reply the plugin wrote itself (a quiz step, /help), which never had one live", async () => {
		const { lc } = player([ROBOT]);
		const { v } = await chat({ lc, textNodes: true });
		await v.renderHistory([
			// What `remember` saves for a quiz step: the user's answer and the grading, with no context.
			{ role: "user", content: "The supply went to 24V." },
			{ role: "assistant", content: "Correct. **Answer:** at [0:05] — [[Chess Robot]]" },
			{ role: "user", content: "/help", about: true },
			{ role: "assistant", content: "Ask about [[Chess Robot]] at [0:05].", about: true },
		]);
		expect(buttons(v)).toEqual([]);
		expect(v.messagesEl.find("md").map((m) => m.textContent)).toEqual(["Correct. **Answer:** at [0:05] — [[Chess Robot]]", "Ask about [[Chess Robot]] at [0:05]."]);
	});

	it("plays the note of its own turn when a queued message has started the next one and shortened the chat before the reply was drawn", async () => {
		const { lc, played } = player([ROBOT, GREENHOUSE]);
		const { v } = await chat({ agent: true, lc, textNodes: true, renderMs: 15, turns: [{ content: "At [0:05], see [[Chess Robot]]." }] });
		await v.send(QUESTION);
		// The turn is over, its reply not yet drawn. The next turn shortens the chat from the front
		// (compactHistory) and adds its own messages, about another recorded lecture.
		expect(buttons(v)).toEqual([]);
		const messages = v.conversation.messages;
		const n = messages.length;
		messages.splice(0, n, { role: "user", content: "And the pump?", context: CONTEXT }, ...Array.from({ length: Math.max(1, n - 1) }, (): ChatMessage => ({ role: "assistant", content: "See [[Greenhouse]]." })));
		await until(() => buttons(v).length > 0);
		const [btn] = buttons(v);
		expect(btn.getAttribute("aria-label")).toBe("Play the recording of Chess Robot at 0:05");
		btn.click();
		await settle();
		expect(played).toEqual([[ROBOT, 5]]);
	});
});
