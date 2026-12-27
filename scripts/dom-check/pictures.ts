/**
 * The scenes of the README's pictures (see pictures.mjs): the plugin's own panel and dialogs, drawn
 * by its real code in a plain browser page, over the generated example vault of the benchmark.
 *
 * What is on them is what the code produces from that vault: the first questions, the passages the
 * word search finds, the vault check and the diff. The one thing that needs a model, the answer, is
 * a recorded one: scenario "qa-decision" of bench/0.9.0-fin3-1.json (qwen3.5:9b on an RTX 5070),
 * replayed at the speed it was written, so the times under it are the recorded ones.
 */
import { button, checklist, mount, sleep, until, type Mounted } from "./harness";
import { Modal } from "./obsidian-shim";
import { Agent } from "../../src/agent";
import { ApprovalModal } from "../../src/approval-modal";
import { checksWithFindings } from "../../src/garden-checks";
import { CHAT_CAP, capReport, dailyNoteTest, gardenFixes, gardenVault, planGardenAction, renderGardenChat } from "../../src/gardener";
import { describeMachine, guessMachine } from "../../src/hardware";
import { t } from "../../src/i18n";
import type { ChatRequest, ChatResponse } from "../../src/ollama";
import { DEFAULT_SETTINGS } from "../../src/settings";
import { starters } from "../../src/starters";
import { ALL_TOOLS } from "../../src/tools";
import { WordIndex } from "../../src/word-index";
import { FakeOllama, FakeVault } from "../../tests/fakes";

/* eslint-disable */
interface Recorded {
	question: string;
	answer: string;
	promptMs: number;
	evalMs: number;
	loadMs: number;
	promptTokens: number;
	completionTokens: number;
	numCtx: number;
	model: string;
}
const W = window as any;
const files = W.__vault as { notes: Record<string, string>; others: Record<string, number> };
const recorded = W.__recorded as Recorded;

/** Lucide's icons (ISC licence), which Obsidian draws under these names. */
W.__icons = {
	plus: '<path d="M5 12h14"/><path d="M12 5v14"/>',
	x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
	square: '<rect width="18" height="18" x="3" y="3" rx="2"/>',
	"arrow-down": '<path d="M12 5v14"/><path d="m19 12-7 7-7-7"/>',
	search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
	"text-search": '<path d="M21 6H3"/><path d="M10 12H3"/><path d="M10 18H3"/><circle cx="17" cy="15" r="3"/><path d="m21 19-1.9-1.9"/>',
	clock: '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
	copy: '<rect width="14" height="14" x="8" y="8" rx="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>',
	"undo-2": '<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>',
	history: '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l4 2"/>',
	"file-plus": '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M9 15h6"/><path d="M12 18v-6"/>',
	pencil: '<path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"/><path d="m15 5 4 4"/>',
	"refresh-cw": '<path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/>',
	"clipboard-copy": '<rect width="8" height="4" x="8" y="2" rx="1"/><path d="M8 4H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"/><path d="M16 4h2a2 2 0 0 1 2 2v4"/><path d="M21 14H11"/><path d="m15 10-4 4 4 4"/>',
	"file-input": '<path d="M4 22h14a2 2 0 0 0 2-2V7l-5-5H6a2 2 0 0 0-2 2v4"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M2 15h10"/><path d="m9 18 3-3-3-3"/>',
	"send-horizontal": '<path d="M3.714 3.048a.498.498 0 0 0-.683.627l2.843 7.627a2 2 0 0 1 0 1.396l-2.842 7.627a.498.498 0 0 0 .682.627l18-8.5a.5.5 0 0 0 0-.904z"/><path d="M6 12h16"/>',
};

function exampleVault(): FakeVault {
	const vault = new FakeVault(files.notes);
	for (const [path, size] of Object.entries(files.others)) vault.seedFile(path, size);
	return vault;
}

/** The questions the first screen offers for this vault, worked out as main.ts does. */
function firstQuestions(vault: FakeVault) {
	const notes = vault.listNotes();
	const linkedFrom = new Map(notes.map((n) => [n.path, vault.getMetadata(n.path).backlinks.length] as const));
	return starters({ notes, linkedFrom, openTasks: Object.values(files.notes).some((text) => /^\s*[-*] \[ \]/m.test(text)), skip: dailyNoteTest("Daily") });
}

