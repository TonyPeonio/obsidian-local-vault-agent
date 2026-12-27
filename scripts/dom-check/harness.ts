/**
 * The chat view's real DOM code, run in a Chromium page against a scripted agent (see run.mjs).
 * Checks what unit tests without a DOM cannot: that a reply streams block by block and a selection
 * in it survives, that the list follows only at the bottom, the status line, the queue, pictures.
 */
import "./obsidian-shim";
import { BusyGate } from "../../src/busy";
import { AgentView } from "../../src/view";
import type { AgentCallbacks, ChatMessage, ToolCall, UsageInfo } from "../../src/types";
import { Agent, type Conversation } from "../../src/agent";
import { ALL_TOOLS } from "../../src/tools";
import { FakeOllama, FakeVault } from "../../tests/fakes";
import { sampleAnswer, standInRender } from "../bench-render";
import { quietPage } from "../../src/drawn-page";
import { ApprovalModal } from "../../src/approval-modal";
import { t } from "../../src/i18n";
import { KNOWN_SERVERS } from "../../src/find-servers";
import { SetupModal, type SetupActions } from "../../src/help-modals";
import { SetupRun } from "../../src/model-download";
import type { ChatRequest, ChatResponse, ModelInfo } from "../../src/ollama";
import { evaluateSetup, type SetupInput } from "../../src/setup";
import type { Starter } from "../../src/starters";
import { examplePrompts, fillPrompt } from "../../src/own-prompts";
import { linkedWith, nearList, nearSkip } from "../../src/near";
import { NearView } from "../../src/near-view";
import { PastChats } from "../../src/past-chats";
import { PastChatsModal } from "../../src/past-chats-modal";
import { WordIndex } from "../../src/word-index";
import { Modal, Notice, renderLog } from "./obsidian-shim";

/* eslint-disable */
export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
export const frame = () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
export async function until(what: string, test: () => boolean, timeoutMs = 8000, detail?: () => unknown): Promise<void> {
	const t0 = performance.now();
	while (!test()) {
		if (performance.now() - t0 > timeoutMs) throw new Error(`timed out waiting for: ${what}${detail ? ` (${JSON.stringify(detail())})` : ""}`);
		await sleep(15);
	}
}

/** One model call of the scripted agent. */
interface Step {
	/** The model call fails with this message. */
	error?: string;
	/** Time before the first piece (the server loads the model or reads the prompt). */
	waitMs?: number;
	thinking?: string;
	content?: string;
	/** What the agent makes of the content afterwards (links, a sources line); defaults to the content. */
	final?: string;
	pieceMs?: number;
	tool?: { name: string; args: Record<string, unknown>; result: string };
	usage?: Partial<UsageInfo>;
}

class ScriptedAgent {
	/** The message of every turn, as the agent received it. */
	calls: string[] = [];
	turns: Step[][] = [];
	running = 0;

	async run(conversation: Conversation, message: string, cb: AgentCallbacks, signal?: AbortSignal): Promise<void> {
		this.calls.push(message);
		this.running++;
		try {
			// The context is what tells a question the agent was asked from a line the plugin answered.
			conversation.messages.push({ role: "user", content: message, context: "Today is Tuesday." });
			const steps = this.turns.shift() ?? [{ content: "Done." }];
			for (const step of steps) {
				cb.onStatus?.("");
				cb.onAssistantStart?.();
				await sleep(step.waitMs ?? 30);
				if (signal?.aborted) return;
				if (step.error) throw new Error(step.error);
				const pieces = (text: string) => text.match(/[\s\S]{1,4}/g) ?? [];
				for (const p of pieces(step.thinking ?? "")) {
					cb.onThinkingDelta?.(p);
					await sleep(step.pieceMs ?? 3);
					if (signal?.aborted) return;
				}
				const content = step.content ?? "";
				for (const p of pieces(content)) {
					cb.onAssistantDelta?.(p);
					await sleep(step.pieceMs ?? 3);
					if (signal?.aborted) return;
				}
				const call: ToolCall | null = step.tool ? { function: { name: step.tool.name, arguments: step.tool.args } } : null;
				const message: ChatMessage = { role: "assistant", content: step.final ?? content, ...(call ? { tool_calls: [call] } : {}) };
				conversation.messages.push(message);
				cb.onAssistantDone?.(message);
				cb.onUsage?.({ promptTokens: 9000, completionTokens: Math.max(1, pieces(content).length), numCtx: 32768, promptEvalMs: 300, evalMs: Math.max(1, pieces(content).length * 25), loadMs: 0, ...step.usage });
				if (call && step.tool) {
					cb.onToolStart?.(call);
					await sleep(40);
					if (signal?.aborted) return;
					conversation.messages.push({ role: "tool", content: step.tool.result, tool_name: step.tool.name });
					cb.onToolDone?.(call, step.tool.result, true);
				}
			}
		} finally {
			this.running--;
		}
	}
}

export interface Mounted {
	view: AgentView;
	agent: ScriptedAgent;
	plugin: any;
	box: HTMLElement;
	messages: HTMLElement;
	input: HTMLTextAreaElement;
	send: HTMLButtonElement;
	status: HTMLElement;
	/** The first part of the status line (what the turn is doing), each time it changed. */
	statusSeen: string[];
	/** Every text the status line had. */
	statusLines: string[];
	type(text: string): Promise<void>;
}

/** A chat view in a 420 x 560 px panel, on a plugin that is all fakes except the gate. */
export async function mount(title: string): Promise<Mounted> {
	const gallery = document.getElementById("gallery")!;
	const cell = (gallery as any).createDiv({ cls: "cell" });
	cell.createDiv({ cls: "cell-title", text: title });
	const box: HTMLElement = cell.createDiv({ cls: "panel" });
	const agent = new ScriptedAgent();
	const vault = new FakeVault({ "Ideas/Plan.md": "# Plan\nThree steps." });
	const saved = new Map<string, ArrayBuffer>();
	const plugin: any = {
		settings: { provider: "ollama", excludedFolders: [], numCtx: 32768, model: "qwen3.5:9b", autoApproveEdits: false, maxToolResultChars: 12000, setupShown: true, showThinking: true, quizQuestions: 5, quizReviewFolder: "Review" },
		busy: new BusyGate(),
		agent,
		vault,
		client: { provider: "ollama", psAnswers: [] as string[][], async ps() { const a = this.psAnswers.length > 1 ? this.psAnswers.shift() : this.psAnswers[0]; return (a ?? ["qwen3.5:9b"]).map((name: string) => ({ name, size: 1, sizeVram: 1 })); }, async listModels() { return [{ name: "qwen3.5:9b", size: 6.6e9, capabilities: ["completion", "tools", "vision"] }]; } },
		index: { status: () => ({ enabled: true, building: false, indexedFiles: 12, totalChunks: 40, pending: 0, lastError: null }), syncAll: async () => undefined },
		gists: { status: () => ({ enabled: false }), syncAll: async () => undefined },
		onIndexStatus: () => () => undefined,
		onGistStatus: () => () => undefined,
		setupRun: { download: null, onChange: () => () => undefined },
		loadChat: async () => null,
		saveChat: () => undefined,
		leaveChat: () => undefined,
		takeUpChat: () => undefined,
		answers: [] as string[][],
		saveAnswer: async (question: string, answer: string) => void plugin.answers.push([question, answer]),
		lastChatId: null,
		lastChatUsage: null,
		undo: { byId: () => undefined, nextTurn: () => 0 },
		draft: { load: async () => "", typed: () => undefined, flush: async () => undefined },
		lectureCompanion: () => null,
		checkOllamaOnce: async () => undefined,
		checkPlacementOnce: async () => undefined,
		countAnswer: async () => false,
		refreshVision: async () => undefined,
		saveSettings: async () => undefined,
		openSetup: () => void plugin.did.push("setup"),
		/** What the plugin was asked to do, by name. */
		did: [] as string[],
		starters: [] as Starter[],
		starterQuestions: () => plugin.starters,
		startsSlowly: () => false,
		usesIndex: true,
		suggestImprovements: async () => void plugin.did.push("garden"),
		trySample: async () => void plugin.did.push("sample"),
		stopJob: () => undefined,
		reportProblem: () => undefined,
		revert: async () => true,
		activeEditorView: () => null,
		showHistory: () => undefined,
		visionAvailable: true,
		described: [] as string[],
		vision: { describe: async (path: string) => (plugin.described.push(path), sleep(60).then(() => "Text: 47\nDescription: a number on a whiteboard.")) },
		saved,
		saveAttachment: async (name: string, data: ArrayBuffer) => {
			// As Obsidian does: a name that is taken gets a number.
			let path = `Attachments/${name}`;
			for (let i = 1; saved.has(path); i++) path = `Attachments/${name.replace(/(\.[a-z]+)$/, ` ${i}$1`)}`;
			saved.set(path, data);
			return path;
		},
		attachmentPreview: (path: string) => (saved.has(path) ? URL.createObjectURL(new Blob([saved.get(path)!], { type: "image/png" })) : null),
	};
	const leaf = { app: { workspace: { openLinkText: async () => undefined } }, containerEl: box };
	const view = new AgentView(leaf as any, plugin);
	await view.onOpen();
	const q = <T extends Element>(sel: string) => box.querySelector(sel) as unknown as T;
	const m: Mounted = {
		view,
		agent,
		plugin,
		box,
		messages: q<HTMLElement>(".lva-messages"),
		input: q<HTMLTextAreaElement>(".lva-input"),
		send: q<HTMLButtonElement>(".lva-send"),
		status: q<HTMLElement>(".lva-status"),
		statusSeen: [],
		statusLines: [],
		async type(text: string) {
			m.input.value = text;
			m.input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
			await sleep(0);
		},
	};
	new MutationObserver(() => {
		const text = m.status.textContent ?? "";
		m.statusLines.push(text);
		const phase = text.split(" · ")[0];
		if (m.statusSeen[m.statusSeen.length - 1] !== phase) m.statusSeen.push(phase);
	}).observe(m.status, { childList: true, characterData: true, subtree: true });
	return m;
}

