import { describe, expect, it } from "vitest";
import { OverlayVault, PendingQueue, dailyNotes, dailyNotesBefore, ensureSources, movedNowhere, planPending, reviewOrder, type PendingChange } from "../src/scheduler";
import { FakeVault } from "./fakes";
import { each, type Random } from "./random";

/**
 * What a small model makes of an inbox at night, and what of it is proposed in the morning. Two things must hold:
 * an item no topic note got stays in its daily note, however much it is like one that a topic note did get; and one
 * that did arrive, in the words small models use, does not come back, or it would be moved again every night.
 * Every case here was wrong once. When a rule in \`withoutTrace\` is changed, both lists have to stay green.
 */

const [FOUR, FIVE, TOPIC, MOVED] = ["Daily/2027-01-04.md", "Daily/2027-01-05.md", "Topics/Haus.md", "- Moved to [[Topics/Haus]]\n"];
/** The nightly prompt asks for this at the end of each topic note. */
const SOURCES = "\n## Sources\n\n- [[Daily/2027-01-05]]\n";
const isDaily = dailyNotes("Daily", "Topics");

/** What of the inbox stands in the proposed daily note again, after a run that wrote `topic` below what the topic note `had`. */
async function back(inbox: string, topic: string, had = "# Haus\n\n", others: Record<string, string> = {}): Promise<string> {
	const run = new OverlayVault(new FakeVault({ [FIVE]: `## Capture\n\n${inbox}`, [TOPIC]: had, ...others }));
	await run.modify(TOPIC, had + topic);
	await run.modify(FIVE, `## Capture\n\n${MOVED}`);
	const change = (await run.proposals(isDaily)).find((c) => c.path === FIVE);
	return change ? change.after.replace(`## Capture\n\n${MOVED}`, "") : `(all) ${inbox}`;
}

describe("the same task done on two days", () => {
	it("is there twice, and one of them alone is not both", async () => {
		const [one, two] = ["- [x] Blumen gießen ✅ 2027-01-04\n", "- [x] Blumen gießen ✅ 2027-01-05\n"];
		expect(await back(one + two, one)).toBe(two);
		expect(await back(one + two, two)).toBe(one);
		expect(await back(one + two, one + two)).toBe("");
		// One that is there once may lose its day, but not one that is no task: there the day is what it says.
		expect(await back(one, "- [x] Blumen gießen\n")).toBe("");
		expect(await back("- Kita zu ❌ 2027-03-05\n", "- Kita zu\n")).toBe("- Kita zu ❌ 2027-03-05\n");
	});
});

describe("two lines that differ only in the day they begin with", () => {
	it("are two items, though a number and a point are mostly the sign of a list", async () => {
		const [five, six] = ["5. Januar Zahnarzt\n", "6. Januar Zahnarzt\n"];
		expect(await back(five + six, `- ${five}`)).toContain(six);
		expect(await back(five + six, `- ${five}- ${six}`)).toBe("");
	});
});

