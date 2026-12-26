import { afterEach, describe, expect, it, vi } from "vitest";
import { breather } from "../src/breathe";
import { EXHAUSTIVE_PAIRS, gardenVault } from "../src/gardener";
import { SHARDS, SemanticIndex, shardOf, type IndexData, type IndexManifest, type IndexStore, type StoredFile } from "../src/index";
import { buildOutline } from "../src/outline";
import { keywordSearch } from "../src/search";
import { WordIndex } from "../src/word-index";
import { FakeOllama, FakeVault } from "./fakes";

class ShardStore implements IndexStore {
	manifest: IndexManifest | IndexData | null = null;
	shards = new Map<number, Record<string, StoredFile>>();
	writes: number[] = [];
	manifestWrites = 0;
	/** A shard whose file cannot be read (a write cut short by a crash). */
	failShard = -1;
	/** Holds the next shard write open until it resolves. */
	gate: Promise<void> | null = null;
	/** Runs when a shard is about to be written; an error makes the write fail. */
	before: ((i: number, nth: number) => unknown) | undefined;
	private nth = 0;
	async load() {
		return this.manifest;
	}
	async save(d: IndexData) {
		this.manifest = d;
	}
	async loadShard(i: number) {
		if (i === this.failShard) throw new Error("Unexpected end of JSON input");
		return this.shards.get(i) ?? null;
	}
	async saveShard(i: number, files: Record<string, StoredFile>) {
		const gate = this.gate;
		this.gate = null;
		if (gate) await gate;
		await this.before?.(i, this.nth++);
		this.shards.set(i, JSON.parse(JSON.stringify(files)) as Record<string, StoredFile>);
		this.writes.push(i);
	}
	async saveManifest(m: IndexManifest) {
		this.manifestWrites++;
		this.manifest = m;
	}
}

const opts = { getModel: () => "fake", isEnabled: () => true, shouldIndex: () => true };

function vaultOf(n: number): FakeVault {
	const v = new FakeVault();
	for (let i = 0; i < n; i++) v.seed(`Notes/Note ${i}.md`, `# Note ${i}\n\nText about topic${i % 7} and number ${i}.\n`);
	return v;
}

