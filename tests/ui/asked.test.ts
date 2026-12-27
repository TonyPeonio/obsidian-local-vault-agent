import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { t } from "../../src/i18n";
import { startPlugin, stopPlugin, until, type Started } from "./app";
import { pdf } from "./obsidian";

/** What a question is about, in the chat: the note that is open, a folder, or a PDF. */

afterEach(stopPlugin);
afterEach(() => {
	pdf.js = null;
});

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
		expect(readFileSync("docs/guide.md", "utf8").replace(/\s+/g, " ")).toContain("or the open one is in an excluded folder, the first question of a chat gets a line that says so.");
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

describe("a question limited to a folder", () => {
	const CLIENTS = { "Clients/A/Pricing.md": "The price we agreed is 80 per hour.\n", "Clients/B/Pricing.md": "The price we agreed is 95 per hour.\n", "Private/B/Pay.md": "The price is secret.\n" };
	const row = (p: Started) => Array.from(p.panel.querySelectorAll(".lva-suggest-item"), (e) => e.textContent);

	it("the folder is picked with @, only its notes are found, and the chat says where it looks", async () => {
		const p = await startPlugin({ notes: CLIENTS });
		await p.chat();
		p.type("What price did we agree in @clients/b");
		expect(row(p)[0]).toBe("B/Folder in Clients");
		p.key("Enter");
		expect(p.input.value).toBe("What price did we agree in [[Clients/B/]] ");
		p.server.replies = [{ content: "95 per hour." }];
		p.key("Enter");
		await p.answered();
		expect(underQuestion(p)).toEqual([t("view.folder.only", { folder: "Clients/B/" })]);
		const sent = JSON.stringify(p.server.chats[0].messages.slice(1));
		expect(sent).toContain("95 per hour");
		expect(sent).not.toContain("80 per hour");
		expect(p.panel.querySelectorAll(".lva-found-card")).toHaveLength(1);
	});

	it("an excluded folder is not offered and not searched, and one that is not there is said, with nothing sent", async () => {
		const p = await startPlugin({ notes: CLIENTS, settings: { excludedFolders: ["Private"] } });
		await p.chat();
		p.type("@priv");
		expect(row(p)).toEqual([]);
		for (const folder of ["Private/B/", "Clents/"]) {
			const question = `What price did we agree in [[${folder}]]?`;
			await p.ask(question);
			await until("the chat to say so", () => p.panel.textContent?.includes(t("view.folder.none", { folder })));
			expect(p.input.value).toBe(question);
			p.type("");
		}
		expect(p.server.chats).toEqual([]);
		expect(p.running).toBe(false);
	});

	it("one that is not there leaves a question that is being corrected, and the chat, as they were", async () => {
		const p = await startPlugin({ notes: CLIENTS });
		p.server.replies = [{ content: "95 per hour." }];
		await p.ask("What price did we agree?");
		await p.answered();
		await p.click(t("view.edit"));
		p.type("What price did we agree in [[Clents/]]?");
		p.key("Enter");
		await until("the chat to say so", () => p.panel.textContent?.includes(t("view.folder.none", { folder: "Clents/" })));
		expect(p.bubbles[0]).toBe("What price did we agree?");
		expect(p.bubbles[1]).toMatch(/^95 per hour\./);
		expect(p.panel.textContent).toContain(t("view.edit.on"));
		expect(p.input.value).toBe("What price did we agree in [[Clents/]]?");
		expect(p.server.chats).toHaveLength(1);
	});

	it("a new one where a note is to go is no reason to refuse", async () => {
		const p = await startPlugin({ notes: CLIENTS });
		p.server.replies = [{ content: "Which call?" }];
		await p.ask("Create a note about the call in [[Clients/New/]]");
		await p.answered();
		expect(p.server.chats).toHaveLength(1);
		expect(underQuestion(p)).toEqual([]);
	});

	it("/find looks in it too", async () => {
		const p = await startPlugin({ notes: CLIENTS, settings: { excludedFolders: ["Private"] } });
		await p.ask("/find price in [[Clients/B/]]");
		await until("the passages", () => p.panel.querySelector(".lva-found-card"));
		expect(p.panel.querySelectorAll(".lva-found-card")).toHaveLength(1);
		expect(p.panel.querySelector(".lva-found-card")?.textContent).toContain("95 per hour");
		await p.ask("/find zeppelin in [[Clients/B/]]");
		await until("the answer", () => p.bubbles.includes("Nothing in Clients/B/ matches “zeppelin”. Try other words, or fewer."));
		await p.ask("/find price in [[Private/]]");
		await until("the answer", () => p.bubbles.some((b) => b.startsWith("There is no folder Private/")));
		expect(p.panel.querySelectorAll(".lva-found-card")).toHaveLength(1);
	});
});

