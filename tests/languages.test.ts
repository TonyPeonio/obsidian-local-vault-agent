import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { REJECTION_QUESTION, looksLikeVaultQuestion, withRejectionQuestion } from "../src/agent";
import { chunkMarkdown } from "../src/chunker";
import { foundBlock } from "../src/found";
import { linkedPassages } from "../src/mentions";
import { LexicalIndex, absentFrom, tellingWords } from "../src/retrieval";
import { keywordSearch, queryTerms, tokenize } from "../src/search";
import { ALL_TOOLS } from "../src/tools";
import type { Passage, ToolContext } from "../src/types";
import { WordIndex } from "../src/word-index";
import { FakeVault } from "./fakes";

/**
 * Languages that write no spaces between words (Chinese, Japanese, Thai) or hang endings on them
 * (Korean), and questions that end in another sign than "?". The last part shows that nothing of
 * this changes what is found in English and German.
 */

beforeAll(() => {
	(globalThis as unknown as { window: unknown }).window ??= globalThis;
});

const NOTES: Record<string, string> = {
	"项目/机器人.md": "# 机器人\n\n## 决定\n\n三月停电以后，把电源换成了锂电池。\n\n## 零件\n\n皮带是六毫米宽的。",
	"项目/温室.md": "# 温室\n\n## 浇水\n\n从3月5日起，水泵每天早上运行十分钟。",
	"計画/ロボット.md": "# ロボット\n\n電源をリチウムイオンバッテリーに交換した。黒猫が線をかじったから。",
	"計画/庭.md": "# 庭\n\nトマトは霜のあとに植える。5月3日に水をやった。",
	"프로젝트/로봇.md": "# 로봇\n\n정전 때문에 전원을 리튬 배터리로 바꿨다.",
	"โครงการ/หุ่นยนต์.md": "# หุ่นยนต์\n\nเราเปลี่ยนแบตเตอรี่ลิเธียมเมื่อเดือนมีนาคม",
	"Projekte/Netzteil.md": "# Netzteil\n\nDas Netzteil liefert jetzt 24 V.",
};

describe("words where no spaces are written", () => {
	it("are the pairs of signs that stand together; a sign alone stays, and a number keeps the sign behind it", () => {
		expect(tokenize("把电源换成了锂电池。")).toEqual(["把电", "电源", "源换", "换成", "成了", "了锂", "锂电", "电池"]);
		expect(tokenize("猫。犬")).toEqual(["猫", "犬"]);
		expect(tokenize("3月5日、第3回、2024年")).toEqual(["3月", "5日", "第", "3回", "2024", "2024年"]);
		expect(tokenize("リチウム ﾊﾞｯﾃﾘ 〆切")).toEqual(["リチ", "チウ", "ウム", "ﾊﾞ", "ﾞｯ", "ｯﾃ", "ﾃﾘ", "〆切"]);
		expect(tokenize("배터리로")).toEqual(["배터", "터리", "리로"]);
		// The marks of Thai stay with their letter.
		expect(tokenize("แบตเตอรี่")).toEqual(["แบ", "บต", "ตเ", "เต", "ตอ", "อรี่"]);
		// A sign beyond the first 65,536 characters is one sign.
		expect(tokenize("𠮷野家")).toEqual(["𠮷野", "野家"]);
	});

	it("leave the words of other languages beside them whole", () => {
		expect(tokenize("用ESP32控制 hall-sensor传感器 #项目/电源-2024")).toEqual(["用", "esp32", "控制", "hall-sensor", "传感", "感器", "项目", "电源", "2024"]);
		// A number that is part of a name does not take the sign behind it.
		expect(tokenize("ESP32芯片")).toEqual(["esp32", "芯片"]);
	});

	it("are made of a long note without looking at any of it twice", () => {
		const long = "电".repeat(200_000);
		expect(tokenize(long)).toHaveLength(199_999);
		expect(tokenize("1".repeat(200_000) + "电").at(-1)).toHaveLength(200_001);
	});
});

