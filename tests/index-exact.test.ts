import { afterEach, describe, expect, it, vi } from "vitest";
import { SHARDS, SemanticIndex, WHOLE_SHARE, cosine, shardOf, type IndexData, type IndexManifest, type IndexStatus, type IndexStore, type PassageSearchOptions, type StoredFile } from "../src/index";
import { OllamaError, type OllamaClient } from "../src/ollama";
import { FakeOllama, FakeVault } from "./fakes";
import { each, type Random } from "./random";

/**
 * The index of the notes, to the letter: what is saved and read back, which passages come first,
 * what happens when the server, the disk or the user stops it. Most cases were found by breaking the
 * code on purpose (docs/development.md, "Do the tests notice?").
 */

/** The index as one file (what versions before 0.8.0 wrote, and small stores), kept as the text a disk has. */
class OneFile implements IndexStore {
	text: string | null = null;
	saves = 0;
	/** The error the next writes end with. */
	full: string | null = null;
	async load() {
		return this.text === null ? null : (JSON.parse(this.text) as IndexData | IndexManifest);
	}
	async save(data: IndexData) {
		if (this.full) throw new Error(this.full);
		this.saves++;
		this.text = JSON.stringify(data);
	}
	/** Everything that is kept, by note. */
	notes(): Record<string, StoredFile> {
		return this.text === null ? {} : (JSON.parse(this.text) as IndexData).files;
	}
	head(): { model: string; dims: number } {
		return JSON.parse(this.text!) as IndexData;
	}
}

/** The index as the plugin keeps it: a small file that says what it is, and the notes spread over many. */
class InShards extends OneFile {
	shards = new Map<number, string>();
	written: number[] = [];
	unreadable = -1;
	async loadShard(i: number) {
		if (i === this.unreadable) throw new Error("Unexpected end of JSON input");
		const text = this.shards.get(i);
		return text === undefined ? null : (JSON.parse(text) as Record<string, StoredFile>);
	}
	async saveShard(i: number, files: Record<string, StoredFile>) {
		if (this.full) throw new Error(this.full);
		this.saves++;
		this.written.push(i);
		this.shards.set(i, JSON.stringify(files));
	}
	async saveManifest(manifest: IndexManifest) {
		if (this.full) throw new Error(this.full);
		this.saves++;
		this.text = JSON.stringify(manifest);
	}
	override notes(): Record<string, StoredFile> {
		return Object.assign({}, ...Array.from(this.shards.values(), (s) => JSON.parse(s) as Record<string, StoredFile>)) as Record<string, StoredFile>;
	}
}

const STORES = [
	["one file", () => new OneFile()],
	["many files", () => new InShards()],
] as const;

/** What a text means: the numbers of the first of these words it has. A text with none of them means [0, 0, 1]. */
type Meaning = Record<string, number[]>;

interface Over {
	store?: OneFile;
	vault?: FakeVault;
	meaning?: Meaning;
	batchSize?: number;
	now?: Date;
	/** The vault itself does not know the excluded notes, as in the plugin. */
	hides?: boolean;
}

function setup(notes: Record<string, string>, over: Over = {}) {
	const vault = over.vault ?? new FakeVault(notes);
	const store = over.store ?? new OneFile();
	const words = new FakeOllama([], 16);
	const server = {
		/** Every text it was sent, in the parcels they came in. */
		asked: [] as string[][],
		models: [] as string[],
		down: null as string | null,
		/** A word: no text that has it is embedded, while others are. */
		refuses: null as string | null,
		meaning: over.meaning,
		/** Runs before each answer: to hold it, or to do something in the middle of a pass. */
		before: undefined as ((inputs: string[], signal?: AbortSignal) => unknown) | undefined,
	};
	const client = {
		embed: async (model: string, inputs: string[], signal?: AbortSignal) => {
			server.asked.push(inputs);
			server.models.push(model);
			await server.before?.(inputs, signal);
			if (server.down) throw new Error(server.down);
			if (server.refuses && inputs.some((text) => text.includes(server.refuses!))) throw new OllamaError(`refused: ${server.refuses}`, 400);
			const meaning = server.meaning;
			if (!meaning) return words.embed(model, model === "fake" ? inputs : inputs.map((text) => `${model} ${text}`));
			return inputs.map((text) => meaning[Object.keys(meaning).find((w) => text.includes(w)) ?? ""] ?? [0, 0, 1]);
		},
	} as unknown as OllamaClient;
	const state = { on: true, model: "fake", excluded: [] as string[] };
	const heard: IndexStatus[] = [];
	const shown = (p: string) => !state.excluded.some((e) => p.startsWith(`${e}/`));
	const inView = Object.assign(Object.create(vault) as FakeVault, { listNotes: () => vault.listNotes().filter((n) => shown(n.path)), exists: (p: string) => shown(p) && vault.exists(p) });
	const index = new SemanticIndex(client, over.hides ? inView : vault, store, {
		getModel: () => state.model,
		isEnabled: () => state.on,
		shouldIndex: shown,
		onStatus: (s) => void heard.push(s),
		batchSize: over.batchSize,
		now: over.now && (() => over.now!),
	});
	return { vault, store, server, state, heard, index };
}

/** The same vault and store after Obsidian was closed and opened again. */
const reopened = (s: ReturnType<typeof setup>, over: Over = {}) => setup({}, { vault: s.vault, store: s.store, meaning: s.server.meaning, ...over });

/** Everything that needs no timer has happened. */
async function settled(): Promise<void> {
	for (let i = 0; i < 200; i++) await Promise.resolve();
}

/** A vector whose cosine with [1, 0, 0] is `c`. */
const at = (c: number): number[] => [c, Math.sqrt(1 - c * c), 0];
const paths = (hits: { path: string }[] | null) => hits?.map((h) => h.path);

afterEach(() => {
	vi.useRealTimers();
});

const ROBOT = "# Robot\n\nA chess robot with a gantry.\n\n## Wiring\n\nHall sensors under every square.\n\n### Power\n\nA 12 V supply feeds the steppers.\n";
const SMALL = { "Projects/Robot.md": ROBOT, "Recipes/Pasta.md": "Boil water, add pasta, stir.", "Recipes/Bread.md": "# Bread\n\nFlour, water, salt and yeast." };

