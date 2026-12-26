import { describe, expect, it } from "vitest";
import { SemanticIndex, UNREAD_CHECK_NOTES } from "../src/index";
import LocalVaultAgentPlugin from "../src/main";
import { OllamaError, type OllamaClient } from "../src/ollama";
import type { Passage } from "../src/types";
import { amongMeaning, amongWords } from "../src/unread-passages";
import { WordIndex } from "../src/word-index";
import { bare, FakeOllama, FakeVault } from "./fakes";

/**
 * The index holds the vault while a few notes are missing from it: the server refused them, or they
 * were written since. "Nothing in your notes matches" is then said of the vault, so these notes are
 * searched by their words before it is said.
 */

const REFUSED = "Aside/Odd.md";
const notes = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`N/${String(i).padStart(3, "0")}.md`, `# Topic ${i}\n\nThe gantry report on subject${i} was filed.`]));

/** The plugin's own searches over a vault with an index whose server refuses each text with "zeppelin". */
async function plugin(over: { count?: number; more?: Record<string, string> } = {}) {
	const all = new FakeVault({ ...notes(over.count ?? 100), [REFUSED]: "# Hangar\n\nThe zeppelin hangar was sold in spring.", ...over.more });
	const state = { excluded: "-", down: false };
	const shown = (p: string) => p.endsWith(".md") && !p.startsWith(state.excluded);
	const reads: string[] = [];
	const vault = Object.assign(Object.create(all) as FakeVault, {
		listNotes: () => all.listNotes().filter((n) => shown(n.path)),
		exists: (p: string) => shown(p) && all.exists(p),
		read: async (p: string) => {
			if (!shown(p)) throw new Error(`an excluded note was read: ${p}`);
			reads.push(p);
			return all.read(p);
		},
	});
	const ollama = new FakeOllama([], 32);
	const client = {
		embed: async (model: string, inputs: string[]) => {
			if (state.down) throw new OllamaError("Cannot reach http://localhost:11434");
			if (inputs.some((x) => x.startsWith("search_document") && x.includes("zeppelin"))) throw new OllamaError("unsupported value: NaN", 500);
			return ollama.embed(model, inputs);
		},
	} as unknown as OllamaClient;
	const index = new SemanticIndex(client, vault, { load: async () => null, save: async () => undefined }, { getModel: () => "nomic-embed-text", isEnabled: () => true, shouldIndex: shown });
	await index.syncAll();
	const words = new WordIndex(vault, { shouldIndex: shown });
	const p = bare(LocalVaultAgentPlugin, { index, vault, words, settings: { embeddingModel: "nomic-embed-text" }, app: { metadataCache: { getCache: () => null } } });
	reads.length = 0;
	const paths = async (query: string, opts?: Parameters<LocalVaultAgentPlugin["findPassages"]>[1]) => (await p.findPassages(query, opts)).passages.map((x) => x.path);
	return { all, vault, state, reads, index, words, p, paths };
}

describe("a note the server refused", () => {
	it("is found by its words: by /find, by the search before the first reply and by the model's own", async () => {
		const s = await plugin();
		expect(s.index.status().leftOut?.map((n) => n.path)).toEqual([REFUSED]);
		expect(s.index.whole).toBe(true);
		expect((await s.paths("zeppelin hangar", { closeOnly: true }))[0]).toBe(REFUSED);
		expect((await s.paths("zeppelin hangar", { closeOnly: true, wordsOnly: true }))[0]).toBe(REFUSED);
		expect((await s.paths("What did I decide about the zeppelin?", { limit: 4 }))[0]).toBe(REFUSED);
		expect((await s.p.hybridSearch("zeppelin hangar", 8))[0]).toMatchObject({ path: REFUSED, heading: "Hangar" });
		// By its name.
		expect((await s.p.hybridSearch("Odd", 8))[0].path).toBe(REFUSED);
		s.state.down = true;
		expect(await s.paths("zeppelin hangar", { closeOnly: true })).toEqual([REFUSED]);
		expect(await s.p.findPassages("marmots", { closeOnly: true })).toEqual({ passages: [], kind: "words" });
	});

	it("costs its own reading, once, and never that of the vault", async () => {
		const s = await plugin();
		for (const query of ["marmots", "zeppelin hangar", "walrus and marmot", "gantry report", "zeppelin"]) {
			await s.paths(query, { closeOnly: true });
			await s.paths(query, { closeOnly: true, wordsOnly: true });
			await s.p.hybridSearch(query, 8);
		}
		expect(s.reads).toEqual([REFUSED]);
		expect(s.words.size).toBe(0);
	});

	it("takes no place from the notes the index has where its words do not speak for it", async () => {
		const s = await plugin({ more: { "Aside/Other.md": "The zeppelin report was lost." } });
		// Both have one common word of the question; the index has notes with that one too.
		const found = await s.paths("Which report was filed on subject7?", { limit: 4 });
		expect(found[0]).toBe("N/007.md");
		expect(found.some((x) => x.startsWith("Aside/"))).toBe(false);
		// Small talk has no words that could speak for a note.
		await s.all.modify(REFUSED, "You can do it, zeppelin.");
		await s.index.syncAll();
		expect((await s.paths("What can you do?", { limit: 4 })).some((x) => x === REFUSED)).toBe(false);
		// Beside others that have every word they come after those, and are not all there is.
		const many = await plugin({ count: 200, more: Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`Aside/${i}.md`, "The zeppelin gantry report."])) });
		const mixed = await many.paths("gantry report", { limit: 6 });
		expect(mixed).toHaveLength(6);
		expect(mixed[0].startsWith("N/")).toBe(true);
	});

	it("is searched within the folders asked for, and not at all once its own is excluded", async () => {
		const s = await plugin();
		expect(await s.paths("zeppelin hangar", { closeOnly: true, paths: ["N/"] })).not.toContain(REFUSED);
		expect((await s.p.hybridSearch("zeppelin hangar", 8, ["N"])).map((h) => h.path)).not.toContain(REFUSED);
		expect(await s.paths("zeppelin hangar", { closeOnly: true, paths: ["Aside/"] })).toEqual([REFUSED]);
		// From the moment the setting says so, before anything is compared, though its words were read already.
		s.state.excluded = "Aside/";
		s.reads.length = 0;
		expect(await s.index.searchPassages("zeppelin hangar", 5)).not.toContainEqual(expect.objectContaining({ path: REFUSED }));
		expect(await s.index.searchWords("zeppelin hangar", 5)).toEqual([]);
		s.index.scopeChanged();
		await s.index.syncAll();
		expect(await s.paths("zeppelin hangar", { closeOnly: true })).toEqual([]);
		expect(s.reads).toEqual([]);
	});
});