describe("marks that belong to a letter", () => {
	it("stay in the word: the vowels of Hindi, Tamil and Bengali", () => {
		expect(tokenize("नई बैटरी, 24 वोल्ट।")).toEqual(["नई", "बैटरी", "24", "वोल्ट"]);
		expect(tokenize("புதிய மின்கலம்")).toEqual(["புதிய", "மின்கலம்"]);
	});

	it("an accent written behind its letter is the letter people type, in the note, its name and the question", async () => {
		const apart = (text: string) => text.normalize("NFD");
		expect(apart("Mühlplatz")).not.toBe("Mühlplatz");
		expect(tokenize(apart("Café am Mühlplatz"))).toEqual(tokenize("Café am Mühlplatz"));
		// The names macOS gives to files take Korean syllables apart as well.
		expect(tokenize(apart("배터리"))).toEqual(tokenize("배터리"));
		const vault = new FakeVault({ "A.md": apart("Treffen am Mühlplatz um neun."), "B.md": "Nichts davon." });
		for (const query of ["Mühlplatz", apart("Mühlplatz")]) {
			const [hit, ...others] = await keywordSearch(vault, query, 5);
			expect([hit.path, others.length, hit.snippet]).toEqual(["A.md", 0, "Treffen am Mühlplatz um neun."]);
		}
	});

	it("are no words when they only colour an emoji or frame a digit", () => {
		expect(tokenize("\u2705\ufe0fErledigt \u2764\ufe0f 1\ufe0f\u20e3 #\ufe0f\u20e3")).toEqual(["erledigt"]);
	});
});

describe("/find without spaces between the words", () => {
	const words = () => new WordIndex(new FakeVault(NOTES), { shouldIndex: () => true });
	const found = async (query: string) => (await words().search(query, 10)).map((p) => p.path);

	it.each([
		["锂电池", "项目/机器人.md"],
		["电源", "项目/机器人.md"],
		["リチウム", "計画/ロボット.md"],
		["電源", "計画/ロボット.md"],
		["배터리", "프로젝트/로봇.md"],
		["배터리를", "프로젝트/로봇.md"],
		["แบตเตอรี่", "โครงการ/หุ่นยนต์.md"],
		["Netzteil", "Projekte/Netzteil.md"],
	])("%s finds its note first", async (query, path) => {
		expect((await found(query))[0]).toBe(path);
	});

	it("a whole question finds the section it is about, with the words of it on the card", async () => {
		const passages = await words().search("我为什么把电源换成了锂电池？", 3);
		expect(passages[0]).toMatchObject({ path: "项目/机器人.md", heading: "决定", by: "words" });
		expect(foundBlock(passages, "我为什么把电源换成了锂电池？")?.cards[0].snippet).toContain("电源换成了锂电池");
	});

	it("a sign alone is found within words, and a date is not every date", async () => {
		expect(await found("猫")).toEqual(["計画/ロボット.md"]);
		expect(await found("5月3日")).toEqual(["計画/庭.md"]);
		expect(await found("3月5日")).toEqual(["项目/温室.md"]);
		expect(await found("犬")).toEqual([]);
	});

	it("the words as they were asked come before the same signs elsewhere", async () => {
		const vault = new FakeVault({ "甲.md": "东京的旅行，后来又去京都。东京都", "乙.md": "东京 京都 东京 京都", "丙.md": "别的" });
		expect((await new WordIndex(vault, { shouldIndex: () => true }).search("东京都", 5))[0].path).toBe("甲.md");
	});

	it("the search over whole notes finds them as well", async () => {
		const vault = new FakeVault(NOTES);
		for (const [query, path] of [["我为什么把电源换成了锂电池？", "项目/机器人.md"], ["バッテリーを交換した理由は何ですか？", "計画/ロボット.md"], ["배터리를 왜 바꿨지?", "프로젝트/로봇.md"], ["猫", "計画/ロボット.md"]]) {
			expect((await keywordSearch(vault, query, 3))[0]?.path, query).toBe(path);
		}
	});
});

describe("'no note contains this word' in every language", () => {
	const lex = new LexicalIndex();
	for (const [path, text] of Object.entries(NOTES)) lex.setFile(path, chunkMarkdown(text).map((c) => ({ heading: c.crumb, text: c.text })), path);
	lex.setFile("مشاريع/روبوت.md", [{ heading: "", text: "بطارية ليثيوم جديدة" }]);
	lex.setFile("Mixed.md", [{ heading: "", text: "使用Arduino控制电源" }]);

	it("is never said of one whose beginning or end nobody can tell", () => {
		// The last ones are in no note at all; that they are not is not told either.
		for (const q of ["我为什么把电源换成了锂电池?", "バッテリーを交換した理由は何ですか?", "배터리를 왜 바꿨지?", "배터리에서는 무엇을?", "ทำไมเปลี่ยนแบตเตอรี่?", "لماذا غيرت البطارية؟", "巧克力蛋糕食谱在哪里？", "𠮷野家𠮷野家?"]) {
			expect(lex.absentWords(q), q).toEqual([]);
			expect(absentFrom(queryTerms(q), "nothing of it"), q).toEqual([]);
		}
	});

	it("is still said of a word written with spaces, also beside signs, and not when it stands between them", () => {
		expect(lex.absentWords("Where are the wheels of the Netzteil?")).toEqual(["wheels"]);
		expect(lex.absentWords("哪个note说了wheels？")).toEqual(["wheels"]);
		expect(lex.absentWords("Which note says Arduino?")).toEqual([]);
	});

	it("reaches the model only when it is true", async () => {
		const tool = ALL_TOOLS.find((x) => x.name === "search_passages")!;
		const q = "我为什么把电源换成了锂电池?";
		const passage: Passage = { path: "项目/机器人.md", heading: "决定", text: "把电源换成了锂电池。", score: 0.8 };
		const ctx: ToolContext = { vault: new FakeVault(NOTES), search: async () => [], searchPassages: async () => [passage], absentWords: (x) => lex.absentWords(x), approve: async () => "approve", maxResultChars: 12_000 };
		expect(await tool.execute({ query: q }, ctx)).not.toContain("No note in the vault contains");
	});
});

