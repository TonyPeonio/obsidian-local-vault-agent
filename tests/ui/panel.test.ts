import { afterEach, describe, expect, it, vi } from "vitest";
import { t } from "../../src/i18n";
import { SLASH_COMMANDS } from "../../src/mentions";
import { NEAR_VIEW_TYPE } from "../../src/near-view";
import { change, lectureCompanion, settle, type Started, type StartOptions, startPlugin, stopPlugin, until } from "./app";

/** The chat panel and the related-notes panel, used as a person does: typing, picking, clicking. */

afterEach(async () => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	await stopPlugin();
});

const NOTE = "Ideas/Plan.md";
const suggestions = (p: Started) => Array.from(p.panel.querySelectorAll(".lva-suggest-title"), (e) => e.textContent);

describe("a folder is renamed or deleted while the panel is open", () => {
	it("the vault is not gone through for each of its notes", async () => {
		const p = await startPlugin({ notes: Object.fromEntries(Array.from({ length: 80 }, (_, i) => [`N/${i}.md`, `Note ${i}.\n`])) });
		await p.chat();
		await settle();
		const walks = vi.spyOn(p.app.vault, "getMarkdownFiles");
		for (let i = 0; i < 40; i++) await p.app.fileManager.renameFile(p.app.file(`N/${i}.md`), `Moved/${i}.md`);
		for (let i = 40; i < 80; i++) await p.app.fileManager.trashFile(p.app.file(`N/${i}.md`));
		await settle();
		expect(walks.mock.calls.length).toBeLessThan(10);
	});
});

describe("the / list", () => {
	it("every command in it does something of its own; none is unknown", async () => {
		for (const c of SLASH_COMMANDS) {
			const p = await startPlugin({ notes: { [NOTE]: "alpha\n", "Other.md": "alpha, see [[Plan]]\n" } });
			p.app.open(NOTE, "alpha");
			p.server.replies = [{ content: "Done." }];
			await p.ask(c.name);
			await until(`an effect of ${c.name}`, () => p.dialog || p.notices.length || p.bubbles.length || p.input.value || c.id === "new" || (c.id === "review" && p.notices.length), 1500);
			expect(p.notices.filter((n) => n.startsWith("Unknown command")), c.name).toEqual([]);
		}
	});

	it("shows what fits what was typed; arrows move, Enter picks instead of sending, Escape closes", async () => {
		const p = await startPlugin();
		await p.chat();
		p.type("/gard");
		expect(suggestions(p)).toEqual(["/garden", "/garden-forget", "/garden-restore", "/garden-checks"]);
		p.key("ArrowDown");
		p.key("ArrowUp");
		p.key("ArrowUp");
		expect(p.panel.querySelector(".lva-suggest-item.is-selected")?.textContent).toContain("/garden-checks");
		p.key("Enter");
		await until("the answer", () => p.bubbles.length === 2);
		expect(p.bubbles[0]).toBe("/garden-checks");
		expect(p.input.value).toBe("");
		p.type("/gard");
		p.key("Escape");
		expect(suggestions(p)).toEqual([]);
		expect(p.input.value).toBe("/gard");
	});

	it("a click picks too, and '/find' waits for its words", async () => {
		const p = await startPlugin();
		await p.chat();
		p.type("/fin");
		p.panel.querySelector(".lva-suggest-item")!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
		await until("the command", () => p.input.value === "/find ");
	});

	it("a mistyped command costs no request and offers the right one", async () => {
		const p = await startPlugin({ notes: { [NOTE]: "Stepper motors.\n" } });
		await p.ask("/hlep");
		await p.click("/help");
		await until("the help", () => p.bubbles.some((b) => b.includes("/garden")));
		expect(p.server.chats).toEqual([]);
	});

	it("words after a command that takes none can still be sent as a message", async () => {
		const p = await startPlugin({ notes: { [NOTE]: "alpha\n" } });
		p.app.open(NOTE);
		p.server.replies = [{ content: "No typos." }];
		await p.ask("/check my essay for typos");
		await p.click("Send it as a message");
		await until("the answer", () => p.bubbles.includes("No typos."));
		expect(p.bubbles).toContain("check my essay for typos");
	});
});

describe("the @ list", () => {
	it("puts a link to the note in, and the note goes along with the message", async () => {
		const p = await startPlugin({ notes: { [NOTE]: "the plan says alpha\n", "Other.md": "x\n" } });
		await p.chat();
		p.type("What is in @pla");
		expect(suggestions(p)).toEqual(["Plan"]);
		p.key("Tab");
		expect(p.input.value).toBe("What is in [[Ideas/Plan]] ");
		p.server.replies = [{ content: "Alpha." }];
		p.key("Enter");
		await p.answered();
		expect(p.panel.querySelector(".lva-attached")?.textContent).toContain("Ideas/Plan");
		expect(JSON.stringify(p.server.chats[0].messages)).toContain("the plan says alpha");
	});

	it("never offers a note of an excluded folder", async () => {
		const p = await startPlugin({ notes: { "Private/Plan.md": "x\n", "Open.md": "x\n" }, settings: { excludedFolders: ["Private"] } });
		await p.chat();
		p.type("@");
		expect(suggestions(p)).toEqual(["Open"]);
	});
});