describe("what comes back after a restart", () => {
	it.each(STORES)("the same passages with the same headings and scores, and no note is embedded again (%s)", async (_name, make) => {
		const s = setup(SMALL, { store: make() });
		await s.index.syncAll();
		const before = await s.index.searchPassages("supply for the steppers", 10);
		expect(before.map((p) => p.crumb)).toContain("Wiring › Power");
		const again = reopened(s);
		await again.index.load();
		expect(again.index.status()).toEqual({ enabled: true, building: false, indexedFiles: 3, totalChunks: 5, pending: 0, lastError: undefined });
		// Whoever shows the number of notes was told of it.
		expect(again.heard.at(-1)).toEqual(again.index.status());
		const after = await again.index.searchPassages("supply for the steppers", 10);
		expect(after).toEqual(before.map((p) => ({ ...p, score: expect.closeTo(p.score, 5) as number })));
		expect(again.index.textFor("Projects/Robot.md", again.vault.listNotes()[0].mtime)).toBe("Robot\nA chess robot with a gantry.\nWiring\nHall sensors under every square.\nPower\nA 12 V supply feeds the steppers.");
		again.server.asked.length = 0;
		await again.index.syncAll();
		expect(again.server.asked).toEqual([]);
	});

	// 9,000 numbers are more bytes than one call may turn into text.
	it.each([3, 768, 9000])("vectors of %i numbers", async (dims) => {
		/** The further from 0 `k` is, the further from `vector(0)`. */
		const vector = (k: number) => Array.from({ length: dims }, (_, i) => Math.sin(i + 1) + k * Math.cos(3 * (i + 1)));
		const s = setup({ "A.md": "one", "B.md": "two", "C.md": "three" }, { meaning: { one: vector(0), two: vector(0.3), three: vector(3), ask: vector(0) } });
		await s.index.syncAll();
		expect(s.store.head()).toMatchObject({ model: "fake", dims });
		const again = reopened(s);
		await again.index.load();
		const hits = await again.index.search("ask", 3);
		expect(hits.map((h) => h.path)).toEqual(["A.md", "B.md", "C.md"]);
		hits.forEach((h, i) => expect(h.score).toBeCloseTo(cosine(new Float32Array(vector(0)), new Float32Array(vector([0, 0.3, 3][i]))), 4));
	});

	it.each(STORES)("nothing is written when nothing changed (%s)", async (_name, make) => {
		const s = setup(SMALL, { store: make() });
		await s.index.syncAll();
		s.store.saves = 0;
		await s.index.flush();
		await s.index.syncAll();
		await s.index.flush();
		const again = reopened(s);
		await again.index.flush();
		await again.index.load();
		await again.index.flush();
		await again.index.syncAll();
		again.index.remove("No such note.md");
		again.index.rename("No such note.md", "Still none.md");
		await again.index.idle();
		await again.index.flush();
		expect(again.store.saves).toBe(0);
	});

	it("each note in the file it is looked for in: another number would leave its old text beside the new one", () => {
		expect(["A.md", "Projects/Robot.md", "Daily/2026-09-10.md", "Notes/Größe.md", "日本語.md"].map((p) => shardOf(p))).toEqual([15, 3, 30, 3, 9]);
		expect(shardOf("Projects/Robot.md", 1000)).toBe(571);
	});

	it.each([64, 8])("an index another version spread over %i files is read whole, and kept in this version's files from then on", async (count) => {
		const vault = new FakeVault();
		for (let i = 0; i < 90; i++) vault.seed(`N/${i}.md`, `Note ${i} is about subject${i}.`);
		const first = setup({}, { vault, store: new InShards() });
		await first.index.syncAll();
		const all = first.store.notes();
		const store = new InShards();
		for (let i = 0; i < count; i++) store.shards.set(i, JSON.stringify(Object.fromEntries(Object.entries(all).filter(([p]) => shardOf(p, count) === i))));
		store.text = JSON.stringify({ version: 2, model: "fake", dims: 16, shards: count });
		const s = setup({}, { vault, store });
		await s.index.load();
		expect(s.index.status()).toMatchObject({ indexedFiles: 90, lastError: undefined });
		await s.index.flush();
		expect(s.server.asked).toEqual([]);
		expect([...store.written].sort((a, b) => a - b)).toEqual(Array.from({ length: SHARDS }, (_, i) => i));
		expect(s.store.head()).toEqual({ version: 2, model: "fake", dims: 16, shards: SHARDS });
		// An edit is in one place only: the next start has the new text, not the old.
		await vault.modify("N/7.md", "Now about marmots.");
		await s.index.syncAll();
		const again = reopened(s);
		await again.index.load();
		expect(again.index.status().indexedFiles).toBe(90);
		expect(again.index.textFor("N/7.md", vault.listNotes().find((n) => n.path === "N/7.md")!.mtime)).toBe("Now about marmots.");
	});

	it("one unreadable file costs its own notes, is named, and is written anew with them", async () => {
		const vault = new FakeVault();
		for (let i = 0; i < 90; i++) vault.seed(`N/${i}.md`, `Note ${i} is about subject${i}.`);
		const store = new InShards();
		await setup({}, { vault, store }).index.syncAll();
		const bad = shardOf("N/7.md");
		const lost = Object.keys(JSON.parse(store.shards.get(bad)!) as object).length;
		store.unreadable = bad;
		const s = setup({}, { vault, store });
		await s.index.load();
		expect(s.index.status().indexedFiles).toBe(90 - lost);
		expect(s.index.status().lastError).toBe(`Could not load index: part ${bad} is unreadable (Unexpected end of JSON input)`);
		store.written = [];
		await s.index.flush();
		expect(store.written).toEqual([bad]);
		await s.index.syncAll();
		expect(s.server.asked.flat()).toHaveLength(lost);
		expect(s.index.status()).toMatchObject({ indexedFiles: 90, lastError: undefined });
	});

	it("an index from before the split is moved into the new files by itself, without an edit", async () => {
		vi.useFakeTimers();
		const old = setup(SMALL);
		await old.index.syncAll();
		const store = new InShards();
		store.text = old.store.text;
		const s = setup({}, { vault: old.vault, store });
		await s.index.load();
		expect(store.saves).toBe(0);
		await vi.advanceTimersByTimeAsync(5000);
		expect(Object.keys(store.notes()).sort()).toEqual(Object.keys(SMALL).sort());
		expect(JSON.parse(store.text!)).toMatchObject({ version: 2, shards: SHARDS });
	});

	it("notes saved before their size was kept have it on the disk after one sync, so a change that keeps the time is seen", async () => {
		const old = setup(SMALL, { store: new InShards() });
		await old.index.syncAll();
		const { shards } = old.store as InShards;
		for (const [i, text] of shards) shards.set(i, text.replace(/"size":\d+,/g, ""));
		expect(Object.values(old.store.notes()).some((f) => "size" in f)).toBe(false);
		const s = reopened(old);
		await s.index.load();
		await s.index.syncAll();
		await s.index.flush();
		expect(s.server.asked).toEqual([]);
		for (const n of s.vault.listNotes()) expect(s.store.notes()[n.path].size, n.path).toBe(n.size);
	});

	it("a file that cannot be read is said, and the next sync builds the index again", async () => {
		const s = setup(SMALL);
		s.store.text = '{"version":1,"mod';
		await s.index.load();
		expect(s.index.status()).toMatchObject({ indexedFiles: 0, building: false });
		expect(s.index.status().lastError).toMatch(/^Could not load index: ./);
		expect(s.heard.at(-1)).toEqual(s.index.status());
		await s.index.syncAll();
		expect(s.index.status()).toMatchObject({ indexedFiles: 3, lastError: undefined });
	});

	it("an index in many files, for a store that has only one, is not taken for an empty one", async () => {
		const s = setup(SMALL);
		s.store.text = JSON.stringify({ version: 2, model: "fake", dims: 16, shards: SHARDS });
		await s.index.load();
		expect(s.index.status().lastError).toContain("cannot read");
	});
});