interface Result {
	scenario: string;
	check: string;
	ok: boolean;
	detail?: string;
}
const results: Result[] = [];
const numbers: Record<string, number | string> = {};
let scenario = "";
function check(name: string, ok: boolean, detail?: unknown): void {
	results.push({ scenario, check: name, ok, ...(ok || detail === undefined ? {} : { detail: typeof detail === "string" ? detail : JSON.stringify(detail) }) });
}
const distanceFromBottom = (el: HTMLElement) => el.scrollHeight - el.scrollTop - el.clientHeight;
const shown = (el: Element | null) => !!el && (el as HTMLElement).style.display !== "none" && (el as HTMLElement).getClientRects().length > 0;

/** 1. A reply is drawn block by block; text selected in a finished paragraph stays selected; the reply is announced once. */
async function streaming(): Promise<void> {
	scenario = "streaming";
	const m = await mount("Streaming: selection kept, announced once");
	const answer = sampleAnswer(500);
	const final = `${answer}\n\nSources: [[Ideas/Plan]]`;
	m.agent.turns.push([{ content: answer, final, pieceMs: 3 }]);
	const announcer = m.box.querySelector(".lva-sr-only") as HTMLElement;
	let announcements = 0;
	new MutationObserver(() => announcements++).observe(announcer, { childList: true, characterData: true, subtree: true });
	renderLog.calls = 0;
	renderLog.chars = 0;
	await m.type("What do my notes say?");
	const bubble = () => m.box.querySelector(".lva-assistant .lva-bubble") as HTMLElement | null;
	await until("three blocks on screen", () => (bubble()?.children.length ?? 0) >= 4);
	check("the bubble being written is kept out of the live region", bubble()!.getAttribute("aria-live") === "off");
	check("the bubble shows the writing cursor", bubble()!.classList.contains("lva-streaming"));
	// Select the first paragraph while the reply is still being written.
	const para = bubble()!.querySelector("p") as HTMLElement;
	const range = document.createRange();
	range.selectNodeContents(para);
	const selection = window.getSelection()!;
	selection.removeAllRanges();
	selection.addRange(range);
	const selected = selection.toString();
	check("a paragraph can be selected while the reply streams", selected.length > 40);
	const heading = bubble()!.firstElementChild;
	await sleep(400);
	check("the selection is still there 400 ms of streaming later", window.getSelection()!.toString() === selected && para.isConnected, window.getSelection()!.toString().slice(0, 60));
	check("the first block is the same node as before", bubble()!.firstElementChild === heading);
	await until("the turn to end", () => m.agent.running === 0 && !m.send.classList.contains("lva-stop"), 15000);
	await until("the finished reply to be drawn", () => !!m.box.querySelector(".lva-actions"));
	check("the selection survives the finished reply being drawn", window.getSelection()!.toString() === selected && para.isConnected);
	check("the writing cursor is gone", !bubble()!.classList.contains("lva-streaming"));
	// What is on screen is exactly what one render of the finished text gives.
	const whole = document.createElement("div");
	whole.insertAdjacentHTML("beforeend", standInRender(final).map((n) => n.html).join(""));
	check("the bubble is exactly one render of the finished text", bubble()!.innerHTML === whole.innerHTML, { got: bubble()!.innerHTML.length, want: whole.innerHTML.length });
	check("the sources line the agent added is there", /Sources:/.test(bubble()!.lastElementChild?.textContent ?? ""));
	check("the finished reply is announced once, one block per line", announcements === 1 && announcer.textContent === bubble()!.innerText && /\S\n+\S/.test(announcer.textContent ?? ""), { announcements });
	numbers["streaming: renderer calls"] = renderLog.calls;
	numbers["streaming: characters handed to the renderer"] = renderLog.chars;
	numbers["streaming: characters of the reply"] = final.length;
	// What the old every-120-ms redraw would have handed over for the same number of draws.
	check("far fewer characters were rendered than the whole reply once per draw", renderLog.chars < (renderLog.calls * final.length) / 4, { chars: renderLog.chars, calls: renderLog.calls });
	// Code in a reply is on the page as something else, and with a sign in it that no one sees. Neither is copied.
	const code = document.createElement("p");
	code.append("Write ", Object.assign(document.createElement("samp"), { textContent: "\u200b= 1 + 1" }), " there");
	bubble()!.append(code);
	selection.removeAllRanges();
	selection.selectAllChildren(code);
	const copied = new ClipboardEvent("copy", { clipboardData: new DataTransfer(), bubbles: true, cancelable: true });
	code.dispatchEvent(copied);
	const [plain, html] = [copied.clipboardData?.getData("text/plain"), copied.clipboardData?.getData("text/html") ?? ""];
	check("code is copied as it was written", plain?.trim() === "Write = 1 + 1 there" && html.includes("<code>= 1 + 1</code>") && !html.includes("samp"), { plain, html });
	code.remove();
	// Something wider than the bubble can be scrolled to its end in the bubble; the chat itself stays put.
	const wide = document.createElement("div");
	wide.style.width = "1600px";
	wide.style.height = "10px";
	bubble()!.append(wide);
	bubble()!.scrollLeft = 5000;
	const list = m.box.querySelector(".lva-messages") as HTMLElement;
	list.scrollLeft = 5000;
	check("a wide table can be scrolled to its end, and the chat does not move sideways", wide.getBoundingClientRect().right <= bubble()!.getBoundingClientRect().right + 1 && list.scrollLeft === 0, { wide: wide.getBoundingClientRect().right, bubble: bubble()!.getBoundingClientRect().right, list: list.scrollLeft });
	wide.remove();
	window.getSelection()!.removeAllRanges();
}

/** 2. The list follows the text at the bottom, stays put when the reader scrolls up, and the button jumps to the latest. */
async function scrolling(): Promise<void> {
	scenario = "scrolling";
	const m = await mount("Scrolled up while text arrives");
	m.agent.turns.push([{ content: sampleAnswer(900), pieceMs: 3 }]);
	const jump = m.box.querySelector(".lva-jump") as HTMLElement;
	await m.type("Write a long answer.");
	await until("the reply to be taller than the panel", () => m.messages.scrollHeight > m.messages.clientHeight + 300);
	await frame();
	check("the list follows the text while the reader is at the bottom", distanceFromBottom(m.messages) < 30, distanceFromBottom(m.messages));
	check("no jump button while following", !shown(jump));
	// The reader scrolls up.
	m.messages.scrollTop -= 200;
	await frame();
	const at = m.messages.scrollTop;
	check("the jump button appears when the reader scrolls up", shown(jump));
	const height = m.messages.scrollHeight;
	await until("more text to arrive", () => m.messages.scrollHeight > height + 150, 8000, () => ({ height, now: m.messages.scrollHeight, client: m.messages.clientHeight, top: m.messages.scrollTop, running: m.agent.running, chars: m.box.querySelector(".lva-assistant .lva-bubble")?.textContent?.length }));
	await frame();
	check("the list stays where the reader put it", Math.abs(m.messages.scrollTop - at) <= 1, { at, now: m.messages.scrollTop });
	check("the button says there is new text below", jump.classList.contains("lva-jump-new") && /new text/.test(jump.getAttribute("aria-label") ?? ""));
	jump.click();
	await frame();
	check("the button goes to the latest and hides", distanceFromBottom(m.messages) < 30 && !shown(jump), distanceFromBottom(m.messages));
	// A slow scroll: a few pixels at a time, as a trackpad sends them, each announced by a wheel event.
	for (let i = 0; i < 12; i++) {
		m.messages.dispatchEvent(new WheelEvent("wheel", { deltaY: -4, bubbles: true }));
		m.messages.scrollTop -= 4;
		await sleep(16);
	}
	await frame();
	check("a slow upward scroll gets away from the stream", shown(jump) && distanceFromBottom(m.messages) >= 30, distanceFromBottom(m.messages));
	await until("the turn to end", () => m.agent.running === 0 && !m.send.classList.contains("lva-stop"), 20000);
	await frame();
	check("still not pulled down when the reply is finished", distanceFromBottom(m.messages) > 100 && shown(jump));
	// The reader's own next message is always shown.
	m.agent.turns.push([{ content: "Short." }]);
	await m.type("And now?");
	await until("the second turn to end", () => m.agent.calls.length === 2 && m.agent.running === 0 && !m.send.classList.contains("lva-stop"));
	await frame();
	check("sending a message goes to the bottom again", distanceFromBottom(m.messages) < 30 && !shown(jump), distanceFromBottom(m.messages));
	// Left scrolled up for the screenshot.
	m.messages.scrollTop -= 260;
	await frame();
}

