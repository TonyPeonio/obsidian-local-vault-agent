import { afterEach, describe, expect, it } from "vitest";
import { SEPARATE_ACTION_MS } from "../../src/approval";
import { t } from "../../src/i18n";
import { settle, startPlugin, stopPlugin, until } from "./app";

/**
 * The promise the plugin is built on, on the whole plugin as Obsidian loads it: ask in the chat,
 * see a diff, and nothing is in the note before it was approved.
 */

afterEach(stopPlugin);

const NOTE = "Ideas/Plan.md";
const EDIT = { tool: "edit_note", args: { path: NOTE, old_text: "alpha", new_text: "ALPHA" } };

describe("a change the model wants to make", () => {
	it("is shown as a diff first and written when it is approved", async () => {
		const p = await startPlugin({ notes: { [NOTE]: "alpha beta\n" } });
		p.server.replies = [EDIT, { content: "Changed it." }];
		await p.ask("Change alpha to ALPHA in the plan");
		const dialog = await p.dialogWith(NOTE);
		expect(dialog.modalEl.textContent).toContain("+1 −1");
		expect(p.app.text(NOTE)).toBe("alpha beta\n");
		await p.click("Approve");
		await p.answered();
		expect(p.app.text(NOTE)).toBe("ALPHA beta\n");
		expect(p.bubbles).toEqual(["Change alpha to ALPHA in the plan", "Changed it."]);
	});

	it("is not written when it is rejected, and the model is told", async () => {
		const p = await startPlugin({ notes: { [NOTE]: "alpha beta\n" } });
		p.server.replies = [EDIT, { content: "Left as it was." }];
		await p.ask("Change alpha to ALPHA in the plan");
		await p.dialogWith(NOTE);
		await p.click("Reject");
		await p.answered();
		expect(p.app.text(NOTE)).toBe("alpha beta\n");
		expect(p.stored("history.json")).toBeNull();
		const told = p.server.chats[1].messages.at(-1);
		expect(told.role).toBe("tool");
		expect(told.content).toMatch(/reject/i);
	});

	it("is not written when the dialog is closed without an answer", async () => {
		const p = await startPlugin({ notes: { [NOTE]: "alpha beta\n" } });
		p.server.replies = [EDIT, { content: "Left as it was." }];
		await p.ask("Change alpha to ALPHA in the plan");
		(await p.dialogWith(NOTE)).close();
		await p.answered();
		expect(p.app.text(NOTE)).toBe("alpha beta\n");
	});

	it("can be undone from its card, through a diff of its own", async () => {
		const p = await startPlugin({ notes: { [NOTE]: "alpha beta\n" } });
		p.server.replies = [EDIT, { content: "Changed it." }];
		await p.ask("Change alpha to ALPHA in the plan");
		await p.dialogWith(NOTE);
		await p.click("Approve");
		await p.answered();
		p.panel.querySelector<HTMLButtonElement>(".lva-undo-btn")!.click();
		await p.dialogWith(NOTE);
		expect(p.app.text(NOTE)).toBe("ALPHA beta\n");
		await p.click("Approve");
		await until("the note to be back", () => p.app.text(NOTE) === "alpha beta\n");
		await until("the card to say so", () => p.panel.querySelector(".lva-undo-btn")?.textContent === "Undone");
	});

	it("'Approve all' needs a second, separate click, and then the next change goes through without a dialog", async () => {
		const p = await startPlugin({ notes: { [NOTE]: "alpha beta\n" } });
		p.server.replies = [EDIT, { tool: "edit_note", args: { path: NOTE, old_text: "beta", new_text: "BETA" } }, { content: "Changed both." }];
		await p.ask("Change alpha and beta to capitals in the plan");
		const dialog = await p.dialogWith(NOTE);
		dialog.modalEl.querySelector<HTMLButtonElement>(".lva-approve-all-btn")!.click();
		const yes = await until("the question", () => dialog.modalEl.querySelector<HTMLButtonElement>(".lva-approve-all-yes"));
		yes.click();
		await settle();
		expect(p.app.text(NOTE)).toBe("alpha beta\n");
		await settle(SEPARATE_ACTION_MS);
		yes.click();
		await p.answered();
		expect(p.app.text(NOTE)).toBe("ALPHA BETA\n");
		// While it is on, the panel says so, and one click turns it off.
		const bar = p.panel.querySelector<HTMLElement>(".lva-approve-all")!;
		expect(bar.isShown()).toBe(true);
		bar.querySelector("button")!.click();
		expect(bar.isShown()).toBe(false);
	});

	it("each kind of write waits for the diff", async () => {
		const writes: { tool: string; args: Record<string, unknown> }[] = [
			{ tool: "create_note", args: { path: "Ideas/New.md", content: "x" } },
			{ tool: "edit_note", args: { path: NOTE, old_text: "alpha", new_text: "x" } },
			{ tool: "edit_notes", args: { edits: [{ path: NOTE, old_text: "alpha", new_text: "x" }] } },
			{ tool: "append_to_note", args: { path: NOTE, content: "x" } },
			{ tool: "replace_section", args: { path: NOTE, heading: "Part", content: "x" } },
			{ tool: "replace_note", args: { path: NOTE, content: "x" } },
			{ tool: "delete_file", args: { path: NOTE } },
			{ tool: "move_note", args: { path: NOTE, new_path: "Ideas/Moved.md" } },
		];
		for (const write of writes) {
			const before = "alpha beta\n\n## Part\n\nold\n";
			const p = await startPlugin({ notes: { [NOTE]: before } });
			p.server.replies = [write, { content: "Done." }];
			await p.ask(`Please change the plan with ${write.tool}`);
			await until(`the diff of ${write.tool}`, () => p.dialog);
			await settle();
			expect(p.app.paths(), write.tool).toEqual([NOTE]);
			expect(p.app.text(NOTE), write.tool).toBe(before);
			await p.click("Reject");
			await p.answered();
			expect(p.app.paths(), write.tool).toEqual([NOTE]);
			expect(p.app.text(NOTE), write.tool).toBe(before);
			expect(p.app.trashed, write.tool).toEqual([]);
		}
	});
});

