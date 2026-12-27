import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { Agent, PRE_SEARCH_LIMIT, newConversation, type AgentConfig } from "../src/agent";
import { BusyGate } from "../src/busy";
import { headingTarget } from "../src/citations";
import { CARD_SNIPPET_CHARS, FIND_LIMIT, FIND_MAX, cardTarget, findLimit, findWords, foundBlock, foundKind, foundLinks, pathFilter, readFound, readablePassage, restoredFound } from "../src/found";
import { SemanticIndex, WHOLE_SHARE, type IndexData } from "../src/index";
import LocalVaultAgentPlugin from "../src/main";
import { HELP_TEXT, SLASH_COMMANDS, matchCommands, parseSlash } from "../src/mentions";
import { OllamaClient } from "../src/ollama";
import { toOpenAIMessages } from "../src/openai";
import { LexicalIndex, meaningfulTerms, weakMatch, wordPassages } from "../src/retrieval";
import { isExcluded } from "../src/settings";
import { describePassage } from "../src/tool-cards";
import { ALL_TOOLS, searchPassages } from "../src/tools";
import type { ChatMessage, FoundBlock, Passage, ToolContext } from "../src/types";
import { RETRY_MS, WordIndex } from "../src/word-index";
import { bare, FakeOllama, FakeVault, type Scripted } from "./fakes";

/**
 * Passages first: the cards the chat shows as soon as the plugin's own search has passages, the
 * `/find` command that shows nothing else, the search by words for a vault without an embedding
 * index, and the same search for other plugins. Nothing here asks a chat model for anything except
 * where a test says so, and there the model is the scripted stand-in.
 */

const NOTES = {
	"Projects/Chess Robot.md": "# Chess Robot\n\nThe robot plays chess on a wooden board.\n\n## Decisions\n\nSwitch the gantry supply to 24V after the brownouts in March.\n\n## Parts\n\nThe gantry belts are GT2, six millimetres wide.",
	"Projects/Greenhouse.md": "# Greenhouse\n\n## Watering\n\nThe pump runs for ten minutes at dawn.",
	"Ideas/Sensors.md": "Hall sensors are cheap and detect the chess pieces from below.",
	"Private/Diary.md": "# Diary\n\nThe gantry supply decision kept me awake. I told nobody about the zanzibar trip.",
};

/** A vault that lists nothing from an excluded folder, as the plugin's own does, and counts what is read. */
function vaultWith(notes: Record<string, string> = NOTES) {
	const excluded: string[] = [];
	const all = new FakeVault(notes);
	const reads: string[] = [];
	const vault = Object.assign(Object.create(all) as FakeVault, {
		listNotes: () => all.listNotes().filter((n) => !isExcluded(n.path, excluded)),
		exists: (p: string) => all.exists(p) && !isExcluded(p, excluded),
		read: async (p: string) => {
			reads.push(p);
			return all.read(p);
		},
	});
	const shouldIndex = (p: string) => p.endsWith(".md") && !isExcluded(p, excluded);
	return { all, vault, excluded, reads, shouldIndex };
}

describe("/find as a command", () => {
	it("is in the list with a description that says no model is involved", () => {
		const find = SLASH_COMMANDS.find((c) => c.id === "find");
		expect(find?.name).toBe("/find");
		expect(find?.description).toMatch(/no model/i);
		expect(matchCommands("fi").map((c) => c.id)).toEqual(["find"]);
		expect(parseSlash("/find gantry supply")?.id).toBe("find");
		expect(parseSlash("/FIND gantry")?.id).toBe("find");
		expect(parseSlash("/finder")).toBeNull();
	});

	it("takes the words after the command, and knows a message that is not the command", () => {
		expect(findWords("/find gantry supply")).toBe("gantry supply");
		expect(findWords("  /find   gantry\n supply  ")).toBe("gantry supply");
		expect(findWords("/Find 24V")).toBe("24V");
		expect(findWords("/find")).toBe("");
		expect(findWords("/find   ")).toBe("");
		expect(findWords("/finder x")).toBeNull();
		expect(findWords("please /find x")).toBeNull();
		expect(findWords("What did I decide?")).toBeNull();
	});
});

describe("the cards of found passages", () => {
	const passages: Passage[] = [
		{ path: "Projects/Chess Robot.md", heading: "Decisions", crumb: "Decisions", text: "Switch the gantry supply to 24V after the brownouts in March.", score: 0.8 },
		{ path: "School/Lectures - CSCI 406.md", heading: "Summary", crumb: "2026-09-10 › Summary", text: `${"Lead-in sentence that says little. ".repeat(12)}Strassen needs seven multiplications instead of eight. ${"And a long tail follows. ".repeat(12)}`, score: 0.7 },
		{ path: "Ideas/Sensors.md", heading: "", text: "Hall sensors are cheap.", score: 0.6 },
	];

	it("hold the note, the heading and a short excerpt around the question's words", () => {
		const block = foundBlock(passages, "How many multiplications does Strassen need?");
		expect(block?.kind).toBe("meaning");
		expect(block?.cards).toHaveLength(3);
		const [robot, lecture, sensors] = block!.cards;
		expect(robot).toEqual({ path: "Projects/Chess Robot.md", heading: "Decisions", snippet: "Switch the gantry supply to 24V after the brownouts in March." });
		// The heading path is kept beside the heading when it says more; the excerpt is where the words are, not the lead-in.
		expect(lecture.heading).toBe("Summary");
		expect(lecture.crumb).toBe("2026-09-10 › Summary");
		expect(lecture.snippet).toContain("seven multiplications");
		expect(lecture.snippet.length).toBeLessThanOrEqual(CARD_SNIPPET_CHARS + 2);
		expect(sensors.heading).toBe("");
		expect(describePassage(robot)).toEqual({ note: "Chess Robot", where: "Decisions" });
		expect(describePassage(lecture)).toEqual({ note: "Lectures - CSCI 406", where: "2026-09-10 › Summary" });
		expect(describePassage(sensors)).toEqual({ note: "Sensors", where: "" });
	});

	it("show the passage as it reads, not its Markdown", () => {
		expect(readablePassage("- 2026-10-14 — Switch from 12V to **24V** after brownouts ([[Daily/2026-10-14]]).")).toBe("• 2026-10-14 — Switch from 12V to 24V after brownouts (2026-10-14).");
		expect(readablePassage("See [[Projects/Hall Sensors|the sensors]], [[Ideas/Plan#Next steps]], [[#Log]] and ![[Pictures/board.png]].")).toBe("See the sensors, Plan › Next steps, Log and board.png.");
		expect(readablePassage("[The docs](https://example.org/a_(b)) and ![a chart](img/c.png \"C\")")).toBe("The docs and a chart");
		expect(readablePassage("- [ ] Email Lena\n- [x] Buy ==wire==\n1. [ ] Solder\n2. Test")).toBe("☐ Email Lena\n☑ Buy wire\n☐ Solder\n2. Test");
		expect(readablePassage("> quoted\n> > twice\n## A heading\nRun `npm test`. ^t21-29")).toBe("quoted\ntwice\nA heading\nRun npm test.");
		// What only looks like Markdown stays: arithmetic, comparisons, prices, names with an underscore.
		for (const plain of ["2 * 3 * 4 = 24", "a == b == c", "snake_case_name", "**unclosed", "x^2 + y^2", "~5 mm, ~~ 8 mm", "[1] and [2]", "C# and F#"]) expect(readablePassage(plain)).toBe(plain);
		// The words of the question are looked for in what is shown, so the excerpt still has them.
		const card = foundBlock([{ path: "a.md", heading: "", text: `${"[[Some/Long/Folder/Name|x]] ".repeat(30)}the **gantry** supply`, score: 1 }], "gantry supply")!.cards[0];
		expect(card.snippet).toContain("the gantry supply");
	});

	it("give the model the passage itself, marks and links included", async () => {
		const text = "Switch to **24V**, see [[Daily/2026-10-14]].";
		const vault = new FakeVault({ "a.md": `# A\n${text}` });
		const ctx = { vault, searchPassages: async () => [{ path: "a.md", heading: "A", text, score: 0.9 }], maxResultChars: 4000 } as unknown as ToolContext;
		expect(await searchPassages.execute({ query: "24V" }, ctx)).toContain(text);
	});

	it("are no block at all when nothing was found", () => {
		expect(foundBlock([], "anything")).toBeNull();
	});

	it("say which kind of search found them", () => {
		expect(foundKind(passages)).toBe("meaning");
		const byWords = passages.map((p) => ({ ...p, by: "words" as const }));
		expect(foundKind(byWords)).toBe("words");
		expect(foundBlock(byWords, "gantry")?.kind).toBe("words");
		// One passage ranked by meaning among them: the search was not by words alone.
		expect(foundKind([byWords[0], passages[1]])).toBe("meaning");
	});

	it("open the note at the heading the passage is under", () => {
		expect(headingTarget("Projects/Chess Robot.md", "Decisions")).toBe("Projects/Chess Robot#Decisions");
		expect(headingTarget("Ideas/Sensors.md", "")).toBe("Ideas/Sensors");
		// What a link cannot carry is left out of the heading, as in the citations.
		expect(headingTarget("A/B.md", "C# and [lists] | pipes ^carets")).toBe("A/B#C and lists pipes carets");
		const block = foundBlock(passages, "x")!;
		// The heading itself, not the path of headings above it: that is what a link to a heading takes.
		expect(cardTarget(block.cards[1])).toBe("School/Lectures - CSCI 406#Summary");
		expect(foundLinks(block)).toBe("[[Projects/Chess Robot#Decisions|Chess Robot › Decisions]], [[School/Lectures - CSCI 406#Summary|Lectures - CSCI 406 › 2026-09-10 › Summary]], [[Ideas/Sensors|Sensors]]");
	});

	it("come back from a saved chat as they were, and not at all from something that is no block", () => {
		const block = foundBlock(passages, "gantry supply")!;
		const saved = JSON.parse(JSON.stringify({ role: "assistant", content: "", found: block })) as ChatMessage;
		expect(restoredFound(saved, () => true)).toEqual(block);
		for (const bad of [undefined, null, "cards", 7, [], {}, { kind: "words" }, { cards: "x" }, { cards: [] }, { cards: [null, 3, {}, { path: "", snippet: "x" }, { path: "a.md" }, { path: 4, snippet: "x" }] }]) {
			expect(readFound(bad), JSON.stringify(bad)).toBeNull();
		}
		// What is usable in a damaged block is kept; an unknown kind is not passed on.
		expect(readFound({ kind: "magic", cards: [{ path: "a.md", snippet: "x", heading: 3, crumb: 4 }, null] })).toEqual({ kind: "meaning", cards: [{ path: "a.md", heading: "", snippet: "x" }] });
		expect(readFound({ kind: "words", cards: Array.from({ length: 500 }, (_, i) => ({ path: `n${i}.md`, heading: "", snippet: "x".repeat(5000) })) })?.cards).toHaveLength(20);
		expect(readFound({ kind: "words", cards: [{ path: "a.md", heading: "", snippet: "x".repeat(5000) }] })?.cards[0].snippet.length).toBeLessThanOrEqual(CARD_SNIPPET_CHARS * 3);
	});

	it("leave out, when a chat is restored, the cards of notes that are gone or excluded since", () => {
		const block = foundBlock(passages, "gantry")!;
		const message: ChatMessage = { role: "assistant", content: "", found: block };
		const kept = restoredFound(message, (p) => p !== "Ideas/Sensors.md");
		expect(kept?.cards.map((c) => c.path)).toEqual(["Projects/Chess Robot.md", "School/Lectures - CSCI 406.md"]);
		expect(kept?.kind).toBe("meaning");
		expect(restoredFound(message, () => false)).toBeNull();
		expect(restoredFound({ role: "assistant", content: "An answer." }, () => true)).toBeNull();
	});
});

