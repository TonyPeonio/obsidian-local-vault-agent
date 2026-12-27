import { readFileSync } from "node:fs";
import { Notice } from "obsidian";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { asksForChange, asksForOpenTasks, looksLikeVaultQuestion } from "../src/agent";
import { KNOWN_SERVERS, findServers, readModelList, type FoundServer } from "../src/find-servers";
import { describeMachine, guessMachine, isThisComputer, littleMemory, parseGpu, readRenderer, tierFor } from "../src/hardware";
import { t } from "../src/i18n";
import LocalVaultAgentPlugin from "../src/main";
import { findMentions } from "../src/mentions";
import { chatModelOptions } from "../src/model-picker";
import { isCloudModel, type ModelInfo } from "../src/ollama";
import { SAMPLE_FOLDER } from "../src/sample";
import { DEFAULT_SETTINGS } from "../src/settings";
import { NETWORK_GUIDE_URL, RECOMMENDED, bestInstalled, downloadSize, evaluateSetup, formatProgress, isSetupProblem, memoryProblem, setupPlan, type SetupInput } from "../src/setup";
import { applySlowBundle } from "../src/slow-machine";
import { starters, type StarterInput } from "../src/starters";
import type { NoteInfo } from "../src/types";
import { bare, FakeVault } from "./fakes";

/** The first minutes with the plugin: which model it recommends, what it offers when no server answers, and what the empty chat shows. */

const model = (name: string, gb = 0, capabilities?: string[]): ModelInfo => ({ name, size: gb * 1e9, capabilities });