describe("an item that no topic note got stays in the daily note", () => {
	it.each([
		["read chapter 4", "read chapter 5"],
		["Pumpe 2 ölen", "Pumpe 1 ölen"],
		["standup 9:30", "standup 9:00"],
		["Übungsblatt A abgeben", "Übungsblatt B abgeben"],
		["Aufgabe a) rechnen", "Aufgabe b) rechnen"],
		["Vitamin C kaufen", "Vitamin D kaufen"],
		["learn C++", "learn C#"],
		["book the flight to Rome", "book the flight from Rome"],
		["say yes to Dietz", "say no to Dietz"],
		["call Mario", "call Maria"],
		["call Maria", "call Mario"],
		["Daniel zum Essen einladen", "Daniela zum Essen einladen"],
		["Daniela zum Essen einladen", "Daniel zum Essen einladen"],
		["Paul wegen der Reise anrufen", "Paula wegen der Reise anrufen"],
		["Andrea schreiben", "Andreas schreiben"],
		["позвонить Павлу", "позвонить Павле"],
		["buy paintbrushes", "buy paint"],
		["Wasser kaufen", "Wasserkocher kaufen"],
		["Tulpen im Garten gießen", "Rosen im Garten gießen"],
		["fix the kitchen tap", "fix the kitchen sink"],
		["牛乳を買う", "牛肉を買う"],
		["田中さんに電話する", "山田さんに電話する"],
		["给妈妈打电话", "给爸爸打电话"],
		["第三章を読む", "第四章を読む"],
		["엄마에게 전화하기", "아빠에게 전화하기"],
	])("%j is there, %j is not", async (there, forgotten) => {
		const [is, lost, other] = [`- ${there}\n`, `- ${forgotten}\n`, "- Heizung prüfen\n"];
		expect(await back(is + lost + other, is + other + SOURCES)).toBe(lost);
		expect(await back(lost + is + other, other + is + SOURCES)).toBe(lost);
		// With both there nothing comes back.
		expect(await back(is + lost + other, is + other + lost + SOURCES)).toBe("");
	});

	it("an item of small words alone, and one that shares a few with a line written for another", async () => {
		expect(await back("- call Anna\n- what if not?\n- 7\n", `- call Anna\n${SOURCES}`)).toBe("- what if not?\n- 7\n");
		// (One of the two words that tell Anna Berger's from Bernd Fuchs's stands in another line.)
		const [anna, bernd] = ["Anna Berger", "Bernd Fuchs"].map((who) => `- email ${who} about the trip to the lake next summer\n`);
		expect(await back(`${anna}${bernd}- call the plumber Berger\n`, `${bernd}- call the plumber Berger\n${SOURCES}`)).toBe(anna);
		expect(await back("- order a filter for the kitchen hood\n- clean the kitchen hood\n", `- filter for the kitchen hood from Dietz\n${SOURCES}`)).toBe("- clean the kitchen hood\n");
	});

	it.each([
		["Oma 1.000 € zurückzahlen", "- Oma 200 € zurückzahlen\n- Garage aufräumen\n", "1. Oma 200 € zurückzahlen\n2. Garage aufräumen\n"],
		["pay 1.250 € to Anna", "- pay 250 € to Anna\n- buy 1 lamp\n", "- pay 250 € to Anna\n- buy 1 lamp\n"],
		["lend Tom 1,250 €", "- lend Tom 250 €\n- mow\n", "1. lend Tom 250 €\n2. mow\n"],
		["Kaution 1.000 € an Fuchs überweisen", "- Heizung prüfen\n", "- Kaution 1 € an Fuchs überweisen\n- Heizung prüfen\n"],
		["donate 5,000 $ to the shelter", "- mow\n", "- donate 5 $ to the shelter\n- mow\n"],
		["read chapter 1", "- read chapter 7\n- mow\n", "1. read chapter 7\n2. mow\n"],
	])("%j: an amount is not there because a smaller one is, or the number of a list", async (forgotten, others, topic) => {
		expect(await back(`- ${forgotten}\n${others}`, topic)).toBe(`- ${forgotten}\n`);
	});

	it.each([
		["周二给爸爸打电话，买牛奶", "周一给妈妈打电话，买牛奶和面包，还书给美拉", "- 周一给妈妈打电话\n- 买牛奶和面包\n- 还书给美拉\n"],
		["火曜に山田さんに電話、資料を送る", "月曜に田中さんに電話、会議の資料を送る、牛乳を買う", "- 月曜に田中さんに電話\n- 会議の資料を送る\n- 牛乳を買う\n"],
	])("%j is not found in the lines another item was split into", async (forgotten, other, topic) => {
		expect(await back(`- ${other}\n- ${forgotten}\n`, topic)).toBe(`- ${forgotten}\n`);
	});

	it("a day that an item names is a number of it, though a daily note has that name", async () => {
		expect(await back("- write up the meeting of 2027-01-04\n- write up the meeting of 2027-01-05\n- order filters\n", "- write up the meeting of 2027-01-05\n- order filters\n")).toBe("- write up the meeting of 2027-01-04\n");
		expect(await back("- pay the invoice of 2027-01-05\n- order filters\n", "- pay the invoice\n- order filters\n")).toBe("- pay the invoice of 2027-01-05\n");
		for (const there of ["2027-01-05", "05.01.2027", "(due 2027-01-05)"]) expect(await back("- pay the invoice of 2027-01-05\n- order filters\n", `- pay the invoice of ${there}\n- order filters\n`), there).toBe("");
	});

	it("a task that was done before is to be done again", async () => {
		const had = "# Haus\n\n## Done\n\n- [x] water the plants\n\n## Open\n\n";
		expect(await back("- [ ] water the plants\n- order filters\n", "- order filters\n", had)).toBe("- [ ] water the plants\n");
		expect(await back("- [ ] water the plants\n- order filters\n", "- [ ] water the plants\n- order filters\n", had)).toBe("");
		// Done today as well: a line like the old one is all there can be of it.
		expect(await back("- [x] water the plants\n- order filters\n", "- [x] water the plants\n- order filters\n", had)).toBe("");
		// One that is open there is the same one.
		expect(await back("- [ ] water the plants\n- order filters\n", "- order filters\n", "# Haus\n\n- [ ] water the plants\n")).toBe("");
	});

	it("half of what tells an item from its neighbour is not enough", async () => {
		expect(await back("- remind Clara Voss about the rent for March\n- remind Peter Lang about the rent for March\n", "- remind Peter Lang about the rent for March, Clara knows\n")).toBe("- remind Clara Voss about the rent for March\n");
	});

	it("a site is not found in another item's address, though the model changed that", async () => {
		expect(await back("- check booking.com\n- hotel in Rome: https://booking.com/rome/123?utm=x\n", "- hotel in Rome: https://booking.com/rome/123\n")).toContain("- check booking.com\n");
		expect(await back("- set up the github.com account\n- account settings: http://github.com/settings\n", "- account settings: https://github.com/settings\n")).toContain("- set up the github.com account\n");
	});

	it("a table that stays in the daily note is one still", async () => {
		const table = "| Who | When |\n| --- | --- |\n| Anna | Monday |\n| Bernd | Friday |\n";
		expect(await back(`${table}\n- order filters\n`, "- order filters\n")).toBe(`\n${table}`);
	});

	it.each([
		["remind Clara about the rent", ["email the landlord about the rent", "email Clara about the garden fence"], "- Email the landlord about the rent and Clara about the garden fence\n"],
		["email Clara about the trip to the lake", ["email Bernd about the kitchen tap", "meet Paul about the trip to the lake"], "- Email Bernd about the kitchen tap and meet Paul about the trip to the lake\n"],
		["order a new hose for the pump", ["the pump leaks at the second joint", "order a new motor from Dietz"], "The pump leaks at the second joint, and a new motor has to be ordered from Dietz.\n"],
		["Oma wegen Sonntag anrufen", ["Bäcker wegen der Torte anrufen", "Oma die Fotos schicken, Sonntag ist Taufe"], "- Bäcker wegen der Torte anrufen und Oma die Fotos schicken (Sonntag ist Taufe)\n"],
	])("%j, when a line was made of two others that have its words between them", async (forgotten, others, topic) => {
		expect(await back(`- ${forgotten}\n${others.map((o) => `- ${o}\n`).join("")}`, topic + SOURCES)).toBe(`- ${forgotten}\n`);
	});

	it.each([
		["call Maria", "call Mario"],
		["buy paintbrushes", "buy paint"],
		["Paula schreiben", "Paul schreiben"],
	])("the topic note had %j, which the inbox has not: %j is not there", async (had, forgotten) => {
		expect(await back(`- ${forgotten}\n- Heizung prüfen\n`, "- Heizung prüfen\n", `# Haus\n\n- ${had}\n`)).toBe(`- ${forgotten}\n`);
	});

	it("a link to another day, by itself: the days a note came from are no trace of it, the same link is", async () => {
		expect(await back("- [[Daily/2027-01-04]]\n- clean the garage\n", `- clean the garage\n${SOURCES}`)).toBe("- [[Daily/2027-01-04]]\n");
		expect(await back("- [[Daily/2027-01-04]]\n- clean the garage\n", `- clean the garage\n${SOURCES}- [[Daily/2027-01-04]]\n`)).toBe("");
	});

	it.each([
		["토요일 10시 이사, 상자 준비하기", "우유 사기"],
		["土曜10時に引っ越し、箱を準備する", "牛乳を買う"],
		["周六十点搬家，准备箱子", "买牛奶"],
	])("%j, though a line that belongs to no item stands in the note, and one of its parts alone is not enough", async (forgotten, other) => {
		const part = forgotten.split(/[,、，]/)[1].trim();
		expect(await back(`- ${forgotten}\n- ${other}\n`, `Notes of the week\n\n- ${other}\n`)).toBe(`- ${forgotten}\n`);
		expect(await back(`- ${forgotten}\n- ${other}\n`, `- ${part}\n- ${other}\n`)).toBe(`- ${forgotten}\n`);
	});

	it("the day noted behind an item has no number of another one", async () => {
		for (const day of ["2027-01-05", "[[2027-01-05]]", "[[Daily/2027-01-05|5]]"]) expect(await back("- exercise 5\n- exercise 7\n- mow\n", `- Exercise 7 (${day})\n- mow (${day})\n`), day).toBe("- exercise 5\n");
	});

	it("a small amount is not found in a large one", async () => {
		expect(await back("- pay 250 € to Anna\n- pay 1.250 € to Bernd\n", "- pay 1.250 € to Bernd\n")).toBe("- pay 250 € to Anna\n");
		expect(await back("- pay 250 € for it\n- mow\n", "- Pay 1.250 € for it\n- mow\n")).toBe("- pay 250 € for it\n");
	});

	it("a site that was named is not there because a page of it is, which belongs to another item", async () => {
		expect(await back("- compare flour on geizhals.de\n- bottles: https://geizhals.de/bottles compare\n", "- compare bottles: https://geizhals.de/bottles\n")).toBe("- compare flour on geizhals.de\n");
	});

	it.each([
		["Tulpen im Garten gießen", "Rosen im Garten gießen"],
		["fix the kitchen tap", "fix the kitchen sink"],
		["email Anna about the trip to the lake", "email Bernd about the trip to the lake"],
		["Übungsblatt A abgeben", "Übungsblatt B abgeben"],
		["call Mario", "call Maria"],
	])("%j came from the day before, or in a night that still waits for review: %j is not there", async (there, forgotten) => {
		const [a, b] = [`- ${there}\n`, `- ${forgotten}\n`];
		const vault = () => new FakeVault({ [FOUR]: `${a}- order filters\n`, [FIVE]: `${b}- clean the garage\n`, [TOPIC]: "# Haus\n\n" });
		const both = new OverlayVault(vault());
		await both.modify(TOPIC, `# Haus\n\n${a}- order filters\n- clean the garage\n`);
		for (const day of [FOUR, FIVE]) await both.modify(day, MOVED);
		expect((await both.proposals(isDaily)).map((c) => [c.path, c.after]).slice(1)).toEqual([[FOUR, MOVED], [FIVE, MOVED + b]]);

		const queue = new PendingQueue();
		queue.add("daily", [{ path: TOPIC, tool: "edit_note", before: "# Haus\n\n", after: `# Haus\n\n${a}- order filters\n` }, { path: FOUR, tool: "edit_note", before: `${a}- order filters\n`, after: MOVED }]);
		const second = new OverlayVault(vault());
		await second.startFrom(queue.list(), isDaily);
		await second.modify(TOPIC, `# Haus\n\n${a}- order filters\n- clean the garage\n`);
		await second.modify(FIVE, MOVED);
		expect((await second.proposals(isDaily, (id) => queue.fate(id))).find((c) => c.path === FIVE)?.after).toBe(MOVED + b);
	});

	it.each([
		["Miete für Dezember an Herrn Fuchs überweisen", "Miete für Januar an Herrn Fuchs überweisen"],
		["pay the electricity bill for the flat in December", "pay the electricity bill for the flat in January"],
		["parler avec Paul de la fuite dans la cuisine", "parler avec Paul de la fuite dans la cave"],
		["hablar con Ana de la llave del garaje", "hablar con Ana de la llave del sótano"],
	])("the topic note had %j from last month, %j is not there", async (had, forgotten) => {
		expect(await back(`- ${forgotten}\n- Heizung prüfen\n`, "- Heizung prüfen\n", `# Haus\n\n- ${had}\n`)).toBe(`- ${forgotten}\n`);
		// The very item, or one in another order: it stood there already.
		expect(await back(`- ${had}\n- Heizung prüfen\n`, "- Heizung prüfen\n", `# Haus\n\n- ${had}\n`)).toBe("");
	});

	it("code is there when each of its lines is, as it was written", async () => {
		const block = (line: string) => `\`\`\`sh\n${line}\n\`\`\`\n`;
		expect(await back(`${block("git pull origin main")}\n${block("git push origin main")}`, block("git pull origin main") + SOURCES)).toBe(block("git push origin main"));
		for (const [was, now] of [["rsync -a --delete photos/ nas:/backup/photos", "rsync -a nas:/backup/photos photos/"], ["tar cf a.tar . --exclude=cache", "tar cf a.tar ."], ["if temp > limit:", "if temp < limit:"]]) expect(await back(`- belt\n${block(was)}`, `- belt\n${block(now)}${SOURCES}`), was).toBe(block(was));
		// The spaces before and within it do not count, nor whether it stands in a block or in a line.
		expect(await back(`- belt\n${block("ls  -la")}`, `- belt\n  ${block("ls -la").replace(/\n(?=.)/g, "\n  ")}`)).toBe("");
		expect(await back(`- belt\n${block("npm run build")}`, "- belt: `npm run build`\n")).toBe("");
	});

	it("the words of an old note are no trace when the model only gave its lines other signs", async () => {
		const had = "* call the landlord on Monday\n* the kitchen needs paint\n* Tuesday is bin day\n* the sink was replaced\n";
		const item = "- call the plumber on Tuesday about the kitchen sink\n";
		const signs: ((line: string, i: number) => string)[] = [(l) => `- ${l}`, (l, i) => `${i + 1}. ${l}`, (l) => `- [ ] ${l}`, (l) => `- **${l}**`, (l) => l];
		for (const sign of signs) {
			const run = new OverlayVault(new FakeVault({ [FIVE]: `${item}- order a filter\n`, [TOPIC]: had }));
			const lines = had.trim().split("\n").map((l, i) => sign(l.slice(2), i));
			await run.modify(TOPIC, `${lines.join("\n")}\n- order a filter\n`);
			await run.modify(FIVE, MOVED);
			expect((await run.proposals(isDaily)).find((c) => c.path === FIVE)?.after, lines[0]).toBe(MOVED + item);
		}
	});

	it("comes back below its heading, with the empty line that was there, when nothing was put in its place", async () => {
		for (const front of ["", "---\ntags: day\n---\n"]) {
			const day = `${front}# Monday\n\n## Capture\n\n- belt\n- call Anna\n\n## Evening\n\nRain.\n`;
			const run = new OverlayVault(new FakeVault({ [FIVE]: day, [TOPIC]: "# Haus\n" }));
			await run.modify(TOPIC, "# Haus\n\n- belt\n");
			await run.modify(FIVE, day.replace("- belt\n- call Anna\n\n", ""));
			expect((await run.proposals(isDaily)).find((c) => c.path === FIVE)?.after).toBe(day.replace("- belt\n", "").replace("- call Anna\n\n", "- call Anna\n"));
		}
	});

	it("a block of code between ~~~ comes back whole, in a note with Windows line ends too", async () => {
		for (const nl of ["\n", "\r\n"])
			for (const fence of ["```", "~~~"]) {
				const block = [`${fence}sh`, "# only with the tap shut", "./pump.sh --all", fence, ""].join(nl);
				const run = new OverlayVault(new FakeVault({ [FIVE]: `- belt${nl}${block}`, [TOPIC]: "# Haus\n" }));
				await run.modify(TOPIC, "# Haus\n\n- belt\n");
				await run.modify(FIVE, `- Moved to [[Topics/Haus]]${nl}`);
				expect((await run.proposals(isDaily)).find((c) => c.path === FIVE)?.after, fence + nl).toBe(`- Moved to [[Topics/Haus]]${nl}${block}`);
			}
	});
});

