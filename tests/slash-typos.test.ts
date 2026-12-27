import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { HELP_TEXT, SLASH_COMMANDS, commandModel, correctedCommand, matchCommands, namesInVault, nearestCommands, parseSlash, unknownSlash, unknownSlashReply, unusedWords, unusedWordsReply, wordsAfter } from "../src/mentions";
import { MessageQueue } from "../src/message-queue";
import { parseQuizRequest } from "../src/quiz";
import type { ChatMessage } from "../src/types";
import { AgentView } from "../src/view";
import { FakeVault } from "./fakes";

/**
 * 0.12.0: a mistyped command ("/gardn") is answered by the plugin and never reaches the model, the
 * `/` list puts the commands that begin with what was typed first, "/help" is a message of the
 * chat like the other answers of the plugin, and the store description names the servers.
 * No model, no Obsidian: the view's own methods run with the drawing replaced.
 */

const ids = (text: string) => unknownSlash(text)?.nearest.map((c) => c.id);

describe("the / list", () => {
	it("puts the commands that begin with what was typed before those that only contain it", () => {
		// Before 0.12.0 these came in the order of the list: garden-restore between the two, garden-checks first.
		expect(matchCommands("re").map((c) => c.id)).toEqual(["reformat", "related", "review", "garden-restore"]);
		expect(matchCommands("h").map((c) => c.id)).toEqual(["history", "help", "check", "garden-checks", "chats"]);
		expect(matchCommands("u").map((c) => c.id)).toEqual(["undo", "undo-all", "summarize", "quiz"]);
		expect(matchCommands("e")[0]?.id).toBe("edit");
		expect(matchCommands("/RE").map((c) => c.id)).toEqual(["reformat", "related", "review", "garden-restore"]);
		// The commands that came with 0.12.0 are ranked like the others.
		expect(matchCommands("f").map((c) => c.id)).toEqual(["find", "reformat", "garden-forget"]);
		expect(matchCommands("c").map((c) => c.id)).toEqual(["check", "concepts", "chats", "garden-checks"]);
		expect(matchCommands("rel").map((c) => c.id)).toEqual(["related"]);
	});

	it("keeps the order of the list within each group, and loses no command", () => {
		const order = SLASH_COMMANDS.map((c) => c.id);
		for (const q of ["", "g", "e", "r", "n", "garden", "check", "un", "-", "i", "o", "s"]) {
			const got = matchCommands(q).map((c) => c.id);
			const begins = order.filter((id) => id.startsWith(q));
			const contains = order.filter((id) => !id.startsWith(q) && id.includes(q));
			expect(got, q).toEqual([...begins, ...contains]);
		}
		expect(matchCommands("")).toEqual(SLASH_COMMANDS);
		expect(matchCommands("garden").map((c) => c.id)).toEqual(["garden", "garden-forget", "garden-restore", "garden-checks"]);
		expect(matchCommands("check").map((c) => c.id)).toEqual(["check", "garden-checks"]);
		expect(matchCommands("zzz")).toEqual([]);
	});
});

