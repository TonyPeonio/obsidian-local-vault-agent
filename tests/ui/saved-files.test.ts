import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS, folderList } from "../../src/settings";
import { t } from "../../src/i18n";
import { PLUGIN_DIR, change, control, settle, startPlugin, stopPlugin, until, type StartOptions, type Started } from "./app";

/**
 * The files the plugin keeps in its folder. People update from any version, and a file can be cut
 * short by a crash or a sync: each file as older versions wrote it still works, and a broken one
 * costs what was in it, never the plugin. Of the settings, the change history, the changes that wait
 * for a review, the chat and what /garden learned a copy is kept then. When a format changes, add the old form here.
 */

afterEach(stopPlugin);

const NOTE = "Ideas/Plan.md";
const f = (name: string) => `${PLUGIN_DIR}/${name}`;
const EMBED = { models: [{ name: "test-model", capabilities: ["completion", "tools"] }, { name: "nomic-embed-text", capabilities: ["embedding"] }] };

describe("files of older versions", () => {
	it("a chat from before chats had an id and a time is shown, and goes on", async () => {
		const p = await startPlugin({ files: { [f("chat.json")]: JSON.stringify({ messages: [{ role: "user", content: "What is alpha?" }, { role: "assistant", content: "The first letter." }] }) } });
		await p.chat();
		await until("the chat", () => p.bubbles.length === 2);
		expect(p.bubbles).toEqual(["What is alpha?", "The first letter."]);
		p.server.replies = [{ content: "Beta." }];
		await p.ask("And the second?");
		await p.answered();
		expect(p.server.chats[0].messages.some((m: { content: string }) => m.content === "The first letter.")).toBe(true);
	});

	it("a history from before changes had a chat and a summary can still be undone", async () => {
		const p = await startPlugin({ notes: { [NOTE]: "beta\n" }, files: { [f("history.json")]: JSON.stringify([{ id: 7, tool: "edit_note", path: NOTE, before: "alpha\n", after: "beta\n", time: 1_750_000_000_000, turn: 1 }]) } });
		await until("the command", () => p.offers("undo-last-change"));
		p.run("undo-last-change");
		await p.dialogWith(NOTE);
		await p.click("Approve");
		await until("the undo", () => p.app.text(NOTE) === "alpha\n");
	});

	it("changes a job left waiting are still waiting", async () => {
		const p = await startPlugin({ notes: { [NOTE]: "alpha\n" }, files: { [f("pending.json")]: JSON.stringify([{ id: 3, job: "daily", tool: "edit_note", path: NOTE, before: "alpha\n", after: "beta\n", summary: "x", time: 1 }]) } });
		await until("the queue", () => p.plugin.pending.size === 1);
	});

	it("an index in one file (before 0.8.0), and one of another model, are made anew without an error", async () => {
		for (const index of [
			{ version: 1, model: "nomic-embed-text", dims: 2, files: { [NOTE]: { mtime: 1, chunks: [{ heading: "", text: "alpha", vec: [1, 0] }] } } },
			{ version: 1, model: "another", dims: 3, files: {} },
			{ version: 2, model: "another", dims: 3, shards: 32 },
		]) {
			const p = await startPlugin({ notes: { [NOTE]: "alpha\n" }, settings: { semanticSearch: true }, server: EMBED, files: { [f("index.json")]: JSON.stringify(index) } });
			await until("the index", () => p.plugin.index.status().indexedFiles === 1 && !p.plugin.index.status().building);
			expect(p.plugin.index.status().lastError).toBeUndefined();
		}
	});
});

