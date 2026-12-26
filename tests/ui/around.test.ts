import { afterEach, describe, expect, it, vi } from "vitest";
import { t } from "../../src/i18n";
import { log } from "../../src/log";
import { localDate } from "../../src/note-lines";
import { NEAR_VIEW_TYPE } from "../../src/near-view";
import { MANIFEST, PLUGIN_DIR, settle, startPlugin, stopPlugin, until, type StartOptions, type Started } from "./app";
import { Menu, Notice, Platform, versions, type MenuItem } from "./obsidian";

/** What surrounds the chat: right-click menus, the interface for other plugins, the checklist's actions, quizzes, the report's buttons, the status bar. */

afterEach(async () => {
	vi.restoreAllMocks();
	Platform.isMobile = false;
	await stopPlugin();
});

const NOTE = "Ideas/Plan.md";
const EMBED = { models: [{ name: "test-model", capabilities: ["completion", "tools"] }, { name: "nomic-embed-text", capabilities: ["embedding"] }] };

describe("the right-click menus", () => {
	const menuFor = (p: Started, event: string, ...args: unknown[]): MenuItem[] => {
		const menu = new Menu();
		p.app.workspace.trigger(event, menu, ...args);
		return menu.items.flatMap((i) => i.submenu?.items ?? [i]);
	};
	const start = () => startPlugin({ notes: { [NOTE]: "alpha beta\n", "Open.md": "x\n", "Private/Diary.md": "my secret words\n" }, settings: { excludedFolders: ["Private"] } });

	it("act on the note that was clicked, not on the open one", async () => {
		const p = await start();
		p.app.open("Open.md");
		const items = menuFor(p, "file-menu", p.app.file(NOTE));
		expect(items.map((i) => i.title)).toEqual([t("menu.ask"), t("menu.check"), t("menu.summarize")]);
		items[0].click();
		await until("the link", () => p.input?.value.includes("[[Ideas/Plan"));
		items[1].click();
		await until("the check", () => p.bubbles.some((b) => b.includes("Plan")));
		p.server.replies = [{ content: "Short." }];
		items[2].click();
		await until("the summary", () => p.bubbles.includes("Short."));
		expect(JSON.stringify(p.server.chats[0].messages)).toContain("Ideas/Plan");
	});

	it("check a folder, and act on the selection of an editor", async () => {
		const p = await start();
		const [folder] = menuFor(p, "file-menu", p.app.vault.getFolderByPath("Ideas"));
		folder.click();
		await until("the report", () => p.bubbles.length >= 2);
		const view = p.app.open(NOTE, "beta");
		const [ask, edit] = menuFor(p, "editor-menu", view.editor, view);
		ask.click();
		await until("the quote", () => p.input.value.includes("beta"));
		edit.click();
		await until("the dialog", () => p.dialog);
		expect(p.server.chats).toEqual([]);
	});

	it("do nothing with a note of an excluded folder but say so", async () => {
		const p = await start();
		for (const item of menuFor(p, "file-menu", p.app.file("Private/Diary.md"))) item.click();
		await settle();
		expect(p.notices.filter((n) => n === t("notice.excludedNote"))).toHaveLength(3);
		expect(p.server.chats).toEqual([]);
		expect(p.bubbles.join()).not.toContain("secret");
	});

	it("add nothing on other files", async () => {
		const p = await startPlugin({ notes: { "a.png": new ArrayBuffer(4) } });
		expect(menuFor(p, "file-menu", p.app.file("a.png"))).toEqual([]);
	});
});

