import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import type { App, Setting } from "obsidian";
import { t } from "../src/i18n";
import type LocalVaultAgentPlugin from "../src/main";
import { DEFAULT_SETTINGS } from "../src/settings";
import { LocalVaultAgentSettingTab, SCOPE_SYNC_MS } from "../src/settings-tab";
import { PASSAGE_CHOICES } from "../src/slow-machine";
import { FakeOllama } from "./fakes";

interface Item {
	name: string;
	desc?: string;
	visible?: () => boolean;
	render: (s: Setting) => unknown;
}

/** Records what a row's renderer does to its Setting. */
class FakeSetting {
	desc: string | null = null;
	buttons = 0;
	setDesc(d: string): this {
		this.desc = d;
		return this;
	}
	addButton(): this {
		this.buttons++;
		return this;
	}
	addText(): this {
		return this;
	}
}

function harness(provider: "ollama" | "openai", client?: FakeOllama) {
	const state: { lc: { ollama: () => { url: string; model: string } } | null } = { lc: null };
	const plugin = {
		settings: { ...DEFAULT_SETTINGS, provider },
		lectureCompanion: () => state.lc,
		saveSettings: async () => {},
		client,
	} as unknown as LocalVaultAgentPlugin;
	const tab = new LocalVaultAgentSettingTab({} as App, plugin);
	const find = (name: string): Item => {
		const groups = tab.getSettingDefinitions() as unknown as { items: Item[] }[];
		const item = groups.flatMap((g) => g.items).find((i) => i.name === name);
		if (!item) throw new Error(`no settings row named ${name}`);
		return item;
	};
	const render = (item: Item) => {
		const st = new FakeSetting();
		const returned = item.render(st as unknown as Setting);
		return { st, returned };
	};
	return { state, plugin, find, render };
}

describe("settings tab and Lecture Companion", () => {
	it("says what is true when the tab opens, not when the definitions were built", () => {
		const h = harness("ollama");
		// Built while Lecture Companion has not loaded yet, as at plugin load on Obsidian 1.13+.
		const status = h.find(t("set.lcStatus.name"));
		const copy = h.find(t("set.lc.name"));
		expect(h.render(status).st.desc).toBe(t("set.lcStatus.off"));
		expect(copy.visible?.()).toBe(false);

		h.state.lc = { ollama: () => ({ url: "http://localhost:11434", model: "qwen3:14b" }) };
		expect(h.render(status).st.desc).toBe(t("set.lcStatus.on"));
		expect(copy.visible?.()).toBe(true);
		const first = h.render(copy).st;
		expect(first.desc).toBe(t("set.lc.desc", { url: "http://localhost:11434", model: "qwen3:14b" }));
		expect(first.buttons).toBe(1);

		// Lecture Companion's settings change later: the next open shows the new values.
		h.state.lc = { ollama: () => ({ url: "http://localhost:11434", model: "gemma3:12b" }) };
		expect(h.render(copy).st.desc).toBe(t("set.lc.desc", { url: "http://localhost:11434", model: "gemma3:12b" }));
	});

	it("offers Lecture Companion's Ollama settings only when the provider is Ollama", () => {
		const h = harness("openai");
		h.state.lc = { ollama: () => ({ url: "http://localhost:11434", model: "qwen3:14b" }) };
		const copy = h.find(t("set.lc.name"));
		expect(copy.visible?.()).toBe(false);
		h.plugin.settings.provider = "ollama";
		expect(copy.visible?.()).toBe(true);
	});

	it("returns nothing from a row's render, so Obsidian has no bogus cleanup function to call", () => {
		const h = harness("ollama");
		h.state.lc = { ollama: () => ({ url: "http://localhost:11434", model: "qwen3:14b" }) };
		expect(h.render(h.find(t("set.lc.name"))).returned).toBeUndefined();
		expect(h.render(h.find(t("set.lcStatus.name"))).returned).toBeUndefined();
	});
});

