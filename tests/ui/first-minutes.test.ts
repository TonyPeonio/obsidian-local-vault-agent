import { afterEach, describe, expect, it } from "vitest";
import { t } from "../../src/i18n";
import { settle, startPlugin, stopPlugin, until, type StartOptions, type Started } from "./app";
import { net } from "./obsidian";

/** The setup checklist over the whole plugin, where things do not go in the order one thinks of first: the server comes up late, is changed during a download, or takes none from this device. */

afterEach(stopPlugin);

const NOTES = { "A.md": "The gantry moves the pieces.\n", "B.md": "The magnet holds them.\n", "C.md": "The board is glass.\n" };
const CHAT = { name: "test-model", size: 5e9, capabilities: ["completion", "tools"] };
const EMBED = { name: "nomic-embed-text", capabilities: ["embedding"] };

const shown = (p: Started) => p.dialog?.modalEl.textContent ?? "";
/** Presses the first button that begins with `label`, as soon as it can be pressed. */
const press = async (p: Started, label: string) =>
	(await until(`a button "${label}"`, () => Array.from(p.dialog!.modalEl.querySelectorAll("button")).find((b) => !b.disabled && b.textContent?.startsWith(label)))).click();
const pulls = (p: Started) => p.server.requests.filter((r) => r.endsWith("/api/pull")).length;

/** Holds the embeddings back, like a server that is still loading the model, until the returned function is called. */
function holdEmbeddings(p: Started): () => void {
	let go = () => undefined as void;
	const free = new Promise<void>((r) => (go = r));
	net.handle = async (req: Parameters<typeof p.server.plain>[0]) => {
		if (req.url.endsWith("/api/embed")) await free;
		return p.server.plain(req);
	};
	return go;
}

describe("the index in the checklist", () => {
	/** Ollama was not running when Obsidian was started, so that the first try failed. */
	async function startedLate(opts: StartOptions = {}): Promise<Started> {
		const p = await startPlugin({ notes: NOTES, settings: { semanticSearch: true }, ...opts, server: { models: [CHAT, EMBED], ...opts.server, down: true } });
		await until("the first try to fail", () => p.plugin.index.status().lastError && !p.plugin.index.status().building);
		p.server.down = false;
		p.plugin.openSetup();
		return p;
	}

	it("is shown as it grows, not with the error of the try before, and to its end", async () => {
		const p = await startedLate();
		await p.dialogWith("Index error: Cannot reach");
		const go = holdEmbeddings(p);
		await press(p, t("setup.buildIndex"));
		await p.dialogWith("Indexing… 0 of ");
		expect(shown(p)).not.toContain("Index error");
		go();
		await p.dialogWith("3 notes indexed.");
		expect(shown(p)).toContain(t("setup.done"));
	});

	it("so it is after the downloads of 'Set everything up'", async () => {
		const p = await startedLate({ server: { models: [] } });
		const go = holdEmbeddings(p);
		await press(p, t("setup.all"));
		await p.dialogWith("Indexing… 0 of ");
		expect(shown(p)).not.toContain("Index error");
		go();
		await p.dialogWith("3 notes indexed.");
		expect(shown(p)).toContain(t("setup.done"));
	});

	it("a try that fails again is said", async () => {
		const p = await startedLate();
		await p.dialogWith("Index error: Cannot reach");
		net.handle = async (req: Parameters<typeof p.server.plain>[0]) => (req.url.endsWith("/api/embed") ? { status: 500, text: '{"error":"no room left"}' } : p.server.plain(req));
		await press(p, t("setup.buildIndex"));
		await p.dialogWith("Index error: no room left");
		expect(p.buttons()).toContain(t("setup.buildIndex"));
	});

	it("a saved one that another program had hold of is read first, however long that takes", async () => {
		const first = await startPlugin({ notes: NOTES, settings: { semanticSearch: true }, server: { models: [CHAT, EMBED] } });
		await until("the index", () => first.plugin.index.whole);
		await first.plugin.index.flush();
		const files = Object.fromEntries(Array.from(first.app.hidden).filter(([k]) => /index/.test(k)));
		const p = await startPlugin({ notes: NOTES, settings: { semanticSearch: true }, server: { models: [CHAT, EMBED] }, files, ready: false });
		let held = true;
		let go = () => undefined as void;
		const free = new Promise<void>((r) => (go = r));
		const read = p.app.vault.adapter.read;
		p.app.vault.adapter.read = async (path) => {
			if (!/index/.test(path)) return read(path);
			if (held) throw new Error("EBUSY: resource busy or locked");
			await free;
			return read(path);
		};
		await p.app.ready();
		await until("the reading to fail", () => p.plugin.index.status().lastError);
		p.plugin.openSetup();
		await p.dialogWith("Index error: Could not load index: EBUSY");
		held = false;
		await press(p, t("setup.buildIndex"));
		await settle(50);
		go();
		await p.dialogWith("3 notes indexed.");
		expect(shown(p)).not.toContain("Index error");
	});
});

