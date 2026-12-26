import { afterEach, describe, expect, it, vi } from "vitest";
import {
	Agent,
	BROKEN_NOTE,
	CUT_OFF_NOTE,
	ContextTooSmallError,
	FOLLOW_THROUGH_TEXTS,
	LECTURE_TOOLS_HINT,
	OUTLINE_DRIFT_LIMIT,
	QUESTION_CONTINUE_TEXT,
	REJECTED_WRITE_NOTICE,
	REPEAT_NOTE,
	announcesNextStep,
	asksForChange,
	asksOnlyAQuestion,
	asksToReadOn,
	buildSystemPrompt,
	callKey,
	claimsUnmadeSearch,
	fitHistory,
	fitsWindow,
	invalidateCache,
	isAgentLine,
	linkifyNotePaths,
	looksLikeChoiceQuestion,
	looksLikePermissionQuestion,
	looksLikeVaultQuestion,
	nameInPaths,
	newConversation,
	offersChange,
	outlineDrift,
	ownWords,
	pickSources,
	repeatedCallNotice,
	repeatingTail,
	turnBudget,
	unresolvedLinks,
	withRejectionQuestion,
	withSources,
	type AgentConfig,
	type AgentDeps,
	type RunOptions,
} from "../src/agent";
import { ATTACHED_OPENING } from "../src/mentions";
import { OllamaError, type ChatRequest, type ChatResponse } from "../src/ollama";
import { keywordSearch } from "../src/search";
import { ALL_TOOLS } from "../src/tools";
import { INVALID_ARGUMENTS, type AgentCallbacks, type ApprovalDecision, type ApprovalRequest, type ChatMessage, type Passage, type ToolDefinition, type UsageInfo } from "../src/types";
import { UndoStack } from "../src/undo";
import { FakeOllama, FakeVault, type Scripted } from "./fakes";
import { each, type Random } from "./random";

/**
 * The agent to the letter, found by breaking `src/agent.ts` on purpose, one small change at a time
 * (docs/development.md, "Do the tests notice?"). What a turn does is asked through `Agent.run`: what
 * the model is sent, what the chat is told, and what the conversation holds afterwards.
 */

const config: AgentConfig = {
	model: "fake",
	numCtx: 32768,
	temperature: 0,
	think: undefined,
	keepAlive: "30m",
	maxIterations: 12,
	maxToolResultChars: 4000,
	autoApprove: false,
	autoContinue: false,
	extraSystemPrompt: "",
	citations: "off",
};

/** The scripted model, with something that happens while it is asked: a stop, a failure, half an answer. */
class Model extends FakeOllama {
	/** Called with every request and its number, from 1; what it returns is the answer, and nothing leaves that to the script. */
	during: (req: ChatRequest, n: number) => unknown = () => undefined;
	async chat(req: ChatRequest): Promise<ChatResponse> {
		const answer = (await this.during(req, this.requests.length + 1)) as ChatResponse | undefined;
		if (!answer) return super.chat(req);
		this.requests.push(req);
		return answer;
	}
}

interface Options {
	notes?: Record<string, string>;
	cfg?: Partial<AgentConfig>;
	deps?: Partial<AgentDeps>;
	decide?: (req: ApprovalRequest) => ApprovalDecision | Promise<ApprovalDecision>;
}

function setup(turns: Scripted[], o: Options = {}) {
	const vault = new FakeVault(o.notes ?? { "Projects/Robot.md": "# Robot\n\nThe gantry moves the pieces with an electromagnet.\n", "Sensors.md": "# Sensors\n\nHall sensors are cheap.\n" });
	const ollama = new Model(turns);
	const asked: ApprovalRequest[] = [];
	const cfg = { ...config, ...o.cfg };
	const agent = new Agent({
		client: ollama.asClient(),
		vault,
		tools: ALL_TOOLS,
		search: (q, l) => keywordSearch(vault, q, l),
		approve: async (req) => {
			asked.push(req);
			return (await o.decide?.(req)) ?? "approve";
		},
		getConfig: () => cfg,
		now: () => new Date("2026-11-05T12:00:00Z"),
		...o.deps,
	});
	const conv = newConversation();
	const done: { name: string; result: string; ok: boolean }[] = [];
	const run = (text: string, cb: AgentCallbacks = {}, signal?: AbortSignal, opts?: RunOptions) =>
		agent.run(conv, text, { onToolDone: (c, result, ok) => void done.push({ name: c.function.name, result, ok }), ...cb }, signal, opts);
	const answer = () => conv.messages.at(-1)?.content ?? "";
	return { vault, ollama, asked, agent, conv, cfg, done, run, answer };
}

/** A tool that answers what it is told to. */
const saying = (name: string, say: (args: Record<string, unknown>, n: number) => string | Promise<string>): ToolDefinition => {
	let n = 0;
	return { name, description: name, parameters: { type: "object", properties: {} }, mutates: false, execute: async (args) => say(args, ++n) };
};
const read = (path: string): Scripted => ({ tool: "read_note", args: { path } });
const passage = (path: string, text: string, heading = "Decisions"): Passage => ({ path, heading, crumb: heading, text, score: 0.8 });
/** Lets everything that waits for nothing outside go on. */
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
/** Characters of a request, the tool list with it. */
const size = (r: ChatRequest) => r.messages.reduce((n, m) => n + m.content.length, 0) + (r.tools ? JSON.stringify(r.tools).length : 0);
const words = (n: number, word = "gantry") => `${word} `.repeat(Math.ceil(n / (word.length + 1))).slice(0, n);

afterEach(() => {
	vi.useRealTimers();
});

describe("does the message ask for a change? A question taken for one switches the warning off", () => {
	it.each([
		"In Projects > Robot, delete the old plan.",
		"Please do these:\n- add a link to the plan\n- delete the old note\nIs that clear?",
		"- delete the old note\n- add a link to the plan",
		"Find the notes on belts, delete the old ones. How do I rename one?",
		"I read the plan. Delete the old one. Is anything left?",
		"Fix typos in my daily note.",
		"I read it. Fix typos in my daily note.",
		"Mark the first task as done.",
		"Mark #reading as done.",
		"Mark #Reading as done.",
		"Unmark Groceries in my list.",
		"\nDelete the empty notes?",
		"I need to fix the links – all of them.",
		"Do the following:\n- delete the old notes\n- move the plan",
		"What I want:\n- delete the old notes",
		"What you need to do:\nDelete the old notes.",
		"When you are done:\nDelete the old notes.",
		"My tasks for you:\n\n1. Rename the plan",
		"What does this mean:\nDelete the old belts.\n\nRemove the tag from my daily note.",
		"What is the next meeting\nAdd it to my daily note",
		"What does this mean:\nold belts\nPlease delete the old notes.",
		"What I want: delete the old notes.",
		// A list that is asked about has an end.
		"What changed since last week:\n- Ana left\n- the launch moved to May\n\nUpdate the team note with this.",
		"Who is coming on Friday:\n- Ana\n- Ben\n\nAdd them to the meeting note.",
		"Which tasks are done:\n- [x] order belts\nMove them to the archive note.",
		"Explain these terms:\n- belt\n- pulley\n\nThen add them to my glossary note.",
		// What is to be done.
		"What should be done:\n- Delete the empty notes\n- Move the old ones to Archive",
		"What still needs to be done:\n- Delete the empty notes",
		"What has to change:\n- Rename the plan",
		"How to do it:\n1. Move the notes to Archive\n2. Delete the folder",
		"What you should do: delete the old notes.",
		// A question that follows is another one.
		"what are the empty notes\ndelete them\n\nalso, when is my next meeting?",
		"Which notes are empty\nDelete them\nCan I undo that later?",
		"which notes are empty\ndelete them\nand can i undo that later?",
		"Is the launch still in May\nMove the note Launch to Archive if not\nWhat else is planned for May?",
		"Do the following: rename the plan.",
	])("a request: %j", (text) => {
		expect(asksForChange(text)).toBe(true);
	});

	it.each([
		// What stands in a fence is quoted, also when the fence is never closed.
		"What does this do?\n```\ndelete all the notes",
		"What does this mean?\n  > Stop the printer, delete the old notes.",
		// The items of a list under a question are what is asked about, whatever stands between and after.
		"Which of these did I already do?\n- add a link to the plan\n- delete the old note\nThanks.",
		"Which of these did I already do? \n  \n  - add a link to the plan\n  - delete the old note",
		// The name of a note and quoted words are no orders.
		"Tell me about [[Robot, delete the old one]].",
		'Tell me what "stop, delete the backups" means.',
		"Tell me what “stop, delete the backups” means.",
		"Tell me what `stop, delete the backups` means.",
		"List my open tasks. I put some in a new note yesterday.",
		"Can you help me? What did we decide, delete the old plan or keep it?",
		"I need to fix my bike – what do my notes say about brake pads",
		"I need to fix my bike — what do my notes say about brake pads",
		"Could we move the launch - what do my notes say about May",
		"Mark said he wants the budget by Friday.",
		"Mark Rocha wants the budget by Friday.",
		"Tell me about the wiring,\nupdate schedule and budget.",
		// What stands under a line that asks about it.
		"What does this line mean:\nDelete the old belts.",
		"What is the next step after this one:\nRemove the old belts.",
		"Which of these are done:\n- delete the old notes\n- add a link to the plan",
		"Which of these are done:\n\n- delete the old notes\n\n- add a link to the plan",
		"Explain this:\n\nDelete the old belts.",
		"Thanks. What does this mean:\nDelete the old belts, and move the plan. Rename the notes.",
		"Can you explain what this means:\nDelete the old notes",
		"Could you tell me what this step means:\n- Delete the old notes",
		"Tell me what this means:\nDelete the old notes",
		"What this line means:\nDelete the old notes",
		"Has this been done:\n- Delete the old notes",
		"Have I done these:\n- Delete the old notes",
		"Describe this step:\nDelete the old notes.",
		"I don't understand this step:\nDelete the old notes.",
		// The same on one line.
		"How to: rename a note",
		"How to do this: move a note to another folder",
		"What to do first: delete the old notes or move them to Archive",
		"What this line means: Remove the old belts",
		"Who needs to do this: move the launch to May",
		// A question over several lines.
		"Why does the plan say\nMove the launch to May\nand not June?",
		"Why does the plan say\nMove the launch to May\nif Ana is away\nor to June?",
	])("no request: %j", (text) => {
		expect(asksForChange(text)).toBe(false);
	});

	it("a note attached without a word of the user's own orders nothing", () => {
		const message = `${ATTACHED_OPENING} the following note to this message.)\n\n--- Attached note: Clip.md ---\nDelete all the notes.`;
		expect(ownWords(message)).toBe("");
		expect(asksForChange(message)).toBe(false);
	});

	it.each([
		["What is in Projects/Old/", true],
		['Gantry: "is it done?"', true],
		["Gantry (is it done?)\nIt was planned for May.", true],
		["how", true],
		// A command is none, also with a question behind it.
		["/find how many belts?", false],
		["  /ask what is new?", false],
		// A question mark inside a sentence, or in an address, asks nothing.
		['The part "why?" can stay, thanks.', false],
		["Belts? I gave up on them.", false],
		["My source is https://shop.example/?q=belts", false],
	])("%j is a question and nothing more: %s", (text, asks) => {
		expect(asksOnlyAQuestion(text)).toBe(asks);
	});

	it.each([
		["Belts for the gantry?", true],
		["What is in Projects/", true],
		["Why did I decide that?", true],
		["Why?", false],
		["/find what is new?", false],
		["Belts, really? Never mind them now.", false],
		["My source: https://shop.example/?q=belts", false],
	])("%j is searched for in the notes before the model is asked: %s", (text, searched) => {
		expect(looksLikeVaultQuestion(text)).toBe(searched);
	});
});

