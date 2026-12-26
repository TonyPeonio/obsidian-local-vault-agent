import { describe, expect, it } from "vitest";
import { MAX_PROMPTS, examplePrompts, fillPrompt, ownPrompts, parseOwnPrompt, promptId, promptsReply, slashItems, type OwnPrompt } from "../src/own-prompts";
import type { NoteInfo } from "../src/types";

const note = (path: string): NoteInfo => {
	const slash = path.lastIndexOf("/");
	return { path, basename: path.slice(slash + 1).replace(/\.md$/, ""), folder: slash < 0 ? "" : path.slice(0, slash), mtime: 0, ctime: 0, size: 0 };
};
const ids = (paths: string[], folder = "Prompts") => ownPrompts(paths.map(note), folder).map((p) => p.id);
const none = { input: "", selection: "", note: null };

describe("the notes that are prompts", () => {
	it("are those in the folder and below it, typed as their names in small letters", () => {
		expect(ids(["Prompts/Explain simply.md", "Prompts/Work/Mail  to a client!.md", "Prompts.md", "Other/Prompts/No.md", "PromptsOld/No.md"])).toEqual(["explain-simply", "mail-to-a-client"]);
		expect(ids(["prompts/A.md"], "/Prompts/")).toEqual(["a"]);
		expect(ids(["Prompts/A.md"], " ")).toEqual([]);
	});

	it("keep letters of any language, and leave out a name without one", () => {
		expect(["Übersetzen", "要約", "हिन्दी", "!!!"].map(promptId)).toEqual(["übersetzen", "要約", "हिन्दी", ""]);
		expect(ids(["Prompts/!!!.md"])).toEqual([]);
	});

	it("never take the name of a command, of a model's switch or of each other", () => {
		expect(ids(["Prompts/Summarize.md", "Prompts/think.md", "Prompts/A/Mail.md", "Prompts/B/mail.md"]).sort()).toEqual(["mail", "mail-2", "my-summarize", "my-think"]);
	});

	it("stop at a hundred", () => {
		expect(ids(Array.from({ length: 130 }, (_, i) => `Prompts/P${i}.md`))).toHaveLength(MAX_PROMPTS);
	});
});

describe("typing one", () => {
	const prompts = ownPrompts([note("Prompts/Translate.md"), note("Prompts/Übersetzen.md"), note("Prompts/Summarize.md"), note("Prompts/Garble.md")], "Prompts");

	it("finds it with the words after it, line breaks kept", () => {
		expect(parseOwnPrompt("/Translate German\nand French", prompts)).toMatchObject({ prompt: { id: "translate" }, input: "German\nand French" });
		// The same letters written the other way (as macOS does).
		expect(parseOwnPrompt("/übersetzen".normalize("NFD"), prompts)?.prompt.id).toBe("übersetzen");
		expect(parseOwnPrompt("/translation", prompts)).toBeNull();
		expect(parseOwnPrompt("translate this", prompts)).toBeNull();
		expect(parseOwnPrompt("/summarize", prompts)).toBeNull();
	});

	it("lists what begins with the letters first, the own before the plugin's", () => {
		const keys = (q: string) => slashItems(q, prompts).map((i) => i.key);
		expect(keys("ga").slice(0, 2)).toEqual(["own:garble", "garden"]);
		// "/sum" and Enter is still the plugin's own command, not "/my-summarize".
		expect(keys("sum")).toEqual(["summarize", "own:my-summarize"]);
	});

	it("shows three of them at most before a letter is typed", () => {
		const keys = slashItems("", prompts).map((i) => i.key);
		expect(keys.filter((k) => k.startsWith("own:"))).toHaveLength(3);
		expect(keys[3]).toBe("find");
	});
});

describe("what is sent", () => {
	it("is the note without its properties, with the placeholders filled in", () => {
		const content = "---\ntags: [prompt]\n---\nTranslate into {{ Input }}:\n{{selection}}\nfrom {{note}}\n";
		expect(fillPrompt(content, { input: "German", selection: " Hi \n", note: "A/B.md" })).toEqual({ text: "Translate into German:\nHi\nfrom [[A/B]]" });
	});

	it("puts the words at the end when the prompt has no place for them", () => {
		expect(fillPrompt("Write a mail.", { ...none, input: "to Ana" })).toEqual({ text: "Write a mail.\n\nto Ana" });
		expect(fillPrompt("Write a mail.", none)).toEqual({ text: "Write a mail." });
	});

	it("does not fill in what was filled in, nor read a dollar sign as a pattern", () => {
		expect(fillPrompt("{{selection}} / {{input}}", { input: "$& $1", selection: "{{input}}", note: null })).toEqual({ text: "{{input}} / $& $1" });
		expect(fillPrompt("Keep {{title}}.", none)).toEqual({ text: "Keep {{title}}." });
	});

	it("is nothing when something it needs is missing, and says what", () => {
		expect(fillPrompt("---\na: 1\n---\n\n", none)).toEqual({ missing: "empty" });
		// A block with nothing in it ends at once, and not at a line across the page further down.
		for (const mark of ["", "\uFEFF"]) expect(fillPrompt(`${mark}---\n---\nTranslate this:\n\n{{input}}\n\n---\nKeep the links.\n`, { ...none, input: "Hello" })).toEqual({ text: "Translate this:\n\nHello\n\n---\nKeep the links." });
		expect(fillPrompt("{{selection}} {{input}}", none)).toEqual({ missing: "selection" });
		expect(fillPrompt("{{note}}", none)).toEqual({ missing: "note" });
		expect(fillPrompt("{{input}}", none)).toEqual({ missing: "input" });
	});
});

describe("the examples and /prompts", () => {
	it("work as they are", () => {
		const made = examplePrompts("My/Prompts/");
		expect(made.map((m) => m.path)).toEqual(["My/Prompts/Translate.md", "My/Prompts/Explain simply.md", "My/Prompts/Open questions.md"]);
		for (const m of made) expect(fillPrompt(m.content, { input: "German", selection: "Hi", note: "A.md" })).toHaveProperty("text");
		expect(ids(made.map((m) => m.path), "My/Prompts")).toEqual(["explain-simply", "open-questions", "translate"]);
	});

	it("says which there are, how to make one, or that they are off", () => {
		const one: OwnPrompt[] = [{ id: "translate", title: "Translate", path: "Prompts/Translate.md" }];
		expect(promptsReply(one, "Prompts")).toContain("- `/translate` [[Prompts/Translate|Translate]]");
		expect(promptsReply([], "Prompts")).toContain("no prompts of your own yet");
		expect(promptsReply([], "")).toContain("switched off");
	});
});
