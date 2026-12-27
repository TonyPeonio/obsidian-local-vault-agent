import { describe, expect, it } from "vitest";
import { REFUSED_FROM_THE_FIRST, SemanticIndex, WHOLE_SHARE, type IndexData, type IndexManifest, type IndexStore, type StoredFile } from "../src/index";
import { leftOutText, shortReason } from "../src/left-out";
import { t } from "../src/i18n";
import { OllamaClient, OllamaError } from "../src/ollama";
import { FakeOllama, FakeVault } from "./fakes";

/**
 * A note that cannot be read, or that the embedding server refuses, costs its own place in the index
 * and no other's; a server that is not at work is no fault of a note. (One such note ended the pass
 * at every start, and as long as one was missing nothing was searched by meaning.)
 */

/** The index's files, kept as the text a disk has. */
class Disk implements IndexStore {
	head: string | null = null;
	shards = new Map<number, string>();
	writes = 0;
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
		this.writes++;
		this.shards.set(i, JSON.stringify(files));
	}
	async saveManifest(m: IndexManifest) {
		this.writes++;
		this.head = JSON.stringify(m);
	}
	entry(path: string): StoredFile | undefined {
		return (Object.assign({}, ...Array.from(this.shards.values(), (s) => JSON.parse(s) as Record<string, StoredFile>)) as Record<string, StoredFile>)[path];
	}
}

const BAD = "N/050.md";
const notes = (n: number): Record<string, string> => Object.fromEntries(Array.from({ length: n }, (_, i) => [`N/${String(i).padStart(3, "0")}.md`, `Note ${i} is about subject${i}.`]));

function start(over: { vault?: FakeVault; disk?: Disk; server?: Partial<Server> } = {}) {
	const vault = over.vault ?? new FakeVault(notes(100));
	const disk = over.disk ?? new Disk();
	const server: Server = { asked: [], says: () => null, ...over.server };
	const words = new FakeOllama([], 16);
	const client = {
		embed: async (model: string, inputs: string[]) => {
			server.asked.push(inputs);
			const no = await server.says(inputs);
			if (no) throw no;
			return words.embed(model, inputs);
		},
	} as unknown as OllamaClient;
	const state = { model: "fake", excluded: "-" };
	const make = () => new SemanticIndex(client, vault, disk, { getModel: () => state.model, isEnabled: () => true, shouldIndex: (p) => !p.startsWith(state.excluded) });
	const s = {
		vault,
		disk,
		server,
		state,
		index: make(),
		/** Obsidian is closed and opened again. */
		async restart() {
			await s.index.flush();
			s.index = make();
			server.asked.length = 0;
			disk.writes = 0;
			await s.index.load();
		},
		leftOut: () => s.index.status().leftOut?.map((n) => n.path),
	};
	return s;
}
interface Server {
	/** Every request's texts. */
	asked: string[][];
	/** The error it answers these texts with; null when it embeds them. */
	says: (inputs: string[]) => Error | null | Promise<Error | null>;
}

const TOO_LONG = "input is too large to process. increase the physical batch size";
/** A server that refuses each request with a text that has `word`. */
const refusing = (word: string, status = 400) => (inputs: string[]) => (inputs.some((x) => x.includes(word)) ? new OllamaError(TOO_LONG, status) : null);
const DOWN = () => new OllamaError("Cannot reach http://localhost:11434. Is it running? (net::ERR_CONNECTION_REFUSED)");
/** The note cannot be read, as Node says it. */
function lock(vault: FakeVault, ...paths: string[]): () => void {
	const read = vault.read.bind(vault);
	vault.read = async (path) => (paths.includes(path) ? Promise.reject(new Error(`EPERM: operation not permitted, open 'C:\\Notes\\${path}'`)) : read(path));
	return () => void (vault.read = read);
}

