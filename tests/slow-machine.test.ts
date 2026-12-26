import { beforeEach, describe, expect, it } from "vitest";
import type { App } from "obsidian";
import { Modal } from "./obsidian-mock";
import { Agent, PRE_SEARCH_LIMIT, buildSystemPrompt, fitsWindow, newConversation, preSearchLimit, type AgentConfig } from "../src/agent";
import LocalVaultAgentPlugin from "../src/main";
import type { ChatRequest, ChatResponse } from "../src/ollama";
import { outlineBudget } from "../src/outline";
import type { SlowMachineUi } from "../src/prompt-modals";
import { DEFAULT_SETTINGS, migrateSettings, type LocalVaultAgentSettings } from "../src/settings";
import { LocalVaultAgentSettingTab } from "../src/settings-tab";
import { evaluateSetup, setupComplete, speedStep, type SetupInput } from "../src/setup";
import {
	SLOW_NUM_CTX,
	SLOW_PASSAGES,
	appliedLines,
	applySlowBundle,
	describeChange,
	measuredSlow,
	normalizeSlowChanges,
	normalizeSpeedTest,
	putBackLines,
	putBackSlowBundle,
	slowBundlePlan,
	slowOffer,
	type SlowChange,
	type SlowSettings,
} from "../src/slow-machine";
import { ALL_TOOLS, toOllamaTools } from "../src/tools";
import { isSlowSpeed, recommend, speedClass, type TuneMeasurement } from "../src/tune";
import type { Passage } from "../src/types";
import { FakeOllama, FakeVault, type Scripted } from "./fakes";

/** Settings as a new install has them. */
function fresh(over: Partial<LocalVaultAgentSettings> = {}): LocalVaultAgentSettings {
	return { ...migrateSettings(null), ...over };
}

/** What the settings file would hold, read back as the plugin reads it at start. */
function restart(s: LocalVaultAgentSettings): LocalVaultAgentSettings {
	return migrateSettings(JSON.parse(JSON.stringify(s)) as Partial<LocalVaultAgentSettings>);
}

const THE_THREE: SlowChange[] = [
	{ key: "numCtx", from: 32768, to: 16384 },
	{ key: "outlineSize", from: "full", to: "short" },
	{ key: "preSearchPassages", from: 4, to: 3 },
];

