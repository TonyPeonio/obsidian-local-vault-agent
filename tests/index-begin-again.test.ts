import { describe, expect, it } from "vitest";
import { SemanticIndex, shardOf, type IndexData, type IndexManifest, type IndexStore, type StoredFile } from "../src/index";
import { OllamaError, type OllamaClient } from "../src/ollama";
import { FakeVault } from "./fakes";

/**
 * A rebuild, and another embedding model, begin the index again. That is hours of work on a large
 * vault without a graphics card, so a good index is not given up, in memory or on the disk, before the
 * server has shown that it can make another, and the one on the disk serves again when its model does.
 */

/** The index's files, kept as the text a disk has. */
class Disk implements IndexStore {
	head: string | null = null;
	shards = new Map<number, string>();
	/** Runs before each part is written. */
	before: ((i: number) => unknown) | undefined;
	async load() {
		return this.head === null ? null : (JSON.parse(this.head) as IndexData | IndexManifest);
	}
	async save() {
		throw new Error("the parts are written, never one file");
	}
	async loadShard(i: number) {
		const text = this.shards.get(i);
		return text === undefined ? null : (JSON.parse(text) as Record<string, StoredFile>);
	}
	async saveShard(i: number, files: Record<string, StoredFile>) {
		await this.before?.(i);
		this.shards.set(i, JSON.stringify(files));
	}
	async saveManifest(m: IndexManifest) {
		this.head = JSON.stringify(m);
	}
	/** All that is on it, to compare. */
	get text(): string {
		return JSON.stringify([this.head, Array.from(this.shards).sort((a, b) => a[0] - b[0])]);
	}
	get files(): Record<string, StoredFile> {
		return Object.assign({}, ...Array.from(this.shards.values(), (s) => JSON.parse(s) as Record<string, StoredFile>)) as Record<string, StoredFile>;
	}
	get model(): string {
		return (JSON.parse(this.head!) as IndexManifest).model;
	}
}

const N = 60;
const name = (i: number) => `N/${String(i).padStart(3, "0")}.md`;
const DOWN = new OllamaError("Cannot reach Ollama at http://localhost:11434. Is it running? (fetch failed)");
const MISSING = new OllamaError('model "god" not found, try pulling it first', 404);
/** The vectors of each model point another way, so that one can tell on the disk whose they are. */
const DIRECTION: Record<string, number[]> = { good: [1, 0, 0], other: [0, 1, 0], third: [0, 0, 1] };

function start(vault: FakeVault, disk: Disk, model: string) {
	const state = { model, on: true, excluded: "-" };
	const server = {
		/** What was asked for, with the model it was asked of. */
		asked: [] as [string, string][],
		/** The error an answer is; null for vectors. */
		says: (() => null) as (model: string, inputs: string[]) => unknown,
	};
	const client = {
		embed: async (asked: string, inputs: string[], signal?: AbortSignal) => {
			for (const x of inputs) server.asked.push([asked, x]);
			const no = await server.says(asked, inputs);
			signal?.throwIfAborted();
			if (no) throw no;
			return inputs.map(() => DIRECTION[asked.replace(/:latest$/i, "").toLowerCase()] ?? [1, 1, 1]);
		},
	} as unknown as OllamaClient;
	const index = new SemanticIndex(client, vault, disk, { getModel: () => state.model, isEnabled: () => state.on, shouldIndex: (p) => !p.startsWith(state.excluded) });
	/** The notes that were embedded, without the one word the server is tried with. */
	const embedded = () => server.asked.filter(([, x]) => x !== "note").map(([, x]) => x);
	return { vault, disk, state, server, index, embedded };
}

/** A vault, and the index of it on the disk, made with the model "good". */
async function indexed(count = N) {
	const vault = new FakeVault(Object.fromEntries(Array.from({ length: count }, (_, i) => [name(i), `Note ${i} is about subject${i}.`])));
	const disk = new Disk();
	const s = start(vault, disk, "good");
	await s.index.syncAll();
	expect([disk.model, Object.keys(disk.files).length]).toEqual(["good", count]);
	s.server.asked.length = 0;
	return s;
}
/** Obsidian is closed and opened again. */
async function reopened(s: ReturnType<typeof start>, model: string) {
	await s.index.flush();
	return start(s.vault, s.disk, model);
}
const settled = async () => {
	for (let i = 0; i < 300; i++) await Promise.resolve();
};