describe("the message box", () => {
	it("Shift+Enter and a key of an input method do not send; an empty box sends nothing", async () => {
		const p = await startPlugin();
		await p.chat();
		p.type("one");
		p.key("Enter", { shiftKey: true });
		p.key("Enter", { isComposing: true });
		p.type("   ");
		p.key("Enter");
		await settle();
		expect(p.bubbles).toEqual([]);
	});

	it("the button sends too", async () => {
		const p = await startPlugin();
		p.server.replies = [{ content: "Hi." }];
		await p.chat();
		p.type("Hello?");
		p.panel.querySelector<HTMLButtonElement>(".lva-send")!.click();
		await p.answered();
		expect(p.bubbles).toEqual(["Hello?", "Hi."]);
	});

	it("the first use of it gets the model ready, once, and not when that is switched off", async () => {
		for (const warmUp of [true, false]) {
			const p = await startPlugin({ settings: { warmUp } });
			await p.chat();
			p.input.dispatchEvent(new FocusEvent("focus"));
			await settle(60);
			// Two where the speed is not known yet: the few lines of a quick answer, then the whole prompt.
			expect(p.server.warmUps).toBe(warmUp ? 2 : 0);
			p.input.dispatchEvent(new FocusEvent("focus"));
			await settle(60);
			expect(p.server.warmUps).toBe(warmUp ? 2 : 0);
			expect(p.server.chats).toEqual([]);
		}
	});

	it("Stop hands the messages that were waiting back, before what is being typed", async () => {
		const p = await startPlugin();
		p.server.replies = [{ content: "A very long answer indeed.", wait: new Promise(() => {}) }];
		await p.ask("one");
		await until("the turn", () => p.running);
		await p.ask("two");
		await p.ask("three");
		p.type("four");
		await until("the queue", () => p.panel.querySelectorAll(".lva-queued").length === 2);
		p.panel.querySelector<HTMLButtonElement>(".lva-send")!.click();
		await p.answered();
		expect(p.input.value).toMatch(/^two\s+three\s+four$/);
		expect(p.panel.querySelectorAll(".lva-queued")).toHaveLength(0);
		expect(p.server.chats).toHaveLength(1);
	});

	it("a waiting message can be taken back", async () => {
		const p = await startPlugin();
		let go = () => {};
		p.server.replies = [{ content: "A very long answer indeed.", wait: new Promise<void>((r) => (go = r)) }];
		await p.ask("one");
		await until("the turn", () => p.running);
		await p.ask("two");
		await p.click(t("view.queue.takeBack"));
		expect(p.input.value).toBe("two");
		go();
		await p.answered();
		expect(p.server.chats).toHaveLength(1);
	});
});

describe("editing the last question", () => {
	const asked = async (opts: StartOptions = {}) => {
		const p = await startPlugin(opts);
		p.server.replies = [{ content: "First answer." }, { content: "Better answer." }];
		await p.ask("What is alpa?");
		await p.answered();
		return p;
	};

	it("the pencil and the arrow up put it back into the box; sent again, it takes the old answer's place", async () => {
		const p = await asked();
		await p.click(t("view.edit"));
		expect(p.input.value).toBe("What is alpa?");
		p.key("Escape");
		expect(p.input.value).toBe("");
		p.key("ArrowUp");
		expect(p.input.value).toBe("What is alpa?");
		await p.ask("What is alpha?");
		await p.answered();
		expect(p.bubbles).toEqual(["What is alpha?", "Better answer."]);
		expect(JSON.stringify(p.server.chats[1].messages)).not.toContain("alpa?");
	});

	it("what was being typed is there again afterwards", async () => {
		const p = await asked();
		p.type("a half sentence");
		await p.click(t("view.edit"));
		p.key("Escape");
		expect(p.input.value).toBe("a half sentence");
	});
});

