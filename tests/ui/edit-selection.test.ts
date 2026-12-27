import { afterEach, describe, expect, it, vi } from "vitest";
import { t } from "../../src/i18n";
import { change, control, settle, startPlugin, stopPlugin, until, type Reply, type StartOptions, type Started } from "./app";
import { Menu } from "./obsidian";

/** Editing the selected text on the whole plugin: select, say what is to change, see the diff, approve, take it back. */

afterEach(stopPlugin);

const NOTE = "Ideas/Plan.md";
const LINK = "Plan";
const TEXT = "# Plan\n\n- [ ] call\n- [ ] pay\n- [ ] call\n";
const user = (p: Started, i = 0): string => p.server.chats[i].messages.at(-1).content;

/** Selects in the note and gives the instruction, as far as the "Edit" button. The second "- [ ] call" is selected unless `text` is given. */
async function edit(p: Started, instruction: string, text?: string): Promise<void> {
	const view = p.app.open(NOTE, text ?? "- [ ] call\n");
	if (text === undefined) view.editor.selectAt(TEXT.lastIndexOf("- [ ] call"), "- [ ] call\n".length);
	p.run("edit-selection");
	const dialog = await p.dialogWith("Edit the selected text");
	change(control(dialog.modalEl, "Instruction"), instruction);
	await p.click("Edit");
}
async function start(replies: Reply[], opts: StartOptions = {}): Promise<Started> {
	const p = await startPlugin({ notes: { [NOTE]: TEXT }, ...opts });
	p.server.replies = replies;
	return p;
}