describe("searching by words alone", () => {
	it("ranks sections by the question's words, at most so many from one note, and says the passages were found by words", () => {
		const lex = new LexicalIndex();
		const chunks: Record<string, { heading: string; crumb: string; text: string }[]> = {
			"Long.md": Array.from({ length: 6 }, (_, i) => ({ heading: `Part ${i}`, crumb: `Part ${i}`, text: `The gantry supply was measured again in part ${i}.` })),
			"Short.md": [{ heading: "Plan", crumb: "Plan", text: "A new gantry is planned." }],
			"Other.md": [{ heading: "", crumb: "", text: "Tomatoes go in after the last frost." }],
		};
		for (const [path, list] of Object.entries(chunks)) lex.setFile(path, list.map((c) => ({ heading: c.crumb, text: c.text })), path.replace(/\.md$/, ""));
		const chunkOf = (path: string, idx: number) => chunks[path]?.[idx];
		const hits = wordPassages(lex, "gantry supply", 5, 2, chunkOf);
		expect(hits.map((h) => h.path).sort()).toEqual(["Long.md", "Long.md", "Short.md"]);
		expect(hits.every((h) => h.by === "words")).toBe(true);
		// The score is the share of the question's words the passage has.
		expect(hits.find((h) => h.path === "Long.md")).toMatchObject({ score: 1, words: { matched: 2, terms: 2 } });
		expect(hits.find((h) => h.path === "Short.md")).toMatchObject({ score: 0.5, words: { matched: 1, terms: 2 }, heading: "Plan", text: "A new gantry is planned." });
		expect(hits[0].path).toBe("Long.md");
		expect(wordPassages(lex, "zeppelin", 5, 2, chunkOf)).toEqual([]);
		expect(wordPassages(lex, "gantry", 0, 2, chunkOf)).toEqual([]);
		expect(wordPassages(lex, "gantry", 5, 2, chunkOf, { skip: (p) => p === "Long.md" }).map((h) => h.path)).toEqual(["Short.md"]);
	});

	it("finds a day the question names in words, as the search by meaning does", () => {
		const lex = new LexicalIndex();
		const chunk = { heading: "Done", crumb: "Done", text: "Fixed the belt." };
		lex.setFile("Daily/2026-10-21.md", [{ heading: chunk.crumb, text: chunk.text }], "2026-10-21");
		const hits = wordPassages(lex, "What did I get done on October 21?", 3, 3, () => chunk, { now: new Date(2026, 10, 2) });
		expect(hits.map((h) => h.path)).toEqual(["Daily/2026-10-21.md"]);
	});

	it("reads a vault without an index once, finds the section, and asks no model", async () => {
		const { vault, reads, shouldIndex } = vaultWith();
		const words = new WordIndex(vault, { shouldIndex });
		expect(words.size).toBe(0);
		expect(reads).toEqual([]); // nothing is read before the first search
		const hits = await words.search("gantry supply", 3);
		expect(hits[0]).toMatchObject({ path: "Projects/Chess Robot.md", heading: "Decisions", crumb: "Decisions", text: "Switch the gantry supply to 24V after the brownouts in March.", by: "words", score: 1 });
		expect(reads.sort()).toEqual(Object.keys(NOTES).sort());
		expect(words.size).toBe(4);
		// A word that is only in the note's name finds the note's sections.
		expect((await words.search("greenhouse", 3)).map((h) => h.path)).toEqual(["Projects/Greenhouse.md"]);
		expect(await words.search("zeppelin", 3)).toEqual([]);
		// The second and third search read nothing: no note changed.
		expect(reads).toHaveLength(4);
	});

	it("reads only what changed since, and forgets a note that is gone", async () => {
		const { all, vault, reads, shouldIndex } = vaultWith();
		const words = new WordIndex(vault, { shouldIndex });
		await words.search("gantry", 3);
		reads.length = 0;
		await all.modify("Ideas/Sensors.md", "Hall sensors are cheap. The capybara mascot sits on the shelf.");
		await all.create("Ideas/New.md", "# New\n\nA marmot is not a capybara.");
		await all.trash("Projects/Greenhouse.md");
		expect((await words.search("capybara", 5)).map((h) => h.path).sort()).toEqual(["Ideas/New.md", "Ideas/Sensors.md"]);
		expect(reads.sort()).toEqual(["Ideas/New.md", "Ideas/Sensors.md"]);
		expect(await words.search("pump dawn", 5)).toEqual([]);
		expect(words.size).toBe(4);
		words.clear();
		expect(words.size).toBe(0);
		expect((await words.search("capybara", 5)).length).toBe(2);
	});

	it("never returns a note of an excluded folder: not when it was excluded from the start, and not from the next search after it is", async () => {
		const start = vaultWith();
		start.excluded.push("Private");
		const words = new WordIndex(start.vault, { shouldIndex: start.shouldIndex });
		expect((await words.search("gantry supply decision zanzibar", 10)).map((h) => h.path).filter((p) => p.startsWith("Private/"))).toEqual([]);
		expect(start.reads.filter((p) => p.startsWith("Private/"))).toEqual([]);

		const later = vaultWith();
		const index = new WordIndex(later.vault, { shouldIndex: later.shouldIndex });
		expect((await index.search("zanzibar", 5)).map((h) => h.path)).toEqual(["Private/Diary.md"]);
		later.excluded.push("private"); // compared without regard to case, like every other use of the setting
		expect(await index.search("zanzibar", 5)).toEqual([]);
		expect((await index.search("gantry supply decision", 10)).map((h) => h.path).filter((p) => p.startsWith("Private/"))).toEqual([]);
		expect(index.size).toBe(3);
		// Back in view when the folder is: read again.
		later.excluded.length = 0;
		expect((await index.search("zanzibar", 5)).map((h) => h.path)).toEqual(["Private/Diary.md"]);
	});

	it("does not return an excluded note even when the vault still lists it (the test the index makes is asked too)", async () => {
		const all = new FakeVault(NOTES);
		const words = new WordIndex(all, { shouldIndex: (p) => p.endsWith(".md") && !p.startsWith("Private/") });
		expect((await words.search("zanzibar gantry", 10)).map((h) => h.path).filter((p) => p.startsWith("Private/"))).toEqual([]);
	});

	it("searches only the notes it is told to, and survives a note that cannot be read", async () => {
		const { vault, shouldIndex } = vaultWith();
		const words = new WordIndex(vault, { shouldIndex });
		expect((await words.search("gantry", 10, 3, { only: (p) => p.startsWith("Private/") })).map((h) => h.path)).toEqual(["Private/Diary.md"]);
		expect(await words.search("gantry", 10, 3, { only: () => false })).toEqual([]);
		const broken = Object.assign(Object.create(vault) as FakeVault, {
			read: async (p: string) => {
				if (p === "Ideas/Sensors.md") throw new Error("refused");
				return vault.read(p);
			},
		});
		const second = new WordIndex(broken, { shouldIndex });
		expect((await second.search("gantry", 10)).length).toBeGreaterThan(0);
		expect(await second.search("hall sensors", 10)).toEqual([]);
	});

	it("tries a note that cannot be read again when it changed, or a minute later, and not with every search", async () => {
		const { all, vault, shouldIndex } = vaultWith();
		let held = true;
		let tried = 0;
		const read = vault.read.bind(vault);
		vault.read = async (p: string) => {
			if (p === "Ideas/Sensors.md" && ++tried && held) throw new Error("EBUSY: resource busy or locked");
			return read(p);
		};
		const clock = vi.spyOn(performance, "now").mockReturnValue(1000);
		try {
			const words = new WordIndex(vault, { shouldIndex });
			for (const query of ["gantry", "hall sensors", "pump"]) await words.search(query, 5);
			expect(tried).toBe(1);
			await all.modify("Ideas/Sensors.md", "Hall sensors, and a capybara.");
			await words.search("gantry", 5);
			await words.search("capybara", 5);
			expect(tried).toBe(2);
			held = false;
			clock.mockReturnValue(1000 + RETRY_MS - 1);
			expect(await words.search("capybara", 5)).toEqual([]);
			clock.mockReturnValue(1000 + RETRY_MS);
			expect((await words.search("capybara", 5)).map((h) => h.path)).toEqual(["Ideas/Sensors.md"]);
			expect(tried).toBe(3);
		} finally {
			clock.mockRestore();
		}
	});

	it("runs one comparison with the vault for searches made at the same moment", async () => {
		const { vault, reads, shouldIndex } = vaultWith();
		const words = new WordIndex(vault, { shouldIndex });
		const [a, b] = await Promise.all([words.search("gantry", 3), words.search("pump", 3)]);
		expect(a.length).toBeGreaterThan(0);
		expect(b.map((h) => h.path)).toEqual(["Projects/Greenhouse.md"]);
		expect(reads).toHaveLength(4);
	});
});