describe("saving", () => {
	it.each(STORES)("a full disk is said, and what was not saved is saved the next time (%s)", async (_name, make) => {
		const s = setup(SMALL, { store: make() });
		s.store.full = "no space left on device";
		await s.index.syncAll();
		expect(s.index.status().lastError).toBe("Could not save index: no space left on device");
		expect(s.heard.at(-1)).toEqual(s.index.status());
		expect(s.store.notes()).toEqual({});
		s.store.full = null;
		await s.index.flush();
		expect(Object.keys(s.store.notes()).sort()).toEqual(Object.keys(SMALL).sort());
		const again = reopened(s);
		await again.index.load();
		expect(again.index.status().indexedFiles).toBe(3);
	});

	it.each(STORES)("a deleted and a renamed note leave the disk within seconds, with nothing else going on (%s)", async (_name, make) => {
		vi.useFakeTimers();
		const s = setup(SMALL, { store: make() });
		await s.index.syncAll();
		s.index.remove("Recipes/Bread.md");
		await vi.advanceTimersByTimeAsync(5000);
		expect(Object.keys(s.store.notes()).sort()).toEqual(["Projects/Robot.md", "Recipes/Pasta.md"]);
		s.index.rename("Recipes/Pasta.md", "Food/Pasta.md");
		await vi.advanceTimersByTimeAsync(5000);
		expect(Object.keys(s.store.notes()).sort()).toEqual(["Food/Pasta.md", "Projects/Robot.md"]);
	});

	it.each(STORES)("a rebuild after everything was excluded leaves no text of the notes on the disk (%s)", async (_name, make) => {
		const s = setup({ "Private/A.md": "the secret", "Private/B.md": "another secret", "Private/C.md": "a third secret" }, { store: make() });
		await s.index.syncAll();
		expect(Object.keys(s.store.notes())).toHaveLength(3);
		s.state.excluded.push("Private");
		await s.index.syncAll(true);
		expect(s.store.notes()).toEqual({});
		expect(s.index.status()).toMatchObject({ indexedFiles: 0, totalChunks: 0 });
	});

	it("another embedding model: every note is read by it, and the old vectors are gone from the disk", async () => {
		const s = setup(SMALL, { meaning: { "": [1, 2, 2] } });
		await s.index.syncAll();
		expect(s.store.head()).toMatchObject({ model: "fake", dims: 3 });
		s.state.model = "other";
		s.server.meaning = { "": [0, 3, 0, 4] };
		s.server.asked.length = s.server.models.length = 0;
		await s.index.syncAll();
		// (The first is the one word that shows whether it embeds at all, before the index is given up.)
		expect(s.server.asked[0]).toEqual(["note"]);
		expect(s.server.asked.slice(1).flat()).toHaveLength(5);
		expect(new Set(s.server.models)).toEqual(new Set(["other"]));
		expect(s.store.head()).toMatchObject({ model: "other", dims: 4 });
		const again = reopened(s);
		again.state.model = "other";
		await again.index.load();
		expect((await again.index.search("anything", 1))[0].score).toBeCloseTo(1, 5);
	});

	it("what a long first build has done is on the disk every minute, not only at its end", async () => {
		vi.useFakeTimers();
		const store = new InShards();
		const s = setup(Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`N/${i}.md`, `Note ${i}.`])), { store });
		const onDisk: number[] = [];
		s.server.before = () => {
			onDisk.push(Object.keys(store.notes()).length);
			// Each note takes the server 25 seconds.
			vi.setSystemTime(Date.now() + 25_000);
		};
		await s.index.syncAll();
		// Not after each note either: in a large vault that would write all day.
		expect(onDisk).toEqual([0, 0, 0, 3, 3, 3]);
		expect(Object.keys(store.notes())).toHaveLength(6);
	});

	it("while the server takes long over one note, the notes before it are saved", async () => {
		vi.useFakeTimers();
		const s = setup({ "A.md": "one", "B.md": "two" });
		let open = () => {};
		s.server.before = ([text]) => (text.includes("two") ? new Promise<void>((resolve) => (open = resolve)) : undefined);
		const sync = s.index.syncAll();
		await vi.advanceTimersByTimeAsync(5000);
		expect(Object.keys(s.store.notes())).toEqual(["A.md"]);
		open();
		await sync;
		expect(Object.keys(s.store.notes())).toEqual(["A.md", "B.md"]);
	});
});

describe("what the settings and the status line are told", () => {
	it("before anything has happened: nothing is going on", () => {
		expect(setup(SMALL).index.status()).toEqual({ enabled: true, building: false, indexedFiles: 0, totalChunks: 0, pending: 0, lastError: undefined });
	});

	it("a build: at its start what is to be done, then how far it is, at its end that it is over", async () => {
		vi.useFakeTimers();
		const s = setup(SMALL);
		s.server.before = () => vi.setSystemTime(Date.now() + 1000);
		await s.index.syncAll();
		expect(s.heard[0]).toMatchObject({ building: true, pending: 3, indexedFiles: 0 });
		expect(new Set(s.heard.map((h) => h.indexedFiles))).toEqual(new Set([0, 1, 2, 3]));
		expect(s.heard.at(-1)).toEqual({ enabled: true, building: false, indexedFiles: 3, totalChunks: 5, pending: 0, lastError: undefined });
	});

	it("a sync with nothing to do does not say that the index is being built", async () => {
		const s = setup(SMALL);
		await s.index.syncAll();
		s.heard.length = 0;
		await s.index.syncAll();
		// (The last word is what stays on the screen.)
		expect(s.heard[0].building).toBe(false);
		expect(s.heard.at(-1)!.building).toBe(false);
	});

	it("one edited note is being read: that something is going on", async () => {
		const s = setup(SMALL);
		await s.index.syncAll();
		await s.vault.modify("Recipes/Pasta.md", "# One\n\nAdd rice.\n\n# Two\n\nStir.");
		let during: IndexStatus | undefined;
		s.server.before = () => void (during = s.index.status());
		s.index.enqueue("Recipes/Pasta.md");
		await s.index.idle();
		expect(during).toMatchObject({ building: true, indexedFiles: 3 });
		expect(s.index.status()).toMatchObject({ building: false, indexedFiles: 3, totalChunks: 6 });
		// And one with fewer parts than before.
		await s.vault.modify("Projects/Robot.md", "Sold.");
		await s.index.syncAll();
		expect(s.index.status().totalChunks).toBe(4);
	});

	it("a deleted and a renamed note", async () => {
		const s = setup(SMALL);
		await s.index.syncAll();
		s.index.remove("Projects/Robot.md");
		expect(s.heard.at(-1)).toMatchObject({ indexedFiles: 2, totalChunks: 2 });
		s.index.rename("Recipes/Pasta.md", "Food/Pasta.md");
		expect(s.heard.at(-1)).toMatchObject({ indexedFiles: 2, totalChunks: 2 });
	});
});

describe("what the embedding model is sent", () => {
	it("each part with the note's name and its headings, and the name to the letter", async () => {
		const s = setup({ "Projects/Robot.md": ROBOT, "About CLAUDE.md files.md": "plain" });
		await s.index.syncAll();
		expect(s.server.asked.flat()).toEqual(["Robot > Robot\nA chess robot with a gantry.", "Robot > Wiring\nHall sensors under every square.", "Robot > Wiring › Power\nA 12 V supply feeds the steppers.", "About CLAUDE.md files\nplain"]);
	});

	it("a long note in parcels, and each part keeps its own vector", async () => {
		const axes: Meaning = Object.fromEntries(["alpha", "beta", "gamma", "delta", "omega"].map((w, i) => [w, [0, 1, 2, 3, 4].map((k) => (k === i ? 1 : 0))]));
		const s = setup({ "Long.md": Object.keys(axes).map((w) => `# On ${w}\n\ntext`).join("\n\n") }, { meaning: axes, batchSize: 2 });
		await s.index.syncAll();
		expect(s.server.asked.map((parcel) => parcel.length)).toEqual([2, 2, 1]);
		for (const w of Object.keys(axes)) expect((await s.index.search(w, 1))[0], w).toMatchObject({ heading: `On ${w}`, score: 1 });
	});
});

/** Every way to search, by one name each. */
const SEARCHES: [string, (index: SemanticIndex, query: string, limit: number) => Promise<{ path: string; score: number }[]>][] = [
	["search", (i, q, n) => i.search(q, n)],
	["searchPassages", (i, q, n) => i.searchPassages(q, n)],
	["searchPassages by meaning alone", (i, q, n) => i.searchPassages(q, n, 3, undefined, { lexical: false })],
	["searchPassages by rank", (i, q, n) => i.searchPassages(q, n, 3, undefined, { fusion: "rrf" })],
	["searchNotes", (i, q, n) => i.searchNotes(q, n)],
	["searchWords", (i, q, n) => i.searchWords(q, n)],
];