describe("a mistyped command", () => {
	it("is recognised, with the nearest command", () => {
		expect(ids("/gardn")).toEqual(["garden"]);
		expect(ids("/hlep")).toEqual(["help"]);
		expect(ids("/histroy")).toEqual(["history"]);
		expect(ids("/udno")).toEqual(["undo"]);
		expect(ids("/reformt")).toEqual(["reformat"]);
		expect(ids("/format")).toEqual(["reformat"]);
		expect(ids("/summarise")).toEqual(["summarize"]);
		expect(ids("/daly")).toEqual(["daily"]);
		expect(ids("/nw")).toEqual(["new"]);
		expect(ids("/gardenchecks")).toEqual(["garden-checks"]);
		expect(ids("/garden-chekcs")).toEqual(["garden-checks"]);
		expect(ids("/undoall")).toEqual(["undo-all"]);
		expect(ids("/undo_all")).toEqual(["undo-all"]);
	});

	it("knows the commands that came with 0.12.0: they are commands, and a slip in one names it", () => {
		for (const text of ["/find", "/find gantry supply", "/FIND gantry", "/check", "/related", "/Related"]) expect(unknownSlash(text), text).toBeNull();
		expect(parseSlash("/find gantry supply")?.id).toBe("find");
		expect(ids("/fnd")).toEqual(["find"]);
		expect(ids("/fidn gantry supply")).toEqual(["find"]);
		expect(ids("/chek")).toEqual(["check"]);
		expect(ids("/chekc")).toEqual(["check"]);
		expect(ids("/relatd")).toEqual(["related"]);
		expect(ids("/realted")).toEqual(["related"]);
		expect(ids("/relate")).toEqual(["related"]);
		// The beginning of two commands names both, in the order of the list.
		expect(ids("/re")).toEqual(["reformat", "related"]);
		expect(ids("/c")).toEqual(["check", "concepts"]);
	});

	it("names two commands when two are equally near, in the order of the list, and never more", () => {
		expect(ids("/gard")).toEqual(["garden", "garden-forget"]);
		expect(ids("/und")).toEqual(["undo", "undo-all"]);
		expect(ids("/g")).toEqual(["garden", "garden-forget"]);
		expect(ids("/garden-")).toEqual(["garden-forget", "garden-restore"]);
		for (const c of SLASH_COMMANDS) for (let n = 1; n < c.id.length; n++) expect(nearestCommands(c.id.slice(0, n)).length, c.id.slice(0, n)).toBeLessThanOrEqual(2);
	});

	it("falls back to a command that starts alike, only when nothing is nearer", () => {
		expect(ids("/summary")).toEqual(["summarize"]);
		expect(ids("/newchat")).toEqual(["new"]);
		expect(ids("/dailies")).toEqual(["daily"]);
		// A command the word begins with comes before one that only shares four letters with it.
		expect(ids("/undoing")).toEqual(["undo"]);
		expect(ids("/gardening tips, please")).toEqual(["garden"]);
		expect(ids("/helpme")).toEqual(["help"]);
		// "/gardn" is one slip from /garden: /garden-forget, which merely starts alike, is not named with it.
		expect(ids("/gardn")).not.toContain("garden-forget");
	});

	it("is recognised without a near command too, and then none is named", () => {
		expect(ids("/shrug")).toEqual([]);
		expect(ids("/nope")).toEqual([]);
		expect(ids("/me")).toEqual([]);
		expect(ids("/x")).toEqual([]);
		// Two slips in five letters are most of the word: an inbox is not the index.
		expect(ids("/inbox")).toEqual([]);
	});

	it("may be in capitals, end in punctuation, have spaces around it or words after it", () => {
		expect(unknownSlash("/GARDN")).toEqual({ typed: "/GARDN", nearest: SLASH_COMMANDS.filter((c) => c.id === "garden"), more: false });
		expect(unknownSlash("  /gardn  ")?.typed).toBe("/gardn");
		expect(unknownSlash("/help?")).toMatchObject({ typed: "/help?", more: false });
		expect(ids("/help?")).toEqual(["help"]);
		// The command itself with a mark after it: that one, not also the one that starts with it.
		expect(ids("/undo!")).toEqual(["undo"]);
		expect(ids("/garden?")).toEqual(["garden"]);
		expect(ids("/gardn.")).toEqual(["garden"]);
		expect(unknownSlash("/gardn please")).toMatchObject({ typed: "/gardn", more: true });
		expect(unknownSlash("/gardn\tplease")?.more).toBe(true);
		expect(unknownSlash("/summarise: the open note")).toMatchObject({ typed: "/summarise:", more: true });
	});

	it("is not a command that exists", () => {
		for (const c of SLASH_COMMANDS) {
			expect(unknownSlash(c.name), c.name).toBeNull();
			expect(unknownSlash(`${c.name.toUpperCase()} please`), c.name).toBeNull();
			expect(parseSlash(c.name)?.id).toBe(c.id);
		}
	});

	it("is not a path, a date, a lone slash, code, or several lines: those go to the model as before", () => {
		const forTheModel = [
			// paths
			"/home/user/x",
			"/home/user/x is full, what do I delete?",
			"/etc/hosts",
			"/usr/bin/env node",
			"/tmp/x.md",
			"/Projects/Kirin Engine",
			"/Projects/Kirin Engine.md what is the status?",
			"/c/Users/me/vault",
			"/r/obsidian has a thread about this",
			"/notes.md",
			"/guide.md what is in it?",
			"/gardn/",
			"/a/b",
			"/and/or",
			"/~",
			"/.obsidian",
			"/..",
			// dates and numbers
			"/2026",
			"/2026-12-04 what did I write?",
			"/3",
			"/3d printing notes",
			"/10 is a fraction",
			// a lone slash and what is no word
			"/",
			"/ ",
			"/ what is this",
			"//",
			"// todo: fix this",
			"/* a comment */",
			"/-x",
			"/_draft",
			"/#tag",
			"/@someone",
			"/[[Note]] summarise it",
			"/'quoted'",
			'/"quoted"',
			"/(aside)",
			"/?",
			"/...",
			// code and regular expressions
			"/foo.*bar/",
			"/foo/g",
			"/^abc$/",
			"/x=1",
			"/s/foo/bar",
			"/path\\to\\file",
			"/e.g. something",
			"/a+b",
			"/list<int>",
			// a word that is not in Latin letters
			"/über",
			"/привет",
			"/日本語",
			"/été",
			// too long to be a command
			`/${"a".repeat(31)}`,
			// not at the start
			"what is /gardn",
			"run /undo for me",
			"and/or",
			"a /gardn",
			// several lines
			"/gardn\nand a second line",
			"/gardn\r\nand a second line",
			"/note\n\nbuy milk",
			"/help?\nI mean it",
			// nothing
			"",
			"   ",
			"hello",
		];
		for (const text of forTheModel) expect(unknownSlash(text), JSON.stringify(text)).toBeNull();
	});

	it("is not the name of a folder or note of the vault with more words after it", () => {
		const vault = new FakeVault({ "Inbox/a.md": "x", "Projects/Robots/Arm.md": "x", "Todo.md": "x" });
		const inVault = (word: string) => namesInVault(word, vault.listNotes());
		expect(unknownSlash("/Inbox has too many notes, clean it up", inVault)).toBeNull();
		expect(unknownSlash("/inbox has too many notes", inVault)).toBeNull();
		expect(unknownSlash("/Robots what is the status of the arm?", inVault)).toBeNull();
		expect(unknownSlash("/Todo what is left?", inVault)).toBeNull();
		expect(unknownSlash("/arm what is the status?", inVault)).toBeNull();
		// Alone it has the shape of a command, and is answered as one that does not exist.
		expect(unknownSlash("/inbox", inVault)).toMatchObject({ typed: "/inbox", more: false });
		// A word the vault does not have is a mistyped command, with words after it too.
		expect(unknownSlash("/gardn has too many notes", inVault)).toMatchObject({ typed: "/gardn", more: true });
		// A part of a name is not the name.
		expect(unknownSlash("/Robot what is the status?", inVault)).not.toBeNull();
		expect(namesInVault("projects", vault.listNotes())).toBe(true);
		expect(namesInVault("robots", vault.listNotes())).toBe(true);
		expect(namesInVault("a", vault.listNotes())).toBe(true);
		expect(namesInVault("project", vault.listNotes())).toBe(false);
		expect(namesInVault("", vault.listNotes())).toBe(false);
	});

	it("is asked of the vault only when it could be a command with words after it", () => {
		let asked = 0;
		const inVault = () => {
			asked++;
			return false;
		};
		for (const text of ["hello", "/undo", "/home/user/x", "/2026", "/gardn", "/gardn\nmore", "what is /gardn"]) unknownSlash(text, inVault);
		expect(asked).toBe(0);
		unknownSlash("/gardn more", inVault);
		expect(asked).toBe(1);
	});

	it("is answered in one line: no command, the nearest ones, /help", () => {
		expect(unknownSlashReply(unknownSlash("/gardn")!)).toBe("`/gardn` is not a command, so nothing was sent to the model. Did you mean `/garden`? Type `/help` for the list of commands.");
		expect(unknownSlashReply(unknownSlash("/gard")!)).toBe("`/gard` is not a command, so nothing was sent to the model. Did you mean `/garden` or `/garden-forget`? Type `/help` for the list of commands.");
		expect(unknownSlashReply(unknownSlash("/shrug")!)).toBe("`/shrug` is not a command, so nothing was sent to the model. Type `/help` for the list of commands.");
		expect(unknownSlashReply(unknownSlash("/help?")!)).toBe("`/help?` is not a command, so nothing was sent to the model. Did you mean `/help`? Type `/help` for the list of commands.");
		// With words after it, it may have been a message: the answer says how to send it.
		expect(unknownSlashReply(unknownSlash("/shrug what now")!)).toBe(
			"`/shrug` is not a command, so nothing was sent to the model. Type `/help` for the list of commands. If this was a message for the agent, send it again without the slash at the start.",
		);
		for (const text of ["/gardn", "/gard", "/shrug", "/shrug what now"]) expect(unknownSlashReply(unknownSlash(text)!)).not.toContain("\n");
	});
});