describe("the bundle for a slow machine", () => {
	it("on default settings: a 16384 context, a short outline and three passages, each listed old → new", () => {
		const s = fresh();
		const changed = applySlowBundle(s);
		expect(changed).toEqual(THE_THREE);
		expect(s.numCtx).toBe(16384);
		expect(s.outlineSize).toBe("short");
		expect(s.preSearchPassages).toBe(3);
		expect(s.slowMachine).toEqual(THE_THREE);
		expect(appliedLines(changed, s)).toEqual([
			"Set up for a slow machine. Changed:",
			"Context window: 32768 → 16384",
			"Vault outline: full → short",
			"Passages from the search before the first reply: 4 → 3",
			'You can put it back at any time: "Put it back" restores these values.',
		]);
		expect(SLOW_NUM_CTX).toBe(16384);
		expect(SLOW_PASSAGES).toBe(3);
	});

	it("changes nothing but those three settings", () => {
		const s = fresh({ model: "qwen3.5:4b", extraSystemPrompt: "Answer in two sentences.", maxIterations: 40, preSearch: false, thinking: "on" });
		const before = { ...s };
		applySlowBundle(s);
		const touched = (Object.keys(s) as (keyof LocalVaultAgentSettings)[]).filter((k) => s[k] !== before[k]);
		expect(touched.sort()).toEqual(["numCtx", "outlineSize", "preSearchPassages", "slowMachine"]);
		// The tool list is not a setting and is not reduced: every tool is still on offer.
		expect(ALL_TOOLS.length).toBeGreaterThan(15);
	});

	it("on settings already smaller: nothing is changed and nothing is recorded", () => {
		const s = fresh({ numCtx: 8192, outlineSize: "short", preSearchPassages: 2 });
		expect(slowBundlePlan(s)).toEqual([]);
		const changed = applySlowBundle(s);
		expect(changed).toEqual([]);
		expect([s.numCtx, s.outlineSize, s.preSearchPassages]).toEqual([8192, "short", 2]);
		expect(s.slowMachine).toEqual([]);
		expect(appliedLines(changed, s)).toEqual(["Nothing to change: these settings are already as small as the set-up for a slow machine makes them."]);
		// Nothing was recorded, so there is nothing to put back and the small values stay.
		expect(putBackLines(putBackSlowBundle(s))).toEqual(["Nothing to put back."]);
		expect([s.numCtx, s.outlineSize, s.preSearchPassages]).toEqual([8192, "short", 2]);
	});

	it("a context window already at 16384 is left out; only what is larger is changed", () => {
		const s = fresh({ numCtx: 16384, preSearchPassages: 3 });
		expect(applySlowBundle(s)).toEqual([{ key: "outlineSize", from: "full", to: "short" }]);
		expect(s.numCtx).toBe(16384);
		expect(s.slowMachine).toEqual([{ key: "outlineSize", from: "full", to: "short" }]);
	});

	it("pressed twice: the second press changes nothing and keeps the old values it recorded", () => {
		const s = fresh({ numCtx: 65536, preSearchPassages: 6 });
		applySlowBundle(s);
		const after = JSON.stringify(s);
		const again = applySlowBundle(s);
		expect(again).toEqual([]);
		expect(JSON.stringify(s)).toBe(after);
		expect(s.slowMachine.map((c) => c.from)).toEqual([65536, "full", 6]);
		expect(appliedLines(again, s)).toEqual(["Nothing more to change: the set-up for a slow machine is already in place."]);
	});

	it("put it back restores the exact old values, also ones that were not the defaults", () => {
		const s = fresh({ numCtx: 49152, preSearchPassages: 6 });
		const before = JSON.stringify(s);
		applySlowBundle(s);
		const r = putBackSlowBundle(s);
		expect(JSON.stringify(s)).toBe(before);
		expect(r.left).toEqual([]);
		expect(putBackLines(r)).toEqual(["Put back:", "Context window: 16384 → 49152", "Vault outline: short → full", "Passages from the search before the first reply: 3 → 6"]);
		// Put back twice: nothing more happens.
		expect(putBackLines(putBackSlowBundle(s))).toEqual(["Nothing to put back."]);
		expect(JSON.stringify(s)).toBe(before);
	});

	it("put it back leaves a value alone that was changed by hand afterwards, and says so", () => {
		const s = fresh();
		applySlowBundle(s);
		s.numCtx = 24576; // by hand, in the settings
		s.preSearchPassages = 2; // by hand, smaller still
		const r = putBackSlowBundle(s);
		expect(s.numCtx).toBe(24576);
		expect(s.preSearchPassages).toBe(2);
		expect(s.outlineSize).toBe("full");
		expect(s.slowMachine).toEqual([]);
		expect(r.restored).toEqual([{ key: "outlineSize", from: "full", to: "short" }]);
		expect(putBackLines(r)).toEqual([
			"Put back:",
			"Vault outline: short → full",
			"Context window: left at 24576, which you set yourself afterwards (it was 32768 before the set-up).",
			"Passages from the search before the first reply: left at 2, which you set yourself afterwards (it was 4 before the set-up).",
		]);
	});

	it("a value set back by hand and then set up again is remembered as it was just before that press", () => {
		const s = fresh();
		applySlowBundle(s);
		s.numCtx = 24576;
		expect(applySlowBundle(s)).toEqual([{ key: "numCtx", from: 24576, to: 16384 }]);
		expect(s.slowMachine).toEqual([{ key: "numCtx", from: 24576, to: 16384 }, THE_THREE[1], THE_THREE[2]]);
		putBackSlowBundle(s);
		expect([s.numCtx, s.outlineSize, s.preSearchPassages]).toEqual([24576, "full", 4]);
	});
});

