import { describe, expect, it, vi } from "vitest";
import { chunkMarkdown, splitSentences, stripFrontmatter, unchunkedText } from "../src/chunker";
import { attachMentions, linkedPassages, matchCommands, matchNotes, nearestCommands, parseSlash } from "../src/mentions";
import { LexicalIndex, absentFrom, dateTerms, fuseKeyed, lexTokens, stem, wordPassages } from "../src/retrieval";
import { frontmatterText, fuseRankings, keywordSearch, makeSnippet, snippetNear, tokenize } from "../src/search";
import type { NoteInfo } from "../src/types";
import { FakeVault } from "./fakes";
import { each, type Random } from "./random";

/**
 * What a search finds, in which order, and what of a note goes to the model with a question.
 * Found by breaking the code on purpose (docs/development.md, "Do the tests notice?"). The order of
 * results is tested, not the scores: weights may be tuned, but a rare word must stay worth more
 * than a common one.
 */

const words = (text: string) => text.split(/\s+/).filter(Boolean);
/** `n` words that stand nowhere else. */
const filler = (n: number, name = "filler") => Array.from({ length: n }, (_, i) => `${name}${i}x`).join(" ");
const numbered = (n: number, make: (i: number) => [string, string]) => Object.fromEntries(Array.from({ length: n }, (_, i) => make(i)));

type Sections = Record<string, string | string[]>;
/** A word index over notes, each given as its sections. */
function indexOf(notes: Sections): LexicalIndex {
	const lex = new LexicalIndex();
	for (const [path, text] of Object.entries(notes)) lex.setFile(path, [text].flat().map((t) => ({ heading: "", text: t })));
	return lex;
}
const found = (notes: Sections, query: string, limit = 10) => indexOf(notes).search(query, limit).map((h) => h.path);

describe("a question by its words", () => {
	it.each([
		["list", "lists"],
		["user", "users"],
		["island", "islands"],
		["mission", "missions"],
		["pie", "pies"],
		["tie", "ties"],
		["class", "classes"],
		["library", "libraries"],
	])("finds one %s and many %s, whichever was asked for", (one, many) => {
		expect(found({ "A.md": `about ${many} here`, "B.md": "other" }, one)).toEqual(["A.md"]);
		expect(found({ "A.md": `about ${one} here`, "B.md": "other" }, many)).toEqual(["A.md"]);
	});

	it.each<[string, string, Sections]>([
		["a rare word counts more than one that many notes have", "gantry report", { "Common.md": "report on this one", "Rare.md": "gantry in this one", ...numbered(9, (i) => [`R${i}.md`, `report number${i} again here`]) }],
		["a word every note has counts for next to nothing, however often it is used", "gantry report", { "Common.md": "report report report report report report", "Rare.md": `gantry ${filler(12)}`, ...numbered(9, (i) => [`R${i}.md`, `report ${filler(5, `r${i}n`)}`]), "R.md": `report ${filler(12, "z")}` }],
		["the more a section uses the word, the better", "gantry", { "Once.md": "gantry one two three", "Rare.md": "gantry gantry gantry three", "None.md": "nothing at all here" }],
		["a short section about it comes before a long one that mentions it twice", "gantry", { "Long.md": `gantry gantry ${filler(150)}`, "Rare.md": "gantry one two", "None.md": "nothing at all here" }],
		["a section with both words comes before one that repeats the first", "gantry voltage", { "Repeats.md": `${"gantry ".repeat(12)}one two three`, "Rare.md": `gantry voltage ${filler(3)}`, "V1.md": "voltage one two", "V2.md": "voltage three four", "V3.md": "voltage five six", ...numbered(5, (i) => [`N${i}.md`, `nothing${i} here`]) }],
	])("%s", (_what, query, notes) => {
		expect(found(notes, query)[0]).toBe("Rare.md");
	});

	it("a word used forty times in a section is found there and not in the next note", () => {
		expect(found({ "A.md": "gantry ".repeat(40), "B.md": "nothing", "C.md": "nothing" }, "gantry")).toEqual(["A.md"]);
	});

	it("as many as were asked for come back, not more and not only fifty", () => {
		const notes = numbered(70, (i) => [`N${i}.md`, `gantry number${i}`]);
		expect(found(notes, "gantry", 2)).toHaveLength(2);
		expect(found(notes, "gantry", 60)).toHaveLength(60);
	});

	it("a day given beside the question is searched too, and so is a word in capitals", () => {
		const lex = indexOf({ "A.md": "on 2026-10-21 it rained", "B.md": "the gantry" });
		expect(lex.search("zebra", 5, undefined, ["2026-10-21"])).toMatchObject([{ path: "A.md", matched: 1, terms: 2 }]);
		expect(lex.search("zebra", 5, undefined, ["Gantry"]).map((h) => h.path)).toEqual(["B.md"]);
	});
});

describe("the question's own wording", () => {
	const scattered = "brownouts repeated, brownouts again, repeated moves";
	const texts: Record<string, string> = { ...numbered(8, (i) => [`S${i}.md`, scattered]), "Exact.md": `the Repeated\n   Brownouts, which came back after ${filler(4)}` };
	const textOf = (p: string) => texts[p];

	it.each(["repeated brownouts", "  Repeated   BROWNOUTS  "])("a section that has %j word for word comes first, from below the results asked for", (query) => {
		const lex = indexOf(texts);
		expect(lex.search(query, 9).at(-1)?.path).toBe("Exact.md");
		expect(lex.search(query, 1, textOf).map((h) => h.path)).toEqual(["Exact.md"]);
	});

	it("a section whose text is not at hand is still found", () => {
		const lex = indexOf(texts);
		expect(lex.search("repeated brownouts", 9, (p) => (p === "S3.md" ? undefined : texts[p])).map((h) => h.path)).toContain("S3.md");
	});
});