describe("the help text", () => {
	const line = (start: string) => HELP_TEXT.split("\n").find((l) => l.startsWith(start)) ?? "";
	const named = (l: string) => Array.from(l.matchAll(/`(\/[a-z-]+)`/g), (m) => m[1]);

	it("says which commands work without the model", () => {
		const without = line("- Without the model");
		expect(named(without)).toEqual(["/find", "/said", "/check", "/garden", "/garden-forget", "/garden-restore", "/garden-checks", "/concepts", "/related", "/history", "/review", "/undo", "/undo-all", "/new", "/prompts", "/chats", "/help"]);
		const chat = line("- With the chat model");
		// "/gists" is named twice on that line: once more in the remark about it.
		expect(Array.from(new Set(named(chat)))).toEqual(["/reformat", "/summarize", "/edit", "/daily", "/quiz", "/gists"]);
		expect(named(line("- With the embedding model"))).toEqual(["/index"]);
	});

	it("is a list of its own, with an empty line before and after it", () => {
		const lines = HELP_TEXT.split("\n");
		const first = lines.findIndex((l) => l.startsWith("- "));
		expect(lines[first - 1]).toBe("");
		expect(lines.slice(first, first + 4).map((l) => l.slice(0, 2))).toEqual(["- ", "- ", "- ", ""]);
	});

	it("puts every command in a group: a new command has to be put in one by hand", () => {
		// When this fails, a command was added or removed. Say in COMMAND_MODEL (src/mentions.ts)
		// whether it asks a model, name it in the guide's paragraph (docs/guide.md) about the message box and in its
		// table of commands, and then change this list: a command that is not in COMMAND_MODEL is
		// listed by /help as working without the model.
		expect(SLASH_COMMANDS.map((c) => `${c.id}: ${commandModel(c) ?? "none"}`)).toEqual([
			"find: none",
			"said: none",
			"reformat: chat",
			"summarize: chat",
			"edit: chat",
			"daily: chat",
			"check: none",
			"garden: none",
			"garden-forget: none",
			"garden-restore: none",
			"garden-checks: none",
			"quiz: chat",
			"concepts: none",
			"related: none",
			"history: none",
			"review: none",
			"undo: none",
			"undo-all: none",
			"new: none",
			"prompts: none",
			"chats: none",
			"gists: chat",
			"index: embedding",
			"help: none",
		]);
	});

	it("names every command, each on one of the three lines", () => {
		const lines = [line("- Without the model"), line("- With the chat model"), line("- With the embedding model")];
		for (const c of SLASH_COMMANDS) expect(lines.filter((l) => named(l).includes(c.name)).length, c.name).toBe(1);
	});

	it("and the guide's paragraph about the message box name every command, in the same groups", () => {
		const guide = readFileSync("docs/guide.md", "utf8");
		const start = guide.indexOf("**Composer.**");
		expect(start).toBeGreaterThan(0);
		const composer = guide.slice(start, guide.indexOf("**While a reply is written.**", start)).replace(/\s+/g, " ");
		for (const c of SLASH_COMMANDS) expect(composer, c.name).toContain(`\`${c.name}\``);
		// Each group is one sentence of that paragraph, and names the commands of its group only.
		const sentence = (opening: string) => {
			const at = composer.indexOf(opening);
			expect(at, opening).toBeGreaterThan(0);
			return composer.slice(at, composer.indexOf(". ", at));
		};
		const groups: [string, "chat" | "embedding" | null][] = [
			["These work without the model", null],
			["These ask the chat model", "chat"],
			["`/index` uses the embedding model", "embedding"],
		];
		for (const [opening, model] of groups) {
			expect(Array.from(new Set(named(sentence(opening)))).sort(), opening).toEqual(
				SLASH_COMMANDS.filter((c) => commandModel(c) === model)
					.map((c) => c.name)
					.sort(),
			);
		}
		// The table of commands names each one too.
		const table = guide.slice(guide.indexOf("### Commands"), guide.indexOf("### How it works"));
		for (const c of SLASH_COMMANDS) expect(table, c.name).toContain(`\`${c.name}\``);
	});
});