describe("the interface for other plugins (docs/api.md)", () => {
	it("has version 1 and these functions", async () => {
		const p = await startPlugin();
		expect(Object.keys(p.plugin.api).sort()).toEqual(["activity", "ollama", "onActivity", "openChatAbout", "searchPassages", "version"]);
	});

	it("searches without the chat model, and never in excluded folders", async () => {
		const p = await startPlugin({ notes: { [NOTE]: "The stepper motor stalls.\n", "Private/Diary.md": "stepper motor secret\n" }, settings: { excludedFolders: ["Private"] } });
		const hits = await p.plugin.api.searchPassages!("stepper motor", { limit: 5 });
		expect(hits.map((h) => h.path)).toEqual([NOTE]);
		expect(p.server.chats).toEqual([]);
	});

	it("says when the model is in use, and tells who listens", async () => {
		const p = await startPlugin();
		const seen: unknown[] = [];
		const off = p.plugin.api.onActivity!(() => seen.push(p.plugin.api.activity!()));
		const idle = p.plugin.api.activity!();
		p.server.replies = [{ content: "Hi." }];
		await p.ask("Hello?");
		await p.answered();
		expect(seen.length).toBeGreaterThanOrEqual(2);
		expect(seen[0]).not.toEqual(idle);
		expect(p.plugin.api.activity!()).toEqual(idle);
		off();
	});

	it("opens the chat about a note; not about an excluded one", async () => {
		const p = await startPlugin({ notes: { [NOTE]: "x\n", "Private/Diary.md": "x\n" }, settings: { excludedFolders: ["Private"] } });
		await p.plugin.api.openChatAbout("Private/Diary.md");
		expect(p.input?.value ?? "").toBe("");
		await p.plugin.api.openChatAbout(NOTE);
		expect(p.input.value).toContain("[[Ideas/Plan");
	});
});