describe("one note of a hundred that is not to be had", () => {
	it.each([
		["refused by the server", 400, TOO_LONG],
		["that the server fails on", 500, TOO_LONG],
		["that cannot be read", null, "EPERM: operation not permitted"],
	])("%s: the others are indexed and searched by meaning, now and after a restart, and it is named", async (_what, status, reason) => {
		const s = start();
		if (status) s.server.says = refusing("subject50.", status);
		else lock(s.vault, BAD);
		await s.index.syncAll();
		const good = { indexedFiles: 99, pending: 0, building: false, lastError: undefined, leftOut: [{ path: BAD, reason }] };
		expect(s.index.status()).toMatchObject(good);
		expect(s.index.whole).toBe(true);
		for (let i = 0; i < 2; i++) {
			await s.restart();
			// Known from the disk, before anything was tried.
			expect(s.leftOut()).toEqual([BAD]);
			await s.index.syncAll();
			expect(s.index.status()).toMatchObject(good);
			expect(s.index.whole).toBe(true);
			// It was tried again, and the others were not.
			expect(s.server.asked.flat().filter((x) => x !== "note").every((x) => x.includes("subject50."))).toBe(true);
			expect(s.server.asked.length > 0).toBe(status !== null);
			await s.index.flush();
			expect(s.disk.writes).toBe(0);
		}
	});

	it("is indexed as soon as it can be: after an edit, with 'Update', at a start", async () => {
		for (const how of ["edit", "update", "start"]) {
			const s = start();
			s.server.says = refusing("subject50.");
			await s.index.syncAll();
			if (how === "edit") {
				await s.vault.modify(BAD, "Shorter now.");
				s.index.touch(BAD);
				s.index.enqueue(BAD);
				await s.index.idle();
			} else {
				s.server.says = () => null;
				if (how === "start") await s.restart();
				await s.index.syncAll();
			}
			expect(s.index.status(), how).toMatchObject({ indexedFiles: 100, lastError: undefined });
			expect([s.leftOut(), s.index.unreadCount, s.index.whole], how).toEqual([undefined, 0, true]);
			await s.index.flush();
			expect(s.disk.entry(BAD), how).not.toHaveProperty("leftOut");
			expect(s.disk.entry(BAD)!.chunks, how).toHaveLength(1);
		}
	});

	it("edited and refused once more: named, with what the server says now", async () => {
		const s = start();
		s.server.says = refusing("subject50.");
		await s.index.syncAll();
		s.server.says = (inputs) => (inputs.some((x) => x.includes("Longer")) ? new OllamaError("still too long", 400) : null);
		await s.vault.modify(BAD, "Longer still.");
		s.index.touch(BAD);
		s.index.enqueue(BAD);
		await s.index.idle();
		expect(s.index.status().leftOut).toEqual([{ path: BAD, reason: "still too long" }]);
		expect(s.index.whole).toBe(true);
		await s.index.flush();
		expect(s.disk.entry(BAD)).toMatchObject({ leftOut: "still too long", mtime: s.vault.listNotes().find((n) => n.path === BAD)!.mtime });
	});

	it("deleted, or its folder excluded: named no more, here and on the disk", async () => {
		const s = start();
		s.server.says = refusing("subject50.");
		await s.index.syncAll();
		await s.vault.trash(BAD);
		s.index.remove(BAD);
		expect([s.leftOut(), s.index.unreadCount, s.index.whole]).toEqual([undefined, 0, true]);
		await s.index.flush();
		expect(s.disk.entry(BAD)).toBeUndefined();

		const x = start();
		x.server.says = refusing("subject50.");
		await x.index.syncAll();
		// Not even before the index was compared with the setting.
		x.state.excluded = BAD;
		x.index.scopeChanged();
		expect(x.leftOut()).toBeUndefined();
		await x.index.syncAll();
		await x.index.flush();
		expect(x.disk.entry(BAD)).toBeUndefined();
		// Changed, and its folder excluded before it is tried again.
		const z = start();
		z.server.says = refusing("subject50.");
		await z.index.syncAll();
		await z.vault.modify(BAD, "Shorter now.");
		const first = z.index.syncAll();
		z.state.excluded = BAD;
		z.index.scopeChanged();
		await Promise.all([first, z.index.syncAll()]);
		await z.index.flush();
		expect(z.disk.entry(BAD)).toBeUndefined();
		// Deleted while Obsidian was closed.
		const y = start();
		y.server.says = refusing("subject50.");
		await y.index.syncAll();
		await y.vault.trash(BAD);
		await y.restart();
		await y.index.syncAll();
		expect([y.leftOut(), y.disk.entry(BAD)]).toEqual([undefined, undefined]);
	});

	it("deleted or renamed at the moment it is refused: its old name is not kept", async () => {
		const s = start();
		s.server.says = async (inputs) => {
			if (!inputs.some((x) => x.includes("subject50."))) return null;
			if (s.vault.exists(BAD)) {
				await s.vault.rename(BAD, "N/New.md");
				s.index.rename(BAD, "N/New.md");
			}
			return new OllamaError(TOO_LONG, 400);
		};
		await s.index.syncAll();
		expect(s.leftOut()).toEqual(["N/New.md"]);
		expect(s.index.status()).toMatchObject({ indexedFiles: 99, pending: 0 });
		await s.index.flush();
		expect(s.disk.entry(BAD)).toBeUndefined();
	});

	it("renamed: tried again under its new name, which is embedded with its text", async () => {
		const s = start();
		// It is the name the server fails on.
		s.server.says = refusing("050");
		await s.index.syncAll();
		expect(s.leftOut()).toEqual([BAD]);
		await s.vault.rename(BAD, "N/Fifty.md");
		s.index.rename(BAD, "N/Fifty.md");
		await s.index.idle();
		expect(s.index.status()).toMatchObject({ indexedFiles: 100 });
		expect([s.leftOut(), s.index.whole]).toEqual([undefined, true]);
	});

	it("tried again with another model and with a rebuild", async () => {
		const s = start();
		s.server.says = refusing("subject50.");
		await s.index.syncAll();
		s.server.says = refusing("subject7.");
		s.state.model = "other";
		await s.index.syncAll();
		expect(s.leftOut()).toEqual(["N/007.md"]);
		expect(s.index.whole).toBe(true);
		s.server.says = () => null;
		await s.index.syncAll(true);
		expect(s.index.status()).toMatchObject({ indexedFiles: 100 });
		expect(s.leftOut()).toBeUndefined();
	});

	it("its words are not said to be in no note", async () => {
		const s = start();
		s.server.says = refusing("subject50.");
		await s.index.syncAll();
		await s.index.searchPassages("subject3", 1);
		expect(await s.index.absentWords("subject50 marmots")).toEqual(["marmots"]);
		// Of one that cannot be read nothing is known.
		lock(s.vault, BAD);
		expect(await s.index.absentWords("subject50 marmots")).toEqual([]);
	});

	it("an earlier version of the plugin reads it anew: the entry says nothing it would take for the note's text", async () => {
		const s = start();
		s.server.says = refusing("subject50.");
		await s.index.syncAll();
		expect(s.disk.entry(BAD)).toEqual({ mtime: expect.any(Number) as number, size: 27, chunks: [], leftOut: TOO_LONG });
	});
});