interface FakeEl {
	cls: string;
	text: string;
	label: string;
	disabled: boolean;
	children: FakeEl[];
	click(): void;
	createDiv(o?: { cls?: string; text?: string }): FakeEl;
	createEl(tag: string, o?: { cls?: string; text?: string }): FakeEl;
	setAttribute(name: string, value: string): void;
	addEventListener(type: string, fn: () => void): void;
	querySelector(selector: string): null;
}

/** As much of an element as the view's own code touches when it adds a message and its buttons. */
function el(cls = "", text = ""): FakeEl {
	let onClick: (() => void) | null = null;
	const e: FakeEl = {
		cls,
		text,
		label: "",
		disabled: false,
		children: [],
		click: () => onClick?.(),
		createDiv: (o) => {
			const child = el(o?.cls, o?.text);
			e.children.push(child);
			return child;
		},
		createEl: (_tag, o) => e.createDiv(o),
		setAttribute: (name, value) => {
			if (name === "aria-label") e.label = value;
		},
		addEventListener: (type, fn) => {
			if (type === "click") onClick = fn;
		},
		querySelector: () => null,
	};
	return e;
}

interface Harness {
	quiz: null | object;
	running: boolean;
	gardening: boolean;
	quizBusy: boolean;
	queue: MessageQueue;
	pendingImages: string[];
	messagesEl: FakeEl;
	conversation: { id: string; messages: ChatMessage[]; approveAll: boolean };
	plugin: { settings: { excludedFolders: string[] }; busy: { busy: boolean }; vault: FakeVault; checkOllamaOnce(): Promise<void>; saveChat(messages: ChatMessage[], id?: string): void };
	/** What the plugin was given to save, each time. */
	saved: ChatMessage[][];
	/** The markdown the view drew, in order. */
	drawn: string[];
	/** What a button sent as if it had been typed. */
	sent: string[];
	/** Whether the model server was looked for: the first thing a message for the model does. */
	serverChecks: number;
	deliver(item: { text: string; attach: boolean; images: string[] }): Promise<void>;
	mustWait(text: string, images?: number): boolean;
	runSlash(id: string): Promise<void>;
	send(text: string, attach?: boolean): Promise<void>;
}