/** 3. The status line says what the turn is doing, and a line under the reply says how it went. */
async function progress(): Promise<void> {
	scenario = "progress";
	const m = await mount("Progress: loading, reading, writing, summary");
	// Not in memory for the first two answers of /api/ps, then loaded.
	m.plugin.client.psAnswers = [[], [], ["qwen3.5:9b"]];
	m.agent.turns.push([
		{ waitMs: 2600, tool: { name: "search_notes", args: { query: "plan" }, result: "x".repeat(3200) }, usage: { promptTokens: 9100, completionTokens: 24, evalMs: 600, loadMs: 2300 } },
		{ waitMs: 300, thinking: "Let me think about the plan. ".repeat(6), content: sampleAnswer(260), pieceMs: 5, usage: { promptTokens: 10100, completionTokens: 300, evalMs: 7500, loadMs: 0 } },
	]);
	await m.type("What is the plan?");
	await until("the turn to end", () => m.agent.running === 0 && !m.send.classList.contains("lva-stop"), 20000);
	await until("the summary line", () => !!m.box.querySelector(".lva-stats"));
	const seen = m.statusSeen;
	numbers["progress: status line, first turn"] = seen.join(" | ");
	check("says the model is loading while /api/ps does not list it", seen.includes("Loading the model…"), seen);
	check("says so as soon as the server has answered, not a second later", seen.indexOf("Loading the model…") <= 1, seen);
	check("then that the prompt is being read", seen.lastIndexOf("Reading the prompt…") > seen.indexOf("Loading the model…"), seen);
	check("says working while the tool runs", seen.includes("Working…"), seen);
	check("guesses the second call's prompt from the first call's counts", seen.some((s) => /^Reading about 10k tokens…$/.test(s)), seen);
	const thought = m.box.querySelector(".lva-thinking-body")?.textContent ?? "";
	check("all of the thinking is shown in the end, though it is drawn a few times a second and not per token", thought === "Let me think about the plan. ".repeat(6), thought.length);
	check("says thinking, then writing with a rate", seen.some((s) => s.startsWith("Thinking…")) && seen.some((s) => /^Writing… about \d+(\.\d)? tokens\/s$/.test(s)), seen);
	const stats = m.box.querySelector(".lva-stats")!.textContent ?? "";
	numbers["progress: summary line"] = stats;
	// 324 tokens in 8.1 s by the scripted server's own timings.
	check("the summary has the time to the first words, the server's rate, the prompt and the load time", /^\d+(\.\d)? s · first words after \d+(\.\d)? s · 40 tokens\/s · 10k prompt tokens · model loaded in 2\.3 s$/.test(stats), stats);
	check("the summary is not read out after the reply", m.box.querySelector(".lva-stats")!.getAttribute("aria-live") === "off");
	check("the line counts the tool call and the seconds", m.statusLines.some((l) => /^Reading about 10k tokens… · 1 tool call\(s\) · \d+ s · Index/.test(l)), m.statusLines.slice(-12));
	const after = m.status.textContent ?? "";
	check("after the turn the line is back to the index and the context", /Index: 12 notes/.test(after) && /Context 10k \/ 33k/.test(after), after);

	// A notice for a long turn that ends while the user is elsewhere.
	const hasFocus = document.hasFocus;
	const before = Notice.shown.length;
	document.hasFocus = () => true;
	(m.view as any).notifyIfAway(45_000, false);
	check("no notice when Obsidian has the focus", Notice.shown.length === before);
	document.hasFocus = () => false;
	(m.view as any).notifyIfAway(12_000, false);
	check("no notice for a turn under 30 s", Notice.shown.length === before);
	(m.view as any).notifyIfAway(45_000, false);
	const notice = Notice.shown[Notice.shown.length - 1];
	check("a notice that stays for a 45 s turn that ended unfocused", Notice.shown.length === before + 1 && notice.timeout === 0 && /reply is ready \(it took 45 s\)/.test(notice.message), notice?.message);
	(m.view as any).notifyIfAway(95_000, true);
	check("a failed turn says so", /reply failed after 1 min 35 s/.test(Notice.shown[Notice.shown.length - 1].message));
	document.hasFocus = hasFocus;
}

/** 4. Messages sent while a turn runs wait in a visible queue; Stop gives them back. */
async function queueing(): Promise<void> {
	scenario = "queue";
	const m = await mount("Queue: sent while a reply is written");
	m.agent.turns.push([{ content: sampleAnswer(120), pieceMs: 6 }], [{ content: sampleAnswer(200), pieceMs: 8 }]);
	const queue = m.box.querySelector(".lva-queue") as HTMLElement;
	const rows = () => Array.from(queue.querySelectorAll(".lva-queued-text")).map((e) => e.textContent);
	check("no queue to begin with", !shown(queue));
	await m.type("first question");
	await until("the first turn to start", () => m.agent.running === 1);
	await m.type("second question");
	check("a message sent during a turn is queued, visibly", shown(queue) && rows().join("|") === "second question", rows());
	check("the message box is free again", m.input.value === "");
	check("the agent has not been given it yet", m.agent.calls.length === 1);
	check("the queue says when it will be sent", /sent when this reply is finished/.test(queue.textContent ?? ""));
	await m.type("third question");
	check("a second one queues behind it", rows().join("|") === "second question|third question", rows());
	// Take the third back.
	(queue.querySelectorAll(".lva-queued button")[1] as HTMLElement).click();
	check("taking one back puts it in the message box", rows().join("|") === "second question" && m.input.value === "third question", { rows: rows(), input: m.input.value });
	m.input.value = "";
	await until("the queued message to be sent when the turn ends", () => m.agent.calls.length === 2, 15000);
	check("it is sent as typed", m.agent.calls[1] === "second question", m.agent.calls[1]);
	check("the queue is empty and hidden", !shown(queue) && rows().length === 0);
	check("its bubble is in the chat", Array.from(m.box.querySelectorAll(".lva-user .lva-bubble")).map((e) => e.textContent).join("|") === "first question|second question");
	// Stop: what is waiting is not sent.
	await until("the second turn to be running", () => m.send.classList.contains("lva-stop"));
	await m.type("fourth question");
	m.input.value = "half a thought";
	check("queued again", rows().join("|") === "fourth question");
	m.send.click();
	check("Stop empties the queue into the message box, before what was typed", !shown(queue) && m.input.value === "fourth question\n\nhalf a thought", m.input.value);
	await until("the stopped turn to unwind", () => m.agent.running === 0 && !m.send.classList.contains("lva-stop"));
	await sleep(250);
	check("nothing more is sent after Stop", m.agent.calls.length === 2 && m.agent.running === 0);
	check("the chat says it was stopped", /Stopped\./.test(m.messages.textContent ?? ""));
	// Queued again for the screenshot: a job has the model.
	m.input.value = "";
	const job = m.plugin.busy.acquire("job", "Weekly digest");
	await m.type("What changed this week?");
	check("a message sent while a scheduled job runs is queued too", rows().join("|") === "What changed this week?" && /sent when Weekly digest has finished/.test(queue.textContent ?? ""), queue.textContent);
	await frame();
	check("the list is still at its end though the bars under it took room", distanceFromBottom(m.messages) < 30, distanceFromBottom(m.messages));
	numbers["queue: job lease held for the screenshot"] = job ? "yes" : "no";
}

function pngFile(name = "image.png"): File {
	// A valid 1x1 PNG.
	const b64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
	const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
	return new File([bytes], name, { type: "image/png" });
}

/** 5. A picture pasted or dropped into the message box is saved, shown, read and sent with the message. */
async function pictures(): Promise<void> {
	scenario = "pictures";
	const m = await mount("Pictures: pasted into the message box");
	const pending = m.box.querySelector(".lva-pending") as HTMLElement;
	const composer = m.box.querySelector(".lva-composer") as HTMLElement;
	const paste = (files: File[], text = "") => {
		const data = new DataTransfer();
		for (const f of files) data.items.add(f);
		if (text) data.setData("text/plain", text);
		const e = new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true });
		m.input.dispatchEvent(e);
		return e;
	};
	// Text that comes with a picture of itself is pasted as text.
	const textPaste = paste([pngFile()], "copied words");
	await sleep(30);
	check("a paste that has text is left to the message box", !textPaste.defaultPrevented && m.plugin.saved.size === 0);
	// Without a vision model: a notice, nothing saved.
	m.plugin.visionAvailable = false;
	const notices = Notice.shown.length;
	paste([pngFile()]);
	await sleep(30);
	check("without a vision model nothing is saved and a notice says what to set", m.plugin.saved.size === 0 && /vision model/i.test(Notice.shown[Notice.shown.length - 1]?.message ?? "") && Notice.shown.length === notices + 1);
	m.plugin.visionAvailable = true;
	const e = paste([pngFile()]);
	await until("the picture to be saved", () => m.plugin.saved.size === 1);
	await sleep(30);
	const path = Array.from(m.plugin.saved.keys())[0] as string;
	check("the paste is taken", e.defaultPrevented);
	check("saved as an attachment under Obsidian's name for a pasted image", /^Attachments\/Pasted image \d{14}\.png$/.test(path), path);
	check("shown above the message box with its name and a thumbnail", shown(pending) && pending.querySelectorAll(".lva-pending-image").length === 1 && !!pending.querySelector("img") && (pending.textContent ?? "").includes(path.split("/")[1]), pending.textContent);
	// A file that is not a picture, dropped on the composer.
	const dropData = new DataTransfer();
	dropData.items.add(new File(["%PDF"], "report.pdf", { type: "application/pdf" }));
	const drop = new DragEvent("drop", { dataTransfer: dropData, bubbles: true, cancelable: true });
	composer.dispatchEvent(drop);
	await sleep(30);
	check("a dropped file that is not a picture is refused with a notice", drop.defaultPrevented && /report\.pdf is not a picture/.test(Notice.shown[Notice.shown.length - 1]?.message ?? "") && m.plugin.saved.size === 1);
	// A second picture, dropped.
	const dropPng = new DataTransfer();
	dropPng.items.add(pngFile("Whiteboard after meeting.png"));
	composer.dispatchEvent(new DragEvent("drop", { dataTransfer: dropPng, bubbles: true, cancelable: true }));
	await until("the dropped picture to be saved", () => m.plugin.saved.size === 2);
	await sleep(30);
	check("a dropped picture keeps its name", m.plugin.saved.has("Attachments/Whiteboard after meeting.png") && pending.querySelectorAll(".lva-pending-image").length === 2);
	// Leave the second out again.
	(pending.querySelectorAll(".lva-pending-image button")[1] as HTMLElement).click();
	check("a picture can be left out of the message; its file stays", pending.querySelectorAll(".lva-pending-image").length === 1 && m.plugin.saved.size === 2);
	m.agent.turns.push([{ content: "The picture shows the number **47** on a whiteboard." }]);
	await m.type("What number is this?");
	await until("the turn to end", () => m.agent.calls.length === 1 && m.agent.running === 0 && !m.send.classList.contains("lva-stop"));
	check("the picture was read with the vision model before the turn", m.plugin.described.join("|") === path, m.plugin.described);
	check("the status line said so", m.statusSeen.includes("Reading image 1 of 1…"), m.statusSeen);
	const sent = m.agent.calls[0];
	check("the agent got the user's words first", sent.startsWith("What number is this?\n\n(The user attached the following image"), sent.slice(0, 90));
	check("and what was read in the picture, with its path", sent.includes(`--- Attached image: ${path} ---\nText: 47`), sent.slice(-140));
	const user = m.box.querySelector(".lva-user") as HTMLElement;
	check("the chat shows the words and the picture, not the reading", user.querySelector(".lva-bubble")!.textContent === "What number is this?" && !!user.querySelector(".lva-attached-images img"));
	check("nothing is left above the message box", !shown(pending) && pending.children.length === 0);
	// For the screenshot: one more picture waiting.
	paste([pngFile()]);
	await until("the third picture to be saved", () => m.plugin.saved.size === 3);
	await sleep(30);
	m.input.value = "And this one?";
}

