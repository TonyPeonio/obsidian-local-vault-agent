import { beforeAll, describe, expect, it, vi } from "vitest";
import { SemanticIndex, cosine, type IndexData } from "../src/index";
import LocalVaultAgentPlugin from "../src/main";
import { linkAlias, linkedWith, nearList, nearSkip } from "../src/near";
import { OllamaError } from "../src/ollama";
import { WordIndex } from "../src/word-index";
import { bare, FakeOllama, FakeVault } from "./fakes";

const NOTES: Record<string, string> = {
	"Projects/Chess Robot.md": "# Chess Robot\n\nThe gantry moves the pieces.\n\n## Decisions\n\nThe gantry supply is 24V after the brownouts.\n",
	"Projects/Power.md": "# Power\n\n## Supply\n\nWhy the brownouts happened: the gantry motors on one supply.\n",
	"Recipes/Soup.md": "# Soup\n\nLentils, onions and cumin.\n",
	"Recipes/Bread.md": "# Bread\n\nFlour, water and salt, one night.\n",
	"Private/Diary.md": "# Diary\n\nThe gantry brownouts again, and the supply.\n",
	"Ideas/Lamp.md": "# Lamp\n\nA lamp with a motor.\n",
};
const byWords = (notes: Record<string, string>, shouldIndex = (p: string) => !p.startsWith("Private/")) => new WordIndex(new FakeVault(notes), { shouldIndex });

beforeAll(() => {
	(globalThis as unknown as { window: unknown }).window ??= globalThis;
});