describe("settings tab and the server's context window", () => {
	const drawn = async (provider: "ollama" | "openai", serverContext: number | undefined) => {
		const client = new FakeOllama([]);
		client.serverContext = serverContext;
		const h = harness(provider, client);
		const { st, returned } = h.render(h.find(t("set.ctx.name")));
		await new Promise((r) => setTimeout(r, 0));
		return { st, returned, client, model: h.plugin.settings.model, setting: h.plugin.settings.numCtx };
	};

	it("says under the context setting what an OpenAI-compatible server has the model loaded with", async () => {
		const small = await drawn("openai", 4096);
		expect(small.st.desc).toBe(`${t("set.ctx.desc")} ${t("set.ctx.server.smaller", { model: small.model, n: 4096, setting: small.setting })}`);
		expect(small.st.desc).toContain("loaded with 4096 tokens");
		// Asked anew each time the row is drawn: the settings are where one looks after loading a model again.
		expect(small.client.contextAsks).toEqual([{ model: small.model, again: true }]);
		expect(small.returned).toBeUndefined();

		const large = await drawn("openai", 65536);
		expect(large.st.desc).toBe(`${t("set.ctx.desc")} ${t("set.ctx.server.enough", { model: large.model, n: 65536, setting: large.setting })}`);
	});

	it("says so when the server does not report a size", async () => {
		const unknown = await drawn("openai", undefined);
		expect(unknown.st.desc).toBe(`${t("set.ctx.desc")} ${t("set.ctx.server.unknown", { model: unknown.model, setting: unknown.setting })}`);
	});

	it("asks nothing and adds nothing for Ollama", async () => {
		const ollama = await drawn("ollama", 4096);
		expect(ollama.st.desc).toBeNull();
		expect(ollama.client.contextAsks).toEqual([]);
	});
});

describe("the setting Excluded folders and the embedding index", () => {
	it("compares the index with the vault once the typing has stopped, not at every key", async () => {
		vi.useFakeTimers();
		try {
			const h = harness("ollama");
			const calls: string[] = [];
			Object.assign(h.plugin, { index: { scopeChanged: () => void calls.push("scope"), syncAll: async () => void calls.push("sync") } });
			let typed: (v: string) => Promise<void> = async () => undefined;
			const area = {
				setValue: () => area,
				onChange: (fn: typeof typed) => ((typed = fn), area),
			};
			const st = { setDesc: () => st, addTextArea: (fill: (a: typeof area) => void) => (fill(area), st) };
			h.find(t("set.excluded.name")).render(st as unknown as Setting);

			await typed("A");
			await typed("Ar");
			await vi.advanceTimersByTimeAsync(SCOPE_SYNC_MS - 1);
			await typed("Archive\n Private ");
			expect(h.plugin.settings.excludedFolders).toEqual(["Archive", "Private"]);
			// Told at once that its scope changed (it stops vouching for the vault), compared with the vault only after the pause.
			expect(calls).toEqual(["scope", "scope", "scope"]);
			await vi.advanceTimersByTimeAsync(SCOPE_SYNC_MS - 1);
			expect(calls).toEqual(["scope", "scope", "scope"]);
			await vi.advanceTimersByTimeAsync(1);
			expect(calls).toEqual(["scope", "scope", "scope", "sync"]);
			await vi.advanceTimersByTimeAsync(SCOPE_SYNC_MS * 3);
			expect(calls.filter((c) => c === "sync")).toHaveLength(1);
		} finally {
			vi.useRealTimers();
		}
	});
});

describe("the setting Passages from that search", () => {
	/** Draws the row and returns what its dropdown offers and shows. */
	const drawn = (saved?: number) => {
		const h = harness("ollama");
		if (saved !== undefined) h.plugin.settings.preSearchPassages = saved;
		const options: string[] = [];
		let chosen = "";
		const dropdown = {
			addOption: (value: string) => {
				options.push(value);
				return dropdown;
			},
			setValue: (value: string) => {
				chosen = value;
				return dropdown;
			},
			onChange: () => dropdown,
		};
		const st = { setDesc: () => st, addDropdown: (fill: (d: typeof dropdown) => void) => (fill(dropdown), st) };
		h.find(t("set.passages.name")).render(st as unknown as Setting);
		return { options, chosen };
	};

	it("offers every number from 2 to 8, as the documentation and the release notes say", () => {
		expect(PASSAGE_CHOICES).toEqual([2, 3, 4, 5, 6, 7, 8]);
		expect(drawn()).toEqual({ options: ["2", "3", "4", "5", "6", "7", "8"], chosen: "4" });
		expect(drawn(7).chosen).toBe("7");
		// A number set by hand in the settings file is shown too, after the ones on offer.
		expect(drawn(12)).toEqual({ options: ["2", "3", "4", "5", "6", "7", "8", "12"], chosen: "12" });
		for (const file of ["docs/settings.md", "release-notes/0.12.0.md"]) expect(readFileSync(file, "utf8"), file).toMatch(/Passages\s+from\s+that\s+search\*+,?\s+\(?2 to 8/);
	});
});