/** A chat on the example vault. Only the word search is there, as in a vault without the semantic index. */
async function chat(vault: FakeVault): Promise<Mounted> {
	const m = await mount("");
	m.plugin.vault = vault;
	m.plugin.settings.model = recorded.model;
	m.plugin.index.status = () => ({ enabled: false, building: false, indexedFiles: 0, totalChunks: 0, pending: 0, lastError: null });
	m.plugin.starters = firstQuestions(vault);
	// There is no model to load.
	m.plugin.warmModel = async () => undefined;
	(m.view as any).updateStatus();
	m.view.refreshWelcome();
	return m;
}

/** Keeps a time line: `await at(ms)` waits until that long after the start, whatever the steps before took. */
function clock() {
	const t0 = performance.now();
	return async (ms: number) => {
		const left = ms - (performance.now() - t0);
		if (left > 0) await sleep(left);
	};
}

let vault: FakeVault;
let demoChat: Mounted;

/** The recorded model: answers once, after the time it took to read the prompt and as fast as it wrote. */
class RecordedModel extends FakeOllama {
	async chat(req: ChatRequest): Promise<ChatResponse> {
		const at = clock();
		const start = recorded.loadMs + recorded.promptMs;
		// The model wrote the text; the lines with the sources are the plugin's, and it adds them here again.
		const written = recorded.answer.split("\n\nSources:")[0];
		const size = Math.ceil(written.length / recorded.completionTokens);
		const pieces = written.match(new RegExp(`[\\s\\S]{1,${size}}`, "g")) ?? [];
		for (const [i, piece] of pieces.entries()) {
			await at(start + (recorded.evalMs * i) / pieces.length);
			req.onDelta?.({ content: piece });
		}
		await at(start + recorded.evalMs);
		return { message: { role: "assistant", content: written }, doneReason: "stop", promptTokens: recorded.promptTokens, completionTokens: recorded.completionTokens, promptEvalDuration: recorded.promptMs * 1e6, evalDuration: recorded.evalMs * 1e6, loadDuration: recorded.loadMs * 1e6 };
	}
}

/** The chat with the plugin's own agent, set as a new install has it: its search, its cards, its sources. */
async function prepareDemo(): Promise<void> {
	demoChat = await chat(vault);
	const words = new WordIndex(vault, { shouldIndex: () => true });
	const s = DEFAULT_SETTINGS;
	// Read once before the recording: what is shown is a search in a vault that is open, not the first one after a start.
	await words.search(recorded.question, s.preSearchPassages, 3);
	demoChat.plugin.agent = new Agent({
		client: new RecordedModel([]).asClient(),
		vault,
		tools: ALL_TOOLS,
		search: async () => [],
		searchPassages: (q, limit) => words.search(q, limit, 3),
		approve: async (req) => {
			throw new Error(`the demo asked to change ${req.path}`);
		},
		getConfig: () => ({ model: recorded.model, numCtx: recorded.numCtx, temperature: s.temperature, think: false, keepAlive: s.keepAlive, maxIterations: s.maxIterations, maxToolResultChars: s.maxToolResultChars, autoApprove: false, autoContinue: s.autoContinue, preSearch: s.preSearch, preSearchPassages: s.preSearchPassages, extraSystemPrompt: "", citations: s.citations }),
	});
}

/** The recording: the question typed, the passages at once, the answer as fast as it was written. */
async function demo(): Promise<void> {
	const m = demoChat;
	await sleep(1300);
	m.input.focus();
	for (let i = 1; i <= recorded.question.length; i++) {
		m.input.value = recorded.question.slice(0, i);
		m.input.dispatchEvent(new Event("input", { bubbles: true }));
		await sleep(24);
	}
	await sleep(350);
	await m.type(recorded.question);
	await until("the turn to end", () => !!m.box.querySelector(".lva-stats"), 20000);
	await sleep(4200);
}

async function gardenReport() {
	return capReport(await gardenVault(vault, { dailyFolder: "Daily", inboxHeading: "Capture", uncapped: true }));
}