describe("every search", () => {
	it.each(SEARCHES)("%s gives as many as asked for, never one more", async (_name, search) => {
		const s = setup(Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`N/${i}.md`, `common words of note ${i}`])));
		await s.index.syncAll();
		for (const n of [1, 5, 12, 40]) expect(await search(s.index, "common words", n)).toHaveLength(Math.min(n, 12));
	});

	it.each(SEARCHES.slice(0, 5))("%s gives thirty when thirty are asked for, though no note has the words", async (_name, search) => {
		const s = setup(Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`N/${i}.md`, `text of note ${i}`])));
		await s.index.syncAll();
		expect(await search(s.index, "zeppelin", 30)).toHaveLength(30);
	});

	it.each(SEARCHES)("%s asks nothing of the server and finds nothing while the index is empty or switched off", async (_name, search) => {
		const empty = setup(SMALL);
		expect(await search(empty.index, "pasta", 5)).toEqual([]);
		expect(empty.server.asked).toEqual([]);
		expect(empty.index.ready).toBe(false);
		const s = setup(SMALL);
		await s.index.syncAll();
		expect((await search(s.index, "pasta", 5)).length).toBeGreaterThan(0);
		expect(s.index.ready).toBe(true);
		s.state.on = false;
		s.server.asked.length = 0;
		expect(await search(s.index, "pasta", 5)).toEqual([]);
		expect(await s.index.absentWords("zeppelin")).toEqual([]);
		expect(s.server.asked).toEqual([]);
		expect(s.index.ready).toBe(false);
	});

	it.each(SEARCHES)("%s goes on when a note has nothing in it", async (_name, search) => {
		const s = setup({ "Empty.md": "", "Heading.md": "# Pasta\n", ...SMALL });
		await s.index.syncAll();
		expect(s.index.status().indexedFiles).toBe(5);
		const found = paths(await search(s.index, "pasta", 10))!;
		expect(found).toContain("Recipes/Pasta.md");
		expect(found).not.toContain("Empty.md");
		expect(found).not.toContain("Heading.md");
	});

	it("the closest first, however long the vectors are, with the cosine as the score", async () => {
		// The far note comes first in the vault, and its vector is the longest.
		const meaning = { far: [1, 9, 0], middle: [5, 5, 0], near: [1, 0.1, 0], ask: [2, 0, 0] };
		const s = setup({ "Far.md": "far", "Near.md": "near", "Middle.md": "middle" }, { meaning });
		await s.index.syncAll();
		for (const [name, search] of SEARCHES.slice(0, 5)) {
			const hits = await search(s.index, "ask", 3);
			expect(paths(hits), name).toEqual(["Near.md", "Middle.md", "Far.md"]);
			for (const [i, vector] of [meaning.near, meaning.middle, meaning.far].entries()) expect(hits[i].score, name).toBeCloseTo(vector[0] / Math.hypot(...vector), 5);
		}
	});

	it("a note is found by its best part, wherever in the note that is", async () => {
		const meaning = { fair: at(0.6), best: at(0.9), poor: at(0.1), good: at(0.8), ask: at(1) };
		const s = setup({ "Note.md": ["fair", "best", "poor", "good"].map((w) => `# ${w}\n\ntext`).join("\n\n") }, { meaning });
		await s.index.syncAll();
		expect((await s.index.search("ask", 5)).map((h) => h.heading)).toEqual(["best"]);
		expect((await s.index.searchNotes("ask", 5)).map((h) => h.heading)).toEqual(["best"]);
		for (const opts of [{}, { lexical: false }] as PassageSearchOptions[]) {
			expect((await s.index.searchPassages("ask", 5, 1, undefined, opts)).map((p) => p.heading)).toEqual(["best"]);
			expect((await s.index.searchPassages("ask", 5, 3, undefined, opts)).map((p) => p.heading)).toEqual(["best", "good", "fair"]);
			expect((await s.index.searchPassages("ask", 5, 4, undefined, opts)).map((p) => p.heading)).toEqual(["best", "good", "fair", "poor"]);
		}
	});

	it("a note deleted while the first search is going through a large vault is not in the answer", async () => {
		vi.useFakeTimers();
		const s = setup(Object.fromEntries(Array.from({ length: 450 }, (_, i) => [`N/${i}.md`, `note number ${i}`])), { meaning: { "number 7\n": at(0), "number 77": at(1), "number 78": at(0.9), ask: at(1) } });
		await s.index.syncAll();
		let found: { path: string }[] | undefined;
		const search = s.index.searchPassages("ask", 2).then((hits) => (found = hits));
		await settled();
		// It pauses on the way, so that the window does not stand still.
		expect(found).toBeUndefined();
		s.index.remove("N/77.md");
		await vi.runAllTimersAsync();
		await search;
		expect(paths(found!)).toContain("N/78.md");
		expect(paths(found!)).not.toContain("N/77.md");
	});
});

describe("how meaning and words are weighed", () => {
	/** A is closest in meaning, B half as close with words of the question, C and the rest are far. */
	const vault = (b: string) => ({ "C.md": "far text", ...Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`Rest/${i}.md`, `far text ${i}`])), "B.md": `mid ${b}`, "A.md": "near text" });
	const meaning = { near: at(0.9), mid: at(0.8), far: at(0.7), zirconium: at(1) };

	it.each([
		["the closest in meaning stays before one with one of two words", "zirconium", {}, "A.md"],
		["one with every word is put first", "vanadium, then zirconium", {}, "B.md"],
		["unless that is switched off", "vanadium, then zirconium", { coverBonus: 0 }, "A.md"],
		["words can be given a larger say", "zirconium", { lexWeight: 0.6 }, "B.md"],
		["or none", "zirconium", { lexWeight: 0 }, "A.md"],
		["by rank: one that is in both lists before one that is first in one", "zirconium", { fusion: "rrf" }, "B.md"],
		["by rank, words can be given next to no say", "zirconium", { fusion: "rrf", lexWeight: 0.001 }, "A.md"],
		["by meaning alone: words count for nothing", "vanadium, then zirconium", { lexical: false }, "A.md"],
	] as [string, string, PassageSearchOptions, string][])("%s", async (_name, b, opts, first) => {
		const s = setup(vault(b), { meaning });
		await s.index.syncAll();
		const hits = await s.index.searchPassages("zirconium vanadium", 3, 3, undefined, opts);
		expect(hits[0].path).toBe(first);
		expect(paths(hits)!.slice(0, 2).sort()).toEqual(["A.md", "B.md"]);
		// How many of the words a passage has is only known when words were looked for.
		const words = opts.lexical === false ? undefined : { matched: b.includes("vanadium") ? 2 : 1, terms: 2 };
		expect(hits.find((h) => h.path === "B.md")!.words).toEqual(words);
	});

	it("a passage that has the question's own phrase comes before one that has its words more often", async () => {
		const s = setup({ "Scattered.md": "Voltage of the supply. Drop the supply; voltage. Drop it.", "Phrase.md": "What was measured on that day in the workshop at the far end was a supply\nvoltage drop, and more than was thought." }, { meaning: { "": at(1) } });
		await s.index.syncAll();
		expect(paths(await s.index.searchPassages("supply voltage drop", 2))).toEqual(["Phrase.md", "Scattered.md"]);
		// The same words in another order are no phrase of either.
		expect(paths(await s.index.searchPassages("drop voltage supply", 2))).toEqual(["Scattered.md", "Phrase.md"]);
	});
});