describe("the closest notes by words", () => {
	it("are the ones that share the note's telling words, with those words and the section that has them", async () => {
		const near = await byWords(NOTES).near("Projects/Chess Robot.md", 10);
		expect(near?.map((n) => n.path)).toEqual(["Projects/Power.md"]);
		expect(near?.[0].heading).toBe("Supply");
		expect(new Set(near?.[0].shared)).toEqual(new Set(["gantry", "supply", "brownouts"]));
	});

	it("never include an excluded note, the note itself, or one that is skipped", async () => {
		const words = byWords(NOTES);
		expect(await words.near("Private/Diary.md", 10)).toBeNull();
		expect(await words.near("Nowhere.md", 10)).toBeNull();
		expect(await words.near("Projects/Chess Robot.md", 10, (p) => p === "Projects/Power.md")).toEqual([]);
	});

	it("are found for a note that could not be read before: whoever has it open can read it", async () => {
		const path = "Projects/Power.md";
		const vault = new FakeVault(NOTES);
		const read = vault.read.bind(vault);
		let held = true;
		const reads: string[] = [];
		vault.read = async (p: string) => {
			reads.push(p);
			if (held && p === path) throw new Error("EBUSY: resource busy or locked");
			return read(p);
		};
		const shouldIndex = (p: string) => !p.startsWith("Private/");
		const list = async (words: WordIndex, of = path) => (await words.near(of, 10))?.map((n) => n.path);
		const words = new WordIndex(vault, { shouldIndex });
		// Held still, that is said, and not that no note has anything in common with it.
		await expect(words.near(path, 10)).rejects.toThrow("EBUSY");
		held = false;
		// (No search tries it for a minute.)
		expect(await words.search("brownouts happened", 5)).toHaveLength(1);
		expect(await list(words)).toEqual(["Projects/Chess Robot.md"]);
		// What the search index could not read: it is told, once, and the others are left alone.
		const told: string[] = [];
		const beside = new WordIndex(vault, { shouldIndex, cannotBeRead: (n) => n.path === path || n.path === "Ideas/Lamp.md", canBeRead: (p) => void told.push(p) });
		reads.length = 0;
		expect(await list(beside)).toEqual(["Projects/Chess Robot.md"]);
		expect(await list(beside)).toEqual(["Projects/Chess Robot.md"]);
		expect(await list(beside, "Projects/Chess Robot.md")).toEqual([path]);
		expect(await list(beside, "Private/Diary.md")).toBeUndefined();
		expect(told).toEqual([path]);
		expect(reads.filter((p) => p === path)).toHaveLength(1);
		expect(reads).not.toContain("Ideas/Lamp.md");
		expect(reads).not.toContain("Private/Diary.md");
	});

	it("do not count what every note has, in whatever language", async () => {
		const near = await byWords({
			"Wien.md": "Der Zug nach Wien ist immer voll und der Kaffee ist teuer.",
			"Graz.md": "Der Bus nach Graz ist immer leer und der Tee ist billig.",
			"Kaffee.md": "Der Kaffee aus Wien ist immer stark und die Tasse ist klein.",
			"Berg.md": "Der Weg auf den Berg ist immer steil und der Wind ist kalt.",
			"See.md": "Der Weg um den See ist immer eben und das Wasser ist kalt.",
		}).near("Wien.md", 1);
		expect(near?.map((n) => n.path)).toEqual(["Kaffee.md"]);
		expect(near?.[0].shared?.slice(0, 2).sort()).toEqual(["kaffee", "wien"]);
	});

	it("put a subject both notes have before the many words of a shared template", async () => {
		const form = (title: string, body: string) => `# ${title}\n\n## Summary\n\n${body}\n\nStatus draft. Reviewed by nobody. Priority normal. Category general. Audience friends.\n`;
		const notes: Record<string, string> = {
			"A.md": form("A", "Turbines and their blades in cold water."),
			"Blades.md": "Turbines lose their blades to sand.",
			...Object.fromEntries(["Tea", "Cats", "Maps", "Rope", "Ink"].map((x) => [`${x}.md`, form(x, `All about ${x.toLowerCase()} and nothing else.`)])),
			...Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`Other ${i}.md`, `Entry number ${i} on something unlike the rest, item${i} thing${i}.`])),
		};
		expect((await byWords(notes).near("A.md", 3))?.[0].path).toBe("Blades.md");
	});

	it("follow an edit", async () => {
		const vault = new FakeVault(NOTES);
		const words = new WordIndex(vault, { shouldIndex: () => true });
		expect((await words.near("Ideas/Lamp.md", 10))?.map((n) => n.path)).not.toContain("Recipes/Soup.md");
		await vault.modify("Ideas/Lamp.md", "Lentils and cumin under a lamp.");
		expect((await words.near("Ideas/Lamp.md", 10))?.map((n) => n.path)).toContain("Recipes/Soup.md");
	});
});

async function semantic(excluded: string[] = []) {
	const vault = new FakeVault(NOTES);
	let saved: IndexData | null = null;
	const index = new SemanticIndex(new FakeOllama([]).asClient(), vault, { load: async () => saved, save: async (d) => void (saved = d) }, { getModel: () => "nomic-embed-text", isEnabled: () => true, shouldIndex: (p) => !excluded.some((e) => p.startsWith(e)) });
	await index.syncAll();
	return { vault, index };
}

describe("the closest notes by meaning", () => {
	it("are ranked by the cosine of the notes' vectors, as /related scores them, without asking the model", async () => {
		const { index } = await semantic();
		const vectors = index.noteVectors();
		const own = vectors.get("Projects/Chess Robot.md")!;
		const expected = [...vectors].filter(([p]) => p !== "Projects/Chess Robot.md").map(([p, v]) => ({ p, s: cosine(own, v) })).sort((a, b) => b.s - a.s);
		const near = (await index.nearNotes("Projects/Chess Robot.md", 10))!;
		expect(near.map((n) => n.path)).toEqual(expected.map((e) => e.p));
		near.forEach((n, i) => expect(n.score).toBeCloseTo(expected[i].s, 5));
		// Asked again, from what was kept the first time.
		expect(await index.nearNotes("Projects/Chess Robot.md", 10)).toEqual(near);
	});

	it("leave out what is excluded or skipped, and there is no list for a note the index does not have", async () => {
		const excluded: string[] = [];
		const { index } = await semantic(excluded);
		excluded.push("Private/");
		const near = (await index.nearNotes("Projects/Chess Robot.md", 3, (p) => p.startsWith("Recipes/")))!;
		expect(near.map((n) => n.path).sort()).toEqual(["Ideas/Lamp.md", "Projects/Power.md"]);
		expect(await index.nearNotes("Private/Diary.md", 3)).toBeNull();
		expect(await index.nearNotes("New.md", 3)).toBeNull();
	});
});

