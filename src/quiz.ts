import { stripFrontmatter } from "./chunker";
import { matchPassages, passageLink, plainText } from "./citations";
import { localDate } from "./note-lines";
import { OllamaError, type OllamaClient } from "./ollama";
import type { LectureInfo, NoteInfo } from "./types";

/**
 * "Quiz me on <topic or course> since <date>": questions generated from the matching notes, asked
 * one at a time in the chat, each answer graded against the passage it came from (cited), and the
 * missed ones written, after a diff the user approves, to a review note. The model is called
 * without tools: once to write the questions (with the notes in the prompt) and once per answer.
 */

export interface QuizRequest {
	topic: string;
	/** YYYY-MM-DD, or undefined for all time. */
	since?: string;
}

export interface QuizQuestion {
	question: string;
	answer: string;
	/** Note path the question came from. */
	source: string;
	/** The sentence(s) of the note that hold the answer, as the model copied them. */
	quote: string;
	/** Link to the paragraph that holds the answer (heading or block link; never needs a write). */
	cite: string;
}

export type Verdict = "correct" | "partial" | "wrong";

export interface QuizResult {
	question: QuizQuestion;
	given: string;
	verdict: Verdict;
	feedback: string;
}

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const NUMBERS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"];
/** "5", "five", "a", "a couple of", "few". */
const COUNT = `\\d+|an?|(?:a\\s+)?(?:couple\\s+of|few)|${NUMBERS.slice(1).join("|")}`;
const UNIT = "day|week|month|year";
const LAST = new RegExp(`^(?:last|past)\\s+(?:(${COUNT})\\s+)?(${UNIT})s?$`);
const AGO = new RegExp(`^(${COUNT})\\s+(${UNIT})s?\\s+ago$`);
/** Months that are a name or a word as well: "feedback from April", "what happened after May", "letters from Jan". */
const ALSO_A_NAME = /^(?:jan|mar|march|apr|april|may|jun|june|aug|august)\.?$/i;
const DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

/**
 * A date phrase as YYYY-MM-DD, relative to `now`: "2026-10-01", "yesterday", "last week",
 * "last month", "3 days ago", "the last five weeks", "monday", "last Tues", "Oct 3", "October 3rd",
 * "3 October", "October", "10/3", "10/3/26".
 * Null when it is not a date.
 */