describe("the bundle across a restart", () => {
	it("what it changed is saved with the settings, and put it back restores it exactly after loading them again", () => {
		const s = fresh({ numCtx: 49152, preSearchPassages: 5, model: "qwen3.5:4b" });
		const before = JSON.stringify(s);
		applySlowBundle(s);
		const loaded = restart(s);
		expect(loaded).toEqual(s);
		expect(loaded.slowMachine).not.toBe(s.slowMachine);
		// Pressed again after the restart: still nothing more to change.
		expect(applySlowBundle(loaded)).toEqual([]);
		const again = restart(loaded);
		putBackSlowBundle(again);
		expect(JSON.stringify(again)).toBe(before);
		expect(restart(again).slowMachine).toEqual([]);
	});

	it("a value changed by hand between two sessions is still left alone", () => {
		const s = fresh();
		applySlowBundle(s);
		const loaded = restart(s);
		loaded.numCtx = 8192;
		const r = putBackSlowBundle(restart(loaded));
		expect(r.left.map((l) => [l.change.key, l.now])).toEqual([["numCtx", 8192]]);
		expect(r.restored.map((c) => c.key)).toEqual(["outlineSize", "preSearchPassages"]);
	});

	it("settings from 0.11.0 have a full outline, four passages, nothing to put back and no speed test", () => {
		const old = migrateSettings({ model: "qwen3.5:4b", numCtx: 32768, settingsVersion: 4 });
		expect([old.outlineSize, old.preSearchPassages, old.slowMachine, old.speedTest]).toEqual(["full", 4, [], null]);
		// The defaults' own array is never handed out.
		expect(old.slowMachine).not.toBe(DEFAULT_SETTINGS.slowMachine);
		expect(migrateSettings(null).slowMachine).not.toBe(DEFAULT_SETTINGS.slowMachine);
	});

	it("a damaged record is read as far as it is well formed, one entry per setting", () => {
		expect(
			normalizeSlowChanges([
				{ key: "preSearchPassages", from: 4, to: 3 },
				{ key: "numCtx", from: "32768", to: 16384 },
				{ key: "model", from: "a", to: "b" },
				{ key: "outlineSize", from: "full", to: "tiny" },
				null,
				{ key: "numCtx", from: 32768, to: 16384 },
			]),
		).toEqual([THE_THREE[0], THE_THREE[2]]);
		expect(normalizeSlowChanges("yes")).toEqual([]);
		expect(migrateSettings({ outlineSize: "tiny" as never, preSearchPassages: 0, speedTest: { model: 3 } as never }).outlineSize).toBe("full");
		expect(migrateSettings({ preSearchPassages: 0 }).preSearchPassages).toBe(4);
		expect(migrateSettings({ preSearchPassages: 2.5 }).preSearchPassages).toBe(4);
		expect(migrateSettings({ preSearchPassages: 6 }).preSearchPassages).toBe(6);
		expect(normalizeSpeedTest({ model: 3, tokensPerSecond: 9 })).toBeNull();
		expect(normalizeSpeedTest({ model: "qwen3.5:4b", tokensPerSecond: 9.4 })).toEqual({ model: "qwen3.5:4b", tokensPerSecond: 9.4 });
	});
});