/**
 * The view's real `deliver`, `mustWait`, `runSlash` and `appendExchange` while a scheduled job has
 * the model: a message that goes on towards the model is put back in the queue, so `queue.list`
 * holds exactly what would have been sent to it.
 */
function view(notes: Record<string, string> = {}): Harness {
	const v = Object.create(AgentView.prototype) as Harness & Record<string, unknown>;
	v.quiz = null;
	v.running = false;
	v.gardening = false;
	v.quizBusy = false;
	v.queue = new MessageQueue();
	v.pendingImages = [];
	v.messagesEl = el("lva-messages");
	v.conversation = { id: "c1", messages: [], approveAll: false };
	v.outcomes = new WeakMap();
	v.usage = null;
	v.saved = [];
	v.drawn = [];
	v.sent = [];
	v.serverChecks = 0;
	v.plugin = {
		settings: { excludedFolders: [] },
		busy: { busy: true },
		vault: new FakeVault(notes),
		checkOllamaOnce: async () => {
			v.serverChecks++;
		},
		saveChat: (messages) => v.saved.push(messages.map((m) => ({ ...m }))),
	};
	v.renderQueue = () => undefined;
	v.renderPending = () => undefined;
	v.scrollToBottom = () => undefined;
	v.renderMarkdown = async (markdown: string) => {
		v.drawn.push(markdown);
	};
	return v;
}

const forModel = (v: Harness) => v.queue.list.map((m) => m.text);
const say = (v: Harness, text: string, images: string[] = []) => v.deliver({ text, attach: true, images });
/** The buttons under the last reply. */
const chips = (v: Harness) => (v.messagesEl.children[v.messagesEl.children.length - 1]?.children ?? []).filter((c) => c.cls === "lva-fixes").flatMap((row) => row.children);