describe("sharded index storage", () => {
	it("spreads notes over shards deterministically", () => {
		expect(shardOf("A.md")).toBe(shardOf("A.md"));
		const used = new Set(Array.from({ length: 500 }, (_, i) => shardOf(`Notes/Note ${i}.md`)));
		expect(used.size).toBe(SHARDS);
		expect(Math.max(...used)).toBeLessThan(SHARDS);
	});

	it("writes every note once, then only the shard of an edited note", async () => {
		const vault = vaultOf(120);
		const store = new ShardStore();
		const index = new SemanticIndex(new FakeOllama([]).asClient(), vault, store, opts);
		await index.syncAll();
		expect(store.manifest).toMatchObject({ version: 2, model: "fake", shards: SHARDS });
		const stored = Array.from(store.shards.values()).reduce((n, s) => n + Object.keys(s).length, 0);
		expect(stored).toBe(120);

		store.writes = [];
		await vault.modify("Notes/Note 5.md", "# Note 5\n\nRewritten.\n");
		index.enqueue("Notes/Note 5.md");
		await new Promise((r) => setTimeout(r, 0));
		await index.flush();
		expect(store.writes).toEqual([shardOf("Notes/Note 5.md")]);
		expect(store.shards.get(shardOf("Notes/Note 5.md"))!["Notes/Note 5.md"].chunks[0].text).toContain("Rewritten");
	});

	it("loads from shards and searches without embedding anything again", async () => {
		const vault = vaultOf(40);
		const store = new ShardStore();
		await new SemanticIndex(new FakeOllama([]).asClient(), vault, store, opts).syncAll();
		const ollama = new FakeOllama([]);
		const index = new SemanticIndex(ollama.asClient(), vault, store, opts);
		await index.load();
		expect(index.status()).toMatchObject({ indexedFiles: 40, totalChunks: 40 });
		await index.syncAll();
		expect(ollama.embedCalls).toHaveLength(0);
		const hits = await index.search("number 17", 3);
		expect(hits).toHaveLength(3);
		expect(hits[0].score).toBeGreaterThanOrEqual(hits[1].score);
	});

	it("moves a one-file index from an earlier version into shards, keeping its vectors", async () => {
		const vault = vaultOf(10);
		const legacy: { data: IndexData | null } = { data: null };
		const old = new SemanticIndex(new FakeOllama([]).asClient(), vault, { load: async () => legacy.data, save: async (d) => void (legacy.data = d) }, opts);
		await old.syncAll();
		expect(legacy.data?.version).toBe(1);

		const store = new ShardStore();
		store.manifest = legacy.data;
		const ollama = new FakeOllama([]);
		const index = new SemanticIndex(ollama.asClient(), vault, store, opts);
		await index.load();
		await index.syncAll();
		await index.flush();
		expect(ollama.embedCalls).toHaveLength(0);
		expect(store.manifest).toMatchObject({ version: 2 });
		expect(Array.from(store.shards.values()).reduce((n, s) => n + Object.keys(s).length, 0)).toBe(10);
	});

	it("overwrites every shard of an index built with another model, so none of its vectors come back", async () => {
		const vault = vaultOf(120);
		const store = new ShardStore();
		await new SemanticIndex(new FakeOllama([]).asClient(), vault, store, opts).syncAll();

		// The next launch, with another embedding model in the settings.
		const other = { ...opts, getModel: () => "other" };
		const second = new SemanticIndex(new FakeOllama([]).asClient(), vault, store, other);
		await second.load();
		expect(second.status().indexedFiles).toBe(0);
		// Nothing embedded yet (a mistyped model name, say): the old index is left as it was.
		await second.flush();
		expect(store.manifest).toMatchObject({ model: "fake" });
		expect(Array.from(store.shards.values()).reduce((n, s) => n + Object.keys(s).length, 0)).toBe(120);

		// The rebuild stops after one note.
		second.enqueue("Notes/Note 5.md");
		await new Promise((r) => setTimeout(r, 0));
		await second.flush();
		expect(store.manifest).toMatchObject({ model: "other" });

		const third = new SemanticIndex(new FakeOllama([]).asClient(), vault, store, other);
		await third.load();
		expect(third.status().indexedFiles).toBe(1);
	});

	it("loses only the notes of an unreadable shard, and leaves an unchanged manifest alone", async () => {
		const vault = vaultOf(120);
		const store = new ShardStore();
		await new SemanticIndex(new FakeOllama([]).asClient(), vault, store, opts).syncAll();
		const bad = shardOf("Notes/Note 5.md");
		const inBad = Object.keys(store.shards.get(bad)!).length;
		expect(bad).toBeLessThan(SHARDS - 1); // shards after the bad one must still be read

		store.failShard = bad;
		store.writes = [];
		store.manifestWrites = 0;
		const ollama = new FakeOllama([]);
		const index = new SemanticIndex(ollama.asClient(), vault, store, opts);
		await index.load();
		expect(index.status().indexedFiles).toBe(120 - inBad);
		expect(index.status().lastError).toContain("unreadable");

		store.failShard = -1;
		await index.syncAll();
		expect(ollama.embedCalls.flat()).toHaveLength(inBad);
		expect(index.status()).toMatchObject({ indexedFiles: 120, lastError: undefined });
		expect(new Set(store.writes)).toEqual(new Set([bad]));
		expect(Object.keys(store.shards.get(bad)!)).toHaveLength(inBad);
		expect(store.manifestWrites).toBe(0);
	});

	it("does not let a slow save put an older copy of a shard over a newer one", async () => {
		const vault = vaultOf(120);
		const store = new ShardStore();
		const index = new SemanticIndex(new FakeOllama([]).asClient(), vault, store, opts);
		await index.syncAll();
		const a = "Notes/Note 5.md";
		const shard = shardOf(a);
		const b = Object.keys(store.shards.get(shard)!).find((p) => p !== a)!;
		expect(b).toBeDefined();

		let release!: () => void;
		store.gate = new Promise<void>((r) => (release = r));
		index.remove(a);
		const first = index.flush();
		await new Promise((r) => setTimeout(r, 0)); // the first save is now held open, with its copy of the shard taken
		index.remove(b);
		const second = index.flush();
		await new Promise((r) => setTimeout(r, 0));
		release();
		await Promise.all([first, second]);
		expect(Object.keys(store.shards.get(shard)!)).not.toContain(a);
		expect(Object.keys(store.shards.get(shard)!)).not.toContain(b);
	});

	it("builds a shard only when its turn comes to be written", async () => {
		const store = new ShardStore();
		const index = new SemanticIndex(new FakeOllama([]).asClient(), vaultOf(320), store, opts);
		const built = vi.spyOn(index as unknown as { stored(path: string): StoredFile }, "stored");
		const held: number[] = [];
		store.before = () => void held.push(built.mock.calls.length);
		await index.syncAll();
		expect(new Set(store.writes).size).toBe(SHARDS);
		let sum = 0;
		expect(held).toEqual(store.writes.map((i) => (sum += Object.keys(store.shards.get(i)!).length)));
		expect(sum).toBe(320);
	});

	it("notes edited, made, renamed and deleted between two writes are in the files after the next save", async () => {
		const vault = vaultOf(320);
		const store = new ShardStore();
		const errors = new Set<string | undefined>();
		const index = new SemanticIndex(new FakeOllama([]).asClient(), vault, store, { ...opts, onStatus: (s) => errors.add(s.lastError) });
		const change = async (nth: number) => {
			const n = (k: number) => `Notes/Note ${nth * 10 + k}.md`;
			await vault.modify(n(0), `Edited while shard ${nth} was written.`);
			index.enqueue(n(0));
			await vault.trash(n(1));
			index.remove(n(1));
			await vault.rename(n(2), `Moved/${nth}.md`);
			index.rename(n(2), `Moved/${nth}.md`);
			vault.seed(`New/${nth}.md`, `Made while shard ${nth} was written.`);
			index.enqueue(`New/${nth}.md`);
		};
		store.before = (_i, nth) => (nth < 30 ? change(nth) : undefined);
		await index.syncAll();
		await index.idle();
		await index.flush();
		expect(Array.from(errors)).toEqual([undefined]);
		const files = Object.assign({}, ...Array.from(store.shards.values())) as Record<string, StoredFile>;
		expect(Object.keys(files).sort()).toEqual(vault.listNotes().map((n) => n.path).sort());
		expect(files["Notes/Note 170.md"].chunks[0].text).toBe("Edited while shard 17 was written.");
		expect(files["New/29.md"].chunks[0].text).toBe("Made while shard 29 was written.");
		for (const [i, shard] of store.shards) for (const path of Object.keys(shard)) expect(shardOf(path)).toBe(i);
		// And read again they are the vault: nothing is left to embed.
		const ollama = new FakeOllama([]);
		await new SemanticIndex(ollama.asClient(), vault, store, opts).syncAll();
		expect(ollama.embedCalls).toEqual([]);
	});

	it("a write that fails in the middle leaves nothing out: the next save has the rest", async () => {
		const vault = vaultOf(320);
		const store = new ShardStore();
		const index = new SemanticIndex(new FakeOllama([]).asClient(), vault, store, opts);
		store.before = (_i, nth) => {
			if (nth === 5) throw new Error("ENOSPC: no space left on device");
		};
		await index.syncAll();
		expect(index.status().lastError).toBe("Could not save index: ENOSPC: no space left on device");
		expect([store.writes.length, store.manifest]).toEqual([5, null]);
		await index.flush();
		expect(index.status().lastError).toBeUndefined();
		expect(Array.from(store.shards.values()).reduce((n, s) => n + Object.keys(s).length, 0)).toBe(320);
	});

	it("another embedding model that is set between two writes: the files never call the earlier vectors its own", async () => {
		const vault = vaultOf(320);
		const store = new ShardStore();
		let model = "fake";
		const index = new SemanticIndex(new FakeOllama([]).asClient(), vault, store, { ...opts, getModel: () => model });
		let again: Promise<void> | undefined;
		const named: (string | undefined)[] = [];
		store.before = (_i, nth) => {
			named.push(store.manifest?.model);
			if (nth !== 5) return;
			model = "other";
			again = index.syncAll();
		};
		await index.syncAll();
		await again;
		await index.flush();
		// No manifest until every shard was written for the new model.
		expect(named.slice(0, 6 + SHARDS)).toEqual(Array.from({ length: 6 + SHARDS }, () => undefined));
		expect(store.manifest).toMatchObject({ model: "other" });
		expect(store.manifestWrites).toBe(1);
		expect(Array.from(store.shards.values()).reduce((n, s) => n + Object.keys(s).length, 0)).toBe(320);
	});

	it("keeps counts right through removals and renames, and serves note text to keyword search", async () => {
		const vault = vaultOf(5);
		const index = new SemanticIndex(new FakeOllama([]).asClient(), vault, new ShardStore(), opts);
		await index.syncAll();
		index.remove("Notes/Note 0.md");
		index.rename("Notes/Note 1.md", "Archive/Note 1.md");
		expect(index.status()).toMatchObject({ indexedFiles: 4, totalChunks: 4 });
		const note = vault.listNotes().find((n) => n.path === "Notes/Note 3.md")!;
		expect(index.textFor(note.path, note.mtime)).toContain("number 3");
		expect(index.textFor(note.path, note.mtime + 1)).toBeUndefined();
		const reads: string[] = [];
		const hits = await keywordSearch(vault, "number 3", 5, [note], (n) => (reads.push(n.path), index.textFor(n.path, n.mtime)));
		expect(hits[0].path).toBe("Notes/Note 3.md");
		expect(reads).toEqual(["Notes/Note 3.md"]);
	});
});

