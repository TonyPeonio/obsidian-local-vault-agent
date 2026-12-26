import { afterEach, describe, expect, it } from "vitest";
import { t } from "../../src/i18n";
import { change, control, lectureCompanion, settle, startPlugin, stopPlugin, until, type StartOptions, type Started } from "./app";
import { Notice } from "./obsidian";

/** The buttons of the settings page, which do something at once (its fields are in settings-page.test.ts). */

afterEach(stopPlugin);

const EMBED = { models: [{ name: "test-model", capabilities: ["completion", "tools"] }, { name: "nomic-embed-text", capabilities: ["embedding"] }] };

async function page(opts: StartOptions = {}): Promise<{ p: Started; root: HTMLElement; press(label: string): void }> {
	const p = await startPlugin(opts);
	const tab = (p.plugin as unknown as { settingTabs: { containerEl: HTMLElement; display(): void }[] }).settingTabs[0];
	document.body.appendChild(tab.containerEl);
	tab.display();
	return {
		p,
		root: tab.containerEl,
		press: (label) => {
			const b = Array.from(tab.containerEl.querySelectorAll("button")).find((x) => x.textContent?.trim() === label);
			if (!b) throw new Error(`no button "${label}"`);
			b.click();
		},
	};
}

describe("the buttons of the settings page", () => {
	it("Lecture Companion's server and model are taken over, and shown before that", async () => {
		const p = await startPlugin();
		p.app.plugins.plugins["lecture-companion"] = { api: lectureCompanion().api };
		const tab = (p.plugin as unknown as { settingTabs: { containerEl: HTMLElement; display(): void }[] }).settingTabs[0];
		tab.display();
		expect(tab.containerEl.textContent).toContain("lc-model");
		Array.from(tab.containerEl.querySelectorAll("button")).find((b) => b.textContent === t("set.lc.name"))!.click();
		await until("the setting", () => p.saved.model === "lc-model" && p.saved.ollamaUrl === "http://lc:11434");
	});

	it("'Check' says which model reads pictures, or that there is none", async () => {
		const without = await page();
		without.press(t("set.vision.check"));
		await until("the notice", () => without.p.notices.some((n) => n.startsWith("No vision model")));
		await stopPlugin();
		const withOne = await page({ server: { models: [{ name: "test-model", capabilities: ["completion", "tools", "vision"] }] } });
		withOne.press(t("set.vision.check"));
		await until("the notice", () => withOne.p.notices.includes("Images will be read with test-model."));
	});

	it("the index is updated and rebuilt from there, and the row says how far it is", async () => {
		const { p, root, press } = await page({ notes: { "A.md": "alpha gantry\n", "B.md": "beta motor\n" }, settings: { semanticSearch: true }, server: EMBED });
		await until("the index", () => p.plugin.index.status().indexedFiles === 2 && !p.plugin.index.status().building);
		const asked = () => p.server.requests.filter((r) => r.includes("/api/embed")).length;
		const before = asked();
		press(t("set.index.update"));
		await until("the row", () => root.textContent!.includes(t("set.index.ready", { notes: 2, chunks: 2 })));
		expect(asked()).toBe(before);
		press(t("set.index.rebuild"));
		await until("it to be read again", () => asked() > before && !p.plugin.index.status().building);
		expect(p.plugin.index.status().indexedFiles).toBe(2);
	});

	it("a rebuild while the server is away says so and leaves the index as it is", async () => {
		const { p, root, press } = await page({ notes: { "A.md": "alpha gantry\n", "B.md": "beta motor\n" }, settings: { semanticSearch: true }, server: EMBED });
		await until("the index", () => p.plugin.index.status().indexedFiles === 2 && !p.plugin.index.status().building);
		await p.plugin.index.flush();
		const files = () => JSON.stringify(Array.from(p.app.hidden).filter(([path]) => path.includes("/index")));
		const before = files();
		p.server.down = true;
		press(t("set.index.rebuild"));
		await until("the row", () => root.textContent!.includes("Error: Cannot reach"));
		p.run("rebuild-index");
		await until("the notice", () => p.notices.some((n) => n.startsWith("Index error: Cannot reach")));
		await p.plugin.index.flush();
		expect([p.plugin.index.status().indexedFiles, files() === before]).toEqual([2, true]);
		p.server.down = false;
		expect((await p.plugin.findPassages("gantry")).kind).toBe("meaning");
	});

	it("notes that cannot be read are named there, and the others are searched by meaning", async () => {
		const p = await startPlugin({ notes: Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`N${i}.md`, `text ${i} gantry\n`])), settings: { semanticSearch: true }, server: EMBED, ready: false });
		const { read } = p.app.vault;
		let held = true;
		p.app.vault.read = p.app.vault.cachedRead = async (file) => (held && file.path === "N7.md" ? Promise.reject(new Error("EBUSY: resource busy or locked, open 'C:\\N7.md'")) : read(file));
		await p.app.ready();
		await until("the index", () => p.plugin.index.whole);
		expect((await p.plugin.findPassages("gantry")).kind).toBe("meaning");
		const tab = (p.plugin as unknown as { settingTabs: { containerEl: HTMLElement; display(): void }[] }).settingTabs[0];
		document.body.appendChild(tab.containerEl);
		tab.display();
		expect(tab.containerEl.textContent).toContain(`${t("set.index.ready", { notes: 29, chunks: 29 })}. ${t("set.index.leftOut", { notes: "N7.md (EBUSY: resource busy or locked)" })}`);
		p.run("rebuild-index");
		await until("the notice", () => p.notices.includes(`Indexed 29 notes. ${t("index.leftOut", { n: 1 })}`));
		held = false;
		Array.from(tab.containerEl.querySelectorAll("button")).find((b) => b.textContent === t("set.index.update"))!.click();
		await until("the row", () => tab.containerEl.textContent!.includes(t("set.index.ready", { notes: 30, chunks: 30 })));
		expect(tab.containerEl.textContent).not.toContain("N7.md");
	});

	it("the gists are written again from there", async () => {
		const { p, press } = await page({ notes: { "A.md": "The gantry moves pieces with an electromagnet and sometimes drags neighbours along with them.\n" }, settings: { gists: true } });
		// The first pass, at the start, has to be over: it found no answer here.
		await until("the first pass", () => p.plugin.gists.status().lastError && !p.plugin.gists.status().building);
		p.server.replies = Array.from({ length: 4 }, () => ({ content: "About the gantry." }));
		press(t("set.gists.rebuild"));
		await until("the gist", () => p.plugin.gists.get("A.md") === "About the gantry.");
	});

	const LONG = "The gantry moves pieces with an electromagnet and sometimes drags neighbours along with them.\n";
	const many = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`N${i}.md`, `${i} ${LONG}`]));

	it("switching the gists off ends the pass that writes them", async () => {
		const p = await startPlugin({ notes: many(6), settings: { gists: true }, ready: false });
		let go = () => {};
		p.server.replies = Array.from({ length: 6 }, (_, i) => ({ content: "About the gantry.", ...(i === 1 ? { wait: new Promise<void>((r) => (go = r)) } : {}) }));
		void p.app.ready();
		await until("the second gist to be asked for", () => p.server.chats.length === 2);
		const tab = (p.plugin as any).settingTabs[0];
		document.body.appendChild(tab.containerEl);
		tab.display();
		change(control(tab.containerEl, t("set.gists.name"), "input"), false);
		await until("the setting", () => p.saved.gists === false);
		go();
		await until("the end", () => !p.plugin.gists.status().building);
		await settle();
		expect(p.server.chats).toHaveLength(2);
	});

	it("'Forget' asks nothing of the model and says that it is done", async () => {
		const { p, press } = await page();
		const shown = Notice.shown.length;
		press(t("set.gardenLearning.forget"));
		await until("the notice", () => Notice.shown.length > shown);
		expect(p.server.chats).toEqual([]);
	});
});
