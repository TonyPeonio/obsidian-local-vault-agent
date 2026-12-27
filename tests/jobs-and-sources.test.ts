import { describe, expect, it, vi } from "vitest";
import { addBlockIds, blockIds, blockIdEdits, headingTarget, linkedTargets, matchPassages, newBlockId, paragraphs, passageLink, planCitations, plainText, quotable, timestampSeconds, withPassages, type Paragraph } from "../src/citations";
import { GistCache, cleanGist, gistPrompt, type GistData } from "../src/gists";
import { OllamaError } from "../src/ollama";
import { buildReport, chatTranscript, issueUrl, redact, reportTitle, safeSettings, withChatSection, withDescription, type ReportInfo } from "../src/report";
import { OverlayVault, dailyNotes, dailyNotesBefore, digestPath, digestPrompt, dueJobs, ensureSources, lastScheduled, parseTime, recentNotes, renderDigest, type ScheduleSettings } from "../src/scheduler";
import { FakeOllama, FakeVault } from "./fakes";

/** Exact behaviour of small parts that a careless change breaks without anything looking broken. */

describe("when a scheduled job runs", () => {
	const S: ScheduleSettings = { nightlyDaily: true, nightlyTime: "02:30", weeklyDigest: true, digestDay: 0, digestTime: "18:00", digestFolder: "" };
	const at = (y: number, m: number, d: number, h = 0, min = 0, s = 0) => new Date(y, m - 1, d, h, min, s);

	it("reads a time of day, and nothing that is none", () => {
		expect(["00:00", "2:05", " 23:59 "].map(parseTime)).toEqual([0, 125, 1439]);
		for (const bad of ["24:00", "12:60", "12:99", "1230", "12:5", "x12:30", "12:30x", "12:30 pm", "", "-1:30"]) expect(parseTime(bad), bad).toBeNull();
	});

	it("the last time it was due, at the very minute, before and after it, for every day of the week", () => {
		// 2026-01-04 is a Sunday.
		expect(lastScheduled("daily", at(2026, 1, 5, 2, 30), S)).toEqual(at(2026, 1, 5, 2, 30));
		expect(lastScheduled("daily", at(2026, 1, 5, 2, 29, 59), S)).toEqual(at(2026, 1, 4, 2, 30));
		expect(lastScheduled("digest", at(2026, 1, 4, 18, 0), S)).toEqual(at(2026, 1, 4, 18, 0));
		expect(lastScheduled("digest", at(2026, 1, 4, 17, 59), S)).toEqual(at(2025, 12, 28, 18, 0));
		for (let day = 0; day < 7; day++) {
			const due = lastScheduled("digest", at(2026, 1, 7, 12), { ...S, digestDay: day });
			expect(due?.getDay()).toBe(day);
			expect(at(2026, 1, 7, 12).getTime() - (due?.getTime() ?? 0)).toBeLessThan(7 * 86_400_000);
			expect(due!.getTime()).toBeLessThanOrEqual(at(2026, 1, 7, 12).getTime());
			// A day written as another number of the same day of the week.
			for (const same of [day - 7, day + 7, day + 0.5]) expect(lastScheduled("digest", at(2026, 1, 7, 12), { ...S, digestDay: same })).toEqual(due);
		}
		expect(lastScheduled("daily", at(2026, 1, 5), { ...S, nightlyDaily: false })).toBeNull();
		expect(lastScheduled("digest", at(2026, 1, 5), { ...S, weeklyDigest: false })).toBeNull();
		expect(lastScheduled("daily", at(2026, 1, 5), { ...S, nightlyTime: "25:00" })).toBeNull();
	});

	it("is due once per time, never without a recorded run, and not before a failed one may be tried again", () => {
		const now = at(2026, 1, 5, 12);
		const due = at(2026, 1, 5, 2, 30).getTime();
		expect(dueJobs(now, S, { daily: due - 1 })).toEqual(["daily"]);
		expect(dueJobs(now, S, { daily: due })).toEqual([]);
		expect(dueJobs(now, S, {})).toEqual([]);
		expect(dueJobs(now, S, { daily: 0, digest: 0 })).toEqual(["daily", "digest"]);
		expect(dueJobs(now, S, { daily: 0, digest: 0 }, { daily: { retryAt: now.getTime() + 1, failures: 1 } })).toEqual(["digest"]);
		expect(dueJobs(now, S, { daily: 0 }, { daily: { retryAt: now.getTime(), failures: 1 } })).toEqual(["daily"]);
	});
});