describe("the graphics card, from the name WebGL gives", () => {
	// Renderer strings as Chromium writes them on Windows, macOS and Linux.
	const cases: [string, string, string, number | null, string][] = [
		["ANGLE (NVIDIA, NVIDIA GeForce RTX 5070 (0x00002F04) Direct3D11 vs_5_0 ps_5_0, D3D11)", "discrete", "NVIDIA GeForce RTX 5070", 12, "12"],
		["ANGLE (NVIDIA, NVIDIA GeForce RTX 4070 Laptop GPU (0x00002820) Direct3D11 vs_5_0 ps_5_0, D3D11)", "discrete", "NVIDIA GeForce RTX 4070 Laptop GPU", 8, "8"],
		["ANGLE (NVIDIA, NVIDIA GeForce RTX 4090 (0x00002684) Direct3D11 vs_5_0 ps_5_0, D3D11)", "discrete", "NVIDIA GeForce RTX 4090", 24, "24"],
		["ANGLE (NVIDIA, NVIDIA GeForce RTX 5070 Ti (0x00002C05) Direct3D11 vs_5_0 ps_5_0, D3D11)", "discrete", "NVIDIA GeForce RTX 5070 Ti", 16, "12"],
		["ANGLE (NVIDIA Corporation, NVIDIA GeForce RTX 3060/PCIe/SSE2, OpenGL 4.5.0)", "discrete", "NVIDIA GeForce RTX 3060", 12, "12"],
		["ANGLE (NVIDIA, NVIDIA GeForce GTX 1650 (0x00001F82) Direct3D11 vs_5_0 ps_5_0, D3D11)", "discrete", "NVIDIA GeForce GTX 1650", 4, "cpu"],
		["ANGLE (AMD, AMD Radeon RX 7900 XTX (0x0000744C) Direct3D11 vs_5_0 ps_5_0, D3D11)", "discrete", "AMD Radeon RX 7900 XTX", 24, "24"],
		["ANGLE (AMD, AMD Radeon RX 6800 (radeonsi, navi21, LLVM 15.0.7, DRM 3.49), OpenGL 4.6)", "discrete", "AMD Radeon RX 6800", 16, "12"],
		["ANGLE (AMD, AMD Radeon(TM) 780M (0x000015BF) Direct3D11 vs_5_0 ps_5_0, D3D11)", "integrated", "AMD Radeon 780M", null, "cpu"],
		["ANGLE (AMD, AMD Radeon(TM) Graphics (0x00001638) Direct3D11 vs_5_0 ps_5_0, D3D11)", "integrated", "AMD Radeon Graphics", null, "cpu"],
		["ANGLE (Intel, Intel(R) Iris(R) Xe Graphics (0x00009A49) Direct3D11 vs_5_0 ps_5_0, D3D11)", "integrated", "Intel Iris Xe Graphics", null, "cpu"],
		["ANGLE (Intel, Mesa Intel(R) UHD Graphics 620 (KBL GT2), OpenGL 4.6)", "integrated", "Intel UHD Graphics 620", null, "cpu"],
		["ANGLE (Intel, Intel(R) Arc(TM) B580 Graphics (0x0000E20B) Direct3D11 vs_5_0 ps_5_0, D3D11)", "discrete", "Intel Arc B580 Graphics", 12, "12"],
		["ANGLE (Intel, Intel(R) Arc(TM) 140V GPU (16GB) (0x000064A0) Direct3D11 vs_5_0 ps_5_0, D3D11)", "integrated", "Intel Arc 140V GPU (16GB)", null, "cpu"],
		["ANGLE (NVIDIA, NVIDIA RTX A2000 (0x00002531) Direct3D11 vs_5_0 ps_5_0, D3D11)", "unknown", "NVIDIA RTX A2000", null, "8"],
	];
	for (const [renderer, kind, name, vram, tier] of cases)
		it(`reads ${name} as ${kind}, tier ${tier}`, () => {
			const guess = guessMachine({ renderer, ramGb: 32 });
			expect(guess.gpu).toEqual({ kind, name, vramGb: vram });
			expect(guess.tier).toBe(tier);
			expect(guess.known).toBe(true);
			expect(describeMachine(guess)).toContain(name);
		});

	it("goes by the shared memory on an Apple chip", () => {
		const renderer = "ANGLE (Apple, ANGLE Metal Renderer: Apple M2 Pro, Unspecified Version)";
		expect(parseGpu(renderer)).toEqual({ kind: "apple", name: "Apple M2 Pro", vramGb: null });
		const tier = (ramGb: number | null) => guessMachine({ renderer, ramGb }).tier;
		expect([8, 16, 24, 36, 48, 128].map(tier)).toEqual(["cpu", "8", "12", "12", "24", "24"]);
		expect(tier(null)).toBe("8");
		expect(describeMachine(guessMachine({ renderer, ramGb: 16 }))).toBe("Apple M2 Pro, 16 GB of memory");
	});

	it("takes the smaller model when it cannot tell, and says it could not", () => {
		const nothing = guessMachine({ renderer: null, ramGb: null });
		expect(nothing).toMatchObject({ tier: "8", known: false });
		expect(describeMachine(nothing)).toBe("");
		// Drawn by the processor: no card is in use.
		const software = guessMachine({ renderer: "ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)", ramGb: 16 });
		expect(software).toMatchObject({ tier: "cpu", known: true });
		expect(tierFor({ kind: "unknown", name: "", vramGb: null }, 64)).toBe("8");
	});

	it("never recommends the 12 GB model for a laptop without a card, as 0.13.0 did for every machine with 8 GB of memory", () => {
		expect(RECOMMENDED[guessMachine({ renderer: "ANGLE (Intel, Intel(R) UHD Graphics (0x00009A60) Direct3D11 vs_5_0 ps_5_0, D3D11)", ramGb: 16 }).tier]).toBe("qwen3.5:4b");
	});

	it("asks a canvas once, gives its context back, and is not stopped by a browser without WebGL", () => {
		let lost = 0;
		const gl = { getExtension: (n: string) => (n === "WEBGL_debug_renderer_info" ? { UNMASKED_RENDERER_WEBGL: 7 } : { loseContext: () => void lost++ }), getParameter: (id: number) => (id === 7 ? "Apple M3" : null) };
		expect(readRenderer({ getContext: () => gl })).toBe("Apple M3");
		expect(lost).toBe(1);
		expect(readRenderer({ getContext: () => null })).toBeNull();
		expect(readRenderer({ getContext: () => ({ ...gl, getExtension: () => null }) })).toBeNull();
		expect(
			readRenderer({
				getContext: () => {
					throw new Error("blocked");
				},
			}),
		).toBeNull();
	});

	it("knows which addresses are this computer", () => {
		for (const url of ["http://localhost:11434", "http://127.0.0.1:1234/v1", "http://[::1]:11434", "HTTP://LOCALHOST"]) expect(isThisComputer(url), url).toBe(true);
		for (const url of ["http://192.168.1.10:11434", "https://ollama.example.com", "http://localhost.example.com", ""]) expect(isThisComputer(url), url).toBe(false);
	});
});

