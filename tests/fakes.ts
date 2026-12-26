import type { ChatRequest, ChatResponse, OllamaClient } from "../src/ollama";
import type { ChatMessage, FileInfo, NoteInfo, NoteMetadata, ToolCall, VaultAccess } from "../src/types";
import { byName, linkedFile, linksIn, type Names } from "./links";

/** In-memory vault for tests and the end-to-end script. */
export class FakeVault implements VaultAccess {
	private files = new Map<string, { content: string; mtime: number; ctime: number }>();
	activePath: string | null = null;
	/** A file open in place of a note. */
	activeFile: string | null = null;
	selection: string | null = null;
	private clock = 1_700_000_000_000;

	constructor(initial: Record<string, string> = {}) {
		for (const [path, content] of Object.entries(initial)) this.seed(path, content);
	}

	seed(path: string, content: string, mtime?: number): void {
		const t = mtime ?? (this.clock += 1000);
		this.files.set(path, { content, mtime: t, ctime: t });
		this.rev++;
	}

	listNotes(): NoteInfo[] {
		return Array.from(this.files.entries()).map(([path, f]) => ({
			path,
			basename: (path.split("/").pop() ?? path).replace(/\.md$/, ""),
			folder: path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "",
			mtime: f.mtime,
			ctime: f.ctime,
			size: f.content.length,
		}));
	}

	resolve(pathOrName: string): string | null {
		let p = pathOrName.trim().replace(/^\[\[|\]\]$/g, "").replace(/^\/+/, "");
		if (this.files.has(p)) return p;
		if (!p.endsWith(".md") && this.files.has(p + ".md")) return p + ".md";
		const linked = linkedFile(this.names(), p);
		if (linked && this.files.has(linked)) return linked;
		p = p.replace(/\.md$/, "").toLowerCase();
		for (const path of this.files.keys()) {
			const base = (path.split("/").pop() ?? "").replace(/\.md$/, "").toLowerCase();
			if (base === p || path.toLowerCase() === p + ".md") return path;
		}
		return null;
	}

	exists(path: string): boolean {
		return this.files.has(path);
	}

	async read(path: string): Promise<string> {
		const f = this.files.get(path);
		if (!f) throw new Error(`Note not found: ${path}`);
		return f.content;
	}

	async create(path: string, content: string): Promise<void> {
		if (this.files.has(path)) throw new Error(`Already exists: ${path}`);
		this.seed(path, content);
	}

	async modify(path: string, content: string): Promise<void> {
		const f = this.files.get(path);
		if (!f) throw new Error(`Note not found: ${path}`);
		f.content = content;
		this.rev++;
		f.mtime = this.clock += 1000;
	}

	trashed: string[] = [];
	private attachments = new Map<string, { size: number; mtime: number; data?: ArrayBuffer }>();

	/** Register a non-markdown file; `data` is optional (the fake does not need real bytes). */
	seedFile(path: string, size = 1000, mtime?: number, data?: ArrayBuffer): void {
		this.attachments.set(path, { size, mtime: mtime ?? (this.clock += 1000), data });
		this.rev++;
	}

	async readBinary(path: string): Promise<ArrayBuffer> {
		const f = this.attachments.get(path);
		if (!f) throw new Error(`File not found: ${path}`);
		return f.data ?? new ArrayBuffer(f.size);
	}

	async createBinary(path: string, data: ArrayBuffer): Promise<void> {
		if (this.attachments.has(path) || this.files.has(path)) throw new Error(`Already exists: ${path}`);
		this.seedFile(path, data.byteLength, undefined, data);
	}

	listAttachments(): FileInfo[] {
		return Array.from(this.attachments.entries()).map(([path, f]) => {
			const name = path.split("/").pop() ?? path;
			const dot = name.lastIndexOf(".");
			return {
				path,
				basename: dot > 0 ? name.slice(0, dot) : name,
				extension: dot > 0 ? name.slice(dot + 1).toLowerCase() : "",
				folder: path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "",
				mtime: f.mtime,
				ctime: f.mtime,
				size: f.size,
			};
		});
	}

	resolveFile(path: string): string | null {
		const p = path.trim().replace(/^!?\[\[|\]\]$/g, "").replace(/^\/+/, "");
		if (this.files.has(p) || this.attachments.has(p)) return p;
		return linkedFile(this.names(), p) ?? this.resolve(p);
	}