describe("the chat and a mistyped command", () => {
	it("answers it itself: the model is not waited for, asked or looked for", async () => {
		const v = view();
		// The model is taken by a scheduled job; the answer does not wait for it.
		expect(v.mustWait("/gardn")).toBe(false);
		await say(v, "/gardn");
		expect(forModel(v)).toEqual([]);
		expect(v.serverChecks).toBe(0);
		expect(v.drawn).toEqual(["`/gardn` is not a command, so nothing was sent to the model. Did you mean `/garden`? Type `/help` for the list of commands."]);
		// Marked as the plugin speaking about itself: sent on with the next message, but no turn of the conversation.
		expect(v.conversation.messages).toEqual([
			{ role: "user", content: "/gardn", about: true, excluded: "" },
			{ role: "assistant", content: v.drawn[0], about: true },
		]);
		// Saved with the chat, so it is there when the panel is opened again.
		expect(v.saved).toHaveLength(1);
		expect(v.saved[0]).toEqual(v.conversation.messages);
	});

	it("offers the nearest commands as buttons that run them like a typed command", async () => {
		const v = view();
		v.send = async (text: string) => {
			v.sent.push(text);
		};
		await say(v, "/gard");
		const buttons = chips(v);
		expect(buttons.map((b) => b.text)).toEqual(["/garden", "/garden-forget"]);
		expect(buttons[0]!.label).toContain("Suggest vault improvements");
		buttons[1]!.click();
		expect(v.sent).toEqual(["/garden-forget"]);
		expect(buttons[1]!.disabled).toBe(true);
		expect(buttons[0]!.disabled).toBe(false);
	});

	it("draws no button when no command is near", async () => {
		const v = view();
		await say(v, "/shrug");
		expect(v.drawn[0]).toBe("`/shrug` is not a command, so nothing was sent to the model. Type `/help` for the list of commands.");
		expect(chips(v)).toEqual([]);
		expect(forModel(v)).toEqual([]);
	});

	it("sends a path, a date, a lone slash and several lines on to the model", async () => {
		for (const text of ["/home/user/x is full", "/2026", "/", "/ what is this", "/gardn\nsecond line", "/notes.md", "what is /gardn"]) {
			const v = view();
			expect(v.mustWait(text), text).toBe(true);
			await say(v, text);
			expect(forModel(v), text).toEqual([text]);
			expect(v.serverChecks, text).toBe(1);
			expect(v.drawn, text).toEqual([]);
			expect(v.conversation.messages, text).toEqual([]);
		}
	});

	it("sends a message that starts with a folder or note of the vault on to the model", async () => {
		const v = view({ "Inbox/2026-12-01.md": "x", "Todo.md": "x" });
		for (const text of ["/Inbox has too many notes, clean it up", "/todo what is left?"]) {
			expect(v.mustWait(text), text).toBe(true);
			await say(v, text);
		}
		expect(forModel(v).sort()).toEqual(["/Inbox has too many notes, clean it up", "/todo what is left?"]);
		expect(v.drawn).toEqual([]);
		// The same words in a vault without such a folder are a mistyped command.
		const other = view({ "Notes/a.md": "x" });
		expect(other.mustWait("/Inbox has too many notes, clean it up")).toBe(false);
		await say(other, "/Inbox has too many notes, clean it up");
		expect(forModel(other)).toEqual([]);
		expect(other.drawn[0]).toContain("`/Inbox` is not a command");
		expect(other.drawn[0]).toContain("send it again without the slash");
	});

	it("leaves a picture that was attached with the message box, as a command does", async () => {
		const v = view();
		expect(v.mustWait("/gardn", 1)).toBe(false);
		await say(v, "/gardn", ["Attachments/a.png"]);
		expect(v.pendingImages).toEqual(["Attachments/a.png"]);
		expect(forModel(v)).toEqual([]);
		expect(v.drawn).toHaveLength(1);
	});

	it("is answered during a quiz too, where a command is still a command", async () => {
		const v = view();
		v.quiz = {};
		expect(v.mustWait("/gardn")).toBe(false);
		await say(v, "/gardn");
		expect(forModel(v)).toEqual([]);
		expect(v.drawn).toHaveLength(1);
	});

	it("is an answer during a quiz when no command is near: /etc may be what was asked for", async () => {
		for (const text of ["/etc", "/bin", "/dev", "/home", "/tmp", "/proc is the one"]) {
			const v = view();
			v.quiz = {};
			expect(v.mustWait(text), text).toBe(true);
			await say(v, text);
			expect(forModel(v), text).toEqual([text]);
			expect(v.drawn, text).toEqual([]);
			// The same word outside a quiz is a command that does not exist.
			const plain = view();
			expect(plain.mustWait(text), text).toBe(false);
			await say(plain, text);
			expect(forModel(plain), text).toEqual([]);
			expect(plain.drawn, text).toHaveLength(1);
		}
	});

	it("has a button that sends it as a message after all, when words follow the word", async () => {
		const v = view();
		await say(v, "/shrug what now");
		const buttons = chips(v);
		expect(buttons.map((b) => b.text)).toEqual(["Send it as a message"]);
		expect(buttons[0]!.label).toBe("Sends it to the agent without the slash at the start.");
		expect(forModel(v)).toEqual([]);
		buttons[0]!.click();
		// On its way to the model now, without the slash, and not answered a second time.
		expect(forModel(v)).toEqual(["shrug what now"]);
		expect(buttons[0]!.disabled).toBe(true);
		expect(v.drawn).toHaveLength(1);
	});

	it("puts that button after the nearest commands, and not under a word alone", async () => {
		const v = view();
		await say(v, "/summarise: the open note");
		expect(chips(v).map((b) => b.text)).toEqual(["/summarize", "Send it as a message"]);
		chips(v)[1]!.click();
		expect(forModel(v)).toEqual(["summarise: the open note"]);
		const alone = view();
		await say(alone, "/summarise");
		expect(chips(alone).map((b) => b.text)).toEqual(["/summarize"]);
	});

	it("sends the pictures that came with it along, if they still wait at the message box", async () => {
		const v = view();
		await say(v, "/describe this picture", ["Attachments/a.png", "Attachments/b.png"]);
		expect(v.pendingImages).toEqual(["Attachments/a.png", "Attachments/b.png"]);
		// One was taken away again, and another was added for the next message.
		v.pendingImages = ["Attachments/b.png", "Attachments/c.png"];
		chips(v)[0]!.click();
		expect(v.queue.list.map((m) => ({ text: m.text, images: m.images }))).toEqual([{ text: "describe this picture", images: ["Attachments/b.png"] }]);
		expect(v.pendingImages).toEqual(["Attachments/c.png"]);
	});

	it("waits like any message while a reply is being written in this chat", () => {
		const v = view();
		v.running = true;
		expect(v.mustWait("/gardn")).toBe(true);
	});
});

describe("/help", () => {
	it("is a message of the chat: drawn, in the conversation and saved, without the model", async () => {
		const v = view();
		expect(v.mustWait("/help")).toBe(false);
		await say(v, "/help");
		expect(v.drawn).toEqual([HELP_TEXT]);
		expect(v.conversation.messages).toEqual([
			{ role: "user", content: "/help", about: true, excluded: "" },
			{ role: "assistant", content: HELP_TEXT, about: true },
		]);
		// What is saved is what a restart draws again.
		expect(v.saved[v.saved.length - 1]).toEqual(v.conversation.messages);
		expect(v.messagesEl.children.map((c) => c.cls)).toEqual(["lva-msg lva-user", "lva-msg lva-assistant"]);
		expect(v.messagesEl.children[0]!.children[0]!.text).toBe("/help");
		expect(forModel(v)).toEqual([]);
		expect(v.serverChecks).toBe(0);
	});

	it("picked from the list while a reply is being written, waits for it instead of landing inside it", async () => {
		const v = view();
		v.running = true;
		await v.runSlash("help");
		expect(v.drawn).toEqual([]);
		expect(v.conversation.messages).toEqual([]);
		expect(v.queue.list.map((m) => m.text)).toEqual(["/help"]);
		// The reply is done: the queued command is delivered like a typed one.
		v.running = false;
		const next = v.queue.next()!;
		await v.deliver(next);
		expect(v.drawn).toEqual([HELP_TEXT]);
		expect(v.queue.size).toBe(0);
	});
});