describe("the search index, where it is not used", () => {
	const NOTES = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`N${i}.md`, `Note ${i} is about the gantry and subject${i}.\n`]));
	const embeds = (p: Started) => p.server.requests.filter((r) => r.endsWith("/api/embed")).length;

	/** The same vault opened again somewhere, with the index another start made. `shards` counts the parts that were read. */
	async function openAgain(opts: StartOptions): Promise<{ p: Started; shards: () => number; written: () => string[] }> {
		const first = await startPlugin({ notes: NOTES, settings: { semanticSearch: true }, server: EMBED });
		await until("the index", () => first.plugin.index.whole);
		await first.plugin.index.flush();
		const files = Object.fromEntries(Array.from(first.app.hidden).filter(([k]) => /index/.test(k)));
		const times = first.app.paths().map((x) => [x, first.app.file(x).stat.mtime] as const);
		const p = await startPlugin({ notes: NOTES, server: EMBED, files, ...opts, ready: false });
		for (const [path, at] of times) p.app.file(path).stat.mtime = at;
		let shards = 0;
		const read = p.app.vault.adapter.read;
		p.app.vault.adapter.read = async (path) => (path.includes("index-shards/") && shards++, read(path));
		await p.app.ready();
		await settle();
		return { p, shards: () => shards, written: () => Object.keys(files).filter((k) => p.app.hidden.get(k) !== files[k]) };
	}

	function settingsPage(p: Started): HTMLElement {
		const tab = (p.plugin as unknown as { settingTabs: { containerEl: HTMLElement; display(): void }[] }).settingTabs[0];
		document.body.appendChild(tab.containerEl);
		tab.display();
		return tab.containerEl;
	}

	it("with semantic search off it is not read; switched on, it is, and no note that is in it is embedded again", async () => {
		const { p, shards, written } = await openAgain({ settings: { semanticSearch: false } });
		expect([shards(), embeds(p)]).toEqual([0, 0]);
		// A note changes meanwhile.
		p.app.edit("N3.md", "Now about marmots.\n");
		const root = settingsPage(p);
		change(control(root, t("set.semantic.name")), true);
		await until("the index", () => p.plugin.index.whole);
		expect(shards()).toBeGreaterThan(0);
		expect(p.plugin.index.status()).toMatchObject({ indexedFiles: 30, lastError: undefined });
		// The changed one, and nothing else.
		expect(embeds(p)).toBe(1);
		expect(root.textContent).toContain(t("set.index.name"));
		await p.plugin.index.flush();
		expect(written()).toHaveLength(1);
	});

	it("on a phone it is not read, a question is answered from the words, and scheduled jobs are left to the computer", async () => {
		const { p, shards, written } = await openAgain({ mobile: true, settings: { semanticSearch: true, nightlyDaily: true, nightlyTime: "00:00", jobRuns: { daily: 1 } } });
		const ran: string[] = [];
		const jobs = p.plugin as unknown as { runJob(job: string): Promise<void>; tick(): Promise<void> };
		jobs.runJob = async (job) => void ran.push(job);
		await jobs.tick();
		p.server.replies = [{ content: "It is note seven." }];
		await p.ask("Which note is about subject7?");
		await p.answered();
		expect(JSON.stringify(p.server.chats[0])).toContain("is about the gantry and subject7.");
		p.app.edit("N3.md", "Now about marmots.\n");
		await settle();
		await p.plugin.index.flush();
		expect([shards(), embeds(p), written(), ran]).toEqual([0, 0, [], []]);
		// No command and no list of the settings pretends that there is one.
		p.run("rebuild-index");
		expect(p.notices).toContain(t("notice.index.off"));
		const root = settingsPage(p);
		expect(root.textContent).toContain(t("set.indexHere.phone"));
		expect(root.textContent).toContain(t("set.schedule.phone"));
		expect(root.textContent).not.toContain(t("set.index.rebuild") + t("set.excluded.name"));
		// Switched on there: read, brought up to date, and kept for the next start; the shared settings do not change.
		change(control(root, t("set.indexHere.name")), true);
		await until("the index", () => p.plugin.index.whole);
		expect([embeds(p), p.plugin.index.status().indexedFiles]).toEqual([1, 30]);
		await jobs.tick();
		expect(ran).toEqual(["daily"]);
		expect(JSON.stringify(p.saved)).not.toMatch(/index-?here/i);
		const next = await openAgain({ mobile: true, settings: { semanticSearch: true }, device: p.app.device });
		await until("the index", () => next.p.plugin.index.whole);
		expect(next.shards()).toBeGreaterThan(0);
	});

	it("a computer can do without it too, and its jobs run all the same", async () => {
		const { p, shards } = await openAgain({ settings: { semanticSearch: true } });
		await until("the index", () => p.plugin.index.whole);
		expect(shards()).toBeGreaterThan(0);
		const root = settingsPage(p);
		expect(root.textContent).not.toContain(t("set.schedule.phone"));
		change(control(root, t("set.indexHere.name")), false);
		await settle();
		expect(p.saved.semanticSearch).toBe(true);
		expect((await p.plugin.findPassages("subject7")).kind).toBe("words");
		const without = await openAgain({ settings: { semanticSearch: true, nightlyDaily: true, nightlyTime: "00:00", jobRuns: { daily: Date.now() } }, device: p.app.device });
		expect([without.shards(), embeds(without.p)]).toEqual([0, 0]);
		const ran: string[] = [];
		const jobs = without.p.plugin as unknown as { runJob(job: string): Promise<void>; tick(): Promise<void> };
		jobs.runJob = async (job) => void ran.push(job);
		without.p.plugin.settings.jobRuns = { daily: 1 };
		await jobs.tick();
		expect(ran).toEqual(["daily"]);
	});

	it("held by a sync for a moment it is read again, and not made anew", async () => {
		const first = await openAgain({ settings: { semanticSearch: false } });
		const { p } = first;
		const read = p.app.vault.adapter.read;
		let left = 2;
		p.app.vault.adapter.read = async (path) => (path.includes("index") && left > 0 && left-- ? Promise.reject(new Error("EBUSY: resource busy or locked")) : read(path));
		await p.settingsReplaced({ ...p.saved, semanticSearch: true });
		await until("the index", () => p.plugin.index.whole);
		expect([left, embeds(p), first.written()]).toEqual([0, 0, []]);
	});

	it("the setup checklist says that it is not used here, and does not offer to build it", async () => {
		const { p } = await openAgain({ mobile: true, settings: { semanticSearch: true } });
		p.plugin.openSetup();
		await p.dialogWith(t("setup.index.notHere"));
		expect(p.buttons()).not.toContain(t("setup.buildIndex"));
	});
});

