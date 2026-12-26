import { describe, expect, it } from "vitest";
import { relatedKey } from "../src/garden-memory";
import { linkedWith, nearSkip } from "../src/near";
import { OllamaError } from "../src/ollama";
import { bestLast, keepAliveMs, lastExchange, mayBecomeNotInPassages, normalizeReadSpeed, NOT_IN_PASSAGES, quickMessages, quickPaysOff, quickSystemPrompt, readingSpeed, saysNotInPassages } from "../src/quick";
import { gradePrompt, isNonAnswer, parseGrade, parseQuestions, parseQuizRequest, parseSince, QuizEngine, QuizSession, quizSourceText, renderReview, resultMarkdown, reviewNotePath, selectQuizNotes, sourceBudget, type QuizModelConfig, type QuizQuestion, type QuizResult } from "../src/quiz";
import { addableRelated, planRelatedLinks, proposeRelated, renderRelated } from "../src/related";
import { splitStable, StreamRenderer } from "../src/stream-blocks";
import type { ChatMessage, LectureInfo, NoteInfo } from "../src/types";
import { FakeOllama, FakeVault, type Scripted } from "./fakes";
import { each, edited, markdown } from "./random";
import { stopwatch } from "./spent";

/**
 * Quizzes, quick answers, the notes near the open one and a reply while it is written, to the letter
 * where a person would notice. Found by breaking the code on purpose (docs/development.md, "Do the
 * tests notice?").
 */

// Wednesday 2026-11-18, noon local time.
const NOW = new Date(2026, 10, 18, 12, 0);