describe("more than a few of them", () => {
	it("the rest is indexed, all are named, and searches go by words, which find those the server refused", async () => {
		const s = start({ vault: new FakeVault(notes(WHOLE_SHARE * 2)) });
		const few = ["N/001.md", "N/002.md", "N/003.md"];
		const unlock = lock(s.vault, ...few);
		await s.index.syncAll();
		expect(s.index.status()).toMatchObject({ indexedFiles: WHOLE_SHARE * 2 - 3, pending: 0, lastError: undefined });
		expect(s.leftOut()).toEqual(few);
		expect([s.index.whole, s.index.lacksTooMany]).toEqual([false, true]);
		await s.restart();
		await s.index.syncAll();
		expect([s.index.whole, s.index.lacksTooMany]).toEqual([false, true]);
		unlock();
		await s.index.syncAll();
		expect([s.index.whole, s.index.lacksTooMany, s.leftOut()]).toEqual([true, false, undefined]);
	});

	it("all of a small vault: each is named, and nothing is searched by meaning", async () => {
		const s = start({ vault: new FakeVault(notes(3)) });
		s.server.says = refusing("Note");
		await s.index.syncAll();
		expect(s.index.status()).toMatchObject({ indexedFiles: 0, pending: 0, building: false, lastError: undefined });
		expect(s.leftOut()).toHaveLength(3);
		expect([s.index.ready, s.index.whole]).toEqual([false, false]);
		await s.restart();
		await s.index.syncAll();
		expect(s.leftOut()).toHaveLength(3);
		s.server.says = () => null;
		await s.index.syncAll();
		expect([s.leftOut(), s.index.whole]).toEqual([undefined, true]);
	});

	it("all of a large vault from the first note on: that is the server's fault, and it is not asked for each of them at every start", async () => {
		const s = start();
		s.server.says = refusing("Note");
		for (let i = 0; i < 2; i++) {
			await s.index.syncAll();
			expect(s.server.asked.filter((x) => x[0] !== "note").length).toBe(2 * REFUSED_FROM_THE_FIRST);
			expect(s.index.status()).toMatchObject({ indexedFiles: 0, pending: 100, building: false, lastError: TOO_LONG });
			expect([s.leftOut(), s.index.whole]).toEqual([undefined, false]);
			await s.restart();
		}
		s.server.says = () => null;
		await s.index.syncAll();
		expect(s.index.status()).toMatchObject({ indexedFiles: 100, pending: 0, lastError: undefined });
		expect(s.index.whole).toBe(true);
	});

	it("the same when the first note is empty: that one is in the index without the server", async () => {
		const s = start({ vault: new FakeVault({ "A.md": "", ...notes(100) }) });
		s.server.says = refusing("Note");
		await s.index.syncAll();
		expect(s.server.asked.filter((x) => x[0] !== "note").length).toBe(2 * REFUSED_FROM_THE_FIRST);
		expect(s.index.status()).toMatchObject({ indexedFiles: 1, pending: 100, building: false, lastError: TOO_LONG });
		expect(s.leftOut()).toBeUndefined();
	});

	it("neighbours in one folder do not end the pass, however many they are", async () => {
		const s = start({ vault: new FakeVault(notes(300)) });
		// 010 to 019, one after the other.
		s.server.says = (inputs) => (inputs.some((x) => /subject1\d\./.test(x)) ? new OllamaError(TOO_LONG, 400) : null);
		await s.index.syncAll();
		expect(s.index.status()).toMatchObject({ indexedFiles: 290, lastError: undefined });
		expect(s.leftOut()).toHaveLength(10);
		expect(s.index.whole).toBe(true);
	});
});

