import { afterEach, describe, expect, it, vi } from "vitest";
import { t } from "../../src/i18n";
import { NEAR_VIEW_TYPE } from "../../src/near-view";
import { SAMPLE_FOLDER, SAMPLE_QUESTIONS } from "../../src/sample";
import { VIEW_TYPE } from "../../src/view";
import { PLUGIN_DIR, change, control, settle, startPlugin, stopPlugin, until, type Started } from "./app";
import { Notice } from "./obsidian";

/** Every command of the plugin, run as from the command palette on the whole plugin. */

afterEach(async () => {
	vi.useRealTimers();
	await stopPlugin();
});

const NOTE = "Ideas/Plan.md";
/** Files synced by Obsidian Sync, or edited in another window, while a dialog is open. */
const MEANWHILE = "written somewhere else meanwhile\n";

/**
 * Every command and what it needs. A hotkey a user has set belongs to the id: a renamed id silently takes their hotkey away.
 * One that needs a note or a selection is tried on a note in an excluded folder below, without anyone having to think of it.
 */
const NEEDS: Record<string, "nothing" | "a note" | "a selection" | "a change" | "waiting changes" | "a running job"> = {
	"open-chat": "nothing",
	"ask-about-selection": "a note",
	"reformat-current-note": "a note",
	"summarize-current-note": "a note",
	"edit-selection": "a selection",
	"process-daily-notes": "nothing",
	"draft-conventions": "nothing",
	"suggest-improvements": "nothing",
	"forget-garden-learning": "nothing",
	"check-current-note": "a note",
	"undo-last-change": "a change",
	"undo-last-message": "a change",
	"report-problem": "nothing",
	"setup-checklist": "nothing",
	"try-sample": "nothing",
	"change-history": "nothing",
	"past-chats": "nothing",
	"quiz-me": "nothing",
	"suggest-concept-links": "a note",
	"related-notes": "a note",
	"related-notes-panel": "nothing",
	"review-scheduled-changes": "waiting changes",
	"run-nightly-job": "nothing",
	"run-digest-job": "nothing",
	"stop-scheduled-job": "a running job",
	"rebuild-gists": "nothing",
	"rebuild-index": "nothing",
};

describe("the commands", () => {
	it("have the ids they always had (a user's hotkeys hang on them); a new one gets a line here", async () => {
		const p = await startPlugin();
		expect(Array.from(p.commands.keys()).sort()).toEqual(Object.keys(NEEDS).sort());
	});

	it("each have a name of their own and take no key by themselves", async () => {
		const p = await startPlugin();
		const names = Array.from(p.commands.values(), (c) => c.name);
		expect(new Set(names).size).toBe(names.length);
		expect(names.filter((n) => !n || n.startsWith("cmd.") || /local vault agent/i.test(n))).toEqual([]);
		expect(Array.from(p.commands.values()).filter((c) => c.hotkeys)).toEqual([]);
	});

	it("are offered only when there is something to act on", async () => {
		const p = await startPlugin({ notes: { [NOTE]: "alpha\n" } });
		const offered = () => Object.keys(NEEDS).filter((id) => p.offers(id));
		const needing = (...what: string[]) => Object.keys(NEEDS).filter((id) => what.includes(NEEDS[id]));
		expect(offered()).toEqual(needing("nothing"));
		p.app.open(NOTE);
		expect(offered()).toEqual(needing("nothing", "a note"));
		p.app.open(NOTE, "alpha");
		expect(offered()).toEqual(needing("nothing", "a note", "a selection"));
	});
});

describe("a note in an excluded folder", () => {
	const SECRET = "Private/Diary.md";

	it.each(Object.keys(NEEDS).filter((id) => NEEDS[id] === "a note" || NEEDS[id] === "a selection"))("%s does nothing with it and says why", async (id) => {
		const p = await startPlugin({ notes: { [SECRET]: "my secret words\n", "Open.md": "x" }, settings: { excludedFolders: ["Private"] } });
		p.app.open(SECRET, "secret");
		p.run(id);
		await until("the notice", () => p.notices.includes(t("notice.excludedNote")));
		await settle();
		expect(p.dialog).toBeNull();
		expect(p.server.chats).toEqual([]);
		expect(p.panel.textContent).not.toMatch(/Diary|secret/);
		expect(p.input?.value ?? "").toBe("");
		expect(p.app.text(SECRET)).toBe("my secret words\n");
	});

	it("no request to the model names it or its folder, whatever is asked", async () => {
		const p = await startPlugin({ notes: { [SECRET]: "my secret words\n", "Open.md": "open words, see [[Diary]]\n" }, settings: { excludedFolders: ["Private"] } });
		p.app.open(SECRET);
		p.server.replies = [{ tools: [{ tool: "list_notes", args: {} }, { tool: "grep_vault", args: { pattern: "secret" } }, { tool: "read_note", args: { path: "Diary" } }, { tool: "vault_overview", args: {} }, { tool: "get_active_note", args: {} }] }, { content: "Nothing." }];
		await p.ask("What do my notes say about secret words?");
		await p.answered();
		const all = JSON.stringify(p.server.chats);
		expect(all).toContain("Open.md");
		expect(all).not.toContain("my secret words");
		expect(all).not.toContain("Private");
	});
});