describe("a question that names a day", () => {
	const now = new Date(2026, 10, 17, 12);
	/** Notes of that day that are far from the question, and undated ones that are close to it. */
	const vault = (dated: Record<string, string>) => ({ ...dated, ...Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`Other/${i}.md`, `near text ${i}`])) });
	const meaning = { near: at(0.9), far: at(0.1), good: at(0.5), September: at(1), days: at(1) };

	it.each([1, 2, 3, 6, 8])("of %i places, at least half are for notes of that day, and the best others keep one", async (limit) => {
		const s = setup(vault(Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`Club/2026-09-10 ${"abcdefghi"[i]}.md`, "far text"]))), { meaning, now });
		await s.index.syncAll();
		const dated = (await s.index.searchPassages("September 10", limit)).map((p) => p.path.startsWith("Club/"));
		expect(dated).toHaveLength(limit);
		expect(dated[0]).toBe(true);
		expect(dated.filter(Boolean).length).toBeGreaterThanOrEqual(limit / 2);
		if (limit > 1) expect(dated).toContain(false);
	});

	it("a long note of that day does not use up the places of another one", async () => {
		const s = setup(vault({ "Daily/2026-09-10.md": [1, 2, 3, 4, 5].map((n) => `# Part ${n}\n\nfar`).join("\n\n"), "Club/2026-09-10 minutes.md": "far and a good deal longer than the others, so it comes after them by its words" }), { meaning, now });
		await s.index.syncAll();
		expect(paths(await s.index.searchPassages("September 10", 4, 1))!.slice(0, 2).sort()).toEqual(["Club/2026-09-10 minutes.md", "Daily/2026-09-10.md"]);
	});

	it("one of several days is enough", async () => {
		const s = setup(vault({ "Daily/2026-11-16.md": "far text" }), { meaning, now });
		await s.index.syncAll();
		expect((await s.index.searchPassages("the last 3 days", 2))[0].path).toBe("Daily/2026-11-16.md");
		// Asked not to look for days, it goes by meaning and words like any question.
		expect(paths(await s.index.searchPassages("the last 3 days", 2, 3, undefined, { dates: false }))).not.toContain("Daily/2026-11-16.md");
		expect((await s.index.searchPassages("the last 3 days", 2, 3, undefined, { dates: true }))[0].path).toBe("Daily/2026-11-16.md");
	});

	it("of two parts of that day with the same words, the one closer in meaning comes first", async () => {
		const s = setup(vault({ "Daily/2026-09-10.md": "# One\n\nfar text\n\n# Two\n\ngood text" }), { meaning, now });
		await s.index.syncAll();
		expect((await s.index.searchPassages("September 10", 4)).slice(0, 2).map((p) => p.heading)).toEqual(["Two", "One"]);
	});
});

describe("vectors that say nothing", () => {
	it("a cosine with nothing is 0, not no number, and a longer vector is compared as far as both go", () => {
		const v = (...n: number[]) => new Float32Array(n);
		expect(cosine(v(0, 0), v(1, 2))).toBe(0);
		expect(cosine(v(1, 2), v(0, 0))).toBe(0);
		expect(cosine(v(), v())).toBe(0);
		expect(cosine(v(1, 0), v(1, 0, 5))).toBeCloseTo(1);
		expect(cosine(v(1, 0, 5), v(1, 0))).toBeCloseTo(1);
	});

	it("a text the server gives only zeros for scores 0 and stands behind the others", async () => {
		const s = setup({ "Zero.md": "blank", "Near.md": "near", "Far.md": "far" }, { meaning: { blank: [0, 0, 0], near: at(0.9), far: at(0.2), ask: at(1) } });
		await s.index.syncAll();
		expect((await s.index.search("ask", 3)).map((h) => [h.path, Math.round(h.score * 100)])).toEqual([["Near.md", 90], ["Far.md", 20], ["Zero.md", 0]]);
		expect(paths(await s.index.nearNotes("Near.md", 5))).toEqual(["Far.md"]);
		for (const v of s.index.noteVectors().values()) expect(Array.from(v).some(Number.isNaN)).toBe(false);
	});

	it("a model replaced by one with longer vectors under the same name: every score is a number, and only notes of one kind are called close", async () => {
		const s = setup({ "A.md": "one", "B.md": "one too", "C.md": "two" }, { meaning: { one: at(1), two: at(0.5) } });
		await s.index.syncAll();
		s.server.meaning = { "": [1, 0, 0, 1] };
		await s.vault.modify("C.md", "two, edited");
		await s.index.syncAll();
		for (const [name, search] of SEARCHES.slice(0, 5)) for (const h of await search(s.index, "one", 5)) expect(h.score, name).toBeGreaterThan(0);
		expect(paths(await s.index.nearNotes("A.md", 5))).toEqual(["B.md"]);
		expect(await s.index.nearNotes("C.md", 5)).toEqual([]);
	});
});

describe("the notes closest to one", () => {
	const meaning = { fair: at(0.6), best: at(0.95), poor: at(0.2), own: at(1), other: at(0.7) };
	const parts = (...words: string[]) => words.map((w) => `# On ${w}\n\ntext`).join("\n\n");

	it("are scored as whole notes and shown with their closest part", async () => {
		const s = setup({ "Empty.md": "", "Own.md": "own", "Many.md": parts("fair", "best", "poor"), "One.md": parts("other"), "Best last.md": parts("poor", "poor", "best") }, { meaning });
		await s.index.syncAll();
		const near = (await s.index.nearNotes("Own.md", 9))!;
		expect(near.map((n) => [n.path, n.heading, n.text])).toEqual([["One.md", "On other", "text"], ["Many.md", "On best", "text"], ["Best last.md", "On best", "text"]].sort((a, b) => near.findIndex((n) => n.path === a[0]) - near.findIndex((n) => n.path === b[0])));
		const vectors = s.index.noteVectors();
		expect([...vectors.keys()].sort()).toEqual(["Best last.md", "Many.md", "One.md", "Own.md"]);
		for (const n of near) expect(n.score, n.path).toBeCloseTo(cosine(vectors.get("Own.md")!, vectors.get(n.path)!), 5);
		expect(near.map((n) => n.score)).toEqual(near.map((n) => n.score).sort((a, b) => b - a));
		expect(await s.index.nearNotes("Own.md", 2)).toEqual(near.slice(0, 2));
		expect(await s.index.nearNotes("Empty.md", 9)).toBeNull();
	});

	it("in a large vault are looked for with a pause, so that the window does not stand still, and all are looked at", async () => {
		vi.useFakeTimers();
		const s = setup({ "Own.md": "own", ...Object.fromEntries(Array.from({ length: 2100 }, (_, i) => [`N/${i}.md`, i === 2099 ? "best" : "poor"])) }, { meaning });
		await s.index.syncAll();
		let near: { path: string }[] | null | undefined;
		void s.index.nearNotes("Own.md", 1).then((n) => (near = n));
		await settled();
		expect(near).toBeUndefined();
		await vi.runAllTimersAsync();
		expect(paths(near!)).toEqual(["N/2099.md"]);
	});
});

describe("a note in an excluded folder", () => {
	it("is not sent to the embedding model when it is edited, or moved there", async () => {
		const s = setup({ ...SMALL, "Private/Diary.md": "the secret" });
		s.state.excluded.push("Private");
		await s.index.syncAll();
		s.index.touch("Private/Diary.md");
		s.index.enqueue("Private/Diary.md");
		await s.vault.modify("Recipes/Pasta.md", "the second secret");
		await s.vault.rename("Recipes/Pasta.md", "Private/Pasta.md");
		s.index.rename("Recipes/Pasta.md", "Private/Pasta.md");
		s.index.enqueue("Private/Pasta.md");
		await s.index.idle();
		await s.index.flush();
		expect(s.server.asked.flat().join()).not.toContain("secret");
		expect(Object.keys(s.store.notes()).sort()).toEqual(["Projects/Robot.md", "Recipes/Bread.md"]);
		expect(s.index.unreadCount).toBe(0);
	});

	it("that was waiting to be read when its folder was excluded, or was deleted unseen, is waited for no longer", async () => {
		const s = setup(SMALL);
		await s.index.syncAll();
		s.vault.seed("Private/New.md", "the secret");
		s.index.touch("Private/New.md");
		s.vault.seed("Gone.md", "soon gone");
		s.index.touch("Gone.md");
		await s.vault.trash("Gone.md");
		expect(s.index.unreadCount).toBe(2);
		s.state.excluded.push("Private");
		await s.index.syncAll();
		expect(s.index.unreadCount).toBe(0);
		expect(s.index.whole).toBe(true);
	});
});