const buttons = (el: ParentNode) => Array.from(el.querySelectorAll("button"));
export const button = (el: ParentNode, text: string) => buttons(el).find((b) => b.textContent === text) ?? null;

/** 6. The empty chat: questions made from the vault, what needs no model, and a failed message that leads to the checklist. */
async function firstScreen(): Promise<void> {
	scenario = "first screen";
	const m = await mount("First screen: questions from the vault, and what needs no model");
	const welcome = () => m.box.querySelector(".lva-welcome") as HTMLElement;
	check("before Obsidian has read the vault it shows the four templates", welcome().querySelectorAll(".lva-suggestions")[0].children.length === 4 && !welcome().querySelector(".lva-starter"));
	m.plugin.startsSlowly = () => true;
	m.plugin.starters = [
		{ kind: "topic", name: "Chess Robot", path: "Projects/Chess Robot.md" },
		{ kind: "recent", name: "A rather long note name about greenhouse heating", path: "Ideas/A rather long note name about greenhouse heating.md" },
		{ kind: "tasks", name: "", path: "" },
	];
	m.view.refreshWelcome();
	const starters = Array.from(welcome().querySelectorAll(".lva-starter")).map((b) => b.textContent);
	check("then three questions about the user's own notes", starters.join("|") === "What do my notes say about Chess Robot?|Summarize “A rather long note name about greenhouse heating”|Which tasks are still open in my notes?", starters);
	check("on a slow computer the two that make the model read much say so", Array.from(welcome().querySelectorAll(".lva-welcome-hint")).filter((h) => h.textContent === t("slow.starter")).length === 2);
	check("one first screen, not two", m.box.querySelectorAll(".lva-welcome").length === 1);
	const first = welcome();
	m.view.refreshWelcome();
	check("which is not drawn again each time a note is saved", welcome() === first);
	const wide = buttons(welcome()).filter((b) => b.scrollWidth > b.clientWidth + 1 || b.getBoundingClientRect().right > m.messages.getBoundingClientRect().right);
	check("no button is cut off or wider than the panel", wide.length === 0, wide.map((b) => b.textContent));
	button(welcome(), "Check my vault for broken links, duplicates and orphans")!.click();
	button(welcome(), "Find a passage in my notes")!.click();
	await sleep(30);
	check("the vault check runs, and Find waits in the message box for its words", m.plugin.did.join() === "garden" && m.input.value === "/find " && m.agent.calls.length === 0, m.plugin.did);
	m.input.value = "";
	m.agent.turns.push([{ error: "Cannot reach Ollama at http://localhost:11434. Is it running? (Failed to fetch)" }], [{ error: "Ollama returned an empty response body" }]);
	(welcome().querySelector(".lva-starter") as HTMLElement).click();
	await until("the failed turn to end", () => m.box.querySelectorAll(".lva-error").length === 1 && !m.send.classList.contains("lva-stop"));
	check("a click asks the question", m.agent.calls[0]?.startsWith("What do my notes say about Chess Robot?"), m.agent.calls[0]);
	const failed = m.box.querySelector(".lva-error") as HTMLElement;
	button(failed, "Setup checklist")?.click();
	check("without a server the message leads to the setup checklist", m.plugin.did.includes("setup"), failed.textContent);
	await m.type("And now?");
	await until("the second failed turn to end", () => m.box.querySelectorAll(".lva-error").length === 2 && !m.send.classList.contains("lva-stop"));
	check("another failure does not", button(m.box.querySelectorAll(".lva-error")[1], "Setup checklist") === null && button(m.box.querySelectorAll(".lva-error")[1], "Report this problem") !== null);
	(m.view as any).resetConversation();

	const full = await mount("The model does not fit into the memory");
	full.agent.turns.push([{ error: "model requires more system memory (7.4 GiB) than is available (3.1 GiB)" }]);
	await full.type("What did I decide about the gantry?");
	await until("the turn to end", () => !!full.box.querySelector(".lva-error") && !full.send.classList.contains("lva-stop"));
	check("a model that does not fit is said in plain words, with a button that makes room and asks again", button(full.box, t("memory.askAgain")) !== null && /not enough free memory/.test(full.box.querySelector(".lva-error")!.textContent ?? ""));
}

/** 7. A slow computer: the plugin's own agent answers from the passages alone, and goes on when they do not hold the answer. */
async function quickAnswers(): Promise<void> {
	scenario = "quick answers";
	const m = await mount("Quick answer on a slow computer, and Look further");
	const vault = new FakeVault({ "Projects/Chess Robot.md": "# Chess Robot\n\n## Decisions\n\nSwitch the gantry supply to 24V.", "Ideas/Plan.md": "# Plan\nThree steps." });
	const replies: string[] = [];
	const asked: { tools: boolean }[] = [];
	class Slow extends FakeOllama {
		async chat(req: ChatRequest): Promise<ChatResponse> {
			asked.push({ tools: req.tools !== undefined });
			await sleep(120);
			const content = replies.shift() ?? "";
			for (const piece of content.match(/[\s\S]{1,4}/g) ?? []) {
				req.onDelta?.({ content: piece });
				await sleep(3);
			}
			return { message: { role: "assistant", content }, doneReason: "stop", promptTokens: req.tools ? 9000 : 900, completionTokens: 12, promptEvalDuration: 9e9, evalDuration: 1e9, loadDuration: 1e6 };
		}
	}
	m.plugin.vault = vault;
	m.plugin.warmModel = () => undefined;
	m.plugin.agent = new Agent({
		client: new Slow([]).asClient(),
		vault,
		tools: ALL_TOOLS,
		search: async () => [],
		searchPassages: async () => [{ path: "Projects/Chess Robot.md", heading: "Decisions", crumb: "Decisions", text: "Switch the gantry supply to 24V.", score: 0.8 }],
		approve: async () => "reject",
		getConfig: () => ({ model: "qwen3.5:4b", numCtx: 32768, temperature: 0, think: false, keepAlive: "30m", maxIterations: 6, maxToolResultChars: 12000, autoApprove: false, autoContinue: true, extraSystemPrompt: "", citations: "off" }),
		readSpeed: () => 30,
	});
	const ended = (n: number) => () => m.box.querySelectorAll(".lva-stats").length === n && !m.send.classList.contains("lva-stop");
	replies.push("It is 24V, see [[Projects/Chess Robot]].");
	await m.type("Which voltage did we choose for the gantry supply?");
	await until("the quick answer", () => ended(1)() && !!m.box.querySelector(".lva-quick"));
	check("the answer comes from the short request", asked.length === 1 && !asked[0].tools, asked);
	check("the line under the box said how long the reading takes", m.statusSeen.some((s) => /^Reading about .+ tokens, about (5|10|15) s here…$/.test(s)), m.statusSeen);
	const line = m.box.querySelector(".lva-quick") as HTMLElement | null;
	check("under it: what it was made from, and Look further", line?.textContent === "Answered from the passages above.Look further", line?.textContent);
	check("the size of the short request is not shown as the conversation's", !/900/.test(m.status.textContent ?? ""), m.status.textContent);
	check("the line is not cut off or wider than the panel", !!line && line.scrollWidth <= line.clientWidth + 1 && line.getBoundingClientRect().right <= m.messages.getBoundingClientRect().right);

	replies.push("Decided in August: 24V, see [[Projects/Chess Robot]].");
	const further = button(line!, "Look further") as HTMLButtonElement;
	further.click();
	further.click();
	await until("the whole assistant's answer", ended(2));
	const users = () => Array.from(m.box.querySelectorAll(".lva-user .lva-bubble")).map((b) => b.textContent);
	check("Look further asks the whole assistant, once", asked.length === 2 && asked[1].tools && users()[1] === "Look further in my notes: Which voltage did we choose for the gantry supply?", { asked, users: users() });
	check("whose answer has no such line", m.box.querySelectorAll(".lva-quick").length === 1);

	// Read again after a quick answer: the prompt of the whole assistant is no longer in the server's memory.
	replies.push("24V.", "NOT_IN_PASSAGES", "It is a NEMA 17, see [[Projects/Chess Robot]].");
	(m.view as any).resetConversation();
	(m.plugin.agent as any).kept = null;
	await m.type("Which voltage did we choose for the gantry supply?");
	await until("the first answer of a new chat", () => ended(1)() && !!m.box.querySelector(".lva-quick"));
	await m.type("Which motor turns the gantry?");
	await until("the answer after looking further", ended(2));
	const text = m.messages.textContent ?? "";
	check("a question the passages do not answer is taken further, and says so", asked.length === 5 && !asked[3].tools && asked[4].tools && text.includes("Those passages do not answer it. Looking further"), asked);
	check("the word for that is not on screen", !/NOT_IN|NOT IN/.test(text));
	check("nothing is left looking as if it were still being written", m.box.querySelectorAll(".lva-streaming").length === 0);

	const saved = JSON.parse(JSON.stringify((m.view as any).conversation.messages));
	(m.view as any).resetConversation();
	m.box.querySelector(".lva-welcome")?.remove();
	(m.view as any).conversation.messages = saved;
	await (m.view as any).renderHistory(saved);
	const again = m.box.querySelectorAll(".lva-quick");
	check("after a restart the line stands under the same answer", again.length === 1 && !!button(again[0], "Look further"), again.length);
}