describe("an index that was edited is the index a restart would build", () => {
	const VOCAB = ["gantry", "gantries", "supply", "brownout", "wheels", "wheel", "copper", "belt", "esp32", "2026-10-21", "studies", "study", "motor", "zebra"];
	/** Words that only names and properties have. */
	const OUTSIDE = ["paused", "archived", "draft", "lecture", "recipe", "statuses"];
	interface Note {
		title: string;
		rest: string;
		chunks: { heading: string; text: string }[];
	}
	const pick = (r: Random, from: string[], min: number, max: number) => r.many(min, max, () => r.pick(from)).join(" ");
	const hits = (lex: LexicalIndex, q: string) =>
		lex
			.search(q, 1e6)
			.map((h) => `${h.path}#${h.idx} ${h.score.toFixed(9)} ${h.matched}`)
			.sort();

	/** Many changes to a few notes. With many sections (`most`) the old ones outnumber the live ones and are cleared out. */
	const run = (r: Random, changes: number, most: number) => {
		const lex = new LexicalIndex();
		const now = new Map<string, Note>();
		const quiet = ["Quiet A.md", "Quiet B.md"];
		const names = [...quiet, ...Array.from({ length: 8 }, (_, i) => `N${i}.md`)];
		const asked = [...VOCAB, ...OUTSIDE, "gantry supply wheels", "copper zebra 2026-10-21"];
		for (let i = 0; i < changes; i++) {
			// Two notes are written early and then hardly ever touched.
			const p = i > 0 && i < 3 ? quiet[i - 1] : r.chance(25) ? r.pick(quiet) : r.pick(names.slice(2));
			const what = i < 3 ? 9 : r.below(10);
			if (what < 2) {
				lex.remove(p);
				now.delete(p);
			} else if (what < 4) {
				const to = names.find((n) => !now.has(n));
				if (!to || to === p) continue;
				lex.rename(p, to);
				const n = now.get(p);
				now.delete(p);
				if (n) now.set(to, n);
			} else {
				const n = { title: pick(r, OUTSIDE, 0, 1), rest: pick(r, OUTSIDE, 0, 2), chunks: r.many(0, most, () => ({ heading: pick(r, VOCAB, 0, 1), text: `${pick(r, VOCAB, 1, 6)} once${i}x` })) };
				asked.push(`once${i}x`);
				lex.setFile(p, n.chunks, n.title, n.rest);
				now.set(p, n);
			}
		}
		const fresh = new LexicalIndex();
		for (const [p, n] of now) fresh.setFile(p, n.chunks, n.title, n.rest);
		expect(lex.size).toBe(fresh.size);
		expect(names.filter((p) => lex.has(p))).toEqual(names.filter((p) => fresh.has(p)));
		for (const q of asked) {
			expect(hits(lex, q), q).toEqual(hits(fresh, q));
			expect(lex.absentWords(q), q).toEqual(fresh.absentWords(q));
		}
	};

	it("after a few changes", () => each(60, (r) => run(r, 5 + r.below(25), 3)));
	it("after so many that the old sections were cleared out", () => each(10, (r) => run(r, 200 + r.below(60), 40)));

	it("cleared, it knows nothing of the notes it had", () => {
		const lex = new LexicalIndex();
		lex.setFile("Gantry.md", [{ heading: "", text: "gantry supply" }], "Gantry", "status: paused");
		lex.setFile("Old.md", [{ heading: "", text: "wheels" }], "Old");
		lex.clear();
		expect([lex.size, lex.has("Gantry.md"), lex.has("Old.md")]).toEqual([0, false, false]);
		lex.setFile("New.md", [{ heading: "", text: "nothing of that" }], "New", "status: paused");
		expect(lex.search("gantry supply wheels", 5)).toEqual([]);
		expect(lex.absentWords("gantry supply wheels")).toEqual(["gantry", "supply", "wheels"]);
		// The note that was there before the clearing, without that property now: the other one still has the word.
		lex.setFile("Gantry.md", [{ heading: "", text: "nothing" }], "Other");
		expect(lex.absentWords("paused")).toEqual([]);
	});
});

describe("'no note contains this word' is told to the model, so it must be true", () => {
	it.each(["A3144", "LRS-350-24", "2026", "esp32", "3d-printer", "24v", "bus", "logs", "cats"])("a short word, a number or an identifier is never called absent: %s", (word) => {
		const lex = indexOf({ "A.md": "nothing of the kind" });
		expect(lex.absentWords(`what is the ${word}`)).toEqual([]);
		expect(absentFrom([word.toLowerCase(), "wheels"], "nothing of the kind")).toEqual(["wheels"]);
	});

	it("a word whose first four letters change with its form is there too", () => {
		for (const [text, word] of [["the movies", "movie"], ["the movie", "movies"], ["it was copied", "copy"], ["one copy", "copied"], ["one copy", "copies"], ["three copies", "copy"], ["a tidy desk", "tidied"], ["two mice", "mouse"], ["a chess-robot", "robot"]]) {
			const lex = new LexicalIndex();
			lex.setFile("A.md", [{ heading: "", text }]);
			expect(lex.absentWords(word), `${word} in "${text}"`).toEqual([]);
			expect(absentFrom([word], text), `${word} in "${text}"`).toEqual([]);
			expect(lex.absentWords("zeppelin")).toEqual(["zeppelin"]);
		}
	});

	it("a word that says nothing of what is asked about is never called absent", () => {
		const lex = new LexicalIndex();
		lex.setFile("A.md", [{ heading: "", text: "nothing of the kind" }]);
		expect(lex.absentWords("is the A3144 there")).toEqual([]);
		expect(lex.absentWords("please explain when and why something was mentioned, and compare these with those")).toEqual([]);
		expect(lex.absentWords("when did I buy the wheels, and where?")).toEqual(["wheels"]);
	});

	it("a word is there when the notes have another form of it, by its own beginning or by that of its singular", () => {
		for (const [asked, text] of [["copies", "the files were copied"], ["copies", "one copy"], ["bodies", "two bodies"], ["wheels", "a wheel"], ["decide", "decisions"]]) {
			expect(indexOf({ "A.md": text }).absentWords(`which ${asked}`), `${asked} / ${text}`).toEqual([]);
			expect(absentFrom([asked], text), `${asked} / ${text}`).toEqual([]);
		}
	});
});

