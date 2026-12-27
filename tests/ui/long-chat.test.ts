import { afterEach, describe, expect, it, vi } from "vitest";
import { t } from "../../src/i18n";
import type { ChatMessage } from "../../src/types";
import { PLUGIN_DIR, type Reply, settle, type Started, startPlugin, stopPlugin, until } from "./app";

/** A chat that outgrows the model's window: the model no longer gets its beginning, the person keeps all of it. */

afterEach(async () => {
	vi.restoreAllMocks();
	await stopPlugin();
});

const NUMBERS = [1, 2, 3, 4, 5, 6];
const question = (n: number) => `What are the main points of [[Chapter ${n}]]?`;
const notes = Object.fromEntries(NUMBERS.map((n) => [`Chapter ${n}.md`, `# Chapter ${n}\n\n${"Some sentence of the chapter. ".repeat(260)}`]));
const settings = { numCtx: 16384, preSearch: false, warmUp: false };

const questions = (p: Started) => Array.from(p.panel.querySelectorAll(".lva-user .lva-bubble"), (b) => b.textContent);
/** The question right under the line, or null when there is no line. */
const readFrom = (p: Started) => {
	const lines = p.panel.querySelectorAll(".lva-unread");
	expect(lines.length).toBeLessThan(2);
	return lines[0]?.nextElementSibling?.querySelector(".lva-bubble")?.textContent ?? null;
};
const typed = (messages: ChatMessage[]) => messages.filter((m) => m.role === "user").map((m) => m.content.split("\n")[0]);
/** The questions the model got with the last request. */
const sent = (p: Started) => typed(p.server.chats.at(-1).messages);

async function study(asked = NUMBERS): Promise<Started> {
	const p = await startPlugin({ notes, settings });
	for (const n of asked) {
		p.server.replies = [{ content: `Answer ${n}.` }];
		await p.ask(question(n));
		await p.answered();
	}
	return p;
}
const saved = (p: Started) => until("the chat to be saved", () => (p.stored("chat.json")?.messages ? p.stored("chat.json") : null));

describe("a chat that outgrows the model's window", () => {
	it("shows from where on the model still reads it, and no line while it reads all", async () => {
		const p = await study([1]);
		expect(readFrom(p)).toBeNull();
		const long = await study();
		expect(questions(long)).toEqual(NUMBERS.map(question));
		const first = sent(long)[0];
		expect(sent(long).length).toBeLessThan(6);
		expect(readFrom(long)).toBe(first);
		expect(long.panel.querySelector(".lva-unread")?.textContent).toBe(t("view.unread"));
	});

	it("finds the place when the same question was asked again and again", async () => {
		const p = await study([1, 1, 1, 1, 1, 1]);
		const kept = sent(p).length;
		expect(kept).toBeLessThan(6);
		const line = p.panel.querySelector(".lva-unread");
		const under = Array.from(p.panel.querySelectorAll(".lva-user")).filter((q) => line!.compareDocumentPosition(q) & Node.DOCUMENT_POSITION_FOLLOWING);
		expect(under).toHaveLength(kept);
	});

	it("is copied, saved and drawn again after a restart with all of it", async () => {
		const copied: string[] = [];
		vi.spyOn(navigator.clipboard, "writeText").mockImplementation(async (s) => void copied.push(s));
		const p = await study();
		const first = readFrom(p);
		await p.click(t("view.copyChat"));
		for (const n of NUMBERS) expect(copied[0]).toContain(`Answer ${n}.`);
		await settle(600);
		const chat = await saved(p);
		expect([typed(chat.earlier), typed(chat.messages)]).toEqual([NUMBERS.slice(0, 6 - sent(p).length).map(question), sent(p)]);

		const again = await startPlugin({ notes, settings, files: { [`${PLUGIN_DIR}/chat.json`]: JSON.stringify(chat) } });
		await again.chat();
		expect(questions(again)).toEqual(NUMBERS.map(question));
		expect(readFrom(again)).toBe(first);
		again.server.replies = [{ content: "And on." }];
		await again.ask("Go on with that?");
		await again.answered();
		expect(sent(again)).not.toContain(question(1));
		await settle(600);
		expect(typed(again.stored("chat.json").earlier)).toContain(question(1));
	});

	it("is in the list of past chats under its first question, and opens whole", async () => {
		const p = await study();
		const first = readFrom(p);
		await p.click(t("view.newChat"));
		expect(readFrom(p)).toBeNull();
		p.run("past-chats");
		await p.dialogWith(t("past.asked", { n: 6 }));
		const row = p.dialog!.modalEl.querySelector<HTMLButtonElement>(".lva-past-open")!;
		expect(row.querySelector(".lva-past-title")?.textContent).toBe("What are the main points of Chapter 1?");
		row.click();
		await until("the chat", () => questions(p).length === 6 && !p.dialog);
		expect(readFrom(p)).toBe(first);
		// It is the chat of this session again, with its beginning.
		await until("the file", () => p.stored("chat.json")?.earlier);
		expect(typed(p.stored("chat.json").earlier)[0]).toBe(question(1));
	});

	it("is saved whole when the next question, which cuts it for the first time, is asked before the file is written", async () => {
		let cut = 0;
		for (const n of [2, 3, 4]) {
			const p = await study(NUMBERS.slice(0, n - 1));
			const whole = p.panel.querySelector(".lva-unread") === null;
			p.server.replies = [{ content: "A very long answer indeed.", wait: new Promise(() => {}) }];
			await p.ask(question(n));
			await until("the turn", () => p.running && p.server.chats.length === n);
			await settle(600);
			const chat = await saved(p);
			expect([...typed(chat.earlier ?? []), ...typed(chat.messages)]).toEqual(NUMBERS.slice(0, n).map(question));
			if (whole && chat.earlier) cut++;
		}
		expect(cut).toBe(1);
	});

	it("'Save as a new note' under an answer the model no longer gets still knows its question", async () => {
		const p = await study();
		p.panel.querySelector<HTMLButtonElement>(`[aria-label="${t("view.saveNote")}"]`)!.click();
		await p.dialogWith("Answer 1.");
		expect(p.dialog!.modalEl.textContent).toContain("What are the main points of Chapter 1");
	});
});