describe("a note written since the index was made", () => {
	it("while the server is away is found by its words, and an edited one by those it has now", async () => {
		const s = await plugin();
		s.state.down = true;
		s.all.seed("New.md", "A walrus on the quay.");
		s.index.touch("New.md");
		s.index.enqueue("New.md");
		await s.all.modify("N/003.md", "# Topic 3\n\nThe gantry report on marmots.");
		s.index.touch("N/003.md");
		s.index.enqueue("N/003.md");
		await s.index.idle();
		expect(s.index.whole).toBe(true);
		expect(await s.paths("walrus quay", { closeOnly: true })).toEqual(["New.md"]);
		expect(await s.paths("marmots", { closeOnly: true })).toEqual(["N/003.md"]);
		// Its earlier text gives way, and it is there once.
		const { passages } = await s.p.findPassages("gantry report marmots", { closeOnly: true });
		expect(passages[0]).toMatchObject({ path: "N/003.md", text: "The gantry report on marmots." });
		expect(passages.filter((x) => x.path === "N/003.md")).toHaveLength(1);
		// Read by meaning once the server is back; what was read for the words is let go.
		s.state.down = false;
		await s.index.syncAll();
		expect((await s.p.findPassages("walrus quay", { limit: 1 })).passages[0]).toMatchObject({ path: "New.md" });
	});

	it("one of very many: they are all read before it is said that nothing matches, once, and for no other search", async () => {
		const s = await plugin({ count: 200 });
		s.state.down = true;
		// All of them edited: the index still has a text of each.
		const n = UNREAD_CHECK_NOTES + 20;
		for (let i = 0; i < n; i++) {
			const path = `N/${String(i).padStart(3, "0")}.md`;
			await s.all.modify(path, `# Topic ${i}\n\nThe gantry report, again.${i === 90 ? " With marmots." : ""}`);
			s.index.touch(path);
		}
		expect(s.index.whole).toBe(true);
		expect((await s.paths("gantry report", { closeOnly: true })).length).toBeGreaterThan(0);
		expect(s.reads).toEqual([]);
		expect(await s.paths("marmots", { closeOnly: true })).toEqual(["N/090.md"]);
		expect(await s.paths("walrus", { closeOnly: true })).toEqual([]);
		expect(await s.paths("lentils", { closeOnly: true })).toEqual([]);
		expect(s.reads).toHaveLength(n + 1);
	});
});

describe("where such passages stand", () => {
	const p = (path: string, matched: number, terms = 2, text = path): Passage => ({ path, heading: "", text, score: 0, words: { matched, terms } });
	const names = (list: Passage[]) => list.map((x) => x.path);

	it("among passages found by words: before those with fewer of them, in their own order, and no more than asked for", () => {
		const found = [p("a", 2), p("b", 1), p("c", 1)];
		expect(amongWords(found, [], 1)).toBe(found);
		expect(names(amongWords(found, [p("x", 2), p("y", 2), p("z", 1)], 9))).toEqual(["a", "x", "y", "b", "c", "z"]);
		expect(names(amongWords(found, [p("x", 2)], 2))).toEqual(["a", "x"]);
		expect(names(amongWords([], [p("x", 1)], 2))).toEqual(["x"]);
		expect(amongWords([p("a", 1, 2, "old"), p("b", 1)], [p("a", 2, 2, "new")], 9)).toMatchObject([{ path: "a", text: "new" }, { path: "b" }]);
	});

	it("among passages ranked by meaning: after those with every word, on at most half of the places", () => {
		const found = [p("a", 2), { ...p("b", 0), words: undefined }, p("c", 2), p("d", 1)];
		expect(names(amongMeaning(found, [p("x", 1), p("y", 2), p("z", 2)], 4))).toEqual(["a", "x", "y", "b"]);
		expect(names(amongMeaning([p("a", 2)], [p("x", 2)], 4))).toEqual(["a", "x"]);
		expect(amongMeaning(found, [], 4)).toBe(found);
	});
});