describe("singular and plural are one word", () => {
	const PAIRS = [
		"sensor sensors|library libraries|box boxes|branch branches|switch switches|movie movies|cookie cookies|calorie calories|magpie magpies|hippie hippies|necktie neckties|lens lenses|analysis analyses|analyse analyses|hypothesis hypotheses|diagnosis diagnoses|crisis crises|synopsis synopses|thesis theses|axis axes|axe axes",
		"house houses|case cases|course courses|database databases|size sizes|cache caches|headache headaches|match matches|dish dishes|class classes|bus buses|status statuses|virus viruses|syllabus syllabuses|canvas canvases|potato potatoes|hero heroes|photo photos|shoe shoes|canoe canoes|quiz quizzes|waltz waltzes|tranche tranches|trie tries|sky skies",
		"carry carries|eddy eddies|child children|man men|woman women|mouse mice|shelf shelves|knife knives|matrix matrices|index indices|index indexes|criterion criteria|use uses|clause clauses|tie ties|lie lies|key keys|day days|tomato tomatoes|echo echoes|phase phases|prize prizes|tax taxes|approach approaches|inch inches",
		"api apis|wiki wikis|taxi taxis|emoji emojis|kpi kpis|menu menus|guru gurus",
		// French, Spanish, Portuguese.
		"fiche fiches|recherche recherches|branche branches|dimanche dimanches|taxe taxes|annexe annexes|fixe fixes|crise crises|matrice matrices|indice indices|partie parties|classe classes|série séries|étude études|noche noches|coche coches|cruce cruces|día días|peixe peixes|deixe deixes|chave chaves",
		// Of a word made of several, the last.
		"in-law in-laws|check-in check-ins|user_id user_ids|chess-robot chess-robots|passer-by passer-bys|follow-up follow-ups",
	].join("|");

	it.each(PAIRS.split("|").map((p) => p.split(" ")))("%s and %s", (one, many) => {
		expect(stem(many)).toBe(stem(one));
		const lex = new LexicalIndex();
		lex.setFile("One.md", [{ heading: "", text: `there is a ${one} here` }]);
		lex.setFile("Many.md", [{ heading: "", text: `there are three ${many}` }]);
		lex.setFile("Other.md", [{ heading: "", text: "nothing of the kind" }]);
		for (const asked of [one, many]) {
			expect(lex.search(asked, 5).map((h) => h.path).sort(), asked).toEqual(["Many.md", "One.md"]);
			expect(lex.absentWords(asked), asked).toEqual([]);
			for (const text of [`a ${one}.`, `${many}!`]) expect(absentFrom([asked], text), `${asked} in ${text}`).toEqual([]);
		}
	});

	it("names, numbers, code and words that only end like a plural are not taken for another word", () => {
		for (const w of "marie julie denise louise news series species always rose close course tense base lens a3144 gpt-4 1990s 学习 straße".split(" ")) expect(stem(w), w).toBe(w);
		for (const [a, b] of [["marie", "mary"], ["julie", "july"], ["denise", "denis"], ["these", "thesis"], ["news", "new"], ["tense", "ten"], ["base", "basis"], ["close", "clos"], ["carry", "carrie"], ["in-laws", "law"], ["e-mail", "mail"], ["mais", "mai"], ["mois", "moi"], ["fois", "foi"], ["thus", "thu"], ["dans", "dan"], ["sans", "san"], ["etwas", "etwa"], ["marie", "mary"], ["eddie", "eddy"], ["danse", "dans"], ["danses", "dans"], ["verse", "vers"], ["verses", "vers"], ["puise", "puis"], ["tousse", "tous"], ["sanse", "sans"]]) expect(stem(a), `${a}, ${b}`).not.toBe(stem(b));
	});

	it("a form is its own form, or a word would be lost between two places that ask for it", () =>
		each(300, (r) => {
			const w = r.many(2, 9, () => r.pick([..."aeiouhsxzctyn"])).join("") + r.pick(["", "s", "es", "e", "ie", "ies", "ses", "ches", "is", "us", "ysis", "osis", "thesis", "theses", "uses"]);
			expect(stem(stem(w)), w).toBe(stem(w));
		}));
});

describe("a word with a hyphen", () => {
	const lex = () => {
		const l = new LexicalIndex();
		l.setFile("Hyphen.md", [{ heading: "", text: "The chess-robot is done, with an ESP32-C3 and state-of-the-art motors, on 2026-09-10." }]);
		l.setFile("Apart.md", [{ heading: "", text: "The chess robot has an ESP32 too." }]);
		l.setFile("Code.md", [{ heading: "", text: "Call move_motor in chess_robot.py." }]);
		l.setFile("Other.md", [{ heading: "", text: "Nothing of the kind." }]);
		return l;
	};
	const found = (q: string) => lex().search(q, 9).map((h) => h.path).sort();

	it("is found by each of its words, and they by it", () => {
		expect(found("robot")).toEqual(["Apart.md", "Code.md", "Hyphen.md"]);
		expect(found("chess-robot")).toEqual(["Apart.md", "Code.md", "Hyphen.md"]);
		expect(found("chess_robot")).toEqual(["Apart.md", "Code.md", "Hyphen.md"]);
		// Not by one of them alone, where some note has the whole word.
		expect(found("move_motor")).toEqual(["Code.md"]);
		// A passage has "every word" of it though it writes it in two.
		expect(lex().search("chess-robot", 9).every((h) => h.matched === h.terms)).toBe(true);
		expect(lex().absentWords("robot chess motor")).toEqual([]);
		expect(absentFrom(["robot", "zeppelin"], "a chess-robot")).toEqual(["zeppelin"]);
	});

	it("that is a type or a date is looked for as it is, and by its parts only where no note writes it so", () => {
		expect(found("ESP32-C3")).toEqual(["Hyphen.md"]);
		expect(found("ESP32-C6")).toEqual(["Apart.md", "Hyphen.md"]);
		expect(found("2026-09-10")).toEqual(["Hyphen.md"]);
		expect(found("2026-09-11")).toEqual([]);
	});

	it.each([
		["in-laws", "Dinner with the in-laws on Sunday.", (i: number) => `Contract law, case ${i}.`],
		["check-in", "The check-in at the hotel is from three.", (i: number) => `Check the tyre ${i}.`],
		["user_id", "The column user_id is a number.", (i: number) => `The user wrote an id on card ${i}, and the user kept the id.`],
		["Who is Anne-Marie?", "Anne-Marie is my godmother, she lives in Lyon.", (i: number) => `Anne and Marie, evening ${i}. Anne and Marie.`],
		["When am I on-call?", "When I am on-call: in March.", (i: number) => `Call number ${i}, a call.`],
	])("%j: the one note that writes it so comes first, and notes with a part of it have not 'every word'", (query, text, other) => {
		const l = indexOf({ "This.md": text, ...numbered(12, (i) => [`Other ${i}.md`, other(i)]) });
		const hits = l.search(query, 20);
		expect(hits[0].path).toBe("This.md");
		expect(hits[0].matched).toBe(hits[0].terms);
		if (!/user|Anne/.test(query)) expect(hits).toHaveLength(1);
		// And in a vault where none does.
		const none = indexOf(numbered(12, (i) => [`Other ${i}.md`, other(i)])).search(query, 20);
		if (!/user|Anne/.test(query)) for (const h of none) expect(h.matched, h.path).toBeLessThan(h.terms);
	});

	it("written apart, small words and all, it is the same", () => {
		const l = indexOf({ "Apart.md": "a state of the art motor", "Part.md": "the art of the motor", "Mail.md": "an e mail came", "Todo.md": "what is to do", ...numbered(5, (i) => [`Other ${i}.md`, "the rest of it"]) });
		const [best, next] = l.search("state-of-the-art", 9);
		expect([best.path, best.matched === best.terms]).toEqual(["Apart.md", true]);
		expect([next.path, next.matched < next.terms]).toEqual(["Part.md", true]);
		expect(l.search("state-of-the-art", 9)).toHaveLength(2);
		expect(l.search("to-do", 9).map((h) => h.path)).toEqual(["Todo.md"]);
	});
});