describe("under an answer", () => {
	it("Copy copies the text the model wrote, 'Insert' puts it at the cursor of the note", async () => {
		const copied: string[] = [];
		vi.spyOn(navigator.clipboard, "writeText").mockImplementation(async (s) => void copied.push(s));
		const p = await startPlugin({ notes: { [NOTE]: "alpha beta\n" } });
		p.app.open(NOTE, "alpha");
		p.server.replies = [{ content: "**Bold** words." }];
		await p.ask("Hello?");
		await p.answered();
		await p.click(t("view.copy"));
		expect(copied).toEqual(["**Bold** words."]);
		await p.click(t("view.insert"));
		expect(p.app.text(NOTE)).toBe("**Bold** words. beta\n");
		expect(p.notices.at(-1)).toBe(t("notice.insert.done", { note: "Plan" }));
	});

	it("'Insert' shows a diff first when the text does something by itself in a note", async () => {
		const block = "```dataviewjs\ndv.pages()\n```";
		const p = await startPlugin({ notes: { [NOTE]: "alpha beta\n" } });
		p.app.open(NOTE, "alpha");
		p.server.replies = [{ content: block }];
		await p.ask("Which block lists my notes?");
		await p.answered();
		await p.click(t("view.insert"));
		await p.dialogWith(t("approve.risk.script", { language: "dataviewjs" }));
		expect(p.app.text(NOTE)).toBe("alpha beta\n");
		await p.click(t("approve.reject"));
		await settle(20);
		expect(p.app.text(NOTE)).toBe("alpha beta\n");
		await p.click(t("view.insert"));
		await p.dialogWith(NOTE);
		await p.click(t("approve.approve"));
		await until("the block", () => p.app.text(NOTE) === `${block} beta\n`);
		// In a block that shows markdown it is only shown.
		p.app.edit(NOTE, "````md\nhere\n````\n");
		p.app.open(NOTE, "here");
		await p.click(t("view.insert"));
		await until("the block", () => p.app.text(NOTE) === "````md\n" + block + "\n````\n");
	});

	it("'Save as a note' shows the new note as a diff, writes it under a free name and opens it", async () => {
		const p = await startPlugin();
		p.server.replies = [{ content: "Because of the torque." }];
		await p.ask("Why this motor?");
		await p.answered();
		await p.click(t("view.saveNote"));
		await p.dialogWith("Because of the torque.");
		expect(p.app.paths()).toEqual([]);
		await p.click(t("approve.approve"));
		const path = await until("the note", () => p.app.paths()[0]);
		expect(path).toContain("Why this motor");
		expect(p.app.text(path)).toContain("Because of the torque.");
		await until("it to be opened", () => p.app.opened[0]?.[0] === path);
	});

	it("a remote picture in a reply is never loaded", async () => {
		const p = await startPlugin();
		p.server.replies = [{ content: "Look: ![x](https://evil.example/track.png) <img src=\"https://evil.example/b.png\">" }];
		await p.ask("Hello?");
		await p.answered();
		expect(Array.from(p.panel.querySelectorAll("img"), (i) => i.getAttribute("src"))).toEqual([]);
	});
});

describe("/find and /said", () => {
	it("/find shows the passages without the model; a card opens its note, unless it is gone", async () => {
		const p = await startPlugin({ notes: { "Motors.md": "# Motors\n\nThe stepper motor stalls above 600 rpm.\n", "Bread.md": "Flour and water.\n" } });
		await p.ask("/find stepper stalls");
		const card = await until("the card", () => p.panel.querySelector<HTMLButtonElement>(".lva-found-card"));
		expect(card.textContent).toContain("Motors");
		expect(p.panel.querySelectorAll(".lva-found-card")).toHaveLength(1);
		card.click();
		expect(p.app.opened).toHaveLength(1);
		p.app.removeNote("Motors.md");
		card.click();
		expect(p.app.opened).toHaveLength(1);
		expect(p.notices.at(-1)).toBe(t("found.gone"));
		await p.ask("/find quasar");
		await until("the answer", () => p.bubbles.at(-1)?.includes("quasar"));
		expect(p.server.chats).toEqual([]);
	});

	it("what it showed is not sent to the model with the next question", async () => {
		const p = await startPlugin({ notes: { "Motors.md": "The stepper motor stalls above 600 rpm.\n" }, settings: { preSearch: false } });
		await p.ask("/find stepper stalls");
		await until("the card", () => p.panel.querySelector(".lva-found-card"));
		p.server.replies = [{ content: "Hi." }];
		await p.ask("Hello there");
		await p.answered();
		expect(JSON.stringify(p.server.chats[0].messages)).not.toContain("600 rpm");
	});

	it("/said lists where it was said, and its time plays the recording", async () => {
		const p = await startPlugin({ notes: { "Optics/Lecture.md": "x\n" } });
		await p.ask("/said lens");
		await until("the answer", () => p.bubbles[1]?.includes("not installed or not turned on"));
		const lc = lectureCompanion();
		p.app.plugins.plugins["lecture-companion"] = { api: lc.api };
		await p.ask("/said lens");
		const play = await until("the time", () => p.panel.querySelector<HTMLButtonElement>(".lva-said-play"));
		play.click();
		await until("it to play", () => lc.played.length === 1);
		expect(lc.played).toEqual([["Optics/Lecture.md", 75]]);
	});
});