describe("the vault a scheduled job works on", () => {
	const make = () => {
		const base = new FakeVault({ "A.md": "a", "Old/B.md": "b" });
		return { base, v: new OverlayVault(base, (p) => p.startsWith("Old/")) };
	};

	it("keeps every write to itself, finds what it created, and lists it", async () => {
		const { base, v } = make();
		await v.create("New/Gantry.md", "# G\n\n[[A]] #tag");
		await v.modify("A.md", "longer");
		expect([await v.read("New/Gantry.md"), await v.read("A.md")]).toEqual(["# G\n\n[[A]] #tag", "longer"]);
		expect([base.exists("New/Gantry.md"), await base.read("A.md")]).toEqual([false, "a"]);
		for (const name of ["New/Gantry.md", "New/Gantry", "gantry", "[[Gantry]]", " /New/Gantry.md "]) expect(v.resolve(name), name).toBe("New/Gantry.md");
		expect(v.resolve("Nothing")).toBeNull();
		const listed = v.listNotes().map((n) => [n.path, n.basename, n.folder, n.size]);
		expect(listed).toContainEqual(["New/Gantry.md", "Gantry", "New", 15]);
		expect(listed).toContainEqual(["A.md", "A", "", 6]);
		expect((await v.changes()).map((c) => [c.path, c.tool, c.before, c.after])).toEqual([["New/Gantry.md", "create_note", "", "# G\n\n[[A]] #tag"], ["A.md", "edit_note", "a", "longer"]]);
		await v.modify("A.md", "a");
		// Changed and changed back is no change.
		expect((await v.changes()).map((c) => c.path)).toEqual(["New/Gantry.md"]);
		await expect(v.create("A.md", "x")).rejects.toThrow("Already exists");
		await expect(v.modify("None.md", "x")).rejects.toThrow("not found");
	});

	it("a note outside what the job covers is not there: not listed, found, read or written", async () => {
		const { v } = make();
		expect(v.listNotes().map((n) => n.path)).toEqual(["A.md"]);
		expect([v.resolve("B"), v.exists("Old/B.md")]).toEqual([null, false]);
		for (const act of [() => v.read("Old/B.md"), () => v.create("Old/C.md", "x"), () => v.modify("Old/B.md", "x")]) await expect(act()).rejects.toThrow("outside what this scheduled run covers");
	});

	it("daily notes before a day are those of that folder only, by the date in their name", () => {
		const hidden = dailyNotesBefore("/Daily/", "2026-01-10");
		expect(["Daily/2026-01-09.md", "Daily/Notes of 2026-01-09.md"].map(hidden)).toEqual([true, true]);
		expect(["Daily/2026-01-10.md", "Daily/Ideas.md", "Other/2026-01-09.md", "Daily/Old/2026-01-09.md", "2026-01-09.md"].map(hidden)).toEqual([false, false, false, false, false]);
		expect(dailyNotesBefore("", "2026-01-10")("2026-01-09.md")).toBe(true);
	});
});

