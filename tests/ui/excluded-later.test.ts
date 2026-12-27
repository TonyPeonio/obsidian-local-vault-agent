import { afterEach, expect, it } from "vitest";
import { t } from "../../src/i18n";
import { type Started, startPlugin, stopPlugin, until } from "./app";

/** On the whole plugin: every way in which text of a note gets into a chat, its folder excluded afterwards, and another question. */

afterEach(stopPlugin);

const DIARY = "Private/Diary.md";
const notes = {
	[DIARY]: "# Diary\n\nThe zebra ate my hat. See [[Hats]] and [[Shops]].\n",
	"Ideas/Plan.md": "# Plan\n\nBuy a hat. See [[Hats]] and [[Shops]].\n",
	"Private/Loner.md": "The zebra is in debt.\n",
	"Hats.md": "Straw or felt.\n",
	"Shops.md": "Two in town.\n",
	"Prompts/Explain.md": "Explain {{selection}} simply\n",
};
const QUIZ = JSON.stringify([{ question: "What did the zebra eat?", answer: "My hat.", source: DIARY, quote: "The zebra ate my hat." }]);

/** What is in the chat, sent with a question after "Private" was excluded. */
async function asksOn(p: Started): Promise<string> {
	await p.answered();
	p.plugin.settings.excludedFolders = ["Private"];
	p.server.replies = [{ content: "The sea is blue." }];
	await p.ask("Write me a poem about the sea");
	await until("the answer", () => p.bubbles.some((b) => b.startsWith("The sea is blue.")));
	return JSON.stringify(p.server.chats.at(-1)!.messages);
}

const WAYS: Record<string, (p: Started) => Promise<unknown>> = {
	"the selected text": async (p) => {
		p.app.open(DIARY, "The zebra ate my hat.");
		p.run("ask-about-selection");
		await until("the text", () => p.input.value.includes("zebra"));
		p.server.replies = [{ content: "It is about lunch." }];
		await p.ask(`${p.input.value}What is this about?`);
		await until("the answer", () => p.bubbles.at(-1)?.startsWith("It is about lunch."));
	},
	"a prompt of one's own": async (p) => {
		p.app.open(DIARY, "The zebra ate my hat.");
		p.server.replies = [{ content: "It is about lunch." }];
		p.run("prompt-explain");
		await until("the answer", () => p.bubbles.at(-1)?.startsWith("It is about lunch."));
	},
	"a prompt of one's own that waited while another note was opened": async (p) => {
		let go = () => {};
		p.server.replies = [{ content: "The first letter.", wait: new Promise<void>((done) => (go = done)) }, { content: "It is about lunch." }];
		await p.ask("What is alpha?");
		await until("the turn", () => p.running);
		p.app.open(DIARY, "The zebra ate my hat.");
		p.run("prompt-explain");
		await until("the queue", () => p.panel.textContent!.includes("zebra"));
		p.app.open("Ideas/Plan.md");
		go();
		await until("the answer", () => p.bubbles.at(-1)?.startsWith("It is about lunch."));
	},
	"a prompt of one's own that was changed and sent again with another note open": async (p) => {
		p.app.open(DIARY, "The zebra ate my hat.");
		p.server.replies = [{ content: "It is about lunch." }, { content: "It is about lunch, in short." }];
		p.run("prompt-explain");
		await until("the answer", () => p.bubbles.at(-1)?.startsWith("It is about lunch."));
		await p.answered();
		p.app.open("Ideas/Plan.md");
		await p.click(t("view.edit"));
		await p.ask(p.input.value.replace("simply", "in three words"));
		await until("the answer", () => p.bubbles.at(-1)?.startsWith("It is about lunch, in short."));
	},
	"what the model asked for by the note's bare name": async (p) => {
		p.server.replies = [
			{ tool: "read_note", args: { path: "Diary" } },
			{ tool: "read_note", args: { path: "Diary" } },
			{ tool: "edit_notes", args: { edits: [{ path: "Diary", old_text: "The zebra ate my hats.", new_text: "The zebra ate my shoes." }] } },
			{ tool: "replace_note", args: { path: "Diary", content: "The zebra." } },
			{ content: "I could not." },
		];
		await p.ask("Change hats to shoes in my diary");
		await p.click(t("approve.reject"));
		await until("the answer", () => p.bubbles.at(-1)?.startsWith("I could not."));
		expect(JSON.stringify(p.server.chats.at(-1)!.messages).match(/zebra/g)!.length).toBeGreaterThan(5);
	},
	"the question about notes without a home": async (p) => {
		await p.ask("/garden");
		await p.click("Suggest links for orphans");
		p.server.replies = [{ content: "No good home." }];
		await p.click(await until("the button", () => p.buttons().find((label) => label.startsWith("Ask the model about"))));
		await until("the answer", () => p.bubbles.at(-1)?.startsWith("No good home."));
		expect(JSON.stringify(p.server.chats.at(-1)!.messages)).toContain("zebra");
	},
	"related notes": async (p) => {
		await p.chat();
		p.app.open("Ideas/Plan.md");
		p.run("related-notes");
		await until("the list", () => p.bubbles.length === 2);
	},
	"a quiz": async (p) => {
		p.server.replies = [{ content: QUIZ }];
		await p.ask("Quiz me on Diary");
		await until("the question", () => p.bubbles.at(-1)?.includes("What did the zebra eat?"));
		await p.answered();
		await p.ask("stop");
		await until("the end", () => p.bubbles.at(-1)?.includes("Quiz over"));
	},
};

for (const [name, way] of Object.entries(WAYS))
	it(`${name} is not sent with the next question when its folder was excluded meanwhile`, async () => {
		const p = await startPlugin({ notes, settings: { preSearch: false } });
		await way(p);
		await until("it to be in the chat", () => /zebra|Diary/.test(JSON.stringify(p.stored("chat.json"))));
		const sent = await asksOn(p);
		expect(sent).toContain("poem about the sea");
		expect(sent).not.toMatch(/zebra|\[\[Private/);
	});

it("a quiz that is going on ends when the folder of its question is excluded, and the note is not sent with the answer", async () => {
	const p = await startPlugin({ notes, settings: { preSearch: false } });
	p.server.replies = [{ content: QUIZ }];
	await p.ask("Quiz me on Diary");
	await until("the question", () => p.bubbles.at(-1)?.includes("What did the zebra eat?"));
	await p.answered();
	p.plugin.settings.excludedFolders = ["Private"];
	const before = p.server.chats.length;
	await p.ask("Something with felt");
	await until("the end", () => p.bubbles.at(-1)?.includes("Quiz over"));
	expect(p.bubbles.at(-1)).toContain(t("view.quiz.excluded"));
	expect(p.server.chats).toHaveLength(before);
	// The next message is a question again.
	p.server.replies = [{ content: "The sea is blue." }];
	await p.ask("Write me a poem about the sea");
	await until("the answer", () => p.bubbles.at(-1)?.startsWith("The sea is blue."));
	expect(JSON.stringify(p.server.chats.at(-1)!.messages)).not.toContain("zebra");
});
