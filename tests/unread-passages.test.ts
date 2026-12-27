import { afterEach, describe, expect, it, vi } from "vitest";
import { HELD_MS, SemanticIndex, UNREAD_CHECK_NOTES, type IndexData } from "../src/index";
import LocalVaultAgentPlugin from "../src/main";
import { OllamaError, type OllamaClient } from "../src/ollama";
import { LexicalIndex, weakMatch } from "../src/retrieval";
import type { Passage } from "../src/types";
import { amongMeaning, amongWords, worthOf } from "../src/unread-passages";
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
async function plugin(over: { count?: number; more?: Record<string, string>; dims?: number; held?: string[]; refuses?: string; model?: string; now?: Date } = {}) {
	const all = new FakeVault({ ...notes(over.count ?? 100), [REFUSED]: "# Hangar\n\nThe zeppelin hangar was sold in spring.", ...over.more });
	const state = {
		excluded: "-",
		down: false,
		held: over.held ?? [],
		/** What reading one of these notes waits for, before it fails or gives the text. */
		slow: null as ((path: string) => Promise<void> | undefined) | null,
	};
	const refuses = over.refuses ?? "zeppelin";
	const model = over.model ?? "nomic-embed-text";
	const now = over.now && (() => over.now!);
	const shown = (p: string) => p.endsWith(".md") && !p.startsWith(state.excluded);
	const reads: string[] = [];
	const vault = Object.assign(Object.create(all) as FakeVault, {
		listNotes: () => all.listNotes().filter((n) => shown(n.path)),
		exists: (p: string) => shown(p) && all.exists(p),
		read: async (p: string) => {
			if (!shown(p)) throw new Error(`an excluded note was read: ${p}`);
			reads.push(p);
			await state.slow?.(p);
			if (state.held.includes(p)) throw new Error("The cloud operation was unsuccessful");
			return all.read(p);
		},
	});
	const ollama = new FakeOllama([], over.dims ?? 32);
	const client = {
		embed: async (model: string, inputs: string[]) => {
			if (state.down) throw new OllamaError("Cannot reach http://localhost:11434");
			if (inputs.some((x) => x.includes("\n") && x.includes(refuses))) throw new OllamaError("unsupported value: NaN", 500);
			return ollama.embed(model, inputs);
		},
	} as unknown as OllamaClient;
	const disk: Disk = { data: null };
	const make = () => new SemanticIndex(client, vault, { load: async () => (disk.data === null ? null : (JSON.parse(disk.data) as IndexData)), save: async (d) => void (disk.data = JSON.stringify(d)) }, { getModel: () => model, isEnabled: () => true, shouldIndex: shown, now });
	const index = make();
	await index.syncAll();
	const words: WordIndex = new WordIndex(vault, { shouldIndex: shown, now, cannotBeRead: (note) => s.index.couldNotRead(note), canBeRead: (path) => s.index.readAgain(path), before: () => s.index.tryHeld() });
	const p = bare(LocalVaultAgentPlugin, { index, vault, words, settings: { embeddingModel: model }, app: { metadataCache: { getCache: () => null } } });
	reads.length = 0;
	const s = {
		all,
		vault,
		state,
		reads,
		index,
		words,
		p,
		paths: async (query: string, opts?: Parameters<LocalVaultAgentPlugin["findPassages"]>[1]) => (await p.findPassages(query, opts)).passages.map((x) => x.path),
		/** Obsidian is closed and opened again: the saved index is read, and not yet compared with the vault. */
		async restart() {
			await s.index.flush();
			s.index = p.index = make();
			await s.index.load();
			reads.length = 0;
		},
	};
	return s;
}
interface Disk {
	data: string | null;
}

afterEach(() => void vi.restoreAllMocks());

