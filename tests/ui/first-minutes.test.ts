import { afterEach, describe, expect, it } from "vitest";
import { t } from "../../src/i18n";
import { change, settle, startPlugin, stopPlugin, until, type StartOptions, type Started } from "./app";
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

	/** There is a saved index, and another program had hold of it when Obsidian was started. It is free by the time this returns; reading it takes until `go` is called. */
	async function savedAndHeld(opts: StartOptions = {}): Promise<{ p: Started; go: () => void }> {
		const first = await startPlugin({ notes: NOTES, settings: { semanticSearch: true }, server: { models: [CHAT, EMBED] } });
		await until("the index", () => first.plugin.index.whole);
		await first.plugin.index.flush();
		const files = Object.fromEntries(Array.from(first.app.hidden).filter(([k]) => /index/.test(k)));
		const p = await startPlugin({ notes: NOTES, server: { models: [CHAT, EMBED] }, ...opts, settings: { semanticSearch: true, ...opts.settings }, files, ready: false });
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
		held = false;
		return { p, go };
	}

	it("a saved one that another program had hold of is read first, however long that takes", async () => {
		const { p, go } = await savedAndHeld();
		p.plugin.openSetup();
		await p.dialogWith("Index error: Could not load index: EBUSY");
		await press(p, t("setup.buildIndex"));
		await settle(50);
		go();
		await p.dialogWith("3 notes indexed.");
		expect(shown(p)).not.toContain("Index error");
	});

	it("so it is after a download of the embedding model", async () => {
		const { p, go } = await savedAndHeld({ server: { models: [CHAT] } });
		p.plugin.openSetup();
		await p.dialogWith("Index error: Could not load index: EBUSY");
		await press(p, t("setup.all"));
		await until("the model", () => p.server.models.length === 2);
		await settle(50);
		go();
		await p.dialogWith("3 notes indexed.");
		expect(shown(p)).toContain(t("setup.done"));
		expect(shown(p)).not.toContain("Index error");
	});

	it("and after another server was chosen that has an embedding model", async () => {
		const { p, go } = await savedAndHeld({ settings: { ollamaUrl: "http://localhost:9999", embeddingModel: "not-there" } });
		net.handle = async (req: Parameters<typeof p.server.plain>[0]) => (req.url.includes(":9999") || req.url.includes("/v1/") ? Promise.reject(new Error("net::ERR_CONNECTION_REFUSED")) : p.server.plain(req));
		p.plugin.openSetup();
		await press(p, t("setup.useServer", { name: "Ollama" }));
		await until("the switch", () => p.saved.embeddingModel === EMBED.name);
		await settle(50);
		go();
		await p.dialogWith("3 notes indexed.");
		expect(shown(p)).not.toContain("Index error");
	});
});