describe("a note that is saved again and again", () => {
	it("keeps its neighbours, with the same scores", () => {
		const lex = new LexicalIndex();
		for (let i = 0; i < 20; i++) lex.setFile(`F${i}.md`, [{ heading: "", text: `filler${i} about things${i}` }]);
		lex.setFile("Q.md", [{ heading: "", text: "gantry brownouts supply" }]);
		const own = new Map(lexTokens("the gantry supply had brownouts").map((w) => [w, 1]));
		const save = () => lex.setFile("S.md", [{ heading: "", text: "the gantry supply had brownouts" }]);
		save();
		const first = lex.near("S.md", own, 5);
		expect(first.map((h) => h.path)).toEqual(["Q.md"]);
		for (let i = 0; i < 60; i++) {
			save();
			expect(lex.near("S.md", own, 5)).toEqual(first);
		}
	});
});

describe("the closest notes by words", () => {
	const near = (notes: Sections, path: string, limit = 10, skip?: (p: string) => boolean) => {
		const count = new Map<string, number>();
		for (const w of lexTokens([notes[path]].flat().join("\n"))) count.set(w, (count.get(w) ?? 0) + 1);
		return indexOf(notes).near(path, count, limit, skip);
	};
	const paths = (hits: { path: string }[]) => hits.map((h) => h.path);
	const others = (n: number) => numbered(n, (i) => [`Other ${i}.md`, filler(5, `other${i}n`)]);

	it("in a vault of two notes that share their words, each is close to the other", () => {
		const notes = { "A.md": "the gantry supply", "B.md": "a supply for the gantry" };
		expect(paths(near(notes, "A.md"))).toEqual(["B.md"]);
		expect(paths(near(notes, "B.md"))).toEqual(["A.md"]);
	});

	it("one word in common is a coincidence, two are not", () => {
		const notes = { "S.md": "gantry supply motor", "One.md": "gantry with something else", "Two.md": "gantry and its supply", ...others(5) };
		expect(paths(near(notes, "S.md"))).toEqual(["Two.md"]);
	});

	it.each(["e-mail", "follow-up", "utf-8", "created_at", "state-of-the-art"])("%j is one word in common, not one for each of its parts, and shown once", (word) => {
		const notes = { "S.md": `boiler broken ${word} yesterday`, "One.md": `lemon tart ${word} wants`, "Two.md": `a boiler and ${word} there`, ...others(20) };
		const hits = near(notes, "S.md");
		expect(paths(hits)).toEqual(["Two.md"]);
		expect([...hits[0].shared].sort()).toEqual([word, "boiler"].sort());
	});

	it.each<[string, string, boolean]>([
		["names of parts that end in a number", "esp32 a3144", true],
		["a year and a name that begins with a number", "2026 3d-print", true],
		["short words", "usb pla", true],
		["small numbers", "12 50 7 100 250", false],
		["words that say nothing", "there would please", false],
	])("%s (%j) bring two notes together: %s", (_what, shared, together) => {
		const notes = { "S.md": `${shared} ${filler(4, "own")}`, "T.md": `${filler(4, "its")} ${shared}`, ...others(6) };
		expect(paths(near(notes, "S.md"))).toEqual(together ? ["T.md"] : []);
	});

	it("a word no note has yet does no harm", () => {
		const lex = indexOf({ "A.md": "gantry supply", "B.md": "gantry supply", ...others(3) });
		expect(paths(lex.near("A.md", new Map([["unsaved", 1], ["gantry", 1], ["supply", 1]]), 5))).toEqual(["B.md"]);
		expect(new LexicalIndex().near("A.md", new Map([["gantry", 1]]), 5)).toEqual([]);
	});

	it("many words only this note has do not crowd out the two it shares", () => {
		expect(paths(near({ "S.md": `${filler(40)} gantry supply`, "Q.md": "gantry supply", ...others(5) }, "S.md"))).toEqual(["Q.md"]);
	});

	it("forty words of a template do not crowd out the two of the subject", () => {
		const template = filler(40, "form");
		const notes = { "S.md": `${template} gantry supply`, "T1.md": template, "T2.md": template, "Q.md": "gantry supply here", "G1.md": "gantry one", "G2.md": "gantry two", "Z1.md": "supply three", "Z2.md": "supply four", ...others(12) };
		expect(paths(near(notes, "S.md"))).toContain("Q.md");
	});

	it("the words that say most are looked for first, wherever they stand in the note", () => {
		const common = Array.from({ length: 40 }, (_, i) => `common${i}x`);
		const notes: Sections = { "S.md": `${common.join(" ")} gantry supply`, "Q.md": "gantry supply" };
		for (const w of common) for (const c of ["a", "b", "c"]) notes[`${w}${c}.md`] = `${w} ${filler(3, `${w}${c}`)}`;
		expect(paths(near(notes, "S.md"))[0]).toBe("Q.md");
	});

	it("two words that stand in different notes count in full, two that always stand together do not", () => {
		const notes = {
			"S.md": "author status gantry supply",
			"A form.md": "author status one two",
			"Form 2.md": "author status three four",
			"Subject.md": "gantry supply five six",
			"G.md": "gantry seven eight nine",
			"Z.md": "supply ten eleven twelve",
			...others(10),
		};
		expect(paths(near(notes, "S.md"))[0]).toBe("Subject.md");
	});

	it("the reasons are the four words that count most in the other note, that one first, and the section is the one that has most of them", () => {
		const notes = {
			"S.md": "alpha bravo charlie delta echo foxtrot",
			"T.md": [`alpha ${filler(6, "one")}`, "bravo charlie delta echo foxtrot foxtrot foxtrot foxtrot foxtrot", `delta ${filler(6, "three")}`],
			"A1.md": `alpha ${filler(4, "a1")}`,
			"A2.md": `alpha ${filler(4, "a2")}`,
			"B.md": `bravo ${filler(4, "b")}`,
			"C.md": `charlie ${filler(4, "c")}`,
			"D.md": `delta ${filler(4, "d")}`,
			"F1.md": `foxtrot ${filler(4, "f1")}`,
			"F2.md": `foxtrot ${filler(4, "f2")}`,
			...others(9),
		};
		const hit = near(notes, "S.md")[0];
		expect(hit).toMatchObject({ path: "T.md", idx: 1 });
		expect(hit.shared).toHaveLength(4);
		expect(hit.shared[0]).toBe("foxtrot");
		expect(hit.shared).not.toContain("alpha");
	});

	it("the best use of the words in a note counts, not the last one", () => {
		const notes = { "S.md": "gantry supply", "Best.md": ["gantry gantry gantry supply supply supply", `gantry supply ${filler(40)}`], "Middling.md": `gantry supply ${filler(9, "m")}`, ...others(9) };
		expect(paths(near(notes, "S.md"))).toEqual(["Best.md", "Middling.md"]);
	});

	it("a note is not closer for having many sections, nor for being long", () => {
		const section = "gantry supply for all of it";
		expect(paths(near({ "S.md": "gantry supply", "A long note.md": [section, ...Array.from({ length: 12 }, (_, i) => filler(6, `part${i}n`))], "Short.md": section, ...others(9) }, "S.md"))).toEqual(["Short.md", "A long note.md"]);
		expect(paths(near({ "S.md": "gantry supply", "A long one.md": `${section} ${filler(80)}`, "Short.md": section, ...others(9) }, "S.md"))).toEqual(["Short.md", "A long one.md"]);
	});

	it("the best come first, equal ones by name; the limit counts only those that are not skipped", () => {
		const notes = { "S.md": "alpha bravo charlie", "Z.md": "alpha bravo four five", "Weak.md": `alpha bravo ${filler(20)}`, "B.md": "alpha bravo four five", "Best.md": "alpha bravo charlie five", ...others(9) };
		expect(paths(near(notes, "S.md"))).toEqual(["Best.md", "B.md", "Z.md", "Weak.md"]);
		expect(paths(near(notes, "S.md", 2, (p) => p === "Best.md"))).toEqual(["B.md", "Z.md"]);
	});
});

