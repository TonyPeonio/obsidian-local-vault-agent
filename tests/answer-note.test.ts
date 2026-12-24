import { beforeEach, describe, expect, it } from "vitest";
import { answerNoteName, answerNoteText, freePath } from "../src/answer-note";
import LocalVaultAgentPlugin from "../src/main";
import { DEFAULT_SETTINGS } from "../src/settings";
import { FakeVault } from "./fakes";
import { Notice } from "./obsidian-mock";

describe("an answer as a note", () => {
	it("is named after the question, without what a file name or a link cannot have", () => {
		expect(answerNoteName("Which voltage did we choose for the gantry?", "2026-12-24")).toBe("Which voltage did we choose for the gantry");
		expect(answerNoteName("What does [[Projects/Chess Robot|the robot]] need from [[Ideas/Plan]]: #parts / tools?", "d")).toBe("What does the robot need from Plan parts tools");
		expect(answerNoteName("..hidden\nand two lines.", "d")).toBe("hidden and two lines");
	});

	it("has a name of bearable length, cut at a word", () => {
		const name = answerNoteName("What did I write about the brownouts of the gantry supply in March and what did we decide about them later on?", "d");
		expect(name).toBe("What did I write about the brownouts of the gantry supply in March and what did");
		expect(answerNoteName("あ".repeat(200), "d")).toHaveLength(80);
	});

	it("is named after the day when the question leaves nothing", () => {
		for (const q of ["", "???", " [[]] ", "..."]) expect(answerNoteName(q, "2026-12-24")).toBe("Answer 2026-12-24");
	});

	it("holds the question as a quote and the answer as it is", () => {
		expect(answerNoteText("Which one?\n\nThe big one.", "24V, see [[Gantry#Decisions]].\n\n- a\n")).toBe("> Which one?\n>\n> The big one.\n\n24V, see [[Gantry#Decisions]].\n\n- a\n");
		expect(answerNoteText(" ", "24V.")).toBe("24V.\n");
	});

	it("never takes the path of a note that is there", () => {
		const there = new Set(["Inbox/A.md", "Inbox/A 2.md"]);
		expect(freePath("Inbox", "A", (p) => there.has(p))).toBe("Inbox/A 3.md");
		expect(freePath("/", "A", (p) => there.has(p))).toBe("A.md");
		expect(freePath("", "B", () => false)).toBe("B.md");
	});
});

describe("saving it", () => {
	beforeEach(() => (Notice.shown = []));

	function plugin(folder: string, refuse = false) {
		const vault = new FakeVault({ "Inbox/Which motor.md": "older" });
		const opened: string[] = [];
		const written: { path: string; before: string; after: string; tool: string; chat: string }[] = [];
		const p = Object.assign(Object.create(LocalVaultAgentPlugin.prototype) as LocalVaultAgentPlugin, {
			app: {
				workspace: { getActiveFile: () => null, openLinkText: async (path: string) => void opened.push(path) },
				fileManager: { getNewFileParent: () => ({ path: folder }) },
			},
			settings: { ...DEFAULT_SETTINGS },
			vault,
			writeWithApproval: async (req: { path: string; before: string; after: string; tool: string }, chat: string) => {
				if (refuse) return false;
				if (folder === "Private") throw new Error("Private is excluded");
				written.push({ ...req, chat });
				return true;
			},
		});
		return { p, opened, written };
	}

	it("goes through the diff into the folder for new notes, and opens", async () => {
		const h = plugin("Inbox");
		await h.p.saveAnswer("Which motor?", "A NEMA 17, see [[Gantry]].", "chat-a", 4);
		expect(h.written).toEqual([expect.objectContaining({ tool: "create_note", path: "Inbox/Which motor 2.md", before: "", after: "> Which motor?\n\nA NEMA 17, see [[Gantry]].\n", chat: "chat-a" })]);
		expect(h.opened).toEqual(["Inbox/Which motor 2.md"]);
	});

	it("opens nothing when the diff is turned down, and says why it failed", async () => {
		const no = plugin("/", true);
		await no.p.saveAnswer("Which motor?", "A NEMA 17.", "chat-a", 4);
		expect(no.opened).toEqual([]);
		expect(Notice.shown).toEqual([]);
		const bad = plugin("Private");
		await bad.p.saveAnswer("Which motor?", "A NEMA 17.", "chat-a", 4);
		expect(bad.opened).toEqual([]);
		expect(Notice.shown).toEqual(["The note could not be written: Private is excluded"]);
	});
});