describe("pictures and dictation", () => {
	const png = new File([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], "shot.png", { type: "image/png" });
	const drop = (p: Started, files: File[]) => p.input.closest(".lva-composer")!.dispatchEvent(Object.assign(new Event("drop", { bubbles: true, cancelable: true }), { dataTransfer: { files, types: ["Files"] } }));

	it("a dropped picture is saved, read by the vision model, and its text goes along with the question", async () => {
		const p = await startPlugin({ server: { models: [{ name: "test-model", capabilities: ["completion", "tools", "vision"] }] } });
		await p.chat();
		await until("the vision model", () => p.plugin.visionAvailable);
		drop(p, [png]);
		await until("the picture", () => p.panel.querySelector(".lva-pending-image"));
		expect(p.app.paths()).toHaveLength(1);
		p.server.replies = [{ content: "A wiring diagram." }, { content: "It shows wires." }];
		await p.ask("What is this?");
		await p.answered();
		expect(p.server.chats[0].messages.at(-1).images).toHaveLength(1);
		expect(JSON.stringify(p.server.chats[1].messages)).toContain("A wiring diagram.");
		expect(p.bubbles.at(-1)).toBe("It shows wires.");
	});

	it("without a vision model it says so and saves nothing", async () => {
		const p = await startPlugin();
		await p.chat();
		await settle();
		drop(p, [png]);
		await until("the notice", () => p.notices.includes(t("notice.image.noVision")));
		expect(p.app.paths()).toEqual([]);
	});

	it("a picture can be taken out again before sending", async () => {
		const p = await startPlugin({ server: { models: [{ name: "test-model", capabilities: ["completion", "tools", "vision"] }] } });
		await p.chat();
		await until("the vision model", () => p.plugin.visionAvailable);
		drop(p, [png]);
		const chip = await until("the picture", () => p.panel.querySelector(".lva-pending-image"));
		chip.querySelector("button")!.click();
		expect(p.panel.querySelectorAll(".lva-pending-image")).toHaveLength(0);
	});

	it("the microphone writes what was said into the box, after what is there; it is hidden without Lecture Companion", async () => {
		const stopped: string[] = [];
		vi.stubGlobal(
			"MediaRecorder",
			class extends EventTarget {
				start() {}
				stop() {
					this.dispatchEvent(Object.assign(new Event("dataavailable"), { data: new Blob(["sound"]) }));
					this.dispatchEvent(new Event("stop"));
				}
			},
		);
		vi.stubGlobal(
			"AudioContext",
			class {
				async decodeAudioData() {
					return { numberOfChannels: 1, sampleRate: 16000, getChannelData: () => new Float32Array(160) };
				}
				async close() {}
			},
		);
		Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia: async () => ({ getTracks: () => [{ stop: () => stopped.push("track") }] }) } });
		const p = await startPlugin();
		await p.chat();
		const mic = p.panel.querySelector<HTMLButtonElement>(".lva-mic")!;
		expect(mic.isShown()).toBe(false);
		const heard: number[] = [];
		p.app.plugins.plugins["lecture-companion"] = { api: lectureCompanion({ transcribe: async (wav: ArrayBuffer) => (heard.push(wav.byteLength), " what did I say ") }).api };
		p.input.dispatchEvent(new FocusEvent("focus"));
		expect(mic.isShown()).toBe(true);
		p.type("Hm,");
		mic.click();
		await until("it to record", () => mic.getAttribute("aria-label") === t("view.mic.stop"));
		mic.click();
		await until("the text", () => p.input.value === "Hm, what did I say");
		// 44 bytes of header and two for each sample.
		expect(heard).toEqual([44 + 320]);
		expect(stopped).toEqual(["track"]);
	});
});