describe("whole-vault passes stay cheap", () => {
	it("reads each note's metadata once while fitting the outline, and none when names alone overflow", () => {
		const vault = vaultOf(30);
		let calls = 0;
		const real = vault.getMetadata.bind(vault);
		vault.getMetadata = (p: string) => {
			calls++;
			return real(p);
		};
		buildOutline(vault, 100000);
		expect(calls).toBe(30);
		calls = 0;
		const tight = buildOutline(vault, 200);
		expect(calls).toBe(0);
		expect(tight).toContain("Notes/ (30 notes");
	});

	it("finds mentions by a name's rarest word, and near-duplicates among many notes by shared lines", async () => {
		const vault = new FakeVault();
		const n = EXHAUSTIVE_PAIRS + 20;
		for (let i = 0; i < n; i++) vault.seed(`Lectures/Lecture ${i}.md`, `# Lecture ${i}\n\n${"filler sentence number " + i + " with enough words to count as a line. "}\n${"another distinct line for note " + i + " that is long enough."}\n${"third line, also unique to " + i + ", padding padding padding."}\n${"x".repeat(120)} ${i}\n`);
		vault.seed("Projects/Chess Robot.md", "# Chess Robot\n\nA robot arm that plays chess on a real board, long enough to matter here.\n");
		vault.seed("Daily/2026-01-05.md", "Worked on the Chess Robot gantry today, and read Lecture 7 again.\n");
		const dupText = "# Copy\n\nThe first shared line of this pair is long enough to count here.\nThe second shared line of this pair is also long enough.\nThe third shared line of the pair, likewise long enough.\nAnd a fourth shared line so that the overlap is clear.\n" + "y".repeat(100);
		vault.seed("Zettel/Original idea.md", dupText + "\nOnly in the original, one more line of text.\n");
		vault.seed("Zettel/Idea draft.md", dupText + "\n");
		const vectors = new Map(vault.listNotes().map((x) => [x.path, new Float32Array([1, 0])]));
		const report = await gardenVault(vault, { dailyFolder: "Daily", noteVectors: vectors });
		expect(report.mentions.map((m) => `${m.path}>${m.target}`)).toEqual(expect.arrayContaining(["Daily/2026-01-05.md>Projects/Chess Robot.md", "Daily/2026-01-05.md>Lectures/Lecture 7.md"]));
		expect(report.duplicates.some((d) => [d.a, d.b].sort().join("|") === "Zettel/Idea draft.md|Zettel/Original idea.md")).toBe(true);
	});
});