describe("a note the server refused", () => {
	it("is found by its words: by /find, by the search before the first reply and by the model's own", async () => {
		const s = await plugin();
		expect(s.index.status().leftOut?.map((n) => n.path)).toEqual([REFUSED]);
		expect(s.index.whole).toBe(true);
		expect((await s.paths("zeppelin hangar", { closeOnly: true }))[0]).toBe(REFUSED);
		expect((await s.paths("zeppelin hangar", { closeOnly: true, wordsOnly: true }))[0]).toBe(REFUSED);
		// (In so few dimensions much is alike, and what matches well is before it.)
		expect(await s.paths("What did I decide about the zeppelin?", { limit: 4 })).toContain(REFUSED);
		expect((await (await plugin({ dims: 256 })).paths("What did I decide about the zeppelin?", { limit: 4 }))[0]).toBe(REFUSED);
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

	it("does not make a close match of what is far: one word of many in it is one word of many", async () => {
		const query = "What did the dentist say about my wisdom teeth?";
		const more = { "Aside/Gears.md": "The gear has worn teeth, zeppelin." };
		const out = await plugin({ more, dims: 256 });
		const indexed = await plugin({ more, dims: 256, refuses: "nothing" });
		expect([out.index.status().leftOut?.length, indexed.index.status().leftOut]).toEqual([2, undefined]);
		for (const s of [out, indexed]) {
			const { passages } = await s.p.findPassages(query, { limit: 4 });
			// The model is given it, with the remark that none is close, and the chat shows no cards.
			expect(passages[0].path).toBe("Aside/Gears.md");
			expect(weakMatch(passages, 0.64, query)).toBe(true);
			// And /find shows it alone, not the notes that are merely the nearest.
			expect(await s.p.findPassages(query, { closeOnly: true })).toMatchObject({ kind: "words", passages: [{ path: "Aside/Gears.md" }] });
			expect(await s.paths(query, { closeOnly: true })).toHaveLength(1);
		}
	});

	it("is found by most of the words of a question, each of which is in some other note", async () => {
		const query = "Who approved the crane budget for the harbour?";
		const others = { "N/a.md": "Anna called again.", "N/b.md": "The visa was approved.", "N/c.md": "A crane flew by.", "N/d.md": "The budget is tight.", "N/e.md": "The harbour is deep." };
		const more = { ...others, "Aside/Answer.md": "Anna approved the crane budget. zeppelin" };
		const s = await plugin({ more, dims: 256 });
		expect((await s.paths(query, { limit: 4 }))[0]).toBe("Aside/Answer.md");
		expect((await s.p.hybridSearch(query, 8))[0].path).toBe("Aside/Answer.md");
		expect((await s.paths(query, { closeOnly: true }))[0]).toBe("Aside/Answer.md");
		// Not where a note of the index has as many of them: that one is ranked by its meaning too.
		const as = await plugin({ more: { ...more, "N/f.md": "The crane budget was approved." }, dims: 256 });
		expect(await as.paths(query, { limit: 4 })).not.toContain("Aside/Answer.md");
		// One word of it is a coincidence, and so are "can" and "you".
		expect(await s.paths("Which crane did the walrus see?", { limit: 4 })).not.toContain("Aside/Answer.md");
		const talk = await plugin({ more: { "Aside/Talk.md": "You can do it, zeppelin." }, dims: 256 });
		expect(await talk.paths("Can you tell me about the walrus?", { limit: 4 })).not.toContain("Aside/Talk.md");
	});

	it("is found by a name, a number, a short word and a word of another language that no indexed note has, and not by one that a note has anywhere", async () => {
		const others = { "N/x.md": "An international call.", "N/y.md": "哪个 报告", "N/z.md": "---\nstatus: paused\n---\nThe chess robot fell.", "N/Quay 17.md": "" };
		const found = async (note: string, query: string) => {
			const s = await plugin({ more: { ...others, "Aside/Odd.md": `${note} zeppelin` }, dims: 256 });
			const first = await s.paths(query, { limit: 4 });
			expect((await s.p.hybridSearch(query, 8)).some((h) => h.path === "Aside/Odd.md"), query).toBe(first.includes("Aside/Odd.md"));
			return first.includes("Aside/Odd.md");
		};
		for (const [note, query] of [
			["The interferometer was sold.", "Which report names the interferometer?"],
			["The LM317 was sold.", "Which report names the LM317?"],
			["Kim was here.", "Which report names Kim?"],
			["It was 1987.", "Which report is of 1987?"],
			["电池 卖了", "哪个报告 电池"],
			["黒猫 です", "report 猫"],
			["البطارية جديدة", "report البطارية"],
			["הסוללה חדשה", "report הסוללה"],
			["The chess-robots won.", "Which report names the backgammon or a robot-chess?"],
		])
			expect(await found(note, query), query).toBe(!query.includes("backgammon"));
		for (const [note, query] of [
			["They were paused.", "Which report was paused?"],
			["The chess-robots won.", "Which report names the chess-robot?"],
			["On quay 17 again.", "Which report is of 17?"],
			// Words that are not what a question is about.
			["Explain it again.", "Explain the gantry report"],
		])
			expect(await found(note, query), query).toBe(false);
	});

	it("with one word that no indexed note has stands behind the passages that match well, and has the last place when these fill the list", async () => {
		// (Alike in meaning is here what has most of the words of the other: one note is, and all of them are.)
		const close = "Which report on topic 7 (subject7) was about the zeppelin?";
		const all = "The gantry report on the topic was filed by a zeppelin?";
		const s = await plugin({ more: { "Aside/Two.md": "Two zeppelins, and one more zeppelin." }, dims: 256 });
		const found = (await s.p.findPassages(close, { limit: 4 })).passages;
		expect(found.map((x) => x.score >= 0.64 && x.by !== "words")).toEqual([true, false, false, false]);
		expect(found.map((x) => x.path.split("/")[0])).toEqual(["N", "Aside", "Aside", "N"]);
		for (const limit of [4, 3, 2]) {
			const paths = await s.paths(all, { limit });
			expect(paths.map((x) => x.split("/")[0]), String(limit)).toEqual([...Array.from({ length: limit - 1 }, () => "N"), "Aside"]);
			// (/find, whose passages match well here, and the notes for the model's own search.)
			expect(await s.paths(all, { limit, closeOnly: true })).toEqual(paths);
			expect((await s.p.hybridSearch(all, limit)).map((h) => h.path.split("/")[0])).toEqual(paths.map((x) => x.split("/")[0]));
		}
		expect((await s.paths(all, { limit: 1 }))[0]).toMatch(/^N\//);
		// Of a model whose scores were not measured nobody knows which match well.
		const other = await plugin({ dims: 256, model: "some-model" });
		expect(other.index.status().leftOut).toHaveLength(1);
		expect((await other.paths("What did I decide about the zeppelin?", { limit: 4 })).map((x) => x === REFUSED)).toEqual([false, false, false, true]);
		// With every word of the question it is before them.
		expect((await other.paths("zeppelin hangar", { limit: 4 }))[0]).toBe(REFUSED);
	});

	it("is not found by a small word that no indexed note happens to have", async () => {
		const others = { "Wifi.md": "# Wifi\n\nThe router stands in the hall.", "电池.md": "三月购买了新的电池,放在仓库。" };
		for (const [note, query] of [
			["They say we got one new boss, let us see.", "Have I got anything on the wifi router?"],
			["They say we got one new boss, let us see.", "What did I say about the router?"],
			["They say we got one new boss, let us see.", "Did we get one router or two?"],
			["We got 23 screws.", "What have I got to do on September 23?"],
			["不知道为什么失败。", "电池是什么时候购买的?"],
			["昨日のことです。", "電池はどこですか?"],
		]) {
			const s = await plugin({ count: 40, more: { ...others, [REFUSED]: `${note} zeppelin` }, dims: 256 });
			expect(s.index.status().leftOut).toHaveLength(1);
			expect(await s.paths(query, { limit: 4 }), query).not.toContain(REFUSED);
			expect((await s.p.hybridSearch(query, 8)).map((h) => h.path), query).not.toContain(REFUSED);
		}
	});

	it("is not found by a number or a month of a day the question names, and does not stand before the notes of that day", async () => {
		const day = (n: number) => `2026-09-${String(n).padStart(2, "0")}`;
		const daily = Object.fromEntries(Array.from({ length: 28 }, (_, i) => [`Daily/${day(i + 1)}.md`, `# ${day(i + 1)}\n\n## Done\n\nWorked on the gantry, part${i}.\n\n## Next\n\nOrder screws.`]));
		const ask = async (note: string, query: string, path = REFUSED) => {
			const s = await plugin({ count: 0, more: { ...daily, [REFUSED]: "Nothing.", [path]: `${note} zeppelin` }, dims: 256, now: new Date(2026, 8, 28) });
			expect(s.index.status().leftOut?.map((n) => n.path)).toEqual([path]);
			const paths = await s.paths(query, { limit: 4 });
			expect((await s.p.hybridSearch(query, 4)).map((h) => h.path).includes(path), query).toBe(paths.includes(path));
			return paths;
		};
		const prices = "| part | mm | price |\n| --- | --- | --- |\n| rod | 23 | 4.00 |\n| bolt | 10 | 0.20 |\n\nAs of 2026, on a Wednesday of last week.";
		for (const query of ["What did I get done on September 23?", "What was done on the 23rd of September 2026?", "What did I do on Sept. 23, 2026?", "What did I do on 9/23?", "What did I do last Wednesday?", "今年9月23日我做了什么?"]) {
			const paths = await ask(prices, query);
			expect(paths, query).not.toContain(REFUSED);
			if (!query.startsWith("今")) expect(paths.slice(0, 2), query).toEqual([`Daily/${day(23)}.md`, `Daily/${day(23)}.md`]);
		}
		// With the whole day in it, or a word beside the day, it is shown, after the notes of that day.
		for (const [note, query] of [
			["September 23: the crane was painted.", "What did I do on September 23?"],
			["It was 1987.", "What did I note on 1987 on September 23?"],
		])
			expect(await ask(note, query), query).toEqual([`Daily/${day(23)}.md`, `Daily/${day(23)}.md`, REFUSED, expect.stringMatching(/^Daily/)]);
		// The note of a day that no indexed note has.
		expect((await ask("The crane was painted.", "What did I do on 2026-09-30?", `Daily/${day(30)}.md`))[0]).toBe(`Daily/${day(30)}.md`);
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

describe("in a list by words", () => {
	const COMMON = ["Which report names the zeppelin?", "zeppelin report", "zeppelin gantry"];
	const ODD = "The zeppelin was sold in spring.";

	it.each(["refused", "just written", "indexed"])("a note (%s) that alone has the telling word comes before all that have the common one", async (how) => {
		const s = await plugin({ more: how === "just written" ? {} : { [REFUSED]: ODD }, dims: 256, refuses: how === "refused" ? "zeppelin" : "nothing" });
		if (how === "just written") {
			await s.all.modify(REFUSED, "Nothing.");
			await s.index.syncAll();
			s.all.seed("New.md", ODD);
			s.index.touch("New.md");
		}
		for (const query of COMMON) {
			const { passages, kind } = await s.p.findPassages(query, { limit: 6, closeOnly: true });
			expect([kind, passages.length, passages[0].path], query).toEqual(["words", 6, how === "just written" ? "New.md" : REFUSED]);
			// The others stand as they do without it.
			const rest = (await s.p.findPassages(query, { limit: 6, wordsOnly: true, paths: ["N/"] })).passages;
			expect(passages.slice(1), query).toEqual(rest.slice(0, 5));
		}
	});

	it("many of them with the common word do not take the place of an indexed one that has the telling word", async () => {
		const many = Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`Aside/${i}.md`, `A report of day ${i}, unread.`]));
		// (The common word is in no note of the index but one, or in all of them.)
		for (const common of ["report", "day"]) {
			const s = await plugin({ count: 200, more: { ...many, [REFUSED]: "Nothing.", "N/Odd.md": ODD }, dims: 256, refuses: "unread" });
			expect(s.index.status().leftOut).toHaveLength(8);
			const found = await s.paths(`zeppelin ${common}`, { limit: 6, wordsOnly: true });
			expect([found.length, found[0]], common).toEqual([6, "N/Odd.md"]);
		}
	});

	it("one with the same words as very many stands where it would if it were indexed", async () => {
		const more = {
			"Aside/Gantry report.md": "The gantry report, unread.",
			"Aside/Long.md": `Unread. The gantry. ${"Something else is said here. ".repeat(20)} The report.`,
			"Aside/Short.md": "Gantry, unread.",
			"Aside/Some.md": "The gantry report on subject7 was filed. Unread.",
		};
		const [out, indexed] = [await plugin({ more, refuses: "nread" }), await plugin({ more, refuses: "nothing" })];
		expect([out.index.status().leftOut?.length, indexed.index.status().leftOut]).toEqual([4, undefined]);
		for (const query of ["gantry report", "Which gantry report names subject7?", "a short report", "gantry"]) {
			const paths = await indexed.paths(query, { limit: 6, wordsOnly: true });
			expect(await out.paths(query, { limit: 6, wordsOnly: true }), query).toEqual(paths);
			expect(paths).not.toContain("Aside/Long.md");
		}
		expect((await out.paths("gantry report", { limit: 6, wordsOnly: true }))[0]).toBe("Aside/Gantry report.md");
	});
});

describe("a note that cannot be read", () => {
	const HELD = Array.from({ length: 5 }, (_, i) => `Cloud/${i}.md`);
	const held = Object.fromEntries(HELD.map((p) => [p, "The marmots."]));
	const cloud = (s: { reads: string[] }) => s.reads.filter((p) => p.startsWith("Cloud/"));

	it("is not tried by any search: the index did, and does again with each comparison", async () => {
		const s = await plugin({ count: 200, more: held, held: HELD });
		expect([s.index.whole, s.index.status().leftOut?.length]).toEqual([true, 6]);
		const search = async () => {
			for (const query of ["gantry report subject7", "marmots", "zeppelin hangar"]) {
				await s.paths(query, { limit: 4 });
				await s.paths(query, { closeOnly: true, wordsOnly: true });
				await s.p.hybridSearch(query, 8);
				await s.index.absentWords(query);
			}
		};
		await search();
		expect(cloud(s)).toEqual([]);
		// It may have the word.
		expect(await s.index.absentWords("the marmots")).toEqual([]);
		// There again, in the same version: found from the next comparison on.
		s.state.held = [];
		await s.index.syncAll();
		expect((await s.paths("marmots", { closeOnly: true, wordsOnly: true })).sort()).toEqual(HELD);
		expect(s.index.status().leftOut).toHaveLength(1);
	});

	it("is not waited for while the index tries it once more: at the start, and with Update", async () => {
		const s = await plugin({ count: 200, more: held, held: HELD });
		await s.restart();
		for (const when of ["at the start", "with Update"]) {
			const go: (() => void)[] = [];
			s.state.slow = (p) => (p.startsWith("Cloud/") ? new Promise((resolve) => void go.push(resolve)) : undefined);
			const pass = s.index.syncAll();
			await expect.poll(() => go.length).toBe(1);
			expect(s.index.whole, when).toBe(true);
			s.reads.length = 0;
			expect((await s.paths("gantry report subject7", { limit: 4 }))[0]).toBe("N/007.md");
			expect(await s.paths("marmots", { closeOnly: true })).toEqual([]);
			expect(await s.index.absentWords("the marmots")).toEqual([]);
			// One the server refused is found meanwhile: that one can be read.
			expect(await s.paths("zeppelin hangar", { closeOnly: true, limit: 1 })).toEqual([REFUSED]);
			expect(cloud(s), when).toEqual([]);
			s.state.slow = null;
			go.forEach((x) => x());
			await pass;
			// The index has tried each of them.
			expect(cloud(s), when).toEqual(HELD.slice(1));
		}
	});

	/** A search some minutes after the last try, in an index that holds the vault but for these, and in one that lacks too many. */
	const LATER = [200, 20];

	it.each(LATER)("(beside %i others) is tried again some minutes later, by a search: there again, it is found and indexed", async (count) => {
		const clock = vi.spyOn(performance, "now").mockReturnValue(1000);
		const s = await plugin({ count, more: held, held: HELD });
		expect(s.index.whole).toBe(count === 200);
		const marmots = async () => (await s.paths("marmots", { wordsOnly: true })).sort();
		s.state.held = [HELD[4]];
		clock.mockReturnValue(1000 + HELD_MS - 1);
		expect(await marmots()).toEqual([]);
		expect(cloud(s)).toEqual([]);
		clock.mockReturnValue(1000 + HELD_MS);
		expect(await marmots()).toEqual(HELD.slice(0, 4));
		await expect.poll(() => s.index.status().leftOut?.map((n) => n.path).sort(), { timeout: 5000 }).toEqual([REFUSED, HELD[4]]);
		// The one that is still held was tried once, and is not again for some minutes.
		expect(await marmots()).toEqual(HELD.slice(0, 4));
		expect(s.reads.filter((p) => p === HELD[4])).toHaveLength(1);
		// Excluded or deleted meanwhile, it is not touched.
		s.state.excluded = "Cloud/";
		clock.mockReturnValue(1000 + 2 * HELD_MS);
		s.reads.length = 0;
		expect(await marmots()).toEqual([]);
		expect(cloud(s)).toEqual([]);
	});

	it.each(LATER)("(beside %i others) and that comes slowly then holds up one search for a moment, and the others not at all", async (count) => {
		const clock = vi.spyOn(performance, "now").mockReturnValue(1000);
		const s = await plugin({ count, more: held, held: HELD });
		const marmots = async () => (await s.paths("marmots", { wordsOnly: true })).sort();
		// (What goes by the words of the whole vault has read the others.)
		await marmots();
		const go: (() => void)[] = [];
		s.state.slow = (p) => (p.startsWith("Cloud/") ? new Promise((resolve) => void go.push(resolve)) : undefined);
		s.state.held = [];
		clock.mockReturnValue(1000 + HELD_MS);
		const waits = vi.spyOn(window, "setTimeout");
		for (let i = 0; i < 3; i++) expect(await marmots()).toEqual([]);
		// Not all of them are asked for at once.
		expect(cloud(s)).toEqual([HELD[0]]);
		expect(waits.mock.calls.filter(([, ms]) => ms === 100)).toHaveLength(1);
		s.state.slow = null;
		go.forEach((x) => x());
		await expect.poll(marmots).toEqual(HELD);
	});

	it("which no comparison came to, because the server went away, is tried by one search", async () => {
		const s = await plugin({ count: 200, more: held, held: HELD });
		// The first in the vault: with it the comparison ends.
		await s.all.modify("N/000.md", "A walrus.");
		s.state.down = true;
		await s.index.syncAll();
		expect([s.index.whole, s.index.status().pending]).toEqual([true, 7]);
		s.reads.length = 0;
		for (let i = 0; i < 2; i++) {
			expect(await s.index.searchWords("marmots", 5)).toEqual([]);
			expect(cloud(s)).toEqual(HELD);
		}
		// Each edit begins a pass of its own, which ends the same way: that is no reason to try them again.
		s.index.enqueue("N/000.md");
		await s.index.idle();
		expect(await s.index.searchWords("marmots", 5)).toEqual([]);
		expect(cloud(s)).toEqual(HELD);
		s.state.held = [];
		await s.index.syncAll();
		expect((await s.index.searchWords("marmots", 5)).map((p) => p.path).sort()).toEqual(HELD);
	});

	it("that comes slowly holds a search up for a moment, once, and is found as soon as it has come", async () => {
		const s = await plugin({ count: 200 });
		const go: (() => void)[] = [];
		s.state.slow = (p) => (p.startsWith("Cloud/") ? new Promise((resolve) => void go.push(resolve)) : undefined);
		for (const [path, text] of Object.entries(held)) {
			s.all.seed(path, text);
			s.index.touch(path);
		}
		s.all.seed("New.md", "A walrus.");
		s.index.touch("New.md");
		// The index is about to read them too.
		for (const path of [...HELD, "New.md"]) s.index.enqueue(path);
		expect(await s.index.searchWords("walrus", 5)).toMatchObject([{ path: "New.md" }]);
		expect(await s.index.searchWords("marmots", 5)).toEqual([]);
		expect(await s.index.absentWords("the marmots")).toEqual([]);
		// By the index, and by the first search.
		expect(s.reads.filter((p) => p === HELD[0])).toHaveLength(2);
		expect(s.reads.filter((p) => p === HELD[1])).toHaveLength(1);
		s.state.slow = null;
		go.forEach((x) => x());
		await expect.poll(async () => (await s.index.searchWords("marmots", 5)).length).toBe(HELD.length);
		await s.index.idle();
		expect(s.index.unreadCount).toBe(1);
	});

	it("and that the index has not come to yet is tried once, and again when it changes, with a comparison, and when the index could read it", async () => {
		const s = await plugin({ held: HELD });
		s.state.down = true;
		const NEW = HELD[0];
		s.all.seed(NEW, "The marmots.");
		// (The pause after an edit is not over.)
		s.index.touch(NEW);
		const found = async () => {
			s.reads.length = 0;
			const paths = [...(await s.index.searchWords("marmots", 5)), ...(await s.index.searchWords("marmots", 5))].map((p) => p.path);
			return [[...paths, ...(await s.index.absentWords("the marmots"))], s.reads.filter((p) => p === NEW).length];
		};
		expect(await found()).toEqual([[], 1]);
		expect(await found()).toEqual([[], 0]);
		await s.all.modify(NEW, "Two marmots.");
		s.index.touch(NEW);
		expect(await found()).toEqual([[], 1]);
		s.state.held = [];
		expect(await found()).toEqual([[], 0]);
		await s.index.syncAll();
		expect((await found())[0]).toEqual([NEW, NEW]);
		// Held once more, and free again when the index takes it up; the server refuses it then.
		s.state.held = HELD;
		await s.all.modify(NEW, "Three marmots and a zeppelin.");
		s.index.touch(NEW);
		expect(await found()).toEqual([[], 1]);
		Object.assign(s.state, { held: [], down: false });
		s.index.enqueue(NEW);
		await s.index.idle();
		expect(s.index.status().leftOut?.map((n) => n.path)).toContain(NEW);
		expect((await found())[0]).toEqual([NEW, NEW]);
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

	it("among passages found by words: before those whose words are worth less, in their own order, and no more than asked for", () => {
		const worth = (x: Passage) => x.words!.matched;
		const found = [p("a", 2), p("b", 1), p("c", 1)];
		expect(amongWords(found, [], 1, worth)).toBe(found);
		expect(names(amongWords(found, [p("x", 2), p("y", 2), p("z", 1)], 9, worth))).toEqual(["a", "x", "y", "b", "c", "z"]);
		expect(names(amongWords(found, [p("x", 2)], 2, worth))).toEqual(["a", "x"]);
		expect(names(amongWords([], [p("x", 1)], 2, worth))).toEqual(["x"]);
		expect(amongWords([p("a", 1, 2, "old"), p("b", 1)], [p("a", 2, 2, "new")], 9, worth)).toMatchObject([{ path: "a", text: "new" }, { path: "b" }]);
	});

	it("words are worth the more the fewer notes of both have them", () => {
		const lex = (notes: Record<string, string>) => {
			const out = new LexicalIndex();
			for (const [path, text] of Object.entries(notes)) out.setFile(path, [{ heading: "", text }], path);
			return out;
		};
		const a = { ...p("a", 1), text: "the zeppelin" };
		const b = { ...p("b", 1), text: "the gantry" };
		const zeppelins = lex(Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`z${i}`, "the zeppelin"])));
		const gantries = lex(Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`g${i}`, "the gantry"])));
		const worth = (among: LexicalIndex[]) => {
			const of = worthOf([a, b], "zeppelin gantry", among);
			return Math.sign(of(a) - of(b));
		};
		expect([worth([zeppelins, gantries]), worth([zeppelins, lex({ g: "the gantry" })]), worth([gantries, lex({ z: "the zeppelin" })])]).toEqual([1, -1, 1]);
		expect(worthOf([a], "walrus", [zeppelins])(a)).toBe(0);
	});

	it("among passages ranked by meaning: after those with every word, on at most half of the places", () => {
		const found = [p("a", 2), { ...p("b", 0), words: undefined }, p("c", 2), p("d", 1)];
		const among = (list: Passage[], sure: Passage[], perhaps: Passage[], limit: number, good = "") => names(amongMeaning(list, { sure, perhaps }, limit, (x) => good.includes(x.path)));
		expect(among(found, [p("x", 1), p("y", 2), p("z", 2)], [], 4)).toEqual(["a", "x", "y", "b"]);
		expect(among([p("a", 2)], [p("x", 2)], [], 4)).toEqual(["a", "x"]);
		expect(amongMeaning(found, { sure: [], perhaps: [] }, 4, () => true)).toBe(found);
		// Those with one word only: after all that match well.
		const maybe = [p("m", 1), p("n", 1), p("o", 1)];
		expect(among(found, [], maybe, 6)).toEqual(["a", "m", "n", "o", "b", "c"]);
		expect(among(found, [], maybe, 6, "c")).toEqual(["a", "b", "c", "m", "n", "o"]);
		expect(among(found, [p("x", 2)], maybe, 4)).toEqual(["a", "x", "m", "b"]);
		expect(among(found, [p("x", 2)], maybe, 4, "bcd")).toEqual(["a", "x", "b", "m"]);
		expect(among(found, [], maybe, 4, "abcd")).toEqual(["a", "b", "c", "m"]);
		expect(among(found, [], maybe, 1, "abcd")).toEqual(["a"]);
		expect(among([], [], maybe, 4)).toEqual(["m", "n"]);
	});
});