/** The user's own prompts: listed under "/", filled in, sent as if typed; and what happens when something is missing. */
async function promptsOfOnesOwn(): Promise<void> {
	scenario = "own prompts";
	const m = await mount("Your own prompts");
	m.plugin.settings.promptsFolder = "Prompts";
	let selection = "";
	const missed: string[] = [];
	m.plugin.fillOwnPrompt = async (p: { path: string }, input: string) => (await sleep(30), fillPrompt(await m.plugin.vault.read(p.path), { input, selection, note: "Ideas/Plan.md" }));
	m.plugin.sayMissing = (_: unknown, what: string) => void missed.push(what);
	m.plugin.makeExamplePrompts = async () => { for (const n of examplePrompts("Prompts")) await m.plugin.vault.create(n.path, n.content); };
	const items = () => Array.from(m.box.querySelectorAll(".lva-suggest-item")).map((i) => i.querySelector(".lva-suggest-title")!.textContent);
	const typing = (text: string) => { m.input.value = text; m.input.selectionStart = m.input.selectionEnd = text.length; m.input.dispatchEvent(new Event("input", { bubbles: true })); };
	const bubbles = () => Array.from(m.messages.querySelectorAll(".lva-user .lva-bubble")).map((b) => b.textContent);
	const enter = () => m.input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));

	await m.type("/prompts");
	await until("the answer to /prompts", () => /no prompts of your own yet/.test(m.messages.textContent ?? ""));
	const make = Array.from(m.messages.querySelectorAll("button")).find((b) => b.textContent === t("prompt.examples")) as HTMLButtonElement;
	check("without any, a button makes some", !!make);
	make.click();
	await until("the list of them", () => /\/translate/.test(m.messages.textContent ?? ""));
	check("and then lists them", /\/explain-simply[\s\S]*\/open-questions[\s\S]*\/translate/.test(m.messages.textContent ?? ""));
	check("no model was asked", m.agent.turns.length === 0 && m.box.querySelectorAll(".lva-stats").length === 0);

	typing("/");
	check("three of the own come first under /, then the plugin's", items().slice(0, 4).join(" ") === "/explain-simply /fix-spelling-and-grammar /open-questions /find", items());
	typing("/tr");
	enter();
	check("picking one leaves room for words", m.input.value === "/translate " && items().length === 0, m.input.value);
	m.input.value = "/translate German";
	enter();
	await sleep(80);
	check("without a selection nothing is sent, and the line stays", missed.join() === "selection" && m.input.value === "/translate German" && bubbles().length === 2, { missed, box: m.input.value, bubbles: bubbles() });

	selection = "Good morning";
	m.agent.turns.push([{ content: "Guten Morgen." }]);
	enter();
	enter();
	await until("the translation", () => (m.messages.textContent ?? "").includes("Guten Morgen."));
	check("it is sent once, filled in, and shown as it was sent", bubbles().length === 3 && /into German[\s\S]*Good morning/.test(bubbles()[2] ?? "") && m.input.value === "", bubbles());
	await until("the turn to end", () => m.box.querySelectorAll(".lva-stats").length === 1 && !m.send.classList.contains("lva-stop"));
	m.agent.turns.push([{ content: "Not a prompt." }]);
	await m.type("translate nothing");
	await until("an ordinary message", () => (m.messages.textContent ?? "").includes("Not a prompt."));
	check("a message without the slash is an ordinary one", bubbles()[3] === "translate nothing");
	check("nothing is wider than the panel", m.messages.scrollWidth <= m.messages.clientWidth + 1);
}

/** Edit and ask again: the last question comes back into the box, and only sending it replaces the old exchange. */
async function editQuestion(): Promise<void> {
	scenario = "edit a question";
	const m = await mount("Edit and ask again");
	const pencils = () => m.box.querySelectorAll(".lva-edit");
	const bubbles = () => Array.from(m.messages.querySelectorAll(".lva-bubble")).map((b) => b.textContent?.trim());
	const said = () => (m.view as any).conversation.messages.map((x: ChatMessage) => x.content) as string[];
	const bar = () => Array.from(m.box.querySelectorAll(".lva-job-bar")).find((b) => shown(b)) as HTMLElement | undefined;
	// The last answer is drawn a moment after the turn is over: until then its bubble is empty.
	const ended = (n: number) => () => m.box.querySelectorAll(".lva-stats").length === n && !m.send.classList.contains("lva-stop") && bubbles().every((b) => b);
	const key = (k: string) => m.input.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }));

	m.agent.turns.push([{ content: "First answer." }], [{ waitMs: 200, content: "Second answer." }]);
	await m.type("First question?");
	await until("the first answer", ended(1));
	check("the pencil stands under the question", pencils().length === 1 && !!pencils()[0].closest(".lva-user"));
	await m.type("Wich motor?");
	await sleep(60);
	check("not while a reply is written", pencils().length === 0, pencils().length);
	await until("the second answer", ended(2));
	check("then only under the last question", pencils().length === 1 && pencils()[0].closest(".lva-user")!.textContent!.includes("Wich"), pencils().length);

	m.input.value = "half a thought";
	(pencils()[0] as HTMLButtonElement).click();
	check("the question is in the box, and the line says what sending does", m.input.value === "Wich motor?" && /Its answer is replaced when you send it\.Cancel$/.test(bar()?.textContent ?? ""), { box: m.input.value, bar: bar()?.textContent });
	check("the chat is as it was", bubbles().join("|") === "First question?|First answer.|Wich motor?|Second answer.", bubbles());
	key("Escape");
	check("Escape brings back what was being typed", m.input.value === "half a thought" && !bar(), m.input.value);

	(pencils()[0] as HTMLButtonElement).click();
	m.agent.turns.push([{ content: "A NEMA 17." }]);
	await m.type("Which motor?");
	check("the draft is in the box again after sending", m.input.value === "half a thought", m.input.value);
	await until("the new answer", ended(2));
	check("the new exchange stands in place of the old one", bubbles().join("|") === "First question?|First answer.|Which motor?|A NEMA 17.", bubbles());
	check("and the model reads only the new one", said().join("|") === "First question?|First answer.|Which motor?|A NEMA 17.", said());

	// The very first question of a chat, by the keyboard, after a turn that failed.
	(m.view as any).resetConversation();
	m.input.value = "";
	key("ArrowUp");
	check("the up arrow does nothing in an empty chat", m.input.value === "" && !bar());
	m.agent.turns.push([{ error: "The server went away." }]);
	await m.type("Again?");
	await until("the error", () => !!m.box.querySelector(".lva-error") && !m.send.classList.contains("lva-stop"));
	key("ArrowUp");
	check("a question that failed can be asked again", m.input.value === "Again?", m.input.value);
	m.agent.turns.push([{ content: "Now it works." }]);
	key("Enter");
	await until("the answer to it", () => bubbles().includes("Now it works."));
	await until("the turn to end", ended(1));
	check("without the error left standing", !m.box.querySelector(".lva-error") && bubbles().join("|") === "Again?|Now it works.", bubbles());

	// A line of the plugin after the question: nothing is taken back that the new answer would not replace.
	await (m.view as any).appendExchange("/help", "What the agent can do.", true);
	key("ArrowUp");
	check("not offered when something else came after it", pencils().length === 0 && m.input.value === "", { pencils: pencils().length, box: m.input.value });
	const wide = m.messages.scrollWidth <= m.messages.clientWidth + 1;
	check("nothing is wider than the panel", wide);

	// A change to a note that the question led to is named before it is asked again.
	(m.view as any).resetConversation();
	const id = (m.view as any).chatId;
	m.plugin.undo.byId = (n: number) => (n === 7 ? { id: 7, chat: id } : undefined);
	(m.view as any).conversation.messages.push({ role: "user", content: "Fix it", context: "x" }, { role: "tool", content: "ok", changes: [7] }, { role: "assistant", content: "Fixed." });
	await (m.view as any).renderHistory((m.view as any).conversation.messages);
	key("ArrowUp");
	check("the line names a change that stays", /The change it made to your notes stays; \/undo-all takes it back\./.test(bar()?.textContent ?? ""), bar()?.textContent);
	check("in a restored chat too", pencils().length === 1);
}

