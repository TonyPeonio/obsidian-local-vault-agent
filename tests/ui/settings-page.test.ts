import { afterEach, describe, expect, it } from "vitest";
import { t, type I18nKey } from "../../src/i18n";
import { DEFAULT_SETTINGS, type LocalVaultAgentSettings } from "../../src/settings";
import { change, control, settle, startPlugin, stopPlugin, until, type StartOptions, type Started } from "./app";
import { Notice, versions } from "./obsidian";

/**
 * The settings page: every control saves the setting it says it does, refuses what the plugin
 * cannot work with, and no setting is left without a control or a reason to have none.
 */

afterEach(async () => {
	versions.api = "1.10.0";
	await stopPlugin();
});

type Key = keyof LocalVaultAgentSettings;

async function page(opts: StartOptions = {}): Promise<{ p: Started; root: HTMLElement; tab: any }> {
	const p = await startPlugin(opts);
	const tab = (p.plugin as any).settingTabs[0];
	document.body.appendChild(tab.containerEl);
	tab.display();
	return { p, root: tab.containerEl, tab };
}
const named = (key: string) => t(`${key}.name` as I18nKey);

/** Every control of the page: the row, the setting, what is typed or picked, and what must be saved. A new setting gets a line here. */
const CONTROLS: { row: string; key: Key; put: string | boolean; saved: unknown; select?: string; settings?: Partial<LocalVaultAgentSettings> }[] = [
	{ row: "set.provider", key: "provider", put: "openai", saved: "openai" },
	{ row: "set.url", key: "ollamaUrl", put: " http://pc:11434 ", saved: "http://pc:11434" },
	{ row: "set.oaUrl", key: "openaiUrl", put: "http://pc:1234/v1", saved: "http://pc:1234/v1", settings: { provider: "openai" } },
	{ row: "set.oaKey", key: "openaiKey", put: " key ", saved: "key", settings: { provider: "openai" } },
	{ row: "set.model", key: "model", put: "my-model", saved: "my-model", select: "input" },
	{ row: "set.ctx", key: "numCtx", put: "16384", saved: 16384 },
	{ row: "set.temp", key: "temperature", put: "0.2", saved: 0.2 },
	{ row: "set.think", key: "thinking", put: "on", saved: "on" },
	{ row: "set.showThinking", key: "showThinking", put: false, saved: false },
	{ row: "set.keepAlive", key: "keepAlive", put: "1h", saved: "1h" },
	{ row: "set.vision", key: "visionModel", put: " qwen2.5vl:7b ", saved: "qwen2.5vl:7b" },
	{ row: "set.lang", key: "answerLanguage", put: "Italian", saved: "Italian" },
	{ row: "set.semantic", key: "semanticSearch", put: true, saved: true },
	{ row: "set.embed", key: "embeddingModel", put: "bge-m3", saved: "bge-m3", settings: { semanticSearch: true } },
	{ row: "set.excluded", key: "excludedFolders", put: "Private\n\n  Journal ", saved: ["Private", "Journal"] },
	{ row: "set.gists", key: "gists", put: true, saved: true },
	{ row: "set.autoApprove", key: "autoApproveEdits", put: true, saved: true },
	{ row: "set.gardenLearning", key: "gardenLearning", put: false, saved: false },
	{ row: "set.autoContinue", key: "autoContinue", put: false, saved: false },
	{ row: "set.preSearch", key: "preSearch", put: false, saved: false },
	{ row: "set.quick", key: "quickAnswers", put: false, saved: false },
	{ row: "set.passages", key: "preSearchPassages", put: "2", saved: 2 },
	{ row: "set.outline", key: "outlineSize", put: "short", saved: "short" },
	{ row: "set.pastChats", key: "pastChats", put: "0", saved: 0 },
	{ row: "set.warmUp", key: "warmUp", put: false, saved: false },
	{ row: "set.maxIter", key: "maxIterations", put: "20", saved: 20 },
	{ row: "set.maxChars", key: "maxToolResultChars", put: "8000", saved: 8000 },
	{ row: "set.conventions", key: "conventionsNote", put: "Rules.md", saved: "Rules.md" },
	{ row: "set.prompts", key: "promptsFolder", put: "My prompts", saved: "My prompts" },
	{ row: "set.inbox", key: "dailyInboxHeading", put: "Inbox", saved: "Inbox" },
	{ row: "set.topics", key: "dailyTopicsFolder", put: "Subjects", saved: "Subjects" },
	{ row: "set.citations", key: "citations", put: "blocks", saved: "blocks" },
	{ row: "set.extra", key: "extraSystemPrompt", put: "Be short.", saved: "Be short." },
	{ row: "set.concepts", key: "conceptFolders", put: "Ideas\nTerms", saved: ["Ideas", "Terms"] },
	{ row: "set.quizN", key: "quizQuestions", put: "8", saved: 8 },
	{ row: "set.quizFolder", key: "quizReviewFolder", put: "Reviews", saved: "Reviews" },
	{ row: "set.nightly", key: "nightlyDaily", put: true, saved: true },
	{ row: "set.nightlyTime", key: "nightlyTime", put: "03:30", saved: "03:30" },
	{ row: "set.digest", key: "weeklyDigest", put: true, saved: true },
	{ row: "set.digestDay", key: "digestDay", put: "3", saved: 3 },
	{ row: "set.digestTime", key: "digestTime", put: "07:15", saved: "07:15" },
	{ row: "set.digestFolder", key: "digestFolder", put: "Weekly", saved: "Weekly" },
	{ row: "set.gardenCheck.orphans", key: "gardenChecks", put: false, saved: { ...DEFAULT_SETTINGS.gardenChecks, orphans: false } },
];

