/**
 * The whole plugin in memory, for the tests in this folder: a vault, a workspace with panels and
 * editors, and a scripted model server that speaks Ollama's protocol. `startPlugin` loads the real
 * plugin over them, exactly as Obsidian does, and hands back what a test needs to act like a user:
 *
 *   const p = await startPlugin({ notes: { "Ideas/Plan.md": "alpha" } });
 *   p.server.replies = [{ tool: "edit_note", args: { … } }, { content: "Done." }];
 *   await p.ask("Change alpha");          // types into the chat and presses Enter
 *   await p.click("Approve");             // a button of the dialog on top, or of the panel
 *   expect(p.app.text("Ideas/Plan.md")).toBe("ALPHA");
 *
 * Only what the plugin touches exists here. When a test fails with "… is not a function" on an
 * Obsidian call that is new in the plugin, add that call here, as Obsidian documents it.
 */
import { ReadableStream } from "node:stream/web";
import { readFileSync } from "node:fs";
import LocalVaultAgentPlugin from "../../src/main";
import { AgentView, VIEW_TYPE } from "../../src/view";
import type { LocalVaultAgentSettings } from "../../src/settings";
import { byName, linkedFile, linksIn, type Names } from "../links";
import { openedPages } from "../setup";
import { FakeEditor, MarkdownView, Modal, Notice, Platform, TFile, TFolder, net, type FakeCommand, type ItemView } from "./obsidian";

/* eslint-disable */

export const MANIFEST = { ...JSON.parse(readFileSync("manifest.json", "utf8")), dir: ".obsidian/plugins/local-vault-agent" };
/** Where the plugin keeps its own files (chat.json, history.json, …). */
export const PLUGIN_DIR: string = MANIFEST.dir;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Waits until `cond` holds and returns what it returned; fails naming `what` when it does not within `ms`. */
export async function until<T>(what: string, cond: () => T | null | undefined | false, ms = 4000): Promise<T> {
	const end = Date.now() + ms;
	for (;;) {
		const got = cond();
		if (got) return got;
		if (Date.now() > end) throw new Error(`waited ${ms} ms for ${what}`);
		await sleep(5);
	}
}

/** Lets everything that is ready to run do so: use it before checking that something did NOT happen. */
export async function settle(ms = 30): Promise<void> {
	await sleep(ms);
}

class Events {
	private handlers = new Map<string, Set<(...a: any[]) => unknown>>();
	on = (name: string, fn: (...a: any[]) => unknown) => {
		if (!this.handlers.has(name)) this.handlers.set(name, new Set());
		this.handlers.get(name)!.add(fn);
		return { off: () => void this.handlers.get(name)?.delete(fn) };
	};
	trigger = (name: string, ...args: unknown[]) => {
		for (const fn of Array.from(this.handlers.get(name) ?? [])) fn(...args);
	};
	/** How many listeners are left, in all: 0 after a clean unload. */
	get listeners(): number {
		return Array.from(this.handlers.values()).reduce((n, s) => n + s.size, 0);
	}
}

/** A tab or side panel. */
class FakeLeaf {
	view: any = null;
	containerEl = document.createElement("div");
	constructor(public app: FakeApp) {
		document.body.appendChild(this.containerEl);
	}
	async setViewState(state: { type: string }): Promise<void> {
		const make = this.app.workspace.views.get(state.type);
		if (!make) throw new Error(`no view is registered for ${state.type}`);
		this.view = make(this);
		await this.view.onOpen();
	}
	type(): string {
		return this.view instanceof MarkdownView ? "markdown" : (this.view?.getViewType?.() ?? "");
	}
}

/** The notes a canvas shows; Obsidian counts them as links. */
const onCanvas = (data: string): { link: string }[] => ((JSON.parse(data).nodes ?? []) as { file?: string }[]).flatMap((n) => (n.file ? [{ link: n.file }] : []));