describe("the sources of a note a scheduled job wrote", () => {
	const topic = (after: string, before = "") => ({ path: "Topics/Belt.md", tool: "create_note" as const, before, after });
	const day = (d: string, after: string, before = "") => ({ path: `Daily/${d}.md`, tool: "edit_note" as const, before, after });
	const sources = (...changes: ReturnType<typeof topic | typeof day>[]) => ensureSources(changes as Parameters<typeof ensureSources>[0], dailyNotes("/Daily/", "Topics"))[0].after;

	it("are the daily notes that point at it since this run, in order, under a heading of their own", () => {
		expect(sources(topic("Text  \n\n"), day("2026-01-02", "[[Topics/Belt|x]]"), day("2026-01-01", "see [[belt.md#Part]]"))).toBe("Text\n\n## Sources\n\n- [[Daily/2026-01-01]]\n- [[Daily/2026-01-02]]\n");
		// A link that was there before, one to another note, and a note the topic names already say nothing new.
		expect(sources(topic("Text"), day("2026-01-01", "[[Belt]] x", "[[Belt]]"), day("2026-01-02", "[[Belts]]"))).toBe("Text");
		expect(sources(topic("Text [[Daily/2026-01-01]]"), day("2026-01-01", "[[Belt]]"))).toBe("Text [[Daily/2026-01-01]]");
		expect(sources(topic("Text"), day("2026-01-01", "[[Belt]]", "[[Belt]]"))).toBe("Text");
	});

	it("join the list that is there", () => {
		expect(sources(topic("Text\n\n## Sources\n\n- [[Daily/2025-12-31]]\n"), day("2026-01-01", "[[Belt]]"))).toBe("Text\n\n## Sources\n\n- [[Daily/2026-01-01]]\n- [[Daily/2025-12-31]]\n");
		expect(sources(topic("Text\n\n## Sources\n- a"), day("2026-01-01", "[[Belt]]"))).toBe("Text\n\n## Sources\n- [[Daily/2026-01-01]]\n- a\n");
		expect(sources(topic("A line about ## Sources"), day("2026-01-01", "[[Belt]]"))).toBe("A line about ## Sources\n\n## Sources\n\n- [[Daily/2026-01-01]]\n");
		// A daily note itself gets none.
		expect(ensureSources([day("2026-01-01", "[[2026-01-02]]"), day("2026-01-02", "x")], dailyNotes("Daily", "")).map((c) => c.after)).toEqual(["[[2026-01-02]]", "x"]);
	});
});

describe("the weekly digest", () => {
	it("covers the seven days up to now, newest first, and names every note", () => {
		const now = new Date(2026, 0, 10, 12);
		const week = 7 * 86_400_000;
		const note = (path: string, mtime: number) => ({ path, basename: path, folder: "", mtime, ctime: 0, size: 1 });
		const notes = [note("start.md", now.getTime() - week), note("before.md", now.getTime() - week - 1), note("now.md", now.getTime()), note("clock.md", now.getTime() + 60_000), note("future.md", now.getTime() + 60_001)];
		expect(recentNotes(notes, now).map((n) => n.path)).toEqual(["clock.md", "now.md", "start.md"]);
		expect(renderDigest("2026-01-10", "\n### A\n\ntext \n", [note("F/now.md", now.getTime())])).toBe("# Weekly digest, week ending 2026-01-10\n\n### A\n\ntext\n\n## Notes changed this week\n\n- [[F/now]] (2026-01-10)\n");
		expect([digestPath("/Digests/", "W"), digestPath("", "W"), digestPath("A/B", "W")]).toEqual(["Digests/Digest W.md", "Digest W.md", "A/B/Digest W.md"]);
		expect(digestPrompt("W", [{ path: "F/a.md", text: "t" }])).toContain("--- F/a ---\nt");
	});
});