describe("the setup checklist, with its actions", () => {
	const open = async (opts: StartOptions = {}) => {
		const p = await startPlugin({ notes: { [NOTE]: "alpha\n" }, ...opts });
		p.run("setup-checklist");
		await p.dialogWith(t("setup.title"));
		return p;
	};

	it("one press gets the missing models, and uses them", async () => {
		const p = await open({ server: { models: [] }, settings: { model: "qwen3.5:9b", semanticSearch: true } });
		const all = await until("the button", () => Array.from(p.dialog!.modalEl.querySelectorAll<HTMLButtonElement>("button.mod-cta")).find((b) => !b.disabled));
		all.click();
		await until("the models", () => p.server.models.length === 2, 6000);
		await until("the setting", () => p.server.models.some((m) => m.name === p.saved.model));
		expect(p.server.requests.filter((r) => r.includes("/api/pull"))).toHaveLength(2);
	});

	it("a download that ends after it was closed is told in a notice that stays, with the way back", async () => {
		const p = await open({ server: { models: [] }, settings: { model: "qwen3.5:9b" } });
		(await until("the button", () => Array.from(p.dialog!.modalEl.querySelectorAll<HTMLButtonElement>(".lva-setup-step button")).find((b) => b.textContent?.startsWith("Download")))).click();
		p.dialog!.close();
		const notice = await until("the notice", () => Notice.shown.find((n) => n.text.includes("is downloaded and ready")));
		expect(notice.duration).toBe(0);
		notice.el.querySelector("a")!.click();
		await p.dialogWith(t("setup.title"));
	});

	describe("the chat behind it shows the model that is used from then on", () => {
		const picker = (p: Started) => p.panel.querySelector<HTMLSelectElement>(".lva-model-select")!;
		const picked = (p: Started) => picker(p).selectedOptions[0]?.textContent ?? "";

		it("after 'Set everything up', on the first opening", async () => {
			const p = await startPlugin({ notes: { [NOTE]: "alpha\n" }, server: { models: [] }, settings: { model: "qwen3.5:9b", semanticSearch: true, setupShown: false } });
			await p.chat();
			await until("the first look", () => picked(p).includes("not installed"));
			const all = await until("the button", () => p.dialog?.modalEl.querySelector<HTMLButtonElement>(".lva-setup-all button"));
			all.click();
			await p.dialogWith(t("setup.done"));
			await until("the model", () => picker(p).value === "qwen3.5:4b");
			expect(picked(p)).not.toContain("not installed");
		});

		it("when the download was of the very model that was set", async () => {
			const p = await startPlugin({ server: { models: [] }, settings: { model: "qwen3.5:9b" } });
			await p.chat();
			await until("the first look", () => picked(p).includes("not installed"));
			await p.plugin.setupRun.run([{ kind: "pull", model: "qwen3.5:9b", role: "chat" }]);
			await until("the model", () => picker(p).value === "qwen3.5:9b" && !picked(p).includes("not installed"));
		});

		it("after another server is used, and when the server is started only now", async () => {
			const p = await startPlugin({ settings: { model: "gone" } });
			p.server.down = true;
			await p.chat();
			await until("the picker without a server", () => picked(p) === "gone");
			p.run("setup-checklist");
			await p.dialogWith(t("setup.noModel"));
			p.server.down = false;
			await p.click(t("setup.recheck"));
			await until("the list", () => Array.from(picker(p).options).some((o) => o.value === "test-model"));
			p.dialog!.close();
			p.server.models = [{ name: "lm-model" }];
			await p.plugin.useServer({ provider: "openai", name: "LM Studio", url: "http://localhost:1234/v1", models: ["lm-model"] } as never);
			await until("its model", () => picker(p).value === "lm-model" && !picked(p).includes("not installed"));
		});

		it("after it was changed in the settings, once they are closed, or by a sync", async () => {
			const p = await startPlugin({ server: { models: [{ name: "test-model", capabilities: ["completion", "tools"] }, { name: "other", capabilities: ["completion", "tools"] }] } });
			await p.chat();
			await until("the picker", () => picker(p).options.length === 2);
			p.plugin.settings.model = "other";
			(p.plugin as unknown as { settingTabs: { hide(): void }[] }).settingTabs[0].hide();
			await until("the other", () => picker(p).value === "other");
			await p.settingsReplaced({ ...p.saved, model: "test-model" });
			await until("the synced one", () => picker(p).value === "test-model");
		});
	});

	it("a download goes on when it is closed: the chat shows how far it is, says so to whoever asks meanwhile, and asks for no second one", async () => {
		const p = await startPlugin({ notes: { [NOTE]: "alpha\n" }, server: { models: [] }, settings: { model: "qwen3.5:9b" } });
		let go: () => void = () => undefined;
		p.server.pulling = new Promise<void>((r) => (go = r));
		await p.chat();
		p.run("setup-checklist");
		await p.dialogWith(t("setup.title"));
		(await until("the button", () => Array.from(p.dialog!.modalEl.querySelectorAll<HTMLButtonElement>(".lva-setup-step button")).find((b) => b.textContent?.startsWith("Download")))).click();
		p.dialog!.close();
		const status = () => p.panel.querySelector(".lva-status")!.textContent ?? "";
		await until("the status line", () => status().includes("Downloading qwen3.5:4b: 1.2 GB of 3.3 GB (36%)"));
		const told = p.notices.length;
		p.server.replies = [{ error: 'model "qwen3.5:9b" not found, try pulling it first', status: 404 }];
		await p.ask("Hello?");
		await p.answered();
		expect(p.bubbles.at(-1)).toBe(t("view.stillDownloading", { model: "qwen3.5:4b", pct: "1.2 GB of 3.3 GB (36%)" }));
		expect(p.buttons(p.panel.querySelector<HTMLElement>(".lva-error")!)).toEqual([t("view.welcome.setup")]);
		expect(p.notices.slice(told).join()).not.toContain("not installed");
		await p.click(t("view.welcome.setup"));
		await p.dialogWith("(36%)");
		expect(p.buttons()).toContain(t("setup.cancel"));
		p.dialog!.close();
		go();
		await until("the model in use", () => p.saved.model === "qwen3.5:4b");
		await until("the end in the status line", () => !status().includes("Downloading"));
		expect(p.server.requests.filter((r) => r.includes("/api/pull"))).toHaveLength(1);
		// Without a download on its way the server's words are shown as they are.
		p.server.replies = [{ error: 'model "x" not found, try pulling it first', status: 404 }];
		await p.ask("And now?");
		await p.answered();
		expect(p.bubbles.at(-1)).toContain('model "x" not found');
	});

	it("while the index is built, which can take an hour, a model can be downloaded", async () => {
		const p = await startPlugin({ server: { models: [] }, settings: { semanticSearch: true } });
		vi.spyOn(p.plugin.index, "syncAll").mockReturnValue(new Promise(() => undefined));
		await p.plugin.setupRun.run([{ kind: "index" }]);
		await p.plugin.setupRun.run([{ kind: "pull", model: "qwen3.5:4b", role: "chat" }]);
		expect(p.saved.model).toBe("qwen3.5:4b");
	});

	it("a plugin that is switched off lets go of its download, so that the next start does not begin one beside it", async () => {
		const p = await open({ server: { models: [] }, settings: { model: "qwen3.5:9b" } });
		p.server.pulling = new Promise(() => undefined);
		(await until("the button", () => Array.from(p.dialog!.modalEl.querySelectorAll<HTMLButtonElement>(".lva-setup-step button")).find((b) => b.textContent?.startsWith("Download")))).click();
		await until("the download", () => p.plugin.setupRun.download?.progress.includes("36%"));
		p.dialog!.close();
		(p.plugin as unknown as { unload(): void }).unload();
		await until("its end", () => !p.plugin.setupRun.running);
		expect([p.saved.model, p.plugin.setupRun.failed]).toEqual(["qwen3.5:9b", null]);
	});

	it("on a phone it does not take the phone for the computer that runs the model, and says how one is reached", async () => {
		Platform.isMobile = true;
		const p = await open({ server: { down: true } });
		const shown = () => p.dialog!.modalEl.textContent ?? "";
		await until("the list", () => shown().includes("OLLAMA_HOST"));
		expect(shown()).toContain(t("setup.machine.none"));
		expect(shown()).not.toContain("another computer (");
		await p.click(t("setup.network"));
		expect(p.opened).toEqual([expect.stringContaining("/docs/models.md#ollama-from-a-different-machine-or-on-mobile")]);
		p.dialog!.close();
		p.plugin.settings.ollamaUrl = "http://192.168.1.10:11434";
		p.run("setup-checklist");
		await p.dialogWith(t("setup.machine.remote", { url: "http://192.168.1.10:11434" }));
	});

	it("goes to a chat without the model from there: the vault check, and /find", async () => {
		const p = await open({ server: { down: true } });
		await p.click(t("setup.noModel.garden"));
		await until("the report", () => p.bubbles.some((b) => b.includes("/garden")));
		p.run("setup-checklist");
		await p.dialogWith(t("setup.title"));
		await p.click(t("setup.noModel.find"));
		await until("the command", () => p.input.value === "/find ");
	});

	it("a server found on this computer is taken over, and the other address stays as it was", async () => {
		const p = await startPlugin({ settings: { ollamaUrl: "http://nas:11434" } });
		p.server.models = [{ name: "lm-model" }];
		await p.plugin.useServer({ provider: "openai", name: "LM Studio", url: "http://localhost:1234/v1", models: ["lm-model"] } as never);
		expect(p.saved).toMatchObject({ provider: "openai", openaiUrl: "http://localhost:1234/v1", ollamaUrl: "http://nas:11434", model: "lm-model" });
	});

	it("the set-up for a slow machine is put back to what it was", async () => {
		const p = await startPlugin({ settings: { numCtx: 24576, preSearchPassages: 6 } });
		const before = p.plugin.settings;
		const was = { numCtx: before.numCtx, passages: before.preSearchPassages, outline: before.outlineSize };
		await p.plugin.setUpForSlowMachine();
		expect(p.saved.numCtx).toBeLessThan(24576);
		await p.plugin.putBackSlowMachine();
		expect({ numCtx: p.saved.numCtx, passages: p.saved.preSearchPassages, outline: p.saved.outlineSize }).toEqual(was);
	});
});