describe("a download that ends when another server is used", () => {
	/** Ollama gets the models and is held at the half of the first; the checklist is closed. */
	async function downloading(settings: StartOptions["settings"] = {}): Promise<{ p: Started; go: () => void }> {
		const p = await startPlugin({ notes: NOTES, server: { models: [] }, settings: { model: "qwen3.5:9b", semanticSearch: true, ...settings } });
		let go = () => undefined as void;
		p.server.pulling = new Promise<void>((r) => (go = r));
		p.plugin.openSetup();
		await press(p, t("setup.all"));
		await until("the download", () => p.plugin.setupRun.download?.progress.includes("36%"));
		p.dialog!.close();
		return { p, go };
	}

	it("leaves the model chosen there alone, says where it stands, and begins no other", async () => {
		const { p, go } = await downloading();
		Object.assign(p.plugin.settings, { provider: "openai", model: "my-lmstudio-model", embeddingModel: "my-embedding" });
		await p.plugin.saveSettings();
		go();
		await until("the end", () => !p.plugin.setupRun.running);
		await settle();
		expect(p.saved).toMatchObject({ provider: "openai", model: "my-lmstudio-model", embeddingModel: "my-embedding" });
		expect(p.notices.map((n) => n.replace(` ${t("cmd.setup")}`, ""))).toEqual([t("setup.ready.elsewhere", { model: "qwen3.5:4b" })]);
		expect(pulls(p)).toBe(1);
	});

	it("so it is with an Ollama on another computer", async () => {
		const { p, go } = await downloading();
		p.plugin.settings.ollamaUrl = "http://192.168.1.10:11434";
		p.plugin.settings.model = "its-model";
		await p.plugin.saveSettings();
		go();
		await until("the end", () => !p.plugin.setupRun.running);
		expect(p.saved.model).toBe("its-model");
		expect(pulls(p)).toBe(1);
	});

	it("a question to that server is not told to wait for the download", async () => {
		const { p, go } = await downloading();
		Object.assign(p.plugin.settings, { provider: "openai", model: "gone", semanticSearch: false });
		p.server.replies = [{ error: 'model "gone" not found', status: 404 }];
		await p.ask("Hello?");
		await p.answered();
		expect(p.bubbles.at(-1)).toContain('model "gone" not found');
		go();
	});
});