function parse(text: string) {
	const fm = /^---\n([\s\S]*?)\n---\n?/.exec(text);
	const frontmatter: Record<string, unknown> = {};
	for (const line of fm?.[1].split("\n") ?? []) {
		const m = /^([\w-]+):\s*(.*)$/.exec(line);
		if (m) frontmatter[m[1]] = /^\[.*\]$/.test(m[2]) ? m[2].slice(1, -1).split(",").map((v) => v.trim()) : m[2];
	}
	const links = linksIn(text);
	return {
		frontmatter: fm ? frontmatter : undefined,
		frontmatterLinks: links.filter((l) => l.property).map((l) => ({ link: l.link })),
		links: links.filter((l) => !l.embed && !l.property).map((l) => ({ link: l.link })),
		embeds: links.filter((l) => l.embed).map((l) => ({ link: l.link })),
		headings: Array.from(text.matchAll(/^(#{1,6}) (.+)$/gm)).map((m) => ({ level: m[1].length, heading: m[2] })),
		tags: Array.from(text.matchAll(/(?:^|\s)(#[\p{L}\p{N}_/-]+)/gu)).map((m) => ({ tag: m[1] })),
		listItems: Array.from(text.matchAll(/^\s*[-*] (?:\[(.)\] )?/gm)).map((m) => ({ task: m[1] })),
	};
}

/** The part of Obsidian's `App` the plugin uses, over a vault in memory. */
export class FakeApp {
	private clock = Date.UTC(2026, 10, 5, 12);
	private files = new Map<string, { file: TFile; data: string | ArrayBuffer }>();
	private folders = new Map<string, TFolder>();
	/** Files of the computer that are not in the vault, by the path under which Obsidian gives them ("file:C:/…"). */
	readonly outside = new Map<string, string>();
	private vaultEvents = new Events();
	private workspaceEvents = new Events();
	private metadataEvents = new Events();
	/** Files outside the vault's notes: `.obsidian/…`, as text. */
	readonly hidden = new Map<string, string>();
	/** Notes the plugin asked Obsidian to open: link, source note, new tab. */
	readonly opened: unknown[][] = [];
	readonly trashed: string[] = [];
	/** What stays on this device: the values of `saveLocalStorage`. */
	readonly device = new Map<string, unknown>();
	loadLocalStorage = (key: string): unknown => this.device.get(key) ?? null;
	saveLocalStorage = (key: string, value: unknown): void => void (value ? this.device.set(key, value) : this.device.delete(key));
	readonly plugins = { plugins: {} as Record<string, any>, enabledPlugins: new Set(["local-vault-agent", "dataview"]) };
	private leaves: FakeLeaf[] = [];
	private recent: FakeLeaf | null = null;
	private focused: FakeLeaf | null = null;
	private layoutReady: (() => unknown)[] = [];
	private isReady = false;

	constructor(notes: Record<string, string | ArrayBuffer> = {}) {
		this.folder("");
		for (const [path, data] of Object.entries(notes)) this.add(path, data);
	}

	private folder(path: string): TFolder {
		const folder = new TFolder(path || "/");
		const inside = (p: string) => p !== "" && (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "") === path;
		Object.defineProperty(folder, "children", { get: () => [...Array.from(this.folders).filter(([p]) => inside(p)).map(([, f]) => f), ...Array.from(this.files.values(), (f) => f.file).filter((f) => inside(f.path))] });
		this.folders.set(path, folder);
		return folder;
	}

	private add(path: string, data: string | ArrayBuffer): TFile {
		if (this.files.has(path)) throw new Error("File already exists.");
		const file = new TFile();
		this.name(file, path);
		file.stat = { ctime: (this.clock += 1000), mtime: this.clock, size: typeof data === "string" ? data.length : data.byteLength };
		this.files.set(path, { file, data });
		this.names = null;
		return file;
	}
	private name(file: TFile, path: string): void {
		file.path = path;
		file.name = path.split("/").pop()!;
		const dot = file.name.lastIndexOf(".");
		file.basename = dot > 0 ? file.name.slice(0, dot) : file.name;
		file.extension = dot > 0 ? file.name.slice(dot + 1) : "";
		const folder = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
		for (let i = 0, parts = folder.split("/"); i < parts.length; i++) {
			const p = parts.slice(0, i + 1).join("/");
			if (p && !this.folders.has(p)) this.folder(p);
		}
		file.parent = this.folders.get(folder)!;
	}
	private write(path: string, data: string): void {
		const f = this.files.get(path);
		if (!f) throw new Error(`no file ${path}`);
		f.data = data;
		f.file.stat = { ...f.file.stat, mtime: (this.clock += 1000), size: data.length };
		this.vaultEvents.trigger("modify", f.file);
		this.metadataEvents.trigger("changed", f.file);
	}

	/** The text of a note now, or null when there is none. */
	text(path: string): string | null {
		const data = this.files.get(path)?.data;
		return typeof data === "string" ? data : null;
	}
	paths(): string[] {
		return Array.from(this.files.keys());
	}
	file(path: string): TFile {
		const f = this.files.get(path);
		if (!f) throw new Error(`no file ${path}`);
		return f.file;
	}
	/** An edit made by the user, not by the plugin. */
	edit(path: string, text: string): void {
		this.write(path, text);
	}
	/** A note made by the user. */
	addNote(path: string, text: string): void {
		this.vaultEvents.trigger("create", this.add(path, text));
	}
	removeNote(path: string): void {
		const file = this.file(path);
		this.files.delete(path);
		this.names = null;
		this.vaultEvents.trigger("delete", file);
	}
	/** Everything still listening to Obsidian. */
	get listeners(): number {
		return this.vaultEvents.listeners + this.workspaceEvents.listeners + this.metadataEvents.listeners;
	}

	private names: Names | null = null;
	private resolveLink = (link: string, source = ""): TFile | null => {
		const path = linkedFile((this.names ??= byName(this.files.keys())), link, source);
		return path ? (this.files.get(path)?.file ?? null) : this.outsideFile(link);
	};
	private outsideFile = (p: string): TFile | null => {
		if (!this.outside.has(p)) return null;
		const name = p.split("/").pop()!;
		return Object.assign(new TFile(), { path: p, name, basename: name.replace(/\.\w+$/, ""), extension: /\.(\w+)$/.exec(name)?.[1] ?? "" });
	};

	readonly vault = {
		configDir: ".obsidian",
		getName: () => "Notes & more",
		on: this.vaultEvents.on,
		adapter: {
			exists: async (p: string) => this.hidden.has(p) || Array.from(this.hidden.keys()).some((k) => k.startsWith(`${p}/`)),
			read: async (p: string) => this.hidden.get(p) ?? Promise.reject(new Error(`ENOENT: ${p}`)),
			write: async (p: string, data: string) => void this.hidden.set(p, data),
			remove: async (p: string) => void this.hidden.delete(p),
			mkdir: async () => undefined,
			stat: async (p: string) => (this.hidden.has(p) ? { mtime: this.clock } : null),
			list: async (dir: string) => ({ files: Array.from(this.hidden.keys()).filter((k) => k.startsWith(`${dir}/`)), folders: [] }),
		},
		getMarkdownFiles: () => Array.from(this.files.values(), (f) => f.file).filter((f) => f.extension === "md"),
		getFiles: () => Array.from(this.files.values(), (f) => f.file),
		getFileByPath: (p: string) => this.files.get(p)?.file ?? this.outsideFile(p),
		getRoot: () => this.folders.get("")!,
		getFolderByPath: (p: string) => this.folders.get(p) ?? null,
		createFolder: async (p: string) => {
			if (this.folders.has(p)) throw new Error("Folder already exists.");
			this.folder(p);
		},
		create: async (p: string, data: string) => {
			const folder = p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "";
			if (!this.folders.has(folder)) throw new Error(`ENOENT: the folder ${folder} does not exist`);
			const file = this.add(p, data);
			this.vaultEvents.trigger("create", file);
			return file;
		},
		createBinary: async (p: string, data: ArrayBuffer) => {
			const file = this.add(p, data);
			this.vaultEvents.trigger("create", file);
			return file;
		},
		process: async (file: TFile, change: (text: string) => string) => {
			const after = change(this.text(file.path) ?? this.outside.get(file.path) ?? "");
			if (this.outside.has(file.path)) this.outside.set(file.path, after);
			else this.write(file.path, after);
			return after;
		},
		read: async (file: TFile) => this.text(file.path) ?? this.outside.get(file.path) ?? Promise.reject(new Error(`cannot read ${file.path}`)),
		cachedRead: async (file: TFile) => this.text(file.path) ?? this.outside.get(file.path) ?? Promise.reject(new Error(`cannot read ${file.path}`)),
		readBinary: async (file: TFile) => {
			const data = this.files.get(file.path)?.data;
			if (this.outside.has(file.path)) return new TextEncoder().encode(this.outside.get(file.path)).buffer;
			return typeof data === "string" ? new TextEncoder().encode(data).buffer : (data ?? Promise.reject(new Error(`cannot read ${file.path}`)));
		},
		getResourcePath: (file: TFile) => `app://vault/${file.path}`,
	};

	readonly metadataCache = Object.defineProperties(
		{
			on: this.metadataEvents.on,
			getFileCache: (file: TFile) => parse(this.text(file.path) ?? ""),
			getCache: (path: string) => (this.text(path) === null ? null : parse(this.text(path)!)),
			getFirstLinkpathDest: (link: string, source: string) => this.resolveLink(link, source),
		} as { on: Events["on"]; getFileCache(f: TFile): any; getCache(p: string): any; getFirstLinkpathDest(l: string, source: string): TFile | null; readonly resolvedLinks: Record<string, Record<string, number>> },
		{
			resolvedLinks: {
				get: () => {
					const out: Record<string, Record<string, number>> = {};
					for (const { file, data } of this.files.values()) {
						if (typeof data !== "string") continue;
						out[file.path] = {};
						for (const l of file.extension === "canvas" ? onCanvas(data) : linksIn(data)) {
							const to = this.resolveLink(l.link, file.path);
							if (to) out[file.path][to.path] = (out[file.path][to.path] ?? 0) + 1;
						}
					}
					return out;
				},
			},
		},
	);

	readonly fileManager = {
		trashFile: async (file: TFile) => {
			this.files.delete(file.path);
			this.names = null;
			this.trashed.push(file.path);
			this.vaultEvents.trigger("delete", file);
		},
		renameFile: async (file: TFile, path: string) => {
			const old = file.path;
			const entry = this.files.get(old)!;
			this.files.delete(old);
			this.name(file, path);
			this.files.set(path, entry);
			this.names = null;
			this.vaultEvents.trigger("rename", file, old);
		},
		generateMarkdownLink: (file: TFile, _source: string, sub = "", alias?: string) => `[[${file.basename}${sub}${alias ? `|${alias}` : ""}]]`,
		getAvailablePathForAttachment: async (name: string, _source: string) => {
			const dot = name.lastIndexOf(".");
			for (let n = 0; ; n++) {
				const path = n === 0 ? name : `${name.slice(0, dot)} ${n}${name.slice(dot)}`;
				if (!this.files.has(path)) return path;
			}
		},
		getNewFileParent: () => new TFolder(""),
	};

	readonly workspace = {
		views: new Map<string, (leaf: any) => ItemView>(),
		on: this.workspaceEvents.on,
		trigger: this.workspaceEvents.trigger,
		// (Asked after that moment, by a plugin switched on later, it is done at once.)
		onLayoutReady: (fn: () => unknown) => void (this.isReady ? fn() : this.layoutReady.push(fn)),
		getActiveFile: () => (this.recent?.view instanceof MarkdownView ? this.recent.view.file : null),
		getActiveViewOfType: (type: any) => (this.focused?.view instanceof type ? this.focused!.view : null),
		getMostRecentLeaf: () => this.recent,
		getLeavesOfType: (type: string) => this.leaves.filter((l) => l.type() === type),
		iterateAllLeaves: (fn: (leaf: any) => void) => this.leaves.forEach(fn),
		getRightLeaf: () => this.addLeaf(),
		revealLeaf: async (leaf: FakeLeaf) => void (this.focused = leaf),
		openLinkText: async (link: string, source: string, newTab?: unknown) => {
			this.opened.push([link, source, newTab]);
			const file = this.resolveLink(link, source);
			if (file) this.open(file.path);
		},
	};

	private addLeaf(): FakeLeaf {
		const leaf = new FakeLeaf(this);
		this.leaves.push(leaf);
		return leaf;
	}

	/** Opens a note in an editor, as the note the user works in, and selects `selection` in it. */
	open(path: string, selection = ""): MarkdownView {
		const file = this.file(path);
		let leaf = this.leaves.find((l) => l.view instanceof MarkdownView && l.view.file === file);
		if (!leaf) {
			leaf = this.addLeaf();
			const write = (text: string) => this.write(file.path, text);
			const view: MarkdownView = new MarkdownView(file, new FakeEditor(() => view.typed ?? this.text(file.path) ?? "", write), write);
			leaf.view = view;
		}
		this.recent = this.focused = leaf;
		leaf.view.editor.select(selection);
		this.workspaceEvents.trigger("file-open", file);
		return leaf.view;
	}

	/** The end of Obsidian's start: what waits for the vault runs now. */
	async ready(): Promise<void> {
		this.isReady = true;
		for (const fn of this.layoutReady.splice(0)) await fn();
		this.metadataEvents.trigger("resolved");
	}

	/** Closes the panels of a plugin that is switched off. Obsidian does not wait for them. */
	closeViews(type: string): void {
		for (const leaf of this.leaves.filter((l) => l.type() === type)) this.closeLeaf(leaf);
	}

	/** The X of one tab. */
	closeLeaf(leaf: FakeLeaf): void {
		this.leaves.splice(this.leaves.indexOf(leaf), 1);
		void leaf.view.onClose();
		leaf.view.cleanUp();
		leaf.containerEl.remove();
	}

	/** Closes every panel, as quitting Obsidian does. */
	async close(): Promise<void> {
		for (const l of this.leaves.splice(0)) {
			await l.view?.onClose?.();
			l.view?.cleanUp?.();
			l.containerEl.remove();
		}
		this.recent = this.focused = null;
	}
}

/** One scripted reply of the model. `wait` holds it back after its first words until the promise is settled; `cut`: it ends at the length limit. */
export type Reply = ({ content: string; thinking?: string; cut?: boolean } | { tool: string; args: Record<string, unknown> } | { tools: { tool: string; args: Record<string, unknown> }[] } | { error: string; status?: number }) & { wait?: Promise<unknown> };

/** A model server that speaks Ollama's protocol, plays `replies` one after the other and records what it was asked. */
export class FakeServer {
	models: { name: string; size?: number; capabilities?: string[] }[] = [{ name: "test-model", size: 5e9, capabilities: ["completion", "tools"] }];
	/** True: nothing answers at its address. */
	down = false;
	/** True: the server refuses requests from Obsidian's page (CORS), as Ollama does until it is told not to; `requestUrl` still gets through. */
	blocked = false;
	replies: Reply[] = [];
	/** The models it has loaded, in the words of /api/ps. */
	running: { name: string; size: number; size_vram: number; context_length?: number }[] = [];
	/** Holds every download back at its half until the promise is settled; rejected, it breaks off there with that error. */
	pulling: Promise<unknown> | null = null;
	/** Holds the warm-up back until the promise is settled: the model is still being loaded. */
	warming: Promise<unknown> | null = null;
	/** The chat requests, as sent (warm-ups are counted apart). */
	readonly chats: any[] = [];
	warmUps = 0;
	/** Every address asked, "GET http://…". */
	readonly requests: string[] = [];
	readonly headers: Record<string, string>[] = [];

	/** Everything but the chat, which is streamed. */
	plain = async (req: { url: string; method: string; body?: string; headers?: Record<string, string> }): Promise<{ status: number; text: string }> => {
		this.requests.push(`${req.method} ${req.url}`);
		this.headers.push(req.headers ?? {});
		if (this.down) throw new Error("net::ERR_CONNECTION_REFUSED");
		const path = new URL(req.url).pathname;
		const ok = (data: unknown) => ({ status: 200, text: JSON.stringify(data) });
		if (path === "/api/version") return ok({ version: "0.13.0" });
		if (path === "/api/tags") return ok({ models: this.models });
		if (path === "/api/ps") return ok({ models: this.running });
		if (path === "/api/show") return ok({ capabilities: this.models.find((m) => m.name === JSON.parse(req.body ?? "{}").model)?.capabilities ?? [] });
		if (path === "/v1/models") return ok({ data: this.models.map((m) => ({ id: m.name })) });
		if (path === "/api/chat") {
			const { reply } = this.next(JSON.parse(req.body ?? "{}"));
			if ("error" in reply) return { status: reply.status ?? 500, text: JSON.stringify({ error: reply.error }) };
			return ok({ message: "content" in reply ? { content: reply.content } : { content: "", tool_calls: ("tools" in reply ? reply.tools : [reply]).map(toolCall) }, done: true, done_reason: "stop", prompt_eval_count: 100, eval_count: 10 });
		}
		if (path === "/api/embed") return ok({ embeddings: (JSON.parse(req.body ?? "{}").input as string[]).map(embed) });
		return { status: 404, text: "{}" };
	};

	fetch = async (url: string, init: { body?: string; signal?: AbortSignal; headers?: Record<string, string> } = {}): Promise<any> => {
		this.requests.push(`POST ${url}`);
		this.headers.push(init.headers ?? {});
		if (this.down || this.blocked) throw new TypeError("Failed to fetch");
		const sent = JSON.parse(init.body ?? "{}");
		const end = { message: { content: "" }, done: true, done_reason: "stop", prompt_eval_count: 100, eval_count: 10 };
		if (new URL(url).pathname === "/api/pull") {
			const arrived = () => void this.models.push({ name: sent.model, size: 5e9, capabilities: /embed/.test(sent.model) ? ["embedding"] : ["completion", "tools"] });
			if (this.pulling) void this.pulling.then(arrived, () => undefined);
			else arrived();
			return stream([{ status: "pulling", completed: 1.2e9, total: 3.3e9 }, { status: "success" }], this.pulling ?? undefined, init.signal);
		}
		if (sent.options?.num_predict === 1) {
			this.warmUps++;
			// (A warm-up is one piece, and that is what is waited for.)
			await Promise.race([this.warming, new Promise<void>((_, stop) => init.signal?.addEventListener("abort", () => stop(new DOMException("Aborted", "AbortError"))))]);
			return stream([end], undefined, init.signal);
		}
		const { reply } = this.next(sent);
		if ("error" in reply) return { ok: false, status: reply.status ?? 500, headers: new Map(), text: async () => JSON.stringify({ error: reply.error }) };
		const chunks: unknown[] =
			"tools" in reply
				? [{ message: { content: "", tool_calls: reply.tools.map(toolCall) } }]
				: "tool" in reply
					? [{ message: { content: "", tool_calls: [toolCall(reply)] } }]
					: [...(reply.thinking ? [{ message: { content: "", thinking: reply.thinking } }] : []), ...(reply.content.match(/.{1,12}/gs) ?? []).map((content) => ({ message: { content } }))];
		return stream([...chunks, "cut" in reply && reply.cut ? { ...end, done_reason: "length" } : end], reply.wait, init.signal);
	};

	private next(sent: unknown): { reply: Reply } {
		this.chats.push(sent);
		return { reply: this.replies.shift() ?? { error: "the test has no reply left for this request", status: 400 } };
	}
}

const toolCall = (c: { tool: string; args: unknown }) => ({ function: { name: c.tool, arguments: c.args } });

function stream(chunks: unknown[], wait?: Promise<unknown>, signal?: AbortSignal) {
	const encoder = new TextEncoder();
	const body = new ReadableStream({
		async start(c) {
			let stopped = false;
			signal?.addEventListener("abort", () => {
				stopped = true;
				c.error(new DOMException("Aborted", "AbortError"));
			});
			for (let i = 0; i < chunks.length; i++) {
				if (i === 1 && wait) await wait;
				if (stopped) return;
				c.enqueue(encoder.encode(`${JSON.stringify(chunks[i])}\n`));
				await sleep(0);
			}
			if (!stopped) c.close();
		},
	});
	return { ok: true, status: 200, headers: new Map(), body };
}

/** A vector made of the words of a text: texts with words in common are close. */
function embed(text: string): number[] {
	const v = new Array(64).fill(0.01);
	for (const w of text.toLowerCase().replace(/^search_(query|document): /, "").split(/[^\p{L}\p{N}]+/u)) {
		if (w.length < 3) continue;
		let h = 7;
		for (const ch of w) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
		v[h % 64] += 1;
	}
	return v;
}

export interface StartOptions {
	notes?: Record<string, string | ArrayBuffer>;
	settings?: Partial<LocalVaultAgentSettings>;
	/** Obsidian fails to read a good data.json this many times (a sync or a virus scanner holds it): it says `undefined`, and the file itself cannot be read either but for the first. */
	held?: number;
	/** Switched off again after so many milliseconds, while it may still be starting. */
	offAfter?: number;
	/** data.json as it was saved, in place of the settings above: null is a new install, a string is the file to the letter. */
	data?: Record<string, unknown> | string | null;
	/** Files the plugin finds in `.obsidian`, by path. */
	files?: Record<string, string>;
	server?: Partial<Pick<FakeServer, "models" | "down" | "blocked">>;
	/** A phone or tablet. */
	mobile?: boolean;
	/** What was chosen on this device before (see `FakeApp.device`). */
	device?: Iterable<[string, unknown]>;
	/** False: Obsidian is still starting; call `app.ready()`. */
	ready?: boolean;
}

/** The plugin, loaded, and the means to use it as a user does. */
export class Started {
	constructor(
		readonly plugin: LocalVaultAgentPlugin,
		readonly app: FakeApp,
		readonly server: FakeServer,
	) {}

	get commands(): Map<string, FakeCommand> {
		return (this.plugin as any).commands;
	}
	get notices(): string[] {
		return Notice.shown.map((n) => n.text);
	}
	/** The pages opened in the browser since the plugin was started (none is really opened). */
	get opened(): string[] {
		return [...openedPages];
	}
	/** The settings as they are on disk. */
	get saved(): LocalVaultAgentSettings {
		return JSON.parse((this.plugin as any).data ?? "{}");
	}

	/** Another program (a sync) has replaced the settings file, and Obsidian has noticed. `held`: how many times it cannot be read yet. */
	async settingsReplaced(data: Record<string, unknown> | string, held = 0): Promise<void> {
		(this.plugin as any).data = typeof data === "string" ? data : JSON.stringify(data);
		if (held) holdSettings(this.plugin, this.app, held);
		await this.plugin.onExternalSettingsChange();
	}

	/** Whether the command palette offers a command now. */
	offers(id: string): boolean {
		const c = this.command(id);
		const editor = this.app.workspace.getMostRecentLeaf()?.view?.editor;
		if (c.checkCallback) return c.checkCallback(true) === true;
		if (c.editorCheckCallback) return editor !== undefined && c.editorCheckCallback(true, editor, {}) === true;
		if (c.editorCallback) return editor !== undefined;
		return c.callback !== undefined;
	}
	private command(id: string): FakeCommand {
		const c = this.commands.get(id);
		if (!c) throw new Error(`there is no command ${id}`);
		return c;
	}
	/** Runs a command from the palette; fails when the palette would not offer it. */
	run(id: string): void {
		if (!this.offers(id)) throw new Error(`the command ${id} is not offered now`);
		const c = this.command(id);
		const view = this.app.workspace.getMostRecentLeaf()?.view;
		if (c.checkCallback) c.checkCallback(false);
		else if (c.editorCheckCallback) c.editorCheckCallback(false, view.editor, view);
		else if (c.editorCallback) c.editorCallback(view.editor, view);
		else c.callback!();
	}

	/** The chat panel, opened when it is not. */
	async chat(): Promise<AgentView> {
		const view = await this.plugin.activateView();
		if (!view) throw new Error("the chat did not open");
		return view;
	}
	/** The chat panel's element; empty until the chat was opened. */
	get panel(): HTMLElement {
		return this.app.workspace.getLeavesOfType(VIEW_TYPE)[0]?.view.contentEl ?? document.createElement("div");
	}
	get input(): HTMLTextAreaElement {
		return this.panel.querySelector(".lva-input")!;
	}
	/** What the user and the model said, in order. */
	get bubbles(): string[] {
		return Array.from(this.panel.querySelectorAll(".lva-bubble")).map((b) => (b.textContent ?? "").trim());
	}
	/** Types into the message box; the event is what the `/` and `@` lists listen to. */
	type(text: string): void {
		this.input.value = text;
		this.input.setSelectionRange(text.length, text.length);
		this.input.dispatchEvent(new Event("input", { bubbles: true }));
	}
	/** Presses a key in the message box. */
	key(key: string, init: KeyboardEventInit = {}): void {
		this.input.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }));
	}
	/** Asks in the chat: types, presses Enter, and does not wait for the answer (see `answered`). */
	async ask(text: string): Promise<void> {
		await this.chat();
		this.type(text);
		this.key("Enter");
	}
	/** Whether a turn is running: the button is a Stop button then. */
	get running(): boolean {
		return this.panel.querySelector(".lva-send")?.classList.contains("lva-stop") ?? false;
	}
	/** Waits until the turn is over and everything of it is drawn. */
	async answered(): Promise<void> {
		await sleep(10);
		await until("the turn to end", () => !this.running && !this.panel.querySelector(".lva-streaming"));
		await sleep(10);
	}

	/** The dialog on top. */
	get dialog(): Modal | null {
		return Modal.opened[Modal.opened.length - 1] ?? null;
	}
	/** Waits for a dialog whose text has `text`. */
	async dialogWith(text: string): Promise<Modal> {
		return until(`a dialog with "${text}"`, () => (this.dialog?.modalEl.textContent?.includes(text) ? this.dialog : null));
	}
	/** Waits for a button with this text or label in the dialog on top, or in the panel when none is open, and clicks it. */
	async click(label: string): Promise<void> {
		const btn = await until(`a button "${label}"`, () => {
			const root = this.dialog?.modalEl ?? this.panel;
			return Array.from(root.querySelectorAll("button")).find((b) => !b.disabled && ((b.textContent ?? "").trim() === label || b.getAttribute("aria-label") === label));
		});
		btn.click();
	}
	/** The buttons on offer in the dialog on top, or in the panel. */
	buttons(root: HTMLElement = this.dialog?.modalEl ?? this.panel): string[] {
		return Array.from(root.querySelectorAll("button"), (b) => (b.textContent ?? "").trim() || (b.getAttribute("aria-label") ?? ""));
	}
	/** One of the plugin's own files, parsed; null when it is not there. */
	stored(name: string): any {
		const text = this.app.hidden.get(`${PLUGIN_DIR}/${name}`);
		return text === undefined ? null : JSON.parse(text);
	}
}

let current: Started | null = null;

/** Loads the plugin over a new vault. The one of the test before is closed first; `stopPlugin` belongs into `afterEach`. */
export async function startPlugin(opts: StartOptions = {}): Promise<Started> {
	await stopPlugin();
	document.body.replaceChildren();
	Notice.shown = [];
	Modal.opened = [];
	openedPages.length = 0;
	const app = new FakeApp(opts.notes);
	for (const [key, value] of opts.device ?? []) app.device.set(key, value);
	Platform.isMobile = opts.mobile ?? false;
	const server = Object.assign(new FakeServer(), opts.server);
	for (const [path, text] of Object.entries(opts.files ?? {})) app.hidden.set(path, text);
	net.handle = server.plain;
	globalThis.fetch = server.fetch as unknown as typeof fetch;
	const plugin = new LocalVaultAgentPlugin(app as any, MANIFEST);
	const settings = { settingsVersion: 4, model: "test-model", semanticSearch: false, setupShown: true, survey: "done", citations: "off", ...opts.settings };
	const data = opts.data === undefined ? settings : opts.data;
	(plugin as any).data = data === null || typeof data === "string" ? data : JSON.stringify(data);
	if (typeof data === "string") app.hidden.set(`${PLUGIN_DIR}/data.json`, data);
	if (opts.held) holdSettings(plugin, app, opts.held);
	plugin.settingsRetryMs = 20;
	if (opts.offAfter !== undefined) setTimeout(() => (plugin as any).unload(), opts.offAfter);
	await plugin.onload();
	current = new Started(plugin, app, server);
	if (opts.ready !== false) await app.ready();
	return current;
}

/** Another program has hold of the settings file: the first `left` attempts to read it fail. */
function holdSettings(plugin: LocalVaultAgentPlugin, app: Started["app"], left: number): void {
	app.hidden.set(`${PLUGIN_DIR}/data.json`, (plugin as any).data);
	const load = plugin.loadData.bind(plugin);
	plugin.loadData = async () => (left > 0 ? void left-- : load());
	const adapter = app.vault.adapter as { read(path: string): Promise<string> };
	const read = adapter.read.bind(adapter);
	adapter.read = async (path) => {
		if (path.endsWith("/data.json") && left > 0 && left--) throw new Error("EBUSY: resource busy or locked");
		return read(path);
	};
}

/** Closes the panels and switches the plugin off. */
export async function stopPlugin(): Promise<void> {
	if (!current) return;
	const { app, plugin } = current;
	current = null;
	for (const m of [...Modal.opened]) m.close();
	await app.close();
	(plugin as any).unload();
	net.handle = null;
}

/** The control (field, toggle, list, button) of the settings row called `name`, in a dialog or on the settings page. */
export function control<T extends HTMLElement = HTMLInputElement>(root: HTMLElement, name: string, selector = "input, select, textarea, button"): T {
	const row = Array.from(root.querySelectorAll<HTMLElement>(".setting-item")).find((r) => r.querySelector(".setting-item-name")?.textContent === name);
	if (!row) throw new Error(`no row called "${name}"; there are: ${Array.from(root.querySelectorAll(".setting-item-name"), (n) => n.textContent).join(" | ")}`);
	const el = row.querySelector<T>(`.setting-item-control :is(${selector})`);
	if (!el) throw new Error(`the row "${name}" has no ${selector}`);
	return el;
}

/** Changes a control as a user does: ticks it, picks a choice, or replaces the text. */
export function change(el: HTMLElement, value: string | boolean): void {
	const c = el as HTMLInputElement;
	if (typeof value === "boolean") c.checked = value;
	else c.value = value;
	c.dispatchEvent(new Event(typeof value === "boolean" || c.type === "range" || c.tagName === "SELECT" ? "change" : "input", { bubbles: true }));
}

/** A Lecture Companion that has one lecture, with a recording: `p.app.plugins.plugins["lecture-companion"] = { api: lectureCompanion().api }`. */
export function lectureCompanion(over: Record<string, unknown> = {}) {
	const played: [string, number][] = [];
	return {
		played,
		api: {
			version: 1,
			courses: () => ["Optics"],
			lectures: () => [],
			transcript: async () => [],
			transcribe: async () => "what did I say",
			ollama: () => ({ url: "http://lc:11434", model: "lc-model" }),
			hasRecording: () => true,
			play: async (path: string, seconds: number) => (played.push([path, seconds]), true),
			search: async () => [{ path: "Optics/Lecture.md", course: "Optics", date: "2026-10-01", start: 75, text: "The lens bends the light.", score: 1 }],
			...over,
		},
	};
}