describe("an item that no topic note got, more of what was lost once", () => {
	const four = { [FOUR]: "- order seeds\n" };

	it.each([
		["[[Daily/2027-01-04#Meeting with Fuchs]]"],
		["[[Daily/2027-01-04|Oma's recipe for the cake]]"],
		["[[Daily/2027-01-04|Umzugsliste]]"],
		["[[Daily/2027-01-04|田中さんとの会議]]"],
	])("%s is more than the day, which stands below Sources and behind another item", async (link) => {
		const [inbox, topic] = [`- ${link}\n- clean the garage\n`, "- clean the garage\n"];
		expect(await back(inbox, `${topic}${SOURCES}- [[Daily/2027-01-04]]\n`)).toBe(`- ${link}\n`);
		expect(await back(inbox, topic, "# Haus\n\n- paint\n\n## Sources\n\n- [[Daily/2027-01-04]]\n\n## New\n\n")).toBe(`- ${link}\n`);
		expect(await back(`${inbox}- mow the lawn\n`, "- clean the garage\n- mow the lawn ([[Daily/2027-01-04]])\n")).toBe(`- ${link}\n`);
		// As it was, or the bare day on a line of its own among the items: it is there.
		expect(await back(inbox, `- ${link}\n${topic}${SOURCES}`)).toBe("");
		expect(await back(inbox, `- [[Daily/2027-01-04]]\n${topic}${SOURCES}`)).toBe("");
	});

	it("a task to be done again is not there because it is done in the note of another day", async () => {
		const both = async (four: string, five: string, had: string, topic: string) => {
			const run = new OverlayVault(new FakeVault({ [FOUR]: four, [FIVE]: five, [TOPIC]: had }));
			await run.modify(TOPIC, topic);
			for (const day of [FOUR, FIVE]) await run.modify(day, MOVED);
			const found = await run.proposals(isDaily);
			return [FOUR, FIVE].map((day) => found.find((c) => c.path === day)!.after.replace(MOVED, ""));
		};
		const [four, five] = ["- [x] water the plants\n- [ ] call Anna\n", "- [ ] water the plants\n- [ ] order filters\n"];
		const topic = (chore: string) => `# Haus\n\n${chore}- [ ] call Anna\n- [ ] order filters\n`;
		for (const chore of ["- [x] water the plants\n", "- [x] plants watered\n"]) {
			expect(await both(four, five, "# Haus\n\n", topic(chore))).toEqual(["", "- [ ] water the plants\n"]);
			expect(await both(five, four, "# Haus\n\n", topic(chore))).toEqual(["- [ ] water the plants\n", ""]);
		}
		// It was done last week as well.
		expect(await both(four, five, "# Haus\n\n- [x] water the plants\n", topic("- [x] water the plants\n"))).toEqual(["", "- [ ] water the plants\n"]);
		// The Tasks plugin notes the days: these are the same task all the same.
		expect(await both("- [x] water the plants ➕ 2027-01-04 ✅ 2027-01-04\n- [ ] call Anna\n", "- [ ] water the plants ➕ 2027-01-05\n- [ ] order filters\n", "# Haus\n\n", topic("- [x] water the plants ➕ 2027-01-04 ✅ 2027-01-04\n"))).toEqual(["", "- [ ] water the plants ➕ 2027-01-05\n"]);
		// Both are there, or neither has a box any more.
		expect(await both(four, five, "# Haus\n\n", `${topic("- [ ] water the plants\n")}- [x] water the plants\n`)).toEqual(["", ""]);
		expect(await both(four, five, "# Haus\n\n", topic("- water the plants\n"))).toEqual(["", ""]);
	});

	it.each([
		["- write up the meeting of 2027-01-04\n- pay the invoice of 2027-01-05\n", "- write up the meeting of 2027-01-04\n- pay the invoice of 2027-01-05\n", "- write up the meeting of 2027-01-05\n"],
		["- Protokoll vom 2027-01-04 schreiben\n- Rechnung vom 2027-01-05 zahlen\n", "- Protokoll vom 2027-01-04 schreiben\n- Rechnung vom 2027-01-05 zahlen\n", "- Protokoll vom 2027-01-05 schreiben\n"],
		["- write up the meeting of 2027-01-04\n- order filters\n", "### 2027-01-05\n\n- write up the meeting of 2027-01-04\n- order filters\n", "- write up the meeting of 2027-01-05\n"],
		["- write up the meeting of 2027-01-04\n- order filters\n", "- write up the meeting of 2027-01-04\n- order filters\n\n## Sources\n\n- Daily/2027-01-05\n", "- write up the meeting of 2027-01-05\n"],
		["- call Anna on 2027-01-05\n", "- pay the invoice\n- call Anna on 2027-01-05\n", "- pay the invoice of 2027-01-05\n"],
	])("the day of %j in %j is not that of another item", async (others, topic, forgotten) => {
		expect(await back(others + forgotten, topic, "# Haus\n\n", four)).toBe(forgotten);
	});

	it.each([
		["- write up the meetings:\n  - 2027-01-04\n  - 2027-01-05\n- order filters\n"],
		["- write up the meetings of 2027-01-04 and 2027-01-05\n- order filters\n"],
		["### 2027-01-04\n\n- write up the meeting\n\n### 2027-01-05\n\n- write up the meeting\n- order filters\n"],
	])("two days that %j has are there", async (topic) => {
		expect(await back("- write up the meeting of 2027-01-04\n- write up the meeting of 2027-01-05\n- order filters\n", topic, "# Haus\n\n", four)).toBe("");
	});

	it("an amount is not there because a smaller one is and its first number stands in a date", async () => {
		expect(await back("- pay 1.250 € to Anna\n- pay 250 € to Anna by 1.2.\n- mow\n", "- pay 250 € to Anna by 1.2.\n- mow\n")).toBe("- pay 1.250 € to Anna\n");
		expect(await back("- pay 1,250 $ to Anna\n- pay 250 $ to Anna by 1/15\n- mow\n", "- pay 250 $ to Anna by 1/15\n- mow\n")).toBe("- pay 1,250 $ to Anna\n");
		expect(await back("- order 1 200 screws\n- order 200 screws\n- mow\n", "## Week 1\n\n- order 200 screws\n- mow\n")).toBe("- order 1 200 screws\n");
	});

	it.each([
		["| Who | When |\n| --- | --- |\n| Anna | Monday |\n| Bernd | Friday |\n|  |  |\n"],
		["| Tag | Übung |\n| --- | --- |\n| Montag | Kniebeugen |\n| | |\n| Mittwoch | Rudern |\n"],
		["| Tag | Übung |\n| --- | --- |\n| Montag | Kniebeugen |\n| - | - |\n| Mittwoch | Rudern |\n"],
	])("the table %j stays one, and what stood below it none of its rows", async (table) => {
		expect(await back(`${table}\n- order filters\n`, "- order filters\n")).toBe(`\n${table}`);
		expect(await back(`${table}\nThey bring the cake.\n- order filters\n`, "- order filters\n")).toBe(`\n${table}\nThey bring the cake.\n`);
	});
});