describe("a download that ends when another server is used", () => {
	/** Ollama gets the models and is held at the half of the first; the checklist is closed. */
	async function downloading(settings: StartOptions["settings"] = {}): Promise<{ p: Started; go: () => void; fail: (err: Error) => void }> {
		const p = await startPlugin({ notes: NOTES, server: { models: [] }, settings: { model: "qwen3.5:9b", semanticSearch: true, ...settings } });
		let go = () => undefined as void;
		let fail: (err: Error) => void = () => undefined;
		p.server.pulling = new Promise<void>((r, j) => ((go = r), (fail = j)));
		p.plugin.openSetup();
		await press(p, t("setup.all"));
		await until("the download", () => p.plugin.setupRun.download?.progress.includes("36%"));
		p.dialog!.close();
		return { p, go, fail };
	}
	const told = (p: Started) => p.notices.map((n) => n.replace(` ${t("cmd.setup")}`, ""));

	it("leaves the model chosen there alone, says where it stands, and begins no other", async () => {
		const { p, go } = await downloading();
		Object.assign(p.plugin.settings, { provider: "openai", model: "my-lmstudio-model", embeddingModel: "my-embedding" });
		await p.plugin.saveSettings();
		go();
		await until("the end", () => !p.plugin.setupRun.running);
		await settle();
		expect(p.saved).toMatchObject({ provider: "openai", model: "my-lmstudio-model", embeddingModel: "my-embedding" });
		expect(told(p)).toEqual([t("setup.ready.elsewhere", { models: "qwen3.5:4b" })]);
		expect(pulls(p)).toBe(1);
	});

	it.each(["arrives", "breaks off"])("that it %s is told although the checklist is open: that shows the server in use now", async (how) => {
		const { p, go, fail } = await downloading();
		// Its list has no model either, so the same one is offered there.
		p.plugin.settings.ollamaUrl = "http://192.168.1.10:11434";
		await p.plugin.saveSettings();
		p.plugin.openSetup();
		await p.dialogWith("Downloading qwen3.5:4b");
		await until("the look at the other server", () => shown(p).includes("models available"));
		if (how === "arrives") go();
		else fail(new TypeError("network error"));
		await until("the end", () => !p.plugin.setupRun.running);
		await until("the list", () => shown(p).includes("models available") || shown(p).includes("model available"));
		expect(told(p)).toEqual([how === "arrives" ? t("setup.ready.elsewhere", { models: "qwen3.5:4b" }) : `Local Vault Agent: ${t("setup.failed", { model: "qwen3.5:4b", error: "network error" })}`]);
		// Nothing of it has reached that server: no row says that it broke off, or offers to go on with it.
		expect(shown(p)).not.toContain("broke off");
		expect(p.buttons()).not.toContain(t("setup.goOn"));
	});

	it("so it is, once, when the checklist it was begun in stayed open and a sync changed the server", async () => {
		const { p } = await downloading();
		p.plugin.setupRun.cancel();
		await until("the end", () => !p.plugin.setupRun.running);
		let fail: (err: Error) => void = () => undefined;
		p.server.pulling = new Promise<void>((_r, j) => (fail = j));
		p.plugin.openSetup();
		await press(p, t("setup.all"));
		await until("the download", () => p.plugin.setupRun.download?.progress.includes("36%"));
		const before = p.notices.length;
		p.plugin.settings.ollamaUrl = "http://192.168.1.10:11434";
		fail(new TypeError("network error"));
		await until("the end", () => !p.plugin.setupRun.running);
		await settle();
		expect(told(p).slice(before)).toEqual([`Local Vault Agent: ${t("setup.failed", { model: "qwen3.5:4b", error: "network error" })}`]);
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
	const REFUSED = "takes no downloads from here";
	/** Whether the open checklist shows what a server that answers has. */
	const looked = (p: Started) => shown(p).includes("models available");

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

	it("that is said only as long as it can be true", async () => {
		const p = await startPlugin({ mobile: true, server: { models: [], blocked: true }, settings: { model: "qwen3.5:9b", ollamaUrl: "http://192.168.1.10:11434" } });
		p.plugin.openSetup();
		await press(p, "Download qwen3.5:4b");
		await p.dialogWith(REFUSED);
		// Whoever has opened the page with the steps still needs it.
		await p.click(t("setup.network"));
		await settle(50);
		await until("the list", () => looked(p));
		expect(shown(p)).toContain(REFUSED);
		// The steps are done: only the next try can tell whether that was enough.
		await p.click(t("setup.recheck"));
		await until("the list", () => looked(p));
		expect(shown(p)).not.toContain(REFUSED);
		expect(p.buttons()).toContain("Download qwen3.5:4b (3.3 GB)");
		expect(p.buttons()).not.toContain(t("setup.network"));
		// It was not enough, and the checklist is closed and opened again after the next change.
		await press(p, "Download qwen3.5:4b");
		await p.dialogWith(REFUSED);
		p.dialog!.close();
		p.plugin.openSetup();
		await until("the list", () => looked(p));
		expect(shown(p)).not.toContain(REFUSED);
		// Seen to be away while Ollama is started again, and by itself seen to be back.
		await press(p, "Download qwen3.5:4b");
		await p.dialogWith(REFUSED);
		p.server.down = true;
		await p.click(t("setup.network"));
		await p.dialogWith("is not reachable");
		expect(shown(p)).not.toContain(REFUSED);
		Object.assign(p.server, { down: false, blocked: false });
		await until("the list", () => looked(p));
		expect(shown(p)).not.toContain(REFUSED);
		await press(p, "Download qwen3.5:4b");
		await until("the model", () => p.saved.model === "qwen3.5:4b");
	});

	it("and not of an Ollama that was only just starting: the download begins", async () => {
		const p = await startPlugin({ server: { models: [] }, settings: { model: "qwen3.5:9b" } });
		p.plugin.openSetup();
		await until("the button", () => p.buttons().some((b) => b.startsWith("Download")));
		const page = globalThis.fetch;
		globalThis.fetch = (async () => {
			globalThis.fetch = page;
			throw new TypeError("Failed to fetch");
		}) as typeof fetch;
		await press(p, "Download qwen3.5:4b");
		await until("the model", () => p.saved.model === "qwen3.5:4b");
		await p.dialogWith(t("setup.done"));
		expect(p.notices).toEqual([]);
	});

	it("and not when another server has answered in its place", async () => {
		const p = await startPlugin({ server: { models: [] }, settings: { model: "qwen3.5:9b" } });
		p.plugin.openSetup();
		await until("the button", () => p.buttons().some((b) => b.startsWith("Download")));
		let end = () => undefined as void;
		globalThis.fetch = (() => new Promise((_r, j) => (end = () => j(new TypeError("Failed to fetch"))))) as typeof fetch;
		await press(p, "Download qwen3.5:4b");
		await until("the download", () => p.plugin.setupRun.download);
		p.dialog!.close();
		Object.assign(p.plugin.settings, { provider: "openai", model: "lm" });
		await p.plugin.saveSettings();
		end();
		await until("the end", () => !p.plugin.setupRun.running);
		expect(p.notices).toHaveLength(1);
		expect(p.notices[0]).toContain("The download of qwen3.5:4b broke off (Cannot reach Ollama at http://localhost:11434. Is it running? (Failed to fetch))");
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

describe("a download that broke off with the checklist closed", () => {
	const REFUSED = "takes no downloads from here";

	it("the checklist its notice leads to says why and what helps, the first time", async () => {
		const p = await startPlugin({ mobile: true, server: { models: [], blocked: true }, settings: { model: "qwen3.5:9b", ollamaUrl: "http://192.168.1.10:11434" } });
		p.plugin.openSetup();
		await until("the button", () => p.buttons().some((b) => b.startsWith("Download")));
		const page = globalThis.fetch;
		globalThis.fetch = (async (...args: Parameters<typeof fetch>) => {
			await settle(60);
			return page(...args);
		}) as typeof fetch;
		await press(p, "Download qwen3.5:4b");
		p.dialog!.close();
		await until("the notice", () => p.notices.some((n) => n.includes(REFUSED)));
		p.plugin.openSetup();
		await until("the list", () => shown(p).includes("models available"));
		expect(shown(p)).toContain(REFUSED);
		expect(p.buttons()).toContain(t("setup.network"));
		// The link of the notice does not lay a second checklist over the open one.
		const dialog = p.dialog;
		p.plugin.openSetup();
		expect(p.dialog).toBe(dialog);
		// It has been read: whoever opens it after that may have done it.
		p.dialog!.close();
		p.plugin.openSetup();
		await until("the list", () => shown(p).includes("models available"));
		expect(shown(p)).not.toContain(REFUSED);
	});

	it.each(["24", "8"])("is told also when a checklist is open that offers another model by now (the one chosen was for %s GB)", async (tier) => {
		const model = tier === "24" ? "qwen3.5:35b-a3b" : "qwen3.5:4b";
		// Of another computer nothing is known: an opened checklist begins with the choice for 8 GB.
		const p = await startPlugin({ notes: NOTES, server: { models: [] }, settings: { model: "none", ollamaUrl: "http://192.168.1.10:11434" } });
		let fail: (err: Error) => void = () => undefined;
		p.server.pulling = new Promise<void>((_r, j) => (fail = j));
		p.plugin.openSetup();
		await until("the list", () => shown(p).includes("models available"));
		change(p.dialog!.modalEl.querySelector("select")!, tier);
		await press(p, `Download ${model}`);
		await until("the download", () => p.plugin.setupRun.download?.progress.includes("36%"));
		p.dialog!.close();
		p.plugin.openSetup();
		await p.dialogWith(`Downloading ${model}`);
		fail(new TypeError("network error"));
		await until("the end", () => !p.plugin.setupRun.running);
		await until("the list", () => shown(p).includes("models available"));
		const text = t("setup.failed", { model, error: "network error" });
		// Said once: in its row, or where there is none in a notice that stays.
		expect([shown(p).includes(text), p.notices.filter((n) => n.includes(text)).length]).toEqual(tier === "8" ? [true, 0] : [false, 1]);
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
