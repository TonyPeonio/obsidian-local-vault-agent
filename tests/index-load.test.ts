import { describe, expect, it } from "vitest";
import { SemanticIndex, shardOf, type IndexData, type IndexManifest, type IndexStore, type StoredFile } from "../src/index";
import { OllamaError, type OllamaClient } from "../src/ollama";
import { indexUsedHere, keepIndexUsedHere } from "../src/this-device";
import { FakeOllama, FakeVault } from "./fakes";

/**
 * The saved index is read when it is first needed, not at every start: a phone, or a computer with
 * semantic search switched off, does without it. What must never come of that: that the vault is
 * embedded again when it is switched on later, or that a good index is written over.
 */

class Disk implements IndexStore {
	head: string | null = null;
	shards = new Map<number, string>();
	writes = 0;
	reads = 0;
	/** The error reading `index.json` ends with. */
	held: Error | null = null;
	/** Runs before each part is read. */
	before: ((i: number) => unknown) | undefined;
	async load() {
		this.reads++;
		if (this.held) throw this.held;
		return this.head === null ? null : (JSON.parse(this.head) as IndexData | IndexManifest);
	}
	async save() {
		throw new Error("the parts are written, never one file");
	}
	async loadShard(i: number) {
		this.reads++;
		await this.before?.(i);
		const text = this.shards.get(i);
		return text === undefined ? null : (JSON.parse(text) as Record<string, StoredFile>);
	}
	async saveShard(i: number, files: Record<string, StoredFile>) {
		this.writes++;
		this.shards.set(i, JSON.stringify(files));
	}
	async saveManifest(m: IndexManifest) {
		this.writes++;
		this.head = JSON.stringify(m);
	}
	/** All that is on it, to compare. */
	get text(): string {
		return JSON.stringify([this.head, Array.from(this.shards).sort((a, b) => a[0] - b[0])]);
	}
	get notes(): string[] {
		return Array.from(this.shards.values()).flatMap((s) => Object.keys(JSON.parse(s) as object)).sort();
	}
}

const N = 120;
const name = (i: number) => `N/${i}.md`;

function start(vault: FakeVault, disk: Disk, state = { on: true, model: "fake" }) {
	const words = new FakeOllama([], 16);
	const server = { down: null as Error | null, asked: [] as string[] };
	const client = {
		embed: async (model: string, inputs: string[]) => {
			if (server.down) throw server.down;
			server.asked.push(...inputs);
			return words.embed(model, inputs);
		},
	} as unknown as OllamaClient;
	const index = new SemanticIndex(client, vault, disk, { getModel: () => state.model, isEnabled: () => state.on, shouldIndex: () => true });
	return { index, server, state, vault, disk };
}

/** A vault, and the index of it on the disk. */
async function indexed(model = "fake") {
	const vault = new FakeVault(Object.fromEntries(Array.from({ length: N }, (_, i) => [name(i), `Note ${i} is about subject${i}.`])));
	const disk = new Disk();
	const s = start(vault, disk, { on: true, model });
	await s.index.syncAll();
	await s.index.flush();
	expect(disk.notes).toHaveLength(N);
	disk.writes = disk.reads = 0;
	return { vault, disk };
}