/** The embedding index over the same vault, with the stand-in for the embedding model. */
async function indexed(enabled = true) {
	const v = vaultWith();
	const ollama = new FakeOllama([]);
	let saved: IndexData | null = null;
	const on = { value: enabled };
	const index = new SemanticIndex(ollama.asClient(), v.vault, { load: async () => saved, save: async (d) => void (saved = d) }, {
		getModel: () => "nomic-embed-text",
		isEnabled: () => on.value,
		shouldIndex: v.shouldIndex,
	});
	if (enabled) await index.syncAll();
	return { ...v, ollama, index, on };
}

describe("the embedding index, asked by words or within some notes", () => {
	it("searches its own sections by words without asking the embedding model", async () => {
		const { index, ollama } = await indexed();
		const before = ollama.embedCalls.length;
		const hits = await index.searchWords("gantry supply", 3);
		expect(hits[0]).toMatchObject({ path: "Projects/Chess Robot.md", heading: "Decisions", by: "words", score: 1 });
		expect(ollama.embedCalls.length).toBe(before);
		expect(await index.searchWords("zeppelin", 3)).toEqual([]);
	});

	it("leaves an excluded folder out of the search by words from the moment the setting changes", async () => {
		const { index, excluded } = await indexed();
		expect((await index.searchWords("zanzibar", 5)).map((h) => h.path)).toEqual(["Private/Diary.md"]);
		excluded.push("Private");
		index.scopeChanged();
		expect(await index.searchWords("zanzibar", 5)).toEqual([]);
		expect((await index.searchWords("gantry supply decision", 10)).filter((h) => h.path.startsWith("Private/"))).toEqual([]);
	});

	it("narrows both searches to the notes asked for", async () => {
		const { index } = await indexed();
		const only = (p: string) => p.startsWith("Projects/");
		const meaning = await index.searchPassages("gantry supply decision", 10, 3, undefined, { only });
		expect(meaning.length).toBeGreaterThan(0);
		expect(meaning.every((p) => p.path.startsWith("Projects/"))).toBe(true);
		expect((await index.searchPassages("gantry supply decision", 10, 3, undefined, { only, lexical: false })).every((p) => p.path.startsWith("Projects/"))).toBe(true);
		expect((await index.searchWords("gantry", 10, 3, { only })).every((p) => p.path.startsWith("Projects/"))).toBe(true);
		expect(await index.searchPassages("gantry", 10, 3, undefined, { only: () => false })).toEqual([]);
		// Without the option nothing changed: the private note is found as before.
		expect((await index.searchPassages("zanzibar", 10)).some((p) => p.path === "Private/Diary.md")).toBe(true);
	});

	it("has nothing to search by words when it is switched off or empty", async () => {
		const { index } = await indexed(false);
		expect(await index.searchWords("gantry", 3)).toEqual([]);
	});
});

describe("which notes a search within some paths covers", () => {
	it("takes a note's path with or without .md, and a folder with everything in it", () => {
		const only = pathFilter(["Projects/Chess Robot.md", "Ideas/Sensors", "/School/Lectures/", "daily\\2026"])!;
		expect(only("Projects/Chess Robot.md")).toBe(true);
		expect(only("projects/chess robot.md")).toBe(true);
		expect(only("Ideas/Sensors.md")).toBe(true);
		expect(only("School/Lectures/CSCI 406.md")).toBe(true);
		expect(only("School/Lectures/Deep/Week 1.md")).toBe(true);
		expect(only("Daily/2026/01.md")).toBe(true);
		expect(only("Projects/Greenhouse.md")).toBe(false);
		// A folder is a whole folder name, not the beginning of one.
		expect(only("School/Lectures 2/x.md")).toBe(false);
		expect(only("Ideas/Sensors 2.md")).toBe(false);
	});

	it("is no test at all without a list, and matches nothing for a list with nothing in it", () => {
		expect(pathFilter(undefined)).toBeUndefined();
		expect(pathFilter("Projects")).toBeUndefined();
		expect(pathFilter([])!("Projects/Chess Robot.md")).toBe(false);
		expect(pathFilter(["", "  ", 4, null])!("Projects/Chess Robot.md")).toBe(false);
	});

	it("keeps a limit between one and twenty", () => {
		expect(findLimit(undefined)).toBe(FIND_LIMIT);
		expect(findLimit("9")).toBe(FIND_LIMIT);
		expect(findLimit(Number.NaN)).toBe(FIND_LIMIT);
		expect(findLimit(3)).toBe(3);
		expect(findLimit(3.9)).toBe(3);
		expect(findLimit(0)).toBe(1);
		expect(findLimit(-4)).toBe(1);
		expect(findLimit(500)).toBe(FIND_MAX);
		expect(findLimit(undefined, 4)).toBe(4);
	});
});