describe("the settings file is replaced by a sync while Obsidian runs", () => {
	const NOTES = { "Private/Diary.md": "the secret gantry\n", "A.md": "the public gantry\n" };

	it("a folder excluded on the other computer is excluded here at once, and stays so on the disk", async () => {
		const p = await startPlugin({ notes: NOTES, settings: { semanticSearch: true, survey: "ask" }, server: EMBED });
		await until("the index", () => p.plugin.index.status().indexedFiles === 2 && !p.plugin.index.status().building);
		const held = p.plugin.settings;
		await p.settingsReplaced({ ...p.saved, excludedFolders: ["Private"], temperature: 0.1, extraSystemPrompt: "Be short." });
		// The settings page holds on to the object it was drawn from.
		expect(p.plugin.settings).toBe(held);
		await until("the index", () => p.plugin.index.status().indexedFiles === 1);
		p.server.replies = [{ content: "The public one." }];
		await p.ask("What is said about the gantry?");
		await p.answered();
		expect(p.server.chats[0].options.temperature).toBe(0.1);
		expect(JSON.stringify(p.server.chats)).toContain("Be short.");
		expect(JSON.stringify(p.server.chats)).not.toMatch(/secret|Private/);
		// Counting the answer has saved the settings.
		await until("the save", () => p.saved.answeredTurns === 1);
		expect(p.saved).toMatchObject({ excludedFolders: ["Private"], temperature: 0.1 });
	});

	it("a job that ran here is not forgotten because the other computer had not heard of it, and one that ran there counts here", async () => {
		const p = await startPlugin({ notes: NOTES, settings: { jobRuns: { daily: 2000, digest: 1000 } } });
		await p.settingsReplaced({ ...p.saved, jobRuns: { daily: 1000, digest: 3000 } });
		expect(p.plugin.settings.jobRuns).toEqual({ daily: 2000, digest: 3000 });
		await p.settingsReplaced({ ...p.saved, jobRuns: {} });
		expect(p.plugin.settings.jobRuns).toEqual({ daily: 2000, digest: 3000 });
	});

	it("a file that is half written, empty or no settings at all changes nothing", async () => {
		const p = await startPlugin({ notes: NOTES, settings: { excludedFolders: ["Private"], temperature: 0.3 } });
		for (const text of ['{"model":"x","excluded', "", "null", "7", '"a"']) {
			await p.settingsReplaced(text);
			expect(p.plugin.settings, text).toMatchObject({ model: "test-model", excludedFolders: ["Private"], temperature: 0.3 });
		}
	});

	it.each([1, 8])("a file the sync still holds (%d times not to be read) is read as soon as it lets go, and nothing is written over it before", async (held) => {
		const p = await startPlugin({ notes: NOTES, settings: { temperature: 0.3, survey: "ask" } });
		const theirs = { ...p.saved, excludedFolders: ["Private"], temperature: 0.1 };
		const read = p.settingsReplaced(theirs, held);
		// An answer is counted and a setting changed while nothing can be read.
		p.plugin.settings.answeredTurns = 5;
		await p.plugin.saveSettings();
		if (held > 1) expect(p.saved).toEqual(theirs);
		await read;
		expect(p.plugin.settings).toMatchObject({ excludedFolders: ["Private"], temperature: 0.1, answeredTurns: 5 });
		expect(p.saved).toMatchObject({ excludedFolders: ["Private"], temperature: 0.1, answeredTurns: 5 });
		p.server.replies = [{ content: "The public one." }];
		await p.ask("What is said about the gantry?");
		await p.answered();
		expect(JSON.stringify(p.server.chats)).not.toMatch(/secret|Private/);
	});

	it("a job that ran while the file was held is in the file too, or it would run again after a restart", async () => {
		const p = await startPlugin({ notes: NOTES, settings: { jobRuns: { daily: 1000 }, temperature: 0.3 } });
		const read = p.settingsReplaced({ ...p.saved, temperature: 0.1, jobRuns: { daily: 1000, digest: 3000 } }, 8);
		// As at the end of a job.
		p.plugin.settings.jobRuns.daily = 2000;
		await p.plugin.saveSettings();
		await read;
		expect(p.plugin.settings.jobRuns).toEqual({ daily: 2000, digest: 3000 });
		expect(p.saved).toMatchObject({ temperature: 0.1, jobRuns: { daily: 2000, digest: 3000 } });
	});

	it("when saving what changed here fails, the folders excluded by the sync still hold, and the next change is saved", async () => {
		const p = await startPlugin({ notes: NOTES, settings: { semanticSearch: true }, server: EMBED });
		await until("the vault is indexed", () => p.plugin.index.status().indexedFiles > 0 && p.plugin.index.status().pending === 0);
		const scope = vi.spyOn(p.plugin.index, "scopeChanged");
		const save = vi.spyOn(p.plugin, "saveData").mockRejectedValueOnce(new Error("EBUSY"));
		const read = p.settingsReplaced({ ...p.saved, excludedFolders: ["Private"] }, 4);
		p.plugin.settings.answeredTurns = 5;
		await p.plugin.saveSettings();
		await read;
		expect(save).toHaveBeenCalled();
		expect(scope).toHaveBeenCalled();
		p.plugin.settings.answeredTurns = 6;
		await p.plugin.saveSettings();
		expect(p.saved).toMatchObject({ excludedFolders: ["Private"], answeredTurns: 6 });
	});

	it("one that is replaced once more while it is held is read once more", async () => {
		const p = await startPlugin({ notes: NOTES, settings: { temperature: 0.3 } });
		const first = p.settingsReplaced({ ...p.saved, temperature: 0.1 }, 8);
		const second = p.settingsReplaced({ ...p.saved, temperature: 0.2, excludedFolders: ["Private"] });
		await Promise.all([first, second]);
		expect(p.plugin.settings).toMatchObject({ temperature: 0.2, excludedFolders: ["Private"] });
	});

	it("what was to be saved while a broken file was looked at is saved after it", async () => {
		const p = await startPlugin({ notes: NOTES, settings: { temperature: 0.3 } });
		const read = p.settingsReplaced('{"model":"x","excluded', 1);
		p.plugin.settings.temperature = 0.4;
		await p.plugin.saveSettings();
		await read;
		expect(p.saved).toMatchObject({ temperature: 0.4, model: "test-model" });
	});

	it("excluded folders that say no folder at all are said, as at the start", async () => {
		const p = await startPlugin({ notes: NOTES });
		await p.settingsReplaced({ ...p.saved, excludedFolders: { Private: true } });
		expect(p.notices).toContain(t("notice.excludedUnreadable", { folders: DEFAULT_SETTINGS.excludedFolders.join(", ") }));
	});

	it("the search by meaning switched on, off, or given another model there does the same here", async () => {
		const p = await startPlugin({ notes: NOTES, server: { models: [...EMBED.models, { name: "bge-m3", capabilities: ["embedding"] }] } });
		const asked = () => p.server.requests.filter((r) => r.endsWith("/api/embed")).length;
		await p.settingsReplaced({ ...p.saved, semanticSearch: true });
		await until("the index", () => p.plugin.index.whole);
		expect(asked()).toBe(2);
		await p.settingsReplaced({ ...p.saved, temperature: 0.2 });
		await settle();
		expect(asked()).toBe(2);
		await p.settingsReplaced({ ...p.saved, embeddingModel: "bge-m3" });
		// (One word to see that it embeds, then both notes.)
		await until("the new index", () => asked() === 5 && p.plugin.index.whole);
		await p.settingsReplaced({ ...p.saved, semanticSearch: false });
		expect(p.plugin.index.whole).toBe(false);
	});
});