describe("a rebuild", () => {
	it.each([
		["is not running", DOWN],
		["has lost the model", MISSING],
		["is out of memory", new OllamaError("out of memory", 500)],
	])("while the server %s leaves the index as it is, in memory and on the disk, and says what is wrong", async (_what, error) => {
		const s = await indexed();
		const before = s.disk.text;
		s.server.says = () => error;
		await s.index.syncAll(true);
		await s.index.flush();
		expect(s.index.status()).toMatchObject({ indexedFiles: N, pending: 0, building: false, lastError: error.message });
		expect(s.disk.text === before).toBe(true);
		// It goes on serving: nothing was lost.
		s.server.says = () => null;
		expect(s.index.whole).toBe(true);
		expect(await s.index.searchPassages("subject7", 1)).toMatchObject([{ path: name(7) }]);
		// And with the server back it is made from scratch.
		s.server.asked.length = 0;
		await s.index.syncAll(true);
		expect(s.embedded()).toHaveLength(N);
		expect(s.index.status()).toMatchObject({ indexedFiles: N, lastError: undefined });
	});

	it("whose server goes away right after it began, or that is stopped at its first note: the index on the disk is there at the next start", async () => {
		for (const how of ["away", "stopped"]) {
			const s = await indexed();
			const before = s.disk.text;
			s.server.says = (_model, inputs) => {
				if (inputs[0] === "note") return null;
				if (how === "stopped") s.index.cancel();
				return how === "stopped" ? null : DOWN;
			};
			await s.index.syncAll(true);
			await s.index.flush();
			expect(s.disk.text === before, how).toBe(true);
			const again = await reopened(s, "good");
			await again.index.syncAll();
			expect([again.index.status().indexedFiles, again.embedded()], how).toEqual([N, []]);
		}
	});

	it("stopped, or the index switched off, while the server is asked: nothing happens", async () => {
		for (const how of ["cancel", "off"]) {
			const s = await indexed();
			const before = s.disk.text;
			s.server.says = () => (how === "cancel" ? s.index.cancel() : ((s.state.on = false), null));
			await s.index.syncAll(true);
			await s.index.flush();
			expect(s.server.asked, how).toHaveLength(1);
			expect([s.index.status().indexedFiles, s.index.status().lastError, s.disk.text === before], how).toEqual([N, undefined, true]);
		}
	});

	it("while the last changes are being written: the disk keeps an index that is whole until there is a note of the new one", async () => {
		const s = await indexed();
		const before = Object.keys(s.disk.files).sort();
		for (let i = 0; i < 20; i++) await s.vault.modify(name(i), `Edited ${i}.`);
		let release = () => {};
		let written = 0;
		s.disk.before = () => (++written === 3 ? new Promise<void>((r) => (release = r)) : undefined);
		const pass = s.index.syncAll();
		await settled();
		expect(written).toBe(3);
		s.server.says = (_model, inputs) => (inputs[0] === "note" ? null : DOWN);
		const again = s.index.syncAll(true);
		await settled();
		release();
		await Promise.all([pass, again]);
		await s.index.flush();
		expect(s.index.status()).toMatchObject({ indexedFiles: 0, lastError: DOWN.message });
		expect(Object.keys(s.disk.files).sort()).toEqual(before);
	});

	it("asked for twice makes the index once more, and once", async () => {
		const s = await indexed();
		await Promise.all([s.index.syncAll(true), s.index.syncAll(true)]);
		await s.index.idle();
		expect(s.index.status()).toMatchObject({ indexedFiles: N, pending: 0, lastError: undefined });
		// (The one note that was in hand when the second was asked for may be read twice.)
		expect(s.embedded().length).toBeLessThan(N + 2);
	});

	it("that cannot begin still lets go of what was excluded since", async () => {
		const s = await indexed();
		s.vault.seed("Private/Diary.md", "The secret.");
		await s.index.syncAll();
		expect(JSON.stringify(s.disk.files)).toContain("The secret.");
		s.state.excluded = "Private/";
		s.server.says = () => DOWN;
		await s.index.syncAll(true);
		await s.index.flush();
		expect(JSON.stringify(s.disk.files)).not.toContain("The secret.");
		expect(Object.keys(s.disk.files)).toHaveLength(N);
	});
});