describe("a queue that 0.17.0 saved after several nights", () => {
	const isDaily = dailyNotes("Daily", "Topics");
	const moved = "## Capture\n\n- Moved to [[Topics/Garden]]\n";
	const change = (id: number, path: string, before: string, after: string): PendingChange => ({ id, job: "daily", path, tool: "edit_note", before, after, summary: "", time: id });
	const first = change(1, "Daily/2026-12-23.md", "## Capture\n\n- plant tulips at the gate\n- buy twine\n", moved);
	const second = change(2, "Daily/2026-12-24.md", "## Capture\n\n- prune the apple tree\n- call Anna\n", moved);
	const topic = change(3, "Topics/Garden.md", "# Garden\n\n- roses\n", "# Garden\n\n- roses\n- prune the apple tree\n- call Anna\n");
	const notes = () => new FakeVault({ [topic.path]: topic.before, [first.path]: first.before, [second.path]: second.before });

	it("a daily note that says its items were moved, and no topic note has them, is found; the others are not", async () => {
		const vault = notes();
		expect(await movedNowhere([first, topic, second], vault, isDaily)).toEqual([first]);
		// The topic note's change was approved in an earlier review.
		await vault.modify(topic.path, topic.after);
		expect(await movedNowhere([first, second], vault, isDaily)).toEqual([first]);
		// All of them are there.
		await vault.modify(topic.path, `${topic.after}- plant tulips at the gate\n- buy twine\n`);
		expect(await movedNowhere([first, second], vault, isDaily)).toEqual([]);
	});

	it("a topic note that cannot be read holds nothing up, and nothing is taken out of the daily note", async () => {
		const vault = notes();
		vault.read = () => Promise.reject(new Error("locked"));
		expect(await movedNowhere([first, topic, second], vault, isDaily)).toEqual([first]);
	});

	it("a digest and a change that takes nothing out are none of its business", async () => {
		expect(await movedNowhere([{ ...first, job: "digest" }, { ...second, after: `${second.before}- more\n` }], notes(), isDaily)).toEqual([]);
	});
});

describe("an item that arrived does not come back", () => {
	it.each([
		["how many of what size, on two lines", "- order 4 120 mm fans and 2 140 mm fans\n- mow\n", "- order fans:\n  - 4 x 120 mm\n  - 2 x 140 mm\n- mow\n"],
		["a date that begins like the sign of a list", "- 5. Januar Zahnarzt\n- 6. Januar Friseur\n", "5. Januar: Zahnarzt\n6. Januar: Friseur\n"],
		["the same with a sign of its own", "- 5. Januar Zahnarzt\n- 6. Januar Friseur\n", "- 5. Januar: Zahnarzt\n- 6. Januar: Friseur\n"],
		["a site made a link, and a page there", "- check booking.com\n- hotel in Rome: https://booking.com/rome/123\n", "- Check https://booking.com\n- Hotel in Rome: https://booking.com/rome/123\n"],
		["another site and a page there", "- renew github.com token\n- read https://github.com/obsidianmd/api/issues/5\n", "- Renew the token at https://github.com\n- Read https://github.com/obsidianmd/api/issues/5\n"],
		["lines that begin with the day of their note", "- 2027-01-05 08:15 dentist called, new appointment Friday\n- 2027-01-05 12:40 order filters for the kitchen hood\n- 2027-01-05 19:05 Mira returns the drill\n", "- Dentist called: new appointment Friday (08:15)\n- Order filters for the kitchen hood (12:40)\n- Mira returns the drill (19:05)\n"],
		["tasks with the day they were added", "- [ ] water the plants ➕ 2027-01-05\n- [ ] order filters ➕ 2027-01-05\n", "- [ ] water the plants\n- [ ] order filters\n"],
		["tasks with the day they were done", "- [x] water the plants ➕ 2027-01-04 ✅ 2027-01-05\n- [ ] order filters\n", "- [x] water the plants\n- [ ] order filters\n"],
		["items joined into one", "- Zahnarzt\n  - Montag 14:00\n  - Versichertenkarte mitnehmen\n", "- Zahnarzt: Montag um 14:00, Versichertenkarte mitnehmen\n"],
		["two in one sentence", "- buy milk\n- call Anna about the garden fence\n", "- Buy milk and call Anna about the garden fence\n"],
		["a list made a paragraph", "- the gantry belt is loose\n- ask Mira for the oil\n- order a new motor from Dietz\n- the hose leaks at the second joint\n", "The gantry belt is loose, and a new motor has to be ordered from Dietz. Ask Mira for the oil. The hose leaks at the second joint.\n"],
		["an address by itself and one with words", "- https://example.org/pump\n- pump manual: https://example.org/pump\n", "- https://example.org/pump\n- pump manual: https://example.org/pump\n"],
		["two people in one line", "- email Anna about the trip\n- email Bernd about the trip\n", "- email Anna and Bernd about the trip\n"],
		["a time without its zeros", "- Zahnarzt anrufen, Montag 14:00\n", "- Montag um 14 Uhr beim Zahnarzt anrufen\n"],
		["an amount", "- Rechnung 1177 bezahlen (1.250,00 €)\n- 2,400 screws\n", "- Rechnung 1177 über 1250 € bezahlen\n- 2400 screws\n"],
		["an amount with a space", "- Facture de 1 250 € à payer\n", "- payer la facture : 1250 €\n"],
		["a number with a zero before it", "- Meeting on 05.01.\n", "- Meeting: 5.1.\n"],
		["an address with a sign of Chinese behind it", "- 周五前看 https://example.org/a\n- 买牛奶\n", "- 周五前看：https://example.org/a，很重要\n- 买牛奶\n"],
		["one in brackets of Japanese", "- https://example.org/a を読む\n- 牛乳\n", "- https://example.org/a（読む）\n- 牛乳\n"],
		["Japanese in other words", "- 歯医者に電話する\n- 牛乳とパンを買う\n- フィルターを注文\n", "- 歯医者に電話\n- 買い物：牛乳とパン\n- フィルターを注文\n"],
		["Chinese in other words", "- 把书还给美拉\n- 买牛奶和面包\n- 订购过滤器\n", "- 还书给美拉\n- 购买牛奶和面包\n- 订购过滤器\n"],
		["Korean in other words", "- 우유와 빵을 사기\n- 필터 주문하기\n", "- 우유, 빵 사기\n- 필터 주문\n"],
		["a note that was linked, by its name", "- ask Mira about the motor in [[Projects/Pump|the pump]]\n- see [[Plan]] for the garden fence\n", "- the motor in the pump: ask Mira\n- garden fence, see Plan\n"],
		["numbers with a comma and no space between them", "- read pages 112,118,131\n- Seiten 212,214 kopieren\n", "- Read pages 112, 118 and 131\n- Seiten 212 und 214 kopieren\n"],
		["how many of what size", "- order 4 120 mm fans\n- 6 330ml Dosen Cola kaufen\n", "- Order 120 mm fans (4x)\n- Cola kaufen: 6 Dosen à 330 ml\n"],
		["a site made a link", "- compare prices on geizhals.de\n- look at www.pumpen-dietz.de\n", "- Compare prices: https://geizhals.de\n- Look at [Pumpen Dietz](https://www.pumpen-dietz.de)\n"],
		["Korean made two lines", "- 월요일 14시 치과, 보험증 가져가기\n- 우유 사기\n", "- 치과: 월요일 14시\n- 보험증 가져가기\n- 우유 사기\n"],
		["Japanese made two lines", "- 土曜10時に引っ越し、箱を準備する\n- 牛乳を買う\n", "- 引っ越し：土曜10時\n- 箱を準備する\n- 牛乳を買う\n"],
		["Chinese made two lines", "- 周六十点搬家，准备箱子\n- 买牛奶\n", "- 搬家：周六十点\n- 准备箱子\n- 买牛奶\n"],
		["a link to a day under another name", "- [[Daily/2027-01-04|Monday]]\n- mow the lawn\n", "- mow the lawn\n- [[Daily/2027-01-04]]\n"],
		["another form of a word", "- book the flight\n- Reifen wechseln\n", "- Flight booking\n- Reifenwechsel: Reifen wechseln lassen\n"],
	])("%s", async (_what, inbox, topic) => {
		expect(await back(inbox, topic + SOURCES)).toBe("");
	});
});

