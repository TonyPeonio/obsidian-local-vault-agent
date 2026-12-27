import { afterEach, describe, expect, it } from "vitest";
import { t } from "../../src/i18n";
import type { ChatMessage } from "../../src/types";
import { type Started, settle, startPlugin, stopPlugin, until } from "./app";

/**
 * On the whole plugin: every way in which text of a note gets into a chat, its folder excluded afterwards, and another
 * question. The model starts afresh with that one (src/excluded-since.ts); the person keeps the chat.
 */

afterEach(stopPlugin);

const DIARY = "Private/Diary.md";
const notes = {
	[DIARY]: "# Diary\n\nThe zebra ate my hat. See [[Hats]] and [[Shops]].\n",
	"Ideas/Plan.md": "# Plan\n\nBuy a hat. See [[Hats]] and [[Shops]].\n",
	"Private/Loner.md": "The zebra is in debt.\n",
	"Hats.md": "Straw or felt.\n",
	"Shops.md": "Two in town.\n",
	"Prompts/Explain.md": "Explain {{selection}} simply\n",
	"Prompts/Seen.md": "What did I write about {{selection}}?\n",
	"Prompts/Fix.md": "---\nresult: replace selection\n---\nCorrect the text below as in [[Hats]].\n\n{{selection}}\n",
};
const settings = { preSearch: false };
const QUIZ = JSON.stringify([{ question: "What did the zebra eat?", answer: "My hat.", source: DIARY, quote: "The zebra ate my hat." }]);
const SEA = "Write me a poem about the sea";

const sent = (p: Started) => JSON.stringify(p.server.chats.at(-1)!.messages);
const lines = (p: Started) => Array.from(p.panel.querySelectorAll(".lva-unread"));
const exclude = (p: Started) => (p.plugin.settings.excludedFolders = ["Private"]);

async function askSea(p: Started): Promise<void> {
	p.server.replies = [{ content: "The sea is blue." }];
	await p.ask(SEA);
	await until("the answer", () => p.bubbles.at(-1)?.startsWith("The sea is blue."));
	await p.answered();
}
/** Runs a command on the diary's sentence, and waits for the answer. */
async function onSelection(p: Started, command: string): Promise<void> {
	p.app.open(DIARY, "The zebra ate my hat.");
	p.server.replies = [{ content: "It is about lunch." }];
	p.run(command);
	await until("the answer", () => p.bubbles.at(-1)?.startsWith("It is about lunch."));
}
/** A long answer is being written, and ends when the returned function is called. */
async function busy(p: Started): Promise<() => void> {
	let go = () => {};
	p.server.replies = [{ content: "The first letter.", wait: new Promise<void>((done) => (go = done)) }];
	await p.ask("What is alpha?");
	await until("the turn", () => p.running);
	return go;
}