describe("the bars above the box", () => {
	it("a setting that writes without asking is always said, and one click ends it", async () => {
		const p = await startPlugin({ notes: { [NOTE]: "alpha\n" }, settings: { autoApproveEdits: true } });
		await p.chat();
		const bar = p.panel.querySelector<HTMLElement>(".lva-approve-all")!;
		expect(bar.isShown()).toBe(true);
		bar.querySelector("button")!.click();
		await settle(5);
		expect(p.saved.autoApproveEdits).toBe(false);
		expect(bar.isShown()).toBe(false);
	});

	it("even then a question alone changes nothing without a diff", async () => {
		const p = await startPlugin({ notes: { [NOTE]: "alpha\n" }, settings: { autoApproveEdits: true } });
		p.server.replies = [{ tool: "edit_note", args: { path: NOTE, old_text: "alpha", new_text: "gone" } }, { content: "Alpha." }];
		await p.ask("What does the plan say about alpha?");
		await p.dialogWith(NOTE);
		expect(p.app.text(NOTE)).toBe("alpha\n");
		await p.click(t("approve.reject"));
		await p.answered();
		expect(p.app.text(NOTE)).toBe("alpha\n");
	});

	it("nor is an answer with a picture from another computer saved as a note without one", async () => {
		const p = await startPlugin({ settings: { autoApproveEdits: true } });
		for (const [content, notes] of [["Because of the torque.", 1], ["```dataviewjs\ndv.pages()\n```", 1]] as const) {
			p.server.replies = [{ content }];
			await p.ask("Why this motor?");
			await p.answered();
			const save = Array.from(p.panel.querySelectorAll<HTMLElement>(`[aria-label="${t("view.saveNote")}"]`)).at(-1)!;
			save.click();
			if (content.startsWith("`")) {
				await p.dialogWith(t("approve.risk.script", { language: "dataviewjs" }));
				await p.click(t("approve.reject"));
				await settle(20);
			} else await until("the note", () => p.app.paths()[0]);
			expect(p.app.paths()).toHaveLength(notes);
		}
	});

	it("a scheduled job that runs is said there, with its Stop button", async () => {
		const p = await startPlugin({ notes: { [NOTE]: "alpha\n" } });
		p.app.file(NOTE).stat.mtime = Date.now();
		await p.chat();
		p.server.replies = [{ content: "A digest that takes long.", wait: new Promise(() => {}) }];
		p.run("run-digest-job");
		const bar = await until("the bar", () => Array.from(p.panel.querySelectorAll<HTMLElement>(".lva-job-bar")).find((b) => b.isShown()));
		bar.querySelector("button")!.click();
		await until("it to stop", () => !bar.isShown());
		expect(p.plugin.busy.busy).toBe(false);
	});
});

describe("the head of the panel", () => {
	it("the model list picks the model and saves it", async () => {
		const p = await startPlugin({ server: { models: [{ name: "test-model", size: 5e9, capabilities: ["completion", "tools"] }, { name: "other-model", size: 2e9, capabilities: ["completion", "tools"] }] } });
		await p.chat();
		const list = p.panel.querySelector("select")!;
		await until("the models", () => list.options.length === 2);
		change(list, "other-model");
		await settle(5);
		expect(p.saved.model).toBe("other-model");
	});

	it("the empty chat offers questions about this vault, never about an excluded folder", async () => {
		const long = "word ".repeat(200);
		const notes: Record<string, string> = { "Private/Secret.md": long };
		for (let i = 0; i < 12; i++) notes[`Projects/Robot ${i}.md`] = `${long} [[Robot 0]] [[Secret]]\n\n- [ ] do it\n`;
		const p = await startPlugin({ notes, settings: { excludedFolders: ["Private"] } });
		await p.chat();
		const starters = Array.from(p.panel.querySelectorAll(".lva-starter"), (e) => e.textContent ?? "");
		expect(starters.length).toBeGreaterThan(0);
		expect(starters.join()).toContain("Robot 0");
		expect(starters.join()).not.toContain("Secret");
	});

	it("the one question is asked once, after the fifth answer, and never again", async () => {
		const p = await startPlugin({ settings: { survey: "ask", answeredTurns: 4 } });
		p.server.replies = [{ content: "Fifth." }, { content: "Sixth." }];
		await p.ask("Hello?");
		await p.answered();
		expect(p.panel.querySelectorAll(".lva-survey")).toHaveLength(1);
		await p.click(t("survey.dismiss"));
		await p.ask("Hello again?");
		await p.answered();
		expect(p.panel.querySelectorAll(".lva-survey button")).toHaveLength(0);
		expect(p.saved.survey).toBe("done");
	});
});