describe("the settings file is held by another program when Obsidian starts", () => {
	it("for long: nothing starts and nothing is written until it can be read, and then the settings count", async () => {
		const mine = { settingsVersion: 4, model: "test-model", setupShown: true, survey: "done", semanticSearch: true, excludedFolders: ["Private"], temperature: 0.3 };
		// Obsidian's own reading, five of the plugin's, and the same once more.
		const p = await startPlugin({ notes: { "Private/Diary.md": "the secret gantry\n", "A.md": "the public gantry\n" }, server: EMBED, data: mine, held: 14 });
		const held = t("notice.settingsHeld", { file: f("data.json") });
		expect(p.notices).toEqual([held]);
		expect([p.commands.size, [...p.app.hidden.keys()]]).toEqual([0, [f("data.json")]]);
		// The sync tells of the file before it lets go of it.
		await p.plugin.onExternalSettingsChange();
		await until("the start", () => p.commands.size > 5);
		expect(p.saved).toEqual(mine);
		expect(p.plugin.settings).toMatchObject({ excludedFolders: ["Private"], temperature: 0.3 });
		await until("the index", () => p.plugin.index.status().indexedFiles > 0 && !p.plugin.index.status().building);
		expect(p.plugin.index.status().indexedFiles).toBe(1);
		p.server.replies = [{ content: "The public one." }];
		await p.ask("What is said about the gantry?");
		await p.answered();
		expect(JSON.stringify(p.server.chats)).not.toMatch(/secret|Private/);
		expect(p.app.hidden.has(f("data-unreadable.json"))).toBe(false);
	});

	it.each([3, 7])("and switched off while it waits (%d times not to be read), it never starts", async (held) => {
		const p = await startPlugin({ settings: {}, held, offAfter: 100, ready: false });
		await settle(1100);
		expect([p.commands.size, [...p.app.hidden.keys()]]).toEqual([0, [f("data.json")]]);
	});

	it.each([1, 3])("a good file that could not be read %d times is read again: a private folder stays private", async (held) => {
		const p = await startPlugin({ notes: { "Private/Diary.md": "the secret gantry\n", "A.md": "the public gantry\n" }, settings: { excludedFolders: ["Private"], temperature: 0.3 }, held });
		expect(p.plugin.settings).toMatchObject({ model: "test-model", excludedFolders: ["Private"], temperature: 0.3 });
		// Nothing was lost, so nothing is said and no copy is made.
		expect(p.notices.join()).not.toContain("could not be read");
		expect(p.app.hidden.has(f("data-unreadable.json"))).toBe(false);
		p.server.replies = [{ content: "The public one." }];
		await p.ask("What is said about the gantry?");
		await p.answered();
		expect(JSON.stringify(p.server.chats)).not.toMatch(/secret|Private/);
		await until("the save", () => p.saved.excludedFolders.includes("Private"));
	});
});