describe("a question about a PDF", () => {
	/** What Obsidian's reader gives of a PDF with these pages; `read` are the pages it was asked for. */
	const doc = (pages: string[], read: number[] = []) => {
		pdf.js = { getDocument: () => ({ promise: Promise.resolve({ numPages: pages.length, getPage: async (n: number) => (read.push(n), { getTextContent: async () => ({ items: [{ str: pages[n - 1] }] }) }) }) }) };
		return read;
	};
	const FILES = { "Papers/Kinase.pdf": new ArrayBuffer(4), "Private/Letter.pdf": new ArrayBuffer(4), "Other.md": "Kinase: a gain of two.\n" };

	it("that is open is answered from it, and one in an excluded folder is not named", async () => {
		doc(["Kinase inhibitors.", "The main result is a tenfold gain."]);
		const p = await startPlugin({ notes: FILES, settings: { excludedFolders: ["Private"] } });
		p.app.open("Papers/Kinase.pdf");
		p.server.replies = [{ content: "A tenfold gain." }, { content: "I cannot tell." }];
		await p.ask("What is this paper's main result?");
		await p.answered();
		expect(underQuestion(p)).toEqual(["Attached: Papers/Kinase.pdf"]);
		const sent = JSON.stringify(p.server.chats[0].messages.slice(1));
		expect(sent).toContain("tenfold gain");
		expect(sent).toContain("this file open: Papers/Kinase.pdf");
		expect(sent).not.toContain("gain of two");
		p.app.open("Private/Letter.pdf");
		await p.ask("What does this PDF say about the kinase?");
		await until("the second answer", () => p.server.chats.length === 2 && !p.running);
		expect(JSON.stringify(p.server.chats[1])).not.toContain("Letter");
	});

	it("that is picked with @ is read no further than there is room for", async () => {
		const read = doc(Array.from({ length: 50 }, () => "word ".repeat(100)));
		const p = await startPlugin({ notes: FILES, settings: { excludedFolders: ["Private"], maxToolResultChars: 1000 } });
		await p.chat();
		p.type("@letter");
		expect(p.panel.querySelectorAll(".lva-suggest-item")).toHaveLength(0);
		p.type("What is in @kinase");
		p.key("Enter");
		expect(p.input.value).toBe("What is in [[Papers/Kinase.pdf]] ");
		p.server.replies = [{ content: "Words." }];
		p.key("Enter");
		await p.answered();
		// (Room for 2,000 characters; a page has 516.)
		expect(read).toEqual([1, 2, 3, 4]);
		expect(JSON.stringify(p.server.chats[0].messages)).toContain("truncated; use read_file with offset 2000 for the rest");
	});

	it("without a text says that only its name was sent", async () => {
		doc(["", ""]);
		const p = await startPlugin({ notes: FILES });
		p.server.replies = [{ content: "It is a scan." }];
		await p.ask("What is in [[Kinase.pdf]]?");
		await p.answered();
		expect(underQuestion(p)).toEqual([t("view.attached.noText", { files: "Papers/Kinase.pdf" })]);
	});
});

describe("a note dragged onto the message box", () => {
	const drop = (p: Started, text: string) => {
		const e = Object.assign(new Event("drop", { bubbles: true, cancelable: true }), { dataTransfer: { files: [], types: ["text/plain"], getData: (kind: string) => (kind === "text/plain" ? text : "") } });
		p.input.dispatchEvent(e);
		return e.defaultPrevented;
	};

	it("is put in as a link where the cursor is; an excluded one and other text are left to the browser", async () => {
		const p = await startPlugin({ notes: NOTES, settings: { excludedFolders: ["Private"] } });
		await p.chat();
		p.type("Compare with the garden");
		p.input.setSelectionRange(7, 7);
		expect(drop(p, "obsidian://open?vault=Notes%20%26%20more&file=Meetings%2FKickoff")).toBe(true);
		expect(p.input.value).toBe("Compare [[Meetings/Kickoff]] with the garden");
		expect(drop(p, "obsidian://open?vault=Notes%20%26%20more&file=Private%2FPay")).toBe(false);
		expect(drop(p, "some words")).toBe(false);
		expect(p.input.value).toBe("Compare [[Meetings/Kickoff]] with the garden");
	});
});