const scenes: Record<string, () => Promise<HTMLElement>> = {
	/** The setup checklist on a new vault: Ollama runs, nothing is downloaded yet. */
	async setup() {
		const machine = guessMachine({ renderer: "ANGLE (NVIDIA, NVIDIA GeForce RTX 4060 (0x00002882) Direct3D11 vs_5_0 ps_5_0, D3D11)", ramGb: 32 });
		const c = checklist("", { models: [], serverError: null, tier: machine.tier }, { machineNote: t("setup.machine", { machine: describeMachine(machine) }), initialTier: machine.tier });
		await until("the checklist", () => button(c.panel, "Set everything up (3.6 GB to download)") !== null);
		return c.panel.querySelector(".modal") as HTMLElement;
	},
	/** "/garden" on the example vault, as the chat shows it. */
	async garden() {
		const m = await chat(vault);
		const report = await gardenReport();
		m.box.classList.add("tall");
		await m.view.showGardenReport(renderGardenChat(report, {}), gardenFixes(report), report, false, checksWithFindings(report, CHAT_CAP).filter((c) => c !== "moved"));
		// The end of the report, with the buttons that act on it.
		m.messages.scrollTop = m.messages.scrollHeight;
		return m.box;
	},
	/** The dialog of one change behind "Link 6 mentions": the daily note of the demo's decision. */
	async diff() {
		const plan = await planGardenAction(vault, "link-mentions", await gardenReport());
		const change = plan!.changes.find((c) => c.path === "Daily/2026-10-14.md")!;
		const panel = (document.getElementById("gallery") as any).createDiv({ cls: "panel lva-dialog-panel wide" }) as HTMLElement;
		Modal.host = panel;
		new ApprovalModal({} as any, { tool: change.tool, path: change.path, before: change.before, after: change.after, summary: change.summary }, "batch").open();
		Modal.host = null;
		(document.activeElement as HTMLElement | null)?.blur();
		return panel;
	},
	async demo() {
		await prepareDemo();
		return demoChat.box;
	},
};

/** The pictures of the store's page (docs/store-listing.md): what stands beside each scene, and how much the scene is enlarged. */
const POSTERS: Record<string, { scene: string; title: string; text: string; zoom: number }> = {
	answer: { scene: "demo", title: "Ask your notes", text: "The answer links to the passages it came from. The model that writes it runs on your own computer.", zoom: 0.95 },
	diff: { scene: "diff", title: "Every edit is a diff first", text: "Approve it or not. What was written can be undone later, one change or a whole message at a time.", zoom: 1.05 },
	garden: { scene: "garden", title: "Tidy the whole vault", text: "Broken links, unlinked mentions, duplicates, orphans: found without any model, with buttons that repair many of them.", zoom: 1 },
	setup: { scene: "setup", title: "Set up in one click", text: "A checklist finds the model that fits your computer. No account, no API key, no telemetry.", zoom: 0.98 },
};

W.__poster = async (name: string) => {
	const p = POSTERS[name];
	vault = exampleVault();
	const gallery = document.getElementById("gallery") as any;
	gallery.empty();
	const el = await scenes[p.scene]();
	if (p.scene === "demo") {
		demoChat.box.classList.add("tall");
		await demoChat.type(recorded.question);
		await until("the turn to end", () => !!demoChat.box.querySelector(".lva-stats"), 20000);
	}
	const poster = gallery.createDiv({ cls: "poster" }) as any;
	const words = poster.createDiv({ cls: "poster-words" });
	words.createDiv({ cls: "poster-name", text: "Local Vault Agent" });
	words.createDiv({ cls: "poster-title", text: p.title });
	words.createDiv({ cls: "poster-text", text: p.text });
	const scene = poster.createDiv({ cls: "poster-scene" });
	scene.style.setProperty("zoom", String(p.zoom));
	const height = `${760 / p.zoom}px`;
	scene.style.setProperty("max-height", height);
	if (el.classList.contains("tall")) el.style.setProperty("height", height);
	scene.appendChild(el);
	await sleep(200);
	// (Only now: a list that is moved to another place begins at its top, and the chat follows its end again.)
	const messages = el.querySelector<HTMLElement>(".lva-messages");
	if (!messages) return;
	messages.scrollTop = p.scene === "demo" ? 0 : messages.scrollHeight;
	await sleep(100);
	el.querySelector(".lva-jump")?.remove();
};

/** Draws one scene, alone on the page, and says where it is. */
W.__scene = async (name: string) => {
	vault = exampleVault();
	(document.getElementById("gallery") as any).empty();
	const el = await scenes[name]();
	await sleep(150);
	const r = el.getBoundingClientRect();
	return { x: r.x, y: r.y, width: r.width, height: r.height };
};
W.__demo = demo;
