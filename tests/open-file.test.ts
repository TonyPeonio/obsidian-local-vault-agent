import { describe, expect, it } from "vitest";
import { Agent, asksAboutOpenFile, newConversation, turnContext, type AgentConfig } from "../src/agent";
import { mentionItems } from "../src/mention-items";
import { attachMentions, attachedInFull, findMentions, hasAttachedNotes, type AttachmentReader } from "../src/mentions";
import { namesOpenFile } from "../src/open-note";
import { hasReadableText } from "../src/readable";
import { ALL_TOOLS, getActiveNote } from "../src/tools";
import type { ToolContext } from "../src/types";
import { FakeOllama, FakeVault, type Scripted } from "./fakes";

/** A PDF or text file that is open, or picked with @: the chat knows it and reads it. */

const PAPER = "Papers/Kinase.pdf";
const TEXT = "--- Page 1 ---\nKinase inhibitors bind the hinge.\n\n--- Page 2 ---\nThe main result is a tenfold gain.";
const NOW = new Date(2026, 8, 20, 12);

function vaultWith(open: string | null = null): FakeVault {
	const vault = new FakeVault({ "Projects/Kinase.md": "# Kinase\n\nSee [[Hinge]].", "Hinge.md": "The hinge gain is small." });
	for (const f of [PAPER, "Papers/Scan.pdf", "Papers/Broken.pdf", "Data/kinase values.csv", "Data/empty.txt", "Pictures/kinase.png"]) vault.seedFile(f);
	vault.activeFile = open;
	return vault;
}
const asked: [string, number][] = [];
const reader = (seesPages = false): AttachmentReader => ({
	seesPages,
	text: async (path, enough) => {
		asked.push([path, enough]);
		if (path === "Papers/Broken.pdf") throw new Error("No password given");
		return { [PAPER]: TEXT, "Papers/Scan.pdf": "--- Page 1 ---\n\n\n--- Page 2 ---\n", "Data/kinase values.csv": "name,value\nA,1", "Data/empty.txt": "" }[path] ?? "?";
	},
});
const HEAD = (what: string) => `\n\n(The user attached the following ${what} to this message. They are already read; do not read them again. If they do not fully answer the question, find the rest in the vault with search_passages or by following their wikilinks before saying it is not recorded.)\n\n`;

describe("the state sent with a message", () => {
	it("names the file that is open in place of a note, and says what reads it", () => {
		expect(turnContext(vaultWith(PAPER), NOW)).toContain(`The user currently has this file open: ${PAPER} (not a note; read_file reads it).`);
		expect(turnContext(vaultWith("Pictures/kinase.png"), NOW)).toContain("The user currently has this file open: Pictures/kinase.png (not a note).");
	});

	it("is what it was with a note open, and with nothing open", () => {
		const vault = vaultWith();
		expect(turnContext(vault, NOW)).toBe("Today is 2026-09-20. No note is currently open in the editor.");
		vault.activePath = "Hinge.md";
		expect(turnContext(vault, NOW)).toBe("Today is 2026-09-20. The user currently has this note open: Hinge.md");
	});

	it("the tool for the open note names the file as well", async () => {
		const ask = (vault: FakeVault) => getActiveNote.execute({}, { vault, maxResultChars: 5000 } as unknown as ToolContext);
		expect(await ask(vaultWith(PAPER))).toBe(`No note is open. The user has the file ${PAPER} open; read_file reads it.`);
		expect(await ask(vaultWith())).toBe("No note is currently open in the editor.");
	});
});