describe("what the panel lists", () => {
	it("skips daily notes, the conventions note, the prompts and a name no link can carry", () => {
		const skip = nearSkip({ dailyFolder: "Daily", conventions: "AGENT.md", promptsFolder: "Prompts/" });
		expect(["Daily/2026-12-24.md", "AGENT.md", "Prompts/Translate.md", "C# notes.md", "Vault Suggestions.md"].map(skip)).toEqual([true, true, true, true, true]);
		expect(["Projects/Power.md", "Prompts for writing.md"].map(skip)).toEqual([false, false]);
		expect(nearSkip({ promptsFolder: "" })("Projects/Power.md")).toBe(false);
	});

	it("knows links in both directions, by heading and by alias", () => {
		const vault = new FakeVault({ "A.md": "[[B#Part|b]] and [[Gone]]", "B.md": "", "C.md": "see [[A]]", "D.md": "" });
		expect([...linkedWith(vault, "A.md")].sort()).toEqual(["B.md", "C.md"]);
	});

	it("shows a percentage by meaning, and the shared words with their part of the passage otherwise", () => {
		const found = { path: "B.md", score: 0.7312, heading: "Part", crumb: "Part", text: `${"filler ".repeat(60)}the **gantry** supply` };
		expect(nearList("A.md", "meaning", [found], new Set(["B.md"])).rows[0]).toMatchObject({ percent: 73, shared: [], linked: true });
		const row = nearList("A.md", "words", [{ ...found, score: 41, shared: ["gantry", "supply"] }], new Set()).rows[0];
		expect(row).toMatchObject({ percent: null, shared: ["gantry", "supply"], linked: false });
		expect(row.snippet).toContain("the gantry supply");
	});

	it("keeps the selected words in the link when it can", () => {
		expect(linkAlias("", "Power")).toEqual({});
		expect(linkAlias("Power", "Power")).toEqual({});
		expect(linkAlias("the supply", "Power")).toEqual({ alias: "the supply" });
		expect([" the supply", "two\nlines", "a|b", "[[Power]]"].map((s) => linkAlias(s, "Power"))).toEqual([null, null, null, null]);
	});
});