describe("editing the selected text", () => {
	it("asks once and without tools, shows a diff, and changes the line that was selected and not its twin", async () => {
		const p = await start([{ content: "<passage>- [x] call</passage>" }]);
		await edit(p, "is done");
		const diff = await p.dialogWith("+1 −1");
		expect(p.app.text(NOTE)).toBe(TEXT);
		await p.click(t("approve.approve"));
		await until("the line about it", () => p.bubbles.includes(t("edit.written", { link: LINK })));
		expect(diff.modalEl.textContent).toContain(t("edit.summary", { path: NOTE }));
		expect(p.app.text(NOTE)).toBe("# Plan\n\n- [ ] call\n- [ ] pay\n- [x] call\n");
		expect(p.bubbles[0]).toBe(t("edit.asked", { text: "- [ ] call", note: "Plan", instruction: "is done" }));
		expect(p.server.chats).toHaveLength(1);
		expect(p.server.chats[0].tools).toBeUndefined();
		expect(JSON.stringify(p.server.chats[0].messages).length).toBeLessThan(3000);
		expect(p.running).toBe(false);
	});

	it("is taken back with the button under it, which is there again after a restart", async () => {
		const p = await start([{ content: "BETA" }]);
		await edit(p, "in capitals", "pay");
		await p.dialogWith("+1 −1");
		await p.click(t("approve.approve"));
		await until("the button", () => p.buttons(p.panel).includes(t("view.undo")));
		// The chat as it was saved, drawn anew.
		const view = await p.chat();
		const { messages } = await until("the chat to be saved", () => p.stored("chat.json"));
		(view as any).messagesEl.empty();
		await (view as any).renderHistory(messages);
		expect(p.bubbles).toEqual([t("edit.asked", { text: "pay", note: "Plan", instruction: "in capitals" }), t("edit.written", { link: LINK })]);
		await p.click(t("view.undo"));
		await p.dialogWith("+1 −1");
		await p.click(t("approve.approve"));
		await until("the note as it was", () => p.app.text(NOTE) === TEXT);
	});

	it("writes nothing when the diff is rejected", async () => {
		const p = await start([{ content: "PAY" }]);
		await edit(p, "in capitals", "pay");
		await p.dialogWith("+1 −1");
		await p.click(t("approve.reject"));
		await until("the line about it", () => p.bubbles.includes(t("edit.rejected", { link: LINK })));
		expect(p.app.text(NOTE)).toBe(TEXT);
		expect(p.stored("history.json")).toBeNull();
	});

	it("is no part of the conversation the model reads", async () => {
		const p = await start([{ content: "PAY" }, { content: "Hello." }]);
		await edit(p, "in capitals", "pay");
		await p.dialogWith("+1 −1");
		await p.click(t("approve.approve"));
		await until("the line about it", () => p.bubbles.includes(t("edit.written", { link: LINK })));
		await p.ask("Good morning");
		await until("the answer", () => p.bubbles.includes("Hello."));
		expect(JSON.stringify(p.server.chats[1].messages)).not.toContain("in capitals");
	});

	it("goes on when the note is written in meanwhile, and has what was typed a moment ago", async () => {
		let go = () => {};
		const p = await start([{ content: "<passage>- [x] call</passage>", wait: new Promise<void>((r) => (go = r)) }]);
		await edit(p, "is done");
		await until("the request", () => p.server.chats.length === 1);
		// Typed, and not yet in the file: Obsidian saves after a pause.
		p.app.open(NOTE).typed = `First line\n${TEXT}Last line\n`;
		go();
		await p.dialogWith("+1 −1");
		await p.click(t("approve.approve"));
		await until("the line about it", () => p.bubbles.includes(t("edit.written", { link: LINK })));
		expect(p.app.text(NOTE)).toBe("First line\n# Plan\n\n- [ ] call\n- [ ] pay\n- [x] call\nLast line\n");
	});

	it("leaves the note alone when the text itself was changed meanwhile, and shows the new text", async () => {
		let go = () => {};
		const p = await start([{ content: "<passage>PAY **now**</passage>", wait: new Promise<void>((r) => (go = r)) }]);
		await edit(p, "in capitals", "pay");
		await until("the request", () => p.server.chats.length === 1);
		p.app.edit(NOTE, "synced\n");
		go();
		await until("the line about it", () => p.bubbles.some((b) => b.startsWith(t("edit.moved", { note: "Plan" }))));
		expect(p.bubbles.at(-1)).toContain("PAY");
		// Copied as it was written, and not as it is drawn.
		expect(p.panel.querySelector(`button[aria-label="${t("view.copy")}"]`)).not.toBeNull();
		expect(p.dialog).toBeNull();
		expect(p.app.text(NOTE)).toBe("synced\n");
	});

	it("shows the new text when the note could not be written", async () => {
		const p = await start([{ content: "PAY" }]);
		await edit(p, "in capitals", "pay");
		await p.dialogWith("+1 −1");
		const broken = vi.spyOn(p.app.vault, "process").mockRejectedValue(new Error("file is locked"));
		await p.click(t("approve.approve"));
		await until("the new text", () => p.bubbles.some((b) => b.startsWith(t("edit.unwritten", { note: "Plan", error: "file is locked" })) && b.includes("PAY")));
		broken.mockRestore();
		expect(p.app.text(NOTE)).toBe(TEXT);
		expect(p.panel.querySelector(`button[aria-label="${t("view.copy")}"]`)).not.toBeNull();
		expect(p.running).toBe(false);
	});

	it("does not bring back a note that was deleted or moved under the open diff", async () => {
		const p = await start([{ content: "PAY" }]);
		await edit(p, "in capitals", "pay");
		await p.dialogWith("+1 −1");
		p.app.removeNote(NOTE);
		await p.click(t("approve.approve"));
		await until("the new text", () => p.bubbles.some((b) => b.includes("PAY")));
		expect(p.app.paths()).not.toContain(NOTE);
		expect(p.notices).toContain(t("notice.changedMeanwhile", { note: NOTE }));
	});

	it("offers nothing that was cut off at the length limit", async () => {
		const p = await start([{ content: "<passage>PA", cut: true }]);
		await edit(p, "in capitals", "pay");
		await until("the line about it", () => p.bubbles.includes(t("edit.cut", { link: LINK })));
		expect(p.dialog).toBeNull();
		expect(p.app.text(NOTE)).toBe(TEXT);
	});

	it("is stopped with the Stop button", async () => {
		const p = await start([{ content: "<passage>PAY and more</passage>", wait: new Promise(() => {}) }]);
		await edit(p, "in capitals", "pay");
		await until("the request", () => p.server.chats.length === 1);
		expect(p.running).toBe(true);
		p.panel.querySelector<HTMLButtonElement>(".lva-send")!.click();
		await until("the line about it", () => p.bubbles.includes(t("view.stopped")));
		expect(p.running).toBe(false);
		expect(p.dialog).toBeNull();
		expect(p.app.text(NOTE)).toBe(TEXT);
	});

	it("says in the chat when the model cannot be asked, and frees it", async () => {
		const p = await start([{ error: "model is broken", status: 500 }, { content: "PAY" }]);
		await edit(p, "in capitals", "pay");
		await until("the error", () => p.panel.querySelector(".lva-error")?.textContent?.includes("model is broken"));
		await edit(p, "in capitals", "pay");
		await p.dialogWith("+1 −1");
	});

	it("that failed for want of memory has the button for a smaller window, and does not send the edit again by itself", async () => {
		const p = await start([{ status: 500, error: "model requires more system memory (7.4 GiB) than is available (3.1 GiB)" }]);
		await edit(p, "shorter");
		await until("the error", () => p.panel.querySelector(".lva-error"));
		expect(p.buttons(p.panel)).toContain(t("memory.smaller"));
		expect(p.buttons(p.panel)).not.toContain(t("memory.askAgain"));
		await p.click(t("memory.smaller"));
		await until("the smaller window", () => p.saved.numCtx === 16384);
		expect(p.server.chats).toHaveLength(1);
		expect(p.app.text(NOTE)).toBe(TEXT);
	});

	it("waits while an answer is written, and a second edit waits for the first", async () => {
		let go = () => {};
		const p = await start([{ content: "An answer, written slowly.", wait: new Promise<void>((r) => (go = r)) }, { content: "<passage>- [x] call</passage>" }, { content: "PAY" }]);
		await p.ask("Good morning");
		await until("the request", () => p.server.chats.length === 1);
		await edit(p, "is done");
		await edit(p, "in capitals", "pay");
		await until("both to wait", () => p.panel.querySelectorAll(".lva-queued").length === 2);
		go();
		await p.dialogWith("- [x] call");
		expect(p.server.chats).toHaveLength(2);
		await p.click(t("approve.approve"));
		await p.dialogWith("PAY");
		await p.click(t("approve.approve"));
		await until("both", () => p.app.text(NOTE) === "# Plan\n\n- [ ] call\n- [ ] PAY\n- [x] call\n");
	});

	it("says nothing in a new chat that was begun meanwhile", async () => {
		const p = await start([{ content: "<passage>PAY and more</passage>", wait: new Promise(() => {}) }]);
		await edit(p, "in capitals", "pay");
		await until("the request", () => p.server.chats.length === 1);
		await p.click(t("view.newChat"));
		await until("the end", () => !p.running);
		await settle();
		expect(p.bubbles).toEqual([]);
	});

	it("is not taken for an answer while a quiz is running", async () => {
		const p = await start(
			[
				{ content: JSON.stringify({ questions: [{ question: "What is the sign of a converging lens's focal length?", answer: "Positive", source: "Optics/Lenses.md", quote: "A converging lens has a positive focal length" }] }) },
				{ content: "PAY" },
				{ content: JSON.stringify({ verdict: "correct", feedback: "Right." }) },
			],
			{ notes: { [NOTE]: TEXT, "Optics/Lenses.md": "# Lenses\n\nA converging lens has a positive focal length, measured in metres from the lens to the focal point.\n" } },
		);
		await (await p.chat()).startQuiz("Quiz me on Optics", 1);
		await until("the question", () => p.bubbles.some((b) => b.includes("sign of a converging")));
		await edit(p, "in capitals", "pay");
		await p.dialogWith("+1 −1");
		await p.click(t("approve.approve"));
		await until("the line about it", () => p.bubbles.includes(t("edit.written", { link: LINK })));
		// And the quiz goes on where it was.
		await p.ask("positive");
		await until("the grade", () => p.bubbles.some((b) => b.includes("Right.")));
		expect(p.server.chats).toHaveLength(3);
	});

	it("is done by the whole assistant when the text does not fit into one short request", async () => {
		const long = "word ".repeat(6000).trim();
		const p = await start([{ content: "Done." }], { notes: { [NOTE]: long }, settings: { numCtx: 16384 } });
		await edit(p, "in capitals", long);
		await until("the answer", () => p.bubbles.includes("Done."));
		expect(p.panel.textContent).toContain(t("edit.long"));
		expect(user(p)).toContain("Call edit_note once");
		expect(p.bubbles).toHaveLength(2);
	});

	it("is done by the whole assistant when the instruction names a note, which has to be read", async () => {
		const p = await start([{ content: "Done." }, { content: "PAY" }], { notes: { [NOTE]: TEXT, "Style guide.md": "Write short words.\n" } });
		await edit(p, "is in the style of [[Style guide]]", "pay");
		// (With the line about its sources behind it.)
		await until("the answer", () => p.bubbles.some((b) => b.startsWith("Done.")));
		await p.answered();
		expect(user(p)).toContain("Write short words.");
		// A note that is not there cannot be read: only the words of a link are wanted.
		await edit(p, "links to [[Bills]]", "pay");
		await p.dialogWith("+1 −1");
		expect(p.server.chats[1].tools).toBeUndefined();
	});

	it("takes the place from the editor that was clicked in", async () => {
		const p = await start([{ content: "<passage>- [x] call</passage>" }]);
		const view = p.app.open(NOTE);
		view.editor.selectAt(TEXT.lastIndexOf("- [ ] call"), "- [ ] call".length);
		const menu = new Menu();
		p.app.workspace.trigger("editor-menu", menu, view.editor, view);
		const entries = menu.items.flatMap((i) => (i.submenu ? i.submenu.items : [i]));
		entries.find((i) => i.title.endsWith(t("menu.editSelection")))!.click();
		const dialog = await p.dialogWith("Edit the selected text");
		change(control(dialog.modalEl, "Instruction"), "is done");
		await p.click("Edit");
		await p.dialogWith("+1 −1");
		await p.click(t("approve.approve"));
		await until("the change", () => p.app.text(NOTE) === "# Plan\n\n- [ ] call\n- [ ] pay\n- [x] call\n");
	});

	it("does nothing in reading view, where what is seen as selected is not what the editor has", async () => {
		const p = await start([]);
		await p.chat();
		p.app.open(NOTE, "pay").mode = "preview";
		await p.ask("/edit");
		await until("the notice", () => p.notices.includes(t("edit.reading")));
		expect(p.dialog).toBeNull();
	});

	it("sends nothing of a note whose folder was excluded while the edit waited", async () => {
		let go = () => {};
		const p = await start([{ content: "An answer, written slowly.", wait: new Promise<void>((r) => (go = r)) }]);
		await p.ask("Good morning");
		await until("the request", () => p.server.chats.length === 1);
		await edit(p, "in capitals", "pay");
		await until("it to wait", () => p.panel.querySelector(".lva-queued"));
		p.plugin.settings.excludedFolders = ["Ideas"];
		await p.plugin.saveSettings();
		go();
		await until("the line about it", () => p.panel.textContent!.includes(t("view.excluded.since")));
		await p.answered();
		expect(p.server.chats).toHaveLength(1);
		expect(p.input.value).toContain("in capitals");
	});
});

