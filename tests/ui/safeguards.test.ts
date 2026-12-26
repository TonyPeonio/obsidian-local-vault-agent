import { afterEach, describe, expect, it } from "vitest";
import { SEPARATE_ACTION_MS } from "../../src/approval";
import { t } from "../../src/i18n";
import { PLUGIN_DIR, settle, startPlugin, stopPlugin, until, type Started } from "./app";

/**
 * What the plugin promises not to do, tried from where a person would notice. Each of these could be
 * broken by one small change without another test failing, so none of them is to be dropped because
 * "something else covers it": it was tried.
 */

afterEach(stopPlugin);

const NOTE = "Ideas/Plan.md";
const forever = new Promise<void>(() => {});
const edit = (old_text: string, new_text: string) => ({ tool: "edit_note", args: { path: NOTE, old_text, new_text } });

/** One question and its answer, and then a new chat: gives the id of the first one, which is a past chat now. */
async function pastChat(p: Started): Promise<string> {
	p.server.replies = [{ content: "First answer." }];
	await p.ask("First question");
	await p.answered();
	const id = (await p.chat()).chatId;
	await p.ask("/new");
	await until("an empty chat", () => p.bubbles.length === 0);
	return id;
}

describe("a change is shown before it is made", () => {
	it('"Approve all in this chat" holds in that chat only: in a past chat that is opened, the diff comes again', async () => {
		const p = await startPlugin({ notes: { [NOTE]: "alpha beta\n" } });
		const id = await pastChat(p);
		p.server.replies = [edit("alpha", "ALPHA"), { content: "Changed." }];
		await p.ask("Change alpha to ALPHA");
		const dialog = await p.dialogWith(NOTE);
		dialog.modalEl.querySelector<HTMLButtonElement>(".lva-approve-all-btn")!.click();
		const yes = await until("the question", () => dialog.modalEl.querySelector<HTMLButtonElement>(".lva-approve-all-yes"));
		await settle(SEPARATE_ACTION_MS + 30);
		yes.click();
		await p.answered();
		expect(p.app.text(NOTE)).toBe("ALPHA beta\n");

		expect(await (await p.chat()).openPastChat(id)).toBe(true);
		p.server.replies = [edit("beta", "BETA"), { content: "Changed." }];
		await p.ask("Change beta to BETA");
		await p.dialogWith(NOTE);
		expect(p.app.text(NOTE)).toBe("ALPHA beta\n");
	});
});

describe("what is private stays here", () => {
	it("a problem report holds the chat only when that was ticked", async () => {
		const p = await startPlugin({ notes: { [NOTE]: "alpha beta\n" } });
		p.server.replies = [{ content: "The secret answer." }];
		await p.ask("My secret question");
		await p.answered();
		await until("the chat to be saved", () => JSON.stringify(p.stored("chat.json") ?? "").includes("secret answer"), 8000);
		p.run("report-problem");
		const dialog = await p.dialogWith(t("report.chat"));
		const text = () => dialog.modalEl.querySelector<HTMLTextAreaElement>(".lva-report-preview")?.value ?? "";
		await until("the text", () => text() !== "");
		expect(text()).not.toContain("secret");
		const box = Array.from(dialog.modalEl.querySelectorAll<HTMLElement>(".setting-item")).find((row) => row.textContent!.includes(t("report.chat")))!;
		(box.querySelector<HTMLElement>("input[type=checkbox], .checkbox-container") ?? box).click();
		await until("the chat in it", () => text().includes("secret answer"));
	});

	it("a prompt with {{note}} tells nothing of an open note in an excluded folder", async () => {
		const p = await startPlugin({ notes: { "Prompts/Open questions.md": "Read {{note}} and list the questions.\n", "Private/Diary.md": "secret\n", [NOTE]: "alpha\n" }, settings: { excludedFolders: ["Private"] } });
		p.app.open("Private/Diary.md");
		p.server.replies = [{ content: "None." }];
		p.run("prompt-open-questions");
		await until("the reason", () => p.notices.includes(t("notice.excludedNote")));
		await settle(100);
		expect(p.server.chats).toEqual([]);
		// The same one on a note that is not private does its work.
		p.app.open(NOTE);
		p.run("prompt-open-questions");
		await p.answered();
		expect(JSON.stringify(p.server.chats[0].messages)).toContain("Plan");
	});

	it('"No thanks" to the one question opens no page, and an answer opens one', async () => {
		for (const [button, pages] of [[t("survey.dismiss"), 0], [t("survey.great"), 1]] as const) {
			const p = await startPlugin({ settings: { survey: "ask", answeredTurns: 4 } });
			p.server.replies = [{ content: "Fifth." }];
			await p.ask("Hello?");
			await p.answered();
			await p.click(button);
			await settle();
			expect(p.opened, button).toHaveLength(pages);
			await stopPlugin();
		}
	});
});

describe("one thing at a time", () => {
	it("a past chat is not opened over a reply that is being written", async () => {
		const p = await startPlugin({ notes: { [NOTE]: "alpha beta\n" } });
		const id = await pastChat(p);
		p.server.replies = [{ content: "Half of a long answer", wait: forever }];
		await p.ask("Second question");
		await until("the reply", () => p.running && p.server.chats.length === 2);
		const opened = await (await p.chat()).openPastChat(id);
		expect({ opened, first: p.bubbles[0], notice: p.notices.at(-1) }).toEqual({ opened: false, first: "Second question", notice: t("past.busy") });
	});

	it("a reply stops when its panel is closed: jobs and quizzes do not wait for it", async () => {
		const p = await startPlugin({ notes: { [NOTE]: "alpha beta\n" } });
		p.server.replies = [{ content: "Half of a long answer", wait: forever }];
		await p.ask("Tell me");
		await until("the reply", () => p.running && p.server.chats.length === 1);
		expect(p.plugin.busy.busy).toBe(true);
		await (await p.chat()).onClose();
		await until("the end of it", () => !p.plugin.busy.busy);
	});

	it("a message sent while the saved chat is still being read comes after it, and that chat is not lost", async () => {
		const chat = { id: "chat-x", messages: [{ role: "user", content: "Old question" }, { role: "assistant", content: "Old answer" }] };
		const p = await startPlugin({ files: { [`${PLUGIN_DIR}/chat.json`]: JSON.stringify(chat) } });
		const adapter = p.app.vault.adapter as { read(path: string): Promise<string> };
		const read = adapter.read;
		adapter.read = async (path) => {
			if (path.endsWith("chat.json")) await settle(200);
			return read(path);
		};
		p.server.replies = [{ content: "New answer." }];
		await p.ask("New question");
		await until("the answer", () => p.bubbles.includes("New answer."));
		expect(p.bubbles).toEqual(["Old question", "Old answer", "New question", "New answer."]);
		expect(JSON.stringify(p.server.chats[0].messages)).toContain("Old answer");
	});
});