describe("a note that changed while its diff was open is never written over", () => {
	it("by the model's edit", async () => {
		const p = await startPlugin({ notes: { [NOTE]: "alpha beta\n" } });
		p.server.replies = [{ tool: "edit_note", args: { path: NOTE, old_text: "alpha", new_text: "ALPHA" } }, { content: "It changed." }];
		await p.ask("Change alpha to ALPHA in the plan");
		await p.dialogWith(NOTE);
		p.app.edit(NOTE, MEANWHILE);
		await p.click(t("approve.approve"));
		await p.answered();
		expect(p.app.text(NOTE)).toBe(MEANWHILE);
	});

	it("by an undo", async () => {
		const p = await startPlugin({ notes: { [NOTE]: "alpha beta\n" } });
		p.server.replies = [{ tool: "edit_note", args: { path: NOTE, old_text: "alpha", new_text: "ALPHA" } }, { content: "Done." }];
		await p.ask("Change alpha to ALPHA in the plan");
		await p.dialogWith(NOTE);
		await p.click(t("approve.approve"));
		await p.answered();
		p.run("undo-last-change");
		await p.dialogWith(NOTE);
		p.app.edit(NOTE, MEANWHILE);
		await p.click(t("approve.approve"));
		await settle();
		expect(p.app.text(NOTE)).toBe(MEANWHILE);
	});

	it("by concept links", async () => {
		const p = await startPlugin({ notes: { [NOTE]: "About torque.\n", "Concepts/Torque.md": "# Torque\n" } });
		p.app.open(NOTE);
		p.run("suggest-concept-links");
		await p.dialogWith("Concept links");
		await p.click("Show the diff");
		await p.dialogWith("Link 1 concept");
		p.app.edit(NOTE, MEANWHILE);
		await p.click(t("approve.approve"));
		await settle();
		expect(p.app.text(NOTE)).toBe(MEANWHILE);
	});

	it("by a button of /garden, and the notes that did not change are still done", async () => {
		const p = await startPlugin({ notes: { "A.md": "see [[Old/Target]]\n", "B.md": "also [[Old/Target]]\n", "New/Target.md": "here\n" } });
		p.run("suggest-improvements");
		await p.click("Repoint 2 moved links");
		const first = await p.dialogWith("New/Target");
		const changed = first.modalEl.querySelector(".lva-approval-path")!.textContent!;
		const other = changed === "A.md" ? "B.md" : "A.md";
		p.app.edit(changed, MEANWHILE);
		await p.click(t("approve.approve"));
		await p.dialogWith(other);
		await p.click(t("approve.approve"));
		await until("the other to be done", () => p.app.text(other)?.includes("New/Target"));
		expect(p.app.text(changed)).toBe(MEANWHILE);
		expect(p.notices.some((n) => n.startsWith(`${changed} changed while`))).toBe(true);
		await until("the answer", () => p.bubbles.at(-1)!.includes("changed while its diff was open"));
	});

	it("nor is a copy removed that such a note still links to", async () => {
		const twin = `The gantry moves the pieces with an electromagnet. ${"It is slow but quiet. ".repeat(12)}\n`;
		const p = await startPlugin({ notes: { "Gantry.md": twin, "Old/Gantry copy.md": twin, "A.md": `${"Words about something else. ".repeat(12)}[[Gantry]] [[Gantry copy]]\n` } });
		p.run("suggest-improvements");
		await p.click("Remove 1 identical copy");
		await p.dialogWith("A.md");
		p.app.edit("A.md", "[[Gantry copy]] written meanwhile\n");
		await p.click(t("approve.approve"));
		await until("the answer", () => p.bubbles.at(-1)!.includes("kept, because a note that links to it"));
		expect(p.dialog).toBeNull();
		expect(p.app.trashed).toEqual([]);
		expect(p.app.text("A.md")).toBe("[[Gantry copy]] written meanwhile\n");
	});

	it("by the review of scheduled changes, which keeps the change waiting", async () => {
		const pending = [{ id: 1, job: "daily", tool: "edit_note", path: NOTE, before: "alpha\n", after: "alpha\nbeta\n", summary: "Edit the plan", time: Date.now() }];
		const p = await startPlugin({ notes: { [NOTE]: "alpha\n" }, files: { [`${PLUGIN_DIR}/pending.json`]: JSON.stringify(pending) } });
		expect(p.plugin.pending.size).toBe(1);
		p.run("review-scheduled-changes");
		await p.dialogWith(NOTE);
		p.app.edit(NOTE, MEANWHILE);
		await p.click(t("approve.approve"));
		await settle();
		expect(p.app.text(NOTE)).toBe(MEANWHILE);
		expect(p.plugin.pending.size).toBe(1);
	});
});