/** Kept with the settings but not a choice on the page, and why. */
const NO_CONTROL: Partial<Record<Key, string>> = {
	setupShown: "remembers that the checklist was shown",
	survey: "remembers the answer to the one question",
	answeredTurns: "counts towards that question",
	settingsVersion: "which migrations have run",
	dailyMoveItems: "chosen in the dialog of 'Process my daily notes'",
	jobRuns: "when each scheduled job last ran",
	slowMachine: "what 'Put it back' restores",
	speedTest: "the last measurement",
	readSpeed: "how fast this computer reads, learned from replies",
	processorNoticeShown: "remembers that the notice about running without a graphics card was shown",
};

describe("the settings page", () => {
	it("has a control for every setting, or a reason why not", () => {
		const covered = new Set<string>([...CONTROLS.map((c) => c.key), ...Object.keys(NO_CONTROL)]);
		const missing = Object.keys(DEFAULT_SETTINGS).filter((k) => !covered.has(k));
		expect(missing, "add a row to src/settings-tab.ts and a line to CONTROLS, or say in NO_CONTROL why there is none").toEqual([]);
	});

	it.each(CONTROLS)("$row saves $key", async ({ row, key, put, saved, select, settings }) => {
		const { p, root } = await page({ settings });
		expect(p.plugin.settings[key]).not.toEqual(saved);
		change(control(root, named(row), select), put);
		await settle(5);
		expect(p.saved[key]).toEqual(saved);
		expect(p.plugin.settings[key]).toEqual(saved);
	});

	it("another embedding model reads the notes again when its field is left, not at every key, and only one the server has", async () => {
		const { p, root, tab } = await page({ notes: { "A.md": "alpha", "B.md": "beta" }, settings: { semanticSearch: true }, server: { models: [{ name: "nomic-embed-text" }, { name: "bge-m3:latest" }] } });
		await until("the index", () => p.plugin.index.whole);
		const asked = () => p.server.requests.filter((r) => r.endsWith("/api/embed")).length;
		const before = asked();
		const field = control(root, named("set.embed"));
		const type = (v: string) => {
			field.value = v;
			field.dispatchEvent(new Event("input", { bubbles: true }));
		};
		for (const v of ["b", "bge", "bge-m"]) type(v);
		await settle();
		// Nothing is compared across two models meanwhile, and nothing is thrown away.
		expect([asked(), p.plugin.index.ready, p.plugin.index.status().indexedFiles]).toEqual([before, false, 2]);
		field.dispatchEvent(new Event("change", { bubbles: true }));
		await settle();
		expect([asked(), p.plugin.index.status().indexedFiles]).toEqual([before, 2]);
		expect(p.notices).toContain(t("notice.embedMissing", { model: "bge-m" }));
		tab.display();
		expect(root.textContent).toContain(t("set.index.outdated", { model: "bge-m" }));
		// The page is closed with the cursor still in the field.
		type("bge-m3");
		await settle();
		tab.hide();
		await until("the new index", () => p.plugin.index.whole);
		// (One word to see that it embeds, then both notes.)
		expect(asked()).toBe(before + 3);
		// Typed and put back: nothing to do.
		type("x");
		type("bge-m3");
		tab.hide();
		await settle();
		expect(asked()).toBe(before + 3);
	});

	it("the model's name changed and changed back while the notes are read: they are read to the end", async () => {
		const { p, root, tab } = await page({ notes: Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`N${i}.md`, `text ${i}`])), settings: { semanticSearch: false }, server: { models: [{ name: "nomic-embed-text" }] } });
		p.plugin.settings.semanticSearch = true;
		// The server takes its time over the fourth note.
		const embed = p.plugin.client.embed.bind(p.plugin.client);
		let asked = 0;
		let go = () => {};
		const wait = new Promise<void>((r) => (go = r));
		p.plugin.client.embed = async (...args: Parameters<typeof embed>) => (++asked === 4 && (await wait), embed(...args));
		void p.plugin.index.syncAll();
		tab.display();
		await until("the fourth note", () => asked === 4);
		const field = control(root, named("set.embed"));
		const type = (v: string) => {
			field.value = v;
			field.dispatchEvent(new Event("input", { bubbles: true }));
		};
		type("nomic-embed-tex");
		go();
		await until("the stop", () => !p.plugin.index.status().building);
		expect(p.plugin.index.status().pending).toBeGreaterThan(0);
		type("nomic-embed-text");
		tab.hide();
		await until("the rest", () => p.plugin.index.status().indexedFiles === 40);
		expect(p.plugin.index.status()).toMatchObject({ pending: 0, lastError: undefined });
	});

	it("shows what is set, so opening and leaving the page changes nothing", async () => {
		const { p, root } = await page({ settings: { numCtx: 16384, temperature: 0.2, thinking: "on", excludedFolders: ["A", "B"], digestDay: 4, pastChats: 20, promptsFolder: "Mine" } });
		const before = JSON.stringify(p.plugin.settings);
		expect(control(root, named("set.ctx")).value).toBe("16384");
		expect(control(root, named("set.temp")).value).toBe("0.2");
		expect(control(root, named("set.think")).value).toBe("on");
		expect(control(root, named("set.excluded")).value).toBe("A\nB");
		expect(control(root, named("set.digestDay")).value).toBe("4");
		expect(control(root, named("set.pastChats")).value).toBe("20");
		expect(control(root, named("set.prompts")).value).toBe("Mine");
		await settle();
		expect(JSON.stringify(p.plugin.settings)).toBe(before);
	});

	it.each([
		["set.ctx", "numCtx", ["", "abc", "100", "2047", "262145", "-5"]],
		["set.maxChars", "maxToolResultChars", ["", "abc", "999", "200001"]],
		["set.nightlyTime", "nightlyTime", ["", "soon", "7"]],
		["set.digestTime", "digestTime", ["", "soon", "7"]],
	] as [string, Key, string[]][])("%s keeps the old value for one that cannot work", async (row, key, bad) => {
		const { p, root } = await page();
		const before = p.plugin.settings[key];
		for (const v of bad) {
			change(control(root, named(row)), v);
			await settle(2);
			expect(p.plugin.settings[key], v).toEqual(before);
		}
	});

	it.each([
		["set.url", "ollamaUrl"],
		["set.keepAlive", "keepAlive"],
		["set.conventions", "conventionsNote"],
		["set.inbox", "dailyInboxHeading"],
	] as [string, Key][])("%s left empty goes back to the default", async (row, key) => {
		const { p, root } = await page({ settings: { [key]: "something" } });
		change(control(root, named(row)), "  ");
		await settle(5);
		expect(p.saved[key]).toEqual(DEFAULT_SETTINGS[key]);
	});

	it("switching the server shows that server's rows and hides the other's", async () => {
		const { root } = await page();
		const rows = () => Array.from(root.querySelectorAll(".setting-item-name"), (n) => n.textContent);
		expect(rows()).toContain(named("set.url"));
		expect(rows()).not.toContain(named("set.oaKey"));
		change(control(root, named("set.provider")), "openai");
		await until("the new rows", () => rows().includes(named("set.oaKey")));
		expect(rows()).not.toContain(named("set.url"));
		expect(rows()).not.toContain(named("set.keepAlive"));
		expect(control(root, named("set.oaKey")).type).toBe("password");
	});

	it("on Obsidian 1.13 and later the same rows are handed over as data, and are drawn again by Obsidian", async () => {
		const { root, tab } = await page();
		const items = tab.getSettingDefinitions().flatMap((g: { items: { name: string; visible?: () => boolean }[] }) => g.items.filter((i) => !i.visible || i.visible()).map((i) => i.name));
		const drawn = Array.from(root.querySelectorAll(".setting-item:not(.setting-item-heading) .setting-item-name"), (n) => n.textContent);
		expect(drawn).toEqual(items.filter((n: string) => n !== t("set.h.schedule")));
		versions.api = "1.13.0";
		change(control(root, named("set.semantic")), true);
		await until("Obsidian to be asked", () => tab.updates > 0);
	});

	it("every row and heading has a name of its own and a text in English", async () => {
		const { root } = await page({ settings: { semanticSearch: true } });
		const names = Array.from(root.querySelectorAll(".setting-item-name"), (n) => n.textContent ?? "");
		expect(names.length).toBeGreaterThan(50);
		expect(names.filter((n) => !n || /^set\./.test(n))).toEqual([]);
		expect(names.filter((n, i) => names.indexOf(n) !== i)).toEqual([]);
	});

	it("the model list has the models that can chat, and picking one saves it", async () => {
		const { p, root } = await page({
			server: {
				models: [
					{ name: "test-model", size: 5e9, capabilities: ["completion", "tools"] },
					{ name: "other-model", size: 2e9, capabilities: ["completion", "tools"] },
					{ name: "nomic-embed-text", size: 3e8, capabilities: ["embedding"] },
				],
			},
		});
		const list = control<HTMLSelectElement>(root, named("set.model"), "select");
		await until("the models", () => list.options.length > 1);
		await settle(5);
		expect(Array.from(list.options, (o) => o.value).sort()).toEqual(["other-model", "test-model"]);
		change(list, "other-model");
		await settle(5);
		expect(p.saved.model).toBe("other-model");
	});

	it("'Create / open' makes the conventions note once and opens it", async () => {
		const { p, root } = await page();
		control<HTMLButtonElement>(root, named("set.conventions"), "button").click();
		await until("the note", () => p.app.text("AGENT.md"));
		const first = p.app.text("AGENT.md")!;
		expect(first).toMatch(/^#/);
		p.app.edit("AGENT.md", "mine");
		control<HTMLButtonElement>(root, named("set.conventions"), "button").click();
		await until("it to be opened", () => p.app.opened.length === 2);
		expect(p.app.text("AGENT.md")).toBe("mine");
	});

	it("the test says what is wrong when nothing answers, and what is missing when something does", async () => {
		const { p, root } = await page({ server: { down: true } });
		const test = () => control<HTMLButtonElement>(root, named("set.url"), "button").click();
		test();
		await until("the notice", () => p.notices.some((n) => n.startsWith("Connection failed")));
		p.server.down = false;
		p.plugin.settings.model = "not-there";
		test();
		await until("the notice", () => p.notices.some((n) => n.includes('"not-there" is not available') && n.includes("ollama pull not-there")));
	});

	it("the test measures the model and shows the result; closing it changes nothing", async () => {
		const { p, root } = await page();
		const before = p.plugin.settings.numCtx;
		p.server.replies = [{ content: "one two three" }];
		control<HTMLButtonElement>(root, named("set.url"), "button").click();
		const dialog = await p.dialogWith("Connection and speed test");
		expect(dialog.modalEl.textContent).toContain("Connected to Ollama 0.13.0 (1 models).");
		expect(Notice.shown.find((n) => n.text.startsWith("Measuring"))?.hidden).toBe(true);
		await p.click("Close");
		await settle();
		expect(p.plugin.settings.numCtx).toBe(before);
	});
});