describe("the paragraphs of a note", () => {
	const texts = (md: string) => paragraphs(md).map((p) => p.text);

	it("frontmatter, headings, code, tables and lone ids are none; each list item and time is one", () => {
		expect(texts("---\na: 1\n---\nText one\nline two\n\n- item\n- [ ] task\n1) x\n\n```js\ncode\n~~~\n```\nafter\n| a | b |\n|---|---|\nend\n\n^lone-id\n")).toEqual(["Text one\nline two", "- item", "- [ ] task", "1) x", "after", "end"]);
		expect(texts("--- not frontmatter\ntext")).toEqual(["--- not frontmatter\ntext"]);
		expect(texts("---\nnever closed")).toEqual(["---\nnever closed"]);
		expect(texts("[0:05] a\n**[1:02:03]** b\nc")).toEqual(["[0:05] a", "**[1:02:03]** b\nc"]);
		expect(paragraphs("[0:05] a\n**[1:02:03]** b").map((p) => p.timestamp)).toEqual(["0:05", "1:02:03"]);
	});

	it("knows where each stands, under which heading, and its id", () => {
		expect(paragraphs("# A #\n\none\ntwo ^id-1\n\n##   B  \nthree  \n").map(({ start, end, text, heading, blockId }) => ({ start, end, text, heading, blockId }))).toEqual([
			{ start: 2, end: 3, text: "one\ntwo", heading: "A", blockId: "id-1" },
			{ start: 6, end: 6, text: "three", heading: "B", blockId: null },
		]);
		expect(paragraphs("a ^x\r\n\r\nb\r\n").map((p) => [p.text, p.blockId])).toEqual([["a", "x"], ["b", null]]);
		expect(paragraphs("text #tag\n#nospace").map((p) => p.heading)).toEqual([null]);
	});
});

describe("which passages an answer used", () => {
	const NOTE = ["# Motor", "", "The stepper motor needs a torque of two newton metres at the output shaft.", "", "Short.", "", "**[12:05]** We looked at belts, pulleys and their tension.", "", "The pulleys were ordered from the usual supplier in Hamburg last Tuesday morning."].join("\n");
	const found = (answer: string, max?: number) => matchPassages(answer, NOTE, max).map((p) => p.start);

	it("those it quotes, those whose time it names, those it says in other words; in the note's order", () => {
		expect(found("You wrote: “needs a torque of two newton metres”.")).toEqual([2]);
		expect(found("The stepper motor needs a torque of two newton metres at the output shaft.")).toEqual([2]);
		expect(found("At 12:05 it is said.")).toEqual([6]);
		expect(found("At (12:05) it is said; at 1:12:05 nothing.")).toEqual([6]);
		// As a model writes it most: the time, a colon, what was said.
		expect(found("**12:05:** belts")).toEqual([6]);
		expect(found("At 12:06 it is said.")).toEqual([]);
		expect(found("The usual supplier from Hamburg had the pulleys ordered on Tuesday.")).toEqual([8]);
		expect(found("At 12:05: “The pulleys were ordered from the usual supplier” and “needs a torque of two newton metres”.")).toEqual([2, 6, 8]);
		expect(found("At 12:05: “The pulleys were ordered from the usual supplier” and “needs a torque of two newton metres”.", 2)).toEqual([2, 6]);
		// Too little in common.
		expect(found("Pulleys are ordered.")).toEqual([]);
		expect(found("The pulleys and gearwheels were painted yellow by another company from Hamburg yesterday evening.")).toEqual([]);
		expect(found("  ")).toEqual([]);
		expect(matchPassages("Short.", "Short.")).toEqual([]);
	});

	it("reads quotes, times and marks", () => {
		expect(quotable("- Short one. This sentence is long enough to be found again.\n“twenty characters at least”")).toEqual(["twenty characters at least", "this sentence is long enough to be found again."]);
		expect(plainText("> **A** _b_\n>  `c`   “d”")).toBe("a b c d");
		expect(["1:05", "12:05", "1:02:03", " 0:09 "].map(timestampSeconds)).toEqual([65, 725, 3723, 9]);
		for (const bad of ["105", "1:5", "1:05x", "x1:05", "1:2:3"]) expect(timestampSeconds(bad), bad).toBeNull();
	});
});