describe("who is offered it", () => {
	const slowSpeed = { model: "qwen3.5:4b", tokensPerSecond: 9.6 };
	const fastSpeed = { model: "qwen3.5:4b", tokensPerSecond: 80 };

	it("uses the speed test's own classification: under 20 tokens a second is slow, under 8 too slow", () => {
		expect([0, 7.9, 8, 19.9, 20, 80].map(speedClass)).toEqual(["unknown", "tooSlow", "slow", "slow", "ok", "ok"]);
		expect([0, 7.9, 8, 19.9, 20, 80].map(isSlowSpeed)).toEqual([false, true, true, true, false, false]);
		// The verdict the user reads is worded from the same classes.
		const m: TuneMeasurement = { model: "qwen3.5:4b", numCtx: 32768, promptTokens: 2000, promptSeconds: 40, genTokens: 48, genSeconds: 8, loadSeconds: 0 };
		expect(recommend(m).headline).toMatch(/^Slow: under 8 tokens\/s/);
		expect(recommend({ ...m, genSeconds: 4 }).headline).toBe("Usable.");
		expect(recommend({ ...m, genSeconds: 1 }).headline).toBe("Fast enough for agent turns.");
	});

	it("a fast machine is not offered it", () => {
		expect(measuredSlow(fastSpeed, "qwen3.5:4b")).toBe(false);
		expect(slowOffer(fresh(), false)).toBeNull();
		expect(speedStep({ chatModel: "qwen3.5:4b", slow: fresh({ speedTest: fastSpeed }) })).toBeNull();
	});

	it("a machine that was never measured, or measured with another model, is not offered it", () => {
		expect(measuredSlow(null, "qwen3.5:4b")).toBe(false);
		expect(measuredSlow(slowSpeed, "qwen3.5:9b")).toBe(false);
		expect(measuredSlow({ model: "qwen3.5:4b", tokensPerSecond: 0 }, "qwen3.5:4b")).toBe(false);
		expect(speedStep({ chatModel: "qwen3.5:9b", slow: fresh({ speedTest: slowSpeed }) })).toBeNull();
		expect(speedStep({ chatModel: "qwen3.5:4b", slow: fresh() })).toBeNull();
		expect(speedStep({ chatModel: "qwen3.5:4b" })).toBeNull();
	});

	it("a slow machine is offered the one button, with what it would change and no promise", () => {
		expect(measuredSlow(slowSpeed, "qwen3.5:4b")).toBe(true);
		const offer = slowOffer(fresh(), true);
		expect(offer).toMatchObject({ apply: true, putBack: false });
		expect(offer?.lines).toEqual([
			"This is a slow machine. One press gives the model less to read with every message. It would change:",
			...THE_THREE.map(describeChange),
			'How much faster that makes it was not measured. "Put it back" restores your values.',
		]);
		// No line promises a figure.
		expect(offer?.lines.join(" ")).not.toMatch(/\d+ ?%|\d+(\.\d+)?x|twice|seconds? faster/i);
	});

	it("once in place it offers to put it back, on any machine, and to set up again only what a slow one would still change", () => {
		const s = fresh();
		applySlowBundle(s);
		expect(slowOffer(s, true)).toEqual({ lines: ["Set up for a slow machine. It changed:", ...THE_THREE.map(describeChange)], apply: false, putBack: true });
		expect(slowOffer(s, false)).toMatchObject({ apply: false, putBack: true });
		s.numCtx = 32768;
		expect(slowOffer(s, true)).toMatchObject({ apply: true, putBack: true });
		expect(slowOffer(s, false)).toMatchObject({ apply: false, putBack: true });
	});

	it("a slow machine whose settings are already small gets a sentence and no button", () => {
		expect(slowOffer(fresh({ numCtx: 8192, outlineSize: "short", preSearchPassages: 3 }), true)).toEqual({
			lines: ["This is a slow machine, and the settings are already as small as the set-up for a slow machine makes them."],
			apply: false,
			putBack: false,
		});
	});
});