describe("a file that is broken", () => {
	const FILES = ["chat.json", "draft.txt", "history.json", "pending.json", "gists.json", "garden-memory.json", "image-cache.json", "index.json", "chats/index.json"];
	const BROKEN = ["", "{", "null", "[]", "{}", "[null]", "7", '"x"', '{"version":1}', '{"version":2,"shards":32}', '{"messages":[null]}', '{"messages":[{}]}', '{"files":null,"version":1,"model":"nomic-embed-text"}', '{"entries":null}'];

	it.each(FILES)("%s: the plugin starts, answers, and undoes", async (file) => {
		for (const text of BROKEN) {
			const p = await startPlugin({ notes: { [NOTE]: "alpha\n" }, settings: { gists: file === "gists.json", semanticSearch: file === "index.json" }, server: EMBED, files: { [f(file)]: text } });
			await p.chat();
			await settle(10);
			p.server.replies = [{ content: "Alpha." }, { content: "Alpha." }];
			await p.ask("Hello?");
			await p.answered();
			expect(p.bubbles.at(-1), `${file} with ${text}`).toBe("Alpha.");
			p.run("change-history");
			await until("the history", () => p.dialog);
			p.dialog!.close();
			await stopPlugin();
		}
	});

	it("settings with values of the wrong kind: the plugin starts, and those are the defaults, but for a folder's name", async () => {
		const wrong: unknown[] = [null, 7, "x", [], {}, [null], true];
		for (const value of wrong) {
			// The model and the switches that would ask for something else first are left as they are.
			const keep = ["model", "setupShown", "settingsVersion", "survey"];
			const data = { model: "test-model", setupShown: true, survey: "done", ...Object.fromEntries(Object.entries(DEFAULT_SETTINGS).filter(([k, v]) => !keep.includes(k) && v !== null && (typeof v !== typeof value || Array.isArray(v) !== Array.isArray(value))).map(([k]) => [k, value])) };
			const p = await startPlugin({ notes: { [NOTE]: "alpha\n" }, data });
			p.server.replies = [{ content: "Alpha." }];
			await p.ask("Hello?");
			await p.answered();
			expect(p.bubbles.at(-1), JSON.stringify(value)).toBe("Alpha.");
			// (No choice of citations at all is an install from before there was one: it keeps the block ids it had.)
			for (const k of Object.keys(data).filter((x) => !keep.includes(x) && x !== "citations")) expect(p.plugin.settings[k as "model"], k).toEqual((/Folders$/.test(k) ? folderList(value) : null) ?? DEFAULT_SETTINGS[k as "model"]);
			await stopPlugin();
		}
	});

	it.each([{ as: "Private" }, { as: ["Private", null] }, { as: [["Private"], 7] }])("excluded folders written $as keep the folder from the index and the model", async ({ as: excludedFolders }) => {
		const p = await startPlugin({ notes: { "Private/Diary.md": "the secret gantry\n", "A.md": "the public gantry\n" }, server: EMBED, data: { settingsVersion: 4, model: "test-model", setupShown: true, survey: "done", semanticSearch: true, excludedFolders } });
		await until("the index", () => p.plugin.index.status().indexedFiles > 0 && !p.plugin.index.status().building);
		expect(p.plugin.index.status().indexedFiles).toBe(1);
		p.server.replies = [{ content: "The public one." }];
		await p.ask("What is said about the gantry?");
		await p.answered();
		expect(p.server.chats).toHaveLength(1);
		expect(JSON.stringify(p.server.chats)).not.toMatch(/secret|Private/);
		expect(p.notices.join()).not.toContain("could not be read");
	});

	it("settings that are no JSON: the plugin starts, says which folders are excluded now, and keeps a copy", async () => {
		const text = '{"excludedFolders":["Private"],"model":"te';
		const p = await startPlugin({ notes: { [NOTE]: "alpha\n" }, data: text });
		expect(p.notices).toContain(t("notice.settingsUnreadable", { file: f("data-unreadable.json"), folders: DEFAULT_SETTINGS.excludedFolders.join(", ") }));
		expect(p.app.hidden.get(f("data-unreadable.json"))).toBe(text);
		expect(p.plugin.settings).toMatchObject({ model: DEFAULT_SETTINGS.model });
		await stopPlugin();
		// A second time an earlier copy is not written over: it may be the only good one.
		const again = await startPlugin({ data: "{", files: { [f("data-unreadable.json")]: text } });
		expect([again.app.hidden.get(f("data-unreadable.json")), again.app.hidden.get(f("data-unreadable-2.json"))]).toEqual([text, "{"]);
		expect(again.notices).toContain(t("notice.settingsUnreadable", { file: f("data-unreadable-2.json"), folders: DEFAULT_SETTINGS.excludedFolders.join(", ") }));
		await stopPlugin();
		const same = await startPlugin({ data: text, files: { [f("data-unreadable.json")]: text } });
		expect(same.app.hidden.has(f("data-unreadable-2.json"))).toBe(false);
		await stopPlugin();
		// A new install has nothing to say, and no copy to keep.
		const fresh = await startPlugin({ data: null });
		expect(fresh.notices.join()).not.toContain("could not be read");
		expect(fresh.app.hidden.has(f("data-unreadable.json"))).toBe(false);
	});

	it.each([
		{ file: "history.json", said: "notice.historyUnreadable" as const, change: (p: Started): unknown => p.plugin.undo.push({ tool: "edit_note", path: NOTE, before: "", after: "alpha\n", time: 1, turn: 0 }) },
		{ file: "pending.json", said: "notice.pendingUnreadable" as const, change: (p: Started): unknown => p.plugin.pending.add("daily", [{ tool: "edit_note", path: NOTE, before: "alpha\n", after: "beta\n" }]) },
	])("$file that is no list is copied aside, once, before it is written over, and that is said", async ({ file, said, change }) => {
		const [path, copy, second] = [f(file), f(file.replace(".", "-unreadable.")), f(file.replace(".", "-unreadable-2."))];
		const cut = '[{"id":1,"path":"Ideas/Plan.md","before":"what I wrote';
		const p = await startPlugin({ notes: { [NOTE]: "alpha\n" }, files: { [path]: cut } });
		expect(p.notices).toEqual([t(said, { file: copy })]);
		expect([p.app.hidden.get(path), p.app.hidden.get(copy)]).toEqual([cut, cut]);
		change(p);
		await until("the new list", () => p.app.hidden.get(path) !== cut);
		expect(p.stored(file)).toHaveLength(1);
		expect([p.app.hidden.get(copy), p.app.hidden.has(second)]).toEqual([cut, false]);
		// The next start has a list to read, and nothing to say.
		const next = await startPlugin({ notes: { [NOTE]: "alpha\n" }, files: Object.fromEntries(p.app.hidden) });
		expect(next.notices.filter((n) => /could not be read/.test(n))).toEqual([]);
		expect(file === "history.json" ? next.plugin.undo.size : next.plugin.pending.size).toBe(1);
		// Started twice with the same broken file: one copy, said once. With another one: the first copy stays.
		const same = await startPlugin({ files: { [path]: cut, [copy]: cut } });
		expect([same.notices, same.app.hidden.has(second)]).toEqual([[], false]);
		const other = await startPlugin({ files: { [path]: "{", [copy]: cut } });
		expect([other.notices, other.app.hidden.get(copy), other.app.hidden.get(second)]).toEqual([[t(said, { file: second })], cut, "{"]);
	});

	it.each([
		{ file: "chat.json", said: "notice.chatUnreadable" as const, change: async (p: Started) => {
			p.server.replies = [{ content: "The first letter." }];
			await p.ask("What is alpha?");
			await p.answered();
		} },
		{ file: "garden-memory.json", said: "notice.gardenUnreadable" as const, change: (p: Started) => p.plugin.forgetGardenLearning() },
	])("$file too", async ({ file, said, change }) => {
		const [path, copy] = [f(file), f(file.replace(".", "-unreadable."))];
		const cut = '{"messages":[{"role":"user","content":"what I asked';
		const p = await startPlugin({ notes: { [NOTE]: "alpha\n" }, settings: { preSearch: false }, files: { [path]: cut } });
		await p.chat();
		await until("the copy", () => p.app.hidden.get(copy) === cut);
		expect([p.notices, p.app.hidden.get(path)]).toEqual([[t(said, { file: copy })], cut]);
		await change(p);
		await until("the new file", () => p.app.hidden.get(path) !== cut);
		expect([p.app.hidden.get(copy), Array.isArray(p.stored(file))]).toEqual([cut, false]);
		const next = await startPlugin({ files: Object.fromEntries(p.app.hidden) });
		await next.chat();
		await settle();
		expect(next.notices.filter((n) => /could not be read/.test(n))).toEqual([]);
	});

	it("a list that is missing, empty or nothing but zeros after a power cut has nothing to copy, and nothing is said", async () => {
		for (const text of [undefined, "", " \n", "\0\0\0\0", "[]"]) {
			const p = await startPlugin({ files: text === undefined ? {} : { [f("history.json")]: text, [f("pending.json")]: text } });
			expect([p.notices, [...p.app.hidden.keys()].filter((k) => k.includes("unreadable"))]).toEqual([[], []]);
		}
	});

	it("excluded folders that say no folder at all are not passed over in silence", async () => {
		const p = await startPlugin({ data: { settingsVersion: 4, model: "test-model", setupShown: true, survey: "done", excludedFolders: { Private: true } } });
		expect(p.notices).toContain(t("notice.excludedUnreadable", { folders: DEFAULT_SETTINGS.excludedFolders.join(", ") }));
		await stopPlugin();
		// A new install, and one from before the setting, are told nothing.
		for (const data of [null, { model: "test-model", setupShown: true, survey: "done" }]) expect((await startPlugin({ data })).notices.join()).not.toContain("could not be read");
	});
});