describe("a quiz in the chat", () => {
	const notes = { "Optics/Lecture.md": "# Lens\n\nA convex lens focuses parallel light in its focal point.\n\nA prism splits white light into colours.\n" };
	const QUESTIONS = JSON.stringify([
		{ question: "What does a convex lens do?", answer: "It focuses parallel light.", source: "Optics/Lecture.md", quote: "A convex lens focuses parallel light in its focal point." },
		{ question: "What does a prism do?", answer: "It splits white light.", source: "Optics/Lecture.md", quote: "A prism splits white light into colours." },
	]);

	it("asks, grades, and writes the missed question to a review note only after its diff", async () => {
		const p = await startPlugin({ notes });
		p.server.replies = [{ content: QUESTIONS }, { content: '{"verdict":"correct","feedback":"Right."}' }];
		await p.ask("Quiz me on Optics");
		await until("the first question", () => p.bubbles.some((b) => b.includes("What does a convex lens do?")));
		await p.answered();
		await p.ask("It focuses light");
		await until("the second question", () => p.bubbles.some((b) => b.includes("What does a prism do?") && b.includes("Right.")));
		await p.answered();
		await p.ask("skip");
		await p.dialogWith("What does a prism do?");
		expect(p.app.paths()).toEqual(["Optics/Lecture.md"]);
		await p.click(t("approve.approve"));
		await until("the review note", () => p.app.paths().length === 2);
		expect(p.app.paths().find((x) => x.startsWith("Quiz reviews/"))).toBeDefined();
		// Over: the next message is a question again.
		p.server.replies = [{ content: "Hi." }];
		await p.ask("Hello?");
		await until("the answer", () => p.bubbles.at(-1) === "Hi.");
	});

	it("what was missed is added to the review note that is there, also when its name is written with other capitals, under today's date", async () => {
		const review = "Quiz reviews/Quiz review - optics.md";
		const p = await startPlugin({ notes: { ...notes, [review]: "# Quiz review: optics\n\n## 2026-01-01\n\nold\n" } });
		p.server.replies = [{ content: QUESTIONS }];
		await p.ask("Quiz me on Optics");
		await until("the first question", () => p.bubbles.some((b) => b.includes("What does a convex lens do?")));
		await p.answered();
		await p.ask("skip");
		await until("the second question", () => p.bubbles.some((b) => b.includes("What does a prism do?")));
		await p.answered();
		await p.ask("skip");
		await p.dialogWith("What does a prism do?");
		await p.click(t("approve.approve"));
		await until("the review note", () => p.app.text(review)?.includes("What does a prism do?") ?? false);
		expect(p.app.paths().filter((x) => x.startsWith("Quiz reviews/"))).toEqual([review]);
		expect(p.app.text(review)).toContain("old\n");
		expect(p.app.text(review)).toContain(`## ${localDate(new Date())}`);
	});

	it("a question that only begins like one for a quiz goes to the assistant", async () => {
		const p = await startPlugin({ notes });
		p.server.replies = [{ content: "Three of them." }];
		await p.ask("Test methods for the sensor");
		await until("the answer", () => p.bubbles.at(-1) === "Three of them.");
	});

	it("'stop' ends it, and no notes on the topic is said without the model", async () => {
		const p = await startPlugin({ notes });
		p.server.replies = [{ content: QUESTIONS }];
		await p.ask("Quiz me on Optics");
		await until("the first question", () => p.bubbles.some((b) => b.includes("What does a convex lens do?")));
		await p.answered();
		await p.ask("stop");
		await settle(50);
		expect(p.server.chats).toHaveLength(1);
		await p.ask("Quiz me on Zebrafish");
		await until("the answer", () => p.bubbles.at(-1)!.includes("no notes on Zebrafish"));
		expect(p.server.chats).toHaveLength(1);
	});
});