describe("with the search by meaning switched off", () => {
	const events: [string, (s: ReturnType<typeof setup>) => unknown][] = [
		["edited", (s) => s.index.touch("Recipes/Pasta.md")],
		["read after the pause", (s) => s.index.enqueue("Recipes/Pasta.md")],
		["renamed before it was read", (s) => s.index.rename("New.md", "Newer.md")],
	];
	it.each(events)("a note that is %s is not embedded, and the index claims nothing until it was compared again", async (_name, happens) => {
		const s = setup(SMALL);
		await s.index.syncAll();
		await s.index.searchPassages("pasta", 1);
		expect(await s.index.absentWords("zeppelin")).toEqual(["zeppelin"]);
		s.state.on = false;
		s.server.asked.length = 0;
		await s.vault.modify("Recipes/Pasta.md", "Pasta on the zeppelin.");
		happens(s);
		await s.index.syncAll();
		await s.index.idle();
		expect(s.server.asked).toEqual([]);
		s.state.on = true;
		expect(s.index.whole).toBe(false);
		expect(await s.index.absentWords("zeppelin")).toEqual([]);
		expect(await s.index.absentWords("marmots")).toEqual([]);
		await s.index.syncAll();
		expect(s.index.whole).toBe(true);
		expect((await s.index.searchPassages("zeppelin", 1))[0].path).toBe("Recipes/Pasta.md");
		expect(await s.index.absentWords("zeppelin and marmots")).toEqual(["marmots"]);
	});
});

describe("stopped", () => {
	/** The server answers nothing until the request is cancelled, as `fetch` does it. */
	const hangs = (_inputs: string[], signal?: AbortSignal) => new Promise((_, reject) => signal?.addEventListener("abort", () => reject(new DOMException("The operation was aborted.", "AbortError"))));

	it("with nothing going on, stopping does nothing (the plugin does it whenever it is unloaded)", async () => {
		const s = setup(SMALL);
		expect(() => s.index.cancel()).not.toThrow();
		await s.index.syncAll();
		expect(() => s.index.cancel()).not.toThrow();
		expect(s.index.status()).toMatchObject({ indexedFiles: 3, lastError: undefined });
	});

	it("by the user, it is no error, and the notes not yet read wait", async () => {
		const s = setup(SMALL);
		s.server.before = hangs;
		const sync = s.index.syncAll();
		await settled();
		s.index.cancel();
		await sync;
		expect(s.index.status()).toMatchObject({ building: false, indexedFiles: 0, pending: 2, lastError: undefined });
		// One of them is deleted: one less waits.
		s.index.remove("Recipes/Bread.md");
		expect(s.index.status().pending).toBe(1);
	});

	it.each([
		["goes on when the user asks again at once, before the old pass has ended", true, 3],
		["does not go on when it was switched off meanwhile", false, 0],
	])("%s", async (_name, on, indexed) => {
		const s = setup(SMALL);
		s.server.before = hangs;
		const first = s.index.syncAll();
		await settled();
		s.server.before = undefined;
		s.index.cancel();
		const second = s.index.syncAll();
		s.state.on = on;
		s.server.asked.length = 0;
		await Promise.all([first, second]);
		await s.index.idle();
		expect(s.index.status().indexedFiles).toBe(indexed);
		expect(s.server.asked.length > 0).toBe(on);
	});
});

describe("a note that cannot be read", () => {
	it("is said, and keeps its earlier text until it can be read again", async () => {
		const s = setup(SMALL);
		await s.index.syncAll();
		await s.vault.modify("Recipes/Pasta.md", "Now with rice.");
		s.index.touch("Recipes/Pasta.md");
		const read = s.vault.read.bind(s.vault);
		s.vault.read = async (path) => {
			if (path === "Recipes/Pasta.md") throw new Error("EBUSY: file is locked");
			return read(path);
		};
		s.index.enqueue("Recipes/Pasta.md");
		await s.index.idle();
		// Named beside the index, which is in order: one such note is no error of the index.
		expect(s.index.status()).toMatchObject({ indexedFiles: 3, lastError: undefined, leftOut: [{ path: "Recipes/Pasta.md", reason: "EBUSY: file is locked" }] });
		expect(s.index.unreadCount).toBe(1);
		expect((await s.index.searchPassages("boil pasta", 1))[0].text).toContain("Boil water");
		s.vault.read = read;
		await s.index.syncAll();
		expect(s.index.status()).not.toHaveProperty("leftOut");
		expect((await s.index.searchPassages("rice", 1))[0].text).toBe("Now with rice.");
	});

	it("because it was deleted at that moment: its earlier text goes too, and that is no error", async () => {
		const s = setup(SMALL);
		await s.index.syncAll();
		await s.vault.modify("Recipes/Pasta.md", "Now with rice.");
		const read = s.vault.read.bind(s.vault);
		s.vault.read = async (path) => {
			if (path === "Recipes/Pasta.md") await s.vault.trash(path);
			return read(path);
		};
		s.index.enqueue("Recipes/Pasta.md");
		await s.index.idle();
		expect(s.index.status()).toMatchObject({ indexedFiles: 2, lastError: undefined });
		expect(s.index.unreadCount).toBe(0);
	});
});

describe("no note has this word", () => {
	/** An index that has read the notes and has been searched once, so that it knows their words. */
	const searched = async () => {
		const s = setup(SMALL);
		await s.index.syncAll();
		await s.index.searchPassages("pasta", 1);
		expect(await s.index.absentWords("marmots")).toEqual(["marmots"]);
		return s;
	};

	it("is not said while a note that was only queued waits to be read", async () => {
		const s = await searched();
		s.vault.seed("New.md", "All about marmots.");
		s.server.down = "connection refused";
		s.index.enqueue("New.md");
		await s.index.idle();
		expect(s.index.unreadCount).toBe(1);
		expect(await s.index.absentWords("marmots")).toEqual([]);
	});

	it("is said when the only unread note is gone, though nobody told the index", async () => {
		const s = await searched();
		s.vault.seed("New.md", "All about marmots.");
		s.index.touch("New.md");
		await s.vault.trash("New.md");
		expect(await s.index.absentWords("marmots")).toEqual(["marmots"]);
	});

	it("is not said when an unread note cannot be read, and that is no error of the question", async () => {
		const s = await searched();
		s.vault.seed("New.md", "All about marmots.");
		s.index.touch("New.md");
		s.vault.read = async () => Promise.reject(new Error("EBUSY: file is locked"));
		expect(await s.index.absentWords("marmots")).toEqual([]);
	});

	it("is not said when another note was changed while the unread ones were being looked through", async () => {
		const s = await searched();
		s.vault.seed("New.md", "Nothing of note.");
		s.index.touch("New.md");
		const read = s.vault.read.bind(s.vault);
		s.vault.read = async (path) => {
			const text = await read(path);
			s.vault.seed("Newer.md", "All about marmots.");
			s.index.touch("Newer.md");
			return text;
		};
		expect(await s.index.absentWords("marmots")).toEqual([]);
	});
});