describe("another embedding model", () => {
	it.each([DOWN, MISSING])("that does not answer does not cost the index, whoever asks for it (%s)", async (error) => {
		const s = await indexed();
		const before = s.disk.text;
		s.state.model = "god";
		s.server.says = (model) => (model === "god" ? error : null);
		// "Update", or the excluded folders that were edited.
		await s.index.syncAll();
		await s.index.flush();
		expect([s.disk.text === before, s.index.outdated, s.index.ready, s.index.status().lastError]).toEqual([true, true, false, error.message]);
		s.state.model = "good";
		s.server.asked.length = 0;
		await s.index.syncAll();
		expect([s.embedded(), s.index.whole, s.index.status().lastError]).toEqual([[], true, undefined]);
	});

	it("from the start on, which the server lacks: with the old one set again the saved index is read, and only what changed is embedded", async () => {
		const first = await indexed();
		const s = await reopened(first, "god");
		s.server.says = (model) => (model === "god" ? MISSING : null);
		await s.index.load();
		await s.index.syncAll();
		expect(s.index.status()).toMatchObject({ indexedFiles: 0, pending: N, lastError: MISSING.message });
		await s.vault.modify(name(3), "Edited.");
		s.index.touch(name(3));
		s.index.enqueue(name(3));
		await s.index.idle();
		s.state.model = "good";
		s.server.asked.length = 0;
		await s.index.syncAll();
		expect(s.embedded()).toEqual(["003\nEdited."]);
		expect(s.index.status()).toMatchObject({ indexedFiles: N, pending: 0, lastError: undefined });
		expect([s.index.whole, s.index.unreadCount]).toEqual([true, 0]);
		await s.index.flush();
		expect([s.disk.model, Object.keys(s.disk.files).length]).toEqual(["good", N]);
	});

	it("whose first note is being tried when the old one is set again: nothing of it gets into the index", async () => {
		const s = await reopened(await indexed(), "other");
		let release = () => {};
		s.server.says = (model) => (model === "other" ? new Promise<null>((r) => (release = () => r(null))) : null);
		const first = s.index.syncAll();
		await settled();
		s.state.model = "good";
		const second = s.index.syncAll();
		await settled();
		release();
		await Promise.all([first, second]);
		await s.index.idle();
		await s.index.flush();
		expect(s.server.asked).toHaveLength(1);
		expect(s.index.status()).toMatchObject({ indexedFiles: N, pending: 0 });
		expect(new Set(Object.values(s.disk.files).map((f) => f.chunks[0].vec)).size).toBe(1);
		expect((await s.index.search("anything", 1))[0].score).toBeCloseTo(1, 5);
	});

	it("whose first save is interrupted: the disk never has the vectors of two models under one name", async () => {
		const s = await indexed();
		s.state.model = "other";
		let release = () => {};
		let written = 0;
		s.disk.before = () => (++written === 9 ? new Promise<void>((r) => (release = r)) : undefined);
		const pass = s.index.syncAll();
		await settled();
		expect(written).toBe(9);
		// Back to the first, whose server embeds one word and then stops.
		s.state.model = "good";
		s.server.says = (_model, inputs) => (inputs[0] === "note" ? null : DOWN);
		const back = s.index.syncAll();
		await settled();
		release();
		await Promise.all([pass, back]);
		await s.index.flush();
		const again = await reopened(s, "good");
		await again.index.syncAll();
		await again.index.flush();
		expect(again.index.status()).toMatchObject({ indexedFiles: N, lastError: undefined });
		expect(new Set(Object.values(s.disk.files).map((f) => f.chunks[0].vec)).size).toBe(1);
		expect((await again.index.search("anything", N)).every((h) => h.score > 0.99)).toBe(true);
	});

	it.each(["deleted", "renamed", "excluded"])("set, and nothing embedded with it yet: a note that cannot be read is %s, and the index of the old one stays", async (how) => {
		const s = await reopened(await indexed(), "god");
		const before = s.disk.files;
		s.server.says = (model) => (model === "god" ? MISSING : null);
		const read = s.vault.read.bind(s.vault);
		s.vault.read = async (path) => (path === name(0) ? Promise.reject(new Error("EBUSY: resource busy or locked")) : read(path));
		await s.index.syncAll();
		expect(s.index.status().leftOut).toMatchObject([{ path: name(0) }]);
		if (how === "deleted") {
			await s.vault.trash(name(0));
			s.index.remove(name(0));
		} else if (how === "renamed") {
			await s.vault.rename(name(0), "N/New.md");
			s.index.rename(name(0), "N/New.md");
		} else {
			s.state.excluded = name(0);
			s.index.scopeChanged();
			await s.index.syncAll();
		}
		await s.index.idle();
		await s.index.flush();
		expect(s.index.status().leftOut).toBeUndefined();
		// The one note is gone from it, and nothing else has changed.
		const { [name(0)]: gone, ...others } = before;
		expect(gone).toBeDefined();
		expect([s.disk.files, s.disk.model]).toEqual([others, "good"]);
	});

	it("which can embed none of the notes that are left: the old index stays, but not with a folder that was excluded, or a note that is gone", async () => {
		const s = await indexed();
		s.vault.seed("Private/Diary.md", "The secret.");
		s.vault.seed("Gone.md", "The letter.");
		await s.index.syncAll();
		expect(JSON.stringify(s.disk.files)).toMatch(/The letter\..*The secret\.|The secret\..*The letter\./);
		s.server.says = (_model, inputs) => (inputs[0] === "note" ? null : DOWN);
		// Excluded before the new model is set, or after.
		for (const first of [true, false]) {
			const t = await reopened(s, "good");
			await t.index.syncAll();
			t.server.says = s.server.says;
			const exclude = () => {
				t.state.excluded = "Private/";
				t.index.scopeChanged();
			};
			if (first) exclude();
			t.state.model = "other";
			await t.index.syncAll();
			if (!first) {
				expect(JSON.stringify(t.disk.files)).toContain("The secret.");
				// Not while the folder is being typed: from the comparison that follows.
				exclude();
				await t.index.flush();
				expect(JSON.stringify(t.disk.files)).toContain("The secret.");
				await t.index.syncAll();
				await t.vault.trash("Gone.md");
				t.index.remove("Gone.md");
			}
			await t.index.flush();
			const text = JSON.stringify(t.disk.files);
			expect([text.includes("The secret."), text.includes("The letter."), t.disk.model], String(first)).toEqual([false, first, "good"]);
			expect(Object.keys(t.disk.files)).toHaveLength(N + (first ? 1 : 0));
			// With the earlier model set again, all the rest is there.
			t.server.says = () => null;
			t.server.asked.length = 0;
			t.state.model = "good";
			await t.index.syncAll();
			expect([t.embedded(), t.index.whole]).toEqual([[], true]);
			if (first) {
				t.state.excluded = "-";
				t.index.scopeChanged();
				await t.index.syncAll();
				await t.index.flush();
			}
		}
	});

	it.each(["excluded", "deleted"])("from the start on, which the server lacks: a note that was %s while Obsidian was closed is taken out of the saved index", async (how) => {
		const first = await indexed();
		first.vault.seed("Private/Diary.md", "The secret.");
		await first.index.syncAll();
		await first.index.flush();
		expect(JSON.stringify(first.disk.files)).toContain("The secret.");
		const s = await reopened(first, "god");
		if (how === "excluded") s.state.excluded = "Private/";
		else await s.vault.trash("Private/Diary.md");
		s.server.says = (model) => (model === "god" ? MISSING : null);
		await s.index.load();
		await s.index.syncAll();
		await s.index.flush();
		expect(JSON.stringify(s.disk.files)).not.toContain("The secret.");
		expect([s.disk.model, Object.keys(s.disk.files).length]).toEqual(["good", N]);
	});

	it("and a part of the saved index is cut short, or another program holds it: the notes that are gone are taken out of all the others", async () => {
		const first = await indexed();
		first.vault.seed("Private/Diary.md", "The secret.");
		await first.index.syncAll();
		await first.index.flush();
		const parts = Array.from(first.disk.shards.keys()).sort((a, b) => a - b);
		const secret = parts.find((i) => first.disk.shards.get(i)!.includes("The secret."))!;
		const [short, held] = parts.filter((i) => i !== secret);
		expect(held).toBeLessThan(secret);
		const s = await reopened(first, "god");
		s.state.excluded = "Private/";
		s.server.says = (model) => (model === "god" ? MISSING : null);
		// Cut in the middle of a private note's text, for all that anybody can tell.
		s.disk.shards.set(short, '{"Private/Letter.md":{"mtime":1,"chunks":[{"text":"The confession');
		const { loadShard } = s.disk;
		s.disk.loadShard = async (i) => {
			if (i === held) throw new Error("EBUSY: resource busy or locked");
			return loadShard.call(s.disk, i);
		};
		await s.index.load();
		await s.index.syncAll();
		await s.index.flush();
		const all = () => Array.from(s.disk.shards.values()).join("");
		expect(all()).not.toMatch(/The secret|confession/);
		expect(s.index.status().lastError).toBe(MISSING.message);
		// The one that was held is looked at again, and nothing of it is lost.
		const lost = first.vault.listNotes().filter((n) => shardOf(n.path) === short).map((n) => n.basename);
		s.disk.loadShard = loadShard;
		s.disk.shards.set(held, JSON.stringify({ ...(JSON.parse(s.disk.shards.get(held)!) as object), "Private/Late.md": { mtime: 1, chunks: [], rest: "The late one." } }));
		await s.index.syncAll();
		await s.index.flush();
		expect(all()).not.toContain("The late one.");
		// With its own model only the notes of the broken part are embedded again.
		s.state.model = "good";
		s.server.asked.length = 0;
		await s.index.syncAll();
		expect(s.embedded().map((x) => x.split("\n")[0]).sort()).toEqual(lost.sort());
		expect(lost.length).toBeGreaterThan(0);
		expect(s.index.whole).toBe(true);
	});

	it("set before the last change was saved: a deleted note does not stay in the index that is kept", async () => {
		const s = await indexed(1);
		await s.vault.trash(name(0));
		s.index.remove(name(0));
		s.state.model = "god";
		s.server.says = () => MISSING;
		await s.index.syncAll();
		await s.index.flush();
		expect(s.disk.files).toEqual({});
	});

	it("the same one under its other name is no other: nothing is embedded again", async () => {
		const first = await indexed();
		for (const spelt of ["good:latest", "Good", " good "]) {
			const s = await reopened(first, spelt);
			await s.index.syncAll();
			expect([s.server.asked, s.index.outdated, s.index.whole], spelt).toEqual([[], false, true]);
			// Written another way while Obsidian runs.
			first.state.model = spelt;
			await first.index.syncAll();
			expect([first.server.asked, first.index.whole], spelt).toEqual([[], true]);
		}
	});

	it("the server is asked by the name that is set, also when the index has it spelt another way", async () => {
		const vault = new FakeVault({ "A.md": "one" });
		const s = start(vault, new Disk(), "GOOD");
		// A server that knows the model by one spelling alone.
		s.server.says = (model) => (model === "good" ? null : MISSING);
		await s.index.syncAll();
		expect(s.index.status().indexedFiles).toBe(0);
		s.state.model = "good";
		await s.index.syncAll();
		expect(s.index.status()).toMatchObject({ indexedFiles: 1, lastError: undefined });
	});
});