describe("the plugin", () => {
	const plugin = (index: unknown, settings: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) => {
		const vault = new FakeVault(NOTES);
		return bare(LocalVaultAgentPlugin, {
			settings: { semanticSearch: true, excludedFolders: ["Private"], conventionsNote: "", promptsFolder: "Prompts", ...settings },
			vault,
			index,
			words: new WordIndex(vault, { shouldIndex: (p) => !p.startsWith("Private/") }),
			dailyFolder: "",
			...extra,
		});
	};

	it("goes by meaning when the index holds the vault, and by words until then or for a note it lacks", async () => {
		const { index } = await semantic(["Private/"]);
		expect((await plugin(index).nearNotes("Projects/Chess Robot.md"))?.kind).toBe("meaning");
		const half = { whole: false, nearNotes: () => { throw new Error("half an index was asked"); }, status: () => ({ building: true, indexedFiles: 2, pending: 4 }) };
		expect((await plugin(half).nearNotes("Projects/Chess Robot.md"))?.kind).toBe("words");
		expect(plugin(half).meaningSearch()).toEqual({ done: 2, total: 6 });
		expect((await plugin({ whole: true, nearNotes: async () => null }).nearNotes("Projects/Chess Robot.md"))?.kind).toBe("words");
		expect((await plugin(index, { semanticSearch: false }).nearNotes("Projects/Chess Robot.md"))?.kind).toBe("words");
		expect(plugin(index).meaningSearch()).toBe("on");
		expect(plugin(index, { semanticSearch: false }).meaningSearch()).toBe("off");
	});

	it("says that notes are being read by meaning only while they are", async () => {
		// Fifteen notes of which the server refuses one: more than one in twenty, and nothing more will come.
		const vault = new FakeVault(Object.fromEntries(Array.from({ length: 15 }, (_, i) => [`N${i}.md`, `Note ${i} is about subject${i}.`])));
		const words = new FakeOllama([]);
		let no: ((texts: string[]) => boolean) | null = (texts) => texts.some((x) => x.includes("subject7."));
		const embed = async (model: string, texts: string[]) => {
			if (no?.(texts)) throw new OllamaError("unsupported value: NaN", 500);
			return words.embed(model, texts);
		};
		const make = () => new SemanticIndex({ embed } as never, vault, { load: async () => null, save: async () => undefined }, { getModel: () => "fake", isEnabled: () => true, shouldIndex: () => true });
		const index = make();
		await index.syncAll();
		expect(index.whole).toBe(false);
		expect(plugin(index).meaningSearch()).toEqual({ leftOut: 1 });
		// All of them, in a vault that is as small.
		no = (texts) => texts.some((x) => x.includes("subject"));
		const none = make();
		await none.syncAll();
		expect(plugin(none).meaningSearch()).toEqual({ leftOut: 15 });
		// The server went away in the middle.
		no = null;
		let left = 5;
		const partly = new SemanticIndex({ embed: async (m: string, texts: string[]) => (left-- > 0 ? embed(m, texts) : Promise.reject(new OllamaError("Cannot reach it"))) } as never, vault, { load: async () => null, save: async () => undefined }, { getModel: () => "fake", isEnabled: () => true, shouldIndex: () => true });
		await partly.load();
		const pass = partly.syncAll();
		expect(plugin(partly).meaningSearch()).toEqual({ done: 0, total: 14 });
		await pass;
		expect(plugin(partly).meaningSearch()).toBe("stopped");
		await index.syncAll();
		expect(plugin(index).meaningSearch()).toBe("on");
	});

	it("has no list for a note in an excluded folder", async () => {
		expect(await plugin({ whole: false }).nearNotes("Private/Diary.md")).toBeNull();
	});

	it("puts the link at the cursor, over a selection that can be its text, and after one that cannot", () => {
		const done: string[] = [];
		let selection = "";
		let mode = "source";
		const view = { file: { path: "Projects/Chess Robot.md", basename: "Chess Robot" }, getMode: () => mode, editor: { getSelection: () => selection, replaceSelection: (x: string) => void done.push(`over ${x}`), replaceRange: (x: string) => void done.push(`after ${x}`), getCursor: () => ({ line: 0, ch: 3 }) } };
		const app = { vault: { getFileByPath: (p: string) => (NOTES[p] ? { path: p } : null) }, fileManager: { generateMarkdownLink: (f: { path: string }, _s: string, _p: string, alias?: string) => `[[${f.path.replace(/^.*\/|\.md$/g, "")}${alias ? `|${alias}` : ""}]]` } };
		const p = plugin({}, {}, { app });
		vi.spyOn(p, "activeEditorView").mockReturnValue(view as never);
		p.insertLinkTo("Projects/Power.md");
		selection = "the supply";
		p.insertLinkTo("Projects/Power.md");
		selection = "two\nlines";
		p.insertLinkTo("Projects/Power.md");
		p.insertLinkTo("Projects/Gone.md");
		mode = "preview";
		p.insertLinkTo("Projects/Power.md");
		expect(done).toEqual(["over [[Power]]", "over [[Power|the supply]]", "after  [[Power]]"]);
	});
});
