import { describe, expect, it } from "vitest";
import { Agent, asksAboutOpenNote, looksLikeVaultQuestion, newConversation, type AgentConfig } from "../src/agent";
import { attachMentions, attachedInFull, hasAttachedNotes } from "../src/mentions";
import { namesOpenNote, withoutNoteNames } from "../src/open-note";
import { NOT_IN_PASSAGES, lastExchange } from "../src/quick";
import { ALL_TOOLS } from "../src/tools";
import type { Passage } from "../src/types";
import { FakeOllama, FakeVault, type Scripted } from "./fakes";

/** "What does this note say about the budget?": the note that is open is attached, and answers alone where reading is slow. */

const MEETING = "Meetings/2026-12-20 Kickoff.md";
const NOTES = {
	[MEETING]: "# Kickoff\n\nThe budget is 1,200 euros. How many people come? See [[Projects/Garden]] for every plan.",
	"Projects/Garden.md": "# Garden\n\n## Budget\n\nThe budget note says 400 euros.",
	"Ideas/Sensors.md": "Hall sensors are cheap.",
};
const QUESTION = "What does this note say about the budget?";
const OTHER: Passage = { path: "Projects/Garden.md", heading: "Budget", text: "The budget note says 400 euros.", score: 1 };

const config: AgentConfig = { model: "fake", numCtx: 32768, temperature: 0, keepAlive: "30m", maxIterations: 4, maxToolResultChars: 4000, autoApprove: false, autoContinue: true, extraSystemPrompt: "", citations: "off" };

function setup(turns: Scripted[], o: { speed?: number; cfg?: Partial<AgentConfig>; notes?: Record<string, string>; tools?: typeof ALL_TOOLS } = {}) {
	const vault = new FakeVault(o.notes ?? NOTES);
	vault.activePath = MEETING;
	const ollama = new FakeOllama(turns);
	const searched: string[] = [];
	const agent = new Agent({
		client: ollama.asClient(),
		vault,
		tools: o.tools ?? ALL_TOOLS,
		search: async () => [],
		searchPassages: async (q) => {
			searched.push(q);
			return [OTHER];
		},
		weakMatchBelow: () => 0.5,
		approve: async () => "approve",
		getConfig: () => ({ ...config, ...o.cfg }),
		readSpeed: () => o.speed ?? 150,
	});
	/** Asks as the chat does: with the open note attached when the question is about it. */
	const ask = async (text: string, conv = newConversation(), max = 8000) => {
		const { message } = await attachMentions(text, vault, max, asksAboutOpenNote(text) ? vault.activePath : null);
		let further = 0;
		await agent.run(conv, message, { onLookFurther: () => further++ });
		return { conv, further };
	};
	return { agent, vault, ollama, searched, ask };
}
const last = (o: FakeOllama, n = o.requests.length - 1) => o.requests[n].messages.at(-1)!.content;

describe("which messages are about the open note", () => {
	it("those that name it, with no other note named and no change asked for", () => {
		for (const q of [QUESTION, "What is this note about?", "Explain this note", "Who is mentioned on this page?", "What does the open note say?", "Summarize the current note", "Is the date in this file right?", "What is in this meeting note's last line?", "What does the note I have open say?", "Translate this whole note into German"])
			expect(asksAboutOpenNote(q), q).toBe(true);
		for (const q of ["What did I note about the budget?", "Which notes mention this?", "Is this file format supported?", "What does [[Garden]] say about this note?", "Fix the typos in this note", "Add a summary to this note", "Can you rename this page?", "/check this note", "Do these notes agree?", "What does this mean?"])
			expect(asksAboutOpenNote(q), q).toBe(false);
	});

	it("not one that only quotes the words, and not a long text that was pasted", () => {
		expect(asksAboutOpenNote('What does "read this page first" mean?\n\n"""\nSee this note.\n"""')).toBe(false);
		expect(asksAboutOpenNote(`What do they want?\n${"We wrote to you. ".repeat(40)}You get this page because you signed up.`)).toBe(false);
	});

	it("such a question is none for the search over the whole vault, attached or not", () => {
		expect(looksLikeVaultQuestion(QUESTION, true)).toBe(false);
		expect(looksLikeVaultQuestion("What does the garden note say about the budget?", true)).toBe(true);
	});

	it("what the notes are called and the word 'this' do not decide what kind of question it is", () => {
		expect(withoutNoteNames("What does [[All my lists|the list]] say, and this page?")).toBe("What does the note say, and the note?");
		expect(withoutNoteNames("What is on ![[Plan.png]]?")).toBe("What is on ![[Plan.png]]?");
		expect(namesOpenNote("this note-taking habit")).toBe(false);
		for (const q of ["Which vim command reloads the current file?", "How do I close the current page in Safari?", "How do I save the current file?", "Which key saves the current file?", "Is this page layout good for a poster?", "Why is this file server so slow?", "What is this page speed score?"]) expect(asksAboutOpenNote(q), q).toBe(false);
		for (const q of ["What does the file I have open say?", "Who wrote this file?", "What does my current note say?", "What does the current file say about the budget?", "Summarize the current page", "Summarize the open file", "What is on my open page?", "What are the key points of the current file?", "What open questions are in the current file?", "Which open tasks are in the current file?"]) expect(asksAboutOpenNote(q), q).toBe(true);
		expect(looksLikeVaultQuestion("What does the current file say about the budget?", true)).toBe(false);
		expect(withoutNoteNames("What does the current file say?")).toBe("What does the note say?");
	});
});

