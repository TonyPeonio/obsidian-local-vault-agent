import { afterEach, describe, expect, it } from "vitest";
import { t } from "../../src/i18n";
import { VIEW_TYPE } from "../../src/view";
import { PLUGIN_DIR, settle, type Started, startPlugin, stopPlugin, until } from "./app";

/** Text typed into the message box and not sent is there again after the panel was closed, or Obsidian. */

afterEach(stopPlugin);

const NOTE = "Ideas/Plan.md";
const FILE = `${PLUGIN_DIR}/draft.txt`;
const notes = { [NOTE]: "alpha\n" };

/** Quits Obsidian (which tells the plugins, and closes no panel) and starts it again over the same files. */
async function restart(p: Started): Promise<Started> {
	const tasks: Promise<unknown>[] = [];
	p.app.workspace.trigger("quit", { addPromise: (task: Promise<unknown>) => void tasks.push(task) });
	await Promise.all(tasks);
	const again = await startPlugin({ notes, files: Object.fromEntries(p.app.hidden) });
	await again.chat();
	return again;
}
/** Closes the panel, as its X does, and opens it again. */
async function reopen(p: Started): Promise<void> {
	await p.app.close();
	expect(p.app.workspace.getLeavesOfType(VIEW_TYPE)).toHaveLength(0);
	await p.chat();
}
async function asked(): Promise<Started> {
	const p = await startPlugin({ notes, settings: { preSearch: false } });
	p.server.replies = [{ content: "The first letter." }];
	await p.ask("What is alpha?");
	await p.answered();
	return p;
}