describe("a switch for the model at the start of a message", () => {
	it("is not a mistyped command: /no_think and /think are the model's to read", () => {
		for (const text of ["/no_think what did I write about gantry voltage?", "/think", "/nothink summarize the open note", "/NO_THINK", "/think: is 24V enough?"]) expect(unknownSlash(text), text).toBeNull();
		// A word that only looks like one is still answered.
		expect(unknownSlash("/thinking about it")?.typed).toBe("/thinking");
		expect(unknownSlash("/no_thinks")?.typed).toBe("/no_thinks");
	});

	it("reaches the model as it was typed, slash included", async () => {
		const text = "/no_think what did I write about gantry voltage?";
		const v = view();
		expect(v.mustWait(text)).toBe(true);
		await say(v, text);
		expect(forModel(v)).toEqual([text]);
		expect(v.drawn).toEqual([]);
		expect(v.conversation.messages).toEqual([]);
	});
});

describe("the button for the nearest command, when words were typed after the mistyped one", () => {
	const find = SLASH_COMMANDS.find((c) => c.id === "find")!;
	const quiz = SLASH_COMMANDS.find((c) => c.id === "quiz")!;
	const garden = SLASH_COMMANDS.find((c) => c.id === "garden")!;

	it("keeps the words for a command that uses them, and only for that", () => {
		expect(correctedCommand(find, "/fnd gantry voltage")).toBe("/find gantry voltage");
		expect(correctedCommand(find, "  /fnd   gantry   voltage  ")).toBe("/find gantry voltage");
		expect(correctedCommand(find, "/fnd")).toBe("/find");
		// /quiz takes its topic and date from the words after it ("/quiz" alone asks for them in a dialog).
		expect(correctedCommand(quiz, "/quz biology since monday")).toBe("/quiz biology since monday");
		expect(correctedCommand(quiz, "/quz")).toBe("/quiz");
		// A command that takes no words is sent alone.
		expect(correctedCommand(garden, "/gardn now")).toBe("/garden");
		expect(wordsAfter("/fnd gantry voltage")).toBe("gantry voltage");
		expect(wordsAfter("/fnd")).toBe("");
	});

	/** The view with the quiz in the chat and the quiz dialog recorded instead of run. */
	function withQuiz() {
		const v = view();
		const started: [string, number][] = [];
		const dialogs: number[] = [];
		Object.assign(v, { startQuiz: async (text: string, count: number) => void started.push([text, count]) });
		Object.assign(v.plugin, { settings: { quizQuestions: 7, excludedFolders: [] }, startQuiz: async () => void dialogs.push(1) });
		return { v, started, dialogs };
	}

	it("starts the quiz on the words typed after /quiz, and opens the dialog only for /quiz alone", async () => {
		const { v, started, dialogs } = withQuiz();
		await say(v, "/quiz biology since monday");
		expect(started).toEqual([["Quiz me on biology since monday", 7]]);
		expect(dialogs).toEqual([]);
		// What it starts is a quiz request with that topic and date, as if it had been typed in words.
		expect(parseQuizRequest(started[0][0], new Date(2026, 11, 4))).toMatchObject({ topic: "biology", since: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) as string });
		expect(forModel(v)).toEqual([]);
		await say(v, "/quiz");
		await say(v, "/quiz   ");
		expect(started).toHaveLength(1);
		expect(dialogs).toEqual([1, 1]);
	});

	it("runs /quiz with the words that were typed after a mistyped /quiz, not the empty dialog", async () => {
		const { v, started, dialogs } = withQuiz();
		v.send = async (text: string) => {
			v.sent.push(text);
			await say(v, text);
		};
		await say(v, "/quz biology since monday");
		const buttons = chips(v);
		expect(buttons.map((b) => b.text)).toEqual(["/quiz", "Send it as a message"]);
		buttons[0]!.click();
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(v.sent).toEqual(["/quiz biology since monday"]);
		expect(started).toEqual([["Quiz me on biology since monday", 7]]);
		expect(dialogs).toEqual([]);
	});

	it("runs /find with the words that were typed, not /find alone", async () => {
		const v = view();
		v.send = async (text: string) => {
			v.sent.push(text);
		};
		await say(v, "/fnd gantry voltage");
		const buttons = chips(v);
		expect(buttons.map((b) => b.text)).toEqual(["/find", "Send it as a message"]);
		buttons[0]!.click();
		expect(v.sent).toEqual(["/find gantry voltage"]);
	});
});