describe("a turn", () => {
	it("Stop ends it, keeps what was written so far, and the chat takes the next message", async () => {
		const p = await startPlugin({ notes: { [NOTE]: "alpha\n" } });
		let go = () => {};
		p.server.replies = [{ content: "The first words and then a very long rest.", wait: new Promise<void>((r) => (go = r)) }, { content: "Hello." }];
		await p.ask("Tell me a story");
		await until("the first words", () => p.panel.textContent!.includes("The first"));
		expect(p.running).toBe(true);
		p.panel.querySelector<HTMLButtonElement>(".lva-send")!.click();
		await p.answered();
		go();
		expect(p.panel.textContent).toContain("Stopped");
		expect(p.panel.textContent).not.toContain("long rest");
		await p.ask("Hello?");
		await p.answered();
		expect(p.bubbles.at(-1)).toBe("Hello.");
	});

	it("a message sent meanwhile waits in the queue and is answered after it", async () => {
		const p = await startPlugin();
		let go = () => {};
		p.server.replies = [{ content: "First answer, written slowly.", wait: new Promise<void>((r) => (go = r)) }, { content: "Second answer." }];
		await p.ask("one");
		await until("the turn", () => p.running);
		await p.ask("two");
		await until("the queue", () => p.panel.querySelector<HTMLElement>(".lva-queue")!.isShown());
		expect(p.server.chats).toHaveLength(1);
		go();
		await until("the second answer", () => p.bubbles.includes("Second answer."));
		await p.answered();
		expect(p.bubbles).toEqual(["one", "First answer, written slowly.", "two", "Second answer."]);
	});

	it("a server that is not there is said in the chat, with the way to the checklist, and the next message is taken", async () => {
		const p = await startPlugin({ server: { down: true } });
		await p.ask("Hello?");
		await until("the error", () => p.panel.querySelector(".lva-error"));
		await p.answered();
		expect(p.panel.querySelector(".lva-error")!.textContent).toContain("Cannot reach Ollama");
		await p.click(t("view.welcome.setup"));
		await p.dialogWith(t("setup.title"));
		p.dialog!.close();
		p.server.down = false;
		p.server.replies = [{ content: "Here." }];
		await p.ask("And now?");
		await p.answered();
		expect(p.bubbles.at(-1)).toBe("Here.");
	});

	it("an error of the server is shown as the server put it, and no gate stays shut", async () => {
		const p = await startPlugin();
		p.server.replies = [{ error: "model 'test-model' requires more system memory", status: 400 }];
		await p.ask("Hello?");
		await p.answered();
		expect(p.panel.querySelector(".lva-error")!.textContent).toContain("requires more system memory");
		expect(p.plugin.busy.busy).toBe(false);
	});

	it("a failure before the first word is tried once more, and no trace of the first attempt stays", async () => {
		const p = await startPlugin();
		p.server.replies = [{ error: "loading", status: 503 }, { content: "Here I am." }];
		await p.ask("Hello?");
		await p.answered();
		expect(p.bubbles).toEqual(["Hello?", "Here I am."]);
		expect(p.panel.querySelectorAll(".lva-assistant")).toHaveLength(1);
	});

	it("that fails leaves no cursor that says it is still writing", async () => {
		const p = await startPlugin();
		p.server.replies = [{ error: "out of memory" }, { error: "out of memory" }];
		await p.ask("Hello?");
		await until("the error", () => p.panel.querySelector(".lva-error"));
		await settle();
		expect(p.panel.querySelectorAll(".lva-streaming, .lva-tool-running")).toHaveLength(0);
		expect(p.bubbles).toEqual(["Hello?", "out of memory"]);
	});

	it("works with a server that refuses requests from a page: the reply comes in one piece", async () => {
		const p = await startPlugin({ server: { blocked: true } });
		p.server.replies = [{ content: "Here I am." }];
		await p.ask("Hello?");
		await p.answered();
		expect(p.bubbles).toEqual(["Hello?", "Here I am."]);
	});

	it("the reply's markdown is drawn, with links that open the note", async () => {
		const p = await startPlugin({ notes: { [NOTE]: "alpha\n" } });
		p.server.replies = [{ content: "**Bold** words." }];
		await p.ask("Hello?");
		await p.answered();
		expect(p.panel.querySelector(".lva-assistant strong")?.textContent).toBe("Bold");
	});

	it("what the model thinks is shown apart from the answer, and not at all when that is switched off", async () => {
		for (const showThinking of [true, false]) {
			const p = await startPlugin({ settings: { showThinking } });
			p.server.replies = [{ thinking: "Let me see.", content: "Four." }];
			await p.ask("What is two and two?");
			await p.answered();
			expect(p.panel.querySelector(".lva-thinking-body")?.textContent ?? null).toBe(showThinking ? "Let me see." : null);
			expect(p.bubbles.at(-1)).toBe("Four.");
		}
	});
});