describe("'Undo every change from the agent's last message'", () => {
	const NOTE = "Chapter 1.md";
	const add = (line: string): Reply => ({ tool: "append_to_note", args: { path: NOTE, content: line } });
	const lines = (p: Started) => p.app.text(NOTE)!.split("\n").filter((l) => l.startsWith("Line "));
	/** Runs the command and approves every diff it shows; how many there were. */
	async function undoAll(p: Started): Promise<number> {
		let shown = 0;
		p.run("undo-last-message");
		for (;;) {
			await settle(60);
			if (!p.dialog) return shown;
			shown++;
			await p.click(t("approve.approve"));
		}
	}

	it("takes back the last message alone, also after the beginning of the chat was cut", async () => {
		const p = await startPlugin({ notes, settings: { ...settings, autoApproveEdits: true } });
		for (const n of NUMBERS) {
			p.server.replies = [add(`Line ${n}`), { content: "Added." }];
			await p.ask(`Add line ${n} about [[Chapter ${n}]]`);
			await p.answered();
		}
		expect(readFrom(p)).not.toBeNull();
		expect(lines(p)).toHaveLength(6);
		expect(await undoAll(p)).toBe(1);
		expect(lines(p)).toEqual([1, 2, 3, 4, 5].map((n) => `Line ${n}`));
	});

	it("does not put back what was already taken back from its card, and leaves alone what is excluded by now", async () => {
		const p = await startPlugin({ notes: { [NOTE]: "alpha\n" }, settings: { ...settings, autoApproveEdits: true } });
		p.server.replies = [add("Line 1"), add("Line 2"), { content: "Added." }];
		await p.ask("Add line 1 and line 2");
		await p.answered();
		await p.plugin.undo.latest() && void p.plugin.revert(p.plugin.undo.latest()!);
		await until("the diff", () => p.dialog);
		await p.click(t("approve.approve"));
		await until("the note", () => lines(p).length === 1);
		expect(await undoAll(p)).toBe(1);
		expect(lines(p)).toEqual([]);
		// Asked for once more, all of it is there again.
		expect(await undoAll(p)).toBe(2);
		expect(lines(p)).toEqual(["Line 1", "Line 2"]);
		p.plugin.settings.excludedFolders = [NOTE];
		expect(await undoAll(p)).toBe(0);
		expect(p.notices).toContain(t("notice.excludedNote"));
	});

	it("takes back the others when one of the notes lies in a folder excluded since", async () => {
		const p = await startPlugin({ notes: { [NOTE]: "alpha\n", "Private/Diary.md": "beta\n" }, settings: { ...settings, autoApproveEdits: true } });
		p.server.replies = [add("Line 1"), { tool: "append_to_note", args: { path: "Private/Diary.md", content: "Line" } }, { content: "Added." }];
		await p.ask("Add a line to both");
		await p.answered();
		p.plugin.settings.excludedFolders = ["Private"];
		expect(await undoAll(p)).toBe(1);
		expect(lines(p)).toEqual([]);
		expect(p.app.text("Private/Diary.md")).toContain("Line");
		expect(p.notices).toContain(t("notice.excludedNote"));
	});

	it("takes back both forms of a question that was corrected and asked again, as the line above the box says", async () => {
		const p = await startPlugin({ notes: { [NOTE]: "alpha\n" }, settings: { ...settings, autoApproveEdits: true } });
		p.server.replies = [add("Line 0"), { content: "Added." }];
		await p.ask("Add line 0");
		await p.answered();
		p.server.replies = [add("Line 1"), { content: "Added." }];
		await p.ask("Add line 11");
		await p.answered();
		p.key("ArrowUp");
		expect(p.panel.textContent).toContain(t("view.edit.change"));
		// A `/find` that is answered while the corrected question waits for a job changes nothing about that.
		const job = p.plugin.busy.acquire("job", "Digest")!;
		p.server.replies = [add("Line 2"), { content: "Added." }];
		await p.ask("Add line 2");
		await p.ask("/find alpha");
		await until("the passages", () => p.bubbles.includes("/find alpha"));
		job.release();
		await until("the answer", () => p.server.replies.length === 0);
		await p.answered();
		expect(lines(p)).toEqual(["Line 0", "Line 1", "Line 2"]);
		expect(await undoAll(p)).toBe(2);
		expect(lines(p)).toEqual(["Line 0"]);
	});

	it("takes back the note an answer was saved as, and leaves the message before it; and the other way round", async () => {
		const p = await startPlugin({ notes: { [NOTE]: "alpha\n" }, settings: { ...settings, autoApproveEdits: true } });
		p.server.replies = [add("Line 1"), { content: "Added." }];
		await p.ask("Add line 1");
		await p.answered();
		await p.click(t("view.saveNote"));
		await until("the note", () => p.app.paths().length === 2);
		p.server.replies = [add("Line 2"), { content: "Added." }];
		await p.ask("Add line 2");
		await p.answered();
		expect(await undoAll(p)).toBe(1);
		expect(lines(p)).toEqual(["Line 1"]);
		expect(p.app.paths()).toHaveLength(2);
	});
});