/** Past chats: New chat keeps the one on screen, the list opens it again, and deleting asks first. */
/** The panel of related notes, on a vault of its own and the real word search. */
async function relatedNotes(): Promise<void> {
	scenario = "related notes";
	const cell = (document.getElementById("gallery") as any).createDiv({ cls: "cell" });
	cell.createDiv({ cls: "cell-title", text: "Related notes beside the open note" });
	const box: HTMLElement = cell.createDiv({ cls: "panel" });
	const filler = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`Other/Note ${i}.md`, `# Note ${i}\n\nThe gantry in passing, item${i} and thing${i}, brownouts of supply ${i}.`]));
	const vault = new FakeVault({
		"Projects/Chess Robot.md": "# Chess Robot\n\nThe gantry moves the pieces. See [[Hall Sensors]].\n\n## Decisions\n\nThe gantry supply is 24V after the brownouts.",
		"Projects/Hall Sensors.md": "# Hall Sensors\n\nThey see the pieces under the gantry.",
		"Projects/Power.md": "# Power\n\n## Supply\n\nWhy the brownouts happened: **the gantry** motors on one supply.",
		"Recipes/Soup.md": "# Soup\n\nLentils, onions and cumin.",
		...filler,
	});
	const words = new WordIndex(vault, { shouldIndex: () => true });
	const on = new Map<string, ((x?: any) => void)[]>();
	const bus = { on: (name: string, fn: (x?: any) => void) => (on.set(name, [...(on.get(name) ?? []), fn]), {}) };
	const fire = (name: string, x?: unknown) => { for (const fn of on.get(name) ?? []) fn(x); };
	const opened: unknown[][] = [];
	const inserted: string[] = [];
	let active: string | null = null;
	let lists = 0;
	let state: unknown = "off";
	let hold = 0;
	let setups = 0;
	const plugin: any = {
		vault,
		activeNote: () => (active ? { path: active } : null),
		onIndexStatus: (fn: (s: unknown) => void) => (on.set("index", [fn]), () => undefined),
		meaningSearch: () => state,
		openSetup: () => void setups++,
		linkTo: (p: string) => `[[${p.replace(/^.*\/|\.md$/g, "")}]]`,
		insertLinkTo: (p: string) => void inserted.push(p),
		async nearNotes(p: string) {
			lists++;
			const delay = hold;
			await sleep(delay);
			if (p.startsWith("Private/")) return null;
			return nearList(p, state === "on" ? "meaning" : "words", ((await words.near(p, 10, nearSkip({}))) ?? []).map((n) => (state === "on" ? { ...n, score: 0.734, shared: undefined } : n)), linkedWith(vault, p));
		},
	};
	const app: any = { workspace: { ...bus, trigger: (...a: unknown[]) => void opened.push(["preview", (a[1] as any).linktext]), openLinkText: (...a: unknown[]) => void opened.push(a) }, metadataCache: bus, vault: bus };
	const view = new NearView({ app, containerEl: box } as any, plugin);
	await view.onOpen();
	const text = () => box.textContent ?? "";
	const rows = () => Array.from(box.querySelectorAll(".lva-near-row")) as HTMLElement[];
	const names = () => rows().map((r) => r.querySelector(".lva-found-note")!.textContent);
	const row = (name: string) => rows().find((r) => r.querySelector(".lva-found-note")!.textContent === name)!;
	const open = (p: string | null) => { active = p; fire("file-open"); };

	await until("the empty panel", () => /Open a note/.test(text()));
	open("Projects/Chess Robot.md");
	await until("the list", () => rows().length > 0);
	check("the two closest notes come first, with the words both have", names().slice(0, 2).sort().join() === "Hall Sensors,Power" && /Both have: .*gantry/.test(row("Power").textContent ?? ""), rows().slice(0, 2).map((r) => r.textContent));
	check("ten at most, and nothing unrelated", rows().length === 10 && !names().includes("Soup"), names());
	const linked = row("Hall Sensors");
	check("a note that is linked already says so and offers no second link", !!linked.querySelector(".lva-near-linked") && !linked.querySelector(".lva-near-insert") && !row("Power").querySelector(".lva-near-linked"), linked.textContent);
	check("without search by meaning it says what that would add", !!button(box, "Set it up"));
	button(box, "Set it up")!.click();
	check("and the button opens the checklist", setups === 1);
	const card = row("Power").querySelector(".lva-found-card") as HTMLButtonElement;
	card.click();
	card.dispatchEvent(new MouseEvent("click", { ctrlKey: true, bubbles: true }));
	card.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
	check("a click opens the note at the passage, with Ctrl in a new tab, and the mouse over it can preview", JSON.stringify(opened) === JSON.stringify([["Projects/Power#Supply", "Projects/Chess Robot.md", false], ["Projects/Power#Supply", "Projects/Chess Robot.md", true], ["preview", "Projects/Power#Supply"]]), opened);
	const data = new DataTransfer();
	card.dispatchEvent(new DragEvent("dragstart", { dataTransfer: data, bubbles: true }));
	check("dragged into a note it is a link", card.draggable && data.getData("text/plain") === "[[Power]]", data.getData("text/plain"));
	(row("Power").querySelector(".lva-near-insert") as HTMLButtonElement).click();
	check("the button puts the link at the cursor", inserted.join() === "Projects/Power.md");
	const wide = rows().filter((r) => r.scrollWidth > r.clientWidth + 1);
	check("no card is wider than the panel", wide.length === 0 && box.querySelector(".lva-near")!.scrollWidth <= box.clientWidth + 1);

	const content = box.querySelector(".lva-near") as HTMLElement;
	content.style.overflow = "auto";
	content.scrollTop = 120;
	const first = rows()[0];
	const made = lists;
	fire("changed", { path: "Recipes/Soup.md" });
	fire("file-open");
	await sleep(400);
	check("another note's change and the same note again make no new list", lists === made);
	fire("changed", { path: "Projects/Chess Robot.md" });
	await until("the list after an edit", () => lists === made + 1, 4000);
	await sleep(60);
	check("an edit that changes nothing in the list leaves it alone", rows()[0] === first && content.scrollTop === 120);
	await vault.modify("Projects/Chess Robot.md", "# Chess Robot\n\nThe gantry moves the pieces. See [[Hall Sensors]] and [[Power]].\n\n## Decisions\n\nThe gantry supply is 24V after the brownouts.");
	fire("changed", { path: "Projects/Chess Robot.md" });
	await until("the new link to show", () => !!row("Power").querySelector(".lva-near-linked"), 4000);
	check("a link that was added shows, and the reader stays where they were", content.scrollTop === 120, content.scrollTop);

	// The first list takes long, the second does not: the first must not come in over it.
	hold = 700;
	open("Projects/Hall Sensors.md");
	await until("the slow list", () => /Reading your notes/.test(text()), 3000);
	hold = 0;
	open("Projects/Power.md");
	await until("the second note's list", () => /Closest to Power/.test(text()));
	await sleep(700);
	check("a slow list says so, and does not replace a later one", /Closest to Power/.test(text()), text().slice(0, 60));

	box.style.display = "none";
	const hidden = lists;
	open("Projects/Chess Robot.md");
	await sleep(400);
	check("hidden, the panel does nothing", lists === hidden);
	box.style.display = "";
	fire("layout-change");
	await until("the list when it is seen again", () => /Closest to Chess Robot/.test(text()));

	state = { done: 4, total: 16 };
	fire("index", { building: false, pending: 0 });
	await until("the progress", () => /4 of 16/.test(text()));
	state = "on";
	fire("index", { building: false, pending: 0 });
	await until("the list by meaning", () => /by meaning/.test(text()) && /73%/.test(text()));
	check("by meaning each has its percentage, and the hint is gone", rows().every((r) => /73%/.test(r.textContent ?? "") && !/Both have/.test(r.textContent ?? "")) && !button(box, "Set it up") && !/4 of 16/.test(text()));
	open("Private/Diary.md");
	await until("the excluded note", () => /excluded folder/.test(text()));
	check("a note in an excluded folder is left alone", rows().length === 0);
	open("Projects/Chess Robot.md");
	await until("the list at the end", () => rows().length > 0);
}

async function pastChats(): Promise<void> {
	scenario = "past chats";
	const m = await mount("Past chats");
	const files = new Map<string, string>();
	const store = new PastChats(
		{
			exists: async (p) => files.has(p) || (p === "chats" && files.size > 0),
			read: async (p) => files.get(p) ?? Promise.reject(new Error("no file")),
			write: async (p, d) => void files.set(p, d),
			remove: async (p) => void files.delete(p),
			mkdir: async () => undefined,
			list: async () => ({ files: [...files.keys()] }),
		},
		"chats",
		() => 100,
	);
	let clock = Date.UTC(2026, 10, 3, 12);
	m.plugin.leaveChat = (messages: ChatMessage[], id: string, usage: UsageInfo | null) => void store.keep({ id, messages, usage }, (clock += 60_000));
	m.plugin.openPastChat = (id: string) => store.open(id);
	const host = document.createElement("div");
	host.className = "modal-host";
	m.box.parentElement!.appendChild(host);
	let dialog: PastChatsModal | null = null;
	m.plugin.showPastChats = async (view: AgentView) => {
		Modal.host = host;
		dialog = new PastChatsModal(m.plugin.app as any, { list: () => store.list(), open: (id) => view.openPastChat(id), delete: (ids) => store.delete(ids), current: () => view.chatId });
		dialog.open();
		Modal.host = null;
	};
	const icon = (label: string) => m.box.querySelector(`.lva-header [aria-label="${label}"]`) as HTMLButtonElement;
	const rows = () => Array.from(host.querySelectorAll(".lva-past-row")) as HTMLElement[];
	const rowTitles = () => rows().map((r) => r.querySelector(".lva-past-title")?.textContent);
	const bubbles = () => Array.from(m.messages.querySelectorAll(".lva-bubble")).map((b) => b.textContent?.trim());
	const ended = (n: number) => () => m.box.querySelectorAll(".lva-stats").length === n && !m.send.classList.contains("lva-stop");

	icon("Past chats").click();
	await until("the empty list", () => !!host.querySelector(".lva-modal-help"));
	check("without past chats the dialog says how they come about", /No past chats yet/.test(host.textContent ?? "") && !host.querySelector("input"));
	dialog!.close();

	m.agent.turns.push([{ content: "A NEMA 17 turns it." }], [{ content: "It is 24V." }]);
	await m.type("Which motor turns the gantry?");
	await until("the first answer", ended(1));
	icon("New chat").click();
	check("New chat shows the first screen", !!m.messages.querySelector(".lva-welcome") && bubbles().length === 0);
	await m.type("Which voltage has the supply?");
	await until("the second answer", ended(1));

	icon("Past chats").click();
	await until("the list", () => rows().length > 0);
	check("the chat that was left is in the list", rowTitles().join() === "Which motor turns the gantry?", rowTitles());
	check("with its date and size", /^2026-11-03 \d\d:\d\d · 1 message from you$/.test(rows()[0].querySelector(".lva-past-about")?.textContent ?? ""), rows()[0].textContent);
	(rows()[0].querySelector(".lva-past-open") as HTMLButtonElement).click();
	await until("the past chat", () => bubbles().includes("A NEMA 17 turns it."));
	await until("the dialog to close", () => rows().length === 0);
	check("it is back as it was, and only it", bubbles().join("|") === "Which motor turns the gantry?|A NEMA 17 turns it.", bubbles());
	check("a line says which chat this is", /^Your chat of .*2026.*Ask on to continue it\.$/.test(m.messages.querySelector(".lva-note")?.textContent ?? ""), m.messages.querySelector(".lva-note")?.textContent);

	const save = () => m.messages.querySelector('.lva-actions [aria-label="Save as a new note"]') as HTMLButtonElement | null;
	save()?.click();
	save()?.click();
	await sleep(20);
	check("an answer can be saved as a note, with its question, once per click", JSON.stringify(m.plugin.answers) === JSON.stringify([["Which motor turns the gantry?", "A NEMA 17 turns it."]]) && !save()?.disabled, m.plugin.answers);

	let seen: string[] = [];
	const run = m.agent.run.bind(m.agent);
	m.agent.run = async (c, message, cb, signal) => {
		seen = c.messages.map((x) => x.content);
		return run(c, message, cb, signal);
	};
	m.agent.turns.push([{ content: "Two of them." }]);
	await m.type("How many?");
	await until("the answer that goes on with it", ended(1));
	check("the model is given the chat it goes on with", seen.join("|") === "Which motor turns the gantry?|A NEMA 17 turns it.", seen);

	icon("Past chats").click();
	await until("the list again", () => rows().length === 2);
	check("both chats are there, the one on screen marked and without a way to delete it", /open now/.test(rows().find((r) => /motor/.test(r.textContent ?? ""))?.textContent ?? "") && host.querySelectorAll(".lva-past-row .lva-past-delete").length === 1, rows().map((r) => r.textContent));
	const filter = host.querySelector("input") as HTMLInputElement;
	filter.value = "voltage";
	filter.dispatchEvent(new Event("input"));
	check("the filter leaves the chats with these words", rowTitles().join() === "Which voltage has the supply?", rowTitles());
	const wide = rows().every((r) => r.scrollWidth <= r.clientWidth + 1);
	check("no row is wider than the dialog", wide);
	const remove = rows()[0].querySelector(".lva-past-delete") as HTMLButtonElement;
	remove.click();
	await sleep(30);
	check("the first click on Delete only asks", remove.textContent === "Delete for good?" && [...files.keys()].filter((f) => /chat-/.test(f)).length === 2, remove.textContent);
	remove.click();
	await until("the chat to be deleted", () => [...files.keys()].filter((f) => /chat-/.test(f)).length === 1);
	dialog!.close();

	// While a reply is written a past chat is not opened over it; New chat stops it and starts clean.
	icon("New chat").click();
	m.agent.turns.push([{ waitMs: 60, content: "Slowly written answer. ".repeat(30), pieceMs: 10 }]);
	await m.type("A long one?");
	await until("the reply to begin", () => !!m.box.querySelector(".lva-streaming"));
	const id = (await store.list())[0].id;
	const before = Notice.shown.length;
	const opened = await m.view.openPastChat(id);
	check("a past chat is not opened over a reply being written", !opened && Notice.shown.slice(before).map((n) => n.message).join() === "Wait for the reply, or stop it, before you open another chat." && bubbles()[0] === "A long one?", { opened, notices: Notice.shown.slice(before).map((n) => n.message), first: bubbles()[0] });
	icon("New chat").click();
	await until("the stopped turn to end", () => m.agent.running === 0 && !m.send.classList.contains("lva-stop"));
	await sleep(60);
	check("New chat during a reply leaves nothing of it on the first screen", !!m.messages.querySelector(".lva-welcome") && m.messages.children.length === 1, m.messages.textContent?.slice(0, 200));
	check("and keeps its question", (await store.list()).some((c) => c.title === "A long one?"));

	// New chat right after opening one: nothing of it is drawn into the new chat.
	const opening = m.view.openPastChat(id);
	await until("the past chat to begin", () => !!m.box.querySelector(".lva-user"));
	(m.view as any).resetConversation();
	await opening;
	await sleep(30);
	check("New chat while a past chat is being drawn leaves nothing of it", m.messages.children.length === 1 && !!m.messages.querySelector(".lva-welcome"), m.messages.textContent?.slice(0, 200));

	// Left open for the picture.
	icon("Past chats").click();
	await until("the list for the picture", () => rows().length === 2);
}

