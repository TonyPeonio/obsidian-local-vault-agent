import { describe, expect, it } from "vitest";
import { Agent, askedFolders, newConversation, type AgentConfig } from "../src/agent";
import { pathFilter } from "../src/found";
import { folderLinksAsText, folderMentions, folderSentence, inFolders, matchFolders, withoutFolders } from "../src/folder-scope";
import LocalVaultAgentPlugin from "../src/main";
import { mentionItems } from "../src/mention-items";
import { attachMentions, findMentions } from "../src/mentions";
import { ALL_TOOLS, grepVault, searchNotes, searchPassages } from "../src/tools";
import type { ToolContext } from "../src/types";
import { WordIndex } from "../src/word-index";
import { bare, FakeOllama, FakeVault, type Scripted } from "./fakes";
import { stopwatch } from "./spent";

/** "What price did we agree in [[Clients/B/]]?": the searches of that message look in that folder and nowhere else. */

const NOTES = {
	"Clients/A/Pricing.md": "# Pricing\n\nThe price we agree on is 80 per hour.\n\n- [ ] send the offer to A",
	"Clients/B/Pricing.md": "# Pricing\n\nThe price agreed is 95 per hour.\n\n- [ ] send the offer to B",
	"Clients/B/Calls/May.md": "They asked for a discount.",
	"Clients/B.md": "Client B came to us in May, the price was open.",
	"Clients/Bravo/Pricing.md": "The price we agree with Bravo is 70 per hour.",
	"Ideas/Client work.md": "How to agree on a price.",
};
const QUESTION = "What price did we agree in [[Clients/B/]]?";

const config: AgentConfig = { model: "fake", numCtx: 32768, temperature: 0, keepAlive: "30m", maxIterations: 6, maxToolResultChars: 6000, autoApprove: false, autoContinue: true, extraSystemPrompt: "", citations: "off" };

function setup(turns: Scripted[], o: { speed?: number; provider?: "plugin" | "careless" } = {}) {
	const vault = new FakeVault(NOTES);
	const ollama = new FakeOllama(turns);
	// The plugin's own searches, by words: no embedding index in this vault.
	const plugin = bare(LocalVaultAgentPlugin, { vault, settings: { embeddingModel: "" }, index: { whole: false }, words: new WordIndex(vault, { shouldIndex: () => true }), app: { metadataCache: { getCache: () => null } } }) as unknown as LocalVaultAgentPlugin;
	const asked: { query: string; folders?: string[] }[] = [];
	const careless = o.provider === "careless";
	const agent = new Agent({
		client: ollama.asClient(),
		vault,
		tools: ALL_TOOLS,
		search: (q, limit, folders) => plugin.hybridSearch(q, limit, careless ? undefined : folders),
		searchPassages: async (q, limit, folders) => {
			asked.push({ query: q, ...(folders ? { folders } : {}) });
			return (await plugin.findPassages(q, { limit, paths: careless ? undefined : folders?.map((f) => `${f}/`) })).passages;
		},
		approve: async () => "approve",
		getConfig: () => config,
		readSpeed: () => o.speed ?? 4500,
	});
	return { agent, vault, ollama, asked };
}
const lastOf = (o: FakeOllama, n = o.requests.length - 1) => o.requests[n].messages.at(-1)!.content;
const everything = (o: FakeOllama) => JSON.stringify(o.requests.map((r) => r.messages.filter((m) => m.role !== "system")));