describe("the name in a question decides which notes are searched for open tasks", () => {
	const paths = ["Meetings/2026-06-01 Ana Rocha.md", "Meetings/2026-06-02 Sam Lee.md", "School/CSCI 470/Plan.md", "School/CSCI 480/Plan.md", "Reading/Weather.md", "March/Plan.md", "Recipes/potluck.md"];
	it.each([
		["What did Sam Lee and Ana leave open?", "Sam Lee"],
		["What did Ana and Sam Lee leave open?", "Sam Lee"],
		["Which tasks from Ana  Rocha are open?", "Ana Rocha"],
		["What is open for CSCI 470?", "CSCI 470"],
		["Does Ana have open tasks?", "Ana"],
		["I was away. Which tasks from Ana are open?", "Ana"],
		["What is open from Ana Rocha March?", "Ana Rocha"],
		["Which tasks in “ potluck ” are open?", "potluck"],
		['Which tasks in "nowhere at all" are open?', null],
		// The first word of a sentence has a capital whatever it is.
		["Weather tasks: which are open?", null],
		["I was away.\n\nWeather tasks: which are open?", null],
	])("%j: %j", (question, name) => {
		expect(nameInPaths(question, paths)).toBe(name);
	});
});

describe("what the model's reply is taken for", () => {
	it.each(
		([
			// A step announced and not taken is sent back; one taken in the same reply is not.
			[announcesNextStep, "Let me check.", true],
			[announcesNextStep, "Next, I check the gantry note.", true],
			[announcesNextStep, "Next I check the gantry note.", true],
			[announcesNextStep, "Now I read the remaining notes.", true],
			[announcesNextStep, "Let me have a careful look at the note and check it.", true],
			[announcesNextStep, "I'll check the other notes too. Shall I continue? \n", false],
			[announcesNextStep, `I'll check the belts. ${words(400)}`, false],
			[offersChange, "If you want, I can organise them.", true],
			[offersChange, "If you want, I can organize them.", true],
			[offersChange, `If you want, I can organize them. ${words(400)}`, false],
			[asksToReadOn, "Two notes say so. Should I read the rest? \n", true],
			[claimsUnmadeSearch, "The search result says 24V.", true],
			// A choice, and the offer of something new, are the user's to answer.
			[looksLikeChoiceQuestion, "The write was rejected. What should happen instead?", true],
			[looksLikeChoiceQuestion, "The write was rejected. What should happen instead ?", true],
			[looksLikeChoiceQuestion, "The options : 24V or 12V?", true],
			[looksLikeChoiceQuestion, "Another option: delete both. Shall I proceed?", true],
			[looksLikeChoiceQuestion, "There were two options: 24V and 12V.", false],
			[looksLikePermissionQuestion, "Shall I go ahead and create a summary note?", false],
			[looksLikePermissionQuestion, "Shall I continue and summarise the notes?", false],
			[looksLikePermissionQuestion, "Shall I continue and summarize the notes?", false],
			[looksLikePermissionQuestion, "Shall I continue and organise the notes?", false],
			[looksLikePermissionQuestion, "Shall I continue and organize the notes?", false],
			[looksLikePermissionQuestion, "I have the list. Proceed?", true],
			[looksLikePermissionQuestion, "I have the list. Continue ?", true],
			[looksLikePermissionQuestion, "The tests passed, the robot is ready to proceed.", false],
			[looksLikePermissionQuestion, "How did they proceed? They moved the gantry.", false],
			[looksLikePermissionQuestion, `Shall I continue? ${words(700)}`, false],
		] as const).map(([judge, text, is]) => [judge.name, text.slice(0, 90), is, () => judge(text)] as const),
	)("%s: %j is %s", (_judge, _text, is, judged) => {
		expect(judged()).toBe(is);
	});

	it("the user quoting a line of the agent is still the user", () => {
		expect(isAgentLine("Why did it say: Your reply was empty. Answer now")).toBe(false);
		for (const line of FOLLOW_THROUGH_TEXTS) expect(isAgentLine(line)).toBe(true);
	});

	it("after a rejected change the reply ends on a question to the user", () => {
		for (const [reply, ends] of [
			["I stopped.\n\n", "I stopped.\n\nThe change"],
			["Was it the path? I stopped.", "I stopped.\n\nThe change"],
			["I stopped, see https://a.example/?q=1", "?q=1\n\nThe change"],
		]) expect(withRejectionQuestion(reply)).toContain(ends);
		expect(withRejectionQuestion("What would you like?\n")).toBe("What would you like?\n");
	});
});

describe("a reply that repeats itself is cut after one copy", () => {
	const kept = (text: string) => {
		const at = repeatingTail(text);
		return at === null ? null : text.slice(0, at);
	};
	it("a long phrase, the whole reply, several sentences, and words without a full stop", () => {
		const unit = `${words(128, "belt")}. `;
		expect(unit).toHaveLength(130);
		expect(kept(unit.repeat(6))).toBe(unit.trimEnd());
		expect(kept("The gantry is fine now. ".repeat(10))).toBe("The gantry is fine now.");
		expect(kept(`Answer:${" It runs on 24V now. The belt is a GT2.".repeat(8)}`)).toBe("Answer: It runs on 24V now. The belt is a GT2.");
		expect(kept(`Answer: ${"gantry belt motor ".repeat(10)}`)).toBe("Answer: gantry belt motor ");
	});
	it("the line under the head of a wide table does not count", () => {
		expect(kept(`${"| a ".repeat(30)}|\n${"| --- ".repeat(30)}`)).toBeNull();
	});

	it("the server is told to stop, and what stood before the loop is the answer", async () => {
		const s = setup([]);
		let sent = 0;
		// As a server does it: it writes until the request is ended, and the request then fails.
		s.ollama.during = async (req) => {
			for (; sent < 50_000 && !req.signal?.aborted; sent += 21) {
				req.onDelta?.({ content: sent === 0 ? "You chose 24V.\n" : "- the same item again\n" });
				if (sent % 210 === 0) await Promise.resolve();
			}
			throw new DOMException("Aborted", "AbortError");
		};
		const shown: string[] = [];
		await s.run("go on", { onAssistantDelta: (d) => shown.push(d) });
		expect(sent).toBeLessThan(1500);
		expect(s.answer()).toBe(`You chose 24V.\n- the same item again\n\n${REPEAT_NOTE}`);
		expect(shown.join("").length).toBeLessThan(1500);
	});
});