describe("the setup checklist and the slow machine", () => {
	const BASE: SetupInput = {
		provider: "ollama",
		models: [
			{ name: "qwen3.5:4b", size: 1, capabilities: ["completion", "tools"] },
			{ name: "nomic-embed-text:latest", size: 1, capabilities: ["embedding"] },
		],
		chatModel: "qwen3.5:4b",
		embeddingModel: "nomic-embed-text",
		semanticSearch: true,
		index: { indexedFiles: 10, building: false, pending: 0 },
		notes: 10,
		tier: "cpu",
	};
	const slowSpeed = { model: "qwen3.5:4b", tokensPerSecond: 9.6 };

	it("has its four steps for a machine that is fast or was never measured", () => {
		expect(evaluateSetup(BASE).map((s) => s.id)).toEqual(["server", "chat", "embed", "index"]);
		expect(evaluateSetup({ ...BASE, slow: fresh() }).map((s) => s.id)).toEqual(["server", "chat", "embed", "index"]);
		expect(evaluateSetup({ ...BASE, slow: fresh({ speedTest: { model: "qwen3.5:4b", tokensPerSecond: 45 } }) })).toHaveLength(4);
	});

	it("offers the button after a slow speed test, as a hint that does not make the setup incomplete", () => {
		const steps = evaluateSetup({ ...BASE, slow: fresh({ speedTest: slowSpeed }) });
		expect(steps.map((s) => s.id)).toEqual(["server", "chat", "embed", "index", "speed"]);
		expect(steps[4]).toMatchObject({ state: "warn", fix: { kind: "slow" } });
		expect(steps[4].detail).toBe(
			"The last speed test measured about 10 tokens a second with qwen3.5:4b: a slow machine. One press gives the model less to read with every message (Context window: 32768 → 16384; Vault outline: full → short; Passages from the search before the first reply: 4 → 3). How much faster that makes it was not measured, and you can put it back.",
		);
		expect(setupComplete(steps)).toBe(true);
	});

	it("lists what was changed and offers to put it back once it is in place, also with the server down", () => {
		const s = fresh({ speedTest: slowSpeed });
		applySlowBundle(s);
		const step = evaluateSetup({ ...BASE, slow: s })[4];
		expect(step).toEqual({ id: "speed", state: "ok", detail: "Set up for a slow machine. It changed: Context window: 32768 → 16384; Vault outline: full → short; Passages from the search before the first reply: 4 → 3.", fix: { kind: "slowBack" } });
		const down = evaluateSetup({ ...BASE, models: null, serverError: "ECONNREFUSED", slow: s });
		expect(down.map((x) => x.id)).toEqual(["server", "chat", "embed", "index", "speed"]);
		expect(down[4].fix).toEqual({ kind: "slowBack" });
		// Put back: the offer returns, since the machine is as slow as it was.
		putBackSlowBundle(s);
		expect(evaluateSetup({ ...BASE, slow: s })[4].fix).toEqual({ kind: "slow" });
	});

	it("offers nothing when a slow machine's settings are already small", () => {
		expect(evaluateSetup({ ...BASE, slow: fresh({ speedTest: slowSpeed, numCtx: 16384, outlineSize: "short", preSearchPassages: 3 }) })).toHaveLength(4);
	});
});

/** The plugin's two methods run on a stand-in that has the settings and counts the saves. */
function standIn(settings: LocalVaultAgentSettings) {
	const p = {
		settings,
		saves: [] as string[],
		saveSettings: async () => void p.saves.push(JSON.stringify(p.settings)),
		setUpForSlowMachine: () => LocalVaultAgentPlugin.prototype.setUpForSlowMachine.call(p as unknown as LocalVaultAgentPlugin),
		putBackSlowMachine: () => LocalVaultAgentPlugin.prototype.putBackSlowMachine.call(p as unknown as LocalVaultAgentPlugin),
	};
	return p;
}