const WAYS: Record<string, (p: Started) => Promise<unknown>> = {
	"the open note": async (p) => {
		p.app.open(DIARY);
		p.server.replies = [{ content: "It is about lunch." }];
		await p.ask("What is this note about?");
		await until("the answer", () => p.bubbles.at(-1)?.startsWith("It is about lunch."));
	},
	"the selected text": async (p) => {
		p.app.open(DIARY, "The zebra ate my hat.");
		p.run("ask-about-selection");
		await until("the text", () => p.input.value.includes("zebra"));
		p.server.replies = [{ content: "It is about lunch." }];
		await p.ask(`${p.input.value}What is this about?`);
		await until("the answer", () => p.bubbles.at(-1)?.startsWith("It is about lunch."));
	},
	"a prompt of one's own": (p) => onSelection(p, "prompt-explain"),
	"a prompt of one's own that a search was made for": async (p) => {
		p.plugin.settings.preSearch = true;
		await onSelection(p, "prompt-seen");
		expect(sent(p)).toContain("search_passages");
	},
	"a prompt of one's own that changes the text, when the whole assistant does it": (p) => onSelection(p, "prompt-fix"),
	"a prompt of one's own that waited while another note was opened": async (p) => {
		const go = await busy(p);
		p.server.replies.push({ content: "It is about lunch." });
		p.app.open(DIARY, "The zebra ate my hat.");
		p.run("prompt-explain");
		await until("the queue", () => p.panel.textContent!.includes("zebra"));
		p.app.open("Ideas/Plan.md");
		go();
		await until("the answer", () => p.bubbles.at(-1)?.startsWith("It is about lunch."));
	},
	"a prompt of one's own that was changed and sent again": async (p) => {
		await onSelection(p, "prompt-explain");
		await p.answered();
		p.server.replies = [{ content: "It is about lunch, in short." }];
		await p.click(t("view.edit"));
		await p.ask(p.input.value.replace("simply", "in three words"));
		await until("the answer", () => p.bubbles.at(-1)?.startsWith("It is about lunch, in short."));
	},
	"a quick answer, and what was asked further": async (p) => {
		(p.plugin as unknown as { readSpeed: () => number }).readSpeed = () => 100;
		p.plugin.settings.preSearch = true;
		await onSelection(p, "prompt-seen");
		p.server.replies = [{ content: "Lunch it was." }];
		await p.click(t("view.quick.further"));
		await until("the answer", () => p.bubbles.at(-1)?.startsWith("Lunch it was."));
	},
	"what the model read, tried to change and asked for again": async (p) => {
		p.server.replies = [
			{ tool: "read_note", args: { path: "Diary" } },
			{ tool: "read_note", args: { path: "Diary" } },
			{ tool: "edit_notes", args: { edits: [{ path: "Diary", old_text: "The zebra ate my hats.", new_text: "The zebra ate my shoes." }] } },
			{ tool: "replace_note", args: { path: "Diary", content: "The zebra." } },
			{ content: "The zebra is still there." },
		];
		await p.ask("Change hats to shoes in my diary");
		await p.click(t("approve.reject"));
		await until("the answer", () => p.bubbles.at(-1)?.startsWith("The zebra is still there."));
	},
	"a note that was moved into the folder after it was read": async (p) => {
		p.app.addNote("Ideas/Lunch.md", "The zebra ate my hat.");
		p.server.replies = [{ tool: "read_note", args: { path: "Ideas/Lunch.md" } }, { content: "It is about lunch." }];
		await p.ask("What is in my note on lunch?");
		await until("the answer", () => p.bubbles.at(-1)?.startsWith("It is about lunch."));
		await p.app.fileManager.renameFile(p.app.file("Ideas/Lunch.md"), "Private/Lunch.md");
	},
	"the question about notes without a home": async (p) => {
		await p.ask("/garden");
		await p.click("Suggest links for orphans");
		p.server.replies = [{ content: "No good home." }];
		await p.click(await until("the button", () => p.buttons().find((label) => label.startsWith("Ask the model about"))));
		await until("the answer", () => p.bubbles.at(-1)?.startsWith("No good home."));
		expect(sent(p)).toContain("zebra");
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

describe("a folder is excluded, and the next question is asked", () => {
	for (const [name, way] of Object.entries(WAYS))
		it(`${name}: the model gets nothing of it, and the chat stays`, async () => {
			const p = await startPlugin({ notes, settings });
			await way(p);
			await p.answered();
			const chat = await until("it to be in the chat", () => (/zebra|Diary/.test(JSON.stringify(p.stored("chat.json"))) ? (p.stored("chat.json").messages as ChatMessage[]) : null));
			// Whatever adds to a chat says what was excluded then.
			expect(chat.filter((m) => m.role === "user" && !m.nudge && m.excluded === undefined)).toEqual([]);
			const shown = p.bubbles;
			expect(lines(p)).toEqual([]);
			exclude(p);
			await askSea(p);
			expect(sent(p)).toContain(SEA);
			expect(sent(p)).not.toMatch(/zebra|lunch|\[\[Private/i);
			// All of it is on screen, and under the line stands what the model reads.
			expect(p.bubbles).toEqual([...shown, SEA, expect.stringContaining("The sea is blue.")]);
			expect(lines(p).map((line) => [line.textContent, line.nextElementSibling?.querySelector(".lva-bubble")?.textContent])).toEqual([[t("view.unread"), SEA]]);
			// And in the file.
			const saved = await until("the chat to be saved", () => (JSON.stringify(p.stored("chat.json")).includes("The sea is blue.") ? p.stored("chat.json") : null));
			expect(saved.earlier.map((m: ChatMessage) => m.content)).toEqual(chat.map((m) => m.content));
			// From there the chat goes on as ever.
			p.server.replies = [{ content: "Of the sea." }];
			await p.ask("What was that poem about?");
			await until("the answer", () => p.bubbles.at(-1)?.startsWith("Of the sea."));
			expect(sent(p)).toContain(SEA);
			expect(lines(p)).toHaveLength(1);
		});
});

it("nothing is taken away while the setting stays as it is, or when a folder is allowed again", async () => {
	const p = await startPlugin({ notes, settings: { ...settings, excludedFolders: ["templates", "Work"] } });
	await WAYS["the open note"](p);
	await p.answered();
	await askSea(p);
	expect(sent(p)).toContain("zebra");
	p.plugin.settings.excludedFolders = ["Templates"];
	await askSea(p);
	expect(sent(p)).toContain("zebra");
	expect(lines(p)).toEqual([]);
});

it("a folder excluded while the model was still being loaded for a question on its note: the next one starts afresh", async () => {
	const p = await startPlugin({ notes, settings: { ...settings, warmUp: true } });
	let loaded = () => {};
	p.server.warming = new Promise<void>((done) => (loaded = done));
	await p.chat();
	p.app.open(DIARY);
	p.input.dispatchEvent(new Event("focus"));
	await until("the model to be loaded", () => p.server.warmUps > 0);
	p.server.replies = [{ content: "It is about lunch." }];
	await p.ask("What is this note about?");
	await until("the note to be attached", () => p.panel.querySelector(".lva-attached"));
	await settle(20);
	exclude(p);
	loaded();
	await until("the answer", () => p.bubbles.at(-1)?.startsWith("It is about lunch."));
	await p.answered();
	await askSea(p);
	expect(sent(p)).not.toMatch(/zebra|lunch/);
	expect(lines(p)).toHaveLength(1);
});

it("a folder allowed while the model was being loaded, and excluded again later: what was read of it is not sent", async () => {
	const p = await startPlugin({ notes, settings: { ...settings, warmUp: true, excludedFolders: ["Private"] } });
	let loaded = () => {};
	p.server.warming = new Promise<void>((done) => (loaded = done));
	await p.chat();
	p.input.dispatchEvent(new Event("focus"));
	await until("the model to be loaded", () => p.server.warmUps > 0);
	p.server.replies = [{ tool: "read_note", args: { path: DIARY } }, { content: "It is about lunch." }];
	await p.ask("What is in my diary?");
	await until("the turn", () => p.running);
	await settle(20);
	p.plugin.settings.excludedFolders = [];
	loaded();
	await until("the answer", () => p.bubbles.at(-1)?.startsWith("It is about lunch."));
	await p.answered();
	expect(sent(p)).toContain("zebra");
	exclude(p);
	await askSea(p);
	expect(sent(p)).not.toMatch(/zebra|lunch/);
});

it("a report made after the folder was excluded is read with the next question", async () => {
	const p = await startPlugin({ notes, settings });
	await WAYS["the open note"](p);
	await p.answered();
	exclude(p);
	p.app.open("Ideas/Plan.md");
	p.run("related-notes");
	await until("the list", () => p.bubbles.length === 4);
	await askSea(p);
	expect(sent(p)).toContain("/related");
	expect(sent(p)).not.toMatch(/zebra|lunch/);
	expect(lines(p)[0].nextElementSibling?.querySelector(".lva-bubble")?.textContent).toBe("/related");
});

describe("a text that was made before the folder was excluded is not sent by itself afterwards", () => {
	const notSent = async (p: Started, before: number) => {
		await until("the line that says so", () => p.panel.textContent!.includes(t("view.excluded.since")));
		await p.answered();
		expect(p.server.chats).toHaveLength(before);
		expect(p.running).toBe(false);
	};

	it("what waited for the answer before it goes back into the box, in its order", async () => {
		const p = await startPlugin({ notes, settings });
		const go = await busy(p);
		p.app.open(DIARY, "The zebra ate my hat.");
		p.run("prompt-explain");
		await until("the queue", () => p.panel.textContent!.includes("zebra"));
		await p.ask("And what is beta?");
		exclude(p);
		go();
		await notSent(p, 1);
		expect(p.input.value).toBe("Explain The zebra ate my hat. simply\n\nAnd what is beta?");
		// What stands in the box is sent when the person sends it.
		p.server.replies = [{ content: "The second letter." }];
		await p.ask("And what is beta?");
		await until("the answer", () => p.bubbles.at(-1)?.startsWith("The second letter."));
	});

	it("the question a button holds", async () => {
		const p = await startPlugin({ notes, settings });
		await p.ask("/garden");
		await p.click("Suggest links for orphans");
		const button = await until("the button", () => p.buttons().find((label) => label.startsWith("Ask the model about")));
		exclude(p);
		await p.click(button);
		await notSent(p, 0);
	});

	it("the question a button under a report holds", async () => {
		const text = Array.from({ length: 12 }, (_, i) => `The zebra ate hat number ${i} on a day in spring.`).join("\n");
		const p = await startPlugin({ notes: { "Private/One.md": text, "Private/Another.md": text }, settings });
		await p.ask("/garden");
		await until("the button", () => p.buttons().includes("Review similar notes"));
		exclude(p);
		await p.click("Review similar notes");
		await notSent(p, 0);
	});

	it("nor lost when the question before it is being corrected just then", async () => {
		const p = await startPlugin({ notes, settings });
		await askSea(p);
		const job = p.plugin.busy.acquire("job", "Digest")!;
		await p.ask("And one about the moon?");
		await until("the queue", () => p.panel.querySelector(".lva-queued"));
		await p.click(t("view.edit"));
		exclude(p);
		job.release();
		await notSent(p, 1);
		expect(p.input.value).toBe("And one about the moon?");
		p.key("Escape");
		expect(p.input.value).toBe("And one about the moon?");
	});

	it("the question under a quick answer", async () => {
		const p = await startPlugin({ notes });
		(p.plugin as unknown as { readSpeed: () => number }).readSpeed = () => 100;
		await onSelection(p, "prompt-seen");
		await p.answered();
		exclude(p);
		await p.click(t("view.quick.further"));
		await notSent(p, 1);
	});
});

it("a quiz that is going on ends when the folder of its question is excluded, and the note is not sent with the answer", async () => {
	const p = await startPlugin({ notes, settings });
	p.server.replies = [{ content: QUIZ }];
	await p.ask("Quiz me on Diary");
	await until("the question", () => p.bubbles.at(-1)?.includes("What did the zebra eat?"));
	await p.answered();
	exclude(p);
	const before = p.server.chats.length;
	await p.ask("Something with felt");
	await until("the end", () => p.bubbles.at(-1)?.includes("Quiz over"));
	expect(p.bubbles.at(-1)).toContain(t("view.quiz.excluded"));
	expect(p.server.chats).toHaveLength(before);
	// The next message is a question again.
	await askSea(p);
	expect(sent(p)).not.toContain("zebra");
});