describe("commands that ask the model", () => {
	it("'Summarize' and 'Reformat' send the open note, the first by name", async () => {
		const p = await startPlugin({ notes: { [NOTE]: "alpha beta\n" } });
		p.app.open(NOTE);
		p.server.replies = [{ content: "Short." }, { content: "Tidy." }];
		p.run("summarize-current-note");
		await until("the answer", () => p.bubbles.includes("Short."));
		await p.answered();
		p.run("reformat-current-note");
		await until("the answer", () => p.bubbles.includes("Tidy."));
		const asked = p.server.chats.map((c) => c.messages.filter((m: { role: string }) => m.role === "user").at(-1).content);
		expect(asked[0]).toContain(NOTE);
		expect(asked[1]).toContain(`Reformat the note "${NOTE}"`);
	});

	it("'Edit the selected text' asks what to do, sends the text and the instruction, and shows what comes back as a diff", async () => {
		const p = await startPlugin({ notes: { [NOTE]: "alpha beta gamma\n" } });
		p.app.open(NOTE, "beta");
		p.server.replies = [{ content: "BETA" }];
		p.run("edit-selection");
		const dialog = await p.dialogWith("Edit the selected text");
		change(control(dialog.modalEl, "Instruction"), "in capitals");
		await p.click("Edit");
		expect((await p.dialogWith("+1 −1")).modalEl.textContent).toContain("alpha BETA gamma");
		const sent = JSON.stringify(p.server.chats[0].messages);
		expect(sent).toContain("in capitals");
		expect(sent).toContain("beta");
	});

	it("'Ask about the selected text' puts it before what is typed, and sends nothing", async () => {
		const p = await startPlugin({ notes: { [NOTE]: "alpha beta\n" } });
		await p.chat();
		p.type("why?");
		p.app.open(NOTE, "alpha");
		p.run("ask-about-selection");
		await until("the text", () => p.input.value.includes("alpha"));
		expect(p.input.value).toMatch(/alpha[\s\S]*why\?$/);
		expect(p.server.chats).toEqual([]);
	});

	it("'Process my daily notes' remembers what was set in its dialog and sends it", async () => {
		const p = await startPlugin({ files: { ".obsidian/daily-notes.json": JSON.stringify({ folder: "Daily", format: "YYYY-MM-DD" }) } });
		p.server.replies = [{ content: "Nothing to do." }];
		p.run("process-daily-notes");
		const dialog = await p.dialogWith("Process my daily notes");
		expect(control(dialog.modalEl, "Daily notes folder").value).toBe("Daily");
		change(control(dialog.modalEl, "Inbox heading"), "Inbox");
		await p.click("Run");
		await until("the answer", () => p.bubbles.includes("Nothing to do."));
		expect(p.saved.dailyInboxHeading).toBe("Inbox");
		expect(JSON.stringify(p.server.chats[0].messages)).toContain("Inbox");
	});

	it("'Quiz me' asks a question from the note, grades the answer and writes what was missed to a review note after a diff", async () => {
		const p = await startPlugin({ notes: { "Optics/Lenses.md": "# Lenses\n\nA converging lens has a positive focal length, measured in metres from the lens to the focal point.\n" } });
		p.server.replies = [
			{ content: JSON.stringify({ questions: [{ question: "What is the sign of a converging lens's focal length?", answer: "Positive", source: "Optics/Lenses.md", quote: "A converging lens has a positive focal length" }] }) },
			{ content: JSON.stringify({ verdict: "wrong", feedback: "It is positive." }) },
		];
		p.run("quiz-me");
		const dialog = await p.dialogWith("Quiz me");
		change(control(dialog.modalEl, "Topic or course"), "Optics");
		await p.click("Start the quiz");
		await until("the question", () => p.bubbles.some((b) => b.includes("sign of a converging")));
		await p.answered();
		await p.ask("negative");
		const diff = await p.dialogWith("missed question");
		expect(diff.modalEl.textContent).toContain("What is the sign");
		expect(p.app.paths()).toEqual(["Optics/Lenses.md"]);
		await p.click(t("approve.approve"));
		await until("the review note", () => p.app.paths().some((x) => x.startsWith("Quiz reviews/")));
	});
});