describe("whether the index stands for the whole vault", () => {
	const large = () => setup(Object.fromEntries(Array.from({ length: WHOLE_SHARE * 2 }, (_, i) => [`N/${i}.md`, `Note ${i}.`])));

	it("it does with an edited note it could not read again: the earlier text is there", async () => {
		const s = setup(SMALL);
		await s.index.syncAll();
		await s.vault.modify("Recipes/Pasta.md", "Now with rice.");
		s.index.touch("Recipes/Pasta.md");
		s.server.down = "connection refused";
		await s.index.syncAll();
		expect(s.index.status()).toMatchObject({ indexedFiles: 3, lastError: "connection refused" });
		expect(s.index.whole).toBe(true);
	});

	it("one new note in a large vault that could not be read yet does not send every search back to words alone", async () => {
		const s = large();
		await s.index.syncAll();
		s.server.down = "connection refused";
		s.vault.seed("N/New.md", "A new note.");
		s.index.touch("N/New.md");
		s.index.enqueue("N/New.md");
		await s.index.idle();
		expect(s.index.whole).toBe(true);
	});

	it("it does not when a comparison found a note it could not read, until it has", async () => {
		const s = large();
		await s.index.syncAll();
		s.server.down = "connection refused";
		s.vault.seed("N/New.md", "A new note.");
		await s.index.syncAll();
		expect(s.index.whole).toBe(false);
		s.server.down = null;
		await s.index.syncAll();
		expect(s.index.whole).toBe(true);
	});
});

describe("begun again", () => {
	// 401: more than are taken without a pause.
	it.each([3, 401])("a vault of %i notes: its words are found after a rebuild too, though they were searched before it", async (count) => {
		const s = setup(Object.fromEntries(Array.from({ length: count }, (_, i) => [`N${i}.md`, i === 1 ? "The A3144 sensor." : `Note ${i}.`])));
		await s.index.syncAll();
		const found = async () => [paths(await s.index.searchWords("A3144", 5)), (await s.index.searchPassages("A3144", 1))[0]?.words?.matched, await s.index.absentWords("zeppelin")];
		const before = await found();
		expect(before).toEqual([["N1.md"], 1, ["zeppelin"]]);
		await s.index.syncAll(true);
		expect(await found()).toEqual(before);
		s.state.model = "other";
		await s.index.syncAll();
		expect(await found()).toEqual(before);
	});

	it("while the words of a large vault are being read for the first search: what is gone since is not found", async () => {
		const s = setup(Object.fromEntries(Array.from({ length: 900 }, (_, i) => [`N${i}.md`, `Gantry ${i}.`])));
		await s.index.syncAll();
		const first = s.index.searchWords("gantry", 2000);
		await settled();
		for (let i = 0; i < 899; i++) await s.vault.trash(`N${i}.md`);
		const again = s.index.syncAll(true);
		await Promise.all([first, again]);
		expect(paths(await s.index.searchWords("gantry", 2000))).toEqual(["N899.md"]);
	});

	it.each([
		["another model and a sync", (s: ReturnType<typeof setup>) => ((s.state.model = "other"), s.index.syncAll())],
		["another model and a rebuild", (s: ReturnType<typeof setup>) => ((s.state.model = "other"), s.index.syncAll(true))],
	])("in the middle of a pass (%s): the note in hand is read by the new model as well", async (_name, happens) => {
		const s = setup({ "A.md": "one", "B.md": "two" });
		const sizes = { fake: 2, other: 3 } as Record<string, number>;
		let release = () => {};
		const held = new Promise<void>((r) => (release = r));
		s.server.before = () => (s.server.asked.length === 1 ? held : undefined);
		s.server.meaning = {};
		Object.defineProperty(s.server, "meaning", { get: () => ({ "": Array.from({ length: sizes[s.server.models.at(-1)!] }, () => 1) }) });
		const first = s.index.syncAll();
		await settled();
		const second = happens(s);
		// (Its answer comes in the first model's size.)
		s.server.models.push("fake");
		release();
		await Promise.all([first, second]);
		await s.index.idle();
		expect(s.server.models.filter((m) => m === "other").length).toBeGreaterThan(1);
		expect(s.store.head()).toMatchObject({ model: "other", dims: 3 });
		const lengths = Object.values(s.store.notes()).map((f) => f.chunks[0].vec.length);
		expect(new Set(lengths).size).toBe(1);
	});

	it("another model that is only set: nothing is compared with it, nothing of it is stored, and the old index comes back with the old model", async () => {
		const s = setup(SMALL);
		await s.index.syncAll();
		const before = await s.index.searchPassages("flour", 3);
		s.state.model = "oth";
		expect([s.index.outdated, s.index.ready, s.index.whole]).toEqual([true, false, false]);
		expect(await s.index.searchPassages("flour", 3)).toEqual([]);
		s.server.asked.length = 0;
		await s.vault.modify("Recipes/Pasta.md", "Boil the pasta.");
		s.index.touch("Recipes/Pasta.md");
		s.index.enqueue("Recipes/Pasta.md");
		await s.index.idle();
		expect(s.server.asked).toEqual([]);
		s.state.model = "fake";
		expect([s.index.outdated, s.index.ready]).toEqual([false, true]);
		expect(await s.index.searchPassages("flour", 3)).toEqual(before);
		s.server.asked.length = 0;
		await s.index.syncAll();
		expect(s.server.asked).toEqual([["Pasta\nBoil the pasta."]]);
	});
});

describe("the note that is being read", () => {
	it("when its folder is excluded meanwhile: its text reaches neither the index nor the disk", async () => {
		const s = setup({ "Private/New.md": "a secret", "B.md": "two" });
		let release = () => {};
		s.server.before = () => new Promise<void>((r) => (release = r));
		const pass = s.index.syncAll();
		await settled();
		s.state.excluded = ["Private"];
		s.index.scopeChanged();
		const sync = s.index.syncAll();
		s.server.before = undefined;
		release();
		await Promise.all([pass, sync]);
		await s.index.flush();
		expect(s.index.status().indexedFiles).toBe(1);
		expect(s.store.text).not.toContain("secret");
		// Without a sync yet (a folder being typed) it is the same.
		const t = setup({ "Private/New.md": "a secret" });
		t.server.before = () => void (t.state.excluded = ["Private"]);
		await t.index.syncAll();
		await t.index.flush();
		expect(t.store.text ?? "").not.toContain("secret");
	});
});

describe("what went wrong is said until it is over", () => {
	it("a disk that was full: until the next save works", async () => {
		const s = setup({ "A.md": "one" });
		(s.store as OneFile).full = "no space";
		await s.index.syncAll();
		expect(s.index.status().lastError).toBe("Could not save index: no space");
		(s.store as OneFile).full = null;
		await s.index.flush();
		expect(s.index.status().lastError).toBeUndefined();
	});

	it("a server that was down: until everything is read, or what could not be read is gone", async () => {
		const s = setup({ "A.md": "one", "C.md": "three" });
		s.server.down = "connection refused";
		await s.index.syncAll();
		expect(s.index.status().lastError).toBe("connection refused");
		s.server.down = null;
		for (const path of ["A.md", "C.md"]) {
			await s.vault.trash(path);
			s.index.remove(path);
		}
		await s.index.syncAll();
		expect(s.index.status().lastError).toBeUndefined();
	});
});