describe("a question about the open note", () => {
	it("is asked with that note alone where reading is slow: no tools, no other note, no search", async () => {
		const { ollama, searched, ask } = setup([{ content: `1,200 euros, see [[${MEETING.replace(".md", "")}]].` }]);
		const { conv } = await ask(QUESTION);
		expect(ollama.requests).toHaveLength(1);
		expect(ollama.requests[0].tools).toBeUndefined();
		expect(last(ollama)).toContain("The budget is 1,200 euros.");
		expect(last(ollama)).not.toContain("400 euros");
		expect(last(ollama)).toMatch(new RegExp(`^Passages from my notes:\\n\\n--- Attached note: ${MEETING} ---\\n`));
		// There are no tools in this request, so it does not speak of them.
		expect(last(ollama)).not.toContain("search_passages");
		expect(last(ollama)).toContain(`Question: ${QUESTION}\n\n[State when this message was sent`);
		expect(searched).toEqual([]);
		expect(conv.messages.at(-1)?.quick).toBe(true);
	});

	it("gives the whole assistant the note and no other one on a fast computer", async () => {
		const { ollama, searched, ask } = setup([{ content: "1,200 euros." }], { speed: 4500 });
		await ask(QUESTION);
		expect(ollama.requests).toHaveLength(1);
		expect(ollama.requests[0].tools).toHaveLength(ALL_TOOLS.length);
		expect(last(ollama)).toContain("The budget is 1,200 euros.");
		expect(ollama.requests[0].messages.map((m) => m.role)).toEqual(["system", "user"]);
		expect(searched).toEqual([]);
	});

	it("is not answered from other notes when no note is open, or the open one may not be read", async () => {
		const { vault, ollama, searched, ask } = setup([{ content: "No note is open." }]);
		vault.activePath = null;
		await ask(QUESTION);
		expect(searched).toEqual([]);
		expect(ollama.requests[0].tools).toHaveLength(ALL_TOOLS.length);
		expect(last(ollama)).toContain("No note is currently open");
	});

	it("goes to the whole assistant when the note was too long to attach whole", async () => {
		const { ollama, ask } = setup([{ content: "1,200 euros." }], { notes: { ...NOTES, [MEETING]: `${NOTES[MEETING]}\n${"More of the meeting. ".repeat(500)}` } });
		await ask(QUESTION, undefined, 3000);
		expect(ollama.requests[0].tools).toHaveLength(ALL_TOOLS.length);
		expect(last(ollama)).toContain("[… truncated; use read_note with an offset for the rest]");
	});

	it("goes to the whole assistant for a summary, a list, a question about the vault, and with the setting off", async () => {
		for (const q of ["Summarize this note", "List the people in this note", "Which notes link to this note?", "What else did I write about this page?"]) {
			const { ollama, ask } = setup([{ content: "Done." }]);
			await ask(q);
			expect(ollama.requests[0].tools, q).toHaveLength(ALL_TOOLS.length);
			expect(last(ollama), q).toContain("The budget is 1,200 euros.");
		}
		for (const cfg of [{ quickAnswers: false }, { preSearch: false }]) {
			const { ollama, ask } = setup([{ content: "Done." }], { cfg });
			await ask(QUESTION);
			expect(ollama.requests[0].tools).toHaveLength(ALL_TOOLS.length);
		}
	});

	it("looks further when the note does not hold the answer", async () => {
		const { ollama, ask } = setup([{ content: NOT_IN_PASSAGES }, { content: "It is in the garden plan." }]);
		const { conv, further } = await ask(QUESTION);
		expect(further).toBe(1);
		expect(ollama.requests[1].tools).toHaveLength(ALL_TOOLS.length);
		expect(last(ollama)).toContain("The budget is 1,200 euros.");
		expect(conv.messages.at(-1)?.quick).toBeUndefined();
	});

	it("that asks for a change is left as it was", async () => {
		const { ollama, ask } = setup([{ content: "Done." }]);
		await ask("Fix the typos in this note");
		expect(last(ollama)).toMatch(/^Fix the typos in this note\n\n\[State when/);
		expect(ollama.requests[0].tools).toHaveLength(ALL_TOOLS.length);
	});

	it("an answer that says it read the note is not sent back for a search nobody made", async () => {
		const { ollama, ask } = setup([{ content: "I checked the note: 1,200 euros." }]);
		await ask(QUESTION);
		expect(ollama.requests).toHaveLength(1);
		const whole = setup([{ content: "I searched all notes: nothing." }, { content: "1,200 euros." }], { speed: 4500 });
		await whole.ask(QUESTION);
		expect(whole.ollama.requests).toHaveLength(2);
	});
});

describe("a question with a linked note", () => {
	const linked = "What does [[2026-12-20 Kickoff]] say about the budget?";

	it("gets the short request too, also when the note itself has links, or words of another kind of question", async () => {
		for (const q of [linked, "About [[2026-12-20 Kickoff]]: what does it cost?"]) {
			const { ollama, ask } = setup([{ content: "1,200 euros." }]);
			await ask(q);
			expect(ollama.requests[0].tools, q).toBeUndefined();
			expect(last(ollama)).toContain(`Question: ${q}`);
		}
	});

	it("goes to the whole assistant when the answer stands in other notes, or in the open one that was not attached", async () => {
		for (const q of ["What does this note say about [[2026-12-20 Kickoff]]?", "What links to [[2026-12-20 Kickoff]]?", "Where is [[2026-12-20 Kickoff]] mentioned?", "What did I discuss with [[2026-12-20 Kickoff]]?", "Who mentions [[2026-12-20 Kickoff]]?", "What did I tell [[2026-12-20 Kickoff]]?", "When did I last talk to [[2026-12-20 Kickoff]]?", "What contradicts [[2026-12-20 Kickoff]]?", "What do my other notes say about the topic of [[2026-12-20 Kickoff]]?"]) {
			const { ollama, ask } = setup([{ content: "Done." }, { content: "Done." }]);
			await ask(q);
			expect(ollama.requests[0].tools, q).toHaveLength(ALL_TOOLS.length);
		}
		// What a note mentions stands in it.
		for (const q of ["What does [[2026-12-20 Kickoff]] mention about the budget?", "What is wrong with [[2026-12-20 Kickoff]]?"]) {
			const { ollama, ask } = setup([{ content: "A garden." }]);
			await ask(q);
			expect(ollama.requests[0].tools, q).toBeUndefined();
		}
	});

	it("is sent to the letter as before on a fast computer", async () => {
		const { vault, ollama, ask } = setup([{ content: "1,200 euros." }], { speed: 4500 });
		await ask(linked);
		expect(ollama.requests[0].tools).toHaveLength(ALL_TOOLS.length);
		expect(ollama.requests[0].messages).toHaveLength(2);
		expect(last(ollama).split("\n\n[State when")[0]).toBe(
			`${linked}\n\n(The user attached the following note to this message. They are already read; do not read them again. If they do not fully answer the question, find the rest in the vault with search_passages or by following their wikilinks before saying it is not recorded.)\n\n--- Attached note: ${MEETING} ---\n${await vault.read(MEETING)}\n\n--- From Projects/Garden.md › Budget, which the attached note links to ---\nThe budget note says 400 euros.`,
		);
	});

	it("gets the whole assistant when a note it names is not there in full", async () => {
		for (const q of ["What do [[2026-12-20 Kickoff]] and [[No such note]] say about the budget?", "What do [[Sensors]] and [[2026-12-20 Kickoff]] say about the budget?"]) {
			const { ollama, ask } = setup([{ content: "1,200 euros." }], { notes: { ...NOTES, "Ideas/Sensors.md": "x".repeat(2900) } });
			// (The first note leaves no room for the second one.)
			await ask(q, undefined, 3000);
			expect(ollama.requests[0].tools, q).toHaveLength(ALL_TOOLS.length);
		}
	});

	it("in a later turn: as a question that names its note, not one that leans on what was said", async () => {
		const { ollama, ask } = setup([{ content: "A garden." }, { content: "1,200 euros." }, { content: "Yes." }]);
		const { conv } = await ask("What is [[Projects/Garden]] about?");
		await ask(QUESTION, conv);
		expect(ollama.requests[1].tools).toBeUndefined();
		// The question before it is there without the note that was attached to it.
		expect(ollama.requests[1].messages[1].content).toBe("What is [[Projects/Garden]] about?");
		await ask("Does [[Projects/Garden]] agree with that?", conv);
		expect(ollama.requests[2].tools).toHaveLength(ALL_TOOLS.length);
	});

	it("with Lecture Companion, what was said in a lecture is looked for in its transcript", async () => {
		const tools = [...ALL_TOOLS, { ...ALL_TOOLS[0], name: "lecture_transcript" }];
		const said = setup([{ content: "It." }], { tools });
		await said.ask("What did the professor explain in this note?");
		expect(said.ollama.requests[0].tools).toHaveLength(tools.length);
		const note = setup([{ content: "It." }], { tools });
		await note.ask(QUESTION);
		expect(note.ollama.requests[0].tools).toBeUndefined();
	});
});

describe("the notes attached to a message", () => {
	const vault = new FakeVault({ "A.md": "alpha", "B.md": "beta", "Long.md": "long ".repeat(200) });

	it("the open one joins those that are linked, once, and is left out when it is gone", async () => {
		expect((await attachMentions("What is this note?", vault, 5000, "A.md")).attached).toEqual(["A.md"]);
		expect((await attachMentions("[[A]] and [[B]]", vault, 5000, "A.md")).attached).toEqual(["A.md", "B.md"]);
		expect(await attachMentions("What is this note?", vault, 5000, "Gone.md")).toEqual({ message: "What is this note?", attached: [], unread: [] });
	});

	it("bring along what the notes they link to say, but the open one only what it says itself", async () => {
		const linking = new FakeVault({ "A.md": "alpha, see [[B]]", "B.md": "The supplier is Beta." });
		expect((await attachMentions("Who is the supplier in [[A]]?", linking, 5000)).message).toContain("--- From B.md, which the attached note links to ---");
		expect((await attachMentions("Who is the supplier in this note?", linking, 5000, "A.md")).message).not.toContain("Beta");
	});

	it("are read back from it: all of their text, or nothing when a part is missing", async () => {
		const whole = (await attachMentions("[[A]] and [[B]]", vault, 5000)).message;
		expect(hasAttachedNotes(whole)).toBe(true);
		expect(attachedInFull(whole, vault)).toBe("--- Attached note: A.md ---\nalpha\n\n--- Attached note: B.md ---\nbeta");
		expect(attachedInFull((await attachMentions("[[Long]]", vault, 500)).message, vault)).toBeNull();
		expect(attachedInFull(`${whole}\n\n(The user attached the following image to this message. x)\n\n--- Attached image: a.png ---\nA cat.`, vault)).toBeNull();
		for (const none of ["What is A?", "Look\n\n(The user attached the following image to this message. x)\n\n--- Attached image: a.png ---\nA cat."]) {
			expect(hasAttachedNotes(none)).toBe(false);
			expect(attachedInFull(none, vault)).toBeNull();
		}
	});

	it("are no part of the question a quick answer is given as the one before", () => {
		const messages = [{ role: "user" as const, content: "What is [[A]]?\n\n(The user attached the following note to this message. x)\n\n--- Attached note: A.md ---\nalpha" }, { role: "assistant" as const, content: "Alpha." }];
		expect(lastExchange(messages)[0].content).toBe("What is [[A]]?");
	});
});