describe("commands without the model", () => {
	it("'Suggest improvements' reports in the chat and writes nothing", async () => {
		const notes = { "A.md": "see [[Old/Target]]\n", "New/Target.md": "here\n", "Alone.md": "nobody links here and it links nowhere, which makes it an orphan of the vault\n" };
		const p = await startPlugin({ notes });
		p.run("suggest-improvements");
		await until("the report", () => p.buttons(p.panel).includes("Repoint 1 moved link"));
		expect(p.server.chats).toEqual([]);
		expect(p.app.paths()).toEqual(Object.keys(notes));
		await p.click("Repoint 1 moved link");
		await p.dialogWith("A.md");
		expect(p.app.text("A.md")).toBe(notes["A.md"]);
		await p.click(t("approve.approve"));
		await until("the change", () => p.offers("undo-last-change"));
		expect(p.app.text("A.md")).toContain("New/Target");
		p.run("undo-last-change");
		await p.dialogWith("A.md");
		await p.click(t("approve.approve"));
		await until("it to be back", () => p.app.text("A.md") === notes["A.md"]);
	});

	it("'Check this note' and 'Related notes' answer about the open note without a request to the model", async () => {
		const p = await startPlugin({ notes: { [NOTE]: "Stepper motors need torque. [[Gone]]\n", "Motors.md": "Stepper motors and torque, see [[Plan]].\n" } });
		p.app.open(NOTE);
		p.run("check-current-note");
		await until("the check", () => p.bubbles.some((b) => b.includes("Check this note")));
		p.run("related-notes");
		await until("the list", () => p.bubbles.length >= 4);
		expect(p.server.chats).toEqual([]);
	});

	it("'Undo all changes of the last message' takes back every one of them, newest first", async () => {
		const p = await startPlugin({ notes: { [NOTE]: "alpha\n" } });
		p.server.replies = [{ tools: [{ tool: "append_to_note", args: { path: NOTE, content: "beta" } }, { tool: "create_note", args: { path: "New.md", content: "gamma" } }] }, { content: "Done." }];
		await p.ask("Add beta to the plan and make a note New with gamma");
		for (const path of [NOTE, "New.md"]) {
			await p.dialogWith(path);
			await p.click(t("approve.approve"));
			await until(path, () => p.app.text(path)?.includes(path === NOTE ? "beta" : "gamma"));
		}
		await p.answered();
		p.run("undo-last-message");
		await p.dialogWith("New.md");
		await p.click(t("approve.approve"));
		await p.dialogWith(NOTE);
		await p.click(t("approve.approve"));
		await until("both to be undone", () => p.notices.includes("Undid 2 of 2 changes."));
		expect(p.app.text(NOTE)).toBe("alpha\n");
		expect(p.app.text("New.md")).toBeNull();
		expect(p.app.trashed).toEqual(["New.md"]);
	});

	it("'Change history' lists what was approved, over a restart", async () => {
		const p = await startPlugin({ notes: { [NOTE]: "alpha\n" } });
		p.server.replies = [{ tool: "append_to_note", args: { path: NOTE, content: "beta" } }, { content: "Done." }];
		await p.ask("Add beta to the plan");
		await p.dialogWith(NOTE);
		await p.click(t("approve.approve"));
		await p.answered();
		await until("history.json", () => p.stored("history.json"));
		const again = await startPlugin({ notes: { [NOTE]: p.app.text(NOTE)! }, files: Object.fromEntries(p.app.hidden) });
		again.run("change-history");
		await again.dialogWith("Ideas/Plan.md");
		await again.click("Open");
		expect(again.app.opened[0][0]).toBe(NOTE);
	});

	it("'Try it on sample notes' makes them once, and its questions can be asked with a click", async () => {
		const p = await startPlugin();
		p.server.replies = [{ content: "A NEMA 17." }];
		p.run("try-sample");
		await until("the notes", () => p.panel.textContent!.includes(SAMPLE_QUESTIONS[0]));
		const made = p.app.paths();
		expect(made.length).toBeGreaterThan(2);
		expect(made.every((x) => x.startsWith(`${SAMPLE_FOLDER}/`))).toBe(true);
		p.app.edit(made[0], "mine now");
		p.run("try-sample");
		await until("the notice", () => p.notices.includes(t("notice.sampleExists", { folder: SAMPLE_FOLDER })));
		expect(p.app.paths()).toEqual(made);
		expect(p.app.text(made[0])).toBe("mine now");
		await p.click(SAMPLE_QUESTIONS[0]);
		await until("the answer", () => p.bubbles.some((b) => b.startsWith("A NEMA 17.")));
	});

	it("'Report a problem' shows versions and settings, and nothing personal", async () => {
		const p = await startPlugin({
			notes: { [NOTE]: "my secret words\n" },
			settings: { provider: "openai", openaiKey: "sk-supersecret", extraSystemPrompt: "I am Ada", excludedFolders: ["Private"], conventionsNote: "Ada's rules.md" },
		});
		// What was done before is in the log, which is part of the report: without the names of notes.
		p.plugin.undo.push({ tool: "edit_note", path: NOTE, before: "secret words\n", after: "my secret words\n", time: 1, turn: 1 });
		p.run("undo-last-change");
		await p.dialogWith(NOTE);
		await p.click(t("approve.approve"));
		await until("the undo", () => p.notices.some((n) => n.startsWith("Undone")));
		p.run("report-problem");
		const dialog = await p.dialogWith(t("report.title"));
		const report = dialog.modalEl.querySelector<HTMLTextAreaElement>(".lva-report-preview")!.value;
		expect(report).toContain("OpenAI-compatible");
		expect(report).toContain("dataview");
		expect(report).toContain("Undone: edit_note");
		for (const secret of ["supersecret", "Ada", "Private", "Plan", "secret words", "tester"]) expect(report, secret).not.toContain(secret);
	});

	it("'Setup checklist' and 'Related notes beside the open one' open", async () => {
		const p = await startPlugin({ notes: { [NOTE]: "Stepper motors need torque.\n", "Motors.md": "Stepper motors: torque and current.\n" } });
		p.run("setup-checklist");
		await p.dialogWith(t("setup.title"));
		p.dialog!.close();
		p.app.open(NOTE);
		p.run("related-notes-panel");
		const near = await until("the panel", () => p.app.workspace.getLeavesOfType(NEAR_VIEW_TYPE)[0]);
		await until("the list", () => near.view.contentEl.textContent.includes("Motors"));
		p.run("related-notes-panel");
		await settle();
		expect(p.app.workspace.getLeavesOfType(NEAR_VIEW_TYPE)).toHaveLength(1);
	});

	it("'Rebuild the index' reads every note that is not excluded, and says how many", async () => {
		const p = await startPlugin({
			notes: { "A.md": "Stepper motors.\n", "B.md": "Bread and flour.\n", "Private/C.md": "secret\n" },
			settings: { semanticSearch: true, excludedFolders: ["Private"] },
			server: { models: [{ name: "test-model", capabilities: ["tools"] }, { name: "nomic-embed-text", capabilities: ["embedding"] }] },
		});
		p.run("rebuild-index");
		await until("the notice", () => p.notices.includes("Indexed 2 notes."));
		await settle();
		const files = Array.from(p.app.hidden).filter(([path]) => path.startsWith(`${PLUGIN_DIR}/index`));
		expect(files.length).toBeGreaterThan(1);
		expect(files.map(([, text]) => text).join()).not.toContain("Private");
	});

	it("switching the search by meaning off and on again at once still ends with every note indexed", async () => {
		const p = await startPlugin({
			notes: Object.fromEntries(Array.from({ length: 5 }, (_, i) => [`N${i}.md`, `note number ${i}\n`])),
			settings: { semanticSearch: true },
			server: { models: [{ name: "test-model", capabilities: ["tools"] }, { name: "nomic-embed-text", capabilities: ["embedding"] }] },
		});
		await until("it to run", () => p.plugin.index.status().building);
		p.plugin.index.cancel();
		void p.plugin.index.syncAll();
		await until("all of them", () => p.plugin.index.status().indexedFiles === 5 && !p.plugin.index.status().building);
	});

	it("a conventions note is drafted from the vault, shown as a diff, and written when approved", async () => {
		const p = await startPlugin({ notes: Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`Projects/Note ${i}.md`, "# Title\n\n## Status\n\nopen\n"])) });
		p.run("draft-conventions");
		await p.dialogWith("AGENT.md");
		expect(p.app.text("AGENT.md")).toBeNull();
		await p.click(t("approve.approve"));
		await until("the note", () => p.app.text("AGENT.md")?.includes("Projects"));
	});
});