/** A setup checklist over a scripted server, in a panel of its own. */
export function checklist(title: string, start: Partial<SetupInput>, shown: Partial<SetupActions> = {}) {
	const gallery = document.getElementById("gallery")!;
	const cell = (gallery as any).createDiv({ cls: "cell" });
	cell.createDiv({ cls: "cell-title", text: title });
	const panel: HTMLElement = cell.createDiv({ cls: "panel lva-dialog-panel" });
	const state = { provider: "ollama", models: null, serverError: "net::ERR_CONNECTION_REFUSED", chatModel: "qwen3.5:9b", embeddingModel: "nomic-embed-text", semanticSearch: true, index: { indexedFiles: 0, building: false, pending: 0 }, notes: 214, tier: "8", ...start } as SetupInput;
	const did: string[] = [];
	let evaluations = 0;
	/** Ends the download in progress. */
	let finish: (() => void) | null = null;
	let progress: ((f: number | null, status: string, bytes?: { done: number; total: number }) => void) | null = null;
	const run = new SetupRun({
		server: () => state.provider,
		pull: (model, onProgress, signal) =>
			new Promise<void>((res, rej) => {
				did.push(`pull ${model}`);
				progress = onProgress;
				signal.addEventListener("abort", () => rej(new DOMException("Aborted", "AbortError")));
				finish = () => {
					state.models = [...(state.models ?? []), { name: model, size: 1e9 } as ModelInfo];
					res();
				};
			}),
		use: async (model, role) => {
			did.push(`use ${model} ${role}`);
			if (role === "chat") state.chatModel = model;
			else state.index = { indexedFiles: 40, building: true, pending: 174 };
		},
		buildIndex: async () => void did.push("index"),
		tell: (text) => void new Notice(text, 0),
	});
	const actions: SetupActions = {
		initialTier: "8",
		machineNote: "Seen on this computer: NVIDIA GeForce RTX 4060, 8 GB.",
		evaluate: async (tier) => {
			evaluations++;
			await sleep(5);
			return evaluateSetup({ ...state, tier });
		},
		run,
		openSettings: () => void did.push("settings"),
		trySample: async () => void did.push("sample"),
		slowMachine: async () => [],
		useServer: async (server) => {
			did.push(`server ${server.name}`);
			state.provider = server.provider;
			state.models = server.models.map((name) => ({ name, size: 0 }));
			state.chatModel = server.models[0];
			state.semanticSearch = false;
		},
		checkVault: () => void did.push("garden"),
		findPassage: () => void did.push("find"),
		...shown,
	};
	Modal.host = panel;
	const modal = new SetupModal({} as any, actions);
	modal.open();
	Modal.host = null;
	return { panel, state, did, modal, actions, evaluations: () => evaluations, finish: () => finish?.(), progress: (...a: Parameters<NonNullable<typeof progress>>) => progress?.(...a) };
}

/** 7. The setup checklist: no server, a server that appears, everything with one button, Cancel, and another server found. */
async function setup(): Promise<void> {
	scenario = "setup checklist";
	const c = checklist("Setup: everything with one button", {});
	const list = c.panel.querySelector(".lva-setup-list") as HTMLElement;
	const stepText = (id: string) => (Array.from(list.querySelectorAll(".lva-setup-step")).find((s) => s.querySelector(".lva-setup-name")?.textContent === id)?.textContent ?? "").trim();
	await until("the list", () => list.querySelectorAll(".lva-setup-step").length === 4);
	check("without a server it says what Ollama is, with a button to get it", /free program/.test(list.textContent ?? "") && button(list, "Get Ollama") !== null && button(list, "Open settings") !== null, list.textContent);
	check("and offers what works without a model", button(list, "Check my vault") !== null && button(list, "Find a passage") !== null);
	const before = list.firstElementChild;
	const looked = c.evaluations();
	await until("it to look again by itself", () => c.evaluations() > looked, 6000);
	await sleep(40);
	check("looking again changes nothing on screen while nothing changed", list.firstElementChild === before);
	c.state.models = [];
	await until("the server to be noticed", () => button(list, "Set everything up (3.6 GB to download)") !== null, 6000, () => list.textContent);
	check("a server that was started is noticed without a click, and one button does the rest", c.did.length === 0);
	const looks = c.evaluations();
	button(list, "Set everything up (3.6 GB to download)")!.click();
	await until("the first download", () => c.did.length === 1);
	c.progress(0.36, "pulling", { done: 1.2e9, total: 3.3e9 });
	check("the download shows how far it is", (list.textContent ?? "").includes("Downloading qwen3.5:4b: 1.2 GB of 3.3 GB (36%)"), list.textContent);
	check("meanwhile only Cancel can be pressed", buttons(list).filter((b) => !b.disabled).map((b) => b.textContent).join() === "Cancel the download", buttons(list).map((b) => `${b.textContent}:${b.disabled}`));
	await sleep(2700);
	check("and the list is left alone while it runs", c.evaluations() === looks && (list.textContent ?? "").includes("(36%)"));
	const notices = Notice.shown.length;
	button(list, "Cancel the download")!.click();
	await until("the list after Cancel", () => button(list, "Set everything up (3.6 GB to download)")?.disabled === false);
	check("Cancel stops it, says that what arrived is kept, and offers it again", /go(es)? on from there/.test(Notice.shown[notices]?.message ?? "") && c.did.join() === "pull qwen3.5:4b", Notice.shown[notices]?.message);
	button(list, "Set everything up (3.6 GB to download)")!.click();
	await until("the first download again", () => c.did.length === 2);
	c.finish();
	await until("the second download", () => c.did.length === 4);
	c.finish();
	await until("the finished list", () => /Indexing… 40 of 214 notes/.test(stepText("Notes indexed")), 6000, () => list.textContent);
	check("both models are downloaded and chosen, in order", c.did.slice(1).join("|") === "pull qwen3.5:4b|use qwen3.5:4b chat|pull nomic-embed-text|use nomic-embed-text embed", c.did);
	c.state.index = { indexedFiles: 214, building: false, pending: 0 };
	await until("the index to be shown as ready", () => /214 notes indexed/.test(stepText("Notes indexed")), 6000);
	check("the index is followed to the end, and then it says all is set", /All set/.test(list.textContent ?? ""));
	const settled = c.evaluations();
	await sleep(2800);
	check("after which it stops looking", c.evaluations() === settled);

	const own = checklist("Setup: LM Studio is running, Ollama is not", { found: [{ ...KNOWN_SERVERS[1], models: ["qwen2.5-7b-instruct"] }] });
	const ownList = own.panel.querySelector(".lva-setup-list") as HTMLElement;
	await until("the found server", () => button(ownList, "Use LM Studio") !== null);
	const boxes = Array.from(ownList.querySelectorAll(".lva-setup-step"));
	const squeezed = boxes.filter((s) => (s.querySelector(".lva-setup-text") as HTMLElement).clientWidth < 150 || (s as HTMLElement).scrollWidth > (s as HTMLElement).clientWidth + 1);
	check("two buttons leave room for the text beside them", squeezed.length === 0, squeezed.map((s) => (s as HTMLElement).innerText));

	const left = checklist("closed", { models: [] });
	const leftList = left.panel.querySelector(".lva-setup-list") as HTMLElement;
	await until("the list", () => button(leftList, "Download qwen3.5:4b (3.3 GB)") !== null);
	button(leftList, "Download qwen3.5:4b (3.3 GB)")!.click();
	await until("the download", () => left.did.length === 1);
	left.progress(0.36, "pulling", { done: 1.2e9, total: 3.3e9 });
	left.modal.close();
	Modal.host = left.panel;
	const again = new SetupModal({} as any, left.actions);
	again.open();
	Modal.host = null;
	const againList = left.panel.querySelector(".lva-setup-list") as HTMLElement;
	await until("the list of the checklist opened again", () => button(left.panel, "Cancel the download") !== null);
	check("opened again, the checklist shows the same download and begins no second one", (left.panel.textContent ?? "").includes("Downloading qwen3.5:4b: 1.2 GB of 3.3 GB (36%)") && buttons(againList).filter((b) => !b.disabled).map((b) => b.textContent).join() === "Cancel the download" && left.did.length === 1, left.panel.textContent);
	again.close();
	const asked = left.evaluations();
	const said = Notice.shown.length;
	left.finish();
	await until("the notice", () => Notice.shown.length > said);
	check("closed during a download, it goes on, the model is chosen and a notice says so", left.did.join("|") === "pull qwen3.5:4b|use qwen3.5:4b chat" && /qwen3\.5:4b is downloaded and ready/.test(Notice.shown[said].message), left.did);
	await sleep(2700);
	check("and the closed dialog asks nothing more", left.evaluations() === asked);
	(left.panel.parentElement as HTMLElement).remove();

	const have = checklist("Setup: a model is already here", { models: [{ name: "llama3.1:8b", size: 4.9e9 }, { name: "nomic-embed-text:latest", size: 2.7e8 }], index: { indexedFiles: 214, building: false, pending: 0 } });
	const haveList = have.panel.querySelector(".lva-setup-list") as HTMLElement;
	await until("the list", () => button(haveList, "Use llama3.1:8b") !== null);
	check("a model that is already here is offered beside the download", button(haveList, "Download qwen3.5:4b (3.3 GB)")?.classList.contains("mod-cta") === true && button(haveList, "Use llama3.1:8b")?.classList.contains("mod-cta") === false);
	button(ownList, "Use LM Studio")!.click();
	await until("the other server in use", () => /All set/.test(ownList.textContent ?? ""), 6000, () => ownList.textContent);
	check("one click uses the server that was found", own.did.join() === "server LM Studio");
}