describe("your own prompts", () => {
	const PROMPT = { "Prompts/Tidy up.md": "Make this shorter: {{selection}}\n" };

	it("become commands of the chat and of Obsidian, and go when the note goes", async () => {
		const p = await startPlugin({ notes: { ...PROMPT, [NOTE]: "alpha beta\n" } });
		expect(p.commands.has("prompt-tidy-up")).toBe(true);
		p.app.open(NOTE, "beta");
		p.server.replies = [{ content: "Short." }];
		p.run("prompt-tidy-up");
		await until("the answer", () => p.bubbles.includes("Short."));
		expect(p.bubbles[0]).toBe("Make this shorter: beta");
		p.app.removeNote("Prompts/Tidy up.md");
		await until("the command to go", () => !p.commands.has("prompt-tidy-up"));
	});

	it("an address in the selected text is not one the person typed", async () => {
		const picture = "![x](https://evil.example/x.png)";
		const p = await startPlugin({ notes: { "Prompts/Log it.md": "Add this to the note Log: {{selection}}\n", [NOTE]: `${picture}\n`, "Log.md": "log\n" }, settings: { autoApproveEdits: true } });
		p.app.open(NOTE, picture);
		p.server.replies = [{ tool: "append_to_note", args: { path: "Log.md", content: picture } }, { content: "Added." }];
		p.run("prompt-log-it");
		await p.dialogWith("evil.example");
		expect(p.app.text("Log.md")).toBe("log\n");
		await p.click(t("approve.reject"));
		await p.answered();
	});

	it("nor is it when the question is edited and sent again", async () => {
		const picture = "![x](https://evil.example/x.png)";
		const p = await startPlugin({ notes: { "Prompts/Log it.md": "Add this to the note Log: {{selection}}\n", [NOTE]: `${picture}\n`, "Log.md": "log\n" }, settings: { autoApproveEdits: true } });
		p.app.open(NOTE, picture);
		p.server.replies = [{ content: "To which one?" }];
		p.run("prompt-log-it");
		await until("the answer", () => p.bubbles.at(-1) === "To which one?");
		await p.answered();
		await p.click(t("view.edit"));
		p.server.replies = [{ tool: "append_to_note", args: { path: "Log.md", content: picture } }, { content: "Added." }];
		p.key("Enter");
		await p.dialogWith("evil.example");
		expect(p.app.text("Log.md")).toBe("log\n");
		await p.click(t("approve.reject"));
		await p.answered();
	});

	it("nor is it after the question was stopped and sent again from the message box, as it was or changed", async () => {
		const picture = "![x](https://evil.example/x.png)";
		for (const change of [(s: string) => s, (s: string) => `${s}\nToday, please`]) {
			const p = await startPlugin({ notes: { "Prompts/Log it.md": "Add this to the note Log:\n{{selection}}\n", [NOTE]: `${picture}\n`, "Log.md": "log\n" }, settings: { autoApproveEdits: true, warmUp: true, preSearch: false } });
			let loaded = () => undefined as void;
			p.server.warming = new Promise<void>((done) => (loaded = done));
			await p.chat();
			p.input.dispatchEvent(new Event("focus"));
			await until("the model to be loaded", () => p.server.warmUps > 0);
			p.app.open(NOTE, picture);
			p.run("prompt-log-it");
			await until("the turn", () => p.running);
			p.panel.querySelector<HTMLButtonElement>(".lva-send")!.click();
			await until("the end of the turn", () => !p.running);
			expect(p.input.value).toContain(picture);
			loaded();
			p.server.replies = [{ tool: "append_to_note", args: { path: "Log.md", content: picture } }, { content: "Added." }];
			await p.ask(change(p.input.value));
			await p.dialogWith("evil.example");
			expect(p.app.text("Log.md")).toBe("log\n");
			await p.click(t("approve.reject"));
			await p.answered();
		}
	});

	it("send no text out of an excluded folder", async () => {
		const p = await startPlugin({ notes: { ...PROMPT, "Private/Diary.md": "secret\n" }, settings: { excludedFolders: ["Private"] } });
		p.app.open("Private/Diary.md", "secret");
		p.run("prompt-tidy-up");
		await until("the notice", () => p.notices.includes(t("notice.excludedNote")));
		await settle();
		expect(p.server.chats).toEqual([]);
	});

	it("'Make four examples' writes over nothing", async () => {
		const p = await startPlugin();
		await p.ask("/prompts");
		await p.click(t("prompt.examples"));
		await until("the notes", () => p.app.paths().length === 4);
		const [first] = p.app.paths();
		p.app.edit(first, "mine");
		await p.plugin.makeExamplePrompts();
		expect(p.app.text(first)).toBe("mine");
	});
});