describe("the best model among those installed", () => {
	it("is the recommended one, then another of the measured family, then the largest that fits, then the smallest", () => {
		const all = [model("llama3.1:8b", 4.9), model("qwen3.5:4b", 3.3), model("qwen3.5:9b", 6.6), model("nomic-embed-text:latest", 0.27)];
		expect(bestInstalled(all, "12")?.name).toBe("qwen3.5:9b");
		expect(bestInstalled(all, "cpu")?.name).toBe("qwen3.5:4b");
		expect(bestInstalled(all.slice(0, 2), "12")?.name).toBe("qwen3.5:4b");
		expect(bestInstalled([model("mistral:7b", 4.1), model("llama3.1:8b", 4.9), model("llama3.3:70b", 42)], "8")?.name).toBe("llama3.1:8b");
		expect(bestInstalled([model("llama3.3:70b", 42), model("gpt-oss:20b", 14)], "8")?.name).toBe("gpt-oss:20b");
		// A server that gives no sizes: the first it lists.
		expect(bestInstalled([model("qwen2.5-7b-instruct"), model("mistral-small")], "12")?.name).toBe("qwen2.5-7b-instruct");
	});

	it("is null without a model that can chat and call tools", () => {
		expect(bestInstalled([], "12")).toBeNull();
		expect(bestInstalled([model("bge-m3", 1.2), model("gemma:2b", 1.7, ["completion"])], "12")).toBeNull();
	});

	it("is never one that runs on Ollama's servers: the notes would leave the computer without anyone choosing that", () => {
		for (const name of ["gpt-oss:120b-cloud", "qwen3-coder:480b-cloud", "glm-4.6:cloud"]) expect(isCloudModel(name), name).toBe(true);
		for (const name of ["qwen3.5:9b", "cloud-notes:7b", "nomic-embed-text"]) expect(isCloudModel(name), name).toBe(false);
		expect(bestInstalled([model("gpt-oss:120b-cloud", 0, ["completion", "tools"])], "12")).toBeNull();
		// It can still be picked by hand, and the list says what it is.
		const [option] = chatModelOptions([model("gpt-oss:120b-cloud", 0.0000004, ["completion", "tools"])], [], "gpt-oss:120b-cloud");
		expect(option.label).toBe("gpt-oss:120b-cloud · not local: runs on Ollama's servers");
	});
});

const BASE: SetupInput = { provider: "ollama", models: [], chatModel: "qwen3.5:9b", embeddingModel: "nomic-embed-text", semanticSearch: true, index: { indexedFiles: 0, building: false, pending: 0 }, notes: 10, tier: "8" };
const LM_STUDIO: FoundServer = { ...KNOWN_SERVERS[1], models: ["qwen2.5-7b-instruct", "mistral-small"] };

