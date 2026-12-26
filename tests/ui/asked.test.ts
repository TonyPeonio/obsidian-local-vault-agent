import { afterEach, describe, expect, it } from "vitest";
import { t } from "../../src/i18n";
import { startPlugin, stopPlugin, until, type Started } from "./app";

/** What a question is about, in the chat: the note that is open. */

afterEach(stopPlugin);

const NOTES = { "Meetings/Kickoff.md": "The budget is 1,200 euros.\n", "Projects/Garden.md": "The budget of the garden is 400 euros.\n", "Private/Pay.md": "The budget is secret.\n" };
const QUESTION = "What does this note say about the budget?";
const asked = (p: Started, n = p.server.chats.length - 1): string => p.server.chats[n].messages.at(-1).content;
const underQuestion = (p: Started) => Array.from(p.panel.querySelectorAll(".lva-attached"), (e) => e.textContent);

describe("a question about the open note", () => {
	it("is sent with that note, and the chat says which one it was", async () => {
		const p = await startPlugin({ notes: NOTES });
		p.app.open("Meetings/Kickoff.md");
		p.server.replies = [{ content: "1,200 euros." }];
		await p.ask(QUESTION);
		await p.answered();
		expect(underQuestion(p)).toEqual(["Attached: Meetings/Kickoff"]);
		expect(asked(p)).toContain("The budget is 1,200 euros.");
		expect(JSON.stringify(p.server.chats)).not.toContain("400 euros");
		expect(p.panel.querySelector(".lva-found")).toBeNull();
		// The bubble shows what was typed, nothing more.
		expect(p.bubbles[0]).toBe(QUESTION);
	});

	it("one in an excluded folder is not sent, and the chat says that nothing was attached", async () => {
		const p = await startPlugin({ notes: NOTES, settings: { excludedFolders: ["Private"] } });
		p.app.open("Private/Pay.md");
		p.server.replies = [{ content: "Which note?" }, { content: "That one." }];
		await p.ask(QUESTION);
		await p.answered();
		expect(underQuestion(p)).toEqual([t("view.openNote.none")]);
		expect(JSON.stringify(p.server.chats)).not.toMatch(/secret|Private/);
		// Later in a chat "this note" may be one it was about: nothing to say then.
		await p.ask("And who wrote this note?");
		await p.answered();
		expect(underQuestion(p)).toHaveLength(1);
	});

	it("means the note that was open when it was sent, not the one open when the model is free", async () => {
		const p = await startPlugin({ notes: NOTES });
		let go = () => undefined as void;
		p.server.replies = [{ content: "The first answer, slowly.", wait: new Promise<void>((r) => (go = r)) }, { content: "1,200 euros." }];
		await p.ask("Hello there");
		await until("the first reply to begin", () => p.panel.querySelector(".lva-streaming"));
		p.app.open("Meetings/Kickoff.md");
		await p.ask(QUESTION);
		p.app.open("Projects/Garden.md");
		go();
		await until("the second question to be sent", () => p.server.chats.length === 2);
		await p.answered();
		expect(asked(p)).toContain("The budget is 1,200 euros.");
		expect(underQuestion(p)).toEqual(["Attached: Meetings/Kickoff"]);
	});

	it("where reading is slow is answered from the note alone, and says so, also when the chat is opened again", async () => {
		const p = await startPlugin({ notes: NOTES });
		(p.plugin as unknown as { readSpeed: () => number }).readSpeed = () => 100;
		p.app.open("Meetings/Kickoff.md");
		p.server.replies = [{ content: "1,200 euros." }, { content: "Still 1,200 euros." }];
		await p.ask(QUESTION);
		await p.answered();
		expect(p.server.chats[0].tools).toBeUndefined();
		expect(p.panel.querySelector(".lva-quick span")?.textContent).toBe(t("view.quick.note.attached"));
		await until("the chat to be saved", () => JSON.stringify(p.stored("chat.json") ?? "").includes('"quick":true'));
		await p.app.close();
		await p.chat();
		await until("the chat to be drawn again", () => p.panel.querySelector(".lva-quick span")?.textContent === t("view.quick.note.attached"));
		await p.click(t("view.quick.further"));
		await p.answered();
		expect(p.server.chats[1].tools.length).toBeGreaterThan(10);
		expect(p.bubbles.at(-2)).toBe(t("view.quick.furtherAsk", { question: QUESTION }));
	});
});