describe("a question limited to a folder", () => {
	it("is searched there only, in the full request and in the quick one", async () => {
		for (const [speed, tools] of [[4500, ALL_TOOLS.length], [100, undefined]] as const) {
			const { agent, ollama, asked } = setup([{ content: "95 per hour, see [[Clients/B/Pricing]]." }], { speed });
			await agent.run(newConversation(), QUESTION, {});
			// The folder's own name would match every note in it, so it is no word of the search.
			expect(asked).toEqual([{ query: "What price did we agree?", folders: ["Clients/B"] }]);
			expect(ollama.requests).toHaveLength(1);
			expect(ollama.requests[0].tools?.length).toBe(tools);
			expect(everything(ollama)).toContain("95 per hour");
			expect(everything(ollama)).not.toMatch(/80 per hour|70 per hour|came to us/);
			expect(everything(ollama)).toContain(QUESTION);
		}
	});

	it("tells the model so in one sentence next to the question, for that message only", async () => {
		const { agent, ollama, asked } = setup([{ content: "95 per hour." }, { content: "In May." }]);
		const conv = newConversation();
		await agent.run(conv, QUESTION, {});
		expect(ollama.requests[0].messages[1].content).toMatch(/\. This question is about the folder Clients\/B\/ only: for it, search_passages, search_notes and grep_vault look nowhere else\.\]$/);
		await agent.run(conv, "When did the first client come to us?", {});
		const next = ollama.requests[1].messages.filter((m) => m.role === "user")[1];
		expect(next.content).toMatch(/^When did/);
		expect(next.content).not.toContain("This question is about the folder");
		expect(asked[1].folders).toBeUndefined();
		const plain = setup([{ content: "80 per hour." }]);
		await plain.agent.run(newConversation(), "What price did we agree?", {});
		expect(everything(plain.ollama)).not.toContain("This question is about");
	});

	it("keeps the model's own searches of that turn in the folder, and says so where nothing is found", async () => {
		const { agent, ollama } = setup([
			{ tool: "search_passages", args: { query: "price per hour" } },
			{ tool: "search_notes", args: { query: "price per hour" } },
			{ tool: "grep_vault", args: { pattern: "per hour" } },
			{ tool: "grep_vault", args: { pattern: "zeppelin" } },
			{ tool: "grep_vault", args: { pattern: "per hour", folder: "Clients/A" } },
			{ content: "95 per hour." },
		]);
		await agent.run(newConversation(), "Compare the prices in [[Clients/B/]]", {});
		const results = ollama.requests.slice(1).map((_, i) => lastOf(ollama, i + 1));
		for (const r of results.slice(0, 3)) {
			expect(r).toContain("Clients/B/Pricing.md");
			expect(r).not.toMatch(/Clients\/A|Bravo|Clients\/B\.md/);
		}
		expect(results[3]).toBe('No note contains "zeppelin" in Clients/B/.');
		expect(results[4]).toContain("Nothing was searched: the user's question is about Clients/B/ only");
	});

	it("grep_vault says where it looked, and not that something is nowhere in a larger folder", async () => {
		const grep = (folders: string[], args: Record<string, unknown>) => grepVault.execute(args, { vault: new FakeVault(NOTES), search: async () => [], maxResultChars: 5000, approve: async () => "reject", folders } as unknown as ToolContext);
		expect(await grep(["Clients/B"], { pattern: "80 per hour", folder: "Clients" })).toBe('No note contains "80 per hour" in Clients/B/.');
		expect(await grep(["Clients/A", "Clients/B", "Ideas"], { pattern: "70 per hour", folder: "Clients" })).toBe('No note contains "70 per hour" in Clients/A/ and Clients/B/.');
		await expect(grep(["Clients/B"], { pattern: "80 per hour", path_contains: "Bravo" })).rejects.toThrow('No note\'s path contains "Bravo" in Clients/B/. Nothing was searched; list_notes shows the names there are.');
		await expect(grep(["Clients/B"], { pattern: "80 per hour", path_contains: "Bravo", folder: "Clients" })).rejects.toThrow('No note\'s path contains "Bravo" in Clients/B/. Nothing was searched');
		// The folder itself, or one within it, was looked into from end to end.
		expect(await grep(["Clients/B"], { pattern: "80 per hour", folder: "Clients/B" })).toBe('No note contains "80 per hour" under clients/b/.');
		expect(await grep(["Clients"], { pattern: "95 per hour", folder: "Clients/A" })).toBe('No note contains "95 per hour" under clients/a/.');
		await expect(grep(["Clients"], { pattern: "95 per hour", folder: "Clients/A", path_contains: "Bravo" })).rejects.toThrow('No note\'s path contains "Bravo" under clients/a/. Nothing was searched');
	});

	it("does not depend on a provider that heeds the folder", async () => {
		const { agent, ollama } = setup([{ tool: "search_notes", args: { query: "price per hour", limit: 20 } }, { content: "95 per hour." }], { provider: "careless" });
		await agent.run(newConversation(), QUESTION, {});
		expect(everything(ollama)).toContain("95 per hour");
		expect(everything(ollama)).not.toMatch(/80 per hour|70 per hour|came to us/);
	});

	it("asks for the open tasks of the folder", async () => {
		const { agent, ollama } = setup([{ content: "One." }]);
		const conv = newConversation();
		await agent.run(conv, "Which tasks are still open in [[Clients/B/]]?", {});
		expect(conv.messages[1].tool_calls?.[0].function.arguments).toMatchObject({ folder: "Clients/B", regex: true });
		expect(lastOf(ollama)).toContain("send the offer to B");
		expect(lastOf(ollama)).not.toContain("send the offer to A");
	});

	it("whose folder is gone finds nothing, rather than all", async () => {
		const { agent, ollama } = setup([{ tool: "grep_vault", args: { pattern: "per hour" } }, { content: "Nothing there." }]);
		await agent.run(newConversation(), "What price did we agree in [[Clients/Gone/]]?", {});
		expect(everything(ollama)).not.toMatch(/\d\d per hour/);
	});

	it("with no words to search for goes to the model as it is", async () => {
		const { agent, asked } = setup([{ content: "Pricing and calls." }]);
		await agent.run(newConversation(), "What is in [[Clients/B/]]?", {});
		expect(asked).toEqual([]);
	});

	it("the folder in an answer is no link, and no reason to send the answer back", async () => {
		const { agent, ollama } = setup([{ content: "In [[Clients/B/]] it is 95 per hour, see [[Clients/B/Pricing]]." }]);
		const conv = newConversation();
		await agent.run(conv, QUESTION, {});
		expect(ollama.requests).toHaveLength(1);
		expect(conv.messages.at(-1)?.content).toBe("In Clients/B/ it is 95 per hour, see [[Clients/B/Pricing]].");
	});
});