describe("a server that is not at work", () => {
	it.each([
		["does not answer", DOWN(), 1],
		["has not got the model", new OllamaError('model "fake" not found, try pulling it first', 404), 2],
		["is still loading it", new OllamaError("Loading model", 503), 2],
		["fails with every text", new OllamaError("out of memory", 500), 2],
	])("%s: the pass ends at once, no note is blamed, and the next pass goes on", async (_what, error, requests) => {
		const s = start();
		s.server.says = () => error;
		await s.index.syncAll();
		expect(s.server.asked).toHaveLength(requests);
		expect(s.index.status()).toMatchObject({ indexedFiles: 0, pending: 100, building: false, lastError: error.message });
		expect([s.leftOut(), s.index.whole]).toEqual([undefined, false]);
		s.server.says = () => null;
		await s.index.syncAll();
		expect(s.index.status()).toMatchObject({ indexedFiles: 100, pending: 0, lastError: undefined });
		expect(s.index.whole).toBe(true);
	});

	it("goes away in the middle: the next edited note brings the rest in, the one it was at too", async () => {
		const s = start();
		let away = false;
		s.server.says = (inputs) => {
			if (inputs.some((x) => x.includes("subject60."))) away = true;
			return away ? DOWN() : refusing("subject50.")(inputs);
		};
		await s.index.syncAll();
		expect(s.index.status()).toMatchObject({ indexedFiles: 59, pending: 40, lastError: DOWN().message, leftOut: [{ path: BAD, reason: TOO_LONG }] });
		expect(s.index.whole).toBe(false);
		s.server.says = refusing("subject50.");
		await s.vault.modify("N/003.md", "Edited.");
		s.index.touch("N/003.md");
		s.index.enqueue("N/003.md");
		await s.index.idle();
		expect(s.index.status()).toMatchObject({ indexedFiles: 99, pending: 0, lastError: undefined });
		expect(s.index.whole).toBe(true);
	});

	it("goes away while a refused note is asked for in parts: that note is not blamed", async () => {
		const s = start();
		let asked = 0;
		// The parcel and the plain word are answered, the note alone is not.
		s.server.says = (inputs) => (inputs.some((x) => x.includes("subject50.")) || asked > 0 ? (++asked > 2 ? DOWN() : refusing("subject50.")(inputs)) : null);
		await s.index.syncAll();
		expect(s.index.status()).toMatchObject({ indexedFiles: 50, pending: 50, lastError: DOWN().message });
		expect(s.leftOut()).toBeUndefined();
	});

	it("is not there yet at a start: a note known to be refused does not switch the search by meaning off, one that changed since does", async () => {
		const s = start();
		s.server.says = refusing("subject50.");
		await s.index.syncAll();
		s.server.says = DOWN;
		await s.restart();
		await s.index.syncAll();
		expect(s.index.status()).toMatchObject({ indexedFiles: 99, lastError: DOWN().message });
		// (The server comes up later, and nothing tells the index.)
		expect([s.leftOut(), s.index.whole]).toEqual([[BAD], true]);
		await s.vault.modify(BAD, "Another text.");
		await s.restart();
		await s.index.syncAll();
		expect([s.leftOut(), s.index.whole]).toEqual([undefined, false]);
	});

	it("a stop in the middle blames nobody and is no error", async () => {
		const s = start();
		s.server.says = (inputs) => {
			if (!inputs.some((x) => x.includes("subject50."))) return null;
			s.index.cancel();
			return new DOMException("Aborted", "AbortError") as unknown as Error;
		};
		await s.index.syncAll();
		expect(s.index.status()).toMatchObject({ indexedFiles: 50, lastError: undefined });
		expect(s.leftOut()).toBeUndefined();
	});
});