describe("the plugin's two buttons", () => {
	it("set up saves once and returns the lines; a second press saves nothing", async () => {
		const p = standIn(fresh());
		expect(await p.setUpForSlowMachine()).toEqual(appliedLines(THE_THREE, p.settings));
		expect(p.saves).toHaveLength(1);
		expect((JSON.parse(p.saves[0]) as SlowSettings).slowMachine).toEqual(THE_THREE);
		expect(await p.setUpForSlowMachine()).toEqual(["Nothing more to change: the set-up for a slow machine is already in place."]);
		expect(p.saves).toHaveLength(1);
	});

	it("put it back saves the restored settings, read back the same after a restart", async () => {
		const p = standIn(fresh({ numCtx: 65536 }));
		const before = JSON.stringify(p.settings);
		await p.setUpForSlowMachine();
		// A restart between the two presses: the plugin starts from what was saved.
		const q = standIn(migrateSettings(JSON.parse(p.saves[0]) as Partial<LocalVaultAgentSettings>));
		expect(await q.putBackSlowMachine()).toEqual(["Put back:", "Context window: 16384 → 65536", "Vault outline: short → full", "Passages from the search before the first reply: 3 → 4"]);
		expect(q.saves).toEqual([before]);
		expect(await q.putBackSlowMachine()).toEqual(["Nothing to put back."]);
		expect(q.saves).toHaveLength(1);
	});
});

/** A model server that answers the speed test's one generation at a given writing speed. */
class TimedOllama {
	chats = 0;
	constructor(private tokensPerSecond: number) {}
	async version() {
		return "0.0.0-fake";
	}
	async listModels() {
		return [{ name: "qwen3.5:4b", size: 3.3e9, capabilities: ["completion", "tools"] }];
	}
	async chat(_req: ChatRequest): Promise<ChatResponse> {
		this.chats++;
		return { message: { role: "assistant", content: "OK" }, promptTokens: 2000, promptEvalDuration: 40e9, completionTokens: 48, evalDuration: (48 / this.tokensPerSecond) * 1e9, loadDuration: 0 } as ChatResponse;
	}
	async ps() {
		return [];
	}
}

/** Runs the settings tab's "Test connection and speed" up to its dialog, and returns what the dialog was given. */
async function speedTest(tokensPerSecond: number, settings = fresh({ model: "qwen3.5:4b" })) {
	const client = new TimedOllama(tokensPerSecond);
	const p = Object.assign(standIn(settings), { client, logError: () => {} });
	const tab = new LocalVaultAgentSettingTab({} as App, p as unknown as LocalVaultAgentPlugin);
	const inner = tab as unknown as { testConnection(): Promise<void>; refresh(): void };
	let redrawn = 0;
	inner.refresh = () => void redrawn++;
	const running = inner.testConnection();
	// The dialog is opened once the measurement is in.
	for (let i = 0; i < 50 && Modal.opened.length === 0; i++) await new Promise((r) => setTimeout(r, 0));
	const modal = Modal.opened[0] as unknown as { slow?: SlowMachineUi; resolve(choice: null): void } | undefined;
	if (!modal?.slow) throw new Error("the speed test opened no dialog with the slow-machine set-up");
	const close = async () => {
		modal.resolve(null);
		await running;
	};
	return { p, client, slow: modal.slow, close, redrawn: () => redrawn };
}