/** 12. What the second look (src/drawn-page.ts) takes out of a page was not asked for before: run.mjs has a server that counts. */
async function loadsNothing(): Promise<void> {
	scenario = "What is taken out of the page of a reply is never asked for";
	const server = `http://127.0.0.1:${new URLSearchParams(location.search).get("counting")}`;
	const kinds: Record<string, (address: string) => string> = {
		picture: (a) => `<p>a <img src="${a}" alt="b"></p>`,
		sizes: (a) => `<img srcset="${a} 2x" alt="b">`,
		video: (a) => `<video src="${a}"></video>`,
		still: (a) => `<video poster="${a}"></video>`,
		source: (a) => `<audio preload="auto"><source src="${a}"></audio>`,
		form: (a) => `<form><img src="${a}"></form>`,
		drawing: (a) => `<svg><image href="${a}"></image></svg>`,
		older: (a) => `<svg><image xlink:href="${a}"></image></svg>`,
		field: (a) => `<input type="image" src="${a}">`,
		background: (a) => `<table background="${a}"><tr><td>a</td></tr></table>`,
		style: (a) => `<div style="background:url(${a})">a</div>`,
		embed: (a) => `<embed src="${a}">`,
		object: (a) => `<object data="${a}"></object>`,
		note: (a) => `<span class="internal-embed" src="Clip"><img src="${a}"></span>`,
	};
	const box = document.body.appendChild(document.createElement("div"));
	for (const [kind, html] of Object.entries(kinds))
		for (const look of ["plain", "quiet"]) {
			// As Obsidian does it: the page is made apart, brought into this one and then given to what looks at it.
			const template = document.createElement("template");
			template.innerHTML = html(`${server}/${look}/${kind}.png`);
			const el = document.createElement("div");
			el.appendChild(document.importNode(template.content, true));
			if (look === "quiet") quietPage(el, () => true);
			box.appendChild(el);
		}
	const asked = async () => (await (await fetch(`${server}/asked`)).json()) as string[];
	const loads = ["picture", "sizes", "still", "drawing", "form"];
	let all: string[] = [];
	// (On a busy computer the last one takes a while. What was looked at stands behind the others, and would come after them.)
	for (let i = 0; i < 40 && !loads.every((k) => all.includes(`/plain/${k}.png`)); i++) {
		await sleep(250);
		all = await asked();
	}
	await sleep(700);
	all = await asked();
	check("the counting server is asked for what nobody looked at", loads.every((k) => all.includes(`/plain/${k}.png`)), all);
	check("and for nothing of what was", !all.some((a) => a.startsWith("/quiet/")), all.filter((a) => a.startsWith("/quiet/")));
	box.remove();
}

/** 13. The diff dialog of a change with several parts, one of which would load a picture: as wide as on a computer, and as narrow as on a phone. */
async function diffDialog(): Promise<void> {
	const filler = (what: string) => Array.from({ length: 12 }, (_, i) => `${what}, line ${i + 1}: the frame is sanded, primed and painted twice before the wheels go on.`).join("\n\n");
	const before = `# Bicycle\n\nThe chain is worn.\n\n${filler("Frame")}\n\nThe brakes squeal.\n\n${filler("Wheels")}\n\nThe light flickers.\n`;
	const after = before.replace("The chain is worn.", "The chain is new since May and has 116 links.").replace("The brakes squeal.", "The brakes are quiet again.\nPads: resin.").replace("The light flickers.", "The light is fine.\n\n![map](https://pictures.example/a-rather-long-address/that-does-not-fit-into-one-line-of-a-phone.png?id=0123456789)");
	for (const width of [640, 340]) {
		scenario = `diff dialog, ${width} pixels wide`;
		const cell = (document.getElementById("gallery") as any).createDiv({ cls: "cell" });
		cell.createDiv({ cls: "cell-title", text: scenario });
		const panel: HTMLElement = cell.createDiv({ cls: "panel lva-dialog-panel" });
		panel.style.width = `${width}px`;
		Modal.host = panel;
		const modal = new ApprovalModal({} as any, { tool: "replace_note", path: "Projects/Bicycle.md", before, after, summary: "Bring Projects/Bicycle.md up to date", onParts: () => undefined }, "chat");
		modal.open();
		Modal.host = null;
		const el = (sel: string) => panel.querySelector(sel) as HTMLElement;
		const diff = el(".lva-diff");
		// Obsidian's window gives both; this page is much larger than a phone.
		modal.modalEl.style.width = "auto";
		diff.style.maxHeight = "300px";
		const boxes = Array.from(diff.querySelectorAll<HTMLInputElement>("input[type=checkbox]"));
		check("each of the three parts has a box", boxes.length === 3 && boxes.every((b) => b.checked && b.offsetWidth > 0));
		check("the picture is named over the diff", /pictures\.example/.test(el(".lva-approval-risks").textContent ?? ""), el(".lva-approval-risks").textContent);
		check("nothing is wider than the dialog", panel.scrollWidth <= panel.clientWidth + 1, [panel.scrollWidth, panel.clientWidth]);
		const line = el(".lva-diff-risk");
		const inSight = () => line.getBoundingClientRect().bottom <= diff.getBoundingClientRect().bottom + 1 && line.getBoundingClientRect().top >= diff.getBoundingClientRect().top - 1;
		check("its line is out of sight at first", !inSight());
		el(".lva-risk-go").click();
		await until("the line to be in sight", inSight);
		check("a click on it shows its line", true);
		boxes[2].click();
		check("without that part there is no warning, and the button says how much is written", !el(".lva-approval-risks") && el("button.mod-cta").textContent === t("approve.some", { taken: 2, count: 3 }), el("button.mod-cta").textContent);
		boxes[2].click();
		boxes[1].click();
		diff.scrollTop = 0;
		check("the part left out is still there to be read", !!el(".lva-diff-part.lva-left-out") && Number(getComputedStyle(el(".lva-diff-part.lva-left-out")).opacity) > 0.3);
	}
}

async function run(): Promise<{ results: Result[]; numbers: Record<string, number | string>; error?: string }> {
	try {
		// run.mjs opens one page per part, so that the two run side by side.
		const only = new URLSearchParams(location.search).get("part");
		if (only !== "setup") for (const s of [streaming, scrolling, progress, queueing, pictures, firstScreen, quickAnswers, relatedNotes, pastChats, editQuestion, promptsOfOnesOwn, loadsNothing]) await s();
		if (only !== "chat") for (const s of [setup, diffDialog]) await s();
	} catch (err) {
		return { results, numbers, error: `${scenario}: ${(err as Error).stack ?? String(err)}` };
	}
	return { results, numbers };
}

// pictures.ts imports the pieces above for the README's pictures; only run.mjs calls this.
(window as any).__run = run;