describe("two rankings made one", () => {
	const entries = (keys: string) => keys.split("").map((key) => ({ key, item: key }));

	it("the same passage twice in one list counts once", () => {
		expect(fuseKeyed([entries("yxxx")], 5).map((f) => f.item)).toEqual(["y", "x"]);
	});

	it("found twice in second place beats found once in first, even where the first place counts for much", () => {
		expect(fuseKeyed([entries("as"), entries("bs")], 3, 1)[0].item).toBe("s");
		const hits = (paths: string) => paths.split("").map((path) => ({ path, score: 1, snippet: "" }));
		expect(fuseRankings([hits("as"), hits("bs")], 3, 1)[0].path).toBe("s");
		expect(fuseRankings([hits("abcd")], 3).map((h) => h.path)).toEqual(["a", "b", "c"]);
	});

	it("the first list's words are shown, a later one's only where there are none", () => {
		const hit = (path: string, snippet: string) => ({ path, score: 1, snippet });
		expect(fuseRankings([[hit("a", "by meaning"), hit("b", ""), hit("c", "kept")], [hit("a", "by words"), hit("b", "by words"), hit("c", "")]], 5).map((h) => h.snippet)).toEqual(["by meaning", "by words", "kept"]);
	});
});

describe("the days a question names", () => {
	const now = new Date(2026, 10, 17, 15); // Tuesday 17 November 2026, local time

	it.each<[string, string]>([
		["what did I write on 2026-10-14", "2026-10-14"],
		["October 1", "2026-10-01"],
		["October 31", "2026-10-31"],
		["January 5", "2026-01-05"],
		["5 January", "2026-01-05"],
		["1/5", "2026-01-05"],
		["September  10", "2026-09-10"],
		["Sept 10 2025", "2025-09-10"],
		["September 10,  2025", "2025-09-10"],
		["10  September", "2026-09-10"],
		["the 3rd of  October", "2026-10-03"],
		["10 September 2025", "2025-09-10"],
		["10 September, 2025", "2025-09-10"],
		["10 Sept. 2025", "2025-09-10"],
		["10 September  2025", "2025-09-10"],
		["the deadline on March 3, 2027", "2027-03-03"],
		["9/10 meeting", "2026-09-10"],
		["meeting on 10/14/25", "2025-10-14"],
		["12/5/2025", "2025-12-05"],
		["25/12/2025", "2025-12-25"],
		["what is due tomorrow", "2026-11-18"],
		["Friday's lecture", "2026-11-13"],
		["the lecture last Friday", "2026-11-13"],
		["the lecture on Tuesday", "2026-11-17"],
	])("%s", (question, day) => {
		expect(dateTerms(question, now)).toEqual([day]);
	});

	it("days to come, and the day before yesterday without yesterday", () => {
		const tuesday = new Date(2026, 10, 17, 12);
		const CASES: [string, string[]][] = [
			["what is due next Monday", ["2026-11-23"]],
			["and next Friday?", ["2026-11-20"]],
			["next Tuesday", ["2026-11-24"]],
			["last Tuesday", ["2026-11-10"]],
			["on Monday", ["2026-11-16"]],
			["the day before yesterday", ["2026-11-15"]],
			["the day after tomorrow", ["2026-11-19"]],
			["yesterday and the day before yesterday", ["2026-11-16", "2026-11-15"]],
			["next week", ["2026-11-23", "2026-11-24", "2026-11-25", "2026-11-26", "2026-11-27", "2026-11-28", "2026-11-29"]],
		];
		for (const [q, days] of CASES) expect(dateTerms(q, tuesday), q).toEqual(days);
	});

	it("the day before yesterday is among them", () => {
		expect(dateTerms("what did I do the day before yesterday", now)).toContain("2026-11-15");
	});

	it("today is part of this week, at midnight too", () => {
		expect(dateTerms("this week", new Date(2026, 10, 17))).toEqual(["2026-11-16", "2026-11-17"]);
	});

	it("a number of days back, from two to a fortnight", () => {
		for (const [question, n] of [["the last 10 days", 10], ["the  past  two  days", 2], ["the previous seven days", 7], ["the last 30 days", 14]] as const) {
			const days = dateTerms(question, now);
			expect(days, question).toHaveLength(n);
			expect(days[0], question).toBe("2026-11-17");
		}
	});

	it("fourteen at most, however many a question lists", () => {
		const all = Array.from({ length: 20 }, (_, i) => `2026-10-${String(i + 1).padStart(2, "0")}`);
		expect(dateTerms(all.join(", "), now)).toEqual(all.slice(0, 14));
	});
});