describe("a note of which the server refuses a part", () => {
	/** A server that takes so many characters at once, as one with a small batch does. */
	const takes = (most: number) => (inputs: string[]) => (inputs.some((x) => x.length > most) ? new OllamaError(TOO_LONG, 500) : null);
	const LONG = `# Talk\n\nIntroduction to gantries.\n\n## Middle\n\n${"The gantry moves over the board and back again. ".repeat(40)}It ends with marmots.\n\n## End\n\nThanks to all.`;

	it.each([1200, 600, 300])("a section longer than the %i characters it takes: the note is indexed, that section by its beginning, and all its words are found", async (most) => {
		const s = start({ vault: new FakeVault({ ...notes(30), "Talk.md": LONG }) });
		s.server.says = takes(most);
		await s.index.syncAll();
		expect(s.index.status()).toMatchObject({ indexedFiles: 31, lastError: undefined });
		expect(s.leftOut()).toBeUndefined();
		const [hit] = await s.index.searchPassages("marmots", 1);
		expect(hit.path).toBe("Talk.md");
		expect(hit.text).toMatch(/^The gantry moves[\s\S]*marmots\.$/);
		// The other sections are embedded whole, each by itself.
		expect(s.server.asked.filter((x) => x.length === 1 && x[0].includes("Thanks to all."))).toHaveLength(1);
		// Asked for once: a restart finds everything there.
		await s.restart();
		await s.index.syncAll();
		expect(s.server.asked).toEqual([]);
	});

	it("more texts than it takes in one request: one at a time", async () => {
		const s = start({ vault: new FakeVault({ "Talk.md": LONG }) });
		s.server.says = (inputs) => (inputs.length > 1 ? new OllamaError("batch size 3 > maximum allowed batch size 1", 413) : null);
		await s.index.syncAll();
		expect(s.index.status()).toMatchObject({ indexedFiles: 1, totalChunks: 3 });
		expect(await s.index.search("Thanks to all.", 1)).toMatchObject([{ path: "Talk.md", heading: "End" }]);
	});

	it("no text is cut through the middle of a character", async () => {
		// One letter first, so that the halves fall between the two units of a 🙂.
		for (const first of ["", "x"]) {
			const s = start({ vault: new FakeVault({ "A.md": `${first}${"🙂".repeat(900)}` }) });
			s.server.says = takes(300);
			await s.index.syncAll();
			expect(s.index.status().indexedFiles).toBe(1);
			for (const text of s.server.asked.flat()) expect(encodeURIComponent(text)).toBeTruthy();
		}
	});
});