describe("words typed after /check or /related", () => {
	/** The view with the plugin's two commands recorded instead of run. */
	function withCommands() {
		const v = view();
		const ran: string[] = [];
		Object.assign(v.plugin, {
			checkNote: async () => void ran.push("check"),
			relatedNotes: async () => void ran.push("related"),
			suggestImprovements: async () => void ran.push("garden"),
		});
		return { v, ran };
	}

	it("are recognised for those two commands only", () => {
		expect(unusedWords("/check my essay for typos")).toMatchObject({ command: { id: "check" }, words: "my essay for typos" });
		expect(unusedWords("/related to the last lecture, what did we cover?")?.words).toBe("to the last lecture, what did we cover?");
		expect(unusedWords("/Check   this\nplease")?.words).toBe("this please");
		for (const text of ["/check", "/related  ", "/reformat please", "/find gantry", "/gardn now", "check my essay"]) expect(unusedWords(text), text).toBeNull();
	});

	it("run the command, and say under it that the words were not used, with a button that sends them as a message", async () => {
		for (const [text, id, message] of [
			["/check my essay for typos", "check", "check my essay for typos"],
			["/related to the last lecture, what did we cover?", "related", "related to the last lecture, what did we cover?"],
		] as const) {
			const { v, ran } = withCommands();
			await say(v, text);
			expect(ran, text).toEqual([id]);
			expect(v.drawn, text).toHaveLength(1);
			expect(v.drawn[0], text).toContain(`\`/${id}\` takes no words after it`);
			expect(v.drawn[0], text).toContain(`“${text.slice(id.length + 2)}” was not used`);
			expect(forModel(v), text).toEqual([]);
			// Shown only: the line is no message of the conversation.
			expect(v.conversation.messages, text).toEqual([]);
			const buttons = chips(v);
			expect(buttons.map((b) => b.text), text).toEqual(["Send it as a message"]);
			buttons[0]!.click();
			expect(forModel(v), text).toEqual([message]);
		}
	});

	it("say nothing when the command was typed alone, or is one that never used its words", async () => {
		const { v, ran } = withCommands();
		await say(v, "/check");
		await say(v, "/related");
		await say(v, "/garden please");
		expect(ran).toEqual(["check", "related", "garden"]);
		expect(v.drawn).toEqual([]);
		expect(v.messagesEl.children).toEqual([]);
	});

	it("say it in one line", () => {
		expect(unusedWordsReply(unusedWords("/check my essay for typos")!)).toBe(
			"`/check` takes no words after it, so “my essay for typos” was not used and nothing was sent to the model. If it was a message for the agent, send it without the slash at the start.",
		);
	});

	it("/check, /related and /garden picked from the list while a reply is being written wait for it, and do no work meanwhile", async () => {
		for (const id of ["check", "related", "garden"]) {
			const { v, ran } = withCommands();
			v.running = true;
			await v.runSlash(id);
			expect(ran, id).toEqual([]);
			expect(v.queue.list.map((m) => m.text), id).toEqual([`/${id}`]);
			// The reply is done: the queued command is delivered like a typed one, and runs once.
			v.running = false;
			await v.deliver(v.queue.next()!);
			expect(ran, id).toEqual([id]);
			expect(v.queue.size, id).toBe(0);
		}
		// The same while a fix of /garden has its diff open, or a quiz answer is being graded.
		for (const busy of ["gardening", "quizBusy"] as const) {
			const { v, ran } = withCommands();
			v[busy] = true;
			await v.runSlash("check");
			expect(ran, busy).toEqual([]);
			expect(v.queue.size, busy).toBe(1);
		}
	});
});

describe("the description in the store", () => {
	const description = (file: string) => (JSON.parse(readFileSync(file, "utf8")) as { description: string }).description;

	it("names the servers the plugin works with, in one sentence the store accepts", () => {
		const d = description("manifest.json");
		for (const server of ["Ollama", "LM Studio", "llama.cpp", "Jan"]) expect(d).toContain(server);
		expect(d.length).toBeLessThanOrEqual(250);
		expect(d.endsWith(".")).toBe(true);
		expect(d).not.toMatch(/obsidian/i);
		// One sentence: the only full stops are the one in "llama.cpp" and the last one.
		expect(d.replace("llama.cpp", "").match(/[.!?]/g)).toEqual(["."]);
	});

	it("is the same in the beta manifest and in package.json", () => {
		expect(description("manifest-beta.json")).toBe(description("manifest.json"));
		expect(description("package.json")).toBe(description("manifest.json"));
	});
});
