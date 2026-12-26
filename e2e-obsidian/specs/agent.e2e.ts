import { browser, expect } from "@wdio/globals";
import { MockOllama } from "./mock-ollama";

/**
 * The paths a user actually walks, in a real Obsidian: ask in the chat → the diff dialog →
 * approve → the note is changed; undo it; open "Report a problem" and read what it would send.
 */

const NOTE = "E2E note.md";
const mock = new MockOllama();

interface PluginUnderTest {
	settings: Record<string, unknown>;
	saveSettings(): Promise<void>;
	undo: { size: number; latest(): unknown };
}

async function readNote(): Promise<string> {
	return browser.executeObsidian(async ({ app }, path) => {
		const file = app.vault.getFileByPath(path);
		return file ? app.vault.read(file) : "(missing)";
	}, NOTE);
}

describe("Local Vault Agent in Obsidian", function () {
	before(async function () {
		const url = await mock.start();
		await browser.executeObsidian(
			async ({ app }, { url, note }) => {
				const plugin = (app as unknown as { plugins: { plugins: Record<string, unknown> } }).plugins.plugins["local-vault-agent"] as PluginUnderTest;
				Object.assign(plugin.settings, { ollamaUrl: url, model: "mock-model", semanticSearch: false, setupShown: true, survey: "done", citations: "off", autoApproveEdits: false, thinking: "auto" });
				await plugin.saveSettings();
				const existing = app.vault.getFileByPath(note);
				if (existing) await app.vault.modify(existing, "alpha beta\n");
				else await app.vault.create(note, "alpha beta\n");
			},
			{ url, note: NOTE },
		);
	});

	after(async function () {
		await mock.stop();
	});

	it("loads and exposes its API", async function () {
		const api = await browser.executeObsidian(({ app }) => {
			const plugin = (app as unknown as { plugins: { plugins: Record<string, { api?: { version: number; ollama(): { url: string; model: string; provider?: string } } }> } }).plugins.plugins["local-vault-agent"];
			return plugin?.api ? { version: plugin.api.version, ...plugin.api.ollama() } : null;
		});
		expect(api).toEqual({ version: 1, url: mock.url, model: "mock-model", provider: "ollama" });
	});

	it("chat → diff → approve changes the note", async function () {
		mock.script([{ tool: "edit_note", args: { path: NOTE, old_text: "alpha", new_text: "ALPHA" } }, { content: "Changed alpha to ALPHA in [[E2E note]]." }]);
		await browser.executeObsidianCommand("local-vault-agent:open-chat");
		const input = browser.$(".lva-input");
		await input.waitForExist({ timeout: 20000 });
		await input.click();
		await input.setValue("Change alpha to ALPHA in E2E note");
		await browser.keys("Enter");

		// Nothing is written before the diff is approved.
		const modal = browser.$(".lva-approval-modal");
		await modal.waitForExist({ timeout: 30000 });
		expect(await readNote()).toBe("alpha beta\n");
		await expect(modal.$(".lva-diff")).toHaveText(expect.stringContaining("ALPHA beta"));
		await modal.$("button.mod-cta").click();

		await browser.waitUntil(async () => (await readNote()) === "ALPHA beta\n", { timeout: 20000, timeoutMsg: "the note was not changed after approval" });
		await expect(browser.$(".lva-assistant .lva-markdown")).toHaveText(expect.stringContaining("Changed alpha to ALPHA"));
		expect(mock.chats.length).toBe(2);
	});

	it("rejecting a diff leaves the note alone", async function () {
		mock.script([{ tool: "edit_note", args: { path: NOTE, old_text: "beta", new_text: "BETA" } }, { content: "The change was not applied. What would you like instead?" }]);
		const input = browser.$(".lva-input");
		await input.click();
		await input.setValue("Change beta to BETA in E2E note");
		await browser.keys("Enter");
		const modal = browser.$(".lva-approval-modal");
		await modal.waitForExist({ timeout: 30000 });
		await browser.keys("Escape");
		await modal.waitForExist({ reverse: true, timeout: 10000 });
		await browser.pause(500);
		expect(await readNote()).toBe("ALPHA beta\n");
	});

	it("undo shows the reverse diff and restores the note", async function () {
		await browser.waitUntil(async () => !(await browser.$(".lva-send.lva-stop").isExisting()), { timeout: 30000 });
		await browser.executeObsidianCommand("local-vault-agent:undo-last-change");
		const modal = browser.$(".lva-approval-modal");
		await modal.waitForExist({ timeout: 20000 });
		await modal.$("button.mod-cta").click();
		await browser.waitUntil(async () => (await readNote()) === "alpha beta\n", { timeout: 20000, timeoutMsg: "undo did not restore the note" });
	});

	it("the change history lists the change and its undo", async function () {
		await browser.executeObsidianCommand("local-vault-agent:change-history");
		const modal = browser.$(".lva-history-modal");
		await modal.waitForExist({ timeout: 20000 });
		const rows = await modal.$$(".lva-history-row");
		expect(rows.length).toBeGreaterThanOrEqual(2);
		await browser.keys("Escape");
	});

	it("a file outside the vault, of Obsidian itself or in an excluded folder is not read, however its path is written", async function () {
		const base = await browser.executeObsidian(async ({ app }) => {
			const config = app.vault.configDir;
			await app.vault.adapter.write(`${config}/canary.md`, "CANARY of Obsidian\n");
			if (!app.vault.getAbstractFileByPath("0 Private")) await app.vault.createFolder("0 Private");
			if (!app.vault.getFileByPath("0 Private/Diary.md")) await app.vault.create("0 Private/Diary.md", "CANARY of the diary\n");
			const plugin = (app as unknown as { plugins: { plugins: Record<string, unknown> } }).plugins.plugins["local-vault-agent"] as PluginUnderTest;
			const excluded = plugin.settings.excludedFolders;
			plugin.settings.excludedFolders = ["0 Private"];
			await plugin.saveSettings();
			return { excluded, vault: (app.vault.adapter as unknown as { basePath: string }).basePath.replace(/\\/g, "/").replace(/^\/?/, "/"), config };
		});
		// Since 1.14.4 Obsidian gives a file for a path that begins with "file:", one of the whole computer.
		const paths = [`file://${base.vault}/${base.config}/canary.md`, `file://${base.vault}/0 Private/Diary.md`, `file:${base.vault}/0%20Private/Diary.md`, "0 private/../0 Private//Diary.md", `${base.config}/canary.md`];
		try {
			const before = mock.chats.length;
			mock.script([...paths.map((path, i) => ({ tool: i % 2 ? "read_file" : "read_note", args: { path } })), { content: "Those I cannot read." }]);
			const input = browser.$(".lva-input");
			await input.click();
			await input.setValue("What do those files say?");
			await browser.keys("Enter");
			await browser.waitUntil(async () => mock.chats.length >= before + paths.length + 1 && !(await browser.$(".lva-send.lva-stop").isExisting()), { timeout: 60000, timeoutMsg: "the five files were not asked for" });
			const said = JSON.stringify(mock.chats.slice(before));
			expect(said.match(/"role":"tool"/g)?.length ?? 0).toBeGreaterThanOrEqual(paths.length);
			expect(said).not.toContain("CANARY");
		} finally {
			await browser.executeObsidian(async ({ app }, excluded) => {
				const plugin = (app as unknown as { plugins: { plugins: Record<string, unknown> } }).plugins.plugins["local-vault-agent"] as PluginUnderTest;
				plugin.settings.excludedFolders = excluded;
				await plugin.saveSettings();
			}, base.excluded);
		}
	});

	it("report a problem shows a redacted report and sends nothing", async function () {
		const before = mock.chats.length;
		await browser.executeObsidianCommand("local-vault-agent:report-problem");
		const preview = browser.$(".lva-report-preview");
		await preview.waitForExist({ timeout: 20000 });
		const body = await preview.getValue();
		expect(body).toContain("### Environment");
		expect(body).toContain("Local Vault Agent");
		expect(body).toContain("mock-model");
		// No note text, no chat text, no absolute path of the vault.
		expect(body).not.toContain("ALPHA");
		expect(body).not.toContain("Change alpha");
		const vaultPath = await browser.executeObsidian(({ app }) => (app.vault.adapter as unknown as { getBasePath?: () => string }).getBasePath?.() ?? "");
		if (vaultPath) expect(body).not.toContain(vaultPath);
		await browser.keys("Escape");
		expect(mock.chats.length).toBe(before);
	});

	it("the setup checklist shows the four steps with live status", async function () {
		await browser.executeObsidianCommand("local-vault-agent:setup-checklist");
		const modal = browser.$(".lva-setup-modal");
		await modal.waitForExist({ timeout: 20000 });
		await browser.waitUntil(async () => (await modal.$$(".lva-setup-step")).length === 4, { timeout: 20000, timeoutMsg: "the checklist did not list four steps" });
		// The scripted server is reachable and its model can call tools.
		expect((await modal.$$(".lva-setup-step.lva-setup-ok")).length).toBeGreaterThanOrEqual(2);
		await browser.keys("Escape");
		await modal.waitForExist({ reverse: true, timeout: 10000 });
	});

	it("the setup checklist offers the set-up for a slow machine and puts it back, without the model", async function () {
		const chats = mock.chats.length;
		// What a speed test on a slow machine leaves behind (the chat model, at 9 tokens a second). No
		// speed test is run here, and the three settings start at their defaults.
		const seed = (speed: { model: string; tokensPerSecond: number } | null) =>
			browser.executeObsidian(
				async ({ app }, { speed }) => {
					const plugin = (app as unknown as { plugins: { plugins: Record<string, unknown> } }).plugins.plugins["local-vault-agent"] as PluginUnderTest;
					Object.assign(plugin.settings, { numCtx: 32768, outlineSize: "full", preSearchPassages: 4, slowMachine: [], speedTest: speed });
					await plugin.saveSettings();
				},
				{ speed },
			);
		const three = () =>
			browser.executeObsidian(({ app }) => {
				const s = ((app as unknown as { plugins: { plugins: Record<string, unknown> } }).plugins.plugins["local-vault-agent"] as PluginUnderTest).settings;
				return [s.numCtx, s.outlineSize, s.preSearchPassages, Array.isArray(s.slowMachine) ? s.slowMachine.length : -1];
			});
		await seed({ model: "mock-model", tokensPerSecond: 9 });
		const modal = browser.$(".lva-setup-modal");
		try {
			await browser.executeObsidianCommand("local-vault-agent:setup-checklist");
			await modal.waitForExist({ timeout: 20000 });
			// The fifth step is the speed step. The list is drawn again after every press, so its button
			// is looked up anew each time and waited for by its label: the button clicked is the new one.
			const button = () => modal.$(".lva-setup-list > .lva-setup-step:nth-child(5) button");
			const offers = (label: string) => async () => {
				try {
					return (await button().isExisting()) && (await button().getText()) === label;
				} catch {
					return false;
				}
			};
			await browser.waitUntil(offers("Set up for a slow machine"), { timeout: 20000, timeoutMsg: "the checklist did not offer the set-up for a slow machine" });
			// Offered, not applied.
			expect(await three()).toEqual([32768, "full", 4, 0]);

			await button().click();
			await browser.waitUntil(offers("Put it back"), { timeout: 20000, timeoutMsg: "the checklist did not offer to put the set-up back" });
			expect(await three()).toEqual([16384, "short", 3, 3]);
			await expect(modal.$(".lva-setup-slow-result")).toHaveText(expect.stringContaining("Context window: 32768 → 16384"));

			await button().click();
			await browser.waitUntil(offers("Set up for a slow machine"), { timeout: 20000, timeoutMsg: "the set-up for a slow machine was not put back" });
			expect(await three()).toEqual([32768, "full", 4, 0]);
			await expect(modal.$(".lva-setup-slow-result")).toHaveText(expect.stringContaining("Context window: 16384 → 32768"));
			// Neither button asked the model anything.
			expect(mock.chats.length).toBe(chats);
		} finally {
			// Whatever happened, the specs after this one get the checklist of four steps and the default settings.
			if (await modal.isExisting()) await browser.keys("Escape");
			await seed(null);
		}
		await modal.waitForExist({ reverse: true, timeout: 10000 });
	});

	it("try it on sample notes creates the notes and offers three questions", async function () {
		await browser.executeObsidianCommand("local-vault-agent:try-sample");
		const sampleCount = () => browser.executeObsidian(({ app }) => app.vault.getMarkdownFiles().filter((f) => f.path.startsWith("Local Vault Agent sample/")).length);
		await browser.waitUntil(async () => (await sampleCount()) === 5, { timeout: 20000, timeoutMsg: "the five sample notes were not created" });
		expect(await browser.executeObsidian(({ app }) => app.vault.getFileByPath("Local Vault Agent sample/Start here.md") !== null)).toBe(true);
		await browser.waitUntil(async () => (await browser.$$(".lva-fixes .lva-chip")).length >= 3, { timeout: 20000, timeoutMsg: "the sample questions were not shown" });
	});

	it("vault suggestions learn a folder rename from an approved fix", async function () {
		// Garden/Old was renamed to Garden/New. x1 exists once (the report can place it); x2 exists
		// twice, so its link has no suggestion until the rename is learned from the x1 fix.
		const body = "Enough words here that this note is not a stub at all, really quite a few of them in a row. ";
		await browser.executeObsidian(
			async ({ app }, body) => {
				const notes: Record<string, string> = {
					"Garden/New/x1.md": body,
					"Garden/New/x2.md": body,
					"Garden/Other/x2.md": `${body}A different note that happens to share the name.`,
					"Garden/A.md": `${body}[[Garden/Old/x1]]`,
					"Garden/B.md": `${body}[[Garden/Old/x2]]`,
				};
				for (const dir of ["Garden", "Garden/New", "Garden/Other"]) if (!app.vault.getAbstractFileByPath(dir)) await app.vault.createFolder(dir);
				for (const [path, text] of Object.entries(notes)) if (!app.vault.getFileByPath(path)) await app.vault.create(path, text);
			},
			body,
		);
		const read = (path: string) => browser.executeObsidian(async ({ app }, p) => app.vault.adapter.read(p), path);
		const unresolved = (path: string) => browser.executeObsidian(({ app }, p) => Object.keys(app.metadataCache.unresolvedLinks[p] ?? {}), path);
		await browser.waitUntil(async () => (await unresolved("Garden/A.md")).length === 1 && (await unresolved("Garden/B.md")).length === 1, { timeout: 20000, timeoutMsg: "the new notes were not indexed" });
		const chatText = () => browser.execute(() => Array.from(document.querySelectorAll(".lva-assistant .lva-markdown")).map((el) => el.textContent ?? "").join("\n"));

		await browser.executeObsidianCommand("local-vault-agent:suggest-improvements");
		const chip = browser.$("//button[contains(@class,'lva-chip') and starts-with(normalize-space(.),'Repoint') and not(@disabled)]");
		await chip.waitForExist({ timeout: 20000 });
		expect(await chatText()).not.toContain("from your earlier fixes");
		await chip.click();
		const modal = browser.$(".lva-approval-modal");
		await modal.waitForExist({ timeout: 20000 });
		await modal.$("button.mod-cta").click();
		await browser.waitUntil(async () => (await read("Garden/A.md")).includes("[[Garden/New/x1]]"), { timeout: 20000, timeoutMsg: "the moved link was not repointed" });
		expect(await read("Garden/B.md")).toContain("[[Garden/Old/x2]]");
		await browser.waitUntil(async () => (await unresolved("Garden/A.md")).length === 0, { timeout: 20000 });

		// The second report places the link it could not place before, and says where that came from.
		await browser.waitUntil(async () => !(await browser.$(".lva-approval-modal").isExisting()), { timeout: 10000 });
		await browser.executeObsidianCommand("local-vault-agent:suggest-improvements");
		await browser.waitUntil(async () => (await chatText()).includes("it is now Garden/New/x2 (from your earlier fixes)") || (await chatText()).includes("(from your earlier fixes)"), {
			timeout: 20000,
			timeoutMsg: "the second report did not use the learned rename",
		});
		const memory = await browser.executeObsidian(({ app }) => {
			const plugin = (app as unknown as { plugins: { plugins: Record<string, { gardenMemory?: { renames: { from: string; to: string }[] } }> } }).plugins.plugins["local-vault-agent"];
			return plugin?.gardenMemory?.renames ?? [];
		});
		expect(memory.some((r) => r.from === "Garden/Old" && r.to === "Garden/New")).toBe(true);
	});

	it("a check of vault suggestions is turned off and on in the chat, without the model", async function () {
		// A note with no links in or out, so there is an orphan to leave out.
		await browser.executeObsidian(async ({ app }) => {
			if (!app.vault.getAbstractFileByPath("Checks")) await app.vault.createFolder("Checks");
			if (!app.vault.getFileByPath("Checks/Alone.md")) await app.vault.create("Checks/Alone.md", "A note nothing links to and that links nowhere, long enough that it is not a stub at all, really.");
		});
		const lastReply = () =>
			browser.execute(() => {
				const all = document.querySelectorAll(".lva-assistant .lva-markdown");
				return all.length ? (all[all.length - 1]?.textContent ?? "") : "";
			});
		const orphansChecked = () =>
			browser.executeObsidian(({ app }) => {
				const plugin = (app as unknown as { plugins: { plugins: Record<string, { settings?: { gardenChecks?: { orphans?: boolean } } }> } }).plugins.plugins["local-vault-agent"];
				return plugin?.settings?.gardenChecks?.orphans !== false;
			});
		const say = async (text: string) => {
			const input = browser.$(".lva-input");
			await input.waitForExist({ timeout: 20000 });
			await input.click();
			await input.setValue(text);
			await browser.keys("Enter");
		};
		await browser.executeObsidianCommand("local-vault-agent:open-chat");
		const chats = mock.chats.length;

		await say("I don't care about orphan notes");
		await browser.waitUntil(async () => (await lastReply()).includes("leaves out orphans"), { timeout: 20000, timeoutMsg: "the chat did not say that orphans are left out" });
		expect(await orphansChecked()).toBe(false);

		await browser.executeObsidianCommand("local-vault-agent:suggest-improvements");
		await browser.waitUntil(async () => (await lastReply()).includes("Not checked, as you asked: orphans"), { timeout: 20000, timeoutMsg: "the report did not name the check that is off" });
		expect(await lastReply()).not.toContain("Orphans (");

		await say("check orphans again");
		await browser.waitUntil(async () => (await lastReply()).includes("checks orphans again"), { timeout: 20000, timeoutMsg: "the chat did not say that orphans are checked again" });
		expect(await orphansChecked()).toBe(true);
		// Neither sentence was sent to the model.
		expect(mock.chats.length).toBe(chats);
	});

	it("links for orphans are proposed and added without the model", async function () {
		// An orphan beside an index note, in a folder that sorts first so it is among the orphans the report lists.
		await browser.executeObsidian(async ({ app }) => {
			if (!app.vault.getAbstractFileByPath("0 Homes")) await app.vault.createFolder("0 Homes");
			const text = "A note nothing links to and that links nowhere, long enough that it is not a stub at all, really.";
			if (!app.vault.getFileByPath("0 Homes/Index.md")) await app.vault.create("0 Homes/Index.md", `# Index\n\n${text}\n`);
			if (!app.vault.getFileByPath("0 Homes/Stray.md")) await app.vault.create("0 Homes/Stray.md", text);
		});
		const read = (path: string) => browser.executeObsidian(async ({ app }, p) => app.vault.adapter.read(p), path);
		const lastReply = () =>
			browser.execute(() => {
				const all = document.querySelectorAll(".lva-assistant .lva-markdown");
				return all.length ? (all[all.length - 1]?.textContent ?? "") : "";
			});
		const chats = mock.chats.length;

		await browser.executeObsidianCommand("local-vault-agent:suggest-improvements");
		// Earlier reports in this chat left the same button behind, each holding its own report: wait
		// for the new report before taking the last one, or the click may go to an old one.
		await browser.waitUntil(async () => (await lastReply()).includes("0 Homes/Stray"), { timeout: 20000, timeoutMsg: "the report did not list the new orphan" });
		const suggest = browser.$("(//button[contains(@class,'lva-chip') and normalize-space(.)='Suggest links for orphans' and not(@disabled)])[last()]");
		await suggest.waitForExist({ timeout: 20000 });
		await suggest.click();
		// The proposal is the plugin's own reply, and nothing is written yet.
		await browser.waitUntil(async () => (await lastReply()).includes("the hub of its folder"), { timeout: 20000, timeoutMsg: "the proposal for the orphans was not shown" });
		expect(await lastReply()).toContain("0 Homes/Stray");
		expect(await read("0 Homes/Index.md")).not.toContain("[[0 Homes/Stray]]");

		const add = browser.$("(//button[contains(@class,'lva-chip') and starts-with(normalize-space(.),'Add th') and not(@disabled)])[last()]");
		await add.waitForExist({ timeout: 20000 });
		await add.click();
		const modal = browser.$(".lva-approval-modal");
		await modal.waitForExist({ timeout: 20000 });
		await modal.$("button.mod-cta").click();
		await browser.waitUntil(async () => (await read("0 Homes/Index.md")).includes("## Related") && (await read("0 Homes/Index.md")).includes("- [[0 Homes/Stray]]"), {
			timeout: 20000,
			timeoutMsg: "the link to the orphan was not added to the hub of its folder",
		});
		// Other orphans of the test vault may have homes too: leaving their diffs stops the batch there.
		await browser.waitUntil(
			async () => {
				if (!(await browser.$(".lva-approval-modal").isExisting())) return true;
				await browser.keys("Escape");
				return false;
			},
			{ timeout: 20000, interval: 500, timeoutMsg: "the remaining diffs could not be closed" },
		);
		// Neither the proposal nor the links were asked of the model.
		expect(mock.chats.length).toBe(chats);
	});

	it("a mistyped command and /help are answered in the chat, without the model", async function () {
		const lastReply = () =>
			browser.execute(() => {
				const all = document.querySelectorAll(".lva-assistant .lva-markdown");
				return all.length ? (all[all.length - 1]?.textContent ?? "") : "";
			});
		const say = async (text: string) => {
			const input = browser.$(".lva-input");
			await input.waitForExist({ timeout: 20000 });
			await input.click();
			await input.setValue(text);
			await browser.keys("Enter");
		};
		await browser.executeObsidianCommand("local-vault-agent:open-chat");
		const chats = mock.chats.length;

		// Two letters swapped: no command has this name, so the plugin answers and names the nearest one.
		await say("/garden-chekcs");
		await browser.waitUntil(async () => (await lastReply()).includes("/garden-chekcs is not a command"), { timeout: 20000, timeoutMsg: "the chat did not say that the mistyped command is no command" });
		expect(await lastReply()).toContain("Did you mean /garden-checks?");
		// The button under that answer, which is the last message of the chat now: buttons of earlier
		// messages are not looked at.
		const run = browser.$("(//div[contains(@class,'lva-msg') and contains(@class,'lva-assistant')])[last()]//button[contains(@class,'lva-chip') and normalize-space(.)='/garden-checks' and not(@disabled)]");
		await run.waitForExist({ timeout: 20000 });
		await run.click();
		await browser.waitUntil(async () => (await lastReply()).includes("What /garden checks"), { timeout: 20000, timeoutMsg: "the button under the answer did not run /garden-checks" });

		await say("/help");
		await browser.waitUntil(async () => (await lastReply()).includes("Without the model"), { timeout: 20000, timeoutMsg: "the help text was not shown as a reply" });
		// The help is part of the saved chat, which is what a restart draws again.
		await browser.waitUntil(
			async () =>
				browser.executeObsidian(async ({ app }) => {
					const plugin = (app as unknown as { plugins: { plugins: Record<string, { loadChat?(): Promise<{ role: string; content: string }[] | null> }> } }).plugins.plugins["local-vault-agent"];
					const saved = (await plugin?.loadChat?.()) ?? [];
					const at = saved.findIndex((m) => m.role === "user" && m.content === "/help");
					return at >= 0 && saved[at + 1]?.role === "assistant" && (saved[at + 1]?.content ?? "").includes("Without the model");
				}),
			{ timeout: 20000, timeoutMsg: "the help text was not saved with the chat" },
		);
		// None of the three was sent to the model.
		expect(mock.chats.length).toBe(chats);
	});

	it("/find shows the passages as cards and opens the note, without the model", async function () {
		await browser.executeObsidian(async ({ app }) => {
			if (!app.vault.getAbstractFileByPath("Find")) await app.vault.createFolder("Find");
			if (!app.vault.getFileByPath("Find/Gantry.md")) await app.vault.create("Find/Gantry.md", "# Gantry\n\n## Decisions\n\nSwitch the gantry supply to 24V after the brownouts in March.\n");
		});
		// Through the view, as a command does: typed into the box, the `/` would open the list of commands first.
		const send = (text: string) =>
			browser.executeObsidian(({ app }, text) => {
				const view = app.workspace.getLeavesOfType("local-vault-agent-view")[0]?.view as unknown as { send(text: string): Promise<void> };
				void view.send(text);
			}, text);
		// What the newest reply of the chat shows: its cards, or its text.
		const latest = () =>
			browser.execute(() => {
				const replies = document.querySelectorAll(".lva-msg.lva-assistant");
				const last = replies.length ? replies[replies.length - 1] : null;
				return {
					cards: Array.from(last?.querySelectorAll(".lva-found-card") ?? []).map((c) => c.textContent ?? ""),
					kind: last?.querySelector(".lva-found-kind")?.textContent ?? "",
					text: last?.textContent ?? "",
				};
			});
		await browser.executeObsidianCommand("local-vault-agent:open-chat");
		await browser.$(".lva-input").waitForExist({ timeout: 20000 });
		const chats = mock.chats.length;

		await send("/find gantry brownouts");
		await browser.waitUntil(async () => (await latest()).cards.some((c) => c.includes("brownouts")), { timeout: 20000, timeoutMsg: "the passage was not shown as a card" });
		const shown = await latest();
		// The note's name and the heading are on the card with the passage.
		const passage = shown.cards.find((c) => c.includes("brownouts")) ?? "";
		expect(passage).toContain("Gantry");
		expect(passage).toContain("Decisions");
		// Semantic search is off in this vault: the passages were found by their words.
		expect(shown.kind).toBe("by words only");

		// The card of the newest reply, not one an earlier search left behind.
		const card = browser.$("(//div[contains(@class,'lva-msg') and contains(@class,'lva-assistant')])[last()]//button[contains(@class,'lva-found-card') and contains(.,'brownouts')]");
		await card.waitForExist({ timeout: 20000 });
		await card.click();
		await browser.waitUntil(
			() =>
				browser.executeObsidian(({ app }) =>
					app.workspace.getLeavesOfType("markdown").some((leaf) => (leaf.view as unknown as { file?: { path?: string } | null }).file?.path === "Find/Gantry.md"),
				),
			{ timeout: 20000, timeoutMsg: "the note of the card was not opened" },
		);

		await send("/find zeppelinquark");
		await browser.waitUntil(async () => (await latest()).text.includes("Nothing in your notes matches"), { timeout: 20000, timeoutMsg: "the chat did not say that nothing was found" });
		expect((await latest()).cards).toEqual([]);
		// Neither search was sent to the model.
		expect(mock.chats.length).toBe(chats);
	});

	it("/said says in the chat that Lecture Companion is needed, without the model", async function () {
		// Lecture Companion is not installed in this vault: /said answers in one sentence and asks no model.
		const installed = await browser.executeObsidian(({ app }) => !!(app as unknown as { plugins: { plugins: Record<string, unknown> } }).plugins.plugins["lecture-companion"]);
		expect(installed).toBe(false);
		await browser.executeObsidianCommand("local-vault-agent:open-chat");
		await browser.$(".lva-input").waitForExist({ timeout: 20000 });
		const chats = mock.chats.length;
		// Through the view, as /find's spec does: typed into the box, the `/` would open the list of commands first.
		await browser.executeObsidian(({ app }) => {
			const view = app.workspace.getLeavesOfType("local-vault-agent-view")[0]?.view as unknown as { send(text: string): Promise<void> };
			void view.send("/said isolation forest");
		});
		const lastReply = () =>
			browser.execute(() => {
				const all = document.querySelectorAll(".lva-msg.lva-assistant");
				return all.length ? (all[all.length - 1]?.textContent ?? "") : "";
			});
		await browser.waitUntil(async () => (await lastReply()).includes("Lecture Companion, which is not installed or not turned on"), { timeout: 20000, timeoutMsg: "the chat did not say that /said needs Lecture Companion" });
		expect(await lastReply()).toContain("nothing was sent to the model");
		// No cards, and the model was not asked.
		const cards = await browser.execute(() => document.querySelectorAll(".lva-said-card").length);
		expect(cards).toBe(0);
		expect(mock.chats.length).toBe(chats);
	});

	it("check this note reports the open note only and repairs its link without the model", async function () {
		// Two notes with a broken link each: the one that is checked has a link whose note moved.
		const body = "Enough words here that this note is not a stub at all, really quite a few of them in a row. ";
		await browser.executeObsidian(
			async ({ app }, body) => {
				const notes: Record<string, string> = {
					"Checked/New/check-target.md": `${body}[[Checked/Mine]] [[Checked/Other]]`,
					"Checked/Mine.md": `${body}[[Checked/Old/check-target]]`,
					"Checked/Other.md": `${body}[[Checked/Gone/never-written]]`,
				};
				for (const dir of ["Checked", "Checked/New"]) if (!app.vault.getAbstractFileByPath(dir)) await app.vault.createFolder(dir);
				for (const [path, text] of Object.entries(notes)) if (!app.vault.getFileByPath(path)) await app.vault.create(path, text);
			},
			body,
		);
		const read = (path: string) => browser.executeObsidian(async ({ app }, p) => app.vault.adapter.read(p), path);
		const unresolved = (path: string) => browser.executeObsidian(({ app }, p) => Object.keys(app.metadataCache.unresolvedLinks[p] ?? {}), path);
		await browser.waitUntil(async () => (await unresolved("Checked/Mine.md")).length === 1 && (await unresolved("Checked/Other.md")).length === 1, { timeout: 20000, timeoutMsg: "the new notes were not indexed" });
		const lastReply = () =>
			browser.execute(() => {
				const all = document.querySelectorAll(".lva-assistant .lva-markdown");
				return all.length ? (all[all.length - 1]?.textContent ?? "") : "";
			});
		const chats = mock.chats.length;

		await browser.executeObsidian(async ({ app }, path) => app.workspace.openLinkText(path, "", false), "Checked/Mine.md");
		await browser.waitUntil(async () => (await browser.executeObsidian(({ app }) => app.workspace.getActiveFile()?.path ?? "")) === "Checked/Mine.md", { timeout: 20000, timeoutMsg: "the note was not opened" });
		// The chat may still be finishing the fix of the spec before, and then it shows nothing: the
		// command is run again until the check of this note is the latest reply.
		await browser.waitUntil(
			async () => {
				if ((await lastReply()).includes("Check of Checked/Mine")) return true;
				await browser.executeObsidianCommand("local-vault-agent:check-current-note");
				await browser.pause(1500);
				return (await lastReply()).includes("Check of Checked/Mine");
			},
			{ timeout: 30000, interval: 500, timeoutMsg: "the check of the open note was not shown" },
		);
		// The other note's broken link is not this note's finding.
		const reply = await lastReply();
		expect(reply).toContain("Checked/Old/check-target");
		expect(reply).not.toContain("Checked/Other");
		expect(reply).not.toContain("never-written");

		// The button of the latest reply, which is this check: earlier reports left the same button behind.
		const chip = browser.$("(//div[contains(concat(' ', normalize-space(@class), ' '), ' lva-assistant ')])[last()]//button[contains(@class,'lva-chip') and normalize-space(.)='Repoint 1 moved link' and not(@disabled)]");
		await chip.waitForExist({ timeout: 20000 });
		await chip.click();
		const modal = browser.$(".lva-approval-modal");
		await modal.waitForExist({ timeout: 20000 });
		await modal.$("button.mod-cta").click();
		await browser.waitUntil(async () => (await read("Checked/Mine.md")).includes("[[Checked/New/check-target]]"), { timeout: 20000, timeoutMsg: "the moved link of the checked note was not repointed" });
		expect(await read("Checked/Other.md")).toContain("[[Checked/Gone/never-written]]");
		await browser.waitUntil(async () => (await lastReply()).includes("Done, without the model"), { timeout: 20000, timeoutMsg: "the chat did not say what was changed" });
		// Neither the check nor the fix was asked of the model.
		expect(mock.chats.length).toBe(chats);
	});

	it("the right-click menus offer the plugin's entries, and Check this folder reports that folder", async function () {
		await browser.executeObsidian(async ({ app }) => {
			const text = "Enough words here that this note is not a stub at all, really quite a few of them in a row. ";
			if (!app.vault.getAbstractFileByPath("Menus")) await app.vault.createFolder("Menus");
			if (!app.vault.getFileByPath("Menus/First.md")) await app.vault.create("Menus/First.md", `${text}[[Menus/Second]]`);
			if (!app.vault.getFileByPath("Menus/Second.md")) await app.vault.create("Menus/Second.md", `${text}[[Menus/First]] and back.`);
		});
		// The menu Obsidian builds for a file or folder, as a right-click in the file explorer asks for it.
		const openMenu = (path: string) =>
			browser.executeObsidian(({ app, obsidian }, p) => {
				const file = app.vault.getAbstractFileByPath(p);
				if (!file) throw new Error(`not in the vault: ${p}`);
				const menu = new obsidian.Menu();
				app.workspace.trigger("file-menu", menu, file, "file-explorer-context-menu");
				menu.showAtPosition({ x: 60, y: 60 });
				(window as unknown as { lvaTestMenu?: { hide(): void } }).lvaTestMenu = menu;
				// Read at once as well: the titles are then known even if the menu were to close by itself.
				return Array.from(document.querySelectorAll(".menu .menu-item-title")).map((el) => (el.textContent ?? "").trim());
			}, path);
		const closeMenu = async () => {
			// hide() returns the menu, which the driver cannot send back: nothing is returned.
			await browser.execute(() => {
				(window as unknown as { lvaTestMenu?: { hide(): void } }).lvaTestMenu?.hide();
			});
			await browser.waitUntil(async () => !(await browser.$(".menu").isExisting()), { timeout: 10000, timeoutMsg: "the menu did not close" });
		};
		const titles = () => browser.execute(() => Array.from(document.querySelectorAll(".menu .menu-item-title")).map((el) => (el.textContent ?? "").trim()));
		const lastReply = () =>
			browser.execute(() => {
				const all = document.querySelectorAll(".lva-assistant .lva-markdown");
				return all.length ? (all[all.length - 1]?.textContent ?? "") : "";
			});
		const chats = mock.chats.length;

		// A note: one line that opens the submenu, or, where this Obsidian has no submenus, the entries themselves.
		const atOnce = await openMenu("Menus/First.md");
		await browser.waitUntil(async () => [...atOnce, ...(await titles())].some((t) => t === "Local Vault Agent" || t === "Local Vault Agent: Check this note"), {
			timeout: 20000,
			timeoutMsg: "the note's menu has no entry of the plugin",
		});
		await closeMenu();

		// A folder: one entry, and using it reports that folder in the chat.
		await openMenu("Menus");
		const entry = browser.$("//div[contains(concat(' ', normalize-space(@class), ' '), ' menu-item ')][.//div[contains(@class,'menu-item-title') and normalize-space(.)='Local Vault Agent: Check this folder']]");
		await entry.waitForExist({ timeout: 20000 });
		expect((await titles()).filter((t) => t.startsWith("Local Vault Agent"))).toEqual(["Local Vault Agent: Check this folder"]);
		await entry.click();
		await browser.waitUntil(async () => (await lastReply()).includes("Check of the folder Menus"), { timeout: 20000, timeoutMsg: "the check of the folder was not shown" });
		expect(await lastReply()).toContain("checked 2 notes");
		if (await browser.$(".menu").isExisting()) await closeMenu();
		expect(mock.chats.length).toBe(chats);
	});

	it("related notes are listed and added without the model", async function () {
		// A note that writes the name of another, which is the one reason that needs neither links nor an index.
		const NOTE_PATH = "0 Related/Kite Design.md";
		await browser.executeObsidian(async ({ app }, path) => {
			if (!app.vault.getAbstractFileByPath("0 Related")) await app.vault.createFolder("0 Related");
			if (!app.vault.getFileByPath(path)) await app.vault.create(path, "# Kite Design\n\nThe Wind Window decides where it flies.\n");
			if (!app.vault.getFileByPath("0 Related/Wind Window.md")) await app.vault.create("0 Related/Wind Window.md", "Where a kite can fly, and where it cannot.\n");
			// The command is about the open note.
			const file = app.vault.getFileByPath(path);
			if (file) await app.workspace.getLeaf(false).openFile(file, { active: true });
		}, NOTE_PATH);
		await browser.waitUntil(async () => (await browser.executeObsidian(({ app }) => app.workspace.getActiveFile()?.path ?? "")) === NOTE_PATH, {
			timeout: 20000,
			timeoutMsg: "the note was not opened",
		});
		const read = (path: string) => browser.executeObsidian(async ({ app }, p) => app.vault.adapter.read(p), path);
		const lastReply = () =>
			browser.execute(() => {
				const all = document.querySelectorAll(".lva-assistant .lva-markdown");
				return all.length ? (all[all.length - 1]?.textContent ?? "") : "";
			});
		const chats = mock.chats.length;

		await browser.executeObsidianCommand("local-vault-agent:related-notes");
		// The list is the plugin's own reply, and nothing is written yet.
		await browser.waitUntil(async () => (await lastReply()).includes("Related notes for") && (await lastReply()).includes("this note mentions it"), {
			timeout: 20000,
			timeoutMsg: "the list of related notes was not shown",
		});
		expect(await lastReply()).toContain("0 Related/Wind Window");
		expect(await read(NOTE_PATH)).not.toContain("## Related");

		// The button of the latest reply, which by now is that list: an earlier reply's button is not it.
		const add = browser.$("(//div[contains(@class,'lva-msg') and contains(@class,'lva-assistant')])[last()]//button[contains(@class,'lva-chip') and contains(normalize-space(.),'to Related') and not(@disabled)]");
		await add.waitForExist({ timeout: 20000 });
		await add.click();
		const modal = browser.$(".lva-approval-modal");
		await modal.waitForExist({ timeout: 20000 });
		await modal.$("button.mod-cta").click();
		await browser.waitUntil(async () => (await read(NOTE_PATH)).includes("## Related") && (await read(NOTE_PATH)).includes("- [[0 Related/Wind Window]]"), {
			timeout: 20000,
			timeoutMsg: "the link to the related note was not added under Related",
		});
		// Neither the list nor the link was asked of the model.
		expect(mock.chats.length).toBe(chats);
	});

	it("without a server the checklist says how to get one, and notices by itself when it is there", async function () {
		const chats = mock.chats.length;
		const use = (url: string) =>
			browser.executeObsidian(
				async ({ app }, { url }) => {
					const plugin = (app as unknown as { plugins: { plugins: Record<string, unknown> } }).plugins.plugins["local-vault-agent"] as PluginUnderTest;
					plugin.settings.ollamaUrl = url;
					await plugin.saveSettings();
				},
				{ url },
			);
		const modal = browser.$(".lva-setup-modal");
		try {
			// Nothing listens on port 9.
			await use("http://127.0.0.1:9");
			await browser.executeObsidianCommand("local-vault-agent:setup-checklist");
			await modal.waitForExist({ timeout: 20000 });
			await modal.$(".lva-setup-meanwhile").waitForExist({ timeout: 20000, timeoutMsg: "the checklist did not say what works without a model" });
			expect(await modal.$(".lva-setup-list").getText()).toContain("Get Ollama");
			// The server "starts": nobody presses "Check again".
			await use(mock.url);
			await browser.waitUntil(async () => (await modal.$$(".lva-setup-step.lva-setup-ok")).length >= 2, { timeout: 20000, timeoutMsg: "the checklist did not notice the server" });
			expect(await modal.$(".lva-setup-meanwhile").isExisting()).toBe(false);
		} finally {
			await use(mock.url);
			if (await modal.isExisting()) await browser.keys("Escape");
		}
		await modal.waitForExist({ reverse: true, timeout: 10000 });
		expect(mock.chats.length).toBe(chats);
	});

	it("the first screen checks the vault with one click, without the model", async function () {
		const chats = mock.chats.length;
		await browser.executeObsidianCommand("local-vault-agent:open-chat");
		const input = browser.$(".lva-input");
		await input.waitForExist({ timeout: 20000 });
		await input.click();
		await input.setValue("/new");
		await browser.keys("Enter");
		const chip = browser.$("//div[contains(@class,'lva-welcome')]//button[starts-with(normalize-space(.),'Check my vault')]");
		await chip.waitForExist({ timeout: 20000, timeoutMsg: "the first screen did not offer the vault check" });
		await chip.click();
		await browser.waitUntil(async () => (await browser.$$(".lva-assistant .lva-markdown")).length === 1 && (await browser.$(".lva-assistant .lva-markdown").getText()).includes("Vault suggestions"), {
			timeout: 20000,
			timeoutMsg: "the vault report was not shown",
		});
		expect(await browser.$(".lva-welcome").isExisting()).toBe(false);
		expect(mock.chats.length).toBe(chats);
	});

	it("a slow computer gets a quick answer, and Look further asks the whole assistant", async function () {
		// A computer that reads 50 tokens a second, with nothing read ahead.
		await browser.executeObsidian(async ({ app }) => {
			const plugin = (app as unknown as { plugins: { plugins: Record<string, unknown> } }).plugins.plugins["local-vault-agent"] as PluginUnderTest & { whereModelRuns(): string; agent: { kept: unknown } };
			Object.assign(plugin.settings, { warmUp: false, readSpeed: { model: "mock-model", where: plugin.whereModelRuns(), tokensPerSecond: 50 } });
			plugin.agent.kept = null;
			if (!app.vault.getAbstractFileByPath("Find")) await app.vault.createFolder("Find");
			if (!app.vault.getFileByPath("Find/Gantry.md")) await app.vault.create("Find/Gantry.md", "# Gantry\n\n## Decisions\n\nSwitch the gantry supply to 24V after the brownouts in March.\n");
		});
		await browser.executeObsidianCommand("local-vault-agent:open-chat");
		await browser.$(".lva-input").waitForExist({ timeout: 20000 });
		const chats = mock.chats.length;
		mock.script([{ content: "It is 24V, see [[Find/Gantry]]." }, { content: "Since March it is 24V, see [[Find/Gantry]]." }]);
		await browser.executeObsidian(({ app }) => {
			const view = app.workspace.getLeavesOfType("local-vault-agent-view")[0]?.view as unknown as { send(text: string): Promise<void> };
			void view.send("Which voltage does the gantry supply have after the brownouts?");
		});
		const further = browser.$(".lva-quick button");
		await further.waitForExist({ timeout: 20000, timeoutMsg: "the answer was not a quick one" });
		expect(mock.chats.length).toBe(chats + 1);
		// The passages and the question, without the tools and the outline.
		expect(mock.chats[chats].tools).toBeUndefined();
		expect(JSON.stringify(mock.chats[chats].messages)).toContain("brownouts in March");

		await further.click();
		await browser.waitUntil(async () => mock.chats.length === chats + 2, { timeout: 20000, timeoutMsg: "Look further did not ask the model" });
		expect((mock.chats[chats + 1].tools as unknown[]).length).toBeGreaterThan(5);
		await browser.waitUntil(async () => (await browser.$(".lva-messages").getText()).includes("Since March it is 24V"), { timeout: 20000, timeoutMsg: "the second answer was not shown" });
		await browser.executeObsidian(({ app }) => {
			const plugin = (app as unknown as { plugins: { plugins: Record<string, unknown> } }).plugins.plugins["local-vault-agent"] as PluginUnderTest;
			Object.assign(plugin.settings, { warmUp: true, readSpeed: null });
		});
	});

	it("the related notes stand beside the open note, follow it, and one click links them, without the model", async function () {
		const chats = mock.chats.length;
		await browser.executeObsidian(async ({ app }) => {
			if (!app.vault.getAbstractFileByPath("Near")) await app.vault.createFolder("Near");
			await app.vault.create("Near/Sailing.md", "# Sailing\n\nThe halyard jammed in the masthead sheave again.\n");
			await app.vault.create("Near/Rigging.md", "# Rigging\n\n## Repairs\n\nA worn sheave at the masthead chafes the halyard.\n");
			await app.vault.create("Near/Baking.md", "# Baking\n\nRye and caraway, a long proof.\n");
			await app.workspace.getLeaf(false).openFile(app.vault.getFileByPath("Near/Sailing.md")!);
		});
		await browser.executeObsidianCommand("local-vault-agent:related-notes-panel");
		const panel = browser.$(".lva-near");
		await panel.waitForExist({ timeout: 20000 });
		await browser.waitUntil(async () => (await panel.getText()).includes("Closest to Sailing") && (await panel.$$(".lva-near-row")).length > 0, { timeout: 20000, timeoutMsg: "no list for the open note" });
		const first = panel.$(".lva-near-row");
		expect(await first.getText()).toContain("Rigging");
		expect(await panel.getText()).not.toContain("Baking");
		// The panel took the sidebar, not the cursor: the note is still the one that is open.
		await browser.executeObsidian(({ app, obsidian }) => {
			const view = app.workspace.getLeavesOfType("markdown").map((l) => l.view).find((v) => v instanceof obsidian.MarkdownView && v.file?.path === "Near/Sailing.md") as InstanceType<typeof obsidian.MarkdownView>;
			view.editor.setCursor(view.editor.lastLine(), view.editor.getLine(view.editor.lastLine()).length);
		});
		await first.$(".lva-near-insert").moveTo();
		await first.$(".lva-near-insert").click();
		await browser.waitUntil(async () => (await browser.executeObsidian(({ app }) => app.vault.read(app.vault.getFileByPath("Near/Sailing.md")!))).includes("[[Rigging]]"), { timeout: 20000, timeoutMsg: "the link was not put into the note" });
		await browser.waitUntil(async () => panel.$(".lva-near-linked").isExisting(), { timeout: 20000, timeoutMsg: "the list does not know the new link" });
		// Another note, another list; the click opens the note at its passage.
		await panel.$(".lva-near-row .lva-found-card").click();
		await browser.waitUntil(async () => (await browser.executeObsidian(({ app }) => app.workspace.getActiveFile()?.path)) === "Near/Rigging.md", { timeout: 20000, timeoutMsg: "the click did not open the note" });
		await browser.waitUntil(async () => (await panel.getText()).includes("Closest to Rigging"), { timeout: 20000, timeoutMsg: "the list did not follow the open note" });
		expect(mock.chats.length).toBe(chats);
		await browser.executeObsidian(async ({ app }) => {
			app.workspace.detachLeavesOfType("local-vault-agent-related");
			const folder = app.vault.getFolderByPath("Near");
			if (folder) await app.vault.delete(folder, true);
		});
	});

	it("a note in the prompts folder is a command of the chat and of the palette, and goes with its note", async function () {
		const path = "Prompts/Say it back.md";
		await browser.executeObsidian(async ({ app }, p) => {
			if (!app.vault.getFolderByPath("Prompts")) await app.vault.createFolder("Prompts");
			await app.vault.create(p, "---\ntags: [prompt]\n---\nRepeat this word: {{input}}");
		}, path);
		const hasCommand = () => browser.executeObsidian(({ app }) => "local-vault-agent:prompt-say-it-back" in (app as unknown as { commands: { commands: object } }).commands.commands);
		await browser.waitUntil(hasCommand, { timeout: 10000, timeoutMsg: "the prompt is no command" });
		await browser.executeObsidianCommand("local-vault-agent:open-chat");
		const input = browser.$(".lva-input");
		await input.waitForExist({ timeout: 20000 });
		// From the palette it waits in the box for its word.
		await input.setValue("");
		await browser.executeObsidianCommand("local-vault-agent:prompt-say-it-back");
		await browser.waitUntil(async () => (await input.getValue()) === "/say-it-back ", { timeout: 10000, timeoutMsg: "the prompt does not wait for its word" });
		mock.script([{ content: "Marmalade it is." }]);
		await input.setValue("/say-it-back marmalade");
		await browser.keys("Enter");
		await browser.waitUntil(async () => (await browser.$(".lva-messages").getText()).includes("Marmalade it is."), { timeout: 20000, timeoutMsg: "the prompt was not answered" });
		const sent = JSON.stringify(mock.chats[mock.chats.length - 1].messages);
		expect(sent).toContain("Repeat this word: marmalade");
		expect(sent).not.toContain("/say-it-back");
		await browser.executeObsidian(async ({ app }, p) => {
			const file = app.vault.getFileByPath(p);
			if (file) await app.vault.delete(file);
		}, path);
		await browser.waitUntil(async () => !(await hasCommand()), { timeout: 10000, timeoutMsg: "the command outlived its note" });
	});

	it("the last question is edited and asked again, and the first attempt is gone", async function () {
		await browser.executeObsidianCommand("local-vault-agent:open-chat");
		const input = browser.$(".lva-input");
		await input.waitForExist({ timeout: 20000 });
		await browser.executeObsidian(({ app }) => {
			const view = app.workspace.getLeavesOfType("local-vault-agent-view")[0]?.view as unknown as { runSlash(id: string): Promise<void> };
			void view.runSlash("new");
		});
		mock.script([{ content: "The first attempt." }, { content: "The second attempt." }]);
		const text = () => browser.$(".lva-messages").getText();
		await input.click();
		await input.setValue("Say somthing kind");
		await browser.keys("Enter");
		const pencil = browser.$(".lva-user .lva-edit");
		await pencil.waitForExist({ timeout: 20000, timeoutMsg: "the question has no button to edit it" });
		expect(await text()).toContain("The first attempt.");
		await pencil.click();
		expect(await input.getValue()).toBe("Say somthing kind");
		await input.setValue("Say something kind");
		await browser.keys("Enter");
		await browser.waitUntil(async () => (await text()).includes("The second attempt."), { timeout: 20000, timeoutMsg: "the edited question was not answered" });
		expect(await text()).not.toContain("The first attempt.");
		expect(await text()).not.toContain("somthing");
		// What the model was sent the second time has nothing of the first.
		const sent = JSON.stringify(mock.chats[mock.chats.length - 1].messages);
		expect(sent).toContain("Say something kind");
		expect(sent).not.toContain("The first attempt.");
	});

	it("an answer is saved as a new note after its diff is approved, and opens", async function () {
		await browser.executeObsidianCommand("local-vault-agent:open-chat");
		await browser.$(".lva-input").waitForExist({ timeout: 20000 });
		mock.script([{ content: "The harbour light is green, see [[E2E note]]." }]);
		await browser.executeObsidian(({ app }) => {
			const view = app.workspace.getLeavesOfType("local-vault-agent-view")[0]?.view as unknown as { runSlash(id: string): Promise<void>; send(text: string): Promise<void> };
			void view.runSlash("new").then(() => view.send("Say something about the harbour: light?"));
		});
		const save = browser.$("(//button[@aria-label='Save as a new note'])[last()]");
		await save.waitForExist({ timeout: 20000, timeoutMsg: "the answer has no button to save it" });
		await save.click();
		const modal = browser.$(".lva-approval-modal");
		await modal.waitForExist({ timeout: 20000 });
		const read = () =>
			browser.executeObsidian(async ({ app }) => {
				const file = app.vault.getMarkdownFiles().find((f) => f.basename === "Say something about the harbour light");
				return file ? app.vault.read(file) : "(missing)";
			});
		expect(await read()).toBe("(missing)");
		await modal.$("button.mod-cta").click();
		await browser.waitUntil(async () => (await read()) === "> Say something about the harbour: light?\n\nThe harbour light is green, see [[E2E note]].\n", { timeout: 20000, timeoutMsg: "the note was not written as shown" });
		await browser.waitUntil(
			() => browser.executeObsidian(({ app }) => app.workspace.getLeavesOfType("markdown").some((leaf) => (leaf.view as unknown as { file?: { basename?: string } | null }).file?.basename === "Say something about the harbour light")),
			{ timeout: 20000, timeoutMsg: "the new note was not opened" },
		);
	});

	it("a chat left with New chat is in the list of past chats and opens again, without the model", async function () {
		const view = <T>(run: string, arg = "") =>
			browser.executeObsidian(
				({ app }, run, arg) => {
					const v = app.workspace.getLeavesOfType("local-vault-agent-view")[0]?.view as unknown as Record<string, (a?: string) => unknown>;
					return v[run](arg) as never;
				},
				run,
				arg,
			) as Promise<T>;
		await browser.executeObsidianCommand("local-vault-agent:open-chat");
		await browser.$(".lva-input").waitForExist({ timeout: 20000 });
		await view("runSlash", "new");
		mock.script([{ content: "The lighthouse was built in 1871." }]);
		const chats = mock.chats.length;
		await view("send", "Tell me something short, zanzibar");
		await browser.waitUntil(async () => (await browser.$(".lva-messages").getText()).includes("1871"), { timeout: 20000, timeoutMsg: "the answer was not shown" });
		await browser.waitUntil(async () => !(await browser.$(".lva-send.lva-stop").isExisting()), { timeout: 20000 });
		expect(mock.chats.length).toBe(chats + 1);

		await browser.$(".lva-header [aria-label='New chat']").click();
		await browser.waitUntil(async () => !(await browser.$(".lva-messages").getText()).includes("1871"), { timeout: 20000, timeoutMsg: "New chat did not clear the panel" });
		await browser.$(".lva-header [aria-label='Past chats']").click();
		const row = browser.$("//button[contains(@class,'lva-past-open') and contains(.,'zanzibar')]");
		await row.waitForExist({ timeout: 20000, timeoutMsg: "the chat is not in the list" });
		await row.click();
		await browser.waitUntil(async () => (await browser.$(".lva-messages").getText()).includes("1871"), { timeout: 20000, timeoutMsg: "the past chat was not shown" });
		await browser.$(".lva-past-open").waitForExist({ reverse: true, timeout: 10000 });

		// Its file is in the plugin's folder, and goes when it is deleted.
		const kept = () =>
			browser.executeObsidian(async ({ app }) => {
				const list = await app.vault.adapter.list(`${app.vault.configDir}/plugins/local-vault-agent/chats`);
				return list.files.filter((f) => /\/chat-[\w-]+\.json$/.test(f)).length;
			});
		const before = await kept();
		expect(before).toBeGreaterThan(0);
		await browser.$(".lva-header [aria-label='New chat']").click();
		await browser.$(".lva-header [aria-label='Past chats']").click();
		await row.waitForExist({ timeout: 20000 });
		const remove = browser.$("//div[contains(@class,'lva-past-row') and contains(.,'zanzibar')]//button[contains(@class,'lva-past-delete')]");
		await remove.click();
		expect(await kept()).toBe(before);
		await remove.click();
		await row.waitForExist({ reverse: true, timeout: 20000 });
		expect(await kept()).toBe(before - 1);
		await browser.keys("Escape");
		expect(mock.chats.length).toBe(chats + 1);
	});

	it("the settings page renders, with the provider and the report button", async function () {
		await browser.executeObsidian(({ app }) => {
			const setting = (app as unknown as { setting: { open(): void; openTabById(id: string): void } }).setting;
			setting.open();
			setting.openTabById("local-vault-agent");
		});
		// The text of the plugin's settings tab, read from the tab itself: the settings window's own
		// markup differs between Obsidian versions.
		const text = () =>
			browser.executeObsidian(({ app }) => {
				const tab = (app as unknown as { setting: { activeTab?: { id?: string; containerEl?: HTMLElement } | null } }).setting.activeTab;
				return tab?.id === "local-vault-agent" ? (tab.containerEl?.textContent ?? "") : "";
			});
		await browser.waitUntil(async () => (await text()).includes("Provider"), { timeout: 20000, timeoutMsg: "the settings page did not show the Provider setting" });
		const shown = await text();
		for (const expected of ["Chat model", "Scheduled jobs", "Report a problem", "Ollama URL", "Answer language", "Paragraph citations"]) expect(shown).toContain(expected);
		// Ollama is the provider, so the OpenAI-compatible rows are hidden.
		const serverUrlVisible = await browser.execute(() => Array.from(document.querySelectorAll(".setting-item-name")).some((el) => el.textContent === "Server URL" && (el as HTMLElement).offsetParent !== null));
		expect(serverUrlVisible).toBe(false);
		await browser.keys("Escape");
	});
});