describe("a server that takes no download from this device", () => {
	it("is not said to be away, and the way out is said: Ollama on an iPhone or iPad", async () => {
		const p = await startPlugin({ mobile: true, server: { models: [], blocked: true }, settings: { model: "qwen3.5:9b", ollamaUrl: "http://192.168.1.10:11434" } });
		p.plugin.openSetup();
		await press(p, "Download qwen3.5:4b");
		const row = await until("the reason", () => Array.from(p.dialog!.modalEl.querySelectorAll<HTMLElement>(".lva-setup-missing")).find((r) => r.textContent?.includes("ollama pull qwen3.5:4b")));
		expect(shown(p)).toContain(t("setup.server"));
		expect(shown(p)).not.toMatch(/Cannot reach|What has arrived|broke off/);
		expect(p.buttons(row)).toEqual([t("setup.network"), "Download qwen3.5:4b (3.3 GB)"]);
		await p.click(t("setup.network"));
		expect(p.opened).toEqual([expect.stringContaining("/docs/models.md#ollama-from-a-different-machine-or-on-mobile")]);
		// Done on that computer.
		p.server.models = [CHAT];
		p.plugin.settings.model = CHAT.name;
		await p.click(t("setup.recheck"));
		await p.dialogWith(t("setup.done"));
	});

	it("one that is really away is still said to be", async () => {
		const p = await startPlugin({ server: { models: [] }, settings: { model: "qwen3.5:9b" } });
		p.plugin.openSetup();
		await until("the button", () => p.buttons().some((b) => b.startsWith("Download")));
		p.server.down = true;
		await press(p, "Download qwen3.5:4b");
		await p.dialogWith("The download of qwen3.5:4b broke off (Cannot reach Ollama");
	});
});

describe("a chat model whose abilities the server cannot tell", () => {
	it("is taken for a usable one, as the model picker does, and nothing more is claimed", async () => {
		const p = await startPlugin({ server: { models: [{ name: "mine", size: 5e9, capabilities: [] }] }, settings: { model: "mine" } });
		p.plugin.openSetup();
		await p.dialogWith(t("setup.done"));
		expect(shown(p)).toContain(t("setup.chat.unsure", { model: "mine" }));
		expect(shown(p)).not.toMatch(/mine cannot call tools|installed and can call tools/);
		expect(p.buttons()).not.toContain(t("setup.useModel", { model: "mine" }));
	});
});

describe("a model that is partly on the graphics card", () => {
	const said = async (name: string, size: number, loaded: number) => {
		const p = await startPlugin({ server: { models: [{ name, size, capabilities: ["completion", "tools"] }] }, settings: { model: name } });
		p.server.running = [{ name, size: loaded, size_vram: 3.1e9, context_length: 16384 }];
		await p.plugin.checkPlacementOnce();
		await p.plugin.checkPlacementOnce();
		expect(p.notices).toHaveLength(1);
		return p.notices[0];
	};

	it("is measured by its file against the smaller one that is advised: what is loaded has the context window in it", async () => {
		const small = await said("llama3.2:3b", 2e9, 4.4e9);
		expect(small).toContain("3.1 of 4.4 GB at a 16k context");
		expect(small).toContain(t("placement.others"));
		expect(small).not.toContain("qwen3.5:4b");
		expect(await said("qwen3.5:9b", 6.6e9, 9e9)).toContain(t("placement.model", { model: "qwen3.5:4b" }));
	});
});

describe("the line under the chat", () => {
	const status = (p: Started) => p.panel.querySelector(".lva-status")!.textContent ?? "";

	it("says at once that notes are found by their words when the index is switched off", async () => {
		const p = await startPlugin({ notes: NOTES, server: { models: [CHAT, EMBED] }, settings: { semanticSearch: true } });
		await p.chat();
		await until("the index", () => status(p).includes("Index: 3 notes"));
		await p.plugin.setIndexHere(false);
		expect(status(p)).toBe(t("view.status.keyword"));
		await p.plugin.setIndexHere(true);
		await until("the index again", () => status(p).includes("Index: 3 notes"));
	});

	it("names no gists any more when they are switched off", async () => {
		const p = await startPlugin({ notes: { "A.md": "Short.\n" }, settings: { gists: true } });
		await p.chat();
		await until("the gists", () => status(p).includes("Gists 1/1"));
		p.plugin.settings.gists = false;
		p.plugin.gists.cancel();
		expect(status(p)).toBe(t("view.status.keyword"));
	});
});