describe("the links to those passages", () => {
	const p = (over: Partial<Paragraph> = {}): Paragraph => ({ start: 0, end: 0, text: "text", heading: null, blockId: null, timestamp: null, ...over });

	it("an id is new, short and always the same for the same text", () => {
		const taken = new Set(["t1-05"]);
		expect(newBlockId(p({ timestamp: "1:05" }), taken)).toBe("t1-05-2");
		expect(newBlockId(p({ timestamp: "1:05" }), taken)).toBe("t1-05-3");
		const id = newBlockId(p(), new Set());
		expect(id).toMatch(/^c[a-z0-9]{6}$/);
		expect(newBlockId(p(), new Set())).toBe(id);
		expect(newBlockId(p({ text: "other" }), new Set())).not.toBe(id);
		expect(Array.from(blockIds("a ^one\r\n^two\nb ^three  \nx^four\n^five six"))).toEqual(["one", "two", "three"]);
	});

	it("are written at the end of the line, line endings kept, and nowhere else", () => {
		expect(addBlockIds("a  \r\nb\nc", [{ end: 0, id: "x" }, { end: 2, id: "y" }, { end: 3, id: "z" }, { end: -1, id: "w" }])).toBe("a ^x\r\nb\nc ^y");
	});

	it("go to the id, else to the heading, else to the note", () => {
		expect(passageLink("F/Note.md", p({ heading: "A [b] | c#d", timestamp: "1:05" }), "id")).toBe("[[F/Note#^id|Note › 1:05]]");
		expect(passageLink("F/Note.md", p({ heading: "A [b] | c#d" }), null)).toBe("[[F/Note#A b c d|Note › A b c d]]");
		expect(passageLink("Note.md", p({ heading: "[]" }), null)).toBe("[[Note|Note]]");
		expect(passageLink("Note.md", p(), null)).toBe("[[Note|Note]]");
		expect([headingTarget("F/Note.MD", "A | b"), headingTarget("Note.md", "#")]).toEqual(["F/Note#A b", "Note"]);
	});

	it("at most six in all; only a note whose ids were written is linked by them", () => {
		const long = (n: number) => `Paragraph number ${n} speaks about something quite particular.`;
		const content = [1, 2, 3].map(long).join("\n\n");
		const notes = ["A.md", "B.md", "C.md"].map((path) => ({ path, content }));
		const answer = [1, 2, 3].map(long).join("\n");
		const cites = planCitations(answer, notes);
		expect(cites.map((c) => c.path)).toEqual(["A.md", "A.md", "A.md", "B.md", "B.md", "B.md"]);
		expect(cites.every((c) => c.isNew)).toBe(true);
		const edits = blockIdEdits(cites, new Map([["A.md", content]]));
		expect(Array.from(edits.keys())).toEqual(["A.md"]);
		expect(edits.get("A.md")!.split("\n\n").every((l) => / \^c[a-z0-9]{6}$/.test(l))).toBe(true);
		const out = withPassages("Answer.  \n", cites, new Set(["A.md"]));
		expect(out).toMatch(/^Answer\.\n\nPassages: \[\[A#\^c/);
		expect(out).toContain("[[B|B]]");
		expect(out.match(/\[\[B\|B\]\]/g)).toHaveLength(1);
		expect(withPassages("Answer. ", [], new Set())).toBe("Answer. ");
		const own = planCitations(long(1), [{ path: "A.md", content: `${long(1)} ^mine` }]);
		expect([own[0].id, own[0].isNew, blockIdEdits(own, new Map([["A.md", "x"]])).size]).toEqual(["mine", false, 0]);
	});

	it("the notes an answer links to are read outside code, each once, without pictures", () => {
		expect(linkedTargets("[[A]] [[B|b]] [[ A ]] [[C#h]] ![[P.png]] `[[D]]`\n```\n[[E]]\n[[F]]\n```\n[[G]]")).toEqual(["A", "B", "C", "G"]);
	});
});

describe("the one-sentence summaries", () => {
	const LONG = "A note about the gantry and its belts, long enough that the model is asked for a sentence about it.";
	const setup = (script: ConstructorParameters<typeof FakeOllama>[0], notes: Record<string, string>, over: Record<string, unknown> = {}, loaded: GistData | null = null) => {
		const vault = new FakeVault(notes);
		const ollama = new FakeOllama(script);
		const save = vi.fn(async (_: GistData) => {});
		const status = vi.fn();
		const gists = new GistCache(ollama.asClient(), vault, { load: async () => loaded, save }, { getModel: () => "m", isEnabled: () => true, shouldIndex: () => true, onStatus: status, sleep: async () => {}, ...over });
		return { vault, ollama, save, gists, status };
	};

	it("are made one line of 240 characters at most", () => {
		expect(cleanGist("<think>a\nb</think> Summary :  “It is\n about  belts.”")).toBe("It is about belts.");
		expect(cleanGist("The gist: stays")).toBe("The gist: stays");
		expect(cleanGist("x".repeat(240))).toBe("x".repeat(240));
		const cut = cleanGist("word ".repeat(60));
		expect([cut.length <= 240, cut.endsWith("word…")]).toEqual([true, true]);
		expect(gistPrompt("A.md", "x".repeat(10), 10)).toContain("\n\nxxxxxxxxxx\n\n");
		expect(gistPrompt("A.md", "x".repeat(11), 10)).toContain("\n\nxxxxxxxxxx\n[…]\n\n");
	});

	it("only notes that are new, changed or gone since are looked at again; a file that is no list counts as none", async () => {
		const files = (path: string, mtime: number) => ({ [path]: { mtime, gist: "old" } });
		const first = setup([], { "A.md": LONG });
		const mtime = first.vault.listNotes()[0].mtime;
		const same = setup([], { "A.md": LONG }, {}, { version: 1, model: "m", files: files("A.md", mtime) });
		await same.gists.load();
		await same.gists.syncAll();
		expect([same.gists.get("A.md"), same.ollama.requests.length]).toEqual(["old", 0]);
		const changed = setup([{ content: "New." }], { "A.md": LONG }, {}, { version: 1, model: "m", files: { ...files("A.md", mtime - 1), ...files("Gone.md", 1) } });
		await changed.gists.load();
		await changed.gists.syncAll();
		expect([changed.gists.get("A.md"), changed.gists.get("Gone.md"), changed.gists.count]).toEqual(["New.", undefined, 1]);
		for (const broken of [null, {}, { version: 2, files: files("A.md", mtime) }, { version: 1 }, { version: 1, files: "x" }]) {
			const b = setup([{ content: "New." }], { "A.md": LONG }, {}, broken as never);
			await b.gists.load();
			expect(b.gists.count, JSON.stringify(broken)).toBe(0);
			await b.gists.syncAll();
			expect(b.gists.get("A.md")).toBe("New.");
		}
	});

	it("everything is written again when asked to, and nothing at all while they are off", async () => {
		const s = setup([{ content: "One." }, { content: "Two." }], { "A.md": LONG });
		await s.gists.syncAll();
		await s.gists.syncAll(true);
		expect(s.gists.get("A.md")).toBe("Two.");
		expect(s.save).toHaveBeenCalled();
		const off = setup([], { "A.md": LONG }, { isEnabled: () => false });
		await off.gists.syncAll(true);
		off.gists.enqueue("A.md");
		expect([off.ollama.requests.length, off.gists.status().pending]).toEqual([0, 0]);
	});

	it("written again while the model is not at work: the ones there are stay, and are replaced as soon as it is", async () => {
		const s = setup([{ content: "One." }, { content: "Two." }, { error: new OllamaError("Cannot reach Ollama") }, { content: "New one." }, { content: "New two." }], { "A.md": LONG, "B.md": LONG });
		await s.gists.syncAll();
		await s.gists.syncAll(true);
		expect([s.gists.get("A.md"), s.gists.get("B.md")]).toEqual(["One.", "Two."]);
		expect(s.gists.status()).toMatchObject({ done: 0, total: 2, lastError: "Cannot reach Ollama" });
		await s.gists.syncAll();
		expect([s.gists.get("A.md"), s.gists.get("B.md")].sort()).toEqual(["New one.", "New two."]);
		expect(s.gists.status()).toMatchObject({ done: 2, pending: 0, lastError: undefined });
	});

	it("a short note is its own summary; the properties on top are left out of what the model reads", async () => {
		const s = setup([{ content: "One." }, { content: "" }], { "A.md": "Just this.", "B.md": "---\ntags: x\n---\n", "C.md": `---\nsecret: y\n---\n${LONG}`, "D.md": `${LONG}\n---\nx\n---\n` });
		await s.gists.syncAll();
		expect(["A.md", "B.md", "C.md", "D.md"].map((p) => s.gists.get(p))).toEqual(["Just this.", "(empty note)", "One.", "(no gist)"]);
		const asked = s.ollama.requests.map((r) => r.messages[1].content);
		expect(asked).toHaveLength(2);
		expect(asked[0]).not.toContain("secret");
		expect(asked[1]).toContain("---\nx\n---");
	});

	it("a model that cannot switch thinking off is asked without that word, from then on; another failure is shown", async () => {
		const s = setup([{ error: new OllamaError('"m" does not support thinking', 400) }, { content: "One." }, { content: "Two." }], { "A.md": LONG, "B.md": LONG });
		await s.gists.syncAll();
		expect([s.gists.get("A.md"), s.gists.get("B.md")]).toEqual(["One.", "Two."]);
		expect(s.ollama.requests.map((r) => r.think)).toEqual([false, undefined, undefined]);
		const failing = setup([{ error: new Error("I think not") }], { "A.md": LONG });
		await failing.gists.syncAll();
		expect(failing.gists.status()).toMatchObject({ lastError: "I think not", building: false, done: 0 });
		expect(failing.ollama.requests).toHaveLength(1);
	});

	it("waits while the chat works, and tells the page how far it is", async () => {
		let busy = 2;
		const slept: number[] = [];
		const s = setup([{ content: "One." }], { "A.md": LONG }, { isBusy: () => busy-- > 0, sleep: async (ms: number) => void slept.push(ms) });
		await s.gists.syncAll();
		expect(slept).toEqual([2000, 2000]);
		expect(s.gists.get("A.md")).toBe("One.");
		const last = s.status.mock.calls.at(-1)?.[0];
		expect(last).toMatchObject({ enabled: true, building: false, done: 1, total: 1, pending: 0 });
		expect(s.status.mock.calls.some(([x]) => x.building)).toBe(true);
	});
});

describe("a problem report", () => {
	const INFO: ReportInfo = { pluginVersion: "1", obsidianVersion: "2", platform: "Windows", mobile: false, provider: "ollama", serverVersion: "0.1", chatModel: "c", embeddingModel: "e", visionModel: "", installedModels: ["c"], notes: 3, index: "on", otherPlugins: [], settings: { apiKey: "sk-1", instructions: " my own " }, log: [] };

	it("says what is known, and that nothing is where nothing is", () => {
		const full = buildReport(INFO, "  It broke.  ");
		for (const line of ["### What happened\n\nIt broke.\n\n### Environment", "- Local Vault Agent 1, Obsidian 2, Windows\n", "- Provider: ollama 0.1\n", "vision: (chat model if it can see)\n", "- Installed models: c\n", "- Other enabled plugins: (none)\n", "```\n(empty)\n```"]) expect(full).toContain(line);
		expect(full).not.toContain("Last chat");
		const bare = buildReport({ ...INFO, mobile: true, serverVersion: null, visionModel: "v", installedModels: null, otherPlugins: ["a", "b"] }, "", { chat: "  \n" });
		for (const line of ["<!-- What did you do", "Windows (mobile)\n", "- Provider: ollama (not reachable)\n", "vision: v\n", "(server not reachable)", "plugins: a, b\n"]) expect(bare).toContain(line);
		expect(bare).not.toContain("Last chat");
		expect(buildReport({ ...INFO, installedModels: [] }, "x")).toContain("- Installed models: (none)\n");
	});

	it("keeps what the user edited when the description or the chat is added", () => {
		const before = buildReport(INFO, "one");
		const edited = before.replace("- Vault: 3 notes", "- Vault: many notes");
		expect(withDescription(edited, buildReport(INFO, "two"))).toBe(edited.replace("one", "two"));
		expect(withDescription("nothing of it", before)).toBeNull();
		expect(withDescription(edited.replace("### Environment", ""), before)).toBeNull();
		const chat = buildReport(INFO, "one", { chat: "**User:** hi" });
		const added = withChatSection(`${edited}\n\n`, before, chat, true)!;
		expect(added).toContain("many notes");
		expect(added.endsWith("**User:** hi\n\n</details>")).toBe(true);
		expect(withChatSection(added, before, chat, true)).toBe(added);
		expect(withChatSection(added, before, chat, false)).toBe(edited);
		// The user changed the chat itself, and wrote something after it.
		expect(withChatSection(`${added.replace("hi", "hello")}\nMore.`, before, chat, false)).toBe(`${edited}\nMore.`);
		expect(withChatSection(`${added.replace("hi", "hello").replace(/<\/details>$/, "")}`, before, chat, false)).toBeNull();
		expect(withChatSection("nothing of it", before, chat, false)).toBe("nothing of it");
	});

	it("names no key, no name and no words of the user's", () => {
		expect(safeSettings({ apiKey: "sk-1", other: "" })).toEqual({ apiKey: "(set, not shown)", other: "" });
		expect(safeSettings({ apiKey: "" })).toEqual({ apiKey: "(empty)" });
		expect(safeSettings({ list: ["https://a:b@host.example/x?k=1", 5], n: 3 })).toEqual({ list: ["https://host.example/x", 5], n: 3 });
		expect(redact("Bearer   abcdefghijk xoxb-1234567890ab https://h.example?key=1#x ok", {})).toBe("Bearer <redacted> <redacted-key> https://h.example ok");
		expect(redact("in C:\\\\Users\\\\ada\\\\My Vault\\\\a.md and c:/users/ada/my vault/b.md", { vault: "C:\\Users\\ada\\My Vault\\" })).toBe("in <vault>/*.md and <vault>/*.md");
		// A folder name as short as a drive says nothing and is everywhere.
		expect(redact("a/b C:/x", { vault: "C:", home: "/" })).toBe("a/b C:/x");
	});

	it("has a short title and the last chat, cut at its beginning", () => {
		expect(reportTitle("\n  First line  \nsecond")).toBe("First line");
		expect(reportTitle("", " An error ")).toBe("An error");
		expect([reportTitle(""), reportTitle("x".repeat(80)), reportTitle("x".repeat(81))]).toEqual(["Problem report", "x".repeat(80), `${"x".repeat(77)}…`]);
		const messages = [
			{ role: "user", content: "Q\n\n(The user attached a note)" },
			{ role: "assistant", content: " ", tool_calls: [{ function: { name: "read_note" } }] },
			{ role: "tool", content: "Error: no such note", tool_name: "read_note" },
			{ role: "tool", content: "Fine. Error: none" },
			{ role: "assistant", content: "A" },
		];
		const all = "**User:** Q\n- tool call: read_note\n- read_note result: 19 characters — Error: no such note\n- tool result: 17 characters\n**Assistant:** A";
		expect(chatTranscript(messages)).toBe(all);
		expect(chatTranscript(messages, all.length)).toBe(all);
		expect(chatTranscript(messages, 5)).toBe("…:** A");
	});

	it("opens as a page with the text in it, or asks to paste it when it is too long", () => {
		const short = issueUrl("T & t", "b\ud800ody");
		expect(short.copyFirst).toBe(false);
		expect(new URL(short.url).searchParams.get("title")).toBe("T & t");
		expect(new URL(short.url).searchParams.get("body")).toBe("body");
		const long = issueUrl("T", "x".repeat(20_000));
		expect(long.copyFirst).toBe(true);
		expect(new URL(long.url).searchParams.get("body")).toContain("copied to your clipboard");
	});
});