describe("the speed test's dialog", () => {
	beforeEach(() => {
		Modal.opened.length = 0;
	});

	it("on a slow machine: offers the button, applies nothing by itself, and lists what a press changed", async () => {
		const h = await speedTest(9.6);
		// Measured and remembered for the checklist; the three settings are as they were.
		expect(h.p.settings.speedTest?.model).toBe("qwen3.5:4b");
		expect(h.p.settings.speedTest?.tokensPerSecond).toBeCloseTo(9.6, 5);
		expect([h.p.settings.numCtx, h.p.settings.outlineSize, h.p.settings.preSearchPassages, h.p.settings.slowMachine]).toEqual([32768, "full", 4, []]);
		expect(h.slow.offer()).toMatchObject({ apply: true, putBack: false });

		expect(await h.slow.apply()).toEqual(appliedLines(THE_THREE, h.p.settings));
		expect([h.p.settings.numCtx, h.p.settings.outlineSize, h.p.settings.preSearchPassages]).toEqual([16384, "short", 3]);
		expect(h.slow.offer()).toMatchObject({ apply: false, putBack: true });
		expect(h.redrawn()).toBe(1);

		expect(await h.slow.putBack()).toEqual(["Put back:", "Context window: 16384 → 32768", "Vault outline: short → full", "Passages from the search before the first reply: 3 → 4"]);
		expect([h.p.settings.numCtx, h.p.settings.outlineSize, h.p.settings.preSearchPassages, h.p.settings.slowMachine]).toEqual([32768, "full", 4, []]);
		expect(h.slow.offer()).toMatchObject({ apply: true, putBack: false });
		// The one generation of the speed test is the only request to the model.
		expect(h.client.chats).toBe(1);
		await h.close();
		// Closing the dialog without pressing anything changes nothing either.
		expect([h.p.settings.numCtx, h.p.settings.outlineSize, h.p.settings.preSearchPassages, h.p.settings.slowMachine]).toEqual([32768, "full", 4, []]);
	});

	it("on a fast machine: offers nothing", async () => {
		const h = await speedTest(80);
		expect(h.p.settings.speedTest?.tokensPerSecond).toBeCloseTo(80, 5);
		expect(h.slow.offer()).toBeNull();
		await h.close();
		expect([h.p.settings.numCtx, h.p.settings.outlineSize, h.p.settings.preSearchPassages, h.p.settings.slowMachine]).toEqual([32768, "full", 4, []]);
	});

	it("on a fast machine with the set-up in place from before: only put it back", async () => {
		const settings = fresh({ model: "qwen3.5:4b" });
		applySlowBundle(settings);
		const h = await speedTest(80, settings);
		expect(h.slow.offer()).toMatchObject({ apply: false, putBack: true });
		await h.close();
	});
});

const config: AgentConfig = { model: "fake", numCtx: 8192, temperature: 0, think: undefined, keepAlive: "1m", maxIterations: 4, maxToolResultChars: 4000, autoApprove: false, autoContinue: false, extraSystemPrompt: "" };