	fileAt(path: string): string | null {
		const p = path.replace(/^\/+/, "");
		if (this.files.has(p) || this.attachments.has(p)) return p;
		return (this.names().get((p.split("/").pop() ?? p).toLowerCase()) ?? []).find((f) => f.toLowerCase() === p.toLowerCase()) ?? null;
	}

	/** Folders with nothing in them. */
	readonly emptyFolders: string[] = [];
	folderAt(path: string): string | null {
		const lower = `${path.toLowerCase()}/`;
		return [...this.files.keys(), ...this.attachments.keys(), ...this.emptyFolders.map((f) => `${f}/`)].find((p) => p.toLowerCase().startsWith(lower))?.slice(0, path.length) ?? null;
	}

	linkTarget(link: string, source: string): string | null {
		return link.split("#")[0].trim() ? linkedFile(this.names(), link.trim(), source) : null;
	}

	linkCount(source: string, target: string): number {
		return this.resolvedLinks().get(source)?.get(target) ?? 0;
	}

	hasOwnName(path: string, without: ReadonlySet<string>): boolean {
		return (this.names().get((path.split("/").pop() ?? path).toLowerCase()) ?? []).every((f) => f === path || without.has(f));
	}

	/** Nothing is excluded here: the folders that are, are the business of `ObsidianVault` (tests/ui/vault.test.ts). */
	leadsToHidden(): boolean {
		return false;
	}
	linkedFromHidden(): boolean {
		return false;
	}

	renamed: [string, string][] = [];

	async rename(path: string, newPath: string): Promise<void> {
		if (this.files.has(newPath) || this.attachments.has(newPath)) throw new Error(`Already exists: ${newPath}`);
		const note = this.files.get(path);
		const att = this.attachments.get(path);
		if (note) {
			this.files.delete(path);
			this.files.set(newPath, note);
			this.rev++;
		} else if (att) {
			this.attachments.delete(path);
			this.attachments.set(newPath, att);
			this.rev++;
		} else throw new Error(`File not found: ${path}`);
		this.renamed.push([path, newPath]);
	}

	async trash(path: string): Promise<void> {
		this.rev++;
		if (this.files.has(path)) this.files.delete(path);
		else if (this.attachments.has(path)) this.attachments.delete(path);
		else throw new Error(`File not found: ${path}`);
		this.trashed.push(path);
	}