describe("the buttons under the vault report", () => {
	it("work out homes for a note nothing links to, and add the link after its diff", async () => {
		const p = await startPlugin({
			notes: {
				"Projects/Projects.md": "# Projects\n\nThe stepper motor drives the gantry with a belt.\n\n## Related\n\n- [[Belt]]\n",
				"Projects/Belt.md": "The belt of the gantry. See [[Projects]].\n",
				"Projects/Stepper motor.md": "# Stepper motor\n\nThe stepper motor drives the gantry of the robot with a belt. It stalls above 600 rpm, so the gantry moves slowly.\n",
			},
		});
		p.run("suggest-improvements");
		await until("the report", () => p.bubbles.length >= 2);
		const button = await until("the button", () => Array.from(p.panel.querySelectorAll<HTMLButtonElement>(".lva-fixes button")).find((b) => /orphan/i.test(b.textContent ?? "")));
		button.click();
		const add = await until("the proposal", () => Array.from(p.panel.querySelectorAll<HTMLButtonElement>(".lva-fixes button")).find((b) => /^Add/.test(b.textContent ?? "")));
		expect(p.server.chats).toEqual([]);
		add.click();
		await until("the diff", () => p.dialog);
		await p.click(t("approve.approve"));
		await until("the link", () => p.app.text("Projects/Projects.md")!.includes("Stepper motor"));
	});

	it("turn one kind of check off for good, in words or by the button", async () => {
		const p = await startPlugin({ notes: { "Lonely.md": `${"word ".repeat(80)}\n`, "A.md": `${"word ".repeat(80)}[[B]]\n`, "B.md": `${"word ".repeat(80)}[[A]]\n` } });
		await p.ask("I don't care about orphans");
		await until("the setting", () => p.saved.gardenChecks?.orphans === false);
		expect(p.server.chats).toEqual([]);
		await p.ask("check orphans again");
		await until("the setting", () => p.saved.gardenChecks.orphans === true);
	});

	it("move the list note of old versions to the trash", async () => {
		const p = await startPlugin({ notes: { "Vault Suggestions.md": "- [ ] x\n", [NOTE]: "x\n" } });
		p.run("suggest-improvements");
		await p.click("Delete the old Vault Suggestions note");
		await until("the trash", () => p.app.trashed.includes("Vault Suggestions.md"));
		expect(p.app.paths()).toEqual([NOTE]);
	});
});