describe("a PDF or text file named in a message", () => {
	it("is attached with its text", async () => {
		const vault = vaultWith();
		const question = `What is the main result of [[${PAPER}]]?`;
		const { message, attached, unread } = await attachMentions(question, vault, 5000, null, reader());
		expect(message).toBe(`${question}${HEAD("file")}--- Attached file: ${PAPER} ---\n${TEXT}`);
		expect([attached, unread]).toEqual([[PAPER], []]);
		expect(hasAttachedNotes(message)).toBe(true);
		expect(attachedInFull(message, vault)).toBe(`--- Attached file: ${PAPER} ---\n${TEXT}`);
	});

	it("by its name alone, in any case, with a page, and next to a note", async () => {
		const vault = vaultWith();
		expect(findMentions("[[Kinase.pdf#page=2]] [[kinase values.csv|values]]", vault).map((m) => m.path)).toEqual([PAPER, "Data/kinase values.csv"]);
		const { message, attached } = await attachMentions("Compare [[Kinase]] with [[Kinase.pdf]]", vault, 5000, null, reader());
		expect(attached).toEqual(["Projects/Kinase.md", PAPER]);
		expect(message).toContain(HEAD("notes and files"));
		expect(attachedInFull(message, vault)).toContain("tenfold");
	});

	it("too long for the room there is, is cut with the place to go on from, and no more of it is asked for", async () => {
		asked.length = 0;
		const vault = vaultWith();
		const { message } = await attachMentions(`[[${PAPER}]] and [[Data/empty.txt]] and [[Hinge]]`, vault, 60, null, reader());
		expect(message).toBe(`[[${PAPER}]] and [[Data/empty.txt]] and [[Hinge]]`);
		const long = "x".repeat(3000);
		const cut = (await attachMentions(`[[${PAPER}]] and [[Hinge]]`, vault, 1000, null, { seesPages: false, text: async (_, enough) => long.slice(0, enough + 50) })).message;
		expect(cut.endsWith(`--- Attached file: ${PAPER} ---\n${"x".repeat(1000)}\n[… truncated; use read_file with offset 1000 for the rest]`)).toBe(true);
		expect(attachedInFull(cut, vault)).toBeNull();
		await attachMentions(`[[${PAPER}]]`, vault, 1234, null, reader());
		expect(asked).toEqual([[PAPER, 1234]]);
	});

	it("without a text, or that cannot be read, is said to be so", async () => {
		const vault = vaultWith();
		for (const [path, sees, line] of [
			["Papers/Scan.pdf", false, "It has no text that can be taken out (it may be a scan)."],
			["Papers/Scan.pdf", true, "It has no text that can be taken out (it may be a scan). read_image reads its pages (path, page)."],
			["Papers/Broken.pdf", false, "It could not be read: No password given"],
			["Data/empty.txt", true, "It is empty."],
		] as const) {
			const { message, attached, unread } = await attachMentions(`What is in [[${path}]]?`, vault, 5000, null, reader(sees));
			expect(message).toBe(`What is in [[${path}]]?\n\n(The user attached the following file to this message.)\n\n--- File without its text: ${path} ---\n${line}`);
			expect([attached, unread]).toEqual([[], [path]]);
			expect(attachedInFull(message, vault)).toBeNull();
		}
		const both = await attachMentions(`Is [[Hinge]] in [[Papers/Scan.pdf]]?`, vault, 5000, null, reader());
		expect(both).toMatchObject({ attached: ["Hinge.md"], unread: ["Papers/Scan.pdf"] });
		expect(attachedInFull(both.message, vault)).toBeNull();
	});

	it("with one scanned page among others is not all there", async () => {
		const vault = vaultWith();
		const { message } = await attachMentions(`What is in [[${PAPER}]]?`, vault, 5000, null, { seesPages: true, text: async () => "--- Page 1 ---\nWords.\n\n--- Page 2 ---\n\n\n--- Page 3 ---\nMore." });
		expect(message).toContain("More.");
		expect(attachedInFull(message, vault)).toBeNull();
	});

	it("a picture, a recording and a file that is not there are no text to attach", async () => {
		const vault = vaultWith();
		for (const link of ["[[Pictures/kinase.png]]", "[[Gone.pdf]]", "![[kinase.png]]"]) expect((await attachMentions(link, vault, 5000, null, reader())).message).toBe(link);
		expect(["a.pdf", "a.PDF", "b/c.txt", "a.srt"].every(hasReadableText)).toBe(true);
		expect(["a.png", "a.md", "a", "Release 2.0", "a.zip", "a.pdf.md"].some(hasReadableText)).toBe(false);
	});
});