	getMetadata(path: string): NoteMetadata {
		const content = this.files.get(path)?.content ?? "";
		const tags = Array.from(new Set(Array.from(content.matchAll(/(^|\s)(#[\p{L}\p{N}_/-]+)/gu)).map((m) => m[2])));
		const fm = content.match(/^---\n([\s\S]*?)\n---/);
		const fmTags = fm?.[1].match(/^tags:\s*\[(.*)\]/m)?.[1].split(",").map((t) => "#" + t.trim()) ?? [];
		// Each target once, as Obsidian's layer lists them (tests/ui/vault.test.ts asks both the same).
		const links = Array.from(new Set(Array.from(content.matchAll(/\[\[([^[\]|#\n]+?)(?=\\?[\]|#])/g)).map((m) => m[1])));
		const backlinks = this.linkers().get(path)?.slice() ?? [];
		const headings = Array.from(content.matchAll(/^(#{1,6}) (.+)$/gm)).map((m) => `${m[1]} ${m[2]}`);
		// Simple properties only (key: value, key: [a, b]), which is all the tests and the benchmark vault use.
		const frontmatter: Record<string, unknown> = {};
		for (const line of fm?.[1].split("\n") ?? []) {
			const m = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(line);
			if (!m) continue;
			const value = m[2].trim();
			frontmatter[m[1]] = /^\[.*\]$/.test(value) ? value.slice(1, -1).split(",").map((v) => v.trim()).filter(Boolean) : value.replace(/^"(.*)"$/, "$1");
		}
		return { tags: [...tags, ...fmTags], links, backlinks, headings, frontmatter };
	}

	/** Bumped on every change to a file, so what is worked out from all of them is worked out again. */
	private rev = 0;
	private worked = new Map<string, { rev: number; value: unknown }>();
	private once<T>(what: string, make: () => T): T {
		const held = this.worked.get(what);
		if (held?.rev === this.rev) return held.value as T;
		const value = make();
		this.worked.set(what, { rev: this.rev, value });
		return value;
	}

	private names(): Names {
		return this.once("names", () => byName([...this.files.keys(), ...this.attachments.keys()]));
	}

	/** Of every note, which files it links to and how often. */
	private resolvedLinks(): Map<string, Map<string, number>> {
		return this.once("links", () => {
			const out = new Map<string, Map<string, number>>();
			for (const [source, f] of this.files) {
				if (!f.content.includes("](") && !f.content.includes("[[")) continue;
				const to = new Map<string, number>();
				for (const { link } of linksIn(f.content)) {
					const target = linkedFile(this.names(), link, source);
					if (target) to.set(target, (to.get(target) ?? 0) + 1);
				}
				out.set(source, to);
			}
			return out;
		});
	}

	/** Of every file, the notes that link to it. */
	private linkers(): Map<string, string[]> {
		return this.once("linkers", () => {
			const out = new Map<string, string[]>();
			for (const [source, targets] of this.resolvedLinks())
				for (const target of targets.keys()) {
					if (target === source) continue;
					const list = out.get(target);
					if (list) list.push(source);
					else out.set(target, [source]);
				}
			return out;
		});
	}

	getActiveNotePath(): string | null {
		return this.activePath;
	}
	getActiveFilePath(): string | null {
		return this.activeFile ?? this.activePath;
	}
	getSelection(): string | null {
		return this.selection;
	}
}

export type Scripted =
	| { content: string; thinking?: string; doneReason?: string; promptTokens?: number }
	| { tool: string; args: Record<string, unknown>; content?: string }
	| { tools: { tool: string; args: Record<string, unknown> }[] }
	| { error: Error };

/** Ollama client that replays scripted turns and records what it was sent. */
export class FakeOllama {
	requests: ChatRequest[] = [];
	embedCalls: string[][] = [];
	private turns: Scripted[];

	constructor(turns: Scripted[], private dims = 8) {
		this.turns = [...turns];
	}

	asClient(): OllamaClient {
		return this as unknown as OllamaClient;
	}

	/** The window an OpenAI-compatible server says it has the model loaded with; undefined is Ollama, or a server that does not say. */
	serverContext: number | undefined = undefined;
	/** Every time the server was asked for its window: the model, and whether it was asked anew. */
	contextAsks: { model: string; again: boolean }[] = [];
	private learned: number | undefined = undefined;

	async loadedContext(model: string, again = false): Promise<number | undefined> {
		this.contextAsks.push({ model, again });
		this.learned = this.serverContext;
		return this.serverContext;
	}

	knownContext(): number | undefined {
		return this.learned;
	}

	async chat(req: ChatRequest): Promise<ChatResponse> {
		this.requests.push(req);
		const turn = this.turns.shift();
		if (!turn) throw new Error("FakeOllama: no scripted turn left");
		if ("error" in turn) throw turn.error;
		const message: ChatMessage = { role: "assistant", content: "" };
		if ("tools" in turn) {
			message.tool_calls = turn.tools.map((t): ToolCall => ({ function: { name: t.tool, arguments: t.args } }));
		} else if ("tool" in turn) {
			message.content = turn.content ?? "";
			message.tool_calls = [{ function: { name: turn.tool, arguments: turn.args } }];
		} else {
			message.content = turn.content;
			if (turn.thinking) {
				message.thinking = turn.thinking;
				req.onDelta?.({ thinking: turn.thinking });
			}
			for (const piece of turn.content.match(/.{1,5}/gs) ?? []) req.onDelta?.({ content: piece });
		}
		const scripted = "content" in turn && !("tool" in turn) ? turn : undefined;
		return { message, doneReason: scripted?.doneReason ?? "stop", promptTokens: scripted?.promptTokens };
	}

	/** Deterministic pseudo-embeddings: bag-of-characters hashed into `dims` buckets. */
	async embed(_model: string, inputs: string[]): Promise<number[][]> {
		this.embedCalls.push(inputs);
		return inputs.map((text) => {
			const v = new Array(this.dims).fill(0);
			for (const word of text.toLowerCase().replace(/^search_(query|document): /, "").split(/\W+/)) {
				if (!word) continue;
				let h = 0;
				for (const ch of word) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
				v[h % this.dims] += 1;
			}
			return v;
		});
	}

	async listModels() {
		return [{ name: "fake-model", size: 0 }];
	}
	async version() {
		return "0.0.0-fake";
	}
}

/**
 * The plugin without Obsidian: the methods of `cls` over `parts`, which stand for what `onload` would
 * have made. For the whole plugin, as a person uses it, see `startPlugin` in tests/ui/app.ts.
 */
export function bare<C extends object, P extends object>(cls: { prototype: C }, parts: P): Omit<C, keyof P> & P {
	return Object.assign(Object.create(cls.prototype) as C, parts);
}