describe("passages found by words", () => {
	const setup = (sections: Record<string, string[]>) => ({ lex: indexOf(sections), chunkOf: (path: string, idx: number) => (sections[path]?.[idx] === undefined ? undefined : { heading: "", text: sections[path][idx] }) });

	it.each([
		[5, 20],
		[10, 30],
	])("%i asked for: a note with %i matching sections does not keep the other notes out", (limit, sections) => {
		const { lex, chunkOf } = setup({ "Long.md": Array.from({ length: sections }, () => "gantry gantry gantry"), "Other.md": [`gantry ${filler(20)}`] });
		expect(wordPassages(lex, "gantry", limit, 2, chunkOf).map((p) => p.path)).toEqual(["Long.md", "Long.md", "Other.md"]);
	});

	it("the passage with the question's own wording is first", () => {
		const { lex, chunkOf } = setup({ "A.md": ["brownouts repeated, repeated, brownouts of moves"], "B.md": [`repeated brownouts ${filler(8)}`], "C.md": ["none"] });
		expect(wordPassages(lex, "repeated brownouts", 1, 1, chunkOf)[0].path).toBe("B.md");
	});

	it("a section that is gone leaves its place to the next one", () => {
		const { lex, chunkOf } = setup({ "Gone.md": ["the gantry supply"], "Here.md": [`the gantry supply ${filler(9)}`] });
		expect(wordPassages(lex, "gantry supply", 5, 1, (p, i) => (p === "Gone.md" ? undefined : chunkOf(p, i))).map((p) => p.path)).toEqual(["Here.md"]);
	});

	it("the day a question names in words is looked for", () => {
		const { lex, chunkOf } = setup({ "A.md": ["2026-10-21 it rained"], "B.md": ["the belt"] });
		expect(wordPassages(lex, "October 21?", 3, 3, chunkOf, { now: new Date(2026, 10, 2) }).map((p) => p.path)).toEqual(["A.md"]);
	});
});

describe("search over whole notes: what comes first", () => {
	const order = async (notes: Record<string, string>, query: string) => (await keywordSearch(new FakeVault(notes), query, 10)).map((h) => h.path);

	it.each<[string, string, Record<string, string>]>([
		["the words as they were typed, before the same words scattered", "  Gantry SUPPLY ", { "Scattered.md": "supply gantry, supply gantry, supply gantry", "First.md": "the gantry supply" }],
		["a note named as the question, before one named with the same words", "Gantry Supply", { "Supply of the gantry.md": "gantry gantry gantry gantry", "The Gantry Supply.md": "" }],
		["a note named after the word, before one that mentions it four times", "gantry", { "Log.md": "gantry gantry gantry gantry", "GANTRY.md": "" }],
		["every word once, before one of them five times", "gantry voltage", { "One.md": "gantry gantry gantry gantry gantry", "Both.md": "voltage of the gantry" }],
		["every word twice, before one of them fifty times", "gantry voltage", { "One.md": "gantry ".repeat(50), "Both.md": "voltage of the gantry; gantry, voltage" }],
		["five mentions, before one", "gantry", { "One.md": "gantry here", "Five.md": "gantry gantry gantry gantry gantry" }],
		["a short note, before a very long one with as many mentions", "gantry", { "Long.md": `the gantry ${"and more ".repeat(1500)}`, "Short.md": "the gantry" }],
		["a note with that name and text about it, before an empty one of that name", "gantry", { "Gantry.md": "", "Gantry belt.md": "gantry, gantry, gantry, gantry, gantry" }],
		["a word in the text, before a folder of that name", "gantry", { "Gantry/x.md": "nothing", "Text.md": "the gantry" }],
	])("%s", async (_what, query, notes) => {
		expect(await order(notes, query)).toEqual(Object.keys(notes).reverse());
	});

	it("a note is found by its folder, and by the very first word of its text", async () => {
		expect(await order({ "Robotics/Plan.md": "nothing", "Other/Plan.md": "nothing" }, "robotics")).toEqual(["Robotics/Plan.md"]);
		expect(await order({ "A.md": "Gantry", "B.md": "nothing" }, "gantry")).toEqual(["A.md"]);
	});

	it("a single letter of the question does not bring every note that has it", async () => {
		expect(await order({ "Health.md": "vitamin tablets", "Cooking.md": "a crisp cucumber" }, "vitamin c")).toEqual(["Health.md"]);
	});

	it("a question of signs alone finds nothing, not every note with a line drawn in it", async () => {
		expect(await order({ "A.md": "above\n\n----\n\nbelow" }, "----")).toEqual([]);
	});

	it("words are found without the marks around them", () => {
		expect(tokenize("__bold__ --dry-run ## #tag- (x) -")).toEqual(["bold", "dry-run", "tag"]);
	});

	it("a property that holds other properties can be found by what is in it", () => {
		expect(frontmatterText({ source: { site: "example", page: 4 }, empty: null })).toBe('source: {"site":"example","page":4}\nempty: null');
	});
});