describe("the window can breathe while the vault is gone through", () => {
	afterEach(() => {
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
	});

	/** Notes with something for each check of /garden: names of other notes, links that lead nowhere, copies, orphans, stubs and full daily notes. */
	function gardenOf(notes: number): FakeVault {
		const vault = new FakeVault();
		const words = "meeting budget gradient lithium battery garden robot chess lecture energy market history science".split(" ");
		const prose = (from: number) => Array.from({ length: 90 }, (_, k) => words[(from * 7 + k * k + k) % words.length]).join(" ");
		for (let i = 0; i < notes; i++) {
			const other = (i * 37 + 11) % notes;
			const text = `# Topic ${i}\n\n${prose(i)}.\n\n${i % 5 ? `Compare Topic ${other} with [[Topic ${(other + 1) % notes}]] and [[Gone ${i}]].` : "Nothing else."}\n\n${prose(i + 1)}.\n${prose(i + 2)} ${i}.\n`;
			vault.seed(`Topics/Topic ${i}.md`, i % 90 === 4 ? "Little." : text);
			if (i % 20 === 6) vault.seed(`Copies/Topic ${i} 1.md`, text);
			if (i % 20 === 9) vault.seed(`Drafts/Outline ${i}.md`, `${text}\nOne more line, which only the draft has.\n`);
		}
		for (let day = 10; day < 20; day++) vault.seed(`Daily/2026-01-${day}.md`, "## Capture\n- one\n- two\n- three\n");
		return vault;
	}
	/** A copy and a draft have the vector of their note, and every twelfth note has the same one. */
	function vectorOf(path: string): Float32Array {
		const angle = (Number(/\d+/.exec(path)?.[0]) % 12) * (Math.PI / 6);
		return new Float32Array([Math.cos(angle), Math.sin(angle)]);
	}
	const checked = (vault: FakeVault) =>
		gardenVault(vault, { dailyFolder: "Daily", now: new Date(2026, 0, 28), uncapped: true, noteVectors: new Map(vault.listNotes().map((n) => [n.path, vectorOf(n.path)])) });
	/** How often something else had its turn while `work` ran. */
	async function turnsDuring(work: () => Promise<unknown>): Promise<number> {
		let turns = 0;
		let timer = setTimeout(function turn() {
			turns++;
			timer = setTimeout(turn, 0);
		}, 0);
		await work();
		clearTimeout(timer);
		return turns;
	}
	/** A clock that is so much later at every look: with 0 no work ever takes long, with 1000 every piece of it does. */
	function clockGoesBy(ms: number): void {
		let clock = 0;
		vi.spyOn(performance, "now").mockImplementation(() => (clock += ms));
	}

	it("other things have their turn while 1,000 notes are checked", async () => {
		const vault = gardenOf(1000);
		expect(await turnsDuring(() => checked(vault))).toBeGreaterThan(3);
	});

	it.each([20, EXHAUSTIVE_PAIRS + 20])("the report on %i notes is the same with pauses and without", async (notes) => {
		const vault = gardenOf(notes);
		clockGoesBy(0);
		let whole: Awaited<ReturnType<typeof checked>> | undefined;
		expect(await turnsDuring(async () => (whole = await checked(vault)))).toBe(0);
		for (const found of [whole?.broken, whole?.orphans, whole?.mentions, whole?.stubs, whole?.inboxes, whole?.duplicates]) expect(found?.length).toBeGreaterThan(0);
		// So that a small vault pauses at every note, and a large one now and then.
		vi.restoreAllMocks();
		clockGoesBy(notes === 20 ? 1000 : 0.15);
		let paused: typeof whole;
		expect(await turnsDuring(async () => (paused = await checked(vault)))).toBeGreaterThan(notes === 20 ? 100 : 20);
		expect(paused).toEqual(whole);
	});

	it("a note deleted in a pause is not called an orphan", async () => {
		const vault = new FakeVault({ "A.md": "Alone here.", "B.md": "Alone as well." });
		const real = vault.getMetadata.bind(vault);
		vault.getMetadata = (path: string) => {
			if (vault.exists("B.md")) void vault.trash("B.md");
			return path === "B.md" ? { tags: [], links: [], backlinks: [], headings: [], frontmatter: {} } : real(path);
		};
		expect((await gardenVault(vault)).orphans).toEqual(["A.md"]);
	});

	it("so do the word searches when they read the notes for the first time", async () => {
		const vault = gardenOf(20);
		clockGoesBy(1000);
		const index = new WordIndex(vault, { shouldIndex: () => true });
		expect(await turnsDuring(() => index.search("lithium battery", 5))).toBeGreaterThan(20);
		const semantic = new SemanticIndex(new FakeOllama([]).asClient(), vault, new ShardStore(), opts);
		await semantic.syncAll();
		expect(await turnsDuring(() => semantic.searchWords("lithium battery", 5))).toBeGreaterThan(20);
	});

	it("does not pause for work that is done at once, and in a window nobody sees not by its timer, which would take a second", async () => {
		const soon = vi.spyOn(globalThis, "setTimeout");
		clockGoesBy(10);
		const quick = breather();
		await quick();
		await quick();
		expect(soon).toHaveBeenCalledTimes(0);
		await quick();
		expect(soon).toHaveBeenCalledTimes(1);
		vi.stubGlobal("document", { hidden: true });
		for (let i = 0; i < 9; i++) await quick();
		expect(soon).toHaveBeenCalledTimes(1);
	});

	it("other windows have their turn too while the main one is minimised: a chat in a window of its own has the same thread", async () => {
		const vault = gardenOf(40);
		const semantic = new SemanticIndex(new FakeOllama([]).asClient(), vault, new ShardStore(), opts);
		await semantic.syncAll();
		vi.stubGlobal("document", { hidden: true });
		clockGoesBy(1000);
		// By what the thread gives to others between two notes, and not by a timer of the hidden window.
		const soon = vi.spyOn(window, "setTimeout");
		let turns = 0;
		let going = true;
		const other = new MessageChannel();
		other.port1.onmessage = () => {
			turns++;
			if (going) other.port2.postMessage(null);
			else other.port1.close();
		};
		other.port2.postMessage(null);
		await semantic.searchWords("lithium battery", 5);
		const whileWords = turns;
		await new WordIndex(vault, { shouldIndex: () => true }).search("lithium battery", 5);
		going = false;
		expect(whileWords).toBeGreaterThan(20);
		expect(turns - whileWords).toBeGreaterThan(20);
		expect(soon).not.toHaveBeenCalled();
	});
});