describe("two nights in a row, both reviewed in the morning after", () => {
	/**
	 * Night one moves two items into the topic note, night two one more and writes that note as `second`. All is
	 * approved: what the vault has then. The second run does not see daily notes from before the 3rd, as in the plugin.
	 */
	const nights = async (had: string | null, first: string, second: string, of: { day?: string; one?: string; two?: string; withDays?: boolean } = {}) => {
		const made = (changes: Parameters<typeof ensureSources>[0]) => (of.withDays ? ensureSources(changes, isDaily) : changes);
		const day = of.day ?? FOUR;
		const base = new FakeVault({ [day]: of.one ?? "- order filters\n- oil the hinges\n", [FIVE]: of.two ?? "- fix the gate\n", ...(had === null ? {} : { [TOPIC]: had }) });
		const queue = new PendingQueue();
		const one = new OverlayVault(base);
		if (had === null) await one.create(TOPIC, first);
		else await one.modify(TOPIC, first);
		await one.modify(day, MOVED);
		queue.add("daily", made(await one.proposals(isDaily)));
		const two = new OverlayVault(base, dailyNotesBefore("Daily", "2027-01-03"));
		await two.startFrom(queue.list(), isDaily);
		await two.modify(TOPIC, second);
		await two.modify(FIVE, MOVED);
		queue.add("daily", made(await two.proposals(isDaily, (id) => queue.fate(id))));
		for (const c of reviewOrder(queue.list(), isDaily)) {
			const plan = await planPending(c, base);
			if (!plan.ok) continue;
			if (base.exists(c.path)) await base.modify(c.path, plan.after);
			else await base.create(c.path, plan.after);
		}
		return Promise.all([day, FIVE, TOPIC].map((path) => base.read(path)));
	};
	const [DAY4, DAY5] = ["\n## Sources\n\n- [[Daily/2027-01-04]]\n", "\n## Sources\n\n- [[Daily/2027-01-05]]\n"];

	it.each([
		["below parents of which one has another name now", "# Haus\n", "# Haus\n\n- Anna\n  - Geschenk kaufen\n- Bernd\n  - Geschenk kaufen\n", "# Haus\n\n- Für Anna\n  - Geschenk kaufen\n- fix the gate\n", /- Bernd\n {2}- Geschenk kaufen/],
		["below headings of which one has another name now", "# Haus\n", "# Haus\n\n## Cuisine\n\n- peindre les murs\n\n## Salle de bain\n\n- peindre les murs\n", "# Haus\n\n## La cuisine\n\n- peindre les murs\n- fix the gate\n", /## Salle de bain\n\n- peindre les murs/],
		["below a heading that got a colon", "# Haus\n", "# Haus\n\n## Küche\n\n- Fenster putzen\n\n## Bad\n\n- Fenster putzen\n", "# Haus\n\n## Küche:\n\n- Fenster putzen\n- fix the gate\n", /## Bad\n\n- Fenster putzen/],
		["that the note had elsewhere before, and has no more", "# Haus\n\n## Küche\n\n- Fenster putzen\n", "# Haus\n\n## Küche\n\n- Fenster putzen\n\n## Bad\n\n- Fenster putzen\n- Spiegel aufhängen\n", "# Haus\n\n- fix the gate\n", /## Bad\n\n- Fenster putzen\n- Spiegel aufhängen/],
		["that the note had below another project before", "- Robot\n  - Status: open\n", "- Robot\n  - Status: open\n- Garden\n  - Status: open\n  - buy seeds\n", "- Robot\n  - Status: done\n- fix the gate\n", /- Garden\n {2}- Status: open\n {2}- buy seeds/],
	])("the same line twice, %s: both are in the note after the second night", async (_what, had, first, second, wanted) => {
		expect((await nights(had, first, second))[2]).toMatch(wanted);
	});

	it("a row of a table goes back below the line under its head", async () => {
		const table = (...rows: string[]) => `# Haus\n\n- Gäste\n  | Wer | Wann |\n  | --- | --- |\n${rows.map((r) => `  | ${r} |\n`).join("")}`;
		const [anna, bernd] = ["Anna | Montag", "Bernd | Freitag"];
		expect((await nights("# Haus\n", table(anna, bernd), `${table(bernd)}- fix the gate\n`))[2]).toBe(`${table(anna, bernd)}- fix the gate\n`);
	});

	it("a line goes back below its own item, also when the second night indents less", async () => {
		const after = (await nights("# Haus\n", "# Haus\n\n- Auto\n    - Reifen\n    - Öl\n", "# Haus\n\n- Auto\n  - Reifen\n- fix the gate\n"))[2];
		expect(after).toBe("# Haus\n\n- Auto\n  - Reifen\n  - Öl\n- fix the gate\n");
	});

	it("a line whose item and section are gone is no block of code", async () => {
		const after = (await nights("# Haus\n", "# Haus\n\n## Küche\n\n- Lampe\n\t- Ersatzteil bestellen\n", "# Haus\n\n## Essen\n\n- Lampe\n- fix the gate\n"))[2];
		expect(after).toMatch(/^- Ersatzteil bestellen$/m);
	});

	it("a note with the line ends of Windows has no others afterwards", async () => {
		const win = (text: string) => text.replace(/\n/g, "\r\n");
		const after = (await nights(win("# Haus\n"), win("# Haus\n\n## Küche\n\n- Lampe kaufen\n"), win("# Haus\n\n- fix the gate\n\n## Küche\n")))[2];
		expect(after).toContain("- Lampe kaufen");
		expect(after.replace(/\r\n/g, "")).not.toMatch(/[\r\n]/);
	});

	it("the second one writes the topic note anew with its own items: those of the first are still in it", async () => {
		const had = "# Haus\n\n## Tasks\n\n- paint the door\n";
		expect(await nights(had, `${had}- order filters\n- oil the hinges\n`, `${had}- fix the gate\n`)).toEqual([MOVED, MOVED, `${had}- fix the gate\n- order filters\n- oil the hinges\n`]);
	});

	it("also when the first one made the note, and its days stay below Sources", async () => {
		const [, , topic] = await nights(null, "# Haus\n\n- order filters\n- oil the hinges\n\n## Sources\n\n- [[Daily/2027-01-04]]\n", "# Haus\n\n- fix the gate\n\n## Sources\n\n- [[Daily/2027-01-05]]\n");
		expect(topic).toBe("# Haus\n\n- fix the gate\n- order filters\n- oil the hinges\n\n## Sources\n\n- [[Daily/2027-01-05]]\n- [[Daily/2027-01-04]]\n");
	});

	it.each([
		["email Anna about the trip", "email Bernd about the trip"],
		["read chapter 5", "read chapter 6"],
		["exercise 5 of the workbook", "exercise 7 of the workbook"],
		["remind Mario about the rent", "remind Maria about the rent"],
		["fix the kitchen tap", "call the landlord about the kitchen, fix the gate"],
		["Übungsblatt A abgeben", "Übungsblatt B abgeben"],
	])("%j of the first is not taken for %j of the second", async (first, second) => {
		const [one, two] = [`- ${first}\n- order filters\n`, `- ${second}\n`];
		expect(await nights(null, `# Haus\n\n${one}${DAY4}`, `# Haus\n\n${two}${DAY5}`, { one, two })).toEqual([MOVED, MOVED, `# Haus\n\n${two}${one}${DAY5}- [[Daily/2027-01-04]]\n`]);
	});

	it.each([["Daily/2027-01-01.md"], [FOUR]])("an item of the second is not taken for one like it that waits since %s", async (day) => {
		const one = "- email Anna about the trip to the lake\n- order filters\n";
		const [, five, topic] = await nights("# Haus\n\n", `# Haus\n\n${one}`, `# Haus\n\n${one}- fix the gate\n`, { day, one, two: "- email Bernd about the trip to the lake\n- fix the gate\n" });
		expect([five, topic]).toEqual([`${MOVED}- email Bernd about the trip to the lake\n`, `# Haus\n\n${one}- fix the gate\n`]);
	});

	it("each line goes back into the section it stood in, and is not done because it stands below Done", async () => {
		const note = (open: string) => `# Haus\n\n## Open\n\n- paint the door\n${open}\n## Done\n\n- roof repaired\n`;
		expect((await nights(note(""), note("- order filters\n- oil the hinges\n"), note("- fix the gate\n")))[2]).toBe(note("- fix the gate\n- order filters\n- oil the hinges\n"));
	});

	it("a section that is gone comes back with its heading, which says what its lines are about, and with those above it", async () => {
		const sections = "## Dentist\n\n- Monday 14:00\n- bring the card\n\n## New tyres\n\n- Tuesday 9:00\n";
		const of = { one: "- dentist Monday 14:00, bring the card\n- new tyres Tuesday 9:00\n", two: "- oil the gate\n- order hinges\n" };
		const gate = "# Haus\n\n## Gate\n\n- oil it\n- order hinges\n";
		expect((await nights(null, `# Haus\n\n${sections}${DAY4}`, gate + DAY5, of))[2]).toBe(`${gate}\n${sections}${DAY5}- [[Daily/2027-01-04]]\n`);

		const trip = "## Trip\n\n### By train\n\n- leave at 9\n- change in Ulm\n\n### By car\n\n- fill the tank\n";
		const trips = { one: "- train at 9, change in Ulm\n- car: fill the tank\n", two: of.two };
		expect((await nights(null, `# Haus\n\n${trip}`, gate, trips))[2]).toBe(`${gate}\n${trip}`);
		// The section above is still there: into that one, not to the end of the note.
		expect((await nights(null, `# Haus\n\n${trip}`, "# Haus\n\n## Trip\n\n- with Anna\n\n## Gate\n\n- oil it\n", trips))[2]).toBe(`# Haus\n\n${trip.replace("## Trip\n\n", "## Trip\n\n- with Anna\n\n")}\n## Gate\n\n- oil it\n`);
	});

	it("two sections with one heading: each line goes back into its own", async () => {
		const note = (door: string, garden: string) => `# Haus\n\n## Door\n\n### Open\n\n- paint\n${door}\n## Garden\n\n### Open\n\n- mow\n${garden}`;
		const of = { one: "- door: oil the hinges\n- garden: order seeds\n", two: "- garden: rake\n" };
		expect((await nights(note("", ""), note("- oil the hinges\n", "- order seeds\n"), note("", "- rake\n"), of))[2]).toBe(note("- oil the hinges\n", "- rake\n- order seeds\n"));
		// One of the two is gone with all it had: it comes back below its own section, not into the other one.
		expect((await nights(note("", ""), note("- oil the hinges\n", "- order seeds\n"), "# Haus\n\n## Door\n\n### Open\n\n- paint\n\n## Garden\n\n- rake\n", of))[2]).toBe("# Haus\n\n## Door\n\n### Open\n\n- paint\n- oil the hinges\n\n## Garden\n\n- rake\n\n### Open\n\n- order seeds\n");
	});

	it("a line below another one goes back below that one, and a table is one again", async () => {
		const list = (more: string) => `# Haus\n\n- dentist\n${more}- change the tyres\n`;
		expect((await nights(null, list("  - Monday 14:00\n"), `${list("")}- oil the gate\n`, { one: "- dentist, Monday 14:00\n- change the tyres\n", two: "- oil the gate\n" }))[2]).toBe(`${list("  - Monday 14:00\n")}- oil the gate\n`);
		// Also when the line it followed is the first of the note.
		expect((await nights(null, "- dentist\n  - Monday 14:00\n- change the tyres\n", "- dentist\n- change the tyres\n- oil the gate\n", { one: "- dentist, Monday 14:00\n- change the tyres\n", two: "- oil the gate\n" }))[2]).toBe("- dentist\n  - Monday 14:00\n- change the tyres\n- oil the gate\n");
		const table = "| Who | When |\n| --- | --- |\n| Anna | Monday |\n| Bernd | Friday |\n";
		const guests = { one: "- Anna comes Monday\n- Bernd comes Friday\n", two: "- oil the gate\n" };
		expect((await nights(null, `# Haus\n\n## Guests\n\n${table}`, "# Haus\n\n- oil the gate\n", guests))[2]).toBe(`# Haus\n\n- oil the gate\n\n## Guests\n\n${table}`);
	});

	it("both days stand below Sources, whether the model wrote that section or not", async () => {
		const days = "\n## Sources\n\n- [[Daily/2027-01-04]]\n- [[Daily/2027-01-05]]\n";
		for (const first of ["", DAY4])
			for (const second of ["", DAY5]) {
				const [, , topic] = await nights(null, `# Haus\n\n- order filters\n- oil the hinges\n${first}`, `# Haus\n\n- fix the gate\n${second}`, { withDays: true });
				const [body, sources] = [topic.slice(0, topic.indexOf("\n## Sources")), topic.slice(topic.indexOf("\n## Sources"))];
				expect(body).toBe("# Haus\n\n- fix the gate\n- order filters\n- oil the hinges\n");
				expect(sources.split("\n").sort()).toEqual(days.split("\n").sort());
			}
	});

	it("properties, Windows line ends and a line the second one wrote below Sources stay as they are", async () => {
		const front = "---\ntags: home\n---\n# Haus\n\n";
		expect((await nights(front, `${front}- order filters\n- oil the hinges\n`, `${front}- fix the gate\n`))[2]).toBe(`${front}- fix the gate\n- order filters\n- oil the hinges\n`);
		const crlf = (text: string) => text.replace(/\n/g, "\r\n");
		expect((await nights(crlf("# Haus\n\n"), crlf("# Haus\n\n## Tasks\n\n- order filters\n- oil the hinges\n"), crlf("# Haus\n\n- fix the gate\n")))[2]).toBe(crlf("# Haus\n\n- fix the gate\n\n## Tasks\n\n- order filters\n- oil the hinges\n"));
		expect((await nights(null, `# Haus\n${DAY4}- order filters\n- oil the hinges\n`, `# Haus\n\n- fix the gate\n${DAY5}`))[2]).toBe(`# Haus\n\n- fix the gate\n\n- order filters\n- oil the hinges\n${DAY5}- [[Daily/2027-01-04]]\n`);
	});

	it("each line goes back below the item it belongs to, though that got other words or is gone, and a block of code only once", async () => {
		const of = { one: "- dentist Monday 14:00, bring the card\n", two: "- fix the gate\n" };
		const first = "# Haus\n\n- dentist\n  - Monday 14:00\n  - bring the card\n";
		expect((await nights(null, first, "# Haus\n\n- dentist appointment\n- fix the gate\n", of))[2]).toBe("# Haus\n\n- dentist appointment\n  - Monday 14:00\n  - bring the card\n- fix the gate\n");
		expect((await nights(null, first, "# Haus\n\n- dentist: Monday 14:00\n- fix the gate\n", of))[2]).toBe("# Haus\n\n- dentist: Monday 14:00\n  - bring the card\n- fix the gate\n");
		expect((await nights(null, first, "# Haus\n\n- fix the gate\n", of))[2]).toBe(`# Haus\n\n- fix the gate\n${first.slice(8)}`);
		const pump = "- run the pump\n  ```sh\n  pump on --fast\n  ```\n";
		expect((await nights(null, `# Haus\n\n${pump}`, "# Haus\n\n- run the pump\n- fix the gate\n", { one: pump, two: "- fix the gate\n" }))[2]).toBe(`# Haus\n\n${pump}- fix the gate\n`);
	});

	it.each([
		["that got other words, and its neighbour is gone", "- dentist\n  - Monday 14:00\n  - bring the card\n- order filters\n", "- fix the gate\n- dentist appointment\n", "- fix the gate\n- dentist appointment\n  - Monday 14:00\n  - bring the card\n- order filters\n"],
		["that was ticked", "- [ ] winter tyres\n  - [ ] order at Dietz\n  - [ ] 205/55 R16\n- [ ] call Anna\n", "- [ ] fix the gate\n- [x] winter tyres (done)\n", "- [ ] fix the gate\n- [x] winter tyres (done)\n  - [ ] order at Dietz\n  - [ ] 205/55 R16\n- [ ] call Anna\n"],
		["that was only made bold and kept them", "- winter tyres\n  - order at Dietz\n  - 205/55 R16\n- call Anna\n", "- fix the gate\n- **winter tyres**\n  - order at Dietz\n  - 205/55 R16\n", "- fix the gate\n- **winter tyres**\n  - order at Dietz\n  - 205/55 R16\n- call Anna\n"],
		["in their order, though one of them is there in other words", "- replace the pump\n  1. shut the tap\n  2. drain the pipe\n  3. unscrew the old one\n  4. fit the seal\n", "- replace the pump (drain the pipe first)\n- fix the gate\n", "- replace the pump (drain the pipe first)\n  1. shut the tap\n  3. unscrew the old one\n  4. fit the seal\n- fix the gate\n"],
		["as a table with its head and its rule", "- guests of the party\n  | Who | When |\n  | --- | --- |\n  | Anna | Monday |\n  | Bernd | Friday |\n", "- guests of the party\n- fix the gate\n", "- guests of the party\n  | Who | When |\n  | --- | --- |\n  | Anna | Monday |\n  | Bernd | Friday |\n- fix the gate\n"],
		["also when the same line stands below another one", "- Robot\n  - order parts\n  - test the motor\n- Garden\n  - order parts\n", "- Robot\n- Garden\n  - order parts\n- fix the gate\n", "- Robot\n  - order parts\n  - test the motor\n- Garden\n  - order parts\n- fix the gate\n"],
		["and not to one that begins with the same word", "- Garten\n  - Hecke schneiden\n- Garten-Center: Erde kaufen\n", "- Garten-Center: Erde kaufen\n- fix the gate\n", "- Garten-Center: Erde kaufen\n- fix the gate\n- Garten\n  - Hecke schneiden\n"],
	])("what belongs to an item goes back to it, %s", async (_what, first, second, after) => {
		const one = first.replace(/^ +/gm, "");
		expect((await nights(null, `# Haus\n\n${first}`, `# Haus\n\n${second}`, { one }))[2]).toBe(`# Haus\n\n${after}`);
	});

	it("a line that two projects have is not there because one of them still has it", async () => {
		const project = (name: string, more = "") => `- ${name}\n  - Status: open\n  - next: ${more || name.toLowerCase()} parts\n`;
		const of = { one: "- robot is open, order parts\n- garden is open, order parts\n" };
		const first = `# Haus\n\n${project("Robot")}${project("Garden")}`;
		// The second one left out one of them, or that line of it.
		expect((await nights(null, first, `# Haus\n\n${project("Robot")}- fix the gate\n`, of))[2]).toBe(`# Haus\n\n${project("Robot")}- fix the gate\n${project("Garden")}`);
		expect((await nights(null, first, `# Haus\n\n${project("Robot").replace("  - Status: open\n", "")}${project("Garden")}- fix the gate\n`, of))[2]).toBe(`${first}- fix the gate\n`);
		// In sections, and as rows of tables with the same head.
		const section = (name: string, rows: string) => `## ${name}\n\n- Status: open\n\n| Who | When |\n| --- | --- |\n${rows}`;
		const both = `# Haus\n\n${section("Robot", "| Anna | Monday |\n")}\n${section("Garden", "| Bernd | Friday |\n")}`;
		expect((await nights(null, both, `# Haus\n\n- fix the gate\n\n${section("Robot", "| Anna | Monday |\n")}`, of))[2]).toBe(`# Haus\n\n- fix the gate\n\n${section("Robot", "| Anna | Monday |\n")}\n${section("Garden", "| Bernd | Friday |\n")}`);
		// Worded anew, with the project in it, or put below another heading: it is there.
		for (const second of ["- Robot\n  - Status: open\n  - next: robot parts\n- Garden (status: open)\n  - next: garden parts\n- fix the gate\n", "- Robot\n  - Status: open\n  - next: robot parts\n- The garden\n  - Status: open\n  - next: garden parts\n- fix the gate\n"]) {
			const after = (await nights(null, first, `# Haus\n\n${second}`, of))[2];
			expect(after.match(/status: open/gi), after).toHaveLength(2);
		}
	});

	it("a note that begins with an empty line, and a task that was ticked and stands there again", async () => {
		expect((await nights(null, "\n- order oil\n- wash the car\n", "- fix the gate\n", { one: "- order oil\n- wash the car\n" }))[2]).toBe("- fix the gate\n- order oil\n- wash the car\n");
		// The second one left one of the two away: it is the same chore, which was new with the first one.
		expect((await nights(null, "- [x] water plants\n- water plants\n", "- [x] water plants\n- fix the gate\n", { one: "- water plants\n" }))[2]).toBe("- [x] water plants\n- fix the gate\n");
	});

	it("what is indented below a block of code or a table is no part of it, and is put into neither", async () => {
		const code = "```sh\n./start --all\n```\n";
		const table = "| Who | When |\n| --- | --- |\n| Anna | Monday |\n";
		const of = { one: "- run ./start --all\n- order oil\n- wash the car\n- Anna comes Monday\n" };
		for (const block of [code, table]) {
			const first = `# Haus\n\n${block}  - order oil\n  - wash the car\n`;
			for (const second of [`# Haus\n\n${block}\n- fix the gate\n`, "# Haus\n\n- fix the gate\n", `# Haus\n\n- fix the gate\n\n${block}  - wash the car\n`]) {
				const after = (await nights(null, first, second, of))[2];
				expect(after.split(block).length, after).toBe(2);
				for (const item of ["  - order oil\n", "  - wash the car\n", "- fix the gate\n"]) expect(after.split(item).length, after).toBe(2);
			}
		}
	});

	it("with two tables below one item, what comes back is put between the rows of neither", async () => {
		const table = (who: string, when: string) => `\n  | ${who} | b |\n  | --- | --- |\n  | ${when} | d |\n`;
		const first = `# Haus\n\n- guests\n  - bake bread\n${table("Anna", "Monday")}${table("Bernd", "Friday")}  - wash the car\n  - order oil\n`;
		const of = { one: "- guests: Anna Monday, Bernd Friday\n- bake bread\n- wash the car\n- order oil\n" };
		// The second one kept one table, and not the item it stood below.
		const after = (await nights(null, first, `# Haus\n\n- fix the gate\n  - bake bread\n${table("Bernd", "Friday")}  - wash the car\n`, of))[2];
		expect(after).toBe(`# Haus\n\n- fix the gate\n  - bake bread\n${table("Bernd", "Friday")}  - wash the car\n- guests\n${table("Anna", "Monday")}  - order oil\n`);
		// And a row it added is no reason to divide the table.
		const more = `${table("Anna", "Monday")}  | Carla | e |\n`;
		expect((await nights(null, first, `# Haus\n\n- guests\n  - bake bread\n${more}${table("Bernd", "Friday")}  | Dora | f |\n- fix the gate\n`, of))[2]).toBe(`# Haus\n\n- guests\n  - bake bread\n${more}${table("Bernd", "Friday")}  | Dora | f |\n  - wash the car\n  - order oil\n- fix the gate\n`);
	});

	it("what comes back stands below the item it belongs to, also when the line before it now stands below another one", async () => {
		const of = { one: "- robot arm: new screws, paint\n- garden\n" };
		const first = "# Haus\n\n- robot\n  - arm\n    - new screws\n  - paint\n- garden\n";
		const after = (await nights(null, first, "# Haus\n\n- robot\n- garden\n  - arm\n- fix the gate\n", of))[2];
		expect(after).toBe("# Haus\n\n- robot\n  - paint\n- garden\n  - arm\n    - new screws\n- fix the gate\n");
	});

	it("three levels: the middle one that is gone comes back below its own", async () => {
		const first = "# Haus\n\n- Urlaub\n  - Packliste\n    - Reisepass\n    - Ladekabel\n- Garage aufräumen\n";
		const after = (await nights(null, first, "# Haus\n\n- Urlaub: Packliste schreiben\n- Garage aufräumen\n- fix the gate\n", { one: "- Urlaub Packliste: Reisepass, Ladekabel\n- Garage aufräumen\n" }))[2];
		expect(after).toBe("# Haus\n\n- Urlaub: Packliste schreiben\n  - Packliste\n    - Reisepass\n    - Ladekabel\n- Garage aufräumen\n- fix the gate\n");
	});

	it("a table that is still there stays one below an item that comes back", async () => {
		const table = "| Who | When |\n| --- | --- |\n| Anna | Monday |\n";
		const after = (await nights(null, `# Haus\n\n## Guests\n\n- buy cake\n\n${table}`, `# Haus\n\n## Guests\n\n${table}\n## Gate\n\n- fix the gate\n`, { one: "- buy cake\n- Anna comes Monday\n" }))[2];
		expect(after).toContain(`\n\n${table}`);
		expect(after.split("- buy cake").length).toBe(2);
	});

	it("nothing is put above the properties of a note with Windows line ends, and no other line end into it", async () => {
		const crlf = (text: string) => text.replace(/\n/g, "\r\n");
		const [front, open, items] = ["---\ntags: home\n---\n", "## Open\n\n- paint the door\n", "- order filters\n- oil the hinges\n"];
		for (const as of [crlf, (text: string) => text]) {
			const after = (await nights(as(front + open), as(`${front}${items}\n${open}`), as(`${front}${open}- fix the gate\n`)))[2];
			expect(after.startsWith(as(front + items))).toBe(true);
			const untitled = (await nights(null, as(`# Haus\n\n${items}\n${open}`), as(`${open}- fix the gate\n`), { one: `${items}- paint the door\n` }))[2];
			for (const item of ["order filters", "oil the hinges", "fix the gate"]) expect(untitled.split(item).length).toBe(2);
			if (as === crlf) expect(`${after}${untitled}`).not.toMatch(/(^|[^\r])\n/);
		}
	});

	it("what stood below the title does so again, whether the second one wrote another title, the first one, or none", async () => {
		const of = { one: "- order oil\n- winter tyres\n", two: "- wash the car\n" };
		expect((await nights(null, "- order oil\n- winter tyres\n", "# Car\n\n- wash the car\n", of))[2]).toBe("# Car\n\n- wash the car\n- order oil\n- winter tyres\n");
		const rest = "\n## Open\n\n- paint the door\n\n## Done\n\n- roof repaired\n";
		for (const title of ["# Haus und Garten\n", ""]) {
			const after = (await nights(`# Haus\n${rest}`, `# Haus\n\n- order oil\n- winter tyres\n${rest}`, title + rest, of))[2];
			expect(after.indexOf("- winter tyres")).toBeLessThan(after.indexOf("## Open"));
			expect(after.indexOf("- order oil")).toBeGreaterThanOrEqual(title.length);
			expect(after.endsWith(rest.slice(1))).toBe(true);
		}
	});

	it("an inset line without an item above it goes back as well, and one in a note without any heading", async () => {
		const of = { one: "- order oil\n- winter tyres\n", two: "- wash the car\n" };
		for (const title of ["# Car\n\n", ""]) {
			const after = (await nights(null, `${title}  - order oil\n  - winter tyres\n`, `${title}- wash the car\n`, of))[2];
			for (const item of ["order oil", "winter tyres", "wash the car"]) expect(after.split(item).length, `${item} in ${after}`).toBe(2);
			expect(after.startsWith(title)).toBe(true);
		}
	});

	it("a note with several headings of the first level: each line goes back below its own", async () => {
		const of = { one: "- order oil\n- plant tulips\n", two: "- wash the car\n" };
		const second = "# Car\n\n- wash the car\n\n# Garden\n\n- old stone\n";
		expect((await nights("# Car\n\n# Garden\n\n- old stone\n", "# Car\n\n- order oil\n\n# Garden\n\n- old stone\n- plant tulips\n", second, of))[2]).toBe("# Car\n\n- wash the car\n- order oil\n\n# Garden\n\n- old stone\n- plant tulips\n");
	});

	it("what stands below Sources and is no day goes back above them", async () => {
		const first = "# Haus\n\n- order filters\n\n## Sources\n\n- [[Daily/2027-01-04]]\n- oil the hinges, see [[Tools]]\n";
		const after = (await nights(null, first, "# Haus\n\n- order filters\n- fix the gate\n\n## Sources\n\n- [[Daily/2027-01-04]]\n", { one: "- order filters\n- oil the hinges, see [[Tools]]\n" }))[2];
		expect(after).toBe("# Haus\n\n- order filters\n- fix the gate\n\n- oil the hinges, see [[Tools]]\n\n## Sources\n\n- [[Daily/2027-01-04]]\n");
	});

	it("several days in one line are sources as well", async () => {
		const [day3, day4] = ["[[Daily/2027-01-03]]", "[[Daily/2027-01-04]]"];
		for (const line of [`${day4}, ${day3}`, `${day4} ${day3}`]) {
			const first = `# Haus\n\n- order filters\n- oil the hinges\n\n## Sources\n\n${line}\n`;
			const second = (days: string) => `# Haus\n\n- order filters\n- oil the hinges\n- fix the gate\n\n## Sources\n\n${days}`;
			expect((await nights(null, first, second(`- ${day3}\n- ${day4}\n`)))[2]).toBe(second(`- ${day3}\n- ${day4}\n`));
			// One of them is gone: the line comes back, below Sources.
			expect((await nights(null, first, second(`- ${day4}\n`)))[2]).toBe(second(`- ${day4}\n${line}\n`));
		}
	});

	it("a task the first one wrote is not there because it was done once before", async () => {
		const had = "# Auto\n\n## Done\n\n- [x] check the oil\n\n## Open\n\n";
		const of = { one: "- [ ] check the oil\n", two: "- [ ] wash the car\n" };
		expect((await nights(had, `${had}- [ ] check the oil\n`, `${had}- [ ] wash the car\n`, of))[2]).toBe(`${had}- [ ] wash the car\n- [ ] check the oil\n`);
		// The second one ticked it: it is there.
		expect((await nights("# Auto\n\n", "# Auto\n\n- [ ] check the oil\n", "# Auto\n\n- [x] check the oil\n- [ ] wash the car\n", of))[2]).toBe("# Auto\n\n- [x] check the oil\n- [ ] wash the car\n");
	});

	it("the first one is turned down or approved while the second one runs", async () => {
		const one = "- order filters\n- oil the hinges\n";
		const base = new FakeVault({ [FOUR]: one, [FIVE]: "- fix the gate\n", [TOPIC]: "# Haus\n\n" });
		const queue = new PendingQueue();
		const first = new OverlayVault(base);
		await first.modify(TOPIC, `# Haus\n\n${one}`);
		await first.modify(FOUR, MOVED);
		queue.add("daily", await first.proposals(isDaily));
		const second = new OverlayVault(base);
		await second.startFrom(queue.list(), isDaily);
		await second.modify(TOPIC, "# Haus\n\n- fix the gate\n");
		await second.modify(FIVE, MOVED);
		// Turned down: what was built on it is not proposed, so every item still stands in its daily note.
		expect(await second.proposals(isDaily, () => "gone")).toEqual([]);
		// Approved: the second one does not take the lines out again. Their daily note does not have them any more.
		for (const c of queue.list()) await base.modify(c.path, c.after);
		const found = await second.proposals(isDaily, () => "written");
		expect(found.map((c) => [c.path, c.before, c.after])).toEqual([[TOPIC, `# Haus\n\n${one}`, `# Haus\n\n- fix the gate\n${one}`], [FIVE, "- fix the gate\n", MOVED]]);
	});

	it("made-up nights, the second of which writes the note anew: no item is lost, and none is in it twice", () =>
		each(300, async (r) => {
			const all = Array.from(new Set(r.many(2, 8, () => item(r))));
			const [ones, twos] = [all.filter((_, i) => i % 2 === 0), all.filter((_, i) => i % 2 === 1)];
			const list = (items: string[]) => items.map((i) => `- ${i}\n`).join("");
			const sections = r.chance(2);
			const first = `# Haus\n\n${sections ? "## Tasks\n\n" : ""}${list(ones)}${DAY4}`;
			const kept = ones.filter(() => r.chance(3));
			const second = `# Haus\n\n${r.pick(["", "## Tasks\n\n", "## Tonight\n\n"])}${list([...twos, ...kept].reverse())}${r.chance(3) ? "" : DAY5}`;
			const vault = await nights(null, first, second, { day: r.pick([FOUR, "Daily/2027-01-01.md"]), one: list(ones), two: list(twos) });
			const lines = vault.join("").split("\n");
			for (const i of all) expect(lines.filter((l) => l === `- ${i}`), `${i} in ${JSON.stringify(vault)}`).toHaveLength(1);
		}));

	it("what the second one only worded anew or put elsewhere is not in it twice", async () => {
		const second = "# Haus\n\n## Workshop\n\n1. filters to order\n2. the hinges need oil\n3. fix the gate\n";
		expect(await nights("# Haus\n", "# Haus\n\n- order filters\n- oil the hinges\n", second)).toEqual([MOVED, MOVED, second]);
	});
});

/** Items that small models and people write, some of them nearly the same. */
const PARTS = {
	do: ["call", "email", "write to", "ask"],
	who: ["Anna", "Bernd", "Mario", "Maria", "Paul", "Paula", "Dr. Fuchs"],
	what: ["the trip to the lake", "the rent for January", "the rent for February", "chapter 3", "chapter 13", "sheet A", "sheet B", "the kitchen tap", "the garden fence"],
};
const item = (r: Random) => `${r.pick(PARTS.do)} ${r.pick(PARTS.who)} about ${r.pick(PARTS.what)}`;

it("made-up inboxes of two days with items that are nearly the same: none is lost, and none that was moved comes back", () =>
	each(400, async (r) => {
		const all = Array.from(new Set(r.many(2, 9, () => item(r))));
		const first = all.filter(() => r.chance(2));
		const days: [string, string[]][] = [[FOUR, first], [FIVE, all.filter((i) => !first.includes(i))]];
		const moved = all.filter(() => !r.chance(3));
		const run = new OverlayVault(new FakeVault({ [TOPIC]: "# Haus\n\n- call Clara about the rent for March\n", ...Object.fromEntries(days.map(([path, items]) => [path, items.map((i) => `- ${i}\n`).join("")])) }));
		// The days of the vault are no numbers of an item, and the order is the model's.
		await run.modify(TOPIC, `# Haus\n\n- call Clara about the rent for March\n${[...moved].reverse().map((i) => `- ${i}\n`).join("")}\n## Sources\n\n- [[Daily/2027-01-04]]\n- [[Daily/2027-01-05]]\n`);
		for (const [path, items] of days) if (items.length) await run.modify(path, MOVED);
		const changes = await run.proposals(isDaily);
		for (const [path, items] of days) {
			const after = changes.find((c) => c.path === path)?.after;
			// (Without a change the daily note stays as it is.)
			const stay = after === undefined ? items : after.split("\n").filter((l) => l.startsWith("- ") && !l.startsWith("- Moved")).map((l) => l.slice(2));
			expect(stay, `${path} of ${JSON.stringify(days)}; moved ${JSON.stringify(moved)}`).toEqual(after === undefined && moved.some((i) => items.includes(i)) ? [] : items.filter((i) => !moved.includes(i)));
		}
	}));
