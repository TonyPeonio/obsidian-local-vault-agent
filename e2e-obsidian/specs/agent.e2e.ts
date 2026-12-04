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