describe("the date a quiz starts from", () => {
	it.each([
		["  yesterday ", "2026-11-17"],
		["yesterday?!", "2026-11-17"],
		["Oct. 3!", "2026-10-03"],
		["the  last  2  weeks", "2026-11-04"],
		["last 10 days", "2026-11-08"],
		["12 days ago", "2026-11-06"],
		["3  weeks  ago", "2026-10-28"],
		["last year", "2025-11-18"],
		["2 years ago", "2024-11-18"],
		["sunday", "2026-11-15"],
		["mon", "2026-11-16"],
		["wed", "2026-11-11"],
		["January 5", "2026-01-05"],
		["Oct  13", "2026-10-13"],
		["Oct 13 2025", "2025-10-13"],
		["Oct 13,  2025", "2025-10-13"],
		["10/31", "2026-10-31"],
		["10/13/2025", "2025-10-13"],
		["10/3/26", "2026-10-03"],
		["10/3/25", "2025-10-03"],
		["tues", "2026-11-17"],
		["last mon", "2026-11-16"],
		["last Thurs.", "2026-11-12"],
		["the last five weeks", "2026-10-14"],
		["a couple of weeks ago", "2026-11-04"],
		["twelve days ago", "2026-11-06"],
		["3 October", "2026-10-03"],
		["the 3rd of October 2025", "2025-10-03"],
		["October", "2026-10-01"],
		["December", "2025-12-01"],
		["Sept 9", "2026-09-09"],
	])("%j is understood", (phrase, date) => {
		expect(parseSince(phrase, NOW)).toBe(date);
	});

	it("a word that only begins like a month or a day is none", () => {
		for (const phrase of ["Marketing 2", "Mark 5", "decide 3", "mayor 1", "junk 4", "monkey", "sunny", "friends", "last money", "ma 5", "5 marks", "the last few", "zero days ago", "13/3", "3/40"]) expect(parseSince(phrase, NOW), phrase).toBeNull();
	});

	it("every day of the last year is found, however it is written", () => {
		const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
		const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
		for (let back = 0; back < 365; back++) {
			const at = new Date(2026, 10, 18 - back);
			const [y, m, d] = [at.getFullYear(), at.getMonth() + 1, at.getDate()];
			const month = MONTHS[m - 1];
			const written = [`${y}-${m}-${d}`, `${month} ${d}`, `${month.slice(0, 3)}. ${d}`, `${month} ${d}, ${y}`, `${m}/${d}`, `${m}/${d}/${y}`, `${back} days ago`, `the last ${back} days`];
			if (back >= 1 && back <= 7) written.push(DAYS[at.getDay()], `last ${DAYS[at.getDay()]}`);
			const date = `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
			for (const phrase of written) expect(parseSince(phrase, NOW), phrase).toBe(date);
		}
	});

	it("months are counted too, not only days and weeks", () => {
		// About 60 days, or two months by the calendar: either is right.
		expect(parseSince("2 months ago", NOW)).toMatch(/^2026-09-(18|19)$/);
		expect(parseSince("the last 2 months", NOW)).toMatch(/^2026-09-(18|19)$/);
	});

	it("a day without a year is the last one there was; a year that was written is kept", () => {
		expect(parseSince("Nov 18", NOW)).toBe("2026-11-18");
		expect(parseSince("11/18", NOW)).toBe("2026-11-18");
		expect(parseSince("Nov 19", NOW)).toBe("2025-11-19");
		expect(parseSince("December 1, 2026", NOW)).toBe("2026-12-01");
		expect(parseSince("12/1/2026", NOW)).toBe("2026-12-01");
	});

	it.each(["0/5", "13/13", "10/0", "10/32", "110/3", "10/123", "Oct 0", "Oct 32", "Oct 123", "12026-10-01", "2026-10-011", "1.5 weeks ago", ""])("%j is no date, and not taken for another one", (phrase) => {
		expect(parseSince(phrase, NOW)).toBeNull();
	});

	it("a year written with two digits is that year or not understood, never this year", () => {
		expect([null, "2025-10-03"]).toContain(parseSince("10/3/25", NOW));
	});
});

describe("what a quiz was asked for", () => {
	it.each([
		["  Quiz me on optics  ", "optics", undefined],
		["Quiz me on Node.js?!", "Node.js", undefined],
		["please  quiz  me  on  optics", "optics", undefined],
		["Quiz me on my  optics  notes", "optics", undefined],
		["Quiz me on optics notes !", "optics", undefined],
		["Quiz me since yesterday", "", "2026-11-17"],
		["Quiz me in the last 2 weeks", "", "2026-11-04"],
		["Quiz me last week", "", "2026-11-11"],
		["Quiz me on optics last  week", "optics", "2026-11-11"],
		["Quiz me on optics since  monday", "optics", "2026-11-16"],
		["Quiz me on optics in  the  last  2  weeks", "optics", "2026-11-04"],
		["Quiz me on optics in the past 10 days", "optics", "2026-11-08"],
		["Quiz me on notes about optics from yesterday", "notes about optics", "2026-11-17"],
		["Quiz me over the last 2 weeks", "", "2026-11-04"],
		["Quiz me from October 1", "", "2026-10-01"],
		["Quiz me from yesterday", "", "2026-11-17"],
		["Quiz me on quotes from Kant since October 1", "quotes from Kant", "2026-10-01"],
		["Quiz me on life after death since last month", "life after death", "2026-10-19"],
		["Quiz me on optics since 10/3/26", "optics", "2026-10-03"],
		["Quiz me one more time", "one more time", undefined],
		["Quiz me online safety", "online safety", undefined],
		["Quiz me on overfitting", "overfitting", undefined],
		["Quiz me over optics", "optics", undefined],
		["Quiz me from Optics.md", "Optics.md", undefined],
		["Quiz me on slides from Marketing 2", "slides from Marketing 2", undefined],
		["Quiz me on interviews from Mark 5", "interviews from Mark 5", undefined],
		["Quiz me on elections in May", "elections in May", undefined],
		["Quiz me, please", "", undefined],
		["Quiz me on optics please!", "optics", undefined],
		["Quiz me on my notes since October 1", "", "2026-10-01"],
		["TEST ME: optics", "optics", undefined],
		["Quiz me! On optics", "optics", undefined],
		["Quiz me. Topic: optics", "optics", undefined],
		["Quiz me; optics", "optics", undefined],
		["Quiz me—optics", "optics", undefined],
		["Quiz me – optics since monday", "optics", "2026-11-16"],
		// The word for what notes are can be the name of a folder.
		["Quiz me on my lectures", "lectures", undefined],
		["Quiz me on lectures", "lectures", undefined],
		["Quiz me on my notes", "notes", undefined],
		["Quiz me on my lectures since October 1", "lectures", "2026-10-01"],
		// A month without a day may be a person or a word; "since" makes it a date.
		["Quiz me on feedback from April", "feedback from April", undefined],
		["Quiz me on letters from Jan", "letters from Jan", undefined],
		["Quiz me on dialogue from August", "dialogue from August", undefined],
		["Quiz me on what happened after May", "what happened after May", undefined],
		["Quiz me on civil rights after the march", "civil rights after the march", undefined],
		["Quiz me on civil rights since the march", "civil rights since the march", undefined],
		["Quiz me on optics since April", "optics", "2026-04-01"],
		["Quiz me on optics from October", "optics", "2026-10-01"],
		["Quiz me on optics from April 3", "optics", "2026-04-03"],
		["Quiz me on light from the sun", "light from the sun", undefined],
		["Quiz me on vocabulary from the SAT", "vocabulary from the SAT", undefined],
		["Quiz me on optics from the 3rd of October", "optics", "2026-10-03"],
		["Quiz me on vitamin A this week", "vitamin A", "2026-11-11"],
		["Quiz me on hepatitis A last week", "hepatitis A", "2026-11-11"],
		["Quiz me on optics in the last couple of weeks", "optics", "2026-11-04"],
		["Quiz me on optics from the past few days", "optics", "2026-11-15"],
		["Quiz me on optics since a couple of weeks", "optics", "2026-11-04"],
		["Quiz me on optics since 2 weeks", "optics", "2026-11-04"],
		["Quiz me on lessons from a week", "lessons from a week", undefined],
	])("%j", (text, topic, since) => {
		expect(parseQuizRequest(text, NOW)).toEqual({ topic, since });
	});

	it("'this week' and 'this month' are dates, not part of the topic", () => {
		for (const [text, from, to] of [
			["Quiz me on optics this week", "2026-11-11", "2026-11-16"],
			["Quiz me on optics this  week", "2026-11-11", "2026-11-16"],
			["Quiz me on optics since this week", "2026-11-11", "2026-11-16"],
			["Quiz me on optics this month", "2026-10-18", "2026-11-01"],
			["Quiz me on optics this  month", "2026-10-18", "2026-11-01"],
		]) {
			const asked = parseQuizRequest(text, NOW)!;
			expect(asked.topic, text).toBe("optics");
			expect(asked.since! >= from && asked.since! <= to, `${text}: ${asked.since}`).toBe(true);
		}
	});

	it.each(["Dunkirk, the last week of the siege", "life in the last days of Rome", "letters from the last 2 weeks of the war", "letters from his last week", "songs from 4 years ago today", "slides from Captain Marvel 3", "lecture notes about optics"])("the topic %j keeps all its words: a part of it that looks like a date is none", (topic) => {
		expect(parseQuizRequest(`Quiz me on ${topic}`, NOW)).toEqual({ topic, since: undefined });
	});

	it("a page that was pasted behind the words is no work", () => {
		const spent = stopwatch();
		for (const s of ["in the last since over ", ", ", " ", "! ", "since 2 ", "please ", "notes "]) for (const end of ["", "x", "please", "since monday"]) parseQuizRequest(`Quiz me on ${s.repeat(40_000)}${end}`, NOW);
		// (Seconds each, when every word looks at all the words behind it.)
		expect(spent()).toBeLessThan(4000);
		expect(parseQuizRequest(`Quiz me on ${"belts and pulleys, ".repeat(5000)}since monday`, NOW)?.since).toBe("2026-11-16");
	});

	it("a sentence that only speaks of a quiz starts none", () => {
		for (const text of ["My teacher will test me on optics", "Don't quiz me on optics", "Test methods for the sensor", "test message", "quiz menu", "Test measurements of the gantry", "Test me's", "quiz", "Test Mel's idea", "quizme"]) expect(parseQuizRequest(text, NOW), text).toBeNull();
	});
});

const info = (path: string, mtime = 0): NoteInfo => ({ path, basename: path.split("/").pop()!.replace(/\.md$/, ""), folder: "", mtime, ctime: 0, size: 1 });
const lecture = (path: string, course: string, date: string): LectureInfo => ({ path, course, date, kind: "lecture", sentence: null });

describe("the notes a quiz is drawn from", () => {
	// The files are not named after their course, so only Lecture Companion knows which is which.
	const lectures = [lecture("Rec/c.md", "Machine Learning", "2026-10-09"), lecture("Rec/a.md", "Machine Learning", "2026-09-25"), lecture("Rec/h.md", "World History", "2026-10-01"), lecture("Rec/b.md", "Machine Learning", "2026-10-02")];
	const pick = (topic: string, since?: string, max?: number) => selectQuizNotes([], { topic, since }, lectures, max);

	it("the lectures of the course that was named, in full, in part or with a word more, oldest first", () => {
		for (const topic of ["Machine Learning", "machine", " learning ", "the machine learning exam"]) expect(pick(topic), topic).toEqual(["Rec/a.md", "Rec/b.md", "Rec/c.md"]);
		expect(pick("world history")).toEqual(["Rec/h.md"]);
		expect(pick("chemistry")).toEqual([]);
	});

	it("those since the day that was named, that day too, and of too many the latest", () => {
		expect(pick("machine learning", "2026-10-02")).toEqual(["Rec/b.md", "Rec/c.md"]);
		expect(pick("machine learning", undefined, 2)).toEqual(["Rec/b.md", "Rec/c.md"]);
	});

	it("without a topic every course's lectures since then", () => {
		expect(pick("", "2026-10-01")).toEqual(["Rec/h.md", "Rec/b.md", "Rec/c.md"]);
		expect(selectQuizNotes([info("Optics.md")], { topic: "" })).toEqual([]);
		// And where there are no lectures, the notes since then.
		const notes = [info("Old 2026-09-01.md"), info("New 2026-11-12.md"), info("Newer 2026-11-14.md")];
		expect(selectQuizNotes(notes, { topic: "", since: "2026-11-01" })).toEqual(["New 2026-11-12.md", "Newer 2026-11-14.md"]);
		// (A topic of one letter is searched for by the caller, not taken for none.)
		expect(selectQuizNotes(notes, { topic: "C", since: "2026-11-01" })).toEqual([]);
	});

	it("a course is named by whole words, or by the beginning of one", () => {
		const web = [info("Web/HTML basics.md"), info("Notes/Biochemistry.md")];
		const courses = [lecture("Rec/1.md", "ML", "2026-10-01"), lecture("Rec/2.md", "", "2026-10-02"), lecture("Rec/3.md", "Chemistry 101", "2026-10-03"), lecture("Rec/4.md", "CSCI-470", "2026-10-04")];
		const of = (topic: string) => selectQuizNotes(web, { topic }, courses);
		expect(of("HTML basics")).toEqual(["Web/HTML basics.md"]);
		expect(of("ml")).toEqual(["Rec/1.md"]);
		expect(of("the ML exam")).toEqual(["Rec/1.md"]);
		expect(of("chem")).toEqual(["Rec/3.md"]);
		expect(of("biochemistry")).toEqual(["Notes/Biochemistry.md"]);
		expect(of("csci 470")).toEqual(["Rec/4.md"]);
		expect(of("101")).toEqual(["Rec/3.md"]);
	});

	it("a course is known however its name is written, also in a language without spaces", () => {
		const courses = [lecture("Rec/1.md", "Optics", "2026-10-01"), lecture("Rec/2.md", "机器学习", "2026-10-02"), lecture("Rec/3.md", "C#", "2026-10-03")];
		const of = (topic: string, since?: string) => selectQuizNotes([], { topic, since }, courses);
		for (const topic of ['"Optics"', "[[Optics]]", "optics' basics", "#optics", "optics – part 2", "*Optics*"]) expect(of(topic), topic).toEqual(["Rec/1.md"]);
		expect(of("机器学习的反向传播")).toEqual(["Rec/2.md"]);
		expect(of("C#")).toEqual(["Rec/3.md"]);
		expect(of("C++")).toEqual([]);
		// All of them.
		expect(of("lectures")).toEqual(["Rec/1.md", "Rec/2.md", "Rec/3.md"]);
		expect(of("lectures", "2026-10-02")).toEqual(["Rec/2.md", "Rec/3.md"]);
	});

	it("notes named after the topic when no lecture fits: another topic, or no lecture since then", () => {
		const notes = [info("Notes/Optics.md"), info("Notes/Machine learning 2026-11-01.md")];
		expect(selectQuizNotes(notes, { topic: "optics" }, lectures)).toEqual(["Notes/Optics.md"]);
		expect(selectQuizNotes(notes, { topic: "machine learning", since: "2026-10-20" }, lectures)).toEqual(["Notes/Machine learning 2026-11-01.md"]);
	});

	it("a note has every word of the topic, a word of two letters too", () => {
		const notes = [info("ML/Trees.md"), info("ML/Nets.md"), info("Garden/Trees.md")];
		expect(selectQuizNotes(notes, { topic: "ML" })).toEqual(["ML/Trees.md", "ML/Nets.md"]);
		expect(selectQuizNotes(notes, { topic: "ml  trees" })).toEqual(["ML/Trees.md"]);
	});

	it("notes come oldest first, from the day that was named on, and of too many the latest are taken", () => {
		const notes = [info("Optics 2026-10-09.md"), info("Optics 2026-09-25.md"), info("Optics undated.md", new Date(2026, 9, 5).getTime()), info("Optics 2026-10-02.md")];
		const sorted = ["Optics 2026-09-25.md", "Optics 2026-10-02.md", "Optics undated.md", "Optics 2026-10-09.md"];
		expect(selectQuizNotes(notes, { topic: "optics" })).toEqual(sorted);
		expect(selectQuizNotes(notes, { topic: "optics", since: "2026-10-02" })).toEqual(sorted.slice(1));
		expect(selectQuizNotes(notes, { topic: "optics" }, [], 2)).toEqual(sorted.slice(2));
	});
});

describe("the text of a note as the model gets it", () => {
	it("without properties and pictures, its lines as they are, cut only when it is too long", () => {
		const note = "---\ntags: [x]\n---\n\n# Lens\nOne.\nTwo ![[lens drawing.png]]here.\n\n\n\n\nThree.\n\n";
		const text = "# Lens\nOne.\nTwo here.\n\nThree.";
		expect(quizSourceText(note, 1000)).toBe(text);
		expect(quizSourceText(note, text.length)).toBe(text);
		// What was left out is said, so the model does not take the end of the text for the end of the note.
		expect(quizSourceText(note, 10)).toBe(`${text.slice(0, 10)}\n[…]`);
	});
});

describe("which note a question came from", () => {
	const LENS = "# Lens\n\nA convex lens focuses parallel light in its focal point.\n";
	const PRISM = "# Prism\n\nA prism splits white light into its colours at the second face.\n";
	const notes = [
		{ path: "Uni/Optics/Lens.md", content: PRISM },
		{ path: "Optics/Lens.md", content: LENS },
		{ path: "Optics/Prism.md", content: PRISM },
	];
	const asked = { question: "What does it do?", answer: "It works with light.", quote: "" };
	const source = (over: Record<string, unknown>) => parseQuestions(JSON.stringify([{ ...asked, ...over }]), notes).map((q) => q.source);

	it.each([
		["Optics/Lens.md", "Optics/Lens.md"],
		["optics/lens", "Optics/Lens.md"],
		[" [[Optics/Prism]] ", "Optics/Prism.md"],
		["Prism.md", "Optics/Prism.md"],
		["uni/optics/LENS.MD", "Uni/Optics/Lens.md"],
	])("%j is %s", (written, path) => {
		expect(source({ source: written })).toEqual([path]);
	});

	it("a path without its first folder still leads to the note", () => {
		expect(parseQuestions(JSON.stringify([{ ...asked, source: "Optics/Lens.md" }]), notes.slice(0, 1)).map((q) => q.source)).toEqual(["Uni/Optics/Lens.md"]);
	});

	it("with a wrong path the quoted sentence decides, and without either the question is left out", () => {
		expect(source({ source: "Lecture 3", quote: "a convex lens **focuses** parallel light" })).toEqual(["Optics/Lens.md"]);
		expect(source({ source: "Lecture 3" })).toEqual([]);
		expect(source({ source: "Lecture 3", quote: "A mirror turns light around." })).toEqual([]);
	});

	it("a quote of nothing but quotation marks leads to no note", () => {
		for (const quote of ['""', "“”", " ", '" "']) expect(parseQuestions(JSON.stringify([{ question: "Q?", answer: "An answer.", source: "", quote }]), [{ path: "A.md", content: "Some text." }]), quote).toEqual([]);
	});

	it("three backticks in a question or an answer stay", () => {
		const reply = JSON.stringify([{ question: "How is a code block opened?", answer: "With ```js on its own line.", source: "A.md", quote: "" }]);
		for (const raw of [reply, ["```json", reply, "```"].join("\n"), ["Here you are:", "```", reply, "```", "Good luck!"].join("\n")]) expect(parseQuestions(raw, [{ path: "A.md", content: "Some text." }])[0]?.answer, raw).toBe("With ```js on its own line.");
	});

	it("what is kept has no blank ends, and the same question is asked once", () => {
		const twice = [{ question: " What does a prism do? ", answer: " It splits light.\n", quote: " A prism splits white light ", source: "Prism" }, { question: "WHAT does a prism do?", answer: "Again.", source: "Prism" }, { question: "Why?", answer: "Because.", source: "Prism" }];
		const kept = parseQuestions(JSON.stringify(twice), notes);
		expect(kept.map((q) => q.question)).toEqual(["What does a prism do?", "Why?"]);
		expect(kept[0]).toMatchObject({ answer: "It splits light.", quote: "A prism splits white light" });
	});

	it("without a passage to point at, the link leads to the note, also with '.md' inside its name", () => {
		const cite = (path: string) => parseQuestions(JSON.stringify([{ ...asked, source: path }]), [{ path, content: "Short.\n" }])[0].cite;
		expect(cite("Optics/Lens.md")).toBe("[[Optics/Lens]]");
		expect(cite("Saved .md files.md")).toBe("[[Saved .md files]]");
		expect(parseQuestions(JSON.stringify([{ ...asked, source: "Saved .md files" }]), [{ path: "Saved .md files.md", content: "Short.\n" }])).toHaveLength(1);
	});
});

describe("grading an answer", () => {
	const question: QuizQuestion = { question: "What does a prism do?", answer: "It splits white light.", source: "Prism.md", quote: "A prism splits white light into its colours.", cite: "[[Prism]]" };
	const config: QuizModelConfig = { model: "m", numCtx: 8192, keepAlive: "1m" };
	const engine = (turns: Scripted[], over: Partial<QuizModelConfig> = {}) => {
		const ollama = new FakeOllama(turns);
		return { ollama, quiz: new QuizEngine(ollama.asClient(), () => ({ ...config, ...over })) };
	};
	const VERDICT = { content: '{"verdict":"correct","feedback":"Yes."}' };

	it("a skipped question is wrong without asking the model, however it is skipped", () => {
		for (const text of ["", "  ", "?", "???", "---", "pass", "next!", " Skip. ", "idk", "I don't know", "i dont know", "I  don't  know...", "I don’t know", "i do not know", "idontknow", "no idea", "dunno"]) expect(isNonAnswer(text), text).toBe(true);
		for (const text of ["pass the light on", "next to the lens", "-5", "no", "I know: it splits light", "Why?", "I don't know, a lens?"]) expect(isNonAnswer(text), text).toBe(false);
	});

	it("the model sees the question, the right answer, the passage, the note and what was said", async () => {
		const { ollama, quiz } = engine([VERDICT]);
		await quiz.grade(question, "It makes a rainbow", "# Prism\n\nThe whole note.");
		const asked = ollama.requests[0].messages.map((m) => m.content).join("\n");
		for (const part of [question.question, question.answer, question.quote, "The whole note.", "It makes a rainbow", '"verdict"']) expect(asked).toContain(part);
	});

	it("nothing is said of a passage or a note there is none of", () => {
		const bare = gradePrompt({ ...question, quote: "" }, "A rainbow", "");
		expect(bare).not.toMatch(/passage:|source:/);
		expect(bare).toContain("A rainbow");
	});

	it("the verdict decides, not a word in what is said about it", () => {
		const grade = (verdict: string, feedback: string) => parseGrade(JSON.stringify({ verdict, feedback }));
		expect(grade("correct", " Nothing wrong here, not even partially. ")).toEqual({ verdict: "correct", feedback: "Nothing wrong here, not even partially." });
		expect(grade("wrong", "Only partially there; the correct answer is light.").verdict).toBe("wrong");
		expect(grade("Partly right", "Half.").verdict).toBe("partial");
		expect(grade("Right", "Yes.").verdict).toBe("correct");
		for (const no of ["not correct", "Not right", "not really correct", "isn't correct", "isn’t right", "INCORRECT", "not_correct", "false"]) expect(grade(no, "Correct would be light.").verdict, no).toBe("wrong");
		for (const half of ["Not quite right", "not entirely correct", "mostly correct", "almost right", "partially_correct", "incomplete"]) expect(grade(half, "Correct would be light.").verdict, half).toBe("partial");
		for (const yes of ["Correct!", "correctly answered", "that is right", "CORRECT"]) expect(grade(yes, "Not wrong.").verdict, yes).toBe("correct");
	});

	it("a verdict under another name, or as yes and no, is one", () => {
		const said = (reply: Record<string, unknown>) => parseGrade(JSON.stringify({ feedback: "Well done.", ...reply })).verdict;
		for (const yes of [{ grade: "correct" }, { result: "Correct" }, { correct: true }, { verdict: "exactly right" }, { verdict: "Absolutely_right!" }, { verdict: "", grade: "correct" }]) expect(said(yes), JSON.stringify(yes)).toBe("correct");
		for (const no of [{ grade: "incorrect" }, { result: "wrong" }, { correct: false }, { correct: "yes" }, { answer: "correct" }, { verdict: "wrong", correct: true }, { verdict: "hardly right" }, {}]) expect(said(no), JSON.stringify(no)).not.toBe("correct");
		expect(said({ grade: "partially correct" })).toBe("partial");
		// Without JSON, the first sentence is the verdict and the rest is about the matter.
		expect(parseGrade("Correct. Light is partly reflected by the drop.").verdict).toBe("correct");
		expect(parseGrade("Good try! That is not correct. It is light.").verdict).toBe("wrong");
	});

	it("a bad mark in place of a verdict is one, whatever is praised in the feedback", () => {
		const graded = (reply: Record<string, unknown>) => parseGrade(JSON.stringify(reply)).verdict;
		for (const mark of ["fail", "Failed", "F", "0", "0/5", "0 out of 5", "0%", "none", "no match", "not answered", "inaccurate", "insufficient", "missing", 0, "false", false, "no", "No."])
			for (const feedback of ["You correctly named the lens, but the question was about the prism.", "Correct answer: the prism.", "Correct would be the prism.", "The student did not answer correctly.", ""])
				for (const key of ["verdict", "grade", "result"]) expect(graded({ [key]: mark, feedback }), `${key} ${mark} ${feedback}`).toBe("wrong");
		expect(graded({ verdict: "half right", feedback: "You correctly named the lens but not the prism." })).toBe("partial");
		expect(graded({ verdict: "half", feedback: "Correct would be the prism." })).toBe("partial");
		// A good one is one too, unless the feedback says otherwise.
		for (const mark of ["A", "5/5", "100%", "pass", true, "true", "yes"]) {
			expect(graded({ verdict: mark, feedback: "Well done." }), String(mark)).toBe("correct");
			expect(graded({ verdict: mark, feedback: "Correct! As a result, the light is partly reflected." }), String(mark)).toBe("correct");
			expect(graded({ verdict: mark, feedback: "Your answer is not correct." }), String(mark)).toBe("wrong");
		}
		// Without any, what is said is all there is. ("null" is no mark.)
		for (const none of [{}, { verdict: null }, { verdict: "" }, { grade: {} }]) expect(graded({ ...none, feedback: "You correctly named the lens." }), JSON.stringify(none)).toBe("correct");
		// One that says nothing makes a word of praise no judgement.
		for (const mark of ["B-", "7", 3, "ok?"]) {
			expect(graded({ grade: mark, feedback: "You said the prism bends light correctly, which it doesn't." }), String(mark)).toBe("wrong");
			expect(graded({ grade: mark, feedback: "Correct answer: the prism." }), String(mark)).toBe("wrong");
		}
	});

	it("words about the matter are no verdict: a result, a result's part, incomplete combustion", () => {
		for (const [text, verdict] of [
			["That is wrong. The result is correct only for small angles.", "wrong"],
			["Incorrect. The result is that light is correctly focused.", "wrong"],
			["Incorrect. The result would be correct for 12V.", "wrong"],
			["That's right. The result of a wrong tension is a skipped tooth.", "correct"],
			["Correct! As a result, the light is partly reflected.", "correct"],
			["Your answer is correct. The result is an incomplete circuit.", "correct"],
			["You did not name the lens correctly.", "wrong"],
			["Correct answer: the prism.", "wrong"],
			["Your explanation holds. Result: correct", "correct"],
		])
			for (const raw of [text, JSON.stringify({ feedback: text })]) expect(parseGrade(raw).verdict, raw).toBe(verdict);
		const yesNo = (correct: boolean, feedback: string) => parseGrade(JSON.stringify({ correct, feedback })).verdict;
		expect(yesNo(true, "Yes, incomplete dominance gives pink flowers.")).toBe("correct");
		expect(yesNo(true, "Correct! Incomplete combustion produces carbon monoxide.")).toBe("correct");
		expect(yesNo(false, "The answer is incomplete combustion, not oxidation.")).toBe("wrong");
		expect(yesNo(true, "Incomplete. The lens is missing.")).toBe("partial");
		expect(yesNo(true, "That is partly true: it is a lens, but not a convex one.")).toBe("partial");
		expect(yesNo(true, "Light is partly reflected, as you say.")).toBe("correct");
		expect(yesNo(true, "Good, but it's a little incomplete: the lens is missing.")).toBe("partial");
	});

	it("a mark in place of a verdict says nothing: what is said about the answer decides", () => {
		for (const mark of ["A", "5/5", "100%", "pass", "B-", "10"])
			for (const key of ["verdict", "grade", "result"]) {
				const graded = (feedback: string) => parseGrade(JSON.stringify({ [key]: mark, feedback })).verdict;
				expect(graded("Correct, it is the lens."), `${key} ${mark}`).toBe("correct");
				expect(graded("That is wrong: it is the lens."), `${key} ${mark}`).toBe("wrong");
				expect(graded("Partially correct: the lens is missing."), `${key} ${mark}`).toBe("partial");
			}
		expect(parseGrade('{"verdict": "yes", "feedback": "It is the lens."}').verdict).toBe("correct");
		expect(parseGrade('{"verdict": "No.", "feedback": "Correct is the lens."}').verdict).toBe("wrong");
		// The mark first and the verdict under another name.
		expect(parseGrade('{"grade": "B", "result": "partially correct", "feedback": "Correct is the lens."}').verdict).toBe("partial");
	});

	it("yes and no have no word for an answer that is half right: the feedback has it", () => {
		const graded = (correct: boolean, feedback: string) => parseGrade(JSON.stringify({ correct, feedback })).verdict;
		for (const half of ["Partially correct. You left out the lens.", "Mostly correct, the lens is missing.", "That is almost right.", "Not quite right: it is a prism.", "Your answer is incomplete."])
			for (const correct of [true, false]) expect(graded(correct, half), `${correct} ${half}`).toBe("partial");
		expect(graded(true, "Yes: light is partly reflected, partly bent.")).toBe("correct");
		expect(graded(false, "The correct answer is that light is partly reflected.")).toBe("wrong");
	});

	it("'Correct, but …' is not the verdict 'correct', in whatever way it goes on", () => {
		for (const [text, verdict] of [
			["Correct, but incomplete: you forgot the role of chlorophyll.", "partial"],
			["That's right, but only partly. The lens is missing.", "partial"],
			["Correct, but not quite complete.", "partial"],
			["Correct – but incomplete, since the date is missing.", "partial"],
			["That is correct, although only partially: 1789 is missing.", "partial"],
			["Your answer is right, but not fully complete.", "partial"],
			["Correct, however the answer is incomplete.", "partial"],
			["Correct, incomplete though.", "partial"],
			["Right, but wrong century.", "wrong"],
			["Right, but that is not correct for the question asked.", "wrong"],
			["Correct, light is partly reflected.", "correct"],
			["Correct, the water is only partially absorbed by the soil.", "correct"],
			["Correct – an incomplete combustion gives soot.", "correct"],
			["Correct, and the light is partly reflected.", "correct"],
		])
			for (const raw of [text, JSON.stringify({ feedback: text })]) expect(parseGrade(raw).verdict, raw).toBe(verdict);
		// With a verdict of its own nothing in the feedback counts.
		for (const verdict of ["correct", "partial", "wrong"]) expect(parseGrade(JSON.stringify({ verdict, feedback: "Correct, but incomplete." })).verdict).toBe(verdict);
	});

	it("'incomplete' is half right when it is said of the answer, however the sentence goes on, not when it is said of the matter", () => {
		const graded = (correct: boolean, feedback: string) => parseGrade(JSON.stringify({ correct, feedback })).verdict;
		for (const half of ["Correct, but incomplete.", "Correct but incomplete. You did not mention the lens.", "Your answer is incomplete because you did not mention the lens.", "Your answer is incomplete and does not mention the lens.", "The answer provided is incomplete. The lens is missing.", "Your answer is incomplete as it leaves out the date.", "The answer is incomplete, the date is missing.", "The response is correct but incomplete.", "Your explanation was somewhat incomplete.", "This is an incomplete answer.", "The answer seems incomplete", "Good, but the reasoning is incomplete.", "Good, but your description of the lens is incomplete.", "Good start, but the list you gave is incomplete: the date is missing.", "Good, though still incomplete: the lens is missing."])
			for (const correct of [true, false]) expect(graded(correct, half), `${correct} ${half}`).toBe("partial");
		for (const matter of ["It is incomplete dominance, not codominance.", "Yes, that is called an incomplete circuit.", "That is an incomplete combustion.", "Incomplete combustion gives soot.", "This is incomplete metamorphosis.", "You said that combustion is incomplete.", "It is so that combustion is incomplete with too little oxygen.", "Gödel showed that arithmetic is incomplete.", "The battery is full, but the circuit is incomplete.", "You remembered that the d subshell is incomplete in transition metals.", "You mentioned that penetrance is incomplete."])
			for (const correct of [true, false]) expect(graded(correct, matter), `${correct} ${matter}`).toBe(correct ? "correct" : "wrong");
	});

	it("a good word in place of a verdict is one, as its opposite is", () => {
		const graded = (verdict: unknown, feedback: string) => parseGrade(JSON.stringify({ verdict, feedback })).verdict;
		for (const good of ["accurate", "Good", "great", "excellent", "very good", "perfect", "complete", "valid", "acceptable", "satisfactory", "sufficient", "match", "matches"]) {
			expect(graded(good, "You correctly explained that the lens bends the light."), good).toBe("correct");
			expect(graded(good, "That is wrong. It is the prism."), good).toBe("wrong");
		}
		for (const bad of ["inaccurate", "insufficient", "no match", "unsatisfactory", "irrelevant", "poor", "off-topic", "not good", "2/10"]) expect(graded(bad, "You correctly say that light bends, but that was not the question."), bad).toBe("wrong");
	});

	it("a good mark gives way to a verdict in the feedback, not to a word in it", () => {
		for (const text of ["There is nothing wrong with your answer.", "Nothing is wrong here.", "Light is partly reflected, just as you say.", "You explained well why the older theory was wrong.", "You explained that the circuit is incomplete.", "You not only correctly named the lens but also what it does."])
			for (const mark of [{ verdict: "yes" }, { verdict: "true" }, { verdict: true }, { grade: "A" }, { grade: "5/5" }, { correct: true, grade: "A" }, { correct: true, grade: "5/5" }]) expect(parseGrade(JSON.stringify({ ...mark, feedback: text })).verdict, `${JSON.stringify(mark)} ${text}`).toBe("correct");
		expect(parseGrade('{"verdict": "yes", "feedback": "That is wrong. It is the prism."}').verdict).toBe("wrong");
		expect(parseGrade('{"verdict": "yes", "feedback": "Partially correct. The date is missing."}').verdict).toBe("partial");
	});

	it("and to what the feedback says of the answer further on: half right is not shown as right", () => {
		for (const [text, verdict] of [
			["Partially correct, but the date is missing.", "partial"],
			["Your answer is correct but incomplete.", "partial"],
			["Good start. Your answer is partially true.", "partial"],
			["You correctly named the treaty, but your answer is incomplete.", "partial"],
			["Your answer is mostly correct, but the pH was not mentioned.", "partial"],
			["Almost right, but the torque is 5 Nm.", "partial"],
			["The student's answer is not correct because it is the prism.", "wrong"],
			["Good try, but that is not correct. It is the prism.", "wrong"],
			["Close, but your answer is not correct: the capital is Canberra.", "wrong"],
			["The answer given is wrong, the capital is Canberra.", "wrong"],
			["Well done, you named both causes.", "correct"],
			["You explained that the older view was not correct.", "correct"],
			["You rightly say that light is only partly absorbed.", "correct"],
			["Good, you saw that incomplete combustion gives CO.", "correct"],
			["Correct, but the notes also mention 1649.", "correct"],
			["Good work! You noticed that the first estimate was wrong.", "correct"],
			["Your answer matches the notes; nothing is missing.", "correct"],
			["Nothing in your answer is wrong.", "correct"],
			["Correct. An answer that says 24V is wrong.", "correct"],
			["You explained that Newton's theory is nearly correct at low speed.", "correct"],
		])
			for (const mark of [{ verdict: "yes" }, { verdict: true }, { verdict: "true" }, { grade: "A" }, { verdict: "good" }, { grade: "5/5" }]) expect(parseGrade(JSON.stringify({ ...mark, feedback: text })).verdict, `${JSON.stringify(mark)} ${text}`).toBe(verdict);
	});

	it("yes and no have no word for half right, whatever the field is called; other bad marks have", () => {
		for (const field of ["verdict", "grade", "result", "correct"])
			for (const no of [false, "false", "no", "No."]) {
				if (field === "correct" && no !== false) continue;
				expect(parseGrade(JSON.stringify({ [field]: no, feedback: "Partially correct. The date is missing." })).verdict, `${field} ${no}`).toBe("partial");
				expect(parseGrade(JSON.stringify({ [field]: no, feedback: "You correctly named the treaty, but that was not the question." })).verdict, `${field} ${no}`).toBe("wrong");
			}
		for (const bad of ["fail", "F", "0/5"]) expect(parseGrade(JSON.stringify({ verdict: bad, feedback: "Partially correct. The date is missing." })).verdict, bad).toBe("wrong");
	});

	it("without a verdict field: a comma after 'correct' takes it back only when what follows says so, and 'wrong' is never taken back", () => {
		for (const [text, verdict] of [
			["Correct, just as the notes say. The older theory was wrong.", "correct"],
			["Correct, only the wording differs. Nothing is wrong with it.", "correct"],
			["Correct, just as the notes say: light is partly reflected.", "correct"],
			["Correct, not only for the lens but for the mirror as well.", "correct"],
			["Correct, but the notes also give the date. It is not wrong to leave it out.", "correct"],
			["Correct, but incomplete.", "partial"],
			["Correct, but you missed the date. Your answer is incomplete.", "partial"],
			["Correct, but not the whole story: the answer is only partially complete.", "partial"],
			["Correct, but you left out a part. That is wrong: the date matters.", "wrong"],
			["Incorrect, not the lens but the prism. The rest is partly absorbed.", "wrong"],
			["Incorrect, but close. The valve is partly open at idle.", "wrong"],
			["Partially correct, but the date is wrong.", "partial"],
			// Taken back by a sentence after it, in whatever words that speaks of the answer.
			["Correct, but you missed the second cause. This makes your answer incomplete.", "partial"],
			["That's correct, but you forgot to mention chlorophyll. So your answer is incomplete.", "partial"],
			["Your answer is correct, but it does not mention the date. It is only partially correct.", "partial"],
			["Your answer is correct, but it leaves out the unit. Therefore, it is incomplete.", "partial"],
			["Correct, but you only named one of the two causes. This is a partially correct answer.", "partial"],
			["Correct, but the date is missing. Overall: partially correct.", "partial"],
			["Correct, but you missed the date. That is an important part. Your answer is incomplete.", "partial"],
			["Correct, but the year is 1789, not 1798. That part is wrong.", "wrong"],
			["That's correct, but you said Ohm. That is wrong, it was Volta.", "wrong"],
			["Correct, though short. The membrane is partially permeable, as the notes say.", "correct"],
			["Correct, but the spelling is Kirchhoff. The circuit in the notes is incomplete.", "correct"],
			// "Not complete" is what "incomplete" is.
			["Correct, but not complete.", "partial"],
			["Correct, not complete.", "partial"],
			["Verdict: Correct, not complete.", "partial"],
			["Correct, although not complete.", "partial"],
			["Correct, but not complete yet.", "partial"],
			['{"verdict":"correct, not complete"}', "partial"],
			['{"verdict":"correct_not_complete"}', "partial"],
			['{"verdict":"correct, but not complete enough"}', "partial"],
			['{"verdict":"yes","feedback":"The answer is a mirror. That is wrong."}', "wrong"],
			["Interesting. The answer is the prism. That is incorrect, it is the lens.", "wrong"],
			["The answer is that light bends, but that is only partially correct.", "partial"],
			["Correct. The reaction is not complete at that point.", "correct"],
			["Correct, but not complete. You left out the date.", "partial"],
			["That's right, but not complete: the unit is missing.", "partial"],
			["Your answer is correct but not complete.", "partial"],
		])
			for (const raw of [text, JSON.stringify({ feedback: text })]) expect(parseGrade(raw).verdict, raw).toBe(verdict);
	});

	it("a word about the matter behind 'your answer is …' does not overturn a mark", () => {
		for (const text of [
			"Your answer is correct and explains why the older theory was wrong.",
			"Exactly! Your answer is correct and shows why the first design was wrong.",
			"Your answer is accurate and mentions that the membrane is partially permeable.",
			"Great job! That's correct, light is partly reflected and partly refracted.",
			"Well done! That's right, the light is partly absorbed.",
			"Good! That's Dalton's law of partial pressures.",
			"You explained that the reaction is not complete.",
		])
			for (const mark of ["yes", "true", "A", "5/5"]) expect(parseGrade(JSON.stringify({ verdict: mark, feedback: text })).verdict, `${mark} ${text}`).toBe("correct");
		for (const text of [
			"Your answer is incorrect because the membrane is partially permeable, not fully permeable.",
			"Your answer is wrong because the light is only partly absorbed.",
			"The answer is incomplete combustion, not oxidation.",
			"The answer is Dalton's law of partial pressures.",
		])
			for (const mark of ["no", false, "false"]) expect(parseGrade(JSON.stringify({ verdict: mark, feedback: text })).verdict, `${mark} ${text}`).toBe("wrong");
		// Praise first: what is said of the answer after it still counts.
		for (const [text, verdict] of [
			["That's a good start. However, your answer is not correct.", "wrong"],
			["That is close. Your answer is only partially correct.", "partial"],
			["Good. Your answer is not complete: the date is missing.", "partial"],
		])
			expect(parseGrade(JSON.stringify({ verdict: "yes", feedback: text })).verdict, text).toBe(verdict);
	});

	it("praise first, the verdict after it: half right or wrong is never shown as right", () => {
		for (const [text, verdict] of [
			// Of a part, then of the whole.
			["You correctly identified the lens. That part is correct, but the function of the retina is missing. The answer is incomplete.", "partial"],
			["You named the lens. That part is correct. However, your answer is incomplete.", "partial"],
			["You named the lens. That is correct. However, your answer is incomplete.", "partial"],
			["You named the lens. That part is right. But your answer is not correct for the retina.", "wrong"],
			// Behind a clause about the matter.
			["The student's answer is correct in stating that the lens focuses light, but it is not entirely correct about the retina.", "partial"],
			["Your answer is correct because it names the lens, but it is incomplete.", "partial"],
			["Your answer is correct as far as it goes, but incomplete.", "partial"],
			["Your answer is good, however, it is incomplete.", "partial"],
			["Your answer is right that the lens bends light, but wrong about the retina.", "wrong"],
			["Your answer is right as to the year but wrong as to the place.", "wrong"],
			["Your answer is correct when it comes to the cause, but wrong about the date.", "wrong"],
			["Good. The explanation is right that heat flows, but the direction is wrong.", "wrong"],
			["Your answer is correct except that the year is wrong.", "wrong"],
			["Your answer is 1798, which is wrong.", "wrong"],
			// In a list of what the answer is.
			["Your answer is close, almost correct.", "partial"],
			["Your answer is clear, well written, and partially correct.", "partial"],
			["That's a good attempt, mostly correct, but the date is missing.", "partial"],
			["Your answer is too short, incomplete, and does not mention the date.", "partial"],
			["Your answer is too vague, so it is only partially correct.", "partial"],
			["The answer is related, and incorrect.", "wrong"],
			// With the reason right behind the word.
			["Your answer is incomplete due to the missing date.", "partial"],
			["The answer is incomplete regarding the second cause.", "partial"],
			["The student's answer is partially aligned with the expected answer.", "partial"],
			["Your answer is partially supported by the notes.", "partial"],
			// A "that" which is what "you" said.
			["That's a good start. You said Ohm. That is wrong, it was Volta.", "wrong"],
			["Your answer is good. You mentioned Ohm's law, but that is not correct here.", "wrong"],
		])
			for (const mark of ["yes", "A"]) expect(parseGrade(JSON.stringify({ verdict: mark, feedback: text })).verdict, `${mark} ${text}`).toBe(verdict);
		for (const text of ["Your answer is incomplete due to the missing date.", "Your answer is incomplete (the date is missing).", "Your answer is not yet complete."])
			expect(parseGrade(JSON.stringify({ correct: true, feedback: text })).verdict, text).toBe("partial");
	});

	it("a common mistake, a theory or a circuit in the feedback does not make a right answer half right or wrong", () => {
		for (const text of [
			"That's a great answer. Many people think the lens creates the image, but that is wrong.",
			"The answer is the lens. Many say the prism, but that is wrong.",
			"That is the key idea. Some say heavier objects fall faster, but that is incorrect.",
			"That's the right idea. A common belief is that glass is a liquid, but that's wrong.",
			"Correct, but the notes add a detail. Newton's theory is nearly correct at low speed.",
			"Correct, only the wording differs. The older theory was mostly correct.",
			"Correct, just as the notes say. Bohr's model is almost right for hydrogen.",
			"Correct, though the notes add that it stops early. An open switch makes the circuit incomplete.",
		])
			for (const mark of ["yes", "A"]) expect(parseGrade(JSON.stringify({ verdict: mark, feedback: text })).verdict, `${mark} ${text}`).toBe("correct");
		for (const text of [
			"Yes! Opening the switch makes the circuit incomplete.",
			"Right, too little oxygen makes the combustion incomplete.",
			"Your answer is not only complete but also well written.",
			"Your answer is not just complete, it is precise.",
		])
			expect(parseGrade(JSON.stringify({ correct: true, feedback: text })).verdict, text).toBe("correct");
		// The same words where they are said of the answer.
		for (const text of ["Correct, but the date is missing. It is only partially correct.", "Correct, but short. Overall: partially correct.", "Correct, but the date is missing. So you are only partially right.", "This makes your answer incomplete."])
			expect(parseGrade(JSON.stringify({ verdict: "yes", feedback: text })).verdict, text).toBe("partial");
	});

	it("without a mark, 'the reaction is not complete' is no verdict, 'the answer is not complete' is one", () => {
		expect(parseGrade("Your answer is wrong because the reaction is not complete.").verdict).toBe("wrong");
		for (const [feedback, verdict] of [
			["Your answer is not correct because the reaction is not complete at equilibrium.", "wrong"],
			["You correctly explained that the reaction is not complete.", "correct"],
			["Your answer is correct but not complete.", "partial"],
			["You correctly named the lens. However, the answer is not complete.", "partial"],
		])
			expect(parseGrade(JSON.stringify({ feedback })).verdict, feedback).toBe(verdict);
	});

	it("the student's reply, solution or summary is the answer as well, and one that looks incomplete is so", () => {
		const graded = (correct: boolean, feedback: string) => parseGrade(JSON.stringify({ correct, feedback })).verdict;
		for (const half of ["Good start, but your solution is incomplete: the date is missing.", "Good, but your reply is incomplete: the date is missing.", "Good, but your summary is incomplete.", "You named the lens, but your answer looks incomplete.", "Good, but the answer appears incomplete.", "Leaving out the date makes the answer incomplete.", "Correct, but not complete. You left out the date.", "Your answer is not yet complete."])
			for (const correct of [true, false]) expect(graded(correct, half), `${correct} ${half}`).toBe("partial");
		for (const matter of ["The battery is full, but the loop is incomplete.", "You saw that the metamorphosis looks incomplete.", "The solution is incomplete dissociation.", "You said that in this case the reaction is not complete."])
			for (const correct of [true, false]) expect(graded(correct, matter), `${correct} ${matter}`).toBe(correct ? "correct" : "wrong");
	});

	it("'not only correctly' is praise, 'not correctly' is none", () => {
		for (const [text, verdict] of [
			["You not only correctly named the treaty but also gave the year.", "correct"],
			["Not only did you correctly name the treaty, you also gave the year.", "correct"],
			["You did not just answer correctly, you also gave the year.", "correct"],
			["You didn't hesitate and answered correctly.", "correct"],
			["The student has not missed anything and answered correctly.", "correct"],
			["You did not correctly name the treaty.", "wrong"],
			["You didn't name the treaty correctly.", "wrong"],
			["The student has not answered the question correctly.", "wrong"],
			["That is not even right.", "wrong"],
		])
			for (const raw of [text, JSON.stringify({ feedback: text })]) expect(parseGrade(raw).verdict, raw).toBe(verdict);
	});

	it("a verdict below a heading, in a line of its own or behind a dash is a named one", () => {
		for (const [raw, verdict] of [
			["### Verdict\nCorrect\n\n### Feedback\nThe wording is not entirely the same as in the notes, but the facts match.", "correct"],
			["## Verdict\r\n\r\nCorrect\r\n\r\n## Feedback\r\n\r\nThere is nothing wrong with your answer.", "correct"],
			["**Verdict**\nWrong\n\n**Feedback**\nThe light is only partly reflected.", "wrong"],
			["## Verdict\nPartial\n\n## Feedback\nYou correctly named the treaty.", "partial"],
			["Verdict – correct. The light is partly reflected, as you say.", "correct"],
			["Verdict - correct\nThe rest of the light is partly absorbed.", "correct"],
			["**Verdict**: Correct\n\nThe rest is partly absorbed.", "correct"],
			["The verdict is correct. The rest is partly absorbed.", "correct"],
			// Read to the end of its sentence, as an opening sentence is.
			["## Verdict\nCorrect, but incomplete.\n\n## Feedback\nThe date is missing.", "partial"],
			["### Grade\nCorrect, though only partially.\n\n### Feedback\nThe date is missing.", "partial"],
			["**Verdict**\nYou correctly named the treaty, but your answer is incomplete.", "partial"],
			["**Verdict:** Correct, but incomplete\n\n**Feedback:** The date is missing.", "partial"],
			["Verdict - Correct, but incomplete: the date is missing.", "partial"],
			["## Verdict\nPartially correct, but the date is missing.\n\n## Feedback\nWell written.", "partial"],
			["## Verdict\nCorrect, the wave is partially reflected.\n\n## Feedback\nWell done.", "correct"],
			["Verdict: correct; the older theory was wrong.", "correct"],
			["The verdict is: wrong, but close.", "wrong"],
		]) expect(parseGrade(raw).verdict, raw).toBe(verdict);
	});

	it("without JSON, a verdict that is named counts, then a first sentence that is one, then the whole", () => {
		expect(parseGrade("You correctly named the lens. However, your answer is incomplete.").verdict).toBe("partial");
		expect(parseGrade("You correctly named the lens. But that is wrong: the question was about the prism.").verdict).toBe("wrong");
		expect(parseGrade("The student correctly names the lens.\n\n**Verdict:** partial\n\nThe prism is missing.").verdict).toBe("partial");
		expect(parseGrade("You are not wrong about the lens.\nVerdict: correct").verdict).toBe("correct");
		expect(parseGrade("Grade: incorrect. The correct answer is light.").verdict).toBe("wrong");
		for (const yes of ["Correct. The rest of the light is partly reflected.", "Yes, that's right! Not wrong at all.", "Your answer is correct. An incomplete one would name only the lens."]) expect(parseGrade(yes).verdict, yes).toBe("correct");
		for (const no of ["Incorrect. The correct answer is light.", "No, that is wrong. Light is partly reflected."]) expect(parseGrade(no).verdict, no).toBe("wrong");
	});

	it("a word in the feedback is no judgement: without one the answer is not called correct", () => {
		for (const text of ["Your answer misses that the right ventricle pumps blood to the lungs.", "You did not mention the right-hand rule.", "Your answer leaves out the Bill of Rights.", "That cannot be right.", "The correct answer is 24V.", "You mixed up the left and the right side.", "Upright is missing."])
			for (const raw of [text, JSON.stringify({ feedback: text }), JSON.stringify({ verdict: null, feedback: text }), JSON.stringify({ verdict: "", feedback: text })]) expect(parseGrade(raw).verdict, raw).toBe("wrong");
		for (const text of ["That's right!", "You are right about the lens.", "Right.", "It’s absolutely right, and well put.", "You got it right.", "Correct: it is the lens.", "Your answer is correct."]) expect(parseGrade(text).verdict, text).toBe("correct");
	});

	it("a grade that is no JSON is shown as words, not as brackets, and not at any length", () => {
		expect(parseGrade('{"verdict": "wrong", It is a lens }')).toEqual({ verdict: "wrong", feedback: "verdict: wrong, It is a lens" });
		expect(parseGrade("Partially right.").verdict).toBe("partial");
		expect(parseGrade("That is wrong.").verdict).toBe("wrong");
		expect(parseGrade("The answer is not correct.").verdict).toBe("wrong");
		expect(parseGrade("That is not quite right.").verdict).toBe("partial");
		expect(parseGrade("That is correct.").verdict).toBe("correct");
		expect(parseGrade("Hm.").verdict).toBe("wrong");
		expect(parseGrade("x".repeat(5000)).feedback.length).toBeLessThanOrEqual(500);
	});

	it("the model is asked not to think first, and a model that cannot be told so is asked again without", async () => {
		const { ollama, quiz } = engine([{ error: new OllamaError('"m" does not support thinking', 400) }, VERDICT]);
		expect(await quiz.grade(question, "Light", "")).toEqual({ verdict: "correct", feedback: "Yes." });
		expect(ollama.requests.map((r) => r.think)).toEqual([false, undefined]);
	});

	it.each([
		["said twice", [new OllamaError("cannot think", 400), new OllamaError("cannot think", 400)], 2],
		["of another kind", [new OllamaError("model not found", 404)], 1],
		["not from the server", [new Error("I think the network is gone")], 1],
	])("an error %s is passed on, not tried for ever", async (_what, errors, requests) => {
		const { ollama, quiz } = engine([...errors.map((error) => ({ error })), VERDICT]);
		await expect(quiz.grade(question, "Light", "")).rejects.toBe(errors.at(-1));
		expect(ollama.requests).toHaveLength(requests);
	});

	it("no more questions than were asked for, however many the model writes", async () => {
		const many = Array.from({ length: 9 }, (_, i) => ({ question: `Question ${i}?`, answer: "Light.", source: "Prism.md" }));
		const { quiz } = engine([{ content: JSON.stringify(many) }]);
		const questions = await quiz.questions("optics", [{ path: "Prism.md", content: "A prism.\n" }], 4);
		expect(questions.map((q) => q.question)).toEqual(["Question 0?", "Question 1?", "Question 2?", "Question 3?"]);
	});

	it("in a small window the notes share the room, and none is reduced to its first letter", async () => {
		const { ollama, quiz } = engine([{ content: "[]" }], { serverCtx: 4096 });
		await quiz.questions("optics", ["A.md", "B.md"].map((path) => ({ path, content: path[0].repeat(20_000) })), 4);
		const sent = ollama.requests[0].messages[0].content;
		for (const letter of ["A", "B"]) expect(sent.split(letter).length, letter).toBeGreaterThan(sourceBudget(4096) / 2 - 10);
	});

	it("a server that gives its window as zero has said nothing", () => {
		for (const said of [0, -1]) expect(sourceBudget(said)).toBe(sourceBudget(undefined));
	});
});

describe("a quiz to its end", () => {
	const q = (question: string, answer = "It splits light."): QuizQuestion => ({ question, answer, source: "Prism.md", quote: "", cite: "[[Prism]]" });
	const result = (over: Partial<QuizResult>): QuizResult => ({ question: q("What does a prism do?"), given: "A rainbow", verdict: "wrong", feedback: "No.", ...over });

	it("is over after the last question, not before", () => {
		const quiz = new QuizSession("optics", [q("One?"), q("Two?")]);
		expect(quiz.done()).toBe(false);
		quiz.record("x", "correct", "");
		expect([quiz.done(), quiz.current()?.question, quiz.number]).toEqual([false, "Two?", 2]);
		quiz.record("x", "wrong", "");
		expect([quiz.done(), quiz.current()]).toEqual([true, null]);
	});

	it("each verdict is shown as what it is, with the answer and where it stands", () => {
		const ANSWER = "\n\n**Answer:** It splits light. — [[Prism]]";
		expect(resultMarkdown(result({ verdict: "correct", feedback: "Yes." }))).toBe(`✅ **Correct.** Yes.${ANSWER}`);
		expect(resultMarkdown(result({ verdict: "partial", feedback: "Half." }))).toBe(`🟡 **Partly.** Half.${ANSWER}`);
		expect(resultMarkdown(result({ verdict: "wrong", feedback: "" }))).toBe(`❌ **Not quite.**${ANSWER}`);
	});

	it("the review note holds each missed question on one line of its own, below what it held before", () => {
		const missed = [result({ question: q("What does\n\na prism do?", "It splits\n\nlight."), given: " A\n\nrainbow \n", feedback: "Close,\n\nbut no." }), result({ question: q("And a lens?"), given: " \n ", feedback: "" })];
		const section = [
			"## 2026-11-18",
			"",
			"### What does a prism do?",
			"- Your answer: A rainbow",
			"- Answer: It splits light. ([[Prism]])",
			"- Note: Close, but no.",
			"",
			"### And a lens?",
			"- Your answer: (none)",
			"- Answer: It splits light. ([[Prism]])",
			"",
		].join("\n");
		expect(renderReview("# Quiz review: optics\n\nMy own words.\n\n\n", "optics", "2026-11-18", missed)).toBe(`# Quiz review: optics\n\nMy own words.\n\n${section}`);
		expect(renderReview(null, "optics", "2026-11-18", missed).endsWith(`\n\n${section}`)).toBe(true);
	});

	it.each([
		["Quiz reviews", "optics", "Quiz reviews/Quiz review - optics.md"],
		["//Uni/Quiz//", "optics", "Uni/Quiz/Quiz review - optics.md"],
		["", "  wave   optics ", "Quiz review - wave optics.md"],
		["/", "", "Quiz review - General.md"],
	])("folder %j and topic %j give one place for the review: %s", (folder, topic, path) => {
		expect(reviewNotePath(folder, topic)).toBe(path);
	});

	it("a topic with signs a file name or a link cannot have makes no folder and no broken link", () => {
		expect(reviewNotePath("Quiz", 'C#: a/b\\c "d" [e]|^f<g>*?')).toMatch(/^Quiz\/Quiz review - C[^\\/:*?"<>|#^[\]]+\.md$/);
	});
});

describe("the short request of a quick answer", () => {
	it("blank instructions and conventions add no empty heading", () => {
		const none = quickSystemPrompt({ language: "", extra: "", conventions: null });
		expect(quickSystemPrompt({ language: "", extra: " \n", conventions: "\n  \n" })).toBe(none);
		const both = quickSystemPrompt({ language: "", extra: "\n Call me Captain. \n", conventions: " Dates are ISO.\n\n" });
		expect(both.startsWith(none)).toBe(true);
		expect(both).toMatch(/:\nDates are ISO\.\n\n.*:\nCall me Captain\.$/);
	});

	it("the best passage is next to the question also when there are ten or more", () => {
		const passages = Array.from({ length: 11 }, (_, i) => `--- [${i + 1}] N${i + 1}.md\ntext ${i + 1}`);
		expect(bestLast(["11 passages, best first.", ...passages].join("\n"))).toBe(["11 passages, best last.", ...passages.slice().reverse()].join("\n"));
	});

	it("the question stands as it was asked, with the date and the open note after it", () => {
		const last = (context: string) => quickMessages("s", [], "Nothing.", "\n Which motor? \n", context).at(-1)!.content;
		expect(last("").endsWith("\n\nQuestion: Which motor?")).toBe(true);
		expect(last("Today is Friday")).toMatch(/Question: Which motor\?\n\n\[.*Today is Friday\]$/);
	});
});

describe("the question before, for 'And the motor?'", () => {
	const user = (content: string): ChatMessage => ({ role: "user", content });
	const assistant = (content: string): ChatMessage => ({ role: "assistant", content });
	const said = (...messages: ChatMessage[]) => lastExchange(messages).map((m) => m.content);

	it("of several replies the last one with words in it", () => {
		expect(said(user("Voltage?"), assistant("Let me look."), { role: "tool", content: "result" }, assistant("24V."), assistant(" \n "))).toEqual(["Voltage?", "24V."]);
	});

	it("a question that got no answer does not get the one of the question before it, nor a tool's result", () => {
		expect(said(user("Voltage?"), assistant("24V."), user("Motor?"))).toEqual([]);
		expect(said(user("Voltage?"), { role: "tool", content: "result" }, assistant("  "))).toEqual([]);
		expect(said(assistant("Hello."))).toEqual([]);
	});

	it("up to 500 characters are given whole, more are cut with a sign that they are", () => {
		expect(said(user(` ${"x".repeat(500)}\n`), assistant(" 24V. "))).toEqual(["x".repeat(500), "24V."]);
		expect(said(user("x".repeat(501)), assistant("y".repeat(900)))).toEqual([`${"x".repeat(500)}…`, `${"y".repeat(500)}…`]);
	});
});

describe("'not in these passages'", () => {
	it("is known, and not shown, when the model writes it with spaces and goes on after it", () => {
		for (const reply of ["Not in passages: they only mention 12V.", `${NOT_IN_PASSAGES}. They only mention 12V.`]) {
			expect(saysNotInPassages(reply), reply).toBe(true);
			expect(mayBecomeNotInPassages(reply), reply).toBe(true);
		}
		expect(mayBecomeNotInPassages("Not in passages")).toBe(true);
		// An answer that has the words somewhere in it is an answer.
		for (const reply of ["The voltage is not in passages", "24V. Not in passages"]) {
			expect(saysNotInPassages(reply), reply).toBe(false);
			expect(mayBecomeNotInPassages(reply), reply).toBe(false);
		}
	});
});

describe("how fast this computer reads", () => {
	it("a gain of just ten seconds is worth it", () => {
		expect(quickPaysOff({ speed: 100, fullTokens: 2000, quickTokens: 1000 })).toBe(true);
		expect(quickPaysOff({ speed: 100, fullTokens: 1999, quickTokens: 1000 })).toBe(false);
	});

	it("figures that cannot be are no speed", () => {
		for (const promptEvalDuration of [0, -1e9]) expect(readingSpeed({ promptTokens: 10_000, promptEvalDuration, loadDuration: 4e9 })).toBeNull();
		expect(readingSpeed({ promptEvalDuration: 1e9, loadDuration: 4e9 })).toBeNull();
		const saved = { model: "a", where: "here", tokensPerSecond: 100 };
		expect(normalizeReadSpeed(saved)).toEqual(saved);
		for (const bad of [{ where: 5 }, { where: undefined }, { tokensPerSecond: NaN }, { tokensPerSecond: -1 }]) expect(normalizeReadSpeed({ ...saved, ...bad })).toBeNull();
	});

	it.each([
		[" 30m ", 1_800_000],
		["1.25", 1250],
		["1.25h", 4_500_000],
		["500ms", 500],
		["-1m", Infinity],
		["", null],
		["5m30", null],
		["10minutes", null],
		["1-2m", null],
		["about 5m", null],
	])("how long the model stays loaded: %j is %s milliseconds", (value, ms) => {
		expect(keepAliveMs(value)).toBe(ms);
	});
});

describe("the panel of near notes", () => {
	it.each(["Meta/Prompts", " Meta/Prompts ", "//Meta/Prompts//"])("leaves out the prompts when their folder is written %j", (promptsFolder) => {
		const skip = nearSkip({ promptsFolder });
		expect(["Meta/Prompts/Shorten.md", "Meta/Ideas.md", "MetaPrompts/x.md"].map(skip)).toEqual([true, false, false]);
	});

	it("a note is not marked as linked with itself", () => {
		const vault = { getMetadata: () => ({ tags: [], links: ["A", "B"], backlinks: ["A.md", "C.md"], headings: [], frontmatter: {} }), linkTarget: (link: string) => `${link}.md` };
		expect([...linkedWith(vault, "A.md")].sort()).toEqual(["B.md", "C.md"]);
	});
});

describe("/related", () => {
	const KITE = "Kite Design.md";
	const text = "Some words of its own. ";

	it("a note that is deleted meanwhile is passed over, and the others are still found", async () => {
		class Vanishing extends FakeVault {
			override async read(path: string): Promise<string> {
				if (path === "Gone.md") throw new Error("Note not found");
				return super.read(path);
			}
		}
		const p = await proposeRelated(new Vanishing({ [KITE]: text, "Gone.md": "", "Log.md": "We flew the Kite Design." }), KITE);
		expect(p.related.map((r) => r.path)).toEqual(["Log.md"]);
	});

	it("a name in small letters is known however it is written, in this note and in the other", async () => {
		const p = await proposeRelated(new FakeVault({ "box kite.md": "See the Wind Window.", "wind window.md": text, "Log.md": "Our Box Kite flew." }), "box kite.md");
		expect(p.related.map((r) => [r.path, r.mentionsThis, r.mentionedHere])).toEqual([["Log.md", true, false], ["wind window.md", false, true]]);
	});

	it("works for an open note that is itself one of those never proposed, such as the conventions note", async () => {
		const p = await proposeRelated(new FakeVault({ [KITE]: text, "Log.md": "We flew the Kite Design." }), KITE, { exclude: (path) => path === KITE });
		expect(p.related.map((r) => r.path)).toEqual(["Log.md"]);
	});

	it("a note exactly at the limit is close by meaning", async () => {
		const noteVectors = new Map([[KITE, new Float32Array([1, 0, 0, 0])], ["Sails.md", new Float32Array([0.5, 0.5, 0.5, 0.5])]]);
		const p = await proposeRelated(new FakeVault({ [KITE]: text, "Sails.md": text }), KITE, { noteVectors, minSimilarity: 0.5 });
		expect(p.related.map((r) => [r.path, r.score])).toEqual([["Sails.md", 0.5]]);
	});

	const linked = { [KITE]: text, "Field Day.md": "[[Kite Design]] flew: the Kite Design.", "Log.md": "[[Kite Design]] tore: the Kite Design.", "Sails.md": "[[Kite Design]] has two: the Kite Design." };

	it("a linked note that was turned down stays out also when only linked ones are left", async () => {
		const p = await proposeRelated(new FakeVault(linked), KITE, { dismissed: new Set([relatedKey(KITE, "Log.md")]) });
		expect(p.linkedOnly).toBe(true);
		expect(p.related.map((r) => r.path)).toEqual(["Field Day.md", "Sails.md"]);
	});

	it("the list says how many the button adds, and speaks of more notes only when there are more", async () => {
		const p = await proposeRelated(new FakeVault(linked), KITE);
		expect(addableRelated(p)).toHaveLength(3);
		const shown = renderRelated(p);
		expect(shown).toContain("The button below adds the 3 it does not link to yet");
		expect(shown).not.toMatch(/\bmore notes?\b/);
	});

	it("when nothing is found the reply still says for which note, and that nothing was changed", async () => {
		const shown = renderRelated(await proposeRelated(new FakeVault({ [KITE]: text, "Other.md": text }), KITE));
		expect(shown).toMatch(/^\*\*Related notes for \[\[Kite Design\]\]\*\*.*Nothing has been changed\.\n\nNothing close to it was found/);
	});

	it("one link is named as one in the diff's summary", async () => {
		const { changes } = await planRelatedLinks(new FakeVault({ [KITE]: text, "Log.md": text }), KITE, ["Log.md"]);
		expect(changes[0].summary).toBe("Kite Design.md: added [[Log]] under its related links");
	});
});

describe("a reply while it is written", () => {
	it.each([
		["a fence of the other sign does not end it", "````\na\n\n~~~~\n\nb\n````"],
		["nor does one with a language", "```\na\n\n```js\n\nb\n```"],
		["blanks after the closing fence do not matter", "```\na\n\nb\n```  "],
		["nor does a Windows line ending", "```js\r\na\r\n\r\nb\r\n```\r"],
		["a longer fence ends it", "```\na\n\nb\n`````"],
		["behind a list mark", "- ```sh\n  a\n\n  b\n  ```"],
		["behind a number", "1. ```sh\n\ta\n\n\tb\n\t```"],
	])("a code block stays whole: %s", (_what, code) => {
		expect(splitStable(`${code}\n\nAfter.\n`)).toEqual({ blocks: [code], tail: "After.\n" });
	});

	it("a fence in a list, or code between three backticks on one line, does not turn the next block inside out", () => {
		for (const before of ["- ```sh\n  npm i\n  ```", "```sh``` is how.", "- [ ] ```sh\n  npm i\n  ```", "- a\n  ```\n  npm i", "1. ```sh\n   npm i"])
			expect(splitStable([before, "Then:", "```\na\n\nb\n```", "End.", "More.\n"].join("\n\n"))).toEqual({ blocks: [before, "Then:", "```\na\n\nb\n```", "End."], tail: "More.\n" });
	});

	it("a list that begins with an indented item is one list, so its numbers go on", () => {
		for (const list of ["  1. one\n\n2. two", "Steps:\n  - a\n\n- b"]) expect(splitStable(`${list}\n\nAfter.\n`).blocks).toEqual([list]);
	});

	interface Drawn {
		line: string;
	}
	const linesOf = (text: string) => text.split("\n").filter((l) => l.trim());
	/** A screen with one node for each line that is not blank. */
	const screen = () => {
		const nodes: Drawn[] = [];
		const did = { renders: 0, chars: 0, replaced: 0 };
		const renderer = new StreamRenderer<Drawn>({
			render: async (md) => {
				did.renders++;
				did.chars += md.length;
				return linesOf(md).map((line) => ({ line }));
			},
			append: (fresh) => void nodes.push(...fresh),
			remove: (old) =>
				old.forEach((n) => {
					did.replaced++;
					nodes.splice(nodes.indexOf(n), 1);
				}),
			same: (a, b) => a.line === b.line,
		});
		return { nodes, did, renderer, shown: () => nodes.map((n) => n.line) };
	};

	it("a finished answer that is shorter than what was streamed leaves nothing of it behind", async () => {
		const s = screen();
		await s.renderer.update("One.\n\nTwo.\n\nWould you like more?");
		await s.renderer.finish("One.\n\nTwo.");
		expect(s.shown()).toEqual(["One.", "Two."]);
		await s.renderer.update("");
		expect(s.shown()).toEqual([]);
	});

	it("a paragraph said twice is shown twice", async () => {
		const s = screen();
		await s.renderer.update("One.\n\nAgain.\n");
		await s.renderer.update("One.\n\nAgain.\n\nAgain.\n");
		expect(s.shown()).toEqual(["One.", "Again.", "Again."]);
		await s.renderer.update("One.\n\nAgain.\n");
		expect(s.shown()).toEqual(["One.", "Again."]);
	});

	it("what is being read is not taken off the screen when the paragraph before it is complete", async () => {
		const s = screen();
		await s.renderer.update("One.\n\nTwo");
		const before = [...s.nodes];
		await s.renderer.update("One.\n\nTwo\n");
		expect(s.did.replaced).toBe(0);
		expect(s.nodes.map((n, i) => n === before[i])).toEqual([true, true]);
	});

	it("blocks that arrive together are drawn once each, then only the end", async () => {
		const s = screen();
		await s.renderer.update("One.\n\nTwo.\n\nThree.\n\nFour");
		await s.renderer.update("One.\n\nTwo.\n\nThree.\n\nFour.\n\nFive.\n\nSix");
		const { renders } = s.did;
		await s.renderer.update("One.\n\nTwo.\n\nThree.\n\nFour.\n\nFive.\n\nSix is lon");
		expect(s.did.renders).toBe(renders + 1);
	});

	it("whatever arrives, the screen shows it, and what did not change stays the same piece of the page", () =>
		each(150, async (r) => {
			const s = screen();
			let text = markdown(r);
			const show = async (now: string, draw: (t: string) => Promise<void>) => {
				const before = [...s.nodes];
				await draw(now);
				expect(s.shown()).toEqual(linesOf(now));
				for (let i = 0; i < before.length && before[i].line === s.nodes[i]?.line; i++) expect(s.nodes[i]).toBe(before[i]);
			};
			for (let at = 0; at < text.length; at += 1 + r.below(60)) {
				// Now and then what was already shown is another text, or a shorter one.
				if (r.chance(6)) text = edited(r, text);
				if (r.chance(6)) await show(text.slice(0, r.below(at + 1)), (t) => s.renderer.update(t));
				await show(text.slice(0, at), (t) => s.renderer.update(t));
			}
			await show(edited(r, text), (t) => s.renderer.finish(t));
			// The figures of `npm run bench:render`.
			expect(s.renderer.stats).toEqual(s.did);
		}));
});