describe("the checklist without a server", () => {
	const down = (more: Partial<SetupInput> = {}) => evaluateSetup({ ...BASE, models: null, serverError: "ECONNREFUSED", ...more })[0];

	it("says what Ollama is and where to get it", () => {
		expect(down()).toMatchObject({ state: "missing", fix: { kind: "getOllama" }, alt: { kind: "settings" } });
		expect(down().detail).toContain("free program that runs the model on your computer");
	});

	it("offers a server that is running on this computer instead", () => {
		const step = down({ found: [LM_STUDIO] });
		expect(step).toMatchObject({ fix: { kind: "server", server: LM_STUDIO }, alt: { kind: "getOllama" } });
		expect(step.detail).toContain("LM Studio is running on this computer with 2 models");
		// The other way round, from an OpenAI-compatible setting to a running Ollama.
		const ollama: FoundServer = { ...KNOWN_SERVERS[0], models: ["qwen3.5:4b"] };
		expect(down({ provider: "openai", found: [ollama] })).toMatchObject({ fix: { kind: "server", server: ollama }, alt: { kind: "settings" } });
	});

	it("sends a phone, or an address on another computer, to the settings and not to a download", () => {
		expect(down({ mobile: true })).toMatchObject({ fix: { kind: "settings" } });
		expect(down({ mobile: true }).detail).toContain("cannot run the model itself");
		expect(down({ remote: true })).toMatchObject({ fix: { kind: "settings" } });
	});

	it("tells them that the server there has to listen to the network, with the page that says how", () => {
		for (const more of [{ mobile: true }, { remote: true }]) {
			expect(down(more).detail).toContain("set OLLAMA_HOST=0.0.0.0 and start");
			expect(down(more).alt).toEqual({ kind: "network" });
			// Another server has no such variable.
			expect(down({ ...more, provider: "openai" }).detail).toContain("has to accept requests from the network");
			expect(down({ ...more, provider: "openai" }).detail).not.toContain("OLLAMA");
		}
		expect(down().detail).not.toContain("OLLAMA_HOST");
		const [page, heading] = NETWORK_GUIDE_URL.split("/blob/main/")[1].split("#");
		const headings = Array.from(readFileSync(page, "utf8").matchAll(/^## (.+?)\r?$/gm), (m) => m[1].toLowerCase().replace(/\s/g, "-"));
		expect(headings).toContain(heading);
	});

	it("that page names the origin of an iPhone, and no value Ollama would refuse to start with", () => {
		const values = Array.from(readFileSync("docs/models.md", "utf8").matchAll(/OLLAMA_ORIGINS=([^`\s]+)/g), (m) => m[1].split(","));
		// Ollama knows neither of the two by itself (it does know app://*, which the first is one of).
		expect(values).toContainEqual(["app://obsidian.md*", "capacitor://localhost*"]);
		// An entry with a scheme of its own has to have a star.
		expect(values.flat().filter((v) => !v.includes("*") && !/^https?:/.test(v))).toEqual([]);
		// The guide does not say that a phone is like a computer there.
		expect(readFileSync("docs/guide.md", "utf8").replace(/\s+/g, " ")).not.toContain("Obsidian's origin, as on desktop");
	});
});

describe("the checklist with a server", () => {
	it("an index made with another embedding model is not 'all set': it is not used until it is made again", () => {
		const index = (over: object) => evaluateSetup({ ...BASE, models: [model("qwen3.5:9b", 6), model("nomic-embed-text", 0.3, ["embedding"])], index: { indexedFiles: 5, building: false, pending: 0, ...over } }).find((s) => s.id === "index")!;
		expect(index({})).toMatchObject({ state: "ok", detail: "5 notes indexed." });
		expect(index({ leftOut: [{}, {}] })).toMatchObject({ state: "ok", detail: "5 notes indexed. 2 could not be indexed: the settings, under Search, say which and why." });
		expect(index({ outdated: true })).toMatchObject({ state: "missing", fix: { kind: "index" } });
		expect(index({ outdated: true, building: true }).state).toBe("warn");
		// Before the first note there is none that could be outdated.
		expect(index({ outdated: true, indexedFiles: 0 }).detail).toContain("None of your 10 notes");
	});

	it("an index that is being built shows how far it is, whatever the last try ended with; an error is shown when it is over", () => {
		const index = (building: boolean) => evaluateSetup({ ...BASE, models: [model("qwen3.5:9b", 6), model("nomic-embed-text", 0.3, ["embedding"])], index: { indexedFiles: 0, building, pending: 10, lastError: "Cannot reach the server" } }).find((s) => s.id === "index")!;
		expect(index(true)).toEqual({ id: "index", state: "warn", detail: "Indexing… 0 of 10 notes." });
		expect(index(false)).toEqual({ id: "index", state: "missing", detail: "Index error: Cannot reach the server", fix: { kind: "index" } });
	});

	it("offers a model that is already here beside the download", () => {
		const chat = evaluateSetup({ ...BASE, models: [model("llama3.1:8b", 4.9)] })[1];
		expect(chat).toMatchObject({ state: "missing", fix: { kind: "pull", model: "qwen3.5:4b", role: "chat" }, alt: { kind: "use", model: "llama3.1:8b", role: "chat" } });
		// The recommended one is here: nothing to download.
		const own = evaluateSetup({ ...BASE, models: [model("qwen3.5:4b", 3.3)] })[1];
		expect(own.fix).toEqual({ kind: "use", model: "qwen3.5:4b", role: "chat" });
		expect(own.alt).toBeUndefined();
	});

	it("does everything that is missing with one button, in order, the index with its model", () => {
		const plan = setupPlan(evaluateSetup(BASE));
		expect(plan).toEqual([
			{ kind: "pull", model: "qwen3.5:4b", role: "chat" },
			{ kind: "pull", model: "nomic-embed-text", role: "embed" },
		]);
		expect(downloadSize(["qwen3.5:4b", "nomic-embed-text"])).toBe("3.6 GB");
		const withEmbedding = setupPlan(evaluateSetup({ ...BASE, models: [model("nomic-embed-text:latest", 0.27)] }));
		expect(withEmbedding.map((f) => f.kind)).toEqual(["pull", "index"]);
	});

	it("has no such button for one missing thing, none, no server, or a step only the user can do", () => {
		const ready = [model("qwen3.5:9b", 6.6), model("nomic-embed-text:latest", 0.27)];
		expect(setupPlan(evaluateSetup({ ...BASE, models: ready }))).toEqual([]);
		expect(setupPlan(evaluateSetup({ ...BASE, models: ready, index: { indexedFiles: 10, building: false, pending: 0 } }))).toEqual([]);
		expect(setupPlan(evaluateSetup({ ...BASE, models: null }))).toEqual([]);
		expect(setupPlan(evaluateSetup({ ...BASE, provider: "openai", models: [] }))).toEqual([]);
	});

	it("shows sizes: of a download, together, and while it runs", () => {
		expect(downloadSize(["qwen3.5:9b"])).toBe("6.6 GB");
		expect(downloadSize(["nomic-embed-text"])).toBe("274 MB");
		expect(downloadSize(["bge-m3"])).toBe("");
		expect(downloadSize([])).toBe("");
		// Every model the plugin offers to download has its size on the button.
		for (const m of Object.values(RECOMMENDED)) expect(downloadSize([m]), m).not.toBe("");
		expect(formatProgress(0.18, "pulling", { done: 1.2e9, total: 6.6e9 })).toBe("1.2 GB of 6.6 GB (18%)");
		expect(formatProgress(null, "verifying")).toBe("verifying");
	});
});

describe("other model servers on this computer", () => {
	const lists = (body: unknown, status = 200) => ({ status, text: JSON.stringify(body) });

	it("are those that answer with a list of models; the configured one is not asked again", async () => {
		const asked: string[] = [];
		const found = await findServers(async (url) => {
			asked.push(url);
			if (url === "http://localhost:1234/v1/models") return lists({ data: [{ id: "qwen2.5-7b-instruct" }] });
			// Something else on llama.cpp's port, as a web developer may well have.
			if (url.startsWith("http://localhost:8080")) return { status: 200, text: "<!doctype html>" };
			throw new Error("ECONNREFUSED");
		}, "http://127.0.0.1:11434/");
		expect(found).toEqual([{ ...KNOWN_SERVERS[1], models: ["qwen2.5-7b-instruct"] }]);
		expect(asked.sort()).toEqual(["http://localhost:1234/v1/models", "http://localhost:1337/v1/models", "http://localhost:8080/v1/models"]);
	});

	it("are only looked for on this computer", () => {
		for (const s of KNOWN_SERVERS) expect(isThisComputer(s.url), s.name).toBe(true);
	});

	it("does not wait for an address that never answers", async () => {
		const found = await findServers((url) => (url.includes("11434") ? Promise.resolve(lists({ models: [{ name: "qwen3.5:4b" }] })) : new Promise(() => undefined)), "http://localhost:1234/v1", 20);
		expect(found.map((s) => s.name)).toEqual(["Ollama"]);
	});

	it("reads a list only from an answer that has the shape of one", () => {
		expect(readModelList("ollama", 200, '{"models":[]}')).toEqual([]);
		expect(readModelList("openai", 200, '{"data":[{"id":"a"},{}]}')).toEqual(["a"]);
		expect(readModelList("openai", 401, '{"data":[]}')).toBeNull();
		for (const text of ["null", "[]", "{}", "hello"]) for (const p of ["ollama", "openai"] as const) expect(readModelList(p, 200, text), text).toBeNull();
	});
});

describe("switching to a server that was found", () => {
	beforeEach(() => void (Notice as unknown as { shown: string[] }).shown.splice(0));
	const shown = () => (Notice as unknown as { shown: string[] }).shown;

	function plugin(models: ModelInfo[] | null) {
		const p = bare(LocalVaultAgentPlugin, {
			settings: { ...DEFAULT_SETTINGS },
			client: {
				listModels: async () => {
					if (!models) throw new Error("busy");
					return models;
				},
			},
			machineSeen: guessMachine({ renderer: null, ramGb: null }),
			app: { workspace: { getLeavesOfType: () => [] } },
			saved: 0,
			synced: 0,
			refreshVision: async () => undefined,
		});
		p.saveSettings = async () => void (p as unknown as { saved: number }).saved++;
		(p as unknown as { index: unknown }).index = { load: async () => undefined, syncAll: async () => void (p as unknown as { synced: number }).synced++ };
		return p as typeof p & { useServer: LocalVaultAgentPlugin["useServer"] };
	}

	it("takes its address, a chat model and an embedding model it has, and keeps Ollama's address", async () => {
		const p = plugin([model("text-embedding-nomic-embed-text-v1.5"), model("qwen2.5-7b-instruct")]);
		await p.useServer(LM_STUDIO);
		expect(p.settings).toMatchObject({ provider: "openai", openaiUrl: "http://localhost:1234/v1", ollamaUrl: "http://localhost:11434", model: "qwen2.5-7b-instruct", embeddingModel: "text-embedding-nomic-embed-text-v1.5" });
		expect([p.saved, p.synced]).toEqual([1, 1]);
		expect(shown()).toEqual([t("notice.server.used", { name: "LM Studio", model: "qwen2.5-7b-instruct" })]);
	});

	it("leaves the chosen models alone when the server has them", async () => {
		const p = plugin([model("qwen3.5:9b", 6.6), model("qwen3.5:4b", 3.3), model("nomic-embed-text:latest", 0.27)]);
		await p.useServer({ ...KNOWN_SERVERS[0], models: [] });
		expect(p.settings).toMatchObject({ provider: "ollama", model: "qwen3.5:9b", embeddingModel: "nomic-embed-text" });
		expect(p.synced).toBe(0);
	});

	it("goes by what the search saw when the list cannot be read again, and says when there is no chat model", async () => {
		const p = plugin(null);
		await p.useServer(LM_STUDIO);
		expect(p.settings.model).toBe("qwen2.5-7b-instruct");
		const empty = plugin([]);
		await empty.useServer({ ...LM_STUDIO, models: [] });
		expect(empty.settings.model).toBe(DEFAULT_SETTINGS.model);
		expect(shown()[1]).toBe(t("notice.server.usedNoModel", { name: "LM Studio" }));
	});
});

describe("a computer with little memory and no graphics card", () => {
	const INTEL = "ANGLE (Intel, Mesa Intel(R) UHD Graphics 620 (KBL GT2), OpenGL 4.6)";
	const memory = (renderer: string | null, ramGb: number | null) => littleMemory(guessMachine({ renderer, ramGb }));
	const slow = (over: Partial<typeof DEFAULT_SETTINGS> = {}) => ({ ...DEFAULT_SETTINGS, slowMachine: [], ...over });
	const step = (ramGb: number, over: Partial<typeof DEFAULT_SETTINGS> = {}) => evaluateSetup({ ...BASE, tier: "cpu", chatModel: "qwen3.5:4b", slow: slow(over), littleMemoryGb: memory(INTEL, ramGb) })[4];

	it("is one below 12 GB, where the model shares the memory with everything else", () => {
		expect([7.8, 11.7, 12, 16, null].map((gb) => memory(INTEL, gb))).toEqual([7.8, 11.7, null, null, null]);
		expect(memory("ANGLE (Apple, ANGLE Metal Renderer: Apple M2, Unspecified Version)", 8)).toBe(8);
		expect(memory("ANGLE (NVIDIA, NVIDIA GeForce RTX 5070 (0x00002F04) Direct3D11 vs_5_0 ps_5_0, D3D11)", 8)).toBeNull();
		expect(memory(null, 8)).toBeNull();
	});

	it("is offered the set-up for a slow machine at once, with the memory as the reason; one with 16 GB is not", () => {
		expect(step(16)).toBeUndefined();
		expect(step(7.8)).toEqual({
			id: "memory",
			state: "warn",
			detail: t("memory.step", { gb: 8, changes: "Context window: 32768 → 16384; Vault outline: full → short; Passages from the search before the first reply: 4 → 3" }),
			fix: { kind: "slow" },
		});
		// "Set everything up" is about what is missing.
		expect(setupPlan(evaluateSetup({ ...BASE, slow: slow(), littleMemoryGb: 7.8 })).some((f) => f.kind === "slow")).toBe(false);
	});

	it("in place, it can be put back; a model that was measured did fit, so the memory is not named", () => {
		const settings = slow();
		applySlowBundle(settings);
		expect(step(7.8, settings)).toMatchObject({ id: "memory", state: "ok", fix: { kind: "slowBack" } });
		expect(step(7.8, { speedTest: { model: "qwen3.5:4b", tokensPerSecond: 40 } })).toBeUndefined();
		expect(step(7.8, { speedTest: { model: "qwen3.5:4b", tokensPerSecond: 9 } })).toMatchObject({ id: "speed", fix: { kind: "slow" } });
		expect(step(7.8, { speedTest: { model: "qwen3.5:9b", tokensPerSecond: 40 } })).toMatchObject({ id: "memory" });
	});
});

describe("a failed message", () => {
	it("leads to the checklist when the server or the model is missing, and only then", () => {
		for (const m of [
			"Cannot reach Ollama at http://localhost:11434. Is it running? (Failed to fetch)",
			"Cannot reach http://localhost:1234/v1. Is it running? (net::ERR_CONNECTION_REFUSED)",
			'model "qwen3.5:9b" not found, try pulling it first',
			"model 'qwen3.5:9b' not found",
			"registry.ollama.ai/library/gemma:2b does not support tools",
		])
			expect(isSetupProblem(m), m).toBe(true);
		for (const m of ["Ollama returned an empty response body", "Unexpected reply from the server: <html>", "Note not found: Ideas/Plan.md", "out of memory"]) expect(isSetupProblem(m), m).toBe(false);
	});

	it("says that the memory was too small, for certain or perhaps, and only then", () => {
		for (const m of ["model requires more system memory (7.4 GiB) than is available (3.1 GiB)", "out of memory", "model is too large for system memory", "insufficient memory", "not enough memory", "llama runner process has terminated: error loading model: unable to allocate CUDA0 buffer"]) expect(memoryProblem(m), m).toBe("yes");
		for (const m of ["The connection to the server ended in the middle of its answer. It may have crashed or run out of memory.", "model failed to load, this may be due to resource limitations or an internal error, check ollama server logs for details"]) expect(memoryProblem(m), m).toBe("maybe");
		for (const m of ["Cannot reach Ollama at http://localhost:11434. Is it running? (Failed to fetch)", 'model "qwen3.5:9b" not found, try pulling it first', "Note not found: Memory.md"]) expect(memoryProblem(m), m).toBeNull();
	});
});

describe("questions made from the vault", () => {
	const note = (path: string, mtime = 1, size = 2000): NoteInfo => ({ path, basename: path.split("/").pop()!.replace(/\.md$/, ""), folder: path.split("/").slice(0, -1).join("/"), mtime, ctime: 1, size });
	const input = (notes: NoteInfo[], links: Record<string, number> = {}, more: Partial<StarterInput> = {}): StarterInput => ({ notes, linkedFrom: new Map(Object.entries(links)), openTasks: false, skip: () => false, ...more });

	it("are the most linked subject, the note last worked on, and the open tasks", () => {
		const notes = [note("Projects/Chess Robot.md", 5), note("People/Marcus Vale.md", 2), note("Ideas/Greenhouse.md", 9)];
		const got = starters(input(notes, { "Projects/Chess Robot.md": 12, "People/Marcus Vale.md": 4 }, { openTasks: true }));
		expect(got).toEqual([
			{ kind: "topic", name: "Chess Robot", path: "Projects/Chess Robot.md" },
			{ kind: "recent", name: "Greenhouse", path: "Ideas/Greenhouse.md" },
			{ kind: "tasks", name: "", path: "" },
		]);
	});

	it("are not about dates, hub pages, skipped notes, stubs, or names no link can carry", () => {
		const notes = [note("Daily/2026-03-04.md", 9), note("Home.md", 8), note("Physics MOC.md", 8), note("Untitled 3.md", 8), note("C# tricks.md", 7), note("42.md", 7), note("Secret/Plan.md", 9), note("Ideas/Short.md", 9, 80)];
		const links = Object.fromEntries(notes.map((n) => [n.path, 20]));
		expect(starters(input(notes, links, { skip: (p) => p.startsWith("Secret/") }))).toEqual([{ kind: "topic", name: "Short", path: "Ideas/Short.md" }]);
	});

	it("are none in an empty vault, and need three links for a subject", () => {
		expect(starters(input([]))).toEqual([]);
		expect(starters(input([note("Ideas/Greenhouse.md", 1, 50)], { "Ideas/Greenhouse.md": 2 }))).toEqual([]);
	});

	it("are messages the agent takes for questions; the summary attaches the note it names", () => {
		const topic = t("view.starter.topic", { name: "Chess Robot" });
		expect(looksLikeVaultQuestion(topic)).toBe(true);
		expect(asksForOpenTasks(t("view.starter.tasks"))).toBe(true);
		const summary = "Summarize [[Projects/Chess Robot|Chess Robot]] with the key points as bullets.";
		for (const m of [topic, t("view.starter.tasks"), summary]) expect(asksForChange(m), m).toBe(false);
		expect(findMentions(summary, new FakeVault({ "Projects/Chess Robot.md": "# Chess Robot" })).map((m) => m.path)).toEqual(["Projects/Chess Robot.md"]);
	});

	it("are read from Obsidian's cache: links from excluded folders, the sample notes and daily notes do not count", () => {
		const paths = ["Projects/Robot.md", "a.md", "b.md", "c.md", `${SAMPLE_FOLDER}/Start here.md`, "Daily/2026-01-01.md"];
		const links = Object.fromEntries([["a.md", 1], ["b.md", 2], ["Secret/x.md", 1]].map(([from]) => [from, { "Projects/Robot.md": 1 }]));
		const p = bare(LocalVaultAgentPlugin, {
			settings: { ...DEFAULT_SETTINGS },
			dailyFolder: "Daily",
			vault: { listNotes: () => paths.map((x) => note(x, 1, 50)), resolve: () => null },
			app: { metadataCache: { resolvedLinks: links as Record<string, Record<string, number>>, getCache: (x: string) => (x.startsWith(SAMPLE_FOLDER) ? { listItems: [{ task: " " }] } : null) } },
		});
		// Two notes of the vault link to it, and one in an excluded folder.
		expect(p.starterQuestions()).toEqual([]);
		links["c.md"] = { "Projects/Robot.md": 1 };
		expect(p.starterQuestions()).toEqual([{ kind: "topic", name: "Robot", path: "Projects/Robot.md" }]);
	});
});

afterEach(() => vi.restoreAllMocks());