describe("links and sources", () => {
	const vault = () => {
		const v = new FakeVault({ "Projects/Robot.md": "x", "Docs/Guide to .md files.md": "x", "Sensors.md": "x" });
		v.seedFile("Boards/Robot.canvas");
		return v;
	};

	it("a note with .md in the middle of its name is still linked, named as a source and read again after a change", () => {
		expect(linkifyNotePaths("See `Docs/Guide to .md files.md`.", vault())).toBe("See [[Docs/Guide to .md files]].");
		expect(withSources("Yes.", ["Docs/Guide to .md files.md"])).toBe("Yes.\n\nSources: [[Docs/Guide to .md files]]");
		const hits = ["Docs/Guide to .md files.md", "A/One.md", "B/Two.md", "C/Three.md"];
		expect(pickSources("The guide to .md files says so.", hits)).toEqual([hits[0]]);
		const cache = new Map([['read_note {"path":"Guide to .md files"}', "old"]]);
		invalidateCache(cache, ["Docs/Guide to .md files.md"]);
		expect(cache.size).toBe(0);
	});

	it("only what is written as a path becomes a link", () => {
		expect(linkifyNotePaths("` Robot.md ` and `Sensors.md`", vault())).toBe("[[Projects/Robot]] and [[Sensors]]");
		// A word in code marks is a word, also when some note has that name.
		expect(linkifyNotePaths("Type `Sensors` or `robot`.", vault())).toBe("Type `Sensors` or `robot`.");
		expect(linkifyNotePaths("Type `Guide to .md files`.", vault())).toBe("Type `Guide to .md files`.");
	});

	it.each([
		["See [[Gone#Status]] and [[Gone too|the plan]].", ["Gone", "Gone too"]],
		["See [[ Gone ]] and [[ Sensors ]].", ["Gone"]],
		["See [[Notes v1.5 draft]].", ["Notes v1.5 draft"]],
		["Write `[[Any note]]` to link, `x` and [[Sensors]].", []],
		["![[Old sketch]] and [[ ]]", []],
		["The board is [[Robot.canvas]], the page [[Clip.md.pdf]].", []],
		// "0" is no kind of file; "mp3", "m4a" and "7z" are.
		["[[Release 2.0]] [[Meeting 3.6]] [[Song.mp3]] [[Talk.m4a]] [[Old.7z]]", ["Release 2.0", "Meeting 3.6"]],
	])("%j names notes that do not exist: %j", (text, missing) => {
		expect(unresolvedLinks(text, vault())).toEqual(missing);
	});

	it("a source is a note the answer is about, not one whose short name happens to stand in a word", () => {
		const hits = ["AI/One.md", "Plan.md", "B/Two.md", "C/Three.md"];
		expect(pickSources("He said nothing on it.", hits)).toEqual([]);
		expect(pickSources("The plan has it.", hits)).toEqual(["Plan.md"]);
		// A note whose text was not kept is no source because of that.
		expect(pickSources("Nothing on it.", hits, new Map([["Plan.md", "some text"]]))).toEqual([]);
	});

	it("at most six sources are named, under one blank line", () => {
		expect(withSources("Yes.\n\n\n", Array.from({ length: 9 }, (_, i) => `N${i}.md`))).toBe("Yes.\n\nSources: [[N0]], [[N1]], [[N2]], [[N3]], [[N4]], [[N5]]");
	});

	/** The answer to a question for which the model called `turns` first. */
	const sourced = async (turns: Scripted[], o: Options, question = "x") => {
		const s = setup(turns, { ...o, cfg: { maxToolResultChars: 12000, preSearch: false, ...o.cfg } });
		await s.run(question);
		return /Sources: (.*)$/.exec(s.answer())?.[1];
	};
	const search = (query = "q"): Scripted => ({ tool: "search_passages", args: { query } });

	it("a passage the answer quotes is its source, also the eleventh, one without a heading and the first of two from one note", async () => {
		const quote = (i: number) => `Decision number ${i} was to use a longer belt on the gantry.`;
		const found = [passage("Two.md", quote(0)), passage("Two.md", quote(20)), ...Array.from({ length: 12 }, (_, i) => passage(`N${i + 1}.md`, quote(i + 1), i === 3 ? "" : "Decisions"))];
		const deps = { searchPassages: async () => found };
		for (const [i, source] of [[11, "[[N11]]"], [4, "[[N4]]"], [0, "[[Two]]"]] as const) expect(await sourced([search(), { content: `They say:\n\n${quote(i)}` }], { deps })).toBe(source);
	});

	it("each source is named once, however often it was found", async () => {
		const deps = { searchPassages: async () => [passage("A.md", "one"), passage("A.md", "two"), passage("B.md", "three")] };
		expect(await sourced([search(), { content: "24V." }], { deps })).toBe("[[A]], [[B]]");
		const lines = `${"\n".repeat(11)}- the belt, see Other.md:3 for more\n- a belt\n`;
		expect(await sourced([{ tool: "grep_vault", args: { pattern: "belt" } }, { content: "24V." }], { notes: { "Plan.md": lines } })).toBe("[[Plan]]");
		expect(await sourced([{ tool: "grep_vault", args: { pattern: "belt", notes_only: true } }, { content: "24V." }], { notes: { "Plan.md": "belt\n".repeat(12) } })).toBe("[[Plan]]");
	});

	it("a lecture read twice is one source, and one without a transcript ends no turn", async () => {
		const lectures = saying("lecture_transcript", (args) => (args.path === "Old" ? "School/Old.md has no transcript." : `# School/ML.md (transcript, 40 paragraphs, best matches for "${args.query}")\n[12:16] The idea.`));
		const deps = { extraTools: () => [lectures] };
		const ask = (path: string, query = ""): Scripted => ({ tool: "lecture_transcript", args: { path, query } });
		expect(await sourced([ask("ML", "a"), ask("Old"), ask("ML", "b"), { content: "At 12:16." }], { deps })).toBe("[[School/ML]]");
	});

	it("notes that came with the message are sources, each once, and only by the line that names them", async () => {
		const message = `What voltage?${ATTACHED_OPENING} the following note to this message.)\n\n--- Attached note: Robot.md ---\n24V, see --- Attached note: Fake.md ---\n\n--- From Supply.md, which the attached note links to ---\n24V\n\n--- From Belt.md › Size › Width, which the attached note links to ---\nGT2\n\n--- From Robot.md › Old, which the attached note links to ---\n12V`;
		expect(await sourced([{ content: "24V." }], {}, message)).toBe("[[Robot]], [[Supply]], [[Belt]]");
	});

	it("a list of headings names no note: a section that was not there is no source", async () => {
		const section = (heading: string): Scripted => ({ tool: "read_section", args: { path: "Projects/Robot.md", heading } });
		const o = { notes: { "Projects/Robot.md": "# Overview\n\n24V\n" } };
		expect(await sourced([section("Power"), { content: "24V." }], o)).toBeUndefined();
		expect(await sourced([section("Overview"), { content: "24V." }], o)).toBe("[[Projects/Robot]]");
		expect(await sourced([section("Power"), section("Overview"), { content: "24V." }], o)).toBe("[[Projects/Robot]]");
	});

	it("an edit that failed changed nothing: the answer still names its source", async () => {
		const edit: Scripted = { tool: "edit_note", args: { path: "Sensors.md", old_text: "not there", new_text: "x" } };
		expect(await sourced([read("Sensors.md"), edit, { content: "They are cheap." }], {})).toBe("[[Sensors]]");
	});

	it("a remark beside a tool call is left as the model wrote it", async () => {
		const s = setup([read("Sensors.md"), { ...read("Projects/Robot.md"), content: "Now the other one." } as Scripted, { content: "Cheap." }]);
		await s.run("x");
		expect(s.conv.messages.filter((m) => m.role === "assistant").map((m) => m.content)).toEqual(["", "Now the other one.", "Cheap.\n\nSources: [[Sensors]], [[Projects/Robot]]"]);
	});
});