/** The plugin's own search and its API method on a stand-in for the plugin: the index, the word index and the gate are the real ones. */
async function plugin(enabled = true) {
	const base = await indexed(enabled);
	const words = new WordIndex(base.vault, { shouldIndex: base.shouldIndex });
	const proto = LocalVaultAgentPlugin.prototype;
	const p = {
		index: base.index,
		words,
		busy: new BusyGate(),
		settings: { embeddingModel: "nomic-embed-text" },
		findPassages: proto.findPassages,
		searchPassagesForPlugins: proto.searchPassagesForPlugins,
		// Neither may be touched: a search of the plugin's own asks no chat model.
		get agent(): never {
			throw new Error("the agent was asked");
		},
		get client(): never {
			throw new Error("the model client was asked");
		},
	};
	const find = (query: string, opts?: Parameters<typeof proto.findPassages>[1]) => proto.findPassages.call(p as unknown as LocalVaultAgentPlugin, query, opts);
	const api = (query: string, opts?: { paths?: string[]; limit?: number }) => proto.searchPassagesForPlugins.call(p as unknown as LocalVaultAgentPlugin, query, opts);
	return { ...base, p, words, find, api };
}

describe("the plugin's own search", () => {
	it("goes by meaning and words with the embedding index, and asks the embedding model once and no chat model", async () => {
		const { find, ollama } = await plugin();
		const before = ollama.embedCalls.length;
		const res = await find("What did I decide about the gantry supply?", { limit: 3 });
		expect(res.kind).toBe("meaning");
		expect(res.passages.length).toBeGreaterThan(0);
		expect(res.passages.length).toBeLessThanOrEqual(3);
		expect(res.passages.every((p) => p.by === undefined)).toBe(true);
		expect(ollama.embedCalls.length).toBe(before + 1);
		expect(ollama.requests).toEqual([]);
	});

	it("goes by words alone without an embedding index, reading the vault itself and asking no model at all", async () => {
		const { find, ollama, words } = await plugin(false);
		const res = await find("gantry supply");
		expect(res.kind).toBe("words");
		expect(res.passages[0]).toMatchObject({ path: "Projects/Chess Robot.md", heading: "Decisions", by: "words" });
		expect(ollama.embedCalls).toEqual([]);
		expect(ollama.requests).toEqual([]);
		expect(words.size).toBe(4);
		expect(await find("zeppelin")).toEqual({ passages: [], kind: "words" });
		expect(await find("   ")).toEqual({ passages: [], kind: "words" });
	});

	it("goes by words, over what the index already holds, when the embedding model must not be asked or does not answer", async () => {
		const { find, ollama, words, index } = await plugin();
		const before = ollama.embedCalls.length;
		const busy = await find("gantry supply", { wordsOnly: true });
		expect(busy.kind).toBe("words");
		expect(busy.passages[0]).toMatchObject({ path: "Projects/Chess Robot.md", heading: "Decisions", by: "words" });
		expect(ollama.embedCalls.length).toBe(before);
		// The vault was not read a second time for it.
		expect(words.size).toBe(0);
		// The embedding server is down: the same passages, by words, instead of nothing.
		(ollama as unknown as { embed: () => Promise<number[][]> }).embed = async () => {
			throw new Error("connection refused");
		};
		const down = await find("gantry supply");
		expect(down.kind).toBe("words");
		expect(down.passages[0].path).toBe("Projects/Chess Robot.md");
		expect(index.ready).toBe(true);
	});

	it("lets go of what it read for the words alone once the embedding index is there", async () => {
		const { find, words, index, ollama } = await plugin();
		// As after searches made before the index was built.
		await words.search("gantry", 3);
		expect(words.size).toBe(4);
		expect(index.ready).toBe(true);
		const res = await find("gantry supply");
		expect(res.kind).toBe("meaning");
		expect(words.size).toBe(0);
		expect(ollama.requests).toEqual([]);
	});

	it("respects the excluded folders both ways, from the moment the setting changes", async () => {
		const withIndex = await plugin();
		expect((await withIndex.find("zanzibar trip nobody", { limit: 20 })).passages.some((p) => p.path === "Private/Diary.md")).toBe(true);
		withIndex.excluded.push("Private");
		withIndex.index.scopeChanged();
		for (const wordsOnly of [false, true]) {
			const res = await withIndex.find("zanzibar trip nobody gantry supply", { limit: 20, wordsOnly });
			expect(res.passages.length, String(wordsOnly)).toBeGreaterThan(0);
			expect(res.passages.filter((p) => p.path.startsWith("Private/")), String(wordsOnly)).toEqual([]);
		}
		const without = await plugin(false);
		expect((await without.find("zanzibar")).passages.map((p) => p.path)).toEqual(["Private/Diary.md"]);
		without.excluded.push("Private");
		expect((await without.find("zanzibar")).passages).toEqual([]);
		expect((await without.find("gantry supply decision", { limit: 20 })).passages.filter((p) => p.path.startsWith("Private/"))).toEqual([]);
	});
});

describe("searchPassages for other plugins", () => {
	it("is on the public api object, which is still version 1", () => {
		const source = readFileSync(resolve(__dirname, "../src/main.ts"), "utf8");
		const api = /this\.api = \{([\s\S]*?)\n\t\t\};/.exec(source)?.[1] ?? "";
		expect(api).toMatch(/version: 1,/);
		expect(api).toMatch(/openChatAbout:/);
		expect(api).toMatch(/searchPassages: \(query, opts\) => this\.searchPassagesForPlugins\(query, opts\),/);
	});

	it("returns path, heading, text and score, and nothing else", async () => {
		const { api, ollama } = await plugin();
		const out = await api("gantry supply decision");
		expect(out.length).toBeGreaterThan(0);
		expect(out.length).toBeLessThanOrEqual(FIND_LIMIT);
		for (const p of out) {
			expect(Object.keys(p).sort()).toEqual(["heading", "path", "score", "text"]);
			expect(typeof p.path).toBe("string");
			expect(typeof p.heading).toBe("string");
			expect(typeof p.text).toBe("string");
			expect(typeof p.score).toBe("number");
		}
		expect(out.some((p) => p.path === "Projects/Chess Robot.md" && p.heading === "Decisions" && p.text.includes("24V"))).toBe(true);
		expect(ollama.requests).toEqual([]);
	});

	it("works without an embedding index, with the same shape", async () => {
		const { api, ollama } = await plugin(false);
		const out = await api("gantry supply");
		expect(out[0]).toEqual({ path: "Projects/Chess Robot.md", heading: "Decisions", text: "Switch the gantry supply to 24V after the brownouts in March.", score: 1 });
		expect(ollama.embedCalls).toEqual([]);
		expect(await api("zeppelin")).toEqual([]);
	});

	it("takes a limit and a list of notes or folders", async () => {
		const { api } = await plugin(false);
		expect(await api("gantry", { limit: 1 })).toHaveLength(1);
		expect((await api("gantry", { limit: 1000 })).length).toBeLessThanOrEqual(FIND_MAX);
		expect((await api("gantry", { paths: ["Private"] })).map((p) => p.path)).toEqual(["Private/Diary.md"]);
		expect((await api("gantry", { paths: ["Projects/Chess Robot.md"], limit: 20 })).every((p) => p.path === "Projects/Chess Robot.md")).toBe(true);
		expect(await api("gantry", { paths: [] })).toEqual([]);
		const withIndex = await plugin();
		const inProjects = await withIndex.api("gantry supply decision", { paths: ["Projects"], limit: 20 });
		expect(inProjects.length).toBeGreaterThan(0);
		expect(inProjects.every((p) => p.path.startsWith("Projects/"))).toBe(true);
	});

	it("applies the same exclusions, also to a path that is asked for by name", async () => {
		for (const enabled of [true, false]) {
			const { api, excluded, index } = await plugin(enabled);
			excluded.push("Private");
			index.scopeChanged();
			expect((await api("zanzibar trip nobody gantry", { limit: 20 })).filter((p) => p.path.startsWith("Private/")), String(enabled)).toEqual([]);
			expect(await api("zanzibar", { paths: ["Private"] }), String(enabled)).toEqual([]);
			expect(await api("zanzibar", { paths: ["Private/Diary.md"] }), String(enabled)).toEqual([]);
		}
	});

	it("does not ask even the embedding model while a turn or a job has the chat model", async () => {
		const { api, ollama, p } = await plugin();
		const before = ollama.embedCalls.length;
		const lease = p.busy.acquire("job", "Weekly digest")!;
		const during = await api("gantry supply");
		expect(during[0].path).toBe("Projects/Chess Robot.md");
		expect(ollama.embedCalls.length).toBe(before);
		lease.release();
		await api("gantry supply");
		expect(ollama.embedCalls.length).toBe(before + 1);
	});

	it("answers a call that is no query with nothing", async () => {
		const { api } = await plugin(false);
		expect(await api(undefined as unknown as string)).toEqual([]);
		expect(await api("")).toEqual([]);
	});
});