describe("the open file in a question", () => {
	it("is meant by these words, and not by those", () => {
		for (const yes of ["What is this paper's main result?", "Summarize this PDF", "what does the open document say?", "Who wrote the paper I have open?", "What are these slides about?", "Explain this file"]) expect(namesOpenFile(yes), yes).toBe(true);
		for (const no of ["What is this note about?", "Which paper did I read last week?", "What is this file format?", "What is a paper?", "this"]) expect(namesOpenFile(no), no).toBe(false);
		expect(asksAboutOpenFile("Put the result of this paper into a new note")).toBe(false);
		expect(asksAboutOpenFile("Is this paper about the same as [[Hinge]]?")).toBe(false);
	});
});

describe("the list under @", () => {
	const vault = vaultWith();
	const keys = (q: string) => mentionItems(q, vault.listNotes(), () => vault.listAttachments()).map((i) => i.key);

	it("has the PDFs and text files that match, after the notes, once something is typed", () => {
		expect(keys("kinase")).toEqual(["Projects/Kinase", "Data/kinase values.csv", PAPER]);
		expect(mentionItems("kinase.p", vault.listNotes(), () => vault.listAttachments())).toEqual([{ key: PAPER, title: "Kinase.pdf", detail: "Papers" }]);
		expect(keys("papers/")).toEqual(expect.arrayContaining([PAPER, "Papers/Scan.pdf", "Papers/Broken.pdf"]));
		expect(keys("")).toEqual(["Hinge", "Projects/Kinase"]);
	});

	it("leaves room for them where many notes have the name", () => {
		const many = new FakeVault(Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`Kinase ${i}.md`, "x"])));
		many.seedFile(PAPER);
		many.seedFile("Papers/Kinase [draft].pdf");
		const items = mentionItems("kinase", many.listNotes(), () => many.listAttachments()).map((i) => i.key);
		expect(items).toHaveLength(8);
		expect(items[7]).toBe(PAPER);
	});
});

describe("a question with a file attached", () => {
	const config: AgentConfig = { model: "fake", numCtx: 32768, temperature: 0, keepAlive: "30m", maxIterations: 6, maxToolResultChars: 6000, autoApprove: false, autoContinue: true, extraSystemPrompt: "", citations: "blocks" };
	async function ask(turns: Scripted[], speed: number, text = TEXT) {
		const vault = vaultWith(PAPER);
		const ollama = new FakeOllama(turns);
		const searches: string[] = [];
		const agent = new Agent({
			client: ollama.asClient(),
			vault,
			tools: ALL_TOOLS,
			search: async () => [],
			searchPassages: async (q) => (searches.push(q), [{ path: "Hinge.md", heading: "", crumb: "", text: "The hinge gain is small.", score: 0.9 }]),
			approve: async () => "reject",
			getConfig: () => config,
			readSpeed: () => speed,
		});
		const conv = newConversation();
		const { message } = await attachMentions("What is this paper's main result?", vault, 5000, PAPER, { seesPages: false, text: async () => text });
		await agent.run(conv, message, {});
		return { ollama, searches, conv };
	}

	it("is not searched for in the notes, and names the file as its source", async () => {
		const { ollama, searches, conv } = await ask([{ content: "The main result is a tenfold gain." }], 4500);
		expect(searches).toEqual([]);
		expect(ollama.requests).toHaveLength(1);
		expect(ollama.requests[0].tools?.length).toBe(ALL_TOOLS.length);
		expect(conv.messages.at(-1)?.content).toBe(`The main result is a tenfold gain.\n\nSources: [[${PAPER}]]`);
	});

	it("is a quick one where reading is slow, when all of the file is there", async () => {
		const whole = await ask([{ content: "A tenfold gain." }], 100);
		expect(whole.ollama.requests[0].tools).toBeUndefined();
		expect(whole.ollama.requests[0].messages.at(-1)?.content).toContain(TEXT);
		expect(whole.conv.messages.at(-1)?.quick).toBe(true);
		const part = await ask([{ content: "A tenfold gain." }], 100, "x".repeat(9000));
		expect(part.ollama.requests[0].tools?.length).toBe(ALL_TOOLS.length);
	});
});