describe("what the client says of an answer that is none", () => {
	it("a reply without the vectors has a status, for the server did answer", async () => {
		for (const kind of ["ollama", "openai"] as const) {
			const client = new OllamaClient(() => "http://localhost:1", undefined, undefined, async () => ({ status: 200, text: '{"embeddings": [], "data": []}' }), () => ({ kind }));
			await expect(client.embed("m", ["a"])).rejects.toMatchObject({ status: 200 });
		}
	});

	it("a note that was asked for twice, and was held by another program only the second time, is not left out: the index has it", async () => {
		const vault = new FakeVault(notes(30));
		const read = vault.read.bind(vault);
		let reads = 0;
		const index = new SemanticIndex(new FakeOllama([]).asClient(), vault, new Disk(), { getModel: () => "m", isEnabled: () => true, shouldIndex: () => true });
		await index.syncAll();
		await vault.modify("N/007.md", "Edited.");
		// Queued once more while it is being read.
		vault.read = async (path) => {
			if (++reads > 1) throw new Error("EBUSY: resource busy or locked");
			index.enqueue(path);
			return read(path);
		};
		await index.syncAll();
		await index.idle();
		expect(reads).toBe(2);
		expect(index.status().leftOut).toBeUndefined();
		expect([index.unreadCount, index.whole]).toEqual([0, true]);
	});

	it.each(["openai", "ollama"] as const)("a refusal that comes with status 200 is one of the note, not of the server (%s)", async (kind) => {
		const vault = new FakeVault(notes(40));
		let broken: string | null = null;
		const reply = async (_url: string, _method: string, body?: string) => {
			const { input } = JSON.parse(body ?? "{}") as { input: string[] };
			if (broken !== null) return { status: 200, text: broken };
			if (input.some((x) => x.includes("subject7."))) return { status: 200, text: JSON.stringify({ error: { message: TOO_LONG } }) };
			const vectors = input.map(() => [1, 0, 0]);
			return { status: 200, text: JSON.stringify(kind === "ollama" ? { embeddings: vectors } : { data: vectors.map((embedding, index) => ({ embedding, index })) }) };
		};
		const client = new OllamaClient(() => "http://localhost:1", undefined, undefined, reply, () => ({ kind }));
		const index = new SemanticIndex(client, vault, new Disk(), { getModel: () => "m", isEnabled: () => true, shouldIndex: () => true });
		await index.syncAll();
		expect(index.status()).toMatchObject({ indexedFiles: 39, pending: 0, lastError: undefined, leftOut: [{ path: "N/007.md", reason: TOO_LONG }] });
		expect(index.whole).toBe(true);
		// A chat goes by the status whether it asks again, and this error has none.
		broken = '{"error": "busy"}';
		await expect(client.embed("m", ["a"])).rejects.toMatchObject({ message: "busy", status: undefined });
		// A server that says no to everything is not at work, however it says so, and no note is blamed.
		for (const no of ['{"error": "no model loaded"}', "<html>Sign in</html>"]) {
			broken = no;
			const other = new SemanticIndex(client, vault, new Disk(), { getModel: () => "m", isEnabled: () => true, shouldIndex: () => true });
			await other.syncAll();
			expect(other.status(), no).toMatchObject({ indexedFiles: 0, pending: 40 });
			expect(other.status().leftOut, no).toBeUndefined();
		}
	});
});

describe("the line in the settings", () => {
	const named = (n: number) => Array.from({ length: n }, (_, i) => ({ path: `${i}.md`, reason: "too long" }));

	it("names the notes and the reasons, ten at most, and says when they are too many for a search by meaning", () => {
		expect(leftOutText([], true)).toBe("");
		expect(leftOutText(named(2), false)).toBe(t("set.index.leftOut", { notes: "0.md (too long), 1.md (too long)" }));
		const many = leftOutText(named(12), true);
		expect(many).toContain("9.md (too long) and 2 more");
		expect(many).not.toContain("10.md");
		expect(many).toContain(t("set.index.leftOut.many"));
	});

	it("a reason without the path of the file, which the name already says", () => {
		expect(shortReason("EPERM: operation not permitted, open 'C:\\Notes\\A.md'")).toBe("EPERM: operation not permitted");
		expect(shortReason("input is\n too large, 814 tokens")).toBe("input is too large, 814 tokens");
	});
});