describe("a question by the sign it ends in", () => {
	it("is one in every script", () => {
		for (const q of ["我为什么把电源换成了锂电池？", "电源是什么？", "電源を交換した理由は何ですか？", "배터리를 왜 바꿨어?", "لماذا غيرت البطارية في الروبوت؟", "Γιατί άλλαξα το τροφοδοτικό;", "ባትሪውን ለምን ቀየርኩ፧"]) {
			expect(looksLikeVaultQuestion(q), q).toBe(true);
			expect(looksLikeVaultQuestion(q, false), q).toBe(true);
		}
	});

	it("is none when it is a mere 'why?', leans on the conversation, or ends in another way", () => {
		for (const q of ["为什么？", "真的吗？", "그래서?", "如何", "电源换成了锂电池。", "Tidy the table;", "نعم؟"]) expect(looksLikeVaultQuestion(q), q).toBe(false);
		for (const q of ["那是什么时候决定的？", "それはいつ決めましたか？", "그건 언제 정했어?", "متى قررت ذلك بالضبط؟"]) {
			expect(looksLikeVaultQuestion(q, false), q).toBe(false);
			expect(looksLikeVaultQuestion(q, true), q).toBe(true);
		}
	});

	it("needs no second question after a change was turned down", () => {
		for (const answer of ["没有应用这个更改。你想怎么做？", "لم يتم تطبيق التغيير. ماذا تريد؟", "Not applied. What now? \n"]) expect(withRejectionQuestion(answer)).toBe(answer);
		expect(withRejectionQuestion("没有应用。")).toBe(`没有应用。\n\n${REJECTION_QUESTION}`);
	});
});

describe("what else counts words", () => {
	it("a note's closest notes share more than one word, and it is written as in the note", async () => {
		const vault = new FakeVault({
			"甲.md": "机器人的电源换成了锂电池，因为停电。",
			"乙.md": "温室的备用电源也用锂电池，停电时水泵不停。",
			"丙.md": "手机的锂电池老化了。",
			"丁.md": "昨天做了巧克力蛋糕，很好吃。",
			"ひらがな.md": "これはとてもよいのでまたたべたいとおもいました。",
			"かな.md": "それはとてもわるいのでもうたべたくないとおもいました。",
		});
		const index = new WordIndex(vault, { shouldIndex: () => true });
		const near = await index.near("甲.md", 5);
		// "锂电池" alone, which makes two pairs, is one word in common: a coincidence.
		expect(near?.map((n) => n.path)).toEqual(["乙.md"]);
		expect(near?.[0].shared).toContain("锂电池");
		// Endings and small words are no subject.
		expect(await index.near("ひらがな.md", 5)).toEqual([]);
	});

	it("a note linked from an attached one adds the passage with the words asked for, not one with two signs of them", async () => {
		const vault = new FakeVault({
			"机器人.md": "# 机器人\n\n见 [[零件]] 和 [[日记]]。",
			"零件.md": "# 零件\n\n电源电压是二十四伏。\n",
			"日记.md": "# 日记\n\n今天没有多少时间。\n",
		});
		const got = await linkedPassages("电源电压是多少？", ["机器人.md"], vault, 2400);
		expect(got.map((p) => p.path)).toEqual(["零件.md"]);
	});

	it("the row of a table the question is about is written out", async () => {
		const tool = ALL_TOOLS.find((x) => x.name === "search_passages")!;
		const names = ["温室", "机器人", "书架", "自行车", "台灯", "水泵", "相机", "帐篷", "钢琴", "冰箱", "锅炉", "雨伞"];
		const text = `| 项目 | 预算 |\n| --- | --- |\n${names.map((n, i) => `| ${n}改造 | ${100 + i} |`).join("\n")}`;
		const passage: Passage = { path: "预算.md", heading: "", text, score: 0.8 };
		const ctx: ToolContext = { vault: new FakeVault({}), search: async () => [], searchPassages: async () => [passage], approve: async () => "approve", maxResultChars: 12_000 };
		expect(await tool.execute({ query: "自行车要花多少钱？" }, ctx)).toMatch(/自行车改造.*103/s);
	});

	it("the nightly job, which takes signs one by one, is given whole words as before", () => {
		expect(tellingWords("The gantry e-mail of แบตเตอรี่")).toEqual(["gantry", "e-mail", "mail", "แบตเตอร"]);
	});
});