describe("quick answers on a slow computer", () => {
	const slow = (p: Started) => {
		p.plugin.settings.readSpeed = { model: "test-model", where: (p.plugin as unknown as { whereModelRuns(): string }).whereModelRuns(), tokensPerSecond: 40 };
	};
	const notes = { "Motors.md": "The stepper motor stalls above 600 rpm.\n" };

	it("answer from the passages with a short request; 'Look further' asks with everything", async () => {
		const p = await startPlugin({ notes });
		slow(p);
		p.server.replies = [{ content: "Above 600 rpm [[Motors]]." }, { content: "Above 600 rpm, says [[Motors]]." }];
		await p.ask("When does the stepper motor stall?");
		await p.answered();
		expect(p.server.chats).toHaveLength(1);
		expect(p.server.chats[0].tools ?? []).toEqual([]);
		await p.click(t("view.quick.further"));
		await until("the second answer", () => p.server.chats.length === 2);
		await p.answered();
		expect(p.server.chats[1].tools.length).toBeGreaterThan(15);
	});

	it("that do not hold the answer are followed by the whole request on their own", async () => {
		const p = await startPlugin({ notes });
		slow(p);
		p.server.replies = [{ content: "NOT IN PASSAGES" }, { content: "Nowhere in your notes." }];
		await p.ask("When does the stepper motor stall?");
		await until("the second request", () => p.server.chats.length === 2);
		await p.answered();
		expect(p.bubbles.at(-1)).toContain("Nowhere in your notes.");
		expect(p.bubbles.join()).not.toContain("NOT IN PASSAGES");
		expect(p.panel.textContent).toContain(t("view.quick.missed"));
	});

	it("are not used on a fast one, for a change, or when switched off", async () => {
		for (const [quickAnswers, question, make] of [[true, "When does the stepper motor stall?", false], [false, "When does the stepper motor stall?", true], [true, "Add a line about the stepper motor to Motors", true]] as const) {
			const p = await startPlugin({ notes, settings: { quickAnswers } });
			if (make) slow(p);
			p.server.replies = [{ content: "Ok [[Motors]]." }];
			await p.ask(question);
			await p.answered();
			expect(p.server.chats[0].tools.length, question).toBeGreaterThan(15);
		}
	});
});

describe("the status bar", () => {
	const bar = (p: Started): HTMLElement => (p.plugin as unknown as { statusBars: HTMLElement[] }).statusBars[0];

	it("names a running job; a click offers to stop it", async () => {
		const p = await startPlugin({ notes: { [NOTE]: "alpha\n" } });
		p.app.file(NOTE).stat.mtime = Date.now();
		p.server.replies = [{ content: "A digest that takes long.", wait: new Promise(() => {}) }];
		p.run("run-digest-job");
		await until("the job", () => p.plugin.busy.holder?.owner === "job" && p.server.chats.length === 1);
		bar(p).click();
		const notice = await until("the offer", () => Notice.shown.find((n) => n.el.querySelector("button")));
		notice.el.querySelector("button")!.click();
		await until("the end", () => !p.plugin.busy.busy);
	});

	it("shows how many changes wait; a click opens the first", async () => {
		const p = await startPlugin({ notes: { [NOTE]: "alpha\n" }, files: { [`${PLUGIN_DIR}/pending.json`]: JSON.stringify([{ id: 1, job: "daily", tool: "edit_note", path: NOTE, before: "alpha\n", after: "beta\n", summary: "x", time: 1 }]) } });
		await until("the number", () => bar(p).textContent?.includes("1"));
		bar(p).click();
		await p.dialogWith(NOTE);
		await p.click(t("approve.reject"));
		await until("it to be gone", () => p.plugin.pending.size === 0);
		expect(p.app.text(NOTE)).toBe("alpha\n");
	});
});