describe("what the two new settings do", () => {
	function withSearch(turns: Scripted[], cfg: Partial<AgentConfig>) {
		const vault = new FakeVault({ "Projects/Chess Robot.md": "# Chess Robot\n\nSwitch the gantry supply to 24V." });
		const ollama = new FakeOllama(turns);
		const limits: number[] = [];
		const passage: Passage = { path: "Projects/Chess Robot.md", heading: "Decisions", crumb: "Decisions", text: "Switch the gantry supply to 24V.", score: 0.8 };
		const agent = new Agent({
			client: ollama.asClient(),
			vault,
			tools: ALL_TOOLS,
			search: async () => [],
			searchPassages: async (_q, limit) => {
				limits.push(limit);
				return [passage];
			},
			approve: async () => "approve",
			getConfig: () => ({ ...config, ...cfg }),
		});
		return { agent, ollama, limits };
	}

	it("the search before the first reply asks for three passages when the setting says three", async () => {
		const { agent, ollama, limits } = withSearch([{ content: "24V." }], { preSearchPassages: 3 });
		await agent.run(newConversation(), "What did I decide about the power supply?", {});
		expect(limits).toEqual([3]);
		expect(ollama.requests[0].messages[2].tool_calls?.[0].function.arguments).toEqual({ query: "What did I decide about the power supply?", limit: 3 });
	});

	it("and for four without the setting, or with one the search would not accept", () => {
		expect(PRE_SEARCH_LIMIT).toBe(4);
		expect([undefined, 0, -1, 2.5, 21, Number.NaN].map(preSearchLimit)).toEqual([4, 4, 4, 4, 4, 4]);
		expect([1, 3, 4, 6, 20].map(preSearchLimit)).toEqual([1, 3, 4, 6, 20]);
	});

	it("a short outline gets half the room of the full one", () => {
		expect(outlineBudget(16384, false, "short")).toBe(Math.floor(outlineBudget(16384) / 2));
		expect(outlineBudget(32768, true, "short")).toBe(Math.floor(outlineBudget(32768, true) / 2));
		expect(outlineBudget(16384, false, "full")).toBe(outlineBudget(16384));
	});

	function manyNotes(): FakeVault {
		const files: Record<string, string> = {};
		// 50 notes: with their headings they fit the full outline at 8192 tokens, and only as bare names the short one.
		for (let i = 0; i < 40; i++) files[`Lectures/Week ${String(i).padStart(2, "0")}.md`] = `# Week ${i}\n\n## Summary\n\ntext\n\n## Questions\n\ntext`;
		for (let i = 0; i < 10; i++) files[`People/Person ${String(i).padStart(2, "0")}.md`] = `# Person ${i}\n\n## Contact\n\ntext`;
		return new FakeVault(files);
	}

	it("the system prompt with a short outline is shorter and still names every folder", () => {
		const vault = manyNotes();
		const full = buildSystemPrompt(vault, config);
		const short = buildSystemPrompt(vault, { ...config, outlineSize: "short" });
		expect(short.length).toBeLessThan(full.length);
		expect(full.length - short.length).toBeGreaterThan(1000);
		expect(full).toContain("Week 07.md — Week 7 › Summary › Questions");
		expect(short).not.toContain("› Summary");
		// Every note is still on the map, by name.
		expect(short).toContain("Lectures/\n  Week 00.md");
		expect(short).toContain("  Week 39.md");
		expect(short).toContain("People/\n  Person 00.md");
		expect(buildSystemPrompt(vault, { ...config, outlineSize: "full" })).toBe(full);
	});

	it("at 16384 with every tool, the prompt with a short outline of a 300-note vault leaves the plugin's own room for a conversation", () => {
		const files: Record<string, string> = {};
		for (let i = 0; i < 300; i++) files[`Courses/Course ${i % 6}/Lecture ${String(i).padStart(3, "0")}.md`] = `# Lecture ${i}\n\n## Summary\n\ntext\n\n## Questions\n\ntext`;
		const vault = new FakeVault(files);
		const set: AgentConfig = { ...config, numCtx: SLOW_NUM_CTX, outlineSize: "short" };
		const toolChars = JSON.stringify(toOllamaTools(ALL_TOOLS)).length;
		const system = buildSystemPrompt(vault, set);
		// The plugin's own arithmetic (characters per token assumed, as before any reply was counted), not a measurement with a model.
		expect(fitsWindow(SLOW_NUM_CTX, system.length + toolChars)).toBe(true);
		expect(system.length).toBeLessThan(buildSystemPrompt(vault, { ...set, outlineSize: "full" }).length);
		// Every folder is still on the map.
		for (let c = 0; c < 6; c++) expect(system).toContain(`Courses/Course ${c}/`);
	});

	it("a conversation under way reads the short outline from its next message on, and the full one again when put back", async () => {
		const vault = manyNotes();
		const ollama = new FakeOllama([{ content: "one" }, { content: "two" }, { content: "three" }, { content: "four" }]);
		let outlineSize: "full" | "short" = "full";
		const agent = new Agent({ client: ollama.asClient(), vault, tools: ALL_TOOLS, search: async () => [], approve: async () => "approve", getConfig: () => ({ ...config, outlineSize }) });
		const conv = newConversation();
		await agent.run(conv, "hello", {});
		await agent.run(conv, "hello again", {});
		outlineSize = "short";
		await agent.run(conv, "and again", {});
		outlineSize = "full";
		await agent.run(conv, "once more", {});
		const systems = ollama.requests.map((r) => r.messages[0].content);
		expect(systems[1]).toBe(systems[0]);
		expect(systems[2].length).toBeLessThan(systems[0].length);
		expect(systems[3]).toBe(systems[0]);
	});
});