describe("folders in a message", () => {
	const vault = new FakeVault(NOTES);

	it("are the links that end in a slash, as the vault writes them", () => {
		expect(folderMentions("in [[clients/b/]], [[Clients/B/|the client]] and [[/Ideas/]]", vault)).toEqual({ folders: ["Clients/B", "Ideas"], missing: [] });
		expect(folderMentions("[[Clients/B]] [[Ideas/Client work]] [[/]] Clients/B/", vault)).toEqual({ folders: [], missing: [] });
		expect(folderMentions("[[Clents/]]", vault)).toEqual({ folders: [], missing: ["Clents"] });
	});

	it("are none in a test of a shell, and one with a # in its name is no note with a heading", () => {
		expect(folderMentions('What does `if [[ $dir != */ ]]` do?\n[[ -d a/ ]]', vault)).toEqual({ folders: [], missing: [] });
		const code = new FakeVault({ "Languages/C.md": "c", "Languages/C#/Linq.md": "linq", "C.md": "c" });
		expect(folderMentions("in [[Languages/C#/]]", code)).toEqual({ folders: ["Languages/C#"], missing: [] });
		expect(findMentions("in [[Languages/C#/]] and [[Languages/C#/|C sharp]]", code)).toEqual([]);
		expect(findMentions("in [[C#A heading/with a slash]] and [[Languages/C|and/or/]]", code)).toHaveLength(2);
	});

	it("where something is to go are not where to look, and may be new", () => {
		const of = (text: string) => askedFolders(text, vault);
		const none = { folders: [], missing: [] };
		for (const text of ["Move the notes about Ana to [[Clients/B/]]", "Create a note about the call in [[Clients/New/]]", "Add a note with the prices to the folder [[Clients/B/]].", "Save the summary into [[Ideas/]], please", "Archive the old offers. Move them to [[Clients/A/]] and [[Clients/New/]]"]) expect(of(text), text).toEqual(none);
		expect(of("Merge the notes in [[Clients/A/]] and [[Clients/B/]] into [[Archive/2027/]]")).toEqual({ folders: ["Clients/A", "Clients/B"], missing: [] });
		expect(of("Fix the links in [[Clents/]]")).toEqual({ folders: [], missing: ["Clents"] });
		expect(of("Fix the links in [[Clients/B/]]")).toEqual({ folders: ["Clients/B"], missing: [] });
		expect(of("Move the notes in [[Clients/B/]] to [[Clients/New/]]")).toEqual({ folders: ["Clients/B"], missing: [] });
		expect(of("What price did we agree in [[Clients/B/]]?")).toEqual({ folders: ["Clients/B"], missing: [] });
		expect(of("Which notes did I move to [[Clients/B/]]?")).toEqual({ folders: ["Clients/B"], missing: [] });
		expect(of("What is in [[Clents/]]?")).toEqual({ folders: [], missing: ["Clents"] });
	});

	it("one that is left out, or where the notes asked for would have to go, is no place to look in alone", () => {
		const of = (text: string) => askedFolders(text.replace(/\bA\/(?!\])/, "[[Clients/A/]]").replace(/\bB\/(?!\])/, "[[Clients/B/]]"), vault).folders.map((f) => f.slice(-1)).join();
		for (const text of [
			"What did I write about the price, except in A/?",
			"Which offers do I have that are not in A/?",
			"What did I write about the price outside of A/?",
			"Which notes aren't in A/?",
			"Delete all notes tagged #draft except those in A/",
			"Delete all notes tagged #draft, but not the ones in A/",
			"Add the tag #price to all notes about it, but not to those in A/",
			"Find all notes tagged #draft, but ignore A/",
			"Fix the typos in all my notes, but don't touch the notes in A/",
			"List my open tasks, excluding the folder A/ and B/",
			"What did I read, not only in A/?",
			"Move all notes except those in A/ to B/",
			"Which notes should I move to A/?",
			"Which notes could go into A/?",
			"What should I put in A/?",
			"Find notes that belong in A/ but are somewhere else",
			"What have I not finished outside A/?",
			"Which notes are not linked from anything outside A/?",
			"Can you ignore A/ and list my open tasks?",
			"Can you leave out A/ and list my open tasks?",
			"Which notes should they go in A/?",
			"What open tasks do I have, ignore A/",
			"What open tasks do I have, skipping A/?",
			"What open tasks do I have ignore A/",
			"What papers did I read, ignore the notes in A/",
			"What have I not read outside A/?",
			"Why did you not look outside A/?",
			"What should I not touch outside A/?",
			"Which books has Ana not read outside A/?",
			"List the books I have not read outside A/",
			"What does the contract not include outside A/?",
			"Which papers have I not read in the notes outside A/?",
			"What did we agree ignore A/",
			"Is there nothing outside A/ about the contract?",
			"List all my open tasks without skipping A/",
			"List my open tasks, and never skip A/",
		])
			expect(of(text), text).toBe("");
		for (const [text, folders] of [
			["Which notes are in B/ but not in A/?".replace("B/", "[[Clients/B/]]"), "B"],
			["What is not done in A/?", "A"],
			["Which notes without a date are in A/?", "A"],
			["Why can I not find the note about Ana in A/?", "A"],
			["What didn't we agree on in A/?", "A"],
			["Except for the price, what is in A/?", "A"],
			["Do not make anything up: what is in A/?", "A"],
			["Which notes did I move to A/?", "A"],
			["Which tasks should go first in A/?", "A"],
			["Can you go into A/ and list the prices?", "A"],
			["Move the invoices in A/ to B/", "A"],
			["Copy the invoices in A/ to the archive", "A"],
			["File the invoices in A/ under B/", "A"],
			["Put the tag #client on everything in A/", "A"],
			["Put a date on every invoice in A/", "A"],
			["Put my notes on every client in A/", ""],
			// Everything but that folder is left out.
			["What price did we agree? Don't look outside A/", "A"],
			["Do not search outside of A/: what price did we agree?", "A"],
			["Look nowhere outside A/", "A"],
			["What price did we agree? Ignore everything except A/", "A"],
			["Ignore everything that is not in A/", "A"],
			["Don't use anything that isn't in A/", "A"],
			["Don't use any notes other than those in A/", "A"],
			["What price did we agree? Without looking outside A/", "A"],
			["Fix the typos, but don't touch anything outside A/", "A"],
			// It is not the assistant that is to leave it out.
			["Which lectures did I skip in A/?", "A"],
			["What did I leave out in A/?", "A"],
			["How many lectures did I skip in A/?", "A"],
			["Did I skip anything in A/?", "A"],
			["Why did I often skip the notes in A/?", "A"],
			["Which prices did I sometimes skip in A/?", "A"],
			["Which lectures did I first skip in A/?", "A"],
			["Which lectures did I not skip in A/?", "A"],
			["What price did we agree? Make sure to not look outside A/", "A"],
			["What price did we agree? Please not look outside A/", "A"],
			["What price did we agree, but not look outside A/", "A"],
			["What price did we agree, not looking outside A/?", "A"],
			["What price did we agree, not using anything outside A/?", "A"],
			["I want you to not look outside A/", "A"],
			["You can not look outside A/", "A"],
			["What is the price, do not look outside A/", "A"],
			["What did we agree, use nothing outside A/", "A"],
			["What did we agree, not outside A/", "A"],
			["Where should I go in A/?", "A"],
			["Where could we go in A/?", "A"],
		])
			expect(of(text), text).toBe(folders);
		// A slip in the name of one that is to be left out is told, or its notes would be changed as well.
		expect(askedFolders("Delete all notes tagged #draft except those in [[Clents/]]", vault)).toEqual({ folders: [], missing: ["Clents"] });
	});

	it("where something lies that is to be changed or read are where to look, and one that is not there is told", () => {
		const at = (text: string, folder: string) => askedFolders(text.replace(/F(?=,| and|$)/, folder), vault);
		for (const text of [
			"Add the tag #client to every note about the price in F",
			"Add a tag to each note in F",
			"Add a heading to every file in F",
			"Put a date on every note in F",
			"Add a tag to the note about Ana in F",
			"Add tags to F",
			"Add a tag to all the notes in F",
			"Archive the notes in F",
			"Create a summary of the calls in F",
			"Summarize my notes about Ana in F and fix the typos there",
			"In F, add a tag to every note",
			"Rename the notes in F",
			"Delete the empty notes in F",
			"Delete the empty file in F",
			"Fix the typos in the first draft in F",
			"Add tags to notes in F",
			"Add missing tags in F",
			"Add a status property to notes in F",
			"Add a summary to each meeting in F",
			"Put a heading in every note in F",
			"Archive everything in F",
			"Merge duplicate notes into one in F",
			"Create a new note summarizing the calls in F",
			"Draft an email about the open points in F",
			"Make a list of the people mentioned in F",
		]) {
			expect(at(text, "[[Clients/B/]]"), text).toEqual({ folders: ["Clients/B"], missing: [] });
			if (/(?:notes?|file) in F/.test(text)) expect(at(text, "[[Clents/B/]]"), text).toEqual({ folders: [], missing: ["Clents/B"] });
		}
	});

	it("where something goes, said in many ways, limits nothing", () => {
		for (const text of [
			"Summarize my notes about Ana and save the results in F",
			"Archive the finished projects in F",
			"Put the meeting minutes in F",
			"Put the notes about Ana in F",
			"Create two notes about tomatoes in F",
			"Create the folder F",
			"Create a note for Dr. Miller in F",
			"Create a note called \"Q1. Plan\" in F",
			"In F, create a note about the call",
			"Move the notes about Ana to the subfolder F",
			"Move the notes about Ana to a new folder called F",
			"Move [[Ideas/Client work]] in F",
			"Turn my notes about Ana into a page in F",
			"Add a page about Ana to F",
			"Put all my notes about Ana in F",
			"Put everything about Ana in F",
			"Find the notes about Ana and add them to F",
			"Add this to F",
			"Save a summary of the call in F",
			"Save a list of all my open tasks in F",
			"In F create a note about the call",
			"Copy this note to F",
			"Copy the note about Ana to F",
			"Export my notes about Ana to F",
			"File everything about Ana under F",
		])
			for (const folder of ["[[Clients/B/]]", "[[Clients/New/]]"]) expect(askedFolders(text.replace(/F(?=,| create|$)/, folder), vault), text).toEqual({ folders: [], missing: [] });
		expect(askedFolders("New note in [[Clients/New/]]: call with Ana", vault)).toEqual({ folders: [], missing: [] });
		// No question, and not clear: a folder that is there limits it, and one that is not may be a new one.
		expect(askedFolders("Build a timeline of what happened in [[Clients/B/]]", vault).folders).toEqual(["Clients/B"]);
		expect(askedFolders("Set up a page in [[Clients/New/]] for it", vault)).toEqual({ folders: [], missing: ["Clients/New"] });
	});

	it("are read quickly from very long lines", () => {
		const long = 50_000;
		const spent = stopwatch();
		for (const text of [`Add ${"a".repeat(long)} in [[a/]]`, `Add [[a/]]${" ".repeat(long)}[[b/]]`, `${"[".repeat(long)} [[a/]]`, `What is in ${" ".repeat(long)}x`, "add in [[a/]] ".repeat(3000)]) {
			folderMentions(text, vault, "change");
			withoutFolders(text);
		}
		expect(spent()).toBeLessThan(3000);
	});

	it("attach nothing, not even a note with the folder's name beside it", async () => {
		expect(findMentions("[[Clients/B/]] [[Clients/B]]", vault).map((m) => m.raw)).toEqual(["[[Clients/B]]"]);
		expect((await attachMentions(QUESTION, vault, 5000)).message).toBe(QUESTION);
	});

	it("hold what lies in them at any depth, and nothing that only begins alike", () => {
		const inside = inFolders(["Clients/B"]);
		expect(Object.keys(NOTES).filter(inside)).toEqual(["Clients/B/Pricing.md", "Clients/B/Calls/May.md"]);
		expect(Object.keys(NOTES).filter(pathFilter(["Clients/B/"])!)).toEqual(["Clients/B/Pricing.md", "Clients/B/Calls/May.md"]);
		// Another plugin that names it without the slash means the note or the folder, as before.
		expect(Object.keys(NOTES).filter(pathFilter(["Clients/B"])!)).toContain("Clients/B.md");
	});

	it("are left out of the words to search for where they only say where to look", () => {
		for (const [typed, words] of [
			[QUESTION, "What price did we agree?"],
			["What price did we agree in the folder [[Clients/B/]] and [[Clients/A/]]?", "What price did we agree?"],
			["[[Clients/B/]] what price did we agree?", "what price did we agree?"],
			["What price did we agree? [[Clients/B/]]", "What price did we agree?"],
			["What do I know about [[Clients/B/]]?", "What do I know about B?"],
			["What do I know about [[Clients/B/]]", "What do I know about B"],
			["price [[Clients/B/]]", "price"],
			["price in [[Clients/B/]]", "price"],
			["[[Clients/B/]]", ""],
		])
			expect(withoutFolders(typed), typed).toBe(words);
	});

	it("are told to the model by name, and are plain text in a note", () => {
		expect(folderSentence(["A", "B/C"])).toContain("the folders A/ and B/C/ only");
		expect(folderLinksAsText("In [[Clients/B/]] and [[Clients/B/Pricing]]")).toBe("In Clients/B/ and [[Clients/B/Pricing]]");
		expect(folderLinksAsText("In [[Gone/]]", (f) => vault.folderAt(f) !== null)).toBe("In [[Gone/]]");
	});
});