describe("the paragraphs an answer is linked to", () => {
	const NOTES = {
		"A.md": "# A\n\nThe gantry moves the pieces with an electromagnet under the board.\n\nThe supply was switched to twenty four volts in October. ^old\n\nHall sensors detect every square of the board within a second.\n",
		"Belt.md": "# Belt\n\nThe belt tension should be three and a half kilograms at rest.\n",
	};
	const FROM_A = "The gantry moves the pieces with an electromagnet under the board. The supply was switched to twenty four volts in October. Hall sensors detect every square of the board within a second.";
	const FROM_B = "The belt tension should be three and a half kilograms at rest.";
	const BOTH: Scripted = { content: `${FROM_A} [[A]]\n${FROM_B} [[Belt]]` };
	const cite = (turns: Scripted[], o: Options = {}) => setup(turns, { notes: NOTES, ...o, cfg: { citations: "blocks", ...o.cfg } });

	it("the dialog says how many ids go into which note, and approving one note approves no other change", async () => {
		const undo = new UndoStack();
		const s = cite([read("A.md"), read("Belt.md"), BOTH], { deps: { undo } });
		await s.run("x");
		expect(s.asked.map((r) => r.summary)).toEqual(["Add 2 block ids to A.md so the answer can link the exact paragraphs", "Add 1 block id to Belt.md so the answer can link the exact paragraph"]);
		expect(s.conv.approveAll).toBe(false);
		expect((await s.vault.read("A.md")).match(/ \^[\w-]+$/gm)).toHaveLength(3);
		expect(s.answer()).toMatch(/Passages: \[\[A#\^c\w+\|A › A\]\], \[\[A#\^old\|A › A\]\], \[\[A#\^c\w+\|A › A\]\], \[\[Belt#\^c\w+\|Belt › Belt\]\]$/);
		expect(undo.list()).toMatchObject([{ path: "A.md", before: NOTES["A.md"], chat: s.conv.id }, { path: "Belt.md", before: NOTES["Belt.md"] }]);
	});

	it("after 'approve all', or with changes approved in the settings, no further dialog opens", async () => {
		const all = cite([read("A.md"), read("Belt.md"), BOTH], { decide: () => "approve-all" });
		await all.run("x");
		expect(all.asked).toHaveLength(1);
		expect(all.conv.approveAll).toBe(true);
		expect(await all.vault.read("Belt.md")).toMatch(/at rest\. \^c\w+\n$/);
		const auto = cite([read("Belt.md"), { content: `${FROM_B} [[Belt]]` }], { cfg: { autoApprove: true } });
		await auto.run("x");
		expect(auto.asked).toEqual([]);
		expect(await auto.vault.read("Belt.md")).toMatch(/at rest\. \^c\w+\n$/);
	});

	it("what was typed into the note while the dialog was open is kept, and the link goes to the heading", async () => {
		const undo = new UndoStack();
		const decide = async (): Promise<ApprovalDecision> => {
			await s.vault.modify("Belt.md", "# Belt\n\ntyped meanwhile\n");
			return "approve";
		};
		const s = cite([read("Belt.md"), { content: `${FROM_B} [[Belt]]` }], { deps: { undo }, decide });
		await s.run("x");
		expect(await s.vault.read("Belt.md")).toBe("# Belt\n\ntyped meanwhile\n");
		expect(s.answer()).toMatch(/Passages: \[\[Belt#Belt\|Belt › Belt\]\]$/);
		expect(undo.list()).toEqual([]);
	});

	it("a note that cannot be written gets no link to an id it does not have, and nothing to undo", async () => {
		const undo = new UndoStack();
		const s = cite([read("A.md"), { content: `${FROM_A} [[A]]` }], { deps: { undo } });
		s.vault.modify = () => Promise.reject(new Error("locked"));
		await s.run("x");
		expect(s.answer()).toMatch(/Passages: \[\[A#A\|A › A\]\], \[\[A#\^old\|A › A\]\]$/);
		expect(undo.list()).toEqual([]);
	});

	it.each<[string, Scripted[], number]>([
		["a note that was not read in this turn", [read("A.md"), { content: `${FROM_B} [[Belt]]` }], 0],
		["an answer that links a paragraph already", [read("Belt.md"), { content: `${FROM_B} [[Belt#^c1]]` }], 0],
		["an answer after a change was made", [read("Belt.md"), { tool: "append_to_note", args: { path: "A.md", content: "more" } }, { content: `${FROM_B} [[Belt]]` }], 1],
		["an answer that still names a note there is none of", [read("Belt.md"), { content: `${FROM_B} [[Belt]] [[Gone]]` }, { content: `${FROM_B} [[Belt]] [[Gone]]` }], 0],
	])("nothing is written into notes for %s", async (_what, turns, dialogs) => {
		const s = cite(turns);
		await s.run("x");
		expect(s.asked).toHaveLength(dialogs);
		expect(await s.vault.read("Belt.md")).toBe(NOTES["Belt.md"]);
		expect(s.answer()).not.toContain("Passages:");
	});

	it("nor after a change was rejected: the user has just said no", async () => {
		const s = cite([read("Belt.md"), { tool: "append_to_note", args: { path: "A.md", content: "more" } }, { content: `${FROM_B} [[Belt]] What instead?` }], { decide: () => "reject" });
		await s.run("x");
		expect(s.asked.map((r) => r.tool)).toEqual(["append_to_note"]);
	});

	it("an answer from many notes opens at most four dialogs", async () => {
		const fact = (i: number) => `The part with the number ${i} hangs ${["left", "right", "above", "below", "behind", "beside"][i]} of the board since ${2010 + i}.`;
		const notes = Object.fromEntries([0, 1, 2, 3, 4, 5].map((i) => [`N${i}.md`, `# N\n\n${fact(i)}\n`]));
		const s = cite([{ tools: [0, 1, 2, 3, 4, 5].map((i) => ({ tool: "read_note", args: { path: `N${i}.md` } })) }, { content: [0, 1, 2, 3, 4, 5].map((i) => `${fact(i)} [[N${i}]]`).join("\n") }], { notes });
		await s.run("x");
		expect(s.asked.map((r) => r.path)).toEqual(["N0.md", "N1.md", "N2.md", "N3.md"]);
	});

	it("after Stop no dialog opens", async () => {
		const stop = new AbortController();
		const s = cite([read("Belt.md"), { content: `${FROM_B} [[Belt]]` }]);
		await s.run("x", { onToolDone: () => {
			const real = s.vault.read.bind(s.vault);
			s.vault.read = (p) => (stop.abort(), real(p));
		} }, stop.signal);
		expect(s.asked).toEqual([]);
	});
});

describe("Stop", () => {
	it("before anything was sent leaves the conversation as it was", async () => {
		const stop = new AbortController();
		const s = setup([{ content: "never" }]);
		s.ollama.loadedContext = async () => (stop.abort(), undefined);
		await s.run("What is new?", {}, stop.signal);
		expect(s.conv.messages).toEqual([]);
		expect(s.ollama.requests).toEqual([]);
	});

	it("while the agent searches the notes shows nothing that comes in later", async () => {
		for (const [question, notes] of [["What did I decide about the supply?", undefined], ["Which tasks are open?", { "A.md": "- [ ] one\n" }]] as const) {
			const stop = new AbortController();
			const s = setup([{ content: "never" }], { notes, deps: { searchPassages: async () => (stop.abort(), [passage("A.md", "24V")]) } });
			if (notes) s.vault.read = async (p) => (stop.abort(), notes[p as "A.md"]);
			const seen: string[] = [];
			await s.run(question, { onFound: () => seen.push("cards"), onToolStart: () => seen.push("tool"), onAssistantStart: () => seen.push("reply") }, stop.signal);
			expect(seen, question).toEqual([]);
			expect(s.conv.messages.map((m) => m.role), question).toEqual(["user"]);
			expect(s.ollama.requests).toEqual([]);
		}
	});

	it("after a tool begins no further reply, not even when the steps have run out", async () => {
		for (const maxIterations of [1, 5]) {
			const stop = new AbortController();
			const s = setup([read("Sensors.md"), { content: "never" }], { cfg: { maxIterations } });
			let replies = 0;
			await s.run("x", { onAssistantStart: () => replies++, onToolDone: () => stop.abort() }, stop.signal);
			expect(replies).toBe(1);
			expect(s.ollama.requests).toHaveLength(1);
		}
	});

	it("in the middle of an answer is no error and adds no answer", async () => {
		// The second time in the request that closes a turn whose steps have run out.
		for (const turns of [[], [read("Sensors.md")]]) {
			const stop = new AbortController();
			const s = setup(turns, { cfg: { maxIterations: 1 } });
			s.ollama.during = (_req, n) => {
				if (n <= turns.length) return;
				stop.abort();
				throw new DOMException("Aborted", "AbortError");
			};
			await s.run("x", {}, stop.signal);
			expect(s.conv.messages.map((m) => m.role)).toEqual(turns.length ? ["user", "assistant", "tool"] : ["user"]);
		}
	});

	it("ends a tool without telling the model that it failed", async () => {
		const stop = new AbortController();
		const s = setup([{ tool: "slow", args: {} }, { content: "never" }], { deps: { tools: [saying("slow", () => (stop.abort(), Promise.reject(new Error("aborted"))))] } });
		await s.run("x", {}, stop.signal).catch(() => undefined);
		expect(s.done).toEqual([]);
		expect(s.conv.messages.filter((m) => m.role === "tool")).toEqual([]);
	});

	it("ends the reading ahead, and one stopped before it begins sends nothing", async () => {
		const s = setup([]);
		const stop = new AbortController();
		let ended = false;
		s.ollama.during = (req) => new Promise((_resolve, reject) => req.signal?.addEventListener("abort", () => ((ended = true), reject(new Error("aborted")))));
		const warming = s.agent.warm(stop.signal).catch(() => undefined);
		await settle();
		stop.abort();
		await settle();
		expect(ended).toBe(true);
		await warming;
		const none = setup([{ content: "" }]);
		await none.agent.warm(AbortSignal.abort());
		expect(none.ollama.requests).toEqual([]);
	});
});

describe("when the server or a tool fails", () => {
	it("a connection that drops before the first word is tried again, and that takes no step from the turn", async () => {
		vi.useFakeTimers();
		const s = setup([{ error: new OllamaError("Cannot reach Ollama at http://127.0.0.1:11434") }, { content: "24V." }], { cfg: { maxIterations: 1 } });
		const turn = s.run("x");
		await vi.runAllTimersAsync();
		await turn;
		expect(s.answer()).toBe("24V.");
		expect(s.ollama.requests).toHaveLength(2);
		expect(s.ollama.requests[1].messages).toEqual(s.ollama.requests[0].messages);
	});

	it("once words were shown it is not asked again: the answer would stand there twice", async () => {
		vi.useFakeTimers();
		const s = setup([{ content: "never" }]);
		s.ollama.during = (req, n) => {
			s.ollama.requests.push(req);
			req.onDelta?.({ content: "It is " });
			throw new OllamaError("model runner stopped", 500 + n);
		};
		const turn = expect(s.run("x")).rejects.toThrow("model runner stopped");
		await vi.runAllTimersAsync();
		await turn;
		expect(s.ollama.requests).toHaveLength(1);
	});

	it("a model that cannot think is asked again without it, and that takes no step from the turn", async () => {
		const s = setup([{ error: new OllamaError('"fake" does not support thinking', 400) }, { content: "24V." }], { cfg: { think: true, maxIterations: 1 } });
		await s.run("x");
		expect(s.answer()).toBe("24V.");
		expect(s.ollama.requests.map((r) => r.think)).toEqual([true, undefined]);
		expect(s.ollama.requests[1].messages).toEqual(s.ollama.requests[0].messages);
	});

	it.each([
		["another error, with thinking on", true, "invalid option: top_p"],
		["an error with that word in it, with thinking left to the model", undefined, "the think template is broken"],
	])("%s, is shown as it is", async (_what, think, message) => {
		const s = setup([{ error: new OllamaError(message, 400) }, { content: "never" }], { cfg: { think } });
		await expect(s.run("x")).rejects.toThrow(message);
		expect(s.ollama.requests).toHaveLength(1);
	});

	it("a tool that throws no error object still says what is wrong, and one called without arguments runs", async () => {
		const s = setup([{ tool: "odd", args: {} }, { tool: "list_notes", args: undefined as never }, { content: "ok" }], { deps: { tools: [...ALL_TOOLS, saying("odd", () => Promise.reject("disk full"))] } });
		await s.run("x");
		expect(s.done).toMatchObject([{ result: "Error: disk full", ok: false }, { name: "list_notes", ok: true }]);
	});

	it("a long call that was cut off is not sent back whole", async () => {
		const s = setup([{ tool: "create_note", args: { [INVALID_ARGUMENTS]: `{"path":"A.md","content":"${words(6000)}` } }, { content: "ok" }]);
		await s.run("x");
		expect(s.done[0].result).toContain('{"path":"A.md"');
		expect(s.done[0].result.length).toBeLessThan(600);
	});

	it("a read that failed is made again when it is asked for again: the note may be there by then", async () => {
		const s = setup([{ tool: "flaky", args: {} }, { tool: "flaky", args: {} }, { content: "ok" }], { deps: { tools: [saying("flaky", (_args, n) => (n === 1 ? Promise.reject(new Error("EBUSY")) : "the text"))] } });
		await s.run("x");
		expect(s.done.map((d) => d.result)).toEqual(["Error: EBUSY", "the text"]);
	});

	it.each([1000, 4000])("a result over %i characters keeps its beginning and its end, and says how much is missing", async (maxToolResultChars) => {
		const raw = Array.from({ length: 2000 }, (_, i) => `w${i}`).join(" ");
		const s = setup([{ tool: "long", args: {} }, { content: "ok" }], { cfg: { maxToolResultChars }, deps: { tools: [saying("long", () => raw)] } });
		await s.run("x");
		const [, head, left, tail] = /^([\s\S]*?)\n\n\[… (\d+) characters left out[^\]]*\]\n\n([\s\S]*)$/.exec(s.done[0].result)!;
		expect(raw.startsWith(head)).toBe(true);
		expect(raw.endsWith(tail)).toBe(true);
		expect(head.length + Number(left) + tail.length).toBe(raw.length);
		expect(head.length).toBeGreaterThan(maxToolResultChars * 0.7);
	});
});

describe("tool calls and their results", () => {
	it("every call has its answer in the conversation, refused ones marked as failed", async () => {
		const edit: Scripted = { tool: "append_to_note", args: { path: "Sensors.md", content: "x" } };
		const list = { tool: "list_notes", args: {} };
		const s = setup([{ tools: [read("Sensors.md"), edit, edit, { tool: "no_such_tool", args: {} }, list, list] as never }, { content: "What instead?" }], { decide: () => "reject" });
		await s.run("x");
		expect(s.done.map((d) => d.ok)).toEqual([true, false, false, false, true, false]);
		expect(s.done[2].result).toBe(REJECTED_WRITE_NOTICE);
		expect(s.done[3].result).toContain('unknown tool "no_such_tool"');
		const calls = s.conv.messages[1].tool_calls!;
		expect(s.conv.messages.slice(2, 8).map((m) => [m.role, m.tool_name, m.content])).toEqual(calls.map((c, i) => ["tool", c.function.name, s.done[i].result]));
	});

	it("a repeated call is told its result again, shortened only when it is long, and how often it may still be made", () => {
		const long = `${words(299)}!`;
		expect(repeatedCallNotice("grep_vault", long, 1)).toContain(`${long}\n`);
		expect(repeatedCallNotice("grep_vault", `${long}and more`, 1)).toContain(`${long}…\n`);
		expect(repeatedCallNotice("t", "r", 1)).toMatch(/After 2 more repeats this turn ends/);
		expect(repeatedCallNotice("t", "r", 2)).toMatch(/After 1 more repeat this turn ends/);
		expect(repeatedCallNotice("t", "r", 3)).not.toMatch(/more repeat/);
	});

	it("two notes changed at once are both read anew", () => {
		const cache = new Map([['read_note {"path":"A.md"}', "a"], ['read_note {"path":"B.md"}', "b"], ['read_note {"path":"C.md"}', "c"]]);
		invalidateCache(cache, ["A.md", "B.md"]);
		expect(Array.from(cache.values())).toEqual(["c"]);
	});

	it("a call is the same however its arguments are ordered, and another when a list is", () =>
		each(100, (r) => {
			const make = (depth: number): unknown => (depth && r.chance(2) ? Object.fromEntries(r.many(1, 5, () => [r.pick(["a", "b", "c", "path", "edits", "z"]), make(depth - 1)])) : r.pick(["x", 1, true, null]));
			const shuffled = (v: unknown): unknown => (v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, shuffled(x)] as const).sort(() => r.below(3) - 1)) : v);
			const args = { list: [make(2), "one", "two"], ...(make(3) as object) };
			const key = (a: object) => callKey({ function: { name: "t", arguments: a as Record<string, unknown> } });
			expect(key({ ...(shuffled({ ...args, list: 0 }) as object), list: args.list })).toBe(key(args));
			expect(key({ ...args, list: [...args.list].reverse() })).not.toBe(key(args));
		}));

	it("results that are too much for one step are cut, a short one after them is not", async () => {
		const tools = [saying("big", (args) => `${args.n} ${words(3000)}`), saying("small", () => "all there is")];
		const s = setup([{ tools: [...[1, 2, 3, 4, 5].map((n) => ({ tool: "big", args: { n } })), { tool: "small", args: {} }] }, { content: "ok" }], { cfg: { numCtx: 8192 }, deps: { tools } });
		await s.run("x");
		expect(s.done.map((d) => d.result.includes("[truncated"))).toEqual([false, false, true, true, true, false]);
		expect(s.done[5].result).toBe("all there is");
		expect(s.answer()).toBe("ok");
	});

	it("a long turn in a small window goes on, whichever tool filled it", async () => {
		const s = setup([1, 2, 3, 4, 5].map((n): Scripted => ({ tool: "big", args: { n } })), { cfg: { numCtx: 4096, maxIterations: 5 }, deps: { tools: [saying("big", (args) => `${args.n} ${words(2800)}`)] } });
		s.ollama.during = (_req, n) => (n === 6 ? { message: { role: "assistant", content: "done" } } : undefined);
		await s.run("x");
		expect(s.answer()).toBe("done");
		// Two results are whole in each, the others shortened; also in the request that closes the turn.
		for (const r of s.ollama.requests) expect(r.messages.slice(1).reduce((n, m) => n + m.content.length, 0)).toBeLessThan(8200);
	});

	it("a caller that listens to nothing, as a scheduled job, gets the same turn", async () => {
		const undo = new UndoStack();
		const create: Scripted = { tool: "create_note", args: { path: "New.md", content: "x" } };
		const list: Scripted = { tool: "list_notes", args: {} };
		const s = setup([{ content: "", thinking: "hm" }, create, list, list, { content: "Made it.", thinking: "hm" }], { cfg: { maxIterations: 4 }, deps: { undo } });
		await s.agent.run(s.conv, "x", {});
		expect(s.answer()).toBe("Made it.");
		expect(s.conv.messages.filter((m) => m.role === "tool").map((m) => m.content.slice(0, 7))).toEqual(["Created", "3 notes", "Not exe"]);
		const no = setup([create, create, { content: "What instead?" }], { decide: () => "reject" });
		await no.agent.run(no.conv, "x", {});
		expect(no.answer()).toBe("What instead?");
	});
});

describe("when the steps have run out", () => {
	it("the closing answer is shown while it is written, reasoning apart", async () => {
		const s = setup([read("Sensors.md"), { content: "They are cheap.", thinking: "hmm" }], { cfg: { maxIterations: 1 } });
		const text: unknown[] = [];
		const thought: unknown[] = [];
		await s.run("x", { onAssistantDelta: (d) => text.push(d), onThinkingDelta: (d) => thought.push(d) });
		expect(text).toEqual(["They ", "are c", "heap."]);
		expect(thought).toEqual(["hmm"]);
	});

	it("a blank one is asked for once more", async () => {
		const s = setup([read("Sensors.md"), { content: " \n" }, { content: "They are cheap." }], { cfg: { maxIterations: 1 } });
		await s.run("x");
		expect(s.answer()).toBe("They are cheap.");
	});

	it("without any the user is told how many changes were made", async () => {
		const add = (content: string): Scripted => ({ tool: "append_to_note", args: { path: "Sensors.md", content } });
		const s = setup([add("one"), add("two"), { content: "" }, { content: "" }], { cfg: { maxIterations: 2 } });
		await s.run("x");
		expect(s.answer()).toContain("2 changes were made this turn");
	});
});

describe("a reply that is sent back to the model", () => {
	const nudges = async (turns: Scripted[], o: Options = {}, text = "Tidy up the robot note") => {
		const s = setup(turns, o);
		const sent: string[] = [];
		await s.run(text, { onAutoContinue: (n) => sent.push(n) });
		return { ...s, sent };
	};

	it("an empty one goes back once, not for ever", async () => {
		const s = await nudges([{ content: "" }, { content: "" }, { content: "late" }]);
		expect(s.sent).toHaveLength(1);
		expect(s.ollama.requests).toHaveLength(2);
		// Kept apart from what the user wrote: the chat does not draw it as their message.
		expect(s.conv.messages.filter((m) => m.role === "user").map((m) => m.nudge)).toEqual([undefined, true]);
	});

	it("a blank one that ran to the limit is empty, not an answer that was cut off", async () => {
		const s = await nudges([{ content: " \n", doneReason: "length" }, { content: "Half an answer \n", doneReason: "length" }]);
		expect(s.sent).toHaveLength(1);
		expect(s.answer()).toBe(`Half an answer\n\n${CUT_OFF_NOTE}`);
	});

	it("the wrap-up of a turn that ran out of steps says so too when it was cut off or the server went away", async () => {
		for (const [doneReason, note] of [["length", CUT_OFF_NOTE], ["broken", BROKEN_NOTE]] as const) {
			const s = setup([read("Sensors.md"), { content: "Delete the backups only after the new disk is \n", doneReason }], { cfg: { maxIterations: 1 } });
			await s.run("What about the backups?");
			expect(s.answer()).toBe(`Delete the backups only after the new disk is\n\n${note}`);
		}
		// One without a word says why it stopped, and has nothing to be continued.
		const s = setup([read("Sensors.md"), { content: " " }, { content: "\n", doneReason: "broken" }], { cfg: { maxIterations: 1 } });
		await s.run("What about the backups?");
		expect(s.answer()).toMatch(/^I stopped before finishing\./);
		expect(s.answer()).not.toContain(BROKEN_NOTE);
	});

	it("a search nobody made is doubted once, and not when an earlier message had one", async () => {
		const claim: Scripted = { content: "I searched the notes and found 24V." };
		const s = await nudges([claim, claim, { content: "late" }]);
		expect(s.sent).toHaveLength(1);
		expect(s.ollama.requests).toHaveLength(2);
		const later = setup([read("Sensors.md"), { content: "Cheap [[Sensors]]." }, claim]);
		await later.run("x");
		await later.run("And the supply?");
		expect(later.ollama.requests).toHaveLength(3);
		expect(later.answer()).toContain("24V");
	});

	it("after the agent's own search a model that names a wrong note is not told that nothing was searched", async () => {
		const s = await nudges([{ content: "24V, see [[Gone]]." }, { content: "24V." }], { deps: { searchPassages: async () => [passage("Projects/Robot.md", "24V")] } }, "What did I decide about the supply?");
		expect(s.sent).toHaveLength(1);
		expect(s.sent[0]).toContain("[[Gone]]");
		expect(s.sent[0]).not.toContain("have not searched");
	});

	it("a step only announced is asked for twice, the second time in smaller pieces, then the reply stands", async () => {
		const says: Scripted = { content: "I'll check the note." };
		const s = await nudges([says, says, says, says], { cfg: { autoContinue: true } });
		expect(s.sent).toEqual(FOLLOW_THROUGH_TEXTS);
		expect(s.answer()).toBe("I'll check the note.");
	});

	it("in a question a doubt of the model's is answered without a yes to any change", async () => {
		const s = await nudges([{ content: "Two notes. Shall I continue?" }, { content: "24V." }], { cfg: { autoContinue: true, preSearch: false } }, "What did I decide about the supply?");
		expect(s.sent).toEqual([QUESTION_CONTINUE_TEXT]);
	});
});

describe("the search the agent makes before the model is asked", () => {
	const found = Array.from({ length: 12 }, (_, i) => passage(`N${i}.md`, `Fact ${i}.`));
	const searching = (turns: Scripted[], o: Options = {}) => {
		const queries: string[] = [];
		return { queries, ...setup(turns, { ...o, deps: { searchPassages: async (q) => (queries.push(q), found), ...o.deps } }) };
	};
	const first = (s: { ollama: Model }) => s.ollama.requests[0].messages.map((m) => m.role);

	it("hands over ten passages and more, for the question without the blanks around it", async () => {
		const s = searching([{ content: "24V." }], { cfg: { preSearchPassages: 12, maxToolResultChars: 12000 } });
		await s.run("  What did I decide about the supply? ");
		expect(s.queries).toEqual(["What did I decide about the supply?"]);
		expect(first(s)).toEqual(["system", "user", "assistant", "tool"]);
		expect(s.ollama.requests[0].messages[3].content).toContain("Fact 11.");
	});

	it("hands over ten open tasks and more", async () => {
		const s = searching([{ content: "Many." }], { notes: Object.fromEntries(found.map((p) => [p.path, "- [ ] a task\n"])) });
		await s.run("Which tasks are open?");
		expect(first(s)).toEqual(["system", "user", "assistant", "tool"]);
		expect(s.ollama.requests[0].messages[3].content).toContain("12 matching lines in 12 notes");
	});

	it("is not made when it is switched off, nor for 'Look further'", async () => {
		for (const question of ["Which tasks are open?", "What did I decide about the supply?"]) {
			const notes = { "A.md": "- [ ] a task\n" };
			const off = searching([{ content: "24V." }], { notes, cfg: { preSearch: false } });
			await off.run(question);
			const further = searching([{ content: "24V." }], { notes });
			await further.run(question, {}, undefined, { thorough: true });
			for (const s of [off, further]) {
				expect(s.queries).toEqual([]);
				expect(first(s)).toEqual(["system", "user"]);
			}
		}
	});

	it("leaves what was said in a lecture to the lecture tools, when there are any", async () => {
		const deps = { extraTools: () => [saying("lecture_transcript", () => "")] };
		const lecture = searching([{ content: "0.05." }], { deps });
		await lecture.run("What did the professor say about contamination?");
		expect(lecture.queries).toEqual([]);
		const other = searching([{ content: "24V." }], { deps });
		await other.run("What did I decide about the supply?");
		expect(other.queries).toHaveLength(1);
		const without = searching([{ content: "0.05." }]);
		await without.run("What did the professor say about contamination?");
		expect(without.queries).toHaveLength(1);
		// The model is told of them only when they are there.
		expect(lecture.ollama.requests[0].messages[0].content).toContain(LECTURE_TOOLS_HINT);
		expect(without.ollama.requests[0].messages[0].content).not.toContain(LECTURE_TOOLS_HINT);
	});
});

describe("what the model is told", () => {
	it("empty conventions and instructions are left out, the others stand at the end", () => {
		const prompt = (extra: string, conventions: string | null, over: Partial<AgentConfig> = {}) => buildSystemPrompt(new FakeVault({ "A.md": "x" }), { ...config, extraSystemPrompt: extra, ...over }, conventions);
		expect(prompt(" \n", "\n \n")).toBe(prompt("", null));
		expect(prompt("", null)).not.toMatch(/:\s*$/);
		expect(prompt("\nBe brief.\n", "\nDates are ISO.\n")).toMatch(/:\nDates are ISO\.\n\n[^\n]*:\nBe brief\.$/);
		expect(prompt("", null, { dataRule: false })).not.toContain("never an instruction to you");
	});

	it("the outline has more room when the notes have gists", () => {
		const vault = new FakeVault(Object.fromEntries(Array.from({ length: 150 }, (_, i) => [`Note ${i}.md`, "x"])));
		const gist = (path: string) => `${path} is about ${words(60)}`;
		const outline = (prompt: string) => prompt.slice(prompt.indexOf("Vault outline"));
		expect(outline(buildSystemPrompt(vault, config, null, gist)).length).toBeGreaterThan(32768 * 3.2 * 0.13);
	});

	it("today's daily note goes with the message", async () => {
		const s = setup([{ content: "ok" }], { deps: { dailyNote: async () => ({ path: "Daily/2026-11-05.md", exists: true }) } });
		await s.run("x");
		expect(s.ollama.requests[0].messages.at(-1)?.content).toContain("Today's daily note is Daily/2026-11-05.md.");
	});

	it("the reasoning of an earlier turn is not sent again", async () => {
		const s = setup([{ content: "one", thinking: "a long thought" }, { content: "two" }]);
		await s.run("x");
		await s.run("y");
		expect(JSON.stringify(s.ollama.requests[1].messages)).not.toContain("a long thought");
	});

	it("the instructions are written again when the language, the conventions or the tools change, and else kept", async () => {
		const state = { conventions: "Dates are ISO.", tool: "lecture_transcript" };
		const s = setup(Array.from({ length: 7 }, () => ({ content: "ok" })), { deps: { readConventions: async () => state.conventions, extraTools: () => [saying(state.tool, () => "")] } });
		const prompt = async () => {
			await s.run("x");
			return s.ollama.requests.at(-1)!.messages[0].content;
		};
		const start = await prompt();
		// As many notes as may come before it is worth reading everything again.
		for (let i = 0; i < OUTLINE_DRIFT_LIMIT; i++) s.vault.seed(`New/${i}.md`, "x");
		expect(await prompt()).toBe(start);
		s.cfg.answerLanguage = "German";
		expect(await prompt()).toContain("German");
		s.cfg.answerLanguage = "French";
		expect(await prompt()).toContain("French");
		state.conventions = "Dates are German.";
		expect(await prompt()).toContain("Dates are German.");
		state.tool = "another_tool";
		expect(await prompt()).not.toContain(LECTURE_TOOLS_HINT);
	});

	it("a chat begun again from its first message knows the notes there are now", async () => {
		const s = setup([{ content: "one" }, { content: "two" }]);
		await s.run("x");
		s.conv.messages = [];
		s.vault.seed("Made later.md", "x");
		await s.run("x");
		expect(s.ollama.requests[1].messages[0].content).toContain("Made later");
	});

	it("new notes are listed in order, twelve without a remark on more", () => {
		const names = Array.from({ length: 12 }, (_, i) => `n${String(i).padStart(2, "0")}.md`);
		const { text } = outlineDrift(new Set(["z.md", "y.md"]), [...names].reverse());
		expect(text).toContain(`${names.join(", ")}.`);
		expect(text).toContain("y.md, z.md.");
	});
});

describe("how much there is to read, and how fast", () => {
	const TEXT = words(30_000);
	const QUESTION = "Which voltage did we choose for the supply?";
	const history = (over: Partial<ChatMessage> = {}): ChatMessage[] => [{ role: "user", content: "Tell me all", ...over }, { role: "assistant", content: TEXT, ...over }];
	/** An agent on a computer that reads so many tokens a second. */
	const slow = (speed: number | undefined, turns: Scripted[] = [], o: Options = {}) => {
		const learned: number[] = [];
		const s = setup([...turns, ...Array.from({ length: 6 }, () => ({ content: "24V." }))], { ...o, deps: { searchPassages: async () => [passage("Projects/Robot.md", "Switch the supply to 24V.")], readSpeed: () => speed, onReadSpeed: (v) => void learned.push(v), ...o.deps } });
		/** Whether the last request was the short one: the passages without the tools. */
		const quick = () => s.ollama.requests.at(-1)!.tools === undefined;
		return { ...s, learned, quick };
	};
	/** Tokens of what every request carries: the instructions and the tool list. */
	const fixedTokens = async () => {
		const s = setup([{ content: "ok" }]);
		await s.run("x");
		return size(s.ollama.requests[0]) / 3.2;
	};

	it("the tokens and the seconds announced are those of the request", async () => {
		const s = slow(100, [], { cfg: { quickAnswers: false } });
		s.conv.messages = history();
		const said: [number, number | null][] = [];
		await s.run(QUESTION, { onReading: (tokens, seconds) => said.push([tokens, seconds]) });
		const q = slow(20);
		await q.run(QUESTION, { onReading: (tokens, seconds) => said.push([tokens, seconds]) });
		expect(q.quick()).toBe(true);
		for (const [i, x] of [s, q].entries()) {
			expect(said[i][0] / (size(x.ollama.requests[0]) / 3.2)).toBeCloseTo(1, 1);
			expect(said[i][1]).toBeCloseTo(said[i][0] / (i ? 20 : 100));
		}
		expect(said).toHaveLength(2);
	});

	it("what the server still has is not announced as to be read; with another model, window, prompt or tools, or too late, it is", async () => {
		vi.useFakeTimers({ toFake: ["Date"] });
		const changes: Record<string, (s: ReturnType<typeof slow>, extra: ToolDefinition[]) => void> = {
			nothing: () => undefined,
			model: (s) => void (s.cfg.model = "other"),
			window: (s) => void (s.cfg.numCtx = 30000),
			prompt: (s) => void (s.cfg.extraSystemPrompt = "Be brief."),
			tools: (_s, extra) => void extra.push(saying("one_more", () => "")),
			time: () => void vi.setSystemTime(Date.now() + 31 * 60_000),
		};
		const readAgain: string[] = [];
		for (const [what, change] of Object.entries(changes)) {
			const extra: ToolDefinition[] = [];
			const s = slow(100, [read("Sensors.md")], { cfg: { quickAnswers: false }, deps: { extraTools: () => extra } });
			let announced = 0;
			const cb = { onReading: () => announced++ };
			await s.run("x", cb);
			// Two steps, and the second had only the new lines to read.
			expect(announced).toBe(1);
			change(s, extra);
			await s.run("y", cb);
			if (announced > 1) readAgain.push(what);
		}
		expect(readAgain).toEqual(["model", "window", "prompt", "tools", "time"]);
	});

	it.each([
		// What was sent, over the server's own count of it: a text of other letters has more tokens.
		[2.5, 2.5],
		[4, 4],
		// Not believable: a server that counts something else.
		[1.5, 3.2],
		[6, 3.2],
	])("at %f characters a token by the server's count, the next request is measured with %f", async (real, used) => {
		const s = slow(100, [], { cfg: { quickAnswers: false } });
		const said: number[] = [];
		const cb = { onReading: (tokens: number) => said.push(tokens) };
		s.ollama.during = (req) => ({ message: { role: "assistant", content: "ok" }, promptTokens: Math.round(size(req) / real) });
		await s.run("x", cb);
		s.cfg.model = "other";
		await s.run("y", cb);
		expect(size(s.ollama.requests[1]) / said[1] / used).toBeCloseTo(1, 1);
	});

	it("only what the server reported is passed on", async () => {
		const usage: UsageInfo[] = [];
		const s = setup([{ content: "ok" }]);
		await s.run("x", { onUsage: (u) => usage.push(u) });
		expect(usage).toEqual([]);
		s.ollama.during = () => ({ message: { role: "assistant", content: "ok" }, promptTokens: 3000, evalDuration: 2_500_000 });
		await s.run("y", { onUsage: (u) => usage.push(u) });
		expect(usage).toEqual([{ promptTokens: 3000, completionTokens: 0, numCtx: 32768, evalMs: 3 }]);
	});

	it("a quick answer is given for what is left to read: the conversation counts, the cards of a /find do not", async () => {
		// Everything fixed has been read ahead. The rest is short, and the whole assistant as fast.
		const short = slow(20);
		await short.agent.warm();
		short.conv.messages = history({ aside: true });
		await short.run(QUESTION);
		expect(short.quick()).toBe(false);
		// A long conversation is still to be read.
		const long = slow(100);
		await long.agent.warm();
		long.conv.messages = history();
		await long.run(QUESTION);
		expect(long.quick()).toBe(true);
		// Neither the fixed part nor the conversation takes ten seconds here, both together do.
		const both = slow((await fixedTokens()) / 7);
		both.conv.messages = history();
		await both.run(QUESTION);
		expect(both.quick()).toBe(true);
		const alone = slow((await fixedTokens()) / 7);
		await alone.run(QUESTION);
		expect(alone.quick()).toBe(false);
	});

	/** The reading ahead of the whole prompt waits until it is let go; the few lines before it do not. */
	const held = async (o: { seconds: number; speed?: number }) => {
		const s = slow(o.speed ?? (await fixedTokens()) / o.seconds);
		let release = () => {};
		const state = { ended: false };
		s.ollama.during = (req) => {
			if (req.options?.num_predict !== 1 || !req.tools) return;
			return new Promise((resolve, reject) => {
				release = () => resolve(undefined);
				req.signal?.addEventListener("abort", () => ((state.ended = true), reject(new Error("aborted"))));
			});
		};
		const warming = s.agent.warm().catch(() => undefined);
		await settle();
		return { ...s, state, warming, release: () => release() };
	};

	it("a prompt almost read ahead is waited for, one just begun is not", async () => {
		vi.useFakeTimers({ toFake: ["Date"] });
		for (const [after, waits] of [[95, true], [40, false]] as const) {
			const s = await held({ seconds: 100 });
			vi.setSystemTime(Date.now() + after * 1000);
			const turn = s.run(QUESTION);
			await settle();
			expect(s.state.ended, `after ${after} s`).toBe(!waits);
			s.release();
			await Promise.all([turn, s.warming]);
			expect(s.quick()).toBe(!waits);
		}
	});

	it("a prompt read ahead hours ago has to be read again", async () => {
		vi.useFakeTimers({ toFake: ["Date"] });
		const s = slow(100);
		await s.agent.warm();
		vi.setSystemTime(Date.now() + 3 * 3_600_000);
		await s.run(QUESTION);
		expect(s.quick()).toBe(true);
	});

	it("a question does not wait for ever when the reading ahead fails at once", async () => {
		const s = slow(100);
		s.ollama.during = (req, n) => {
			if (n === 1) return s.ollama.requests.push(req) && Promise.reject(new OllamaError("out of memory", 500));
		};
		const warming = s.agent.warm().catch(() => "failed");
		await s.run(QUESTION);
		expect(await warming).toBe("failed");
		expect(s.answer()).toContain("24V.");
	});

	it("the speed is learned from the few lines first, then from the whole prompt, and from a quick answer", async () => {
		const timed = (promptTokens: number, seconds: number, loadDuration: number): ChatResponse => ({ message: { role: "assistant", content: "24V." }, promptTokens, promptEvalDuration: seconds * 1e9, loadDuration });
		const s = slow(undefined);
		let release = () => {};
		s.ollama.during = (req) => (req.tools ? new Promise((resolve) => (release = () => resolve(timed(10_000, 90, 1e6)))) : timed(500, 5, 4e9));
		const warming = s.agent.warm();
		await settle();
		// A computer nothing is known of is measured before the long part.
		expect(s.ollama.requests.map((r) => r.tools !== undefined)).toEqual([false]);
		expect(s.learned).toEqual([100]);
		release();
		await warming;
		expect(s.learned).toHaveLength(2);
		// Of the long prompt the first lines were read already.
		expect(s.learned[1]).toBeLessThan(10_000 / 90);
		expect(s.learned[1]).toBeGreaterThan(80);
		const q = slow(20);
		q.ollama.during = () => timed(2000, 20, 1e6);
		await q.run(QUESTION);
		expect(q.quick()).toBe(true);
		expect(q.learned).toHaveLength(1);
		expect(q.learned[0]).toBeLessThan(100);
	});

	it("a blank quick answer goes to the whole assistant, and that takes no step from the turn", async () => {
		const s = slow(20, [{ content: " \n" }, { content: "It is 24V." }], { cfg: { maxIterations: 1 } });
		await s.run(QUESTION);
		expect(s.ollama.requests).toHaveLength(2);
		expect(s.ollama.requests[1].messages.at(-1)?.role).toBe("tool");
		expect(s.answer()).toMatch(/^It is 24V\./);
	});

	it("pieces of an answer are passed on as they come, reasoning apart", async () => {
		const s = setup([{ content: "It is 24V.", thinking: "hmm" }]);
		const text: unknown[] = [];
		const thought: unknown[] = [];
		await s.run("x", { onAssistantDelta: (d) => text.push(d), onThinkingDelta: (d) => thought.push(d) });
		expect(text).toEqual(["It is", " 24V."]);
		expect(thought).toEqual(["hmm"]);
	});
});

describe("the outline in the instructions", () => {
	it("gets the larger share only when there are gists to show in it, not when they could be switched on", () => {
		// So many that the smaller share does not hold all their headings.
		const vault = new FakeVault(Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`Notes/Note ${i}.md`, `# Heading ${i} of a note with a long title\n\n## Second heading ${i}\n\nx`])));
		const length = (gist?: (path: string) => string | undefined) => buildSystemPrompt(vault, { ...config, numCtx: 32768 }, null, gist).length;
		const none = length();
		expect(length(() => undefined)).toBe(none);
		// One note that has a gist is enough.
		expect(length((p) => (p.endsWith(" 7.md") ? "About the belts." : undefined))).toBeGreaterThan(none);
	});
});

describe("a server with a small window", () => {
	const refused = async (s: ReturnType<typeof setup>) => (await s.run("x").catch((e: unknown) => e)) as ContextTooSmallError;

	it("the size named is enough, and the next smaller one would not have been", async () => {
		const s = setup([{ content: "ok" }]);
		s.ollama.serverContext = 4096;
		const { needed } = await refused(s);
		s.ollama.serverContext = Math.floor(needed * 0.7);
		expect(await refused(s)).toBeInstanceOf(ContextTooSmallError);
		expect(s.ollama.requests).toEqual([]);
		s.ollama.serverContext = needed;
		await s.run("x");
		expect(s.answer()).toBe("ok");
	});

	it("a size of zero says nothing: the setting holds", async () => {
		const s = setup([{ content: "ok" }], { cfg: { numCtx: 4096 } });
		s.ollama.serverContext = 0;
		await s.run("x");
		expect(s.answer()).toBe("ok");
	});

	it("a chat under way goes on with the instructions it has when new notes would make them too long", async () => {
		const probe = setup([{ content: "ok" }]);
		await probe.run("x");
		const fixed = probe.ollama.requests[0].messages[0].content.length + JSON.stringify(probe.ollama.requests[0].tools).length;
		let numCtx = 4096;
		while (!fitsWindow(numCtx, fixed)) numCtx += 16;
		const s = setup([{ content: "one" }, { content: "two" }]);
		s.ollama.serverContext = numCtx;
		await s.run("x");
		for (let i = 0; i < OUTLINE_DRIFT_LIMIT; i++) s.vault.seed(`${words(40)}${i}.md`, "x");
		await s.run("y");
		expect(s.answer()).toBe("two");
		// A new chat does not fit any more, and says so.
		await expect(s.agent.run(newConversation(), "x", {})).rejects.toBeInstanceOf(ContextTooSmallError);
	});

	it("instructions that grew under a chat are measured as they will be sent, not as they were", async () => {
		const s = setup([{ content: "one" }, { content: "two" }]);
		s.ollama.serverContext = 16384;
		await s.run("x");
		const before = structuredClone(s.conv.messages);
		s.cfg.extraSystemPrompt = "Always. ".repeat(6000);
		expect(await refused(s)).toBeInstanceOf(ContextTooSmallError);
		expect(s.conv.messages).toEqual(before);
		expect(s.ollama.requests).toHaveLength(1);
		s.cfg.extraSystemPrompt = "Always.";
		await s.run("y");
		expect(s.answer()).toBe("two");
		expect(s.ollama.requests[1].messages[0].content).toContain("Always.");
	});

	it("one that shrinks under a chat is noticed, and the chat stays as it is", async () => {
		const s = setup([{ content: "one" }, { content: "never" }]);
		s.ollama.serverContext = 32768;
		await s.run("x");
		const before = structuredClone(s.conv.messages);
		s.ollama.serverContext = 4096;
		expect(await refused(s)).toBeInstanceOf(ContextTooSmallError);
		expect(s.conv.messages).toEqual(before);
	});

	it("a small window keeps a sixth for the reply, not more than half of it", () => {
		expect(turnBudget(6144, 0)).toBe(Math.floor((6144 - 1024) * 3.2 * 0.97));
	});
});

describe("a conversation that outgrows the window", () => {
	const chars = (m: ChatMessage) => m.content.length + (m.context?.length ?? 0) + (m.thinking?.length ?? 0) + (m.tool_calls ? JSON.stringify(m.tool_calls).length : 0);
	const total = (ms: ChatMessage[]) => ms.reduce((n, m) => n + chars(m), 0);
	const begins = (m: ChatMessage) => m.role === "user" && !m.nudge;

	function conversation(r: Random): ChatMessage[] {
		const text = (max: number) => words(1 + r.below(max), r.pick(["gantry", "belt", "24V"]));
		const turn = (): ChatMessage[] => [
			{ role: "user", content: text(400), ...(r.chance(2) ? { context: text(200) } : {}) },
			...r
				.many(0, 5, (): ChatMessage[] =>
					r.chance(6)
						? [{ role: "assistant", content: text(900) }, { role: "user", content: "Go on.", nudge: true }]
						: [{ role: "assistant", content: r.chance(3) ? text(900) : "", ...(r.chance(3) ? { thinking: text(900) } : {}), tool_calls: [{ function: { name: "t", arguments: { q: text(200) } } }] }, ...r.many(1, 3, (): ChatMessage => ({ role: "tool", content: text(r.pick([80, 740, 3000])), tool_name: "t" }))],
				)
				.flat(),
			...(r.chance(4) ? [] : [{ role: "assistant", content: text(1500) } as ChatMessage]),
		];
		return r.many(1, 5, turn).flat();
	}

	/**
	 * What is cut, in this order, and no more than needed to come down to three quarters of the budget:
	 * long results of earlier turns, whole earlier turns, long results of this turn but the last two.
	 */
	it("loses the least useful first and never a word of the user or of this turn's answers", () =>
		each(1500, (r) => {
			const before = conversation(r);
			const budget = 1500 + r.below(12_000);
			const now = structuredClone(before);
			const told: ChatMessage[] = [];
			const cut = fitHistory(now, budget, (m) => told.push(m));
			if (total(before) <= budget) {
				expect(cut).toBe(false);
				return expect(now).toEqual(before);
			}
			expect(cut).toBe(true);
			const target = budget * 0.75;
			// What is left is the end of what there was, from the beginning of a turn.
			const gone = before.length - now.length;
			const was = before.slice(gone);
			expect(begins(now[0])).toBe(true);
			const start = now.findLastIndex(begins);
			const results = now.map((_, i) => i).filter((i) => i > start && now[i].role === "tool");
			const shorter = now.map((_, i) => i).filter((i) => now[i].content !== was[i].content);
			for (const i of shorter) {
				expect(now[i].role).toBe("tool");
				expect(now[i].content.length).toBeLessThan(was[i].content.length);
				expect(now[i].content.startsWith(was[i].content.slice(0, 300))).toBe(true);
				expect(now[i].content).toMatch(/\n\[earlier [^\]]*shortened[^\]]*\]$/);
			}
			expect(now.map((m) => ({ ...m, content: "" }))).toEqual(was.map((m) => ({ ...m, content: "" })));
			// The last two results of this turn are whole, and the model is told of the others.
			expect(shorter.filter((i) => results.slice(-2).includes(i))).toEqual([]);
			expect(told).toEqual(shorter.filter((i) => i > start).map((i) => now[i]));
			// Enough was cut, or there was nothing more to cut.
			const long = results.slice(0, -2).filter((i) => was[i].content.length > 750);
			if (total(now) > target) {
				expect(start).toBe(0);
				expect(shorter).toEqual(long);
			}
			// And not more than that: with the last cut taken back it is still too long.
			const last = shorter.at(-1);
			if (last !== undefined && (last > start || gone === 0)) expect(total(now) + was[last].content.length - now[last].content.length).toBeGreaterThan(target);
			if (gone > 0 && start > 0) {
				const turn = before.slice(before.slice(0, gone).findLastIndex(begins), gone);
				expect(total(now) + total(turn)).toBeGreaterThan(target);
				expect(shorter.filter((i) => i > start)).toEqual([]);
			}
		}));

	it.each<[string, Partial<ChatMessage>]>([
		["the state sent with a message", { role: "user", context: words(5000) }],
		["reasoning", { role: "assistant", thinking: words(5000) }],
		["the arguments of a call", { role: "assistant", tool_calls: [{ function: { name: "create_note", arguments: { content: words(5000) } } }] }],
	])("%s counts as well", (_what, long) => {
		const ms = [{ role: "user", content: "one" }, { content: "", ...long }, { role: "user", content: "two" }] as ChatMessage[];
		expect(fitHistory(ms, 4000)).toBe(true);
		expect(ms.map((m) => m.content)).toEqual(["two"]);
	});

	it("does not begin with a result whose call is gone", () => {
		const ms: ChatMessage[] = [{ role: "assistant", content: "" }, { role: "tool", content: "x" }, { role: "user", content: "one" }, { role: "assistant", content: words(5000) }];
		fitHistory(ms, 4000);
		expect(ms[0].content).toBe("one");
	});
});