/** `tokenize` as it was before it knew languages without spaces (0.17.1). */
function tokenizeBefore(text: string): string[] {
	return text
		.toLowerCase()
		.split(/[^\p{L}\p{N}_#-]+/u)
		.map((t) => t.replace(/^[-_#]+/, "").replace(/[-_#]+$/, ""))
		.filter((t) => t.length > 1);
}

/** Notes in German, beside those of the test vault, which are in English. */
const GERMAN: Record<string, string> = {
	"Wien.md": "Der Zug nach Wien ist immer voll und der Kaffee ist teuer.",
	"Graz.md": "Der Bus nach Graz ist immer leer und der Tee ist billig.",
	"Kaffee.md": "Der Kaffee aus Wien ist immer stark und die Tasse ist klein.",
	"Projekte/Netzteil.md": "---\nstatus: läuft\n---\n# Netzteil\n\n## Entscheidung\n\nDas Netzteil für den Schachroboter liefert jetzt 24 V – wegen der Spannungseinbrüche im März. Größe: 120×60 mm.\n\n## Teile\n\nZahnriemen GT2, Übergangsstück, Käfigläufer… und ein „Notaus“.",
	"Straße.md": "Die Straße über den Paß; „Früh übt sich“, sagt Jörg. E-Mail-Adresse: x@example.org #reise/österreich",
};

/** What the search of 0.17.1 returned for these notes, recorded with its own code. */
const BEFORE = JSON.parse(readFileSync(resolve(__dirname, "languages-before.json"), "utf8")) as Record<string, { words: [string, number][]; notes: [string, number][]; absent: string[] }>;

describe("what is found in English and German", () => {
	const notes: Record<string, string> = { ...GERMAN };
	const root = resolve(__dirname, "..", "test-vault");
	const walk = (dir: string) => {
		for (const name of readdirSync(dir).sort()) {
			const path = join(dir, name);
			if (statSync(path).isDirectory()) walk(path);
			else if (name.endsWith(".md")) notes[relative(root, path).replace(/\\/g, "/")] = readFileSync(path, "utf8").replace(/\r\n/g, "\n");
		}
	};
	walk(root);

	it("has the same words as before, in every note", () => {
		expect(Object.keys(notes).length).toBeGreaterThan(12);
		for (const [path, text] of Object.entries(notes)) expect(tokenize(text), path).toEqual(tokenizeBefore(text));
		for (const text of ["Ω and é, ñ, ø, Đ; привет, мир", "“curly” – dash… 𝒳 😀 ½ №5", "שלום עולם", "e-mail_x#y --a-- #b# 3.5V 2024-10-01"]) expect(tokenize(text), text).toEqual(tokenizeBefore(text));
	});

	it("is the same as before: the same passages and notes, in the same order, with the same scores", async () => {
		expect(Object.keys(BEFORE).length).toBeGreaterThan(20);
		const round = (n: number) => Number(n.toFixed(6));
		const vault = new FakeVault(notes);
		const index = new WordIndex(vault, { shouldIndex: () => true, now: () => new Date(2026, 1, 4) });
		const lex = new LexicalIndex();
		for (const [path, text] of Object.entries(notes)) lex.setFile(path, chunkMarkdown(text).map((c) => ({ heading: c.crumb, text: c.text })), path.split("/").pop()!.replace(/\.md$/, ""));
		for (const [query, was] of Object.entries(BEFORE)) {
			expect((await index.search(query, 8)).map((p) => [`${p.path}#${p.crumb}`, round(p.score)]), query).toEqual(was.words);
			expect((await keywordSearch(vault, query, 8)).map((h) => [h.path, round(h.score)]), query).toEqual(was.notes);
			expect(lex.absentWords(query), query).toEqual(was.absent);
		}
	});
});