describe("a renamed note", () => {
	it("is found by its new name, for which it is embedded again, once", async () => {
		const s = setup({ "Pasta.md": "# One\n\nWater.\n\n# Two\n\nSalt." });
		await s.index.syncAll();
		s.server.asked.length = 0;
		await s.vault.rename("Pasta.md", "Zirconium.md");
		s.index.rename("Pasta.md", "Zirconium.md");
		// Until then it is still there.
		expect(paths(await s.index.search("water", 3))).toEqual(["Zirconium.md"]);
		await s.index.idle();
		expect(s.server.asked.flat().filter((x) => x !== "water").sort()).toEqual(["Zirconium > One\nWater.", "Zirconium > Two\nSalt."]);
		s.server.asked.length = 0;
		await s.index.syncAll();
		expect(s.server.asked).toEqual([]);
	});

	it("moved to another folder keeps its name and its vectors", async () => {
		const s = setup({ "Pasta.md": "Water." });
		await s.index.syncAll();
		s.server.asked.length = 0;
		await s.vault.rename("Pasta.md", "Food/Pasta.md");
		s.index.rename("Pasta.md", "Food/Pasta.md");
		await s.index.syncAll();
		expect(s.server.asked).toEqual([]);
		expect(paths(await s.index.search("water", 3))).toEqual(["Food/Pasta.md"]);
	});

	it("while the server is down is embedded after the next start", async () => {
		const s = setup({ "Pasta.md": "Water." });
		await s.index.syncAll();
		s.server.down = "connection refused";
		await s.vault.rename("Pasta.md", "Zirconium.md");
		s.index.rename("Pasta.md", "Zirconium.md");
		await s.index.idle();
		await s.index.flush();
		const again = reopened(s);
		await again.index.load();
		await again.index.syncAll();
		expect(again.server.asked).toEqual([["Zirconium\nWater."]]);
		// Renamed back before it was read again: there is nothing to do.
		const t = setup({ "Pasta.md": "Water." });
		await t.index.syncAll();
		t.server.down = "connection refused";
		for (const [from, to] of [["Pasta.md", "Other.md"], ["Other.md", "Pasta.md"]]) {
			await t.vault.rename(from, to);
			t.index.rename(from, to);
			await t.index.idle();
		}
		t.server.down = null;
		t.server.asked.length = 0;
		await t.index.syncAll();
		expect(t.server.asked).toEqual([]);
	});
});

describe("whatever happened before", () => {
	const NAMES = ["A.md", "B.md", "Projects/A.md", "Projects/Motor.md", "Daily/2026-09-10.md", "Private/Diary.md", "Private/Motor.md", "Größe.md", "Empty.md", "Notes.md"];
	const WORDS = ["gantry", "motor", "supply", "brownout", "zirconium", "lentils", "2026-09-10", "Größe", "the", "sensors"];
	const text = (r: Random) => (r.chance(8) ? "" : r.many(1, 4, () => `${r.pick(["# ", "## ", ""])}${r.pick(WORDS)}\n\n${r.many(0, 6, () => r.pick(WORDS)).join(" ")}`).join("\n\n"));

	const LIKE_THE_PLUGIN = { hides: true };

	/** Everything the index answers, in an order of its own. */
	async function answers(index: SemanticIndex, vault: FakeVault) {
		const found: string[] = [];
		for (const query of ["gantry motor", "supply brownout", "September 10, 2026"]) for (const p of await index.searchPassages(query, 200, 50)) found.push(`${query} | ${p.path} | ${p.crumb} | ${p.text} | ${p.words?.matched ?? 0} | ${p.score.toFixed(4)}`);
		const { indexedFiles, totalChunks, pending, building } = index.status();
		return {
			found: found.sort(),
			status: { indexedFiles, totalChunks, pending, building },
			texts: vault.listNotes().map((n) => [n.path, index.textFor(n.path, n.mtime, n.size)]).sort(),
			absent: await index.absentWords(`${WORDS.join(" ")} marmots`),
			whole: [index.whole, index.unreadCount],
		};
	}

	it.each(STORES)("edits, renames, deletions, stops, rebuilds, other models, a server that is down, restarts: the next sync leaves what a new index of the same notes has (%s)", (_name, make) =>
		each(40, async (r) => {
			let s = setup(Object.fromEntries(r.many(0, 6, () => [r.pick(NAMES), text(r)])), { store: make(), ...LIKE_THE_PLUGIN });
			/** Notes held by another program. */
			const locked = new Set<string>();
			const read = s.vault.read.bind(s.vault);
			s.vault.read = async (path) => (locked.has(path) ? Promise.reject(new Error("EBUSY: file is locked")) : read(path));
			const restart = async () => {
				await s.index.idle();
				await s.index.flush();
				const { excluded, model } = s.state;
				const { refuses } = s.server;
				s = reopened(s, LIKE_THE_PLUGIN);
				Object.assign(s.state, { excluded, model });
				s.server.refuses = refuses;
				await s.index.load();
				if (r.chance(2)) await s.index.syncAll();
			};
			const step = async () => {
				const note = r.pick(NAMES);
				const there = s.vault.exists(note);
				switch (r.below(15)) {
					case 0:
					case 1:
					case 2:
					case 3:
						// As the plugin does it: known at once, read after the pause, unless Obsidian is closed first.
						if (there) await s.vault.modify(note, text(r));
						else await s.vault.create(note, text(r));
						s.index.touch(note);
						return r.chance(4) ? restart() : s.index.enqueue(note);
					case 4:
						if (!there) return;
						await s.vault.trash(note);
						return s.index.remove(note);
					case 5:
					case 6: {
						const to = r.pick(NAMES);
						if (!there || s.vault.exists(to)) return;
						await s.vault.rename(note, to);
						return s.index.rename(note, to);
					}
					case 7:
						s.state.excluded = s.state.excluded.length ? [] : ["Private"];
						return s.index.scopeChanged();
					case 8:
						s.server.down = s.server.down ? null : "connection refused";
						return;
					case 9:
						return r.chance(2) ? s.index.cancel() : void s.index.syncAll(r.chance(4));
					case 10:
						// Set, and not always followed by a sync: a name half typed.
						s.state.model = s.state.model === "fake" ? "other" : "fake";
						return r.chance(2) ? undefined : void s.index.syncAll();
					case 11:
						return void s.index.searchPassages("gantry", 3).catch(() => []);
					case 12:
						s.server.refuses = s.server.refuses ? null : r.pick(WORDS);
						return;
					case 13:
						return void (locked.delete(note) || locked.add(note));
					default:
						return restart();
				}
			};
			for (let i = r.below(25); i >= 0; i--) await step();
			s.server.down = null;
			await s.index.idle();
			await s.index.syncAll();
			// Exactly the notes that are not to be had are named, and the disk says the same.
			const left = (s.index.status().leftOut ?? []).map((n) => n.path);
			for (const n of s.vault.listNotes()) {
				if (s.state.excluded.some((e) => n.path.startsWith(`${e}/`))) expect(left, n.path).not.toContain(n.path);
				else if (!left.includes(n.path)) expect(s.index.textFor(n.path, n.mtime, n.size), n.path).toBeDefined();
				else expect(locked.has(n.path) || (s.server.refuses !== null && `${n.path}\n${await read(n.path)}`.includes(s.server.refuses)), n.path).toBe(true);
			}
			expect([s.index.status().pending, s.index.status().lastError, s.index.unreadCount]).toEqual([0, undefined, left.length]);
			await s.index.flush();
			for (const [path, f] of Object.entries(s.store.notes())) if (f.leftOut !== undefined) expect([left.includes(path), f.chunks]).toEqual([true, []]);
			// All of them can be had again.
			locked.clear();
			s.server.refuses = null;
			await s.index.syncAll();
			const fresh = setup({}, { vault: s.vault, ...LIKE_THE_PLUGIN });
			Object.assign(fresh.state, { excluded: s.state.excluded, model: s.state.model });
			await fresh.index.syncAll();
			const expected = await answers(fresh.index, s.vault);
			expect(expected.status).toMatchObject({ pending: 0, building: false });
			expect(await answers(s.index, s.vault)).toEqual(expected);
			// And the same from the disk.
			await s.index.flush();
			const again = reopened(s, LIKE_THE_PLUGIN);
			Object.assign(again.state, { excluded: s.state.excluded, model: s.state.model });
			await again.index.load();
			await again.index.syncAll();
			expect(again.server.asked).toEqual([]);
			expect(await answers(again.index, s.vault)).toEqual(expected);
		}),
	);
});