describe("an index that is read later", () => {
	it("switched off it is not read, and what happens in the vault writes nothing", async () => {
		const { vault, disk } = await indexed();
		const s = start(vault, disk, { on: false, model: "fake" });
		const before = disk.text;
		await s.index.syncAll();
		await vault.modify(name(3), "Edited.");
		s.index.touch(name(3));
		s.index.enqueue(name(3));
		await vault.trash(name(4));
		s.index.remove(name(4));
		await vault.rename(name(5), "Moved.md");
		s.index.rename(name(5), "Moved.md");
		await s.index.idle();
		await s.index.flush();
		expect([disk.reads, disk.writes, disk.text === before]).toEqual([0, 0, true]);
		// Switched on: only what changed meanwhile is embedded.
		s.state.on = true;
		await s.index.syncAll();
		expect(s.server.asked.sort()).toEqual(["3\nEdited.", "Moved\nNote 5 is about subject5."]);
		expect(s.index.status()).toMatchObject({ indexedFiles: N - 1, pending: 0, lastError: undefined });
		expect(s.index.whole).toBe(true);
		expect(disk.notes).toEqual(vault.listNotes().map((n) => n.path).sort());
	});

	it("notes edited, made, renamed and deleted, and a save, while it is being read: nothing of it is lost and nothing is embedded for nothing", async () => {
		const { vault, disk } = await indexed();
		const s = start(vault, disk);
		const steps: ((i: number) => unknown)[] = [
			async () => {
				await vault.modify(name(3), "Edited.");
				s.index.touch(name(3));
				s.index.enqueue(name(3));
			},
			async () => {
				for (const i of [10, 11, 12, 13]) {
					await vault.trash(name(i));
					s.index.remove(name(i));
				}
			},
			async () => {
				// Some of them are read by now, some are not.
				for (const i of [20, 21, 22, 23, 24, 25]) {
					await vault.rename(name(i), `Moved/${i}.md`);
					s.index.rename(name(i), `Moved/${i}.md`);
				}
			},
			async () => {
				vault.seed("New.md", "Made just now.");
				s.index.touch("New.md");
				s.index.enqueue("New.md");
			},
		];
		disk.before = async (i) => {
			if (i > 3 && i % 6 === 0) await steps.shift()?.(i);
			await s.index.flush();
			// Not one part is written before all are read.
			expect(disk.writes).toBe(0);
		};
		await s.index.syncAll();
		await s.index.idle();
		await s.index.flush();
		expect(steps).toEqual([]);
		// The moved notes kept their names, so those whose part had been read kept their vectors too.
		const moved = s.server.asked.filter((x) => /^2\d\n/.test(x));
		expect(moved.length).toBeLessThan(6);
		expect(s.server.asked.filter((x) => !moved.includes(x)).sort()).toEqual(["3\nEdited.", "New\nMade just now."]);
		const live = vault.listNotes().map((n) => n.path).sort();
		expect(s.index.status()).toMatchObject({ indexedFiles: live.length, totalChunks: live.length, pending: 0 });
		expect(disk.notes).toEqual(live);
		for (const path of live) expect(Object.keys(JSON.parse(disk.shards.get(shardOf(path))!) as object)).toContain(path);
	});

	it("switched off while it is being read: nothing is embedded and nothing written", async () => {
		const { vault, disk } = await indexed();
		await vault.modify(name(3), "Edited.");
		const s = start(vault, disk);
		disk.before = (i) => void (i === 9 && (s.state.on = false));
		await s.index.syncAll();
		expect([s.server.asked, disk.writes]).toEqual([[], 0]);
		s.state.on = true;
		await s.index.syncAll();
		expect(s.server.asked).toEqual(["3\nEdited."]);
	});

	it("asked for from two places at once it is read once", async () => {
		const { vault, disk } = await indexed();
		const s = start(vault, disk);
		await Promise.all([s.index.load(), s.index.syncAll(), s.index.load(), s.index.syncAll()]);
		await s.index.load();
		expect(disk.reads).toBe(1 + 32);
		expect(s.server.asked).toEqual([]);
	});

	it("held by another program it is not taken for lost: it is read with the next note that changes, and compared then", async () => {
		const { vault, disk } = await indexed();
		const before = disk.text;
		disk.held = new Error("EBUSY: resource busy or locked");
		const s = start(vault, disk);
		await s.index.load();
		await s.index.syncAll();
		expect(s.index.status()).toMatchObject({ indexedFiles: 0, building: false, lastError: "Could not load index: EBUSY: resource busy or locked" });
		expect([s.server.asked, s.index.whole, disk.text === before]).toEqual([[], false, true]);
		await vault.modify(name(3), "Edited.");
		vault.seed("Unseen.md", "Nobody told of this one.");
		s.index.touch(name(3));
		s.index.enqueue(name(3));
		await s.index.idle();
		// Still held: nothing happens, and it does not go round in circles.
		expect([s.server.asked, disk.text === before]).toEqual([[], true]);
		disk.held = null;
		s.index.enqueue(name(3));
		await s.index.idle();
		await s.index.idle();
		expect(s.server.asked.sort()).toEqual(["3\nEdited.", "Unseen\nNobody told of this one."]);
		expect(s.index.status()).toMatchObject({ indexedFiles: N + 1, lastError: undefined });
		expect(s.index.whole).toBe(true);
	});

	it("held for good: a rebuild makes it anew", async () => {
		const { vault, disk } = await indexed();
		disk.held = new Error("EACCES: permission denied");
		const s = start(vault, disk);
		await s.index.syncAll();
		expect(s.server.asked).toEqual([]);
		await s.index.syncAll(true);
		expect(s.server.asked).toHaveLength(N);
		expect(s.index.status()).toMatchObject({ indexedFiles: N, lastError: undefined });
	});

	it("of the model that was set since the start: taken as it is, for its model is asked when it is read", async () => {
		const { vault, disk } = await indexed("new");
		const s = start(vault, disk, { on: false, model: "old" });
		Object.assign(s.state, { on: true, model: "new" });
		await s.index.syncAll();
		expect([s.server.asked, disk.writes, s.index.whole]).toEqual([[], 0, true]);
	});

	it.each([
		["is away", new OllamaError("Cannot reach http://localhost:11434"), false],
		["has not got the model", new OllamaError("model not found", 404), false],
		["has not got the model, and a note cannot be read", new OllamaError("model not found", 404), true],
	])("of another model than is set, while the server %s: it is still there when the old model is set again", async (_what, error, unreadable) => {
		const { vault, disk } = await indexed();
		const before = disk.text;
		// A note the plugin takes up before the first that goes to the server.
		if (unreadable) {
			const read = vault.read.bind(vault);
			vault.read = async (path) => (path === name(0) ? Promise.reject(new Error("EBUSY")) : read(path));
		}
		const s = start(vault, disk, { on: false, model: "fake" });
		Object.assign(s.state, { on: true, model: "nomic-embed-tex" });
		s.server.down = error;
		await s.index.syncAll();
		await s.index.flush();
		expect(s.index.status().lastError).toBe(error.message);
		expect(disk.text === before).toBe(true);
		const again = start(vault, disk);
		await again.index.syncAll();
		expect([again.server.asked, again.index.whole]).toEqual([[], true]);
	});
});

describe("the choice of this device", () => {
	it("a computer uses the index and a phone does not, until something else is chosen there", () => {
		const kept = new Map<string, unknown>();
		const app = { loadLocalStorage: (k: string) => kept.get(k) ?? null, saveLocalStorage: (k: string, v: unknown) => void (v ? kept.set(k, v) : kept.delete(k)) };
		expect([indexUsedHere(app, false), indexUsedHere(app, true)]).toEqual([true, false]);
		keepIndexUsedHere(app, true);
		expect([indexUsedHere(app, false), indexUsedHere(app, true)]).toEqual([true, true]);
		keepIndexUsedHere(app, false);
		expect([indexUsedHere(app, false), indexUsedHere(app, true)]).toEqual([false, false]);
	});

	it("an Obsidian that cannot keep it goes by the kind of device", () => {
		keepIndexUsedHere({}, false);
		expect([indexUsedHere({}, false), indexUsedHere({}, true)]).toEqual([true, false]);
	});
});