describe("a prompt of one's own whose answer takes the place of the selected text", () => {
	const PROMPT = { "Prompts/Fix it.md": "---\nresult: replace selection\n---\nCorrect the text below for {{input}}.\n\n{{selection}}\n", "Prompts/Capitals.md": "---\nresult: replace selection\n---\nWrite it in capitals.\n" };

	it("opens a diff over exactly the selected text, and leaves the conversation as it was", async () => {
		const p = await start([{ content: "<passage>- [ ] CALL</passage>" }, { content: "Hello." }], { notes: { [NOTE]: TEXT, ...PROMPT } });
		p.app.open(NOTE).editor.selectAt(TEXT.lastIndexOf("- [ ] call"), "- [ ] call".length);
		p.run("prompt-capitals");
		await p.dialogWith("+1 −1");
		expect(p.server.chats).toHaveLength(1);
		expect(p.server.chats[0].tools).toBeUndefined();
		expect(user(p)).toContain("<passage>\n- [ ] call\n</passage>");
		expect(user(p)).toMatch(/Write it in capitals\.$/);
		await p.click(t("approve.approve"));
		await until("the line about it", () => p.bubbles.includes(t("edit.written", { link: LINK })));
		expect(p.app.text(NOTE)).toBe("# Plan\n\n- [ ] call\n- [ ] pay\n- [ ] CALL\n");
		expect(p.bubbles[0]).toBe(t("edit.asked", { text: "- [ ] call", note: "Plan", instruction: "Capitals" }));
		await p.ask("Good morning");
		await until("the answer", () => p.bubbles.includes("Hello."));
		expect(JSON.stringify(p.server.chats[1].messages)).not.toContain("capitals");
	});

	it("does the same when it is typed in the chat, with the words after it", async () => {
		const p = await start([{ content: "PAID" }], { notes: { [NOTE]: TEXT, ...PROMPT } });
		await p.chat();
		p.app.open(NOTE, "pay");
		await p.ask("/fix-it British readers");
		await p.dialogWith("+1 −1");
		expect(user(p)).toContain("Correct the text below for British readers.\n\n<passage>\npay\n</passage>");
		await p.click(t("approve.approve"));
		await until("the change", () => p.app.text(NOTE) === TEXT.replace("pay", "PAID"));
		expect(p.bubbles[0]).toContain("Fix it: British readers");
		expect(p.input.value).toBe("");
	});

	it("says what is missing: a selection, or the editor instead of the reading view", async () => {
		const p = await start([], { notes: { [NOTE]: TEXT, ...PROMPT } });
		p.app.open(NOTE);
		p.run("prompt-capitals");
		await until("the notice", () => p.notices.includes(t("prompt.missing.selection", { title: "Capitals" })));
		p.app.open(NOTE, "pay").mode = "preview";
		p.run("prompt-capitals");
		await until("the other notice", () => p.notices.includes(t("edit.reading")));
		await settle();
		expect(p.server.chats).toEqual([]);
	});

	it("sends no text out of an excluded folder, also when the prompt does not name the selection", async () => {
		const p = await start([], { notes: { "Private/Diary.md": "secret\n", ...PROMPT }, settings: { excludedFolders: ["Private"] } });
		p.app.open("Private/Diary.md", "secret");
		p.run("prompt-capitals");
		await until("the notice", () => p.notices.includes(t("notice.excludedNote")));
		await settle();
		expect(p.server.chats).toEqual([]);
	});

	it("asks the whole assistant when the prompt names the open note, which is attached as for any prompt", async () => {
		const p = await start([{ content: "Done." }], { notes: { [NOTE]: TEXT, "Prompts/Fit in.md": "---\nresult: replace selection\n---\nMake it sound like the rest of {{note}}.\n" } });
		p.app.open(NOTE, "pay");
		p.run("prompt-fit-in");
		await until("the answer", () => p.bubbles.some((b) => b.startsWith("Done.")));
		expect(user(p)).toContain("Attached note: Ideas/Plan.md");
		expect(user(p)).toContain("Call edit_note once");
	});

	it("asks the whole assistant when the text is too long, and it knows what to do with it", async () => {
		const long = "word ".repeat(6000).trim();
		const p = await start([{ content: "Done." }], { notes: { [NOTE]: long, ...PROMPT }, settings: { numCtx: 16384 } });
		p.app.open(NOTE, long);
		p.run("prompt-capitals");
		await until("the answer", () => p.bubbles.includes("Done."));
		expect(user(p)).toContain("Call edit_note once");
		expect(user(p)).toContain("Write it in capitals.");
	});
});