describe("small things", () => {
	it("the panels have a name and an icon", async () => {
		const p = await startPlugin({ notes: { [NOTE]: "x\n" } });
		const chat = await p.chat();
		expect(chat.getDisplayText()).toBe(MANIFEST.name);
		expect(chat.getIcon()).toBe("bot");
		p.run("related-notes-panel");
		const near = (await until("the panel", () => p.app.workspace.getLeavesOfType(NEAR_VIEW_TYPE)[0])).view;
		expect(near.getDisplayText().length).toBeGreaterThan(3);
		expect(near.getIcon().length).toBeGreaterThan(2);
	});

	it("a text file is read, a PDF that cannot be opened is said, and neither from an excluded folder", async () => {
		const p = await startPlugin({ notes: { "a.txt": "plain words", "b.pdf": new ArrayBuffer(4), "Private/c.txt": "secret" }, settings: { excludedFolders: ["Private"] } });
		expect(await p.plugin.readAttachmentText("a.txt")).toBe("plain words");
		await expect(p.plugin.readAttachmentText("b.pdf")).rejects.toThrow();
		await expect(p.plugin.readAttachmentText("Private/c.txt")).rejects.toThrow(/excluded/);
		await expect(p.plugin.readAttachmentText("none.txt")).rejects.toThrow(/not found/i);
	});

	it("a note that is edited is indexed again after a pause, and its search finds the new words at once", async () => {
		const p = await startPlugin({ notes: { [NOTE]: "alpha\n" }, settings: { semanticSearch: true }, server: EMBED });
		await until("the index", () => p.plugin.index.status().indexedFiles === 1 && !p.plugin.index.status().building);
		p.app.edit(NOTE, "zebrafish\n");
		const found = await p.plugin.findPassages("zebrafish", { limit: 3 });
		expect(found.passages.map((x) => x.path)).toContain(NOTE);
	});

	it("switched off in the middle of its start-up it goes on with nothing", async () => {
		const EMBED = { models: [{ name: "test-model", capabilities: ["completion", "tools"] }, { name: "nomic-embed-text", capabilities: ["embedding"] }] };
		const notes = Object.fromEntries(Array.from({ length: 5 }, (_, i) => [`N${i}.md`, `${i} The gantry moves pieces with an electromagnet and sometimes drags neighbours along.\n`]));
		// Before Obsidian was ready; while the saved index is read; while the notes are embedded, with the gists to follow.
		for (const when of ["at once", "index", "embedding"]) {
			const p = await startPlugin({ notes, settings: { semanticSearch: true, gists: true }, server: EMBED, ready: false });
			let go = () => {};
			const wait = new Promise<void>((r) => (go = r));
			if (when !== "at once") {
				const step = when === "index" ? "load" : "syncAll";
				const run = p.plugin.index[step].bind(p.plugin.index);
				p.plugin.index[step] = async () => {
					await run();
					await wait;
				};
			}
			if (when === "at once") await stopPlugin();
			const ready = p.app.ready();
			if (when === "embedding") await until("the first request", () => p.server.requests.some((r) => r.includes("/api/embed")));
			else await settle();
			const asked = p.server.requests.length;
			await stopPlugin();
			go();
			await ready;
			await settle();
			await settle();
			expect(p.server.requests.length, when).toBe(asked);
			expect(p.server.chats, when).toEqual([]);
			expect(p.app.listeners, when).toBe(0);
		}
	});

	it("works on an Obsidian before 1.13 too: the settings page is drawn the old way", async () => {
		const now = versions.api;
		versions.api = "1.7.2";
		try {
			const p = await startPlugin();
			const tab = (p.plugin as unknown as { settingTabs: { display(): void; containerEl: HTMLElement }[] }).settingTabs[0];
			tab.display();
			expect(tab.containerEl.textContent).toContain(t("set.model.name"));
		} finally {
			versions.api = now;
		}
	});

	it("the log never holds what was asked, answered or written", async () => {
		const p = await startPlugin({ notes: { "Ideas/Zebrafish.md": "quokka text\n" } });
		p.server.replies = [{ tool: "edit_note", args: { path: "Ideas/Zebrafish.md", old_text: "quokka", new_text: "narwhal" } }, { tool: "read_note", args: { path: "Ideas/Axolotl.md" } }, { content: "Okapi." }, { error: "the model broke", status: 400 }];
		await p.ask("Change quokka to narwhal in Zebrafish");
		await p.dialogWith("Zebrafish");
		await p.click(t("approve.approve"));
		await p.answered();
		p.run("undo-last-change");
		await p.dialogWith("Zebrafish");
		await p.click(t("approve.approve"));
		await until("the undo", () => p.app.text("Ideas/Zebrafish.md") === "quokka text\n");
		await p.ask("Where is the wombat?");
		await p.answered();
		const text = log.tail(200).map((e) => e.message).join("\n");
		expect(text.length).toBeGreaterThan(10);
		for (const word of ["Zebrafish", "quokka", "narwhal", "Axolotl", "Okapi", "wombat"]) expect(text).not.toContain(word);
	});
});