describe("scheduled jobs", () => {
	const digest = async (extra: object = {}) => {
		const p = await startPlugin({ notes: { "Ideas/Plan.md": "alpha\n" }, ...extra });
		// Changed this week, by the clock of this computer.
		p.app.file("Ideas/Plan.md").stat.mtime = Date.now() - 3600_000;
		return p;
	};

	it("the digest is not written but waits; the review shows it, and only approving writes it", async () => {
		const p = await digest();
		p.server.replies = [{ content: "### Projects\n\n- The plan moved on [[Ideas/Plan]]" }];
		p.run("run-digest-job");
		await until("the change", () => p.plugin.pending.size === 1);
		expect(p.app.paths()).toEqual(["Ideas/Plan.md"]);
		expect(p.stored("pending.json")).not.toBeNull();
		expect((p.plugin as any).statusBars[0].textContent).toContain("1 to review");
		p.run("review-scheduled-changes");
		await p.dialogWith("Digests/");
		await p.click(t("approve.approve"));
		const path = await until("the digest", () => p.app.paths().find((x) => x.startsWith("Digests/")));
		expect(p.app.text(path)).toContain("The plan moved on");
		expect(p.plugin.pending.size).toBe(0);
		p.run("undo-last-change");
		await p.dialogWith(path);
		await p.click(t("approve.approve"));
		await until("it to be gone", () => p.app.text(path) === null);
	});

	it("a note that a sync deletes while the notes are read is left out, and its name is in no report", async () => {
		const p = await startPlugin({ notes: { "Health/Diagnosis.md": "x\n", "Ideas/Plan.md": "alpha\n" } });
		for (const path of p.app.paths()) p.app.file(path).stat.mtime = Date.now() - 3600_000;
		const vault = p.plugin.vault;
		const read = vault.read.bind(vault);
		vault.read = async (path) => {
			if (path === "Health/Diagnosis.md" && p.app.text(path) !== null) p.app.removeNote(path);
			return read(path);
		};
		p.server.replies = [{ content: "### Projects\n\n- The plan moved on [[Ideas/Plan]]" }];
		p.run("run-digest-job");
		await until("the change", () => p.plugin.pending.size === 1);
		expect(JSON.stringify(p.server.chats)).toContain("alpha");
	});

	it("a rejected one is dropped and not written", async () => {
		const p = await digest();
		p.server.replies = [{ content: "### Projects\n\n- x [[Ideas/Plan]]" }];
		p.run("run-digest-job");
		await until("the change", () => p.plugin.pending.size === 1);
		p.run("review-scheduled-changes");
		await p.dialogWith("Digests/");
		await p.click(t("approve.reject"));
		await until("the end", () => p.plugin.pending.size === 0);
		expect(p.app.paths()).toEqual(["Ideas/Plan.md"]);
	});

	it("one that is stopped leaves no changes, and is not tried again this time", async () => {
		const p = await digest();
		p.server.replies = [{ content: "### Projects and a long rest of the digest", wait: new Promise(() => {}) }];
		p.run("run-digest-job");
		await until("it to run", () => p.offers("stop-scheduled-job") && p.server.chats.length === 1);
		p.run("stop-scheduled-job");
		await until("it to stop", () => !p.plugin.busy.busy);
		expect(p.plugin.pending.size).toBe(0);
		await until("the notice", () => p.notices.some((n) => /stopped/i.test(n)));
		expect(p.saved.jobRuns.digest).toBeGreaterThan(0);
	});

	it("the nightly job edits a copy: its changes to a daily note and a new note wait, the vault is as it was", async () => {
		const day = new Date(Date.now() - 86_400_000).toLocaleDateString("sv");
		const daily = `# Day\n\n## Capture\n\n- Stepper motors lose torque with speed\n- Use a higher voltage\n`;
		const p = await startPlugin({ notes: { [`Daily/${day}.md`]: daily }, files: { ".obsidian/daily-notes.json": '{"folder":"Daily"}' } });
		p.server.replies = [
			{ tool: "create_note", args: { path: "Topics/Stepper motors.md", content: `# Stepper motors\n\nThey lose torque with speed. [[Daily/${day}]]\n` } },
			{ tool: "replace_section", args: { path: `Daily/${day}.md`, heading: "Capture", content: "- Moved to [[Stepper motors]]" } },
			{ content: "Done." },
		];
		p.run("run-nightly-job");
		await until("the changes", () => p.plugin.pending.size === 2);
		expect(p.app.paths()).toEqual([`Daily/${day}.md`]);
		expect(p.app.text(`Daily/${day}.md`)).toBe(daily);
		expect(p.dialog).toBeNull();
	});

	it("the nightly job does nothing in an excluded folder", async () => {
		const p = await startPlugin({ notes: { "Private/2026-11-04.md": "## Capture\n- secret\n" }, files: { ".obsidian/daily-notes.json": '{"folder":"Private"}' }, settings: { excludedFolders: ["Private"] } });
		p.run("run-nightly-job");
		await until("the notice", () => p.notices.includes(t("notice.excludedDaily")));
		expect(p.server.chats).toEqual([]);
	});

	it("no job starts while the chat is being answered", async () => {
		const p = await digest();
		let go = () => {};
		p.server.replies = [{ content: "A long answer to a question.", wait: new Promise<void>((r) => (go = r)) }];
		await p.ask("Hello?");
		await until("the turn", () => p.running);
		p.run("run-digest-job");
		await until("the notice", () => p.notices.includes(t("notice.wait")));
		go();
		await p.answered();
		expect(p.server.chats).toHaveLength(1);
	});
});