describe("the part of a note shown with a hit", () => {
	const gap = (n: number) => "Nothing of note. ".repeat(n);

	it("starts from the first word found, wherever the others are or are not", () => {
		const text = `Needle at the start. ${gap(40)}A thread in the middle. ${gap(40)}`;
		for (const terms of [["needle", "thread"], ["thread", "needle"], ["needle", "absent"], ["absent", "needle"]]) expect(makeSnippet(text, terms, 90), terms.join()).toMatch(/^Needle at the start\./);
		for (const terms of [["absent", "thread"], ["thread", "absent"]]) expect(makeSnippet(text, terms, 90), terms.join()).toContain("thread");
		expect(makeSnippet("\n\n  one\n two \n", [])).toBe("one two");
	});

	it("covers the words that stand near each other, in whatever order they were asked", () => {
		const text = `Gantry. ${gap(40)}The gantry ${"moves on ".repeat(16)}to the switch. ${gap(40)}`;
		for (const terms of [["gantry", "switch"], ["switch", "gantry"]]) {
			const snippet = snippetNear(text, terms);
			expect(snippet, terms.join()).toContain("The gantry");
			expect(snippet, terms.join()).toContain("switch");
		}
		// The first of the two is the very first word of the text.
		const start = `Gantry ${"moves on ".repeat(16)}to the switch. ${gap(40)}`;
		expect(snippetNear(start, ["gantry", "switch"])).toMatch(/^Gantry .*switch/);
	});
});

describe("a note cut into passages", () => {
	it("properties are no passage, in a note that is nothing else too", () => {
		expect(stripFrontmatter("---\ntags: x\n---")).toEqual({ frontmatter: "tags: x", body: "" });
		expect(chunkMarkdown("---\ntags: x\n---")).toEqual([]);
		expect(chunkMarkdown("---\r\ntags: x\r\n---\r\ntext").map((c) => c.text)).toEqual(["text"]);
	});

	it("what is in no passage is the properties and the headings", () => {
		expect(unchunkedText("---\nstatus: paused\n---\n# Title\n\ntext # no heading\n\n## Part\r\nmore")).toBe("status: paused\n# Title\n## Part");
		expect(unchunkedText("text\n# Title\n")).toBe("# Title");
	});

	it.each<[string, string, string[]]>([
		["a code mark in the middle of a line opens no block", "Write ``` to open one.\n\n# Next\n\ntext", ["", "Next"]],
		["an indented block of code is one, and a # in it no heading", "# Shell\n\n- run\n\n  ```sh\n  # not a heading\n  ```\n\n# Next\n\ntext", ["Shell", "Next"]],
		["code pasted into a list without its indentation is code, and the block ends where it is closed", "# Shell\n\n- run\n\n  ```sh\nnpm install\nnpm start\n  ```\n\n# Next\n\ntext", ["Shell", "Next"]],
		["a # in the middle of a line is no heading", "# Real\n\nTicket # 12 is open\n\ntext", ["Real"]],
	])("%s", (_what, note, headings) => {
		expect(chunkMarkdown(note).map((c) => c.heading)).toEqual(headings);
	});

	it("a paragraph as long as a passage may be stays as it was written", () => {
		const para = "one two.  Three\nfour";
		expect(chunkMarkdown(para, { target: para.length, max: para.length }).map((c) => c.text)).toEqual([para]);
	});

	it("sentences are without the spaces between them", () => {
		expect(splitSentences("One.  Two?!\n\n Three.  ")).toEqual(["One.", "Two?!", "Three."]);
	});

	it("long text is cut between words: none is lost, doubled or torn, and no passage is too long", () =>
		each(300, (r) => {
			const text = r
				.many(5, 80, () => "abcdefghijkl".slice(0, 1 + r.below(12)) + r.below(10) + r.pick([" ", " ", " ", "  ", "   ", "\n", "\n  ", ". ", "?!  ", ".\n"]))
				.join("");
			const [target, max] = r.pick([[40, 60], [60, 60], [20, 35]]);
			const chunks = chunkMarkdown(text, { target, max }).map((c) => c.text);
			expect(chunks.flatMap(words)).toEqual(words(text));
			for (const c of chunks) {
				expect(c.length).toBeLessThanOrEqual(max);
				expect(c).toBe(c.trim());
			}
		}));

	// The ranges the two halves of such a character come from begin and end with 𐀀 and the icons of some fonts.
	it.each(["😀", "𐀀", "\u{10fc00}"])("a long run of %s is cut between two of them, wherever it begins", (sign) => {
		for (const before of ["", "a"]) {
			const text = before + sign.repeat(90);
			const chunks = chunkMarkdown(text, { target: 50, max: 50 }).map((c) => c.text);
			expect(chunks.join("")).toBe(text);
			for (const c of chunks) {
				expect(c.length).toBeLessThanOrEqual(50);
				expect(() => encodeURIComponent(c)).not.toThrow();
			}
		}
	});

	it("a heading row is no passage of its own, though the first row under it is longer than a passage", () => {
		const head = "| Part | Note |\n|---|---|";
		const chunks = chunkMarkdown(`${head}\n| P-1 | ${filler(40)} |\n| P-2 | short |`, { target: 100, max: 160 }).map((c) => c.text);
		expect(chunks).not.toContain(head);
		expect(chunks[0]).toContain("P-1");
	});

	it("a long table is cut between rows, each part under its own heading row, and text after it is no part of it", () =>
		each(400, (r) => {
			const cell = (most: number) => "x".repeat(1 + r.below(most));
			const lines: string[] = [];
			const text = () => {
				for (let i = r.below(8); i > 0; i--) lines.push(`text ${lines.length} ${cell(40)}`);
			};
			const rowsOf = new Map<string, string[]>();
			text();
			for (let t = 1 + r.below(3); t > 0; t--) {
				const outer = r.chance(3) ? "" : "|";
				const head = `${outer} head ${lines.length} | ${cell(30)} ${outer}`.trim();
				const rows = r.many(0, 9, () => `${outer} row ${lines.length} ${cell(30)} | ${r.below(1e6)} ${outer}`.trim());
				rowsOf.set(head, rows);
				lines.push(head, `${outer}${"-".repeat(3 + r.below(25))}|:--:${outer}`, ...rows);
				// A line of text ends the table: without one the next heading row would be a row of this one.
				lines.push(`text ${lines.length}`);
				text();
			}
			if (r.chance(2)) lines.splice(lines.findLastIndex((l) => l.includes("|")) + 1);
			const para = lines.join("\n");
			const chunks = chunkMarkdown(para, { target: 100, max: 160 }).map((c) => c.text);
			const seen: string[] = [];
			for (const c of chunks) {
				expect(c.length).toBeLessThanOrEqual(160);
				const got = c.split("\n");
				let head = "";
				got.forEach((line, i) => {
					expect(lines).toContain(line);
					if (rowsOf.has(line)) {
						head = line;
						// Never a heading row without a row of its own.
						if (rowsOf.get(line)!.length) expect(rowsOf.get(line)).toContain(got[i + 2]);
					} else if (line.includes("row")) expect(rowsOf.get(head)).toContain(line);
					if (/^(\| )?row|^text/.test(line)) seen.push(line);
				});
			}
			expect(seen).toEqual(lines.filter((l) => /^(\| )?row|^text/.test(l)));
		}));
});