export function parseSince(phrase: string, now: Date): string | null {
	// ("The sun", "the SAT" and "the march" are no days and no month.)
	const p = phrase.trim().toLowerCase().replace(/[.,!?]+$/, "").replace(/^(?:this|the(?=\s+(?:last|past|\d)))\s+/, "");
	const d = new Date(now.getFullYear(), now.getMonth(), now.getDate());
	const isoM = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(p);
	if (isoM) return `${isoM[1]}-${isoM[2].padStart(2, "0")}-${isoM[3].padStart(2, "0")}`;
	if (p === "today") return localDate(d);
	if (p === "yesterday") return localDate(new Date(d.getFullYear(), d.getMonth(), d.getDate() - 1));
	const unit = (u: string) => (u.startsWith("day") ? 1 : u.startsWith("week") ? 7 : u.startsWith("month") ? 30 : u.startsWith("year") ? 365 : 0);
	const m = LAST.exec(p) ?? AGO.exec(p);
	if (m) {
		const said = m[1] ?? "a";
		const n = /^an?$/.test(said) ? 1 : /couple/.test(said) ? 2 : /few/.test(said) ? 3 : NUMBERS.includes(said) ? NUMBERS.indexOf(said) : Number(said);
		return localDate(new Date(d.getFullYear(), d.getMonth(), d.getDate() - n * unit(m[2])));
	}
	const weekday = p.replace(/^last\s+/, "").replace(/\.$/, "");
	const dayIdx = weekday.length < 3 ? -1 : DAYS.findIndex((x) => x.startsWith(weekday));
	if (dayIdx >= 0) {
		const back = ((d.getDay() - dayIdx + 7) % 7) || 7;
		return localDate(new Date(d.getFullYear(), d.getMonth(), d.getDate() - back));
	}
	// The month by its name or the beginning of it: "Mar 5", not "Mark 5".
	const monthOf = (name: string) => MONTHS.findIndex((x) => x.startsWith(name));
	const md = /^([a-z]{3,9})\.?(?:\s+(\d{1,2})(?:st|nd|rd|th)?)?(?:,?\s+(\d{4}))?$/.exec(p);
	const dm = /^(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?([a-z]{3,9})\.?(?:,?\s+(\d{4}))?$/.exec(p);
	const slash = /^(\d{1,2})\/(\d{1,2})(?:\/(\d{4}|\d{2}))?$/.exec(p);
	let month = -1;
	let day = 0;
	let year: number | null = null;
	if (md && monthOf(md[1]) >= 0) {
		month = monthOf(md[1]);
		day = Number(md[2] ?? 1);
		year = md[3] ? Number(md[3]) : null;
	} else if (dm && monthOf(dm[2]) >= 0) {
		month = monthOf(dm[2]);
		day = Number(dm[1]);
		year = dm[3] ? Number(dm[3]) : null;
	} else if (slash) {
		month = Number(slash[1]) - 1;
		day = Number(slash[2]);
		year = slash[3] ? Number(slash[3]) + (slash[3].length === 2 ? 2000 : 0) : null;
	}
	if (month >= 0 && month < 12 && day >= 1 && day <= 31) {
		let y = year ?? d.getFullYear();
		if (year === null && new Date(y, month, day).getTime() > d.getTime()) y--;
		return localDate(new Date(y, month, day));
	}
	return null;
}

/** `text` without the signs of `signs` at its end. (A pattern would look at a long run of them again from each of them.) */
function withoutEnd(text: string, signs: string): string {
	let end = text.length;
	while (end > 0 && signs.includes(text[end - 1])) end--;
	return text.slice(0, end);
}

/** A date stands in the last words of a request; what is before them may be a whole page that was pasted. */
const DATE_WITHIN = 60;

/** "Quiz me on CSCI 470 since October 1" → { topic, since }, or null when the text is not a quiz request. */
export function parseQuizRequest(text: string, now: Date): QuizRequest | null {
	const t = withoutEnd(text.trim(), ".!?");
	// "me" is a word: "Test methods for the sensor" is a question for the assistant.
	const m = /^(?:please\s+)?(?:quiz|test)\s+me(?![\p{L}\p{N}_'’-])[\s,:;.!?–—-]*(?:topic\s*:\s*)?(.*)$/iu.exec(t);
	if (!m) return null;
	let rest = m[1].trim();
	if (/(?:^|[\s,])please$/i.test(rest)) rest = withoutEnd(rest.slice(0, -"please".length), " \t,");
	const start = Math.max(0, rest.length - DATE_WITHIN);
	const end = rest.slice(start);
	let since: string | undefined;
	// The first word a date can follow, and is followed by one to the end: "quotes from Kant since October 1".
	const dates = Array.from(end.matchAll(/(?:^|\s)(?=((?:since|from|after|starting|in|over)\s+)(.+)$)/gi), (x) => ({ at: start + x.index, by: x[1].trim().toLowerCase(), phrase: x[2] }));
	const last = /(?:^|\s)((?:the\s+)?(?:last|this)\s+(?:week|month))$/i.exec(end);
	if (last) {
		const before = end.slice(0, last.index);
		// ("Letters from his last week" are of no date; "vitamin A last week" are.)
		const owned = /last/i.test(last[1]) && (/(?:\b(?:his|her|its|their|my|our|your)|['’]s?)$/i.test(before) || /\ba$/.test(before));
		if (!owned) dates.push({ at: start + last.index, by: "", phrase: last[1] });
	}
	for (const { at, by, phrase } of dates) {
		// After "in" and "over" only a time is one: "in the last two weeks", not "in May".
		if (/^(?:in|over)$/.test(by) && !/^(?:the\s+)?(?:last|past|this)\s/i.test(phrase)) continue;
		// "Since April" is a date; from or after April may be a person.
		if (/^(?:from|after)$/.test(by) && ALSO_A_NAME.test(phrase.trim())) continue;
		const parsed = parseSince(phrase.replace(/^this\s+(?=(?:week|month)$)/i, "last "), now) ?? (by === "since" ? parseSince(`${phrase} ago`, now) : null);
		if (!parsed) continue;
		since = parsed;
		rest = rest.slice(0, at).trim();
		break;
	}
	rest = rest
		.replace(/^(?:on|about|over|from)(?:\s+|$)/i, "")
		.replace(/^(?:my|the)\s+/i, "")
		.replace(/\s(?:notes|lectures|course)$/i, "")
		.trim();
	// "My notes since October 1" are all of them. "My lectures" may be in a folder of that name.
	return { topic: since && /^notes$/i.test(rest) ? "" : rest, since };
}

/** The date a note is about: its YYYY-MM-DD in the name or path, else its modified day. */
export function noteDate(n: NoteInfo): string {
	return /(\d{4}-\d{2}-\d{2})/.exec(n.path)?.[1] ?? localDate(new Date(n.mtime));
}

/** The words of a topic, a course or a path: "[[Optics]]" and "optics' basics" say "optics"; "C#" and "C++" are not "C". */
function quizWords(text: string): string[] {
	return text.toLowerCase().match(/[\p{L}\p{M}\p{N}]+(?:[+#]+(?![\p{L}\p{N}]))?/gu) ?? [];
}

/**
 * The notes a quiz on `topic` since `since` is drawn from, oldest first, at most `max`. With
 * Lecture Companion's lectures: the lectures of the courses the topic names. Otherwise the notes
 * whose path contains every word of the topic, and without a topic all since the date. Empty when
 * nothing matches by name (the caller then searches by meaning).
 */
export function selectQuizNotes(notes: NoteInfo[], req: QuizRequest, lectures: LectureInfo[] = [], max = 12): string[] {
	const topic = req.topic.trim().toLowerCase();
	const since = req.since ?? "0000-00-00";
	if (lectures.length) {
		const courses = Array.from(new Set(lectures.map((l) => l.course)));
		// Word by word: "HTML basics" does not name the course "ML". The topic may leave off the end of a word, "chem".
		const words = (s: string) => ` ${quizWords(s).join(" ")}`;
		const asked = words(topic);
		const all = !topic || /^(?:lectures?|courses?)$/.test(topic);
		const match = courses.filter((c) => {
			// Chinese, Japanese and Thai have no spaces between the words.
			if (/[\u0e00-\u0eff\u3040-\u30ff\u3400-\u9fff]/.test(c)) return topic !== "" && (topic.includes(c.toLowerCase()) || c.toLowerCase().includes(topic));
			return asked.trim() && words(c).trim() && (words(c).includes(asked) || `${asked} `.includes(`${words(c)} `));
		});
		if (match.length || all) {
			const picked = lectures
				.filter((l) => (all || match.includes(l.course)) && l.date >= since)
				.sort((a, b) => a.date.localeCompare(b.date))
				.map((l) => l.path);
			if (picked.length) return picked.slice(-max);
		}
	}
	const words = quizWords(topic).filter((w) => w.length >= 2);
	if (words.length === 0 && (topic || !req.since)) return [];
	return notes
		.filter((n) => {
			const p = n.path.toLowerCase();
			return words.every((w) => p.includes(w)) && noteDate(n) >= since;
		})
		.sort((a, b) => noteDate(a).localeCompare(noteDate(b)))
		.map((n) => n.path)
		.slice(-max);
}

/** Note text for the question prompt: no frontmatter, no embeds, budgeted per note. */
export function quizSourceText(content: string, budget: number): string {
	const body = stripFrontmatter(content).body.replace(/!\[\[[^\]]{0,1000}\]\]/g, "").replace(/\n{3,}/g, "\n\n").trim();
	return body.length > budget ? body.slice(0, budget) + "\n[…]" : body;
}

export function questionsPrompt(topic: string, notes: { path: string; text: string }[], count: number): string {
	return [
		`Write ${count} quiz questions${topic ? ` on ${topic}` : ""} from the notes below, to test whether I remember them. Spread them over the notes; prefer definitions, key facts, reasons, formulas and decisions over trivia like dates of class.`,
		'Reply with JSON only: {"questions": [{"question": "...", "answer": "the correct answer in one or two sentences", "source": "the note path exactly as given after ---", "quote": "the sentence from that note that holds the answer, copied word for word"}]}',
		"Use only what the notes say; every answer must be in its quote.",
		"",
		...notes.map((n) => `--- ${n.path} ---\n${n.text}`),
	].join("\n");
}

/** The JSON object or array in a model reply (code fences and chatter around it ignored), or null. */
export function extractJson(raw: string): unknown {
	// What stands around it, a code fence too, is left out by looking for its brackets.
	const t = raw.trim();
	for (const [open, close] of [
		["{", "}"],
		["[", "]"],
	]) {
		const a = t.indexOf(open);
		const b = t.lastIndexOf(close);
		if (a >= 0 && b > a) {
			try {
				return JSON.parse(t.slice(a, b + 1));
			} catch {
				// try the other shape
			}
		}
	}
	return null;
}

/**
 * The questions from the model's reply that can be checked: a question and an answer, and a source
 * among `notes`. Each gets a citation to the paragraph holding its quote (or answer) by heading.
 */
export function parseQuestions(raw: string, notes: { path: string; content: string }[]): QuizQuestion[] {
	const json = extractJson(raw);
	const inside = (json as { questions?: unknown } | null)?.questions;
	// One question may come without a list around it; and a bare list of one is read as the one in it (see `extractJson`).
	const list = Array.isArray(json) ? json : Array.isArray(inside) ? inside : json ? [json] : [];
	const out: QuizQuestion[] = [];
	for (const item of list) {
		const q = (item ?? {}) as Record<string, unknown>;
		const question = typeof q.question === "string" ? q.question.trim() : "";
		const answer = typeof q.answer === "string" ? q.answer.trim() : "";
		const quote = typeof q.quote === "string" ? q.quote.trim() : "";
		const src = typeof q.source === "string" ? q.source.trim().replace(/^\[\[|\]\]$/g, "") : "";
		if (!question || !answer) continue;
		const noMd = (s: string) => s.replace(/\.md$/i, "").toLowerCase();
		const note =
			notes.find((n) => noMd(n.path) === noMd(src)) ??
			notes.find((n) => noMd(n.path).endsWith("/" + noMd(src)) || (n.path.split("/").pop() ?? "").replace(/\.md$/i, "").toLowerCase() === noMd(src)) ??
			(plainText(quote) ? notes.find((n) => plainText(n.content).includes(plainText(quote))) : undefined);
		if (!note) continue;
		const para = (quote ? matchPassages(`"${quote}"`, note.content, 1)[0] : undefined) ?? matchPassages(`${question} ${answer}`, note.content, 1)[0];
		const cite = para ? passageLink(note.path, para, para.blockId) : `[[${note.path.replace(/\.md$/i, "")}]]`;
		if (out.some((o) => o.question.toLowerCase() === question.toLowerCase())) continue;
		out.push({ question, answer, source: note.path, quote, cite });
	}
	return out;
}

/** An answer that is no answer ("skip", "idk", "?"), graded wrong without asking the model. */
export function isNonAnswer(text: string): boolean {
	return /^\s*(?:|\?+|skip|pass|next|idk|i\s*(?:don['’]?t|do\s+not)\s*know|no idea|dunno|-+)\s*[.!]*\s*$/i.test(text);
}

export function gradePrompt(q: QuizQuestion, given: string, sourceText: string): string {
	return [
		"Grade a student's answer to a quiz question against the source notes. Be fair: the wording may differ, but the facts must match. A partly right or incomplete answer is 'partial'.",
		'Reply with JSON only: {"verdict": "correct" | "partial" | "wrong", "feedback": "one or two sentences to the student: what was right, what was missing or wrong"}',
		"",
		`Question: ${q.question}`,
		`Expected answer: ${q.answer}`,
		q.quote ? `Source passage: ${q.quote}` : "",
		sourceText ? `More of the source:\n${sourceText}` : "",
		"",
		`Student's answer: ${given}`,
	]
		.filter((l) => l !== "")
		.join("\n");
}

/** Where "right" is a judgement and not the side, a law or a word like "rights": "That's right.", "You are right about the lens". */
const JUDGED_RIGHT = /(?:^\s*(?:\w+ly\s+)?|[.!,:]\s*|\b(?:that|it|you|answer|all|got\s+(?:it|this|that))(?:['’]s|['’]re|\s+(?:is|are|was|were))?\s+(?:\w+ly\s+|quite\s+|all\s+|absolutely\s+)?)right(?=\s*(?:[.!,;:)–—]|$|\s(?:about|that|on|in|and|but|here)\b))/i;

/** "Correct, not complete", "correct_but_not_complete". */
const RIGHT_NOT_WHOLE = /\b(?:correct|right)[\s_,;()–—-]{1,3}(?:(?:but|and|though|although|yet|only|still)[\s_]+){0,2}not[\s_-]+(?:yet[\s_]+)?complete(?!ly)/i;

/**
 * What a verdict in words says; null when it says none. "Not correct" is no "correct", and "the correct
 * answer is light" and "the right ventricle" say nothing of the answer that was given.
 */
function verdictIn(sentence: string): Verdict | null {
	const text = sentence
		.replace(/\b(?:the|an?|its|your)\s+(?:only\s+|one\s+)?(?:correct|right)\b(?=\s*[-\w])/gi, " ")
		// "Correct answer: the lens", "Correct would be the lens."
		.replace(/\bcorrect(?=\s+(?:(?:answer|solution)\s*(?::|\s(?:is|was|would)\b)|is\b|was\b|would\b))/gi, " ");
	if (RIGHT_NOT_WHOLE.test(text) || /\bpart(?:ial|ly)|\bincomplete|\bnot[\s_-]+(?:quite|entirely|fully|completely|totally)|\b(?:mostly|almost|nearly)[\s_-]+(?:correct|right)/i.test(text) || HALF[1].test(text)) return "partial";
	if (/\b(?:incorrect|wrong)|\b(?:hardly|barely|far\s+from)\s+(?:correct|right)\b|(?:not|n['’]t)[\s_-]+(?!(?:only|just|merely|simply)\b)(?:(?:\w+\s+)?(?:correct|right)|(?:(?!(?:and|but)\b)\w+\s+){0,4}correctly)\b/i.test(text)) return "wrong";
	return /\bcorrect(?:ly)?\b/i.test(text) || JUDGED_RIGHT.test(text) ? "correct" : null;
}

/** A sentence that is a verdict and nothing else: "Correct.", "That's right!", "Your answer is not quite right". Not "You correctly named the lens". */
const ONLY_VERDICT = /^\W*(?:(?:yes|no|well)\W+)?(?:(?:that|this|it|you|(?:your|the)(?:\s+\w+['’]s)?\s+answer)(?:['’]s|['’]re|\s+(?:is|are|was))\s+)?(?:(?:\w+ly|not|quite|almost)\s+)*(?:correct|right|incorrect|wrong|incomplete|partial)\W*$/i;

/** "Correct, but …": what comes takes some of it back, so the words before the comma are not the whole verdict. */
const TAKEN_BACK = /^\W*(?:but|yet|though|although|however|except|only|just|if|not|incomplete|partly|partially)\b/i;

/** What is said of the answer itself, somewhere in the text: "Good try, but that is not correct", "your answer is incomplete". */
const OF_THE_ANSWER = /(?:^|[.!?,;:]\s*|\bbut\s+)((?:your|the)\s+(?:\w+['’]s\s+)?(?:answer|response|explanation)(?:\s+(?:given|provided))?|that(?:\s+part)?)(?:['’]s|\s+(?:is|was|seems|remains))\s+(?=([^\n.!:;]{1,300}))/gi;
/** What in such a sentence speaks of the matter: a clause, up to the "but" behind it, … */
const CLAUSE = /\b(?:because|since|as|that|which|why|how|when|where)\b(?:(?!,?\s(?:but|yet|though|although|however)\b)[\s\S])*/gi;
/** … what stands behind a comma and does not begin like a verdict ("That's right, the light is partly absorbed"), … */
const ASIDE = /,(?!\s*(?:and\s+)?(?:(?:only|still|also|\w{2,20}ly)\s+)?(?:but|yet|though|although|however|so\s+it|only|just|not|almost|mostly|nearly|part(?:ial|ly)|incomplete|incorrect|wrong))[^,]*/gi;
/** … and "incomplete combustion", "partial pressure". */
const PART_OF_THE_MATTER = /\b(?:incomplete|part(?:ial(?:ly)?|ly)) +(?!(?:answer|response|explanation|credit|match(?:es|ing)?|correct|right|true|accurate|valid|acceptable|complete|incorrect|wrong|supported|aligned|consistent|answered|cover(?:s|ed|ing)|address(?:es|ed|ing)|there|here|because|as|since|and|but|without|in|at|on|by|for|if|when|though|with|due|regarding|compared)\b)\w+/gi;
function ofTheAnswer(text: string): Verdict | null {
	const said = Array.from(text.matchAll(OF_THE_ANSWER), (m, i) => {
		// Further on, a "that" is something in the matter ("Many think so, but that is wrong"), unless it is what "you" said, or "the answer" in the sentence right before.
		const [near, before] = [80, 300].map((far) => text.slice(Math.max(0, m.index - far), m.index));
		if (i > 0 && /^that$/i.test(m[1]) && !/\byou/i.test(near) && !/\b(?:the|this)\s+(?:answer|response)\b[^.!?\n]*$/i.test(before)) return null;
		if (/^(?:your|the\s+\w+['’])/i.test(m[1]) && /^(?:(?:only|still|also|\w{2,20}ly)\s+){0,2}(?:incomplete|part(?:ial|ly))/i.test(m[2])) return "partial";
		const words = m[2].replace(/\b(?:however,|except\s+that\b|which\s+is(?=\s+(?:not|wrong|incorrect)\b))/gi, "but");
		return verdictIn(words.replace(CLAUSE, " ").replace(ASIDE, " ").replace(PART_OF_THE_MATTER, " "));
	});
	// Praise of a part does not outweigh what is missing in the whole.
	return said.find((v) => v === "partial" || v === "wrong") ?? (said.includes("correct") ? "correct" : null);
}

/** The verdict a sentence begins with, unless what comes after a comma takes "correct" back. Nothing takes back "wrong" or "partly correct". */
function toItsEnd(sentence: string, text: string): Verdict | null {
	if (RIGHT_NOT_WHOLE.test(sentence)) return "partial";
	const clause = sentence.split(/[;,–—]/)[0];
	const [verdict, rest, after] = [verdictIn(clause), sentence.slice(clause.length), text.slice(text.indexOf(sentence) + sentence.length)];
	return (verdict === "correct" && TAKEN_BACK.test(rest) ? (verdictIn(rest) ?? ([HALF_OF_IT, ...HALF.slice(1)].some((words) => words.test(after)) ? "partial" : ofTheAnswer(after))) : null) ?? verdict;
}

/** The verdict that is named as such or that a grading in words begins with. "The result is correctly drawn" and "as a result" name none. */
function clearVerdict(text: string): Verdict | null {
	// Behind a colon, behind a dash, or below a heading or bold words of its own.
	const named = /\b(?:(?:verdict|grade)\b[ \t*_"'’]*(?:[:=]|[-–—][ \t]|\r?\n)|verdict\s+is\b)\W{0,6}([^\n.:]+)/i.exec(text)?.[1] ?? "";
	const result = /\bresult[\s*_"'’]*[:=]\W{0,6}([^\n.,;]+)/i.exec(text)?.[1] ?? "";
	const first = text.split(/[.!:\n]/)[0];
	const opening = ONLY_VERDICT.test(first) ? verdictIn(first) : ONLY_VERDICT.test(first.split(/[;,–—]/)[0]) ? toItsEnd(first, text) : null;
	return toItsEnd(named, text) ?? (ONLY_VERDICT.test(result) ? verdictIn(result) : null) ?? opening;
}

/** The verdict of a grading in words: a clear one, else what the whole says. */
const verdictOf = (text: string): Verdict | null => clearVerdict(text) ?? verdictIn(text);

/** What a mark in place of a verdict says by itself; null for one that is not clear ("B-", "7"). */
function markIn(mark: string): Verdict | null {
	const m = mark.replace(/_/g, " ").trim().replace(/[.!]+$/, "");
	if (/^(?:(?:very\s+)?(?:accurate|good|great|excellent|perfect|exact|complete|sufficient|satisfactory|acceptable|valid)|match(?:es|ing)?|true|yes|a\+?|pass(?:ed)?|full(?:\s+(?:marks?|points?|credit))?|100\s*%|0*([1-9]\d*)\s*(?:\/|of|out\s+of)\s*\1)$/i.test(m)) return "correct";
	if (/^(?:false|no|none|f|fail(?:ed|ing|s|ure)?|zero|0(?:[.,]0+)?(?:\s*(?:%|points?|(?:\/|of|out\s+of)\s*\d+))?|no\s+(?:match|credit|answer)|(?:not|un)\s*answered|inaccurate|insufficient|unsatisfactory|mistaken|missing)$/i.test(m)) return "wrong";
	return /^half\b/i.test(m) ? "partial" : null;
}

/** What only yes or no has no word for. That light is "partly reflected" is no verdict, nor is "incomplete combustion", whatever stands before it. */
const HALF = [
	/\bpart(?:ial)?ly\s+(?:correct|right|true)|\b(?:mostly|almost|nearly|not\s+quite)\s+(?:correct|right)/i,
	/\b(?:(?:(?:answer|explanation|response|description|definition|reasoning|list|reply|solution|summary)(?:\s+(?:given|provided|here|you\s+(?:gave|wrote)|of(?:\s+\w+){1,3}))?|that|it|this)(?:\s+(?:is|was|seems|remains|looks|appears)|['’]s)\s+(?:\w+\s+){0,3}|\bma(?:kes?|king)\s+(?:your\s+\w+|the\s+(?:answer|explanation|response|description|definition|reasoning|list|reply|solution|summary))\s+|(?:but|though|yet|however),?\s+(?:(?:still|also|somewhat|rather|quite|a\s+(?:bit|little)|[a-z]{2,20}ly)\s+){0,3}|(?:^|[.!:]\s*))(?:incomplete|not\s+(?!(?:only|just|merely|simply)\b)(?:\w+\s+)?complete)\b(?=\s*(?:[.!,:;()–—]|-\s|$)|\s+(?:because|as|since|and|but|without|in|for|though|with|due|regarding|on|(?:when\s+)?compared)\b)/i,
	/\bincomplete\s+(?:answer|explanation|response|description|definition|list)\b/i,
];

/** "Partly correct" where it is said of the answer, not of a theory in the matter: "It is only partially correct", "Overall: partially correct". */
const HALF_OF_IT = /(?:(?:^|[.!:]\s*)(?:(?:so|thus|overall|therefore|only)[\s,]+){0,2}|\b(?:(?:answer|explanation|response|it|this|that)(?:\s+(?:is|was|seems|remains)|['’]s)|you(?:\s+are|['’]re))\s+(?:\w+\s+){0,2})(?:part(?:ial)?ly\s+(?:correct|right|true)|(?:mostly|almost|nearly|not\s+quite)\s+(?:correct|right))/i;

export function parseGrade(raw: string): { verdict: Verdict; feedback: string } {
	const json = extractJson(raw) as Record<string, unknown> | null;
	const feedback = typeof json?.feedback === "string" ? json.feedback.trim() : raw.replace(/[{}"]/g, "").trim().slice(0, 400);
	if (!json) return { verdict: verdictIn((/"verdict"\s*:\s*"([^"]+)"/.exec(raw)?.[1] ?? "").replace(/_/g, " ")) ?? verdictOf(raw) ?? "wrong", feedback };
	// Small models call the field by another name now and then, and some put a mark there ("A", "0/5").
	const fields = [json.verdict, json.grade, json.result].filter((x) => ["string", "number", "boolean"].includes(typeof x)).map(String).filter((x) => x.trim());
	const said = fields.map((x) => verdictIn(x.replace(/_/g, " "))).find((v) => v !== null);
	if (said) return { verdict: said, feedback };
	const mark = fields.map(markIn).find((v) => v !== null);
	const inWords = clearVerdict(feedback) ?? ofTheAnswer(feedback);
	// (Yes and no have no word for what is half right.)
	if (inWords === "partial" && mark === "wrong" && fields.some((x) => /^(?:false|no)\W*$/i.test(x))) return { verdict: inWords, feedback };
	if (mark === "wrong" || mark === "partial") return { verdict: mark, feedback };
	// A good mark gives way to a verdict in words, not to a "wrong" somewhere in "There is nothing wrong with it".
	if (mark) return { verdict: (inWords ?? mark) === "correct" && HALF[1].test(feedback) ? "partial" : (inWords ?? mark), feedback };
	const told = verdictOf(feedback);
	// With a mark that says nothing, "You correctly named the lens, but …" is no judgement either.
	if (typeof json.correct !== "boolean") return { verdict: (fields.length && told === "correct" ? clearVerdict(feedback) : told) ?? "wrong", feedback };
	const half = HALF.some((words) => words.test(feedback));
	return { verdict: half ? "partial" : json.correct ? "correct" : "wrong", feedback };
}

/** One quiz in progress: which question is asked, and the results so far. */
export class QuizSession {
	readonly results: QuizResult[] = [];
	private index = 0;

	constructor(
		readonly topic: string,
		readonly questions: QuizQuestion[],
		readonly since?: string,
	) {}

	current(): QuizQuestion | null {
		return this.questions[this.index] ?? null;
	}

	get number(): number {
		return this.index + 1;
	}

	record(given: string, verdict: Verdict, feedback: string): QuizResult {
		const q = this.current();
		if (!q) throw new Error("The quiz is over.");
		const r = { question: q, given, verdict, feedback };
		this.results.push(r);
		this.index++;
		return r;
	}

	done(): boolean {
		return this.index >= this.questions.length;
	}

	missed(): QuizResult[] {
		return this.results.filter((r) => r.verdict !== "correct");
	}

	/** "4 of 5 right (1 partly)". */
	score(): string {
		const right = this.results.filter((r) => r.verdict === "correct").length;
		const partial = this.results.filter((r) => r.verdict === "partial").length;
		return `${right} of ${this.results.length} right${partial ? ` (${partial} partly)` : ""}`;
	}
}

export function questionMarkdown(s: QuizSession): string {
	const q = s.current();
	return q ? `**Question ${s.number} of ${s.questions.length}.** ${q.question}` : "";
}

export function resultMarkdown(r: QuizResult): string {
	const head = r.verdict === "correct" ? "✅ **Correct.**" : r.verdict === "partial" ? "🟡 **Partly.**" : "❌ **Not quite.**";
	return [`${head} ${r.feedback}`.trim(), "", `**Answer:** ${r.question.answer} — ${r.question.cite}`].join("\n");
}

/** File-name-safe version of the topic. */
function safeName(s: string): string {
	return s.replace(/[\\/:*?"<>|#^[\]]/g, "-").replace(/\s+/g, " ").trim() || "General";
}

export function reviewNotePath(folder: string, topic: string): string {
	const f = folder.replace(/^\/+|\/+$/g, "");
	return `${f ? f + "/" : ""}Quiz review - ${safeName(topic)}.md`;
}

/** The review note with this quiz's missed questions added as a dated section (no checkboxes, so task queries stay clean). */
export function renderReview(existing: string | null, topic: string, date: string, missed: QuizResult[]): string {
	const section = [
		`## ${date}`,
		"",
		...missed.flatMap((r) => [
			`### ${r.question.question.replace(/\n+/g, " ")}`,
			`- Your answer: ${r.given.replace(/\n+/g, " ").trim() || "(none)"}`,
			`- Answer: ${r.question.answer.replace(/\n+/g, " ")} (${r.question.cite})`,
			...(r.feedback ? [`- Note: ${r.feedback.replace(/\n+/g, " ")}`] : []),
			"",
		]),
	].join("\n");
	if (existing === null) return `# Quiz review: ${topic || "General"}\n\nQuestions I missed in quizzes, with the answer and where it is in my notes.\n\n${section}`;
	return `${existing.trimEnd()}\n\n${section}`;
}

export interface QuizModelConfig {
	model: string;
	/** The context size to work within: the setting, or the server's own window when that is smaller. */
	numCtx: number;
	keepAlive: string;
	/** The window an OpenAI-compatible server said it has the model loaded with, when it says. */
	serverCtx?: number;
}

/** Characters of note text a single prompt (quiz questions, the weekly digest) carries when nothing is known about the window. */
const SOURCE_CHARS = 40000;

/**
 * Characters of note text one prompt may carry. `SOURCE_CHARS` as always, unless a server said how
 * large a window it has the model loaded with (`serverCtx`) and that is too small for it: then
 * what fits beside a reply, so the server does not cut the start of the prompt (the task itself).
 */
export function sourceBudget(serverCtx: number | undefined): number {
	if (serverCtx === undefined || serverCtx <= 0) return SOURCE_CHARS;
	return Math.min(SOURCE_CHARS, Math.max(3000, Math.floor((serverCtx - 2048) * 3.2 * 0.9)));
}

/** The two model calls of a quiz. */
export class QuizEngine {
	constructor(
		private client: OllamaClient,
		private config: () => QuizModelConfig | Promise<QuizModelConfig>,
	) {}

	private async ask(prompt: string, signal?: AbortSignal, known?: QuizModelConfig): Promise<string> {
		// Not awaited when it is at hand: the request then starts at once, under the signal it was given.
		const now = known ?? this.config();
		const cfg = now instanceof Promise ? await now : now;
		let think: boolean | undefined = false;
		for (;;) {
			try {
				const res = await this.client.chat({
					model: cfg.model,
					messages: [{ role: "user", content: prompt }],
					think,
					format: "json",
					options: { num_ctx: cfg.numCtx, temperature: 0.4 },
					keep_alive: cfg.keepAlive,
					signal,
				});
				return res.message.content;
			} catch (err) {
				if (think !== undefined && err instanceof OllamaError && /think/i.test(err.message)) {
					think = undefined;
					continue;
				}
				throw err;
			}
		}
	}

	/** Questions from the notes (contents keyed by path), at most `count`. */
	async questions(topic: string, notes: { path: string; content: string }[], count = 5, signal?: AbortSignal): Promise<QuizQuestion[]> {
		const now = this.config();
		const cfg = now instanceof Promise ? await now : now;
		const budget = sourceBudget(cfg.serverCtx);
		const share = Math.floor(budget / Math.max(1, notes.length));
		// At least 1,500 characters of every note, except when a server's small window is what sets the
		// budget: ten notes at 1,500 each are more than a 4096-token window holds, so there they share it.
		const perNote = budget < SOURCE_CHARS ? Math.max(1, share) : Math.max(1500, share);
		const prompt = questionsPrompt(topic, notes.map((n) => ({ path: n.path, text: quizSourceText(n.content, perNote) })), count);
		const parsed = parseQuestions(await this.ask(prompt, signal, cfg), notes);
		return parsed.slice(0, count);
	}

	async grade(q: QuizQuestion, given: string, sourceText: string, signal?: AbortSignal): Promise<{ verdict: Verdict; feedback: string }> {
		if (isNonAnswer(given)) return { verdict: "wrong", feedback: "No answer given." };
		return parseGrade(await this.ask(gradePrompt(q, given, sourceText), signal));
	}
}