describe("the plugin's life", () => {
	it("a new install starts with the defaults, opens the checklist once with the chat, and asks no server before that", async () => {
		const p = await startPlugin({ data: null });
		await settle();
		expect(p.dialog).toBeNull();
		await p.chat();
		await p.dialogWith(t("setup.title"));
		p.dialog!.close();
		const again = await startPlugin({ data: p.saved as never });
		await again.chat();
		await settle();
		expect(again.dialog).toBeNull();
	});

	it("switched off, it leaves nothing listening and nothing running", async () => {
		const p: Started = await startPlugin({ notes: { [NOTE]: "alpha\n" } });
		await p.chat();
		p.run("related-notes-panel");
		await settle();
		expect(p.app.listeners).toBeGreaterThan(0);
		await stopPlugin();
		expect(p.app.listeners).toBe(0);
	});

	it("only its own two panels are registered, under the names a saved workspace knows", async () => {
		const p = await startPlugin();
		expect(VIEW_TYPE).toBe("local-vault-agent-view");
		expect(Array.from((p.plugin as any).views.keys())).toEqual([VIEW_TYPE, "local-vault-agent-related"]);
	});

	it("other plugins get version 1 of the API, without a model of another server", async () => {
		const p = await startPlugin({ notes: { [NOTE]: "alpha\n" } });
		expect(Object.keys(p.plugin.api).sort()).toEqual(["activity", "ollama", "onActivity", "openChatAbout", "searchPassages", "version"]);
		expect(p.plugin.api.version).toBe(1);
		expect(p.plugin.api.ollama()).toEqual({ url: "http://localhost:11434", model: "test-model", provider: "ollama" });
		p.plugin.settings.provider = "openai";
		expect(p.plugin.api.ollama()).toMatchObject({ model: "", provider: "openai" });
		await p.plugin.api.openChatAbout(NOTE);
		expect(p.input.value).toBe("About [[Ideas/Plan]]: ");
		await p.plugin.api.openChatAbout("Nowhere");
		expect(p.notices.at(-1)).toContain("no note Nowhere");
	});

	it("nothing is requested but the address in the settings", async () => {
		const p = await startPlugin({ notes: { [NOTE]: "alpha\n" }, settings: { ollamaUrl: "http://my-pc:11434", semanticSearch: true } });
		p.server.replies = [{ content: "Hi." }];
		await p.ask("Hello?");
		await p.answered();
		p.run("rebuild-index");
		await settle();
		expect(p.server.requests.length).toBeGreaterThan(3);
		expect(p.server.requests.filter((r) => !/^(GET|POST) http:\/\/my-pc:11434\/api\//.test(r))).toEqual([]);
	});

	it("the key of an OpenAI-compatible server goes to that server only", async () => {
		const p = await startPlugin({ settings: { provider: "openai", openaiKey: "sk-key", openaiUrl: "http://pc:1234/v1" } });
		await p.plugin.client.listModels();
		expect(p.server.headers.at(-1)).toEqual({ Authorization: "Bearer sk-key" });
		p.plugin.settings.provider = "ollama";
		await p.plugin.client.listModels();
		expect(p.server.requests.at(-1)).toBe("GET http://localhost:11434/api/tags");
		expect(JSON.stringify(p.server.headers.at(-1))).not.toContain("sk-key");
	});

	it("an undo that fails names the note to the user, and not in the report", async () => {
		const p = await startPlugin({ notes: { "Private/Affair.md": "beta\n" }, files: { [`${PLUGIN_DIR}/history.json`]: JSON.stringify([{ id: 7, tool: "edit_note", path: "Private/Affair.md", before: "alpha\n", after: "beta\n", summary: "x", time: 1_750_000_000_000, turn: 1 }]) } });
		await until("the command", () => p.offers("undo-last-change"));
		p.run("undo-last-change");
		await p.dialogWith("Affair");
		p.app.edit("Private/Affair.md", "changed meanwhile\n");
		await p.click("Approve");
		const notice = await until("the notice", () => Notice.shown.find((n) => n.text.startsWith("Undo failed")));
		expect(notice.text).toContain("Private/Affair.md");
		notice.el.querySelector("a")!.click();
		const dialog = await p.dialogWith(t("report.title"));
		const what = dialog.modalEl.querySelector<HTMLTextAreaElement>(".lva-report-what")!.value;
		expect(what).toMatch(/^Undo of edit_note failed: the note /);
		expect(dialog.modalEl.querySelector<HTMLTextAreaElement>(".lva-report-preview")!.value).not.toMatch(/Affair|Private/);
	});

	it("a tool call the server could not read: the chat shows its message, the report has nothing of the note", async () => {
		const p = await startPlugin();
		const error = "error parsing tool call: raw='{\"path\":\"Health/Diagnosis.md\",\"new_text\":\"The biopsy was positive\"', err=unexpected end of JSON input";
		p.server.replies = [{ error }, { error }, { error }];
		await p.ask("Write it down");
		await p.answered();
		expect(p.panel.querySelector(".lva-error")!.textContent).toContain("biopsy");
		await p.click(t("view.report"));
		const dialog = await p.dialogWith(t("report.title"));
		const read = (sel: string) => dialog.modalEl.querySelector<HTMLTextAreaElement>(sel)!.value;
		expect(read(".lva-report-what")).toContain("error parsing tool call: raw=<left out>, err=unexpected end of JSON input");
		expect(read(".lva-report-preview")).toContain("Chat turn failed");
		expect(read(".lva-report-preview")).not.toMatch(/biopsy|Diagnosis/);
	});

	it("an error is told with the way to report it", async () => {
		const p = await startPlugin();
		p.plugin.notifyError("It broke.", { setup: true });
		const notice = Notice.shown.at(-1)!;
		notice.el.querySelectorAll("a")[1].click();
		const dialog = await p.dialogWith(t("report.title"));
		expect(dialog.modalEl.querySelector<HTMLTextAreaElement>(".lva-report-what")!.value).toBe("It broke.");
	});
});

describe("suggest concept links", () => {
	const CONCEPTS = { "Concepts/Gradient Descent.md": "# Gradient Descent\n\nGradient Descent goes downhill. Entropy is something else.\n", "Concepts/Descent.md": "# Descent\n", "Concepts/Entropy.md": "# Entropy\n" };
	const offered = (el: HTMLElement) => Array.from(el.querySelectorAll(".setting-item-name"), (x) => x.textContent).join("; ");

	it("from a concept note itself: its own name is no mention of a shorter one, nor is it offered to itself", async () => {
		const p = await startPlugin({ notes: CONCEPTS, settings: { semanticSearch: true }, server: { models: [{ name: "test-model", capabilities: ["completion", "tools"] }, { name: "nomic-embed-text", capabilities: ["embedding"] }] } });
		await until("the index", () => p.plugin.index.whole);
		p.app.open("Concepts/Gradient Descent.md");
		p.run("suggest-concept-links");
		const names = offered((await p.dialogWith("Concept links")).modalEl);
		expect(names).toContain("Entropy");
		expect(names).not.toContain("Descent");
	});

	it("says how many concept notes there are besides the open one, and that there are none when it is the only one", async () => {
		const p = await startPlugin({ notes: { "Concepts/Gradient Descent.md": "Nothing of the kind.\n", "Concepts/Descent.md": "Neither.\n", "Concepts/Entropy.md": "x\n" } });
		p.app.open("Concepts/Gradient Descent.md");
		p.run("suggest-concept-links");
		await until("the notice", () => p.notices.some((n) => n.includes("none of your 2 concept notes")));
		p.app.removeNote("Concepts/Descent.md");
		p.app.removeNote("Concepts/Entropy.md");
		p.run("suggest-concept-links");
		await until("the other notice", () => p.notices.some((n) => n.startsWith("No concept notes found")));
	});
});