/** Such a note gets into the index without the server, so it says nothing of what the server can do. */
describe("a note without text", () => {
	const TEXTLESS = [
		["empty", ""],
		["only properties", "---\ntags: a\n---\n"],
		["only a heading", "# Ideas\n"],
	];
	/** The index of `N` notes and of one more, the first in the vault. */
	async function withFirst(text: string) {
		const vault = new FakeVault({ "A.md": text, ...Object.fromEntries(Array.from({ length: N }, (_, i) => [name(i), `Note ${i} is about subject${i}.`])) });
		const s = start(vault, new Disk(), "good");
		await s.index.syncAll();
		await s.index.flush();
		expect([s.disk.model, Object.keys(s.disk.files).length]).toEqual(["good", N + 1]);
		return s;
	}

	it.each(TEXTLESS)("(%s) read first with a model the server lacks: the saved index stays, and serves again with its own", async (_what, text) => {
		const s = await reopened(await withFirst(text), "god");
		const before = s.disk.text;
		s.server.says = (model) => (model === "god" ? MISSING : null);
		await s.index.load();
		await s.index.syncAll();
		await s.index.flush();
		expect(s.disk.text === before).toBe(true);
		expect(s.index.status().lastError).toBe(MISSING.message);
		s.state.model = "good";
		s.server.asked.length = 0;
		await s.index.syncAll();
		expect([s.server.asked, s.index.whole, s.index.status().indexedFiles]).toEqual([[], true, N + 1]);
		await s.index.flush();
		expect(s.disk.text === before).toBe(true);
	});

	it("made later (Ctrl+N), renamed and deleted: the saved index stays", async () => {
		const s = await reopened(await indexed(), "god");
		const before = s.disk.text;
		s.server.says = (model) => (model === "god" ? MISSING : null);
		await s.index.syncAll();
		s.vault.seed("Untitled.md", "");
		s.index.touch("Untitled.md");
		s.index.enqueue("Untitled.md");
		await s.index.idle();
		// Each pass tries the next note of the queue, until it is the turn of the empty one.
		for (let i = 0; i <= N && s.index.status().indexedFiles === 0; i++) await s.index.syncAll();
		expect(s.index.status().indexedFiles).toBe(1);
		await s.index.flush();
		expect(s.disk.text === before).toBe(true);
		await s.vault.rename("Untitled.md", "Later.md");
		s.index.rename("Untitled.md", "Later.md");
		await s.index.idle();
		await s.index.flush();
		expect(s.disk.text === before).toBe(true);
		await s.vault.trash("Later.md");
		s.index.remove("Later.md");
		await s.index.flush();
		expect(s.disk.text === before).toBe(true);
	});

	it.each(TEXTLESS)("(%s) read first in a rebuild whose server goes away: the index on the disk is there at the next start", async (_what, text) => {
		const s = await withFirst(text);
		const before = s.disk.text;
		s.server.says = (_model, inputs) => (inputs[0] === "note" ? null : DOWN);
		await s.index.syncAll(true);
		await s.index.flush();
		expect(s.disk.text === before).toBe(true);
		const again = await reopened(s, "good");
		await again.index.syncAll();
		expect([again.index.status().indexedFiles, again.server.asked]).toEqual([N + 1, []]);
	});

	it("nothing but such notes in the vault: another model, or a rebuild, does not cost what is saved", async () => {
		const first = await indexed(3);
		const before = first.disk.text;
		for (const how of ["another model", "a rebuild"]) {
			const s = await reopened(first, how === "a rebuild" ? "good" : "other");
			for (let i = 0; i < 3; i++) await s.vault.modify(name(i), "");
			await s.index.syncAll(how === "a rebuild");
			await s.index.flush();
			expect([s.index.status().indexedFiles, s.index.status().pending, s.disk.text === before], how).toEqual([3, 0, true]);
		}
		// With its own model the index on the disk follows the notes again.
		const s = await reopened(first, "good");
		await s.index.syncAll();
		await s.index.flush();
		expect(Object.values(s.disk.files).map((f) => f.chunks)).toEqual([[], [], []]);
	});

	it("is saved with the others once one of them is embedded, and by itself where nothing was saved", async () => {
		const s = await reopened(await withFirst(""), "other");
		await s.index.syncAll();
		await s.index.flush();
		expect([s.disk.model, Object.keys(s.disk.files).length]).toEqual(["other", N + 1]);
		const fresh = start(new FakeVault({ "A.md": "" }), new Disk(), "good");
		await fresh.index.syncAll();
		await fresh.index.flush();
		expect([fresh.disk.model, Object.keys(fresh.disk.files)]).toEqual(["good", ["A.md"]]);
		// The next model finds no passage to keep, and is not asked for a word before there is a text.
		fresh.state.model = "other";
		await fresh.index.syncAll();
		expect(fresh.server.asked).toEqual([]);
		await fresh.vault.modify("A.md", "Some text.");
		await fresh.index.syncAll();
		await fresh.index.flush();
		expect([fresh.disk.model, fresh.embedded()]).toEqual(["other", ["A\nSome text."]]);
	});
});