const config: AgentConfig = { model: "fake", numCtx: 8192, temperature: 0, think: undefined, keepAlive: "1m", maxIterations: 4, maxToolResultChars: 4000, autoApprove: false, autoContinue: false, extraSystemPrompt: "", citations: "off" };
const QUESTION = "What did I decide about the power supply?";
const PASSAGE: Passage = { path: "Projects/Chess Robot.md", heading: "Decisions", crumb: "Decisions", text: "Switch the gantry supply to 24V after the brownouts in March.", score: 0.8 };

function agentWith(turns: Scripted[], passages: Passage[] | ((q: string, limit: number) => Promise<Passage[]>), cfg: Partial<AgentConfig> = {}) {
	const vault = new FakeVault(NOTES);
	const ollama = new FakeOllama(turns);
	const agent = new Agent({
		client: ollama.asClient(),
		vault,
		tools: ALL_TOOLS,
		search: async () => [],
		searchPassages: typeof passages === "function" ? passages : async () => passages,
		approve: async () => "approve",
		getConfig: () => ({ ...config, ...cfg }),
	});
	return { agent, ollama, vault };
}

describe("the passages the agent's own search found", () => {
	it("are shown before the model is asked, and so before its first token", async () => {
		const { agent, ollama } = agentWith([{ content: "You moved the gantry to 24V." }], [PASSAGE]);
		const events: string[] = [];
		let block: FoundBlock | null = null;
		let requestsWhenFound = -1;
		await agent.run(newConversation(), QUESTION, {
			onToolDone: (c) => events.push(`done ${c.function.name}`),
			onFound: (b) => {
				block = b;
				requestsWhenFound = ollama.requests.length;
				events.push("found");
			},
			onStatus: (s) => events.push(`status ${s}`),
			onAssistantDelta: () => events.push("token"),
		});
		expect(requestsWhenFound).toBe(0);
		expect(ollama.requests).toHaveLength(1);
		expect(events.slice(0, 4)).toEqual(["done search_passages", "found", "status Thinking…", "token"]);
		expect(events.indexOf("found")).toBeLessThan(events.indexOf("token"));
		expect(events.filter((e) => e === "found")).toHaveLength(1);
		expect(block).toEqual({ kind: "meaning", cards: [{ path: "Projects/Chess Robot.md", heading: "Decisions", snippet: "Switch the gantry supply to 24V after the brownouts in March." }] });
	});

	it("add nothing to what the model is sent", async () => {
		const { agent, ollama } = agentWith([{ content: "24V." }, { content: "24V." }], [PASSAGE]);
		const conv = newConversation();
		await agent.run(conv, QUESTION, { onFound: () => undefined });
		const sent = ollama.requests[0].messages;
		expect(sent.map((m) => m.role)).toEqual(["system", "user", "assistant", "tool"]);
		// The user's message is the question and the line of state the agent always adds; the tool
		// message is the search result as the tool wrote it. No message more, no text more.
		expect(sent[1].content.startsWith(`${QUESTION}\n\n[State when this message was sent — `)).toBe(true);
		expect(sent[2].content).toBe("");
		const ctx = { vault: new FakeVault(NOTES), search: async () => [], searchPassages: async () => [PASSAGE], maxResultChars: config.maxToolResultChars } as unknown as ToolContext;
		expect(sent[3].content).toBe(await searchPassages.execute({ query: QUESTION, limit: PRE_SEARCH_LIMIT }, ctx));
		expect(sent[0].content).not.toMatch(/Found in your notes/);

		// The cards ride on the message for the chat to draw, and are not in the request as either
		// server is given it: Ollama's and an OpenAI-compatible one's.
		expect(sent[2].found?.cards).toHaveLength(1);
		const bodies: string[] = [];
		const wire = new OllamaClient(
			() => "http://x/",
			((_url: string | URL | Request, init?: RequestInit) => {
				bodies.push(String(init?.body));
				return Promise.resolve(new Response(`${JSON.stringify({ message: { role: "assistant", content: "ok" }, done: true, done_reason: "stop" })}\n`));
			}) as typeof fetch,
		);
		await wire.chat({ model: "fake", messages: sent });
		const openai = JSON.stringify(toOpenAIMessages(sent));
		for (const body of [bodies[0], openai]) {
			expect(body).toContain("Switch the gantry supply to 24V"); // in the tool result, where it belongs
			expect(body).not.toMatch(/"found"|"cards"|"snippet"|"aside"/);
			// Once, in the tool result: the passage is not sent a second time as a card.
			expect(body.split("Switch the gantry supply to 24V").length - 1).toBe(1);
		}
		const withoutCards = sent.map((m) => {
			const { found: _found, ...rest } = m;
			return rest;
		});
		expect(JSON.stringify(toOpenAIMessages(sent))).toBe(JSON.stringify(toOpenAIMessages(withoutCards)));

		// The next message of the same chat: still nothing of the cards.
		await agent.run(conv, "And when was that?", {});
		expect(JSON.stringify(toOpenAIMessages(ollama.requests[1].messages))).not.toMatch(/"found"|"snippet"/);
	});

	it("stay with the conversation, so a restored chat can draw them again", async () => {
		const { agent } = agentWith([{ content: "24V." }], [PASSAGE]);
		const conv = newConversation();
		await agent.run(conv, QUESTION, {});
		expect(conv.messages.map((m) => m.role)).toEqual(["user", "assistant", "tool", "assistant"]);
		expect(conv.messages[1].found?.kind).toBe("meaning");
		// As main.ts saves the chat and reads it back.
		const restored = JSON.parse(JSON.stringify({ messages: conv.messages })).messages as ChatMessage[];
		expect(restoredFound(restored[1], () => true)).toEqual({ kind: "meaning", cards: [{ path: "Projects/Chess Robot.md", heading: "Decisions", snippet: PASSAGE.text }] });
		expect(restored.filter((m) => m.found)).toHaveLength(1);
		expect(restoredFound(restored[3], () => true)).toBeNull();
	});

	it("are not shown when the search found nothing, was not run, or was another kind of search", async () => {
		const cases: [string, Passage[], Partial<AgentConfig>, string][] = [
			["nothing found", [], {}, QUESTION],
			["switched off", [PASSAGE], { preSearch: false }, QUESTION],
			["a request to change something", [PASSAGE], {}, "Add a line about wiring to the chess robot note"],
			["a question about the vault's structure", [PASSAGE], {}, "How many notes are in Projects?"],
		];
		for (const [name, passages, cfg, text] of cases) {
			const { agent } = agentWith([{ content: "ok" }], passages, cfg);
			const conv = newConversation();
			let found = 0;
			await agent.run(conv, text, { onFound: () => found++ });
			expect(found, name).toBe(0);
			expect(conv.messages.some((m) => m.found), name).toBe(false);
		}
		// Open tasks are answered by a grep, not by passages: a tool card, no block of passages.
		const vault = new FakeVault({ "Projects/Plan.md": "# Plan\n\n- [ ] order the belts\n" });
		const ollama = new FakeOllama([{ content: "One." }]);
		const agent = new Agent({ client: ollama.asClient(), vault, tools: ALL_TOOLS, search: async () => [], searchPassages: async () => [PASSAGE], approve: async () => "approve", getConfig: () => config });
		const conv = newConversation();
		let found = 0;
		await agent.run(conv, "Which tasks are still open?", { onFound: () => found++ });
		expect(conv.messages[1].tool_calls?.[0].function.name).toBe("grep_vault");
		expect(found).toBe(0);
		expect(conv.messages.some((m) => m.found)).toBe(false);
	});

	it("are as many as the model was given, when not every passage fitted", async () => {
		const long = (i: number): Passage => ({ path: `Notes/N${i}.md`, heading: `H${i}`, crumb: `H${i}`, text: `Passage ${i}. ${"word ".repeat(400)}`, score: 0.9 - i / 10 });
		const { agent, ollama } = agentWith([{ content: "ok" }], [long(0), long(1), long(2), long(3)], { maxToolResultChars: 1500 });
		let block: FoundBlock | null = null;
		await agent.run(newConversation(), QUESTION, { onFound: (b) => (block = b) });
		const given = Number(/^(\d+) passage/.exec(ollama.requests[0].messages[3].content)?.[1]);
		expect(given).toBeGreaterThan(0);
		expect(given).toBeLessThan(4);
		expect((block as FoundBlock | null)?.cards.map((c) => c.path)).toEqual(Array.from({ length: given }, (_, i) => `Notes/N${i}.md`));
	});

	it("come from the search by words when there is no embedding index, and the block and the model are both told", async () => {
		const { vault, shouldIndex } = vaultWith();
		const words = new WordIndex(vault, { shouldIndex });
		// What main.ts gives the agent when the embedding index is not ready.
		const { agent, ollama } = agentWith([{ content: "You moved the gantry supply to 24V." }], (q, limit) => words.search(q, limit));
		const conv = newConversation();
		let block: FoundBlock | null = null;
		await agent.run(conv, "What did I decide about the gantry supply?", { onFound: (b) => (block = b) });
		const found = block as FoundBlock | null;
		expect(found?.kind).toBe("words");
		expect(found?.cards[0]).toMatchObject({ path: "Projects/Chess Robot.md", heading: "Decisions" });
		expect(found?.cards[0].snippet).toContain("24V");
		// One model call, with the passages in hand: the search before the first reply works without embeddings.
		expect(ollama.requests).toHaveLength(1);
		const result = ollama.requests[0].messages[3].content;
		expect(result).toMatch(/^\d+ passages?, best first/);
		expect(result).toMatch(/found by matching the question's words only/);
		expect(result).not.toMatch(/None of these is a close match/);
		expect(result).toContain("Switch the gantry supply to 24V");
		expect(conv.messages[1].found?.kind).toBe("words");
	});

	it("tell the model nothing about words when the search was by meaning", async () => {
		const ctx = { vault: new FakeVault(NOTES), search: async () => [], searchPassages: async () => [PASSAGE], maxResultChars: 4000, weakMatchBelow: 0.64 } as unknown as ToolContext;
		expect(await searchPassages.execute({ query: QUESTION }, ctx)).not.toMatch(/words only/);
		// By words, the cosine threshold is not applied to a score that is no cosine.
		const byWords = { ...ctx, searchPassages: async () => [{ ...PASSAGE, score: 0.33, by: "words" as const, words: { matched: 1, terms: 3 } }] } as unknown as ToolContext;
		const out = await searchPassages.execute({ query: QUESTION }, byWords);
		expect(out).toMatch(/words only/);
		expect(out).not.toMatch(/None of these is a close match/);
		// A note the index lacks among others that are far: the best score is that of a meaning, not a share of words.
		const both = { ...ctx, searchPassages: async () => [{ ...PASSAGE, score: 0.75, by: "words" as const, words: { matched: 3, terms: 4 } }, { ...PASSAGE, score: 0.21, words: undefined }] } as unknown as ToolContext;
		expect(await searchPassages.execute({ query: QUESTION }, both)).toContain("None of these is a close match (best score 0.21)");
	});
});

describe("what /find showed, and the model", () => {
	const aside: ChatMessage[] = [
		{ role: "user", content: "/find gantry supply", aside: true },
		{ role: "assistant", content: "Found in your notes for “gantry supply” (by words only): [[Projects/Chess Robot#Decisions|Chess Robot › Decisions]]", aside: true, found: { kind: "words", cards: [{ path: "Projects/Chess Robot.md", heading: "Decisions", snippet: "Switch the gantry supply to 24V." }] } },
	];

	it("is never sent: the next question goes out as if the command had not been typed", async () => {
		const { agent, ollama } = agentWith([{ content: "ok" }], [], { preSearch: false });
		const conv = newConversation();
		conv.messages.push(...aside.map((m) => ({ ...m })));
		await agent.run(conv, "Summarise the chess robot project.", {});
		const sent = ollama.requests[0].messages;
		expect(sent.map((m) => m.role)).toEqual(["system", "user"]);
		expect(JSON.stringify(sent)).not.toMatch(/\/find|Found in your notes|gantry supply to 24V/);
		// It is still in the conversation, for the chat to draw and to save.
		expect(conv.messages.map((m) => [m.role, !!m.aside])).toEqual([
			["user", true],
			["assistant", true],
			["user", false],
			["assistant", false],
		]);
	});

	it("does not make the first question a follow-up: it is still searched for before the model's reply", async () => {
		// "that" points back into the conversation, which is why such a question is not searched for after the first turn.
		const pointing = "Why did I decide that about the supply?";
		const first = agentWith([{ content: "ok" }], [PASSAGE]);
		const conv = newConversation();
		conv.messages.push(...aside.map((m) => ({ ...m })));
		let found = 0;
		await first.agent.run(conv, pointing, { onFound: () => found++ });
		expect(found).toBe(1);
		// After a real exchange the same question is the model's to answer from the conversation.
		const later = agentWith([{ content: "ok" }, { content: "ok" }], [PASSAGE], {});
		const second = newConversation();
		await later.agent.run(second, "Add a line about wiring to the chess robot note", {});
		let again = 0;
		await later.agent.run(second, pointing, { onFound: () => again++ });
		expect(again).toBe(0);
	});

	it("is not sent with the request that ends a turn which ran out of steps either, on either try", async () => {
		// One step allowed: the model asks for a tool, and the turn ends with the request to wrap up.
		// The first try answers with another tool call, so the second, without tools, is made too.
		const { agent, ollama } = agentWith([{ tool: "search_notes", args: { query: "robot" } }, { tool: "search_notes", args: { query: "chess" } }, { content: "That is all I found." }], [], { preSearch: false, maxIterations: 1 });
		const conv = newConversation();
		conv.messages.push(...aside.map((m) => ({ ...m })));
		await agent.run(conv, "Compile everything about the chess robot into one note.", {});
		expect(ollama.requests).toHaveLength(3);
		expect(conv.messages.at(-1)?.content).toBe("That is all I found.");
		for (const wrapUp of ollama.requests.slice(1)) {
			expect(wrapUp.messages.at(-1)?.content).toMatch(/maximum number of tool calls/);
			expect(JSON.stringify(wrapUp.messages)).not.toMatch(/\/find|Found in your notes|gantry supply to 24V/);
			expect(wrapUp.messages.some((m) => m.aside)).toBe(false);
			// It begins with exactly what the step before it sent, so the server reads only what is new.
			const step = ollama.requests[0].messages;
			expect(wrapUp.messages.slice(0, step.length).map((m) => [m.role, m.content])).toEqual(step.map((m) => [m.role, m.content]));
		}
		// The command and what it showed are still in the conversation, for the chat.
		expect(conv.messages.filter((m) => m.aside)).toHaveLength(2);
	});
});

describe("what the plugin said about itself, and the first question after it", () => {
	const POINTING = "What did I write about the gantry and its power supply?";
	const help: ChatMessage[] = [
		{ role: "user", content: "/help", about: true },
		{ role: "assistant", content: HELP_TEXT, about: true },
	];
	const mistyped: ChatMessage[] = [
		{ role: "user", content: "/gardn", about: true },
		{ role: "assistant", content: "`/gardn` is not a command, so nothing was sent to the model. Did you mean `/garden`? Type `/help` for the list of commands.", about: true },
	];

	it("is still searched for before the model's reply: /help and a mistyped command are no turn of the conversation", async () => {
		for (const said of [help, mistyped, [...help, ...mistyped]]) {
			const { agent } = agentWith([{ content: "ok" }], [PASSAGE]);
			const conv = newConversation();
			conv.messages.push(...said.map((m) => ({ ...m })));
			let found = 0;
			await agent.run(conv, POINTING, { onFound: () => found++ });
			expect(found, said[0].content).toBe(1);
			expect(conv.messages.at(-3)?.tool_calls?.[0].function.name, said[0].content).toBe("search_passages");
		}
	});

	it("is a follow-up after an answer that is part of the conversation, as before", async () => {
		// A report of the plugin's the next message can point back at ("repoint the first three of those").
		const report: ChatMessage[] = [
			{ role: "user", content: "/garden-checks" },
			{ role: "assistant", content: "Every check of /garden is on." },
		];
		const { agent } = agentWith([{ content: "ok" }], [PASSAGE]);
		const conv = newConversation();
		conv.messages.push(...report.map((m) => ({ ...m })));
		let found = 0;
		await agent.run(conv, POINTING, { onFound: () => found++ });
		expect(found).toBe(0);
	});

	it("is sent to the model with the next message like any other, without the mark", async () => {
		const { agent, ollama } = agentWith([{ content: "ok" }], [], { preSearch: false });
		const conv = newConversation();
		conv.messages.push(...help.map((m) => ({ ...m })));
		await agent.run(conv, "Which command rebuilds the index?", {});
		const sent = ollama.requests[0].messages;
		expect(sent.map((m) => m.role)).toEqual(["system", "user", "assistant", "user"]);
		expect(sent[2].content).toBe(HELP_TEXT);
		const bodies: string[] = [];
		const wire = new OllamaClient(
			() => "http://x/",
			((_url: string | URL | Request, init?: RequestInit) => {
				bodies.push(String(init?.body));
				return Promise.resolve(new Response(`${JSON.stringify({ message: { role: "assistant", content: "ok" }, done: true, done_reason: "stop" })}\n`));
			}) as typeof fetch,
		);
		await wire.chat({ model: "fake", messages: sent });
		for (const body of [bodies[0], JSON.stringify(toOpenAIMessages(sent))]) expect(body).not.toMatch(/"about"/);
	});
});

describe("passages that are no close match", () => {
	const far = (score: number, words?: { matched: number; terms: number }): Passage => ({ ...PASSAGE, score, ...(words ? { words } : {}) });

	it("are told from close ones by the embedding model's measured threshold and the question's words", () => {
		expect(weakMatch([far(0.5), far(0.3)], 0.64)).toBe(true);
		// One that is close by meaning, or one with every word of the question, and they are not weak.
		expect(weakMatch([far(0.5), far(0.7)], 0.64)).toBe(false);
		expect(weakMatch([far(0.5, { matched: 2, terms: 2 })], 0.64)).toBe(false);
		expect(weakMatch([far(0.5, { matched: 1, terms: 2 })], 0.64)).toBe(true);
		// Nothing is claimed for a model the threshold was not measured on, for passages found by words, or for none.
		expect(weakMatch([far(0.1)], undefined)).toBe(false);
		expect(weakMatch([{ ...far(0.1), by: "words" }], 0.64)).toBe(false);
		// One found by some of its words says nothing of the others, however high its share is; one with every word does.
		const share = (matched: number, terms: number) => ({ ...far(matched / terms, { matched, terms }), by: "words" as const });
		expect(weakMatch([share(1, 4), far(0.21)], 0.64)).toBe(true);
		expect(weakMatch([share(3, 4), far(0.21)], 0.64)).toBe(true);
		expect(weakMatch([share(3, 4), far(0.7)], 0.64)).toBe(false);
		expect(weakMatch([share(4, 4), far(0.21)], 0.64, "gantry supply")).toBe(false);
		expect(weakMatch([], 0.64)).toBe(false);
	});

	it("are not vouched for by the filler words of a message that asks nothing of the notes", () => {
		// What is left of these once the stop words are gone says nothing about a subject.
		for (const text of ["What can you do?", "Who are you?", "Hello, how are you?", "How are you today?", "What do I have?", "Thanks, that will do!"]) expect(meaningfulTerms(text), text).toEqual([]);
		expect(meaningfulTerms("What did I decide about the gantry supply?")).toEqual(["decide", "gantry", "supply"]);
		expect(meaningfulTerms("can you find the 24V PSU")).toEqual(["find", "24v", "psu"]);
		// Any vault has a section with "can" and "you" in it: it has "every word", and is no match.
		expect(weakMatch([far(0.41, { matched: 2, terms: 2 })], 0.64, "What can you do?")).toBe(true);
		expect(weakMatch([far(0.41, { matched: 1, terms: 1 }), far(0.38)], 0.64, "Who are you?")).toBe(true);
		// A question with a word that carries meaning: a passage with every word of it is a match, as before.
		expect(weakMatch([far(0.5, { matched: 2, terms: 2 })], 0.64, "gantry supply")).toBe(false);
		expect(weakMatch([far(0.5, { matched: 3, terms: 3 })], 0.64, "can you find the gantry supply")).toBe(false);
		// Close by meaning is close, whatever the words; and nothing is claimed without a threshold.
		expect(weakMatch([far(0.7, { matched: 2, terms: 2 })], 0.64, "What can you do?")).toBe(false);
		expect(weakMatch([far(0.41, { matched: 2, terms: 2 })], undefined, "What can you do?")).toBe(false);
	});

	it("are no cards for small talk when a section happens to have its filler words, and the model is told none is close", async () => {
		const vault = new FakeVault(NOTES);
		for (const [text, words] of [
			["What can you do?", { matched: 2, terms: 2 }],
			["Who are you?", { matched: 1, terms: 1 }],
		] as const) {
			const ollama = new FakeOllama([{ content: "I can search your notes." }]);
			// As the index returns them: the section with "you can" in it first, with the bonus for having every word.
			const passages = [far(0.41, { ...words }), far(0.38)];
			const agent = new Agent({ client: ollama.asClient(), vault, tools: ALL_TOOLS, search: async () => [], searchPassages: async () => passages, weakMatchBelow: () => 0.64, approve: async () => "approve", getConfig: () => config });
			const conv = newConversation();
			let found = 0;
			await agent.run(conv, text, { onFound: () => found++ });
			expect(found, text).toBe(0);
			expect(conv.messages.some((m) => m.found), text).toBe(false);
			expect(ollama.requests[0].messages[3].content, text).toContain("None of these is a close match (best score 0.41)");
		}
	});

	it("are still given to the model, with the remark, but are no cards in the chat", async () => {
		const vault = new FakeVault(NOTES);
		const ollama = new FakeOllama([{ content: "I can search your notes." }, { content: "24V." }]);
		let passages = [far(0.41), far(0.38)];
		const agent = new Agent({ client: ollama.asClient(), vault, tools: ALL_TOOLS, search: async () => [], searchPassages: async () => passages, weakMatchBelow: () => 0.64, approve: async () => "approve", getConfig: () => config });
		const conv = newConversation();
		let found = 0;
		await agent.run(conv, "What can you do?", { onFound: () => found++ });
		expect(found).toBe(0);
		expect(conv.messages.some((m) => m.found)).toBe(false);
		expect(ollama.requests[0].messages[3].content).toContain("None of these is a close match (best score 0.41)");
		// A close passage is shown as before.
		passages = [far(0.8)];
		const next = newConversation();
		await agent.run(next, QUESTION, { onFound: () => found++ });
		expect(found).toBe(1);
		expect(next.messages[1].found?.cards).toHaveLength(1);
	});
});

describe("the plugin's own search while the embedding index is being built", () => {
	/** An index whose embedding server answered for `done` notes and then stopped. */
	async function building(done: number, notes?: Record<string, string>) {
		const base = vaultWith(notes);
		const ollama = new FakeOllama([]);
		const embed = ollama.embed.bind(ollama);
		let limit = done;
		(ollama as unknown as { embed: typeof ollama.embed }).embed = async (model, inputs) => {
			if (ollama.embedCalls.length >= limit) throw new Error("the embedding server stopped");
			return embed(model, inputs);
		};
		const store: { saved: IndexData | null } = { saved: null };
		const opts = { getModel: () => "nomic-embed-text", isEnabled: () => true, shouldIndex: base.shouldIndex };
		const index = new SemanticIndex(ollama.asClient(), base.vault, { load: async () => null, save: async (d) => void (store.saved = d) }, opts);
		await index.syncAll();
		const words = new WordIndex(base.vault, { shouldIndex: base.shouldIndex });
		const proto = LocalVaultAgentPlugin.prototype;
		const p = { index, words, busy: new BusyGate(), settings: { embeddingModel: "nomic-embed-text" }, findPassages: proto.findPassages };
		const find = (query: string, opts?: Parameters<typeof proto.findPassages>[1]) => proto.findPassages.call(p as unknown as LocalVaultAgentPlugin, query, opts);
		const api = (query: string) => proto.searchPassagesForPlugins.call(p as unknown as LocalVaultAgentPlugin, query);
		/** The server answers again (a question can be embedded), and nothing is told to the index. */
		const answer = () => void (limit = Infinity);
		/** A second index, as after a restart: it reads what the first one saved. */
		const restarted = () => new SemanticIndex(ollama.asClient(), base.vault, { load: async () => store.saved, save: async (d) => void (store.saved = d) }, opts);
		return { ...base, ollama, index, words, p, find, api, answer, restarted, finish: () => ((limit = Infinity), index.syncAll()) };
	}

	/** A vault of `n` notes, each about a subject of its own. */
	const many = (n: number) => {
		const notes: Record<string, string> = {};
		for (let i = 0; i < n; i++) notes[`Notes/N${String(i).padStart(2, "0")}.md`] = `Note ${i} is about subject${i}.`;
		return notes;
	};

	it("holds the vault only when all but a few of its notes are in it", async () => {
		const part = await building(1);
		expect(part.index.ready).toBe(true);
		expect(part.index.status().indexedFiles).toBe(1);
		expect(part.index.whole).toBe(false);
		await part.finish();
		expect(part.index.status().indexedFiles).toBe(4);
		expect(part.index.whole).toBe(true);
		// A note edited since is in the index with its earlier text: the index still holds the vault.
		part.index.touch("Ideas/Sensors.md");
		expect(part.index.unreadCount).toBe(1);
		expect(part.index.whole).toBe(true);
		// Switched off, or empty, it holds nothing.
		const off = await indexed(false);
		expect(off.index.whole).toBe(false);
	});

	it("allows for a note or two that were just created in a large vault, not in a small one", async () => {
		const notes: Record<string, string> = {};
		for (let i = 0; i < WHOLE_SHARE * 2; i++) notes[`Notes/N${i}.md`] = `Note ${i} is about subject ${i}.`;
		const base = vaultWith(notes);
		const ollama = new FakeOllama([]);
		const index = new SemanticIndex(ollama.asClient(), base.vault, { load: async () => null, save: async () => undefined }, { getModel: () => "nomic-embed-text", isEnabled: () => true, shouldIndex: base.shouldIndex });
		await index.syncAll();
		expect(index.whole).toBe(true);
		// Created, and waiting out the pause before it is read: two in forty are within the share, three are not.
		index.touch("Notes/New 1.md");
		index.touch("Notes/New 2.md");
		expect(index.whole).toBe(true);
		index.touch("Notes/New 3.md");
		expect(index.whole).toBe(false);
	});

	it("covers the whole vault by its words, for /find, for another plugin and for the agent's own search", async () => {
		const { find, api, words, ollama, index, finish } = await building(1);
		const asked = ollama.embedCalls.length;
		// The note with the word has not been embedded yet.
		const res = await find("pump dawn", { closeOnly: true });
		expect(res.kind).toBe("words");
		expect(res.passages[0]).toMatchObject({ path: "Projects/Greenhouse.md", heading: "Watering", by: "words" });
		expect((await api("zanzibar")).map((p) => p.path)).toEqual(["Private/Diary.md"]);
		// As main.ts gives the agent its search: no option at all.
		expect((await find("hall sensors")).passages[0].path).toBe("Ideas/Sensors.md");
		// No embedding was asked for, and what was read for the words is kept for the next search.
		expect(ollama.embedCalls.length).toBe(asked);
		expect(words.size).toBe(4);
		expect(await find("zeppelin")).toEqual({ passages: [], kind: "words" });

		await finish();
		expect(index.whole).toBe(true);
		const after = await find("pump dawn");
		expect(after.kind).toBe("meaning");
		expect(after.passages.some((p) => p.path === "Projects/Greenhouse.md")).toBe(true);
		expect(words.size).toBe(0);
	});

	it("does not hold the vault at the tail of a build: the last notes are found like the first", async () => {
		const N = WHOLE_SHARE * 2;
		// The embedding server stops one note short of the end. One in forty is within what a complete
		// index is allowed for notes just created; a build is allowed none.
		const b = await building(N - 1, many(N));
		expect(b.index.status()).toMatchObject({ indexedFiles: N - 1, building: false });
		expect(b.index.whole).toBe(false);
		// The server answers again, so nothing but `whole` keeps the search from the part that is indexed.
		b.answer();
		const asked = b.ollama.embedCalls.length;
		const last = `Notes/N${N - 1}.md`;
		const res = await b.find(`subject${N - 1}`, { closeOnly: true });
		expect(res.kind).toBe("words");
		expect(res.passages.map((p) => p.path)).toEqual([last]);
		expect((await b.api(`subject${N - 1}`)).map((p) => p.path)).toEqual([last]);
		expect(b.ollama.embedCalls.length).toBe(asked);
		expect(b.words.size).toBe(N);
		// The last note is embedded: the index holds the vault, and what was read for the words is let go.
		await b.finish();
		expect(b.index.status().indexedFiles).toBe(N);
		expect(b.index.whole).toBe(true);
		const after = await b.find(`subject${N - 1}`);
		expect(after.kind).not.toBe("words");
		expect(after.passages.some((p) => p.path === last)).toBe(true);
		expect(b.words.size).toBe(0);
	});

	it("does not hold the vault while a pass is embedding its last note, and does once that note is in", async () => {
		const N = WHOLE_SHARE * 2;
		const base = vaultWith(many(N));
		const ollama = new FakeOllama([]);
		const embed = ollama.embed.bind(ollama);
		let release: () => void = () => undefined;
		const gate = new Promise<void>((resolve) => (release = resolve));
		// The last note's embedding does not come back until the test lets it.
		(ollama as unknown as { embed: typeof ollama.embed }).embed = async (model, inputs) => {
			if (ollama.embedCalls.length >= N - 1) await gate;
			return embed(model, inputs);
		};
		const index = new SemanticIndex(ollama.asClient(), base.vault, { load: async () => null, save: async () => undefined }, { getModel: () => "nomic-embed-text", isEnabled: () => true, shouldIndex: base.shouldIndex });
		const pass = index.syncAll();
		while (index.status().indexedFiles < N - 1) await new Promise((resolve) => setTimeout(resolve, 0));
		expect(index.status()).toMatchObject({ indexedFiles: N - 1, building: true });
		expect(index.whole).toBe(false);
		release();
		await pass;
		expect(index.status()).toMatchObject({ indexedFiles: N, building: false });
		expect(index.whole).toBe(true);
	});

	it("does not hold the vault when a rebuild is cancelled, however much of it was done", async () => {
		const N = WHOLE_SHARE * 2;
		const b = await building(Infinity, many(N));
		expect(b.index.whole).toBe(true);
		// A rebuild, cut short one note before the end: by its share that note would be "just created".
		const embed = b.ollama.embed.bind(b.ollama);
		const start = b.ollama.embedCalls.length;
		(b.ollama as unknown as { embed: typeof b.ollama.embed }).embed = async (model, inputs) => {
			// Cancelled while the note before the last is being embedded: that one is kept, the last is not read.
			// (The first request is one word, to see that the server is at work.)
			if (b.ollama.embedCalls.length - start >= N - 1) b.index.cancel();
			return embed(model, inputs);
		};
		await b.index.syncAll(true);
		expect(b.index.status()).toMatchObject({ indexedFiles: N - 1, pending: 1, building: false });
		expect(b.index.whole).toBe(false);
		(b.ollama as unknown as { embed: typeof b.ollama.embed }).embed = embed;
		await b.index.syncAll();
		expect(b.index.status().indexedFiles).toBe(N);
		expect(b.index.whole).toBe(true);
	});

	it("does not vouch for a stored index before it has been compared with the vault", async () => {
		const N = WHOLE_SHARE * 2;
		// What a build that was cut short left on disk: all but two notes.
		const b = await building(N - 2, many(N));
		const again = b.restarted();
		await again.load();
		expect(again.ready).toBe(true);
		expect(again.status().indexedFiles).toBe(N - 2);
		// Nothing says yet which notes it lacks: it is not taken for the vault.
		expect(again.whole).toBe(false);
		b.answer();
		await again.syncAll();
		expect(again.status().indexedFiles).toBe(N);
		expect(again.whole).toBe(true);
	});

	it("does not vouch for the vault after the excluded folders were edited, until the two are compared", async () => {
		const b = await building(Infinity, { ...many(WHOLE_SHARE * 2), "Archive/Old.md": "The zeppelin hangar was sold." });
		b.excluded.push("Archive");
		await b.index.syncAll();
		expect(b.index.status().indexedFiles).toBe(WHOLE_SHARE * 2);
		expect(b.index.whole).toBe(true);
		// The folder is taken off the list: its note is in view, and the index never read it.
		b.excluded.length = 0;
		b.index.scopeChanged();
		expect(b.index.whole).toBe(false);
		const res = await b.find("zeppelin hangar", { closeOnly: true });
		expect(res.kind).toBe("words");
		expect(res.passages.map((p) => p.path)).toEqual(["Archive/Old.md"]);
		await b.index.syncAll();
		expect(b.index.status().indexedFiles).toBe(WHOLE_SHARE * 2 + 1);
		expect(b.index.whole).toBe(true);
		const after = await b.find("zeppelin hangar");
		expect(after.kind).not.toBe("words");
		expect(after.passages[0].path).toBe("Archive/Old.md");
	});

	it("gives the agent's search_notes the whole vault too: a note outside a one-note index is found", async () => {
		const b = await building(1);
		expect(b.index.status().indexedFiles).toBe(1);
		// The server answers again: the index could be asked, and would answer with its one note.
		b.answer();
		const asked = b.ollama.embedCalls.length;
		const p = bare(LocalVaultAgentPlugin, { index: b.index, vault: b.vault, app: { metadataCache: { getCache: () => null } } });
		expect((await p.hybridSearch("pump dawn", 5)).map((h) => h.path)).toContain("Projects/Greenhouse.md");
		expect((await p.hybridSearch("hall sensors", 5))[0].path).toBe("Ideas/Sensors.md");
		expect(b.ollama.embedCalls.length).toBe(asked);
		// Once the index holds the vault it is asked, as before.
		await b.finish();
		const built = b.ollama.embedCalls.length;
		expect((await p.hybridSearch("pump dawn", 5)).map((h) => h.path)).toContain("Projects/Greenhouse.md");
		expect(b.ollama.embedCalls.length).toBe(built + 1);
	});
});