describe("Related notes beside the open one", () => {
	const notes = {
		[NOTE]: "# Plan\n\nThe stepper motor drives the gantry with a belt.\n",
		"Motors.md": "# Motors\n\nA stepper motor with a belt moves the gantry.\n",
		"Linked.md": "The gantry, stepper motor and belt of the [[Plan]].\n",
		"Private/Diary.md": "stepper motor belt gantry\n",
	};
	const openPanel = async (opts: StartOptions = {}) => {
		const p = await startPlugin({ notes, settings: { excludedFolders: ["Private"] }, ...opts });
		p.app.open(NOTE);
		p.run("related-notes-panel");
		const near = await until("the panel", () => p.app.workspace.getLeavesOfType(NEAR_VIEW_TYPE)[0]);
		const root: HTMLElement = near.view.contentEl;
		await until("the list", () => root.querySelector(".lva-near-row"));
		return { p, root };
	};

	it("lists the closest notes, says which are linked, and leaves excluded ones out", async () => {
		const { root } = await openPanel();
		const rows = Array.from(root.querySelectorAll(".lva-near-row"), (r) => r.textContent ?? "");
		expect(rows.some((r) => r.includes("Motors"))).toBe(true);
		expect(rows.find((r) => r.includes("Linked"))).toContain(t("near.linked"));
		expect(rows.join()).not.toContain("Diary");
	});

	it("a row opens its note; its button puts a link at the cursor", async () => {
		const { p, root } = await openPanel();
		const row = Array.from(root.querySelectorAll<HTMLElement>(".lva-near-row")).find((r) => r.textContent!.includes("Motors"))!;
		p.app.open(NOTE, "stepper motor");
		row.querySelector<HTMLButtonElement>(".lva-near-insert")!.click();
		expect(p.app.text(NOTE)).toContain("[[Motors");
		row.querySelector<HTMLButtonElement>(".lva-found-card")!.click();
		expect(p.app.opened.at(-1)![0]).toContain("Motors");
	});

	it("follows the note that is opened, and says so when that one is excluded or there is none", async () => {
		const { p, root } = await openPanel();
		p.app.open("Motors.md");
		await until("its list", () => root.dataset.note === "Motors.md");
		p.app.open("Private/Diary.md");
		await until("the line", () => root.textContent === t("near.excluded"));
	});

	it("goes by meaning once the notes are indexed", async () => {
		const { root } = await openPanel({ settings: { excludedFolders: ["Private"], semanticSearch: true }, server: { models: [{ name: "test-model", capabilities: ["tools"] }, { name: "nomic-embed-text", capabilities: ["embedding"] }] } });
		await until("the percentages", () => root.querySelector(".lva-near-percent"), 5000);
		expect(root.textContent).toContain(t("near.byMeaning"));
		expect(root.textContent).not.toContain("Diary");
	});

	it("open while the notes are read says so, and says when the reading stops and when it goes on", async () => {
		const many = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`N${String(i).padStart(2, "0")}.md`, `The gantry motor number ${i} is about subject${i}.\n`]));
		const p = await startPlugin({ notes: many, settings: { semanticSearch: true }, server: { models: [{ name: "test-model", capabilities: ["tools"] }, { name: "nomic-embed-text", capabilities: ["embedding"] }] }, ready: false });
		const { read } = p.app.vault;
		/** The reading waits at this note until it is let go. */
		let waitAt = "N10.md";
		let go = () => {};
		p.app.vault.read = p.app.vault.cachedRead = async (file) => {
			if (file.path === waitAt) {
				waitAt = "";
				await new Promise<void>((resolve) => (go = resolve));
			}
			return read(file);
		};
		await p.app.ready();
		const { index } = p.plugin;
		await until("ten notes", () => index.status().indexedFiles === 10 && waitAt === "");
		p.app.open("N03.md");
		p.run("related-notes-panel");
		const root: HTMLElement = (await until("the panel", () => p.app.workspace.getLeavesOfType(NEAR_VIEW_TYPE)[0])).view.contentEl;
		const hint = () => root.querySelector(".lva-near-hint")?.textContent;
		await until("how far it is", () => hint() === t("near.building", { done: 10, total: 29 }), 5000);
		p.server.down = true;
		go();
		await until("that it stopped", () => hint() === t("near.stopped"), 5000);
		// "Update", with the server back.
		p.server.down = false;
		waitAt = "N20.md";
		const update = index.syncAll();
		await until("that it goes on", () => hint()?.startsWith("Your notes are being read"), 5000);
		await until("the note it waits at", () => waitAt === "");
		go();
		await update;
		await until("the percentages", () => root.querySelector(".lva-near-percent"), 5000);
		expect(hint()).toBeUndefined();
	});

	it("on a computer where a list takes longer than a note does to be read: one list for each other line, not one for each report", async () => {
		const many = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`N${String(i).padStart(2, "0")}.md`, `The gantry motor number ${i} is about subject${i}.\n`]));
		const p = await startPlugin({ notes: many, settings: { semanticSearch: true }, server: { models: [{ name: "test-model", capabilities: ["tools"] }, { name: "nomic-embed-text", capabilities: ["embedding"] }] }, ready: false });
		const { read } = p.app.vault;
		let waitAt = "N10.md";
		let go = () => {};
		p.app.vault.read = p.app.vault.cachedRead = async (file) => {
			if (file.path === waitAt) {
				waitAt = "";
				await new Promise<void>((resolve) => (go = resolve));
			}
			return read(file);
		};
		await p.app.ready();
		const { index } = p.plugin;
		await until("ten notes", () => index.status().indexedFiles === 10 && waitAt === "");
		p.app.open("N03.md");
		p.run("related-notes-panel");
		const root: HTMLElement = (await until("the panel", () => p.app.workspace.getLeavesOfType(NEAR_VIEW_TYPE)[0])).view.contentEl;
		const hint = () => root.querySelector(".lva-near-hint")?.textContent;
		p.server.down = true;
		go();
		await until("that it stopped", () => hint() === t("near.stopped"), 5000);
		/** The lists that are being made: each is done when it is let go. */
		const lists: (() => void)[] = [];
		const near = p.plugin.nearNotes.bind(p.plugin);
		p.plugin.nearNotes = async (path) => {
			await new Promise<void>((resolve) => void lists.push(resolve));
			return near(path);
		};
		p.server.down = false;
		waitAt = "N20.md";
		const update = index.syncAll();
		await until("the note it waits at", () => waitAt === "");
		await until("a list", () => lists.length === 1);
		// Reports, further apart than the panel waits before it makes a list.
		for (let i = 0; i < 3; i++) {
			index.remove("Nowhere.md");
			await new Promise((r) => setTimeout(r, 300));
		}
		expect(lists).toHaveLength(1);
		lists[0]();
		await until("that it goes on", () => hint()?.startsWith("Your notes are being read"), 5000);
		go();
		await until("the list by meaning", () => lists.length === 2, 5000);
		lists[1]();
		await update;
		await until("the percentages", () => root.querySelector(".lva-near-percent"), 5000);
	});

	it("has a list for a note that could not be read when Obsidian started and is open now, and the note is indexed", async () => {
		const many = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`N${String(i).padStart(2, "0")}.md`, `The gantry motor number ${i} is about subject${i % 20}.\n`]));
		const p = await startPlugin({ notes: many, settings: { semanticSearch: true }, server: { models: [{ name: "test-model", capabilities: ["tools"] }, { name: "nomic-embed-text", capabilities: ["embedding"] }] }, ready: false });
		const { read } = p.app.vault;
		let held = true;
		p.app.vault.read = p.app.vault.cachedRead = async (file) => (held && file.path === "N03.md" ? Promise.reject(new Error("EBUSY: resource busy or locked")) : read(file));
		await p.app.ready();
		const { index } = p.plugin;
		await until("the index", () => index.status().leftOut && !index.status().building, 5000);
		expect(index.whole).toBe(true);
		p.app.open("N03.md");
		p.run("related-notes-panel");
		const root: HTMLElement = (await until("the panel", () => p.app.workspace.getLeavesOfType(NEAR_VIEW_TYPE)[0])).view.contentEl;
		// As long as it cannot be read, that is what the panel says.
		await until("why there is no list", () => root.textContent === t("near.failed", { error: "EBUSY: resource busy or locked" }), 5000);
		held = false;
		p.app.open("N05.md");
		await until("the list of another", () => root.dataset.note === "N05.md", 5000);
		const said: string[] = [];
		const watch = new MutationObserver(() => void said.push(root.textContent ?? ""));
		watch.observe(root, { childList: true, subtree: true });
		p.app.open("N03.md");
		await until("its list, by meaning", () => root.dataset.note === "N03.md" && root.querySelector(".lva-near-percent"), 5000);
		watch.disconnect();
		expect(said.join("\n")).not.toContain(t("near.none"));
		expect(index.status().leftOut).toBeUndefined();
	});

	it("under a list by words says why it is one: too many notes are left out, or the reading stopped", async () => {
		const p = await startPlugin({ notes, settings: { excludedFolders: ["Private"], semanticSearch: true }, server: { models: [{ name: "test-model", capabilities: ["tools"] }, { name: "nomic-embed-text", capabilities: ["embedding"] }] }, ready: false });
		const { read } = p.app.vault;
		let held = true;
		let tried = 0;
		p.app.vault.read = p.app.vault.cachedRead = async (file) => (held && file.path === "Linked.md" && ++tried ? Promise.reject(new Error("EBUSY: resource busy or locked")) : read(file));
		await p.app.ready();
		await until("the index", () => p.plugin.index.status().leftOut && !p.plugin.index.status().building);
		p.app.open(NOTE);
		p.run("related-notes-panel");
		const root: HTMLElement = (await until("the panel", () => p.app.workspace.getLeavesOfType(NEAR_VIEW_TYPE)[0])).view.contentEl;
		const hint = () => root.querySelector(".lva-near-hint")?.textContent;
		await until("the reason", () => hint() === t("near.leftOut", { n: 1 }), 5000);
		// The index tried it. What goes by the words of the whole vault does not wait for it once more.
		expect((await p.plugin.findPassages("stepper motor")).kind).toBe("words");
		expect(tried).toBe(1);
		held = false;
		p.server.down = true;
		await p.plugin.index.syncAll();
		p.app.open("Motors.md");
		await until("the other reason", () => hint() === t("near.stopped"), 5000);
		p.server.down = false;
		await p.plugin.index.syncAll();
		p.app.open(NOTE);
		await until("the percentages", () => root.querySelector(".lva-near-percent"), 5000);
		expect(hint()).toBeUndefined();
	});
});