describe("the list under @", () => {
	const notes = new FakeVault({ ...NOTES, "Clients/Clients overview.md": "x", "Work/Old clients/2020.md": "x", "Odd [x]/clients.md": "x" }).listNotes();
	const keys = (q: string) => mentionItems(q, notes).map((i) => i.key);

	it("offers the folders that match, after the notes of that name and before the notes that lie in them", () => {
		expect(keys("client")).toEqual(["Odd [x]/clients", "Clients/Clients overview", "Ideas/Client work", "Clients/", "Work/Old clients/", ...keys("client").slice(5)]);
		expect(keys("client").length).toBe(8);
		expect(mentionItems("old", notes)[0]).toEqual({ key: "Work/Old clients/", title: "Old clients/", detail: "Folder in Work" });
		expect(keys("clients/b")).toContain("Clients/B/");
	});

	it("is the list of the last notes before anything was typed", () => {
		expect(keys("").some((k) => k.endsWith("/"))).toBe(false);
		expect(keys("")).toHaveLength(8);
	});

	it("knows no folder that a link cannot hold, and no more than three", () => {
		expect(matchFolders("odd", notes)).toEqual([]);
		const many = new FakeVault(Object.fromEntries([1, 2, 3, 4, 5].map((n) => [`Plan ${n}/a.md`, "x"]))).listNotes();
		expect(matchFolders("plan", many)).toEqual(["Plan 1", "Plan 2", "Plan 3"]);
	});
});

describe("the tools without a folder", () => {
	it("say what they always said", async () => {
		const ctx = { vault: new FakeVault(NOTES), search: async () => [], maxResultChars: 5000, approve: async () => "reject" } as unknown as ToolContext;
		expect(await searchNotes.execute({ query: "x" }, ctx)).toBe('No notes matched "x". Try different keywords or list_notes.');
		expect(await searchPassages.execute({ query: "x" }, ctx)).toBe('No passages matched "x". Try other words, or list_notes.');
		expect(await grepVault.execute({ pattern: "zeppelin" }, ctx)).toBe('No note contains "zeppelin".');
	});
});