describe("text that was typed and not sent", () => {
	it("is in the message box when the panel is opened again, and after a restart, with the chat it was typed in", async () => {
		const p = await asked();
		p.type("And what did I write about\nbeta?");
		await reopen(p);
		expect(p.input.value).toBe("And what did I write about\nbeta?");
		await settle(600);
		const again = await restart(p);
		expect(again.input.value).toBe("And what did I write about\nbeta?");
		expect(again.bubbles).toEqual(["What is alpha?", "The first letter."]);
		// Sent, it is gone for good.
		again.server.replies = [{ content: "Nothing yet." }];
		again.key("Enter");
		await again.answered();
		expect(again.server.chats[0].messages.at(-1).content).toContain("And what did I write about\nbeta?");
		const last = await restart(again);
		expect([last.input.value, last.app.hidden.has(FILE)]).toEqual(["", false]);
	});

	it("is there without a saved chat too, and stays when a new chat is begun", async () => {
		const p = await startPlugin({ notes });
		await p.chat();
		p.type("My first question");
		const again = await restart(p);
		expect([again.input.value, again.bubbles]).toEqual(["My first question", []]);
		await again.click(t("view.newChat"));
		expect((await restart(again)).input.value).toBe("My first question");
	});

	it("is on the disk when another window is turned to, though Obsidian then ends without a word", async () => {
		const p = await startPlugin({ notes });
		await p.chat();
		p.type("My first question");
		expect(p.app.hidden.has(FILE)).toBe(false);
		p.input.dispatchEvent(new Event("blur"));
		await until("the file", () => p.app.hidden.get(FILE) === "My first question");
	});

	it("comes after what a command puts into the box of a panel it opens", async () => {
		const p = await startPlugin({ notes, files: { [FILE]: "is the second step right?" } });
		p.app.open(NOTE, "alpha");
		p.run("ask-about-selection");
		await until("the text", () => p.input?.value.includes("alpha"));
		expect(p.input.value).toBe('About this selected text from "Ideas/Plan.md":\n"""\nalpha\n"""\n\nis the second step right?');
	});

	it("is kept with the messages that wait for the running reply, in their order, after the question it answers", async () => {
		const p = await asked();
		p.server.replies = [{ content: "A long answer that does not end.", wait: new Promise(() => {}) }];
		await p.ask("Tell me more");
		await until("the turn", () => p.running);
		p.type("First of all, why?");
		p.key("Enter");
		p.type("Then how?");
		p.key("Enter");
		p.type("And also");
		await until("two to wait", () => p.panel.querySelectorAll(".lva-queued").length === 2);
		expect((await restart(p)).input.value).toBe("Tell me more\n\nFirst of all, why?\n\nThen how?\n\nAnd also");
	});

	it("a question that was still being answered when Obsidian was quit comes first; one that was answered is in the chat, though Obsidian was quit at once", async () => {
		const p = await asked();
		p.server.replies = [{ content: "A long answer that does not end.", wait: new Promise(() => {}) }];
		await p.ask("Tell me more");
		await until("the turn", () => p.running);
		p.type("And why?");
		const again = await restart(p);
		expect([again.input.value, again.bubbles]).toEqual(["Tell me more\n\nAnd why?", ["What is alpha?", "The first letter."]]);
		again.type("");
		again.server.replies = [{ content: "It is a letter." }];
		await again.ask("Tell me more");
		await again.answered();
		const last = await restart(again);
		expect([last.input.value, last.bubbles.at(-1)]).toEqual(["", "It is a letter."]);
	});

	it("a question that was stopped before it was read is in the box again, also when the panel was closed", async () => {
		const p = await startPlugin({ notes, settings: { preSearch: false, warmUp: true } });
		p.server.warming = new Promise(() => {});
		await p.chat();
		p.input.dispatchEvent(new Event("focus"));
		await until("the model to be loaded", () => p.server.warmUps > 0);
		for (const stop of [() => p.panel.querySelector<HTMLButtonElement>(".lva-send")!.click(), () => reopen(p)]) {
			await p.ask("My long and careful question");
			await until("the turn", () => p.running);
			p.type("And");
			await stop();
			await until("the end of the turn", () => !p.running);
			expect([p.input.value, p.bubbles]).toEqual(["My long and careful question\n\nAnd", []]);
			await settle(20);
			expect(p.stored("chat.json")?.messages ?? []).toEqual([]);
			p.type("");
		}
	});

	it("a question that is stopped or left while the model is still being loaded, and after the search for it found nothing, stays in the chat", async () => {
		for (const stop of [(p: Started) => p.panel.querySelector<HTMLButtonElement>(".lva-send")!.click(), reopen]) {
			const p = await startPlugin({ notes, settings: { warmUp: true } });
			(p.plugin as unknown as { readSpeed: () => number }).readSpeed = () => 40;
			// (On a slow computer in two parts, and the question comes during the second.)
			Object.defineProperty(p.server, "warming", { get: () => (p.server.warmUps > 1 ? new Promise(() => {}) : null) });
			await p.chat();
			p.input.dispatchEvent(new Event("focus"));
			await until("the second part", () => p.server.warmUps > 1);
			await p.ask("What did I write about zebras?");
			await until("the turn", () => p.running);
			await settle(100);
			await stop(p);
			await until("the end of the turn", () => !p.running);
			await until("the file", () => p.stored("chat.json")?.messages?.length > 0);
			expect(p.stored("chat.json").messages[0].content).toBe("What did I write about zebras?");
			expect(p.input.value).toBe("");
		}
	});

	it("a question that was being answered when the plugin was switched off or updated is in the box of the next one", async () => {
		const p = await asked();
		p.server.replies = [{ content: "A long answer that does not end.", wait: new Promise(() => {}) }];
		await p.ask("My long and careful question");
		await until("the turn", () => p.running);
		await settle(50);
		const { hidden } = p.app;
		(p.plugin as unknown as { unload(): void }).unload();
		await settle(20);
		const files = Object.fromEntries(hidden);
		// Nothing of the old one writes over what the new one has read.
		await settle(700);
		expect(Object.fromEntries(hidden)).toEqual(files);
		const next = await startPlugin({ notes, files });
		await next.chat();
		await until("the text", () => next.input.value !== "");
		expect([next.input.value, next.bubbles]).toEqual(["My long and careful question", ["What is alpha?", "The first letter."]]);
	});

	it("and before it stands what waited for its answer, and what was being typed", async () => {
		const p = await asked();
		p.server.replies = [{ content: "A long answer that does not end.", wait: new Promise(() => {}) }];
		await p.ask("My long and careful question");
		await until("the turn", () => p.running);
		await p.ask("One that waits");
		p.type("Half a thought");
		(p.plugin as unknown as { unload(): void }).unload();
		await settle(20);
		const next = await startPlugin({ notes, files: Object.fromEntries(p.app.hidden) });
		await next.chat();
		await until("the text", () => next.input.value !== "");
		expect([next.input.value, next.bubbles]).toEqual(["My long and careful question\n\nOne that waits\n\nHalf a thought", ["What is alpha?", "The first letter."]]);
	});

	it("with two panels: what each of them has not answered or not sent", async () => {
		for (const end of [restart, async (p: Started) => {
			(p.plugin as unknown as { unload(): void }).unload();
			await settle(20);
			const next = await startPlugin({ notes, files: Object.fromEntries(p.app.hidden) });
			await next.chat();
			return next;
		}]) {
			const p = await asked();
			const leaf = p.app.workspace.getRightLeaf();
			await leaf.setViewState({ type: VIEW_TYPE });
			const other: HTMLTextAreaElement = leaf.view.contentEl.querySelector(".lva-input");
			p.server.replies = [{ content: "A long answer that does not end.", wait: new Promise(() => {}) }];
			await p.ask("My long and careful question");
			await until("the turn", () => p.running);
			other.value = "What I typed in the other one";
			other.dispatchEvent(new Event("input", { bubbles: true }));
			const next = await end(p);
			await until("the text", () => next.input.value !== "");
			expect(next.input.value).toBe("My long and careful question\n\nWhat I typed in the other one");
		}
	});

	it("is in one panel only, however many are open, and is not there again once it was sent", async () => {
		const both = async () => {
			const p = await startPlugin({ notes, settings: { preSearch: false }, files: { [FILE]: "What did I write about" } });
			await p.chat();
			await until("the text", () => p.input.value !== "");
			const leaf = p.app.workspace.getRightLeaf();
			await leaf.setViewState({ type: VIEW_TYPE });
			await settle();
			const other: HTMLTextAreaElement = leaf.view.contentEl.querySelector(".lva-input");
			expect(other.value).toBe("");
			return { p, other, leaf };
		};
		const changed = await both();
		changed.p.type("What did I write about hats?");
		expect((await restart(changed.p)).input.value).toBe("What did I write about hats?");
		const { p } = await both();
		p.server.replies = [{ content: "Nothing." }];
		await p.ask("What did I write about hats?");
		await until("the answer", () => p.bubbles.at(-1)?.startsWith("Nothing."));
		await p.answered();
		const next = await restart(p);
		await settle();
		expect(next.input.value).toBe("");
	});

	it("goes into the other panel when its own is closed", async () => {
		const p = await asked();
		const leaf = p.app.workspace.getRightLeaf();
		await leaf.setViewState({ type: VIEW_TYPE });
		await settle();
		const other: HTMLTextAreaElement = leaf.view.contentEl.querySelector(".lva-input");
		other.value = "A long text I typed";
		other.dispatchEvent(new Event("input", { bubbles: true }));
		p.type("Half a thought");
		p.app.closeLeaf(leaf);
		await until("the text", () => p.input.value !== "Half a thought");
		expect(p.input.value).toBe("A long text I typed\n\nHalf a thought");
		expect((await restart(p)).input.value).toBe("A long text I typed\n\nHalf a thought");
	});

	it("is there when both panels are closed, also when nothing was typed in the one used last", async () => {
		const p = await asked();
		const leaf = p.app.workspace.getRightLeaf();
		await leaf.setViewState({ type: VIEW_TYPE });
		await settle();
		p.type("A long text I typed");
		const other: HTMLTextAreaElement = leaf.view.contentEl.querySelector(".lva-input");
		for (const text of ["x", ""]) {
			other.value = text;
			other.dispatchEvent(new Event("input", { bubbles: true }));
		}
		p.app.closeLeaf(leaf);
		await reopen(p);
		expect((await restart(p)).input.value).toBe("A long text I typed");
	});

	it("is not lost when a waiting message is taken back while a question is corrected", async () => {
		for (const [corrected, inBox] of [["What is alpha?", "And beta?\n\nHalf a thought"], ["What is alpha in Greek?", "And beta?\n\nHalf a thought\n\nWhat is alpha in Greek?"]]) {
			const p = await asked();
			p.plugin.busy.acquire("job", "Digest");
			await p.ask("And beta?");
			await until("the queue", () => p.panel.querySelector(".lva-queued"));
			p.type("Half a thought");
			await p.click(t("view.edit"));
			p.type(corrected);
			await p.click(t("view.queue.takeBack"));
			expect(p.input.value).toBe(inBox);
			// The question is no longer being corrected.
			p.key("Escape");
			expect([p.input.value, p.bubbles[0]]).toEqual([inBox, "What is alpha?"]);
			await stopPlugin();
		}
	});

	it("but a question that has changed a note already stays in the chat, with the change: asked again, it would make it twice", async () => {
		for (const end of [restart, async (p: Started) => {
			(p.plugin as unknown as { unload(): void }).unload();
			await settle(20);
			const next = await startPlugin({ notes, files: Object.fromEntries(p.app.hidden) });
			await next.chat();
			return next;
		}]) {
			const p = await startPlugin({ notes, settings: { preSearch: false, autoApproveEdits: true } });
			p.server.replies = [{ tool: "append_to_note", args: { path: NOTE, content: "beta" } }, { content: "Added, and", wait: new Promise(() => {}) }];
			await p.ask("Add beta to the plan");
			await until("the change", () => p.app.text(NOTE)?.includes("beta") && p.server.chats.length === 2);
			p.type("Half a thought");
			const next = await end(p);
			await until("the text", () => next.input.value !== "");
			expect(next.input.value).toBe("Half a thought");
			expect(next.bubbles[0]).toBe("Add beta to the plan");
			expect(next.panel.querySelector(".lva-tool")?.textContent).toContain("Ideas/Plan");
		}
	});

	it("two panels: a turn that begins or ends in one leaves what is typed in the other", async () => {
		const p = await asked();
		const leaf = p.app.workspace.getRightLeaf();
		await leaf.setViewState({ type: VIEW_TYPE });
		const other: HTMLTextAreaElement = leaf.view.contentEl.querySelector(".lva-input");
		other.value = "A long text I typed";
		other.dispatchEvent(new Event("input", { bubbles: true }));
		const lease = p.plugin.busy.acquire("job", "Digest")!;
		lease.release();
		expect((await restart(p)).input.value).toBe("A long text I typed");
	});

	it("a command that sends something while a question is being corrected leaves what was typed before", async () => {
		const p = await asked();
		p.type("Half a thought");
		await p.click(t("view.edit"));
		p.app.open(NOTE);
		p.server.replies = [{ content: "It is short." }];
		p.run("summarize-current-note");
		await until("the answer", () => p.bubbles.at(-1) === "It is short.");
		expect(p.input.value).toBe("Half a thought");
	});

	it("a suggestion of the empty chat goes before it", async () => {
		const p = await startPlugin({ notes, files: { [FILE]: "my long unsent text" } });
		await p.chat();
		await until("the text", () => p.input.value !== "");
		const [first] = Array.from(p.panel.querySelectorAll<HTMLButtonElement>(".lva-welcome .lva-chip")).filter((b) => /…/.test(b.textContent ?? ""));
		first.click();
		expect(p.input.value).toMatch(/^What .*my long unsent text$/);
	});

	it("what waits a moment before it is written is in the files when the plugin is switched off", async () => {
		const p = await startPlugin({ notes, settings: { preSearch: false, autoApproveEdits: true } });
		p.server.replies = [{ tool: "append_to_note", args: { path: NOTE, content: "beta" } }, { content: "Added." }];
		await p.ask("Add beta to the plan");
		await p.answered();
		const { hidden } = p.app;
		await stopPlugin();
		await settle(20);
		expect(JSON.parse(hidden.get(`${PLUGIN_DIR}/history.json`)!)).toHaveLength(1);
		expect(JSON.parse(hidden.get(`${PLUGIN_DIR}/chat.json`)!).messages.at(-1).content).toBe("Added.");
	});

	it("a message that waited and was sent is not in the box again", async () => {
		const p = await asked();
		let go = () => {};
		p.server.replies = [{ content: "A long answer that ends.", wait: new Promise<void>((r) => (go = r)) }, { content: "Because." }];
		await p.ask("Tell me more");
		await until("the turn", () => p.running);
		p.type("First of all, why?");
		p.key("Enter");
		go();
		await until("the second answer", () => p.bubbles.at(-1) === "Because.");
		await p.answered();
		expect((await restart(p)).input.value).toBe("");
	});

	it("while the last question is being corrected: the correction is kept, and what was typed before it; the question itself is in the chat", async () => {
		const p = await asked();
		p.type("Half a thought");
		await p.click(t("view.edit"));
		expect(p.input.value).toBe("What is alpha?");
		await settle(600);
		expect((await restart(p)).input.value).toBe("Half a thought");

		const q = await asked();
		q.key("ArrowUp");
		q.type("What is alpha in the plan?");
		await settle(600);
		const again = await restart(q);
		expect(again.input.value).toBe("What is alpha in the plan?");
		expect(again.bubbles).toEqual(["What is alpha?", "The first letter."]);
	});
});