describe("notes attached to a question", () => {
	const text = (message: string) => message.slice(message.indexOf("--- Attached note"));

	it("a note that fits is whole and not called cut; a long one is cut at the limit and says so", async () => {
		const vault = new FakeVault({ "Short.md": "x".repeat(300), "Long.md": "y".repeat(5000) });
		expect(text((await attachMentions("[[Short]]", vault, 300)).message)).toBe(`--- Attached note: Short.md ---\n${"x".repeat(300)}`);
		const { message } = await attachMentions("[[Long]]", vault, 1000);
		expect(/y{2,}/.exec(message)?.[0]).toHaveLength(1000);
		expect(message).toContain("[… truncated");
	});

	it("a passage of a linked note comes along only where the attached notes leave room for it", async () => {
		const vault = new FakeVault({ "A.md": `See [[B]]. ${"x".repeat(250)}`, "B.md": "The voltage is 24." });
		expect((await attachMentions("[[A]] what voltage?", vault, 5000)).message).toContain("The voltage is 24.");
		const tight = await attachMentions("[[A]] what voltage?", vault, 500);
		expect(tight.attached).toEqual(["A.md"]);
		expect(tight.message).not.toContain("The voltage is 24.");
	});
});

describe("what a linked note adds to an attached one", () => {
	const linked = async (question: string, notes: Record<string, string>, attached = ["A.md"]) => (await linkedPassages(question, attached, new FakeVault(notes), 2400)).map((p) => `${p.path}: ${p.text}`);

	it.each<[string, string, Record<string, string>, string[]]>([
		["a word of three letters is enough", "what is the RPM", { "A.md": "[[B]]", "B.md": "RPM: 900" }, ["B.md: RPM: 900"]],
		["one of two letters is not", "is it ok", { "A.md": "[[B]]", "B.md": "all ok here" }, []],
		["nothing when the attached note has the words itself", "what voltage", { "A.md": "voltage 24, see [[B]]", "B.md": "another voltage" }, []],
		["the passage with more of the missing words comes first", "which bearing size fits the wooden gantry frame", { "A.md": "The wooden gantry frame fits. [[B]] [[C]]", "B.md": "a bearing for the wooden gantry frame that fits", "C.md": "bearing size 608" }, ["C.md: bearing size 608", "B.md: a bearing for the wooden gantry frame that fits"]],
		["of two with as many, the one about the same thing", "which bearing for the gantry", { "A.md": "The gantry: [[B]] [[C]]", "B.md": "a bearing of a bicycle", "C.md": "a bearing of the gantry" }, ["C.md: a bearing of the gantry", "B.md: a bearing of a bicycle"]],
		["three at most", "which bearing", { "A.md": "[[B]] [[C]] [[D]] [[E]]", "B.md": "bearing 1", "C.md": "bearing 2", "D.md": "bearing 3", "E.md": "bearing 4" }, ["B.md: bearing 1", "C.md: bearing 2", "D.md: bearing 3"]],
	])("%s", async (_what, question, notes, expected) => {
		expect(await linked(question, notes)).toEqual(expected);
	});

	it("an index note with a hundred links does not have them all read", async () => {
		const vault = new FakeVault({ "A.md": Array.from({ length: 100 }, (_, i) => `[[N${i}]]`).join(" "), ...numbered(100, (i) => [`N${i}.md`, "nothing of it"]) });
		const read = vi.spyOn(vault, "read");
		await linkedPassages("which bearing", ["A.md"], vault, 2400);
		expect(read.mock.calls.length).toBeLessThan(50);
	});

	it("a note that two attached notes link to is read once", async () => {
		expect(await linked("which bearing", { "A.md": "[[C]] [[B]]", "B.md": "[[C]] [[A]]", "C.md": "bearing 608" }, ["A.md", "B.md"])).toEqual(["C.md: bearing 608"]);
	});
});

describe("picking a note or a command", () => {
	const note = (path: string, mtime: number): NoteInfo => ({ path, basename: path.split("/").pop()!.replace(/\.md$/, ""), folder: "", mtime, ctime: mtime, size: 1 });

	it("the note of exactly that name is first, then names that begin with it, words of a name, parts of a word, and folders; what does not fit is left out", () => {
		// The worst fits were changed last.
		const notes = [note("Unrelated.md", 99), note("Planning/Costs.md", 9), note("Airplanes.md", 8), note("road-plan-b.md", 3), note("old_plan x.md", 4), note("My Planner x.md", 5), note("Plans 2026.md", 2), note("Plan.md", 1)];
		expect(matchNotes(" PLAN ", notes).map((n) => n.path)).toEqual(["Plan.md", "Plans 2026.md", "My Planner x.md", "old_plan x.md", "road-plan-b.md", "Airplanes.md", "Planning/Costs.md"]);
	});

	it("of equal fits the one changed last is first, eight are shown, or as many as asked for", () => {
		const notes = [3, 9, 1, 7, 5, 2, 8, 4, 6, 10].map((t) => note(`Plan ${t}.md`, t));
		for (const q of ["plan", ""]) expect(matchNotes(q, notes).map((n) => n.mtime), q).toEqual([10, 9, 8, 7, 6, 5, 4, 3]);
		expect(matchNotes("plan", notes, 2).map((n) => n.mtime)).toEqual([10, 9]);
	});

	it("spaces around a command do not hide it", () => {
		expect(matchCommands(" /un ").map((c) => c.id)).toEqual(["undo", "undo-all"]);
		expect(parseSlash("  /undo ")?.id).toBe("undo");
	});

	it("a word with two letters wrong is not taken for a command of four; one that could be either names both", () => {
		for (const word of ["fnxd", "fxid"]) expect(nearestCommands(word), word).toEqual([]);
		expect(nearestCommands("undo-").map((c) => c.id).sort()).toEqual(["undo", "undo-all"]);
	});
});