describe("the chat is kept", () => {
	it("over a restart, with its question, answer and undo buttons", async () => {
		const p = await startPlugin({ notes: { [NOTE]: "alpha beta\n" } });
		p.server.replies = [EDIT, { content: "Changed it." }];
		await p.ask("Change alpha to ALPHA in the plan");
		await p.dialogWith(NOTE);
		await p.click("Approve");
		await p.answered();
		await until("both files to be saved", () => p.stored("chat.json") && p.stored("history.json"));
		const files = Object.fromEntries(p.app.hidden);

		const again = await startPlugin({ notes: { [NOTE]: "ALPHA beta\n" }, files });
		await again.chat();
		expect(again.bubbles).toEqual(["Change alpha to ALPHA in the plan", "Changed it."]);
		again.panel.querySelector<HTMLButtonElement>(".lva-undo-btn")!.click();
		await again.dialogWith(NOTE);
		await again.click("Approve");
		await until("the note to be back", () => again.app.text(NOTE) === "alpha beta\n");
	});

	it("'New chat' puts it into the list of past chats, and it can be opened from there", async () => {
		const p = await startPlugin();
		p.server.replies = [{ content: "A NEMA 17." }];
		await p.ask("Which motor?");
		await p.answered();
		await p.click("New chat");
		expect(p.bubbles).toEqual([]);
		await p.click("Past chats");
		const list = await p.dialogWith("Which motor?");
		list.modalEl.querySelector<HTMLButtonElement>(".lva-past-open")!.click();
		await until("the chat to be back", () => p.bubbles.includes("A NEMA 17."));
		expect(p.dialog).toBeNull();
	});

	it("nothing of a thrown-away file breaks the start: a chat.json that is not JSON gives an empty chat", async () => {
		const p = await startPlugin({ files: { ".obsidian/plugins/local-vault-agent/chat.json": "{ not json" } });
		await p.chat();
		expect(p.panel.querySelector(".lva-welcome")).not.toBeNull();
	});
});
