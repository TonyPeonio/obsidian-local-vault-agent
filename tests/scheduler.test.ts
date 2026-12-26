import { describe, expect, it } from "vitest";
import { OverlayVault, PendingQueue, RETRY_DELAYS_MS, afterRun, dailyNotes, dailyNotesBefore, digestPath, digestPrompt, dueJobs, ensureSources, itemsArrived, lastScheduled, movesTo, parseTime, planPending, recentNotes, withLinesBack, withoutTrace, renderDigest, reviewOrder, type JobRetry, type PendingChange, type ScheduleSettings } from "../src/scheduler";
import { localDate } from "../src/note-lines";
import { FakeVault } from "./fakes";
import { each } from "./random";

const DAILY = dailyNotes("Daily", "Topics");
const S: ScheduleSettings = { nightlyDaily: true, nightlyTime: "02:00", weeklyDigest: true, digestDay: 0, digestTime: "18:00", digestFolder: "Digests" };

describe("schedule", () => {
	it("parses HH:MM", () => {
		expect(parseTime("02:30")).toBe(150);
		expect(parseTime("7:05")).toBe(425);
		expect(parseTime("24:00")).toBeNull();
		expect(parseTime("noon")).toBeNull();
	});

	it("finds the last scheduled nightly time", () => {
		// Wednesday 2026-11-18 01:00 local: the last 02:00 was Tuesday's.
		expect(localDate(lastScheduled("daily", new Date(2026, 10, 18, 1, 0), S)!)).toBe("2026-11-17");
		expect(lastScheduled("daily", new Date(2026, 10, 18, 3, 0), S)!.getHours()).toBe(2);
		expect(localDate(lastScheduled("daily", new Date(2026, 10, 18, 3, 0), S)!)).toBe("2026-11-18");
		expect(lastScheduled("daily", new Date(), { ...S, nightlyDaily: false })).toBeNull();
	});

	it("finds the last scheduled weekly time", () => {
		// 2026-11-18 is a Wednesday; the last Sunday 18:00 was 2026-11-15.
		expect(localDate(lastScheduled("digest", new Date(2026, 10, 18, 12, 0), S)!)).toBe("2026-11-15");
		// On Sunday itself, before 18:00 it is the previous Sunday.
		expect(localDate(lastScheduled("digest", new Date(2026, 10, 22, 17, 0), S)!)).toBe("2026-11-15");
		expect(localDate(lastScheduled("digest", new Date(2026, 10, 22, 18, 30), S)!)).toBe("2026-11-22");
	});

	it("is due once the scheduled time passed since the last run, never without a recorded run", () => {
		const now = new Date(2026, 10, 18, 9, 0);
		expect(dueJobs(now, S, { daily: new Date(2026, 10, 17, 2, 5).getTime(), digest: new Date(2026, 10, 15, 18, 1).getTime() })).toEqual(["daily"]);
		expect(dueJobs(now, S, { daily: new Date(2026, 10, 18, 2, 1).getTime(), digest: new Date(2026, 10, 10).getTime() })).toEqual(["digest"]);
		expect(dueJobs(now, S, {})).toEqual([]);
	});
});

describe("what a nightly run may see and what it leaves behind", () => {
	it("hides daily notes older than its start date from every kind of access", async () => {
		const base = new FakeVault({
			"Daily/2026-08-30.md": "# old\n\n## Capture\n\n- from August",
			"Daily/2026-09-01.md": "# new\n\n## Capture\n\n- from September",
			"Daily/Templates/2026-01-01.md": "a dated note in a subfolder is not a daily note",
			"Projects/2026-01-01 kickoff.md": "a dated note elsewhere",
		});
		const o = new OverlayVault(base, dailyNotesBefore("Daily", "2026-09-01"));
		expect(o.listNotes().map((n) => n.path).sort()).toEqual(["Daily/2026-09-01.md", "Daily/Templates/2026-01-01.md", "Projects/2026-01-01 kickoff.md"]);
		expect(o.exists("Daily/2026-08-30.md")).toBe(false);
		expect(o.resolve("Daily/2026-08-30")).toBeNull();
		await expect(o.read("Daily/2026-08-30.md")).rejects.toThrow(/outside what this scheduled run covers/);
		await expect(o.modify("Daily/2026-08-30.md", "x")).rejects.toThrow(/outside what this scheduled run covers/);
		await o.modify("Daily/2026-09-01.md", "changed");
		expect((await o.changes()).map((c) => c.path)).toEqual(["Daily/2026-09-01.md"]);
	});

	it("adds the Sources a topic note is missing, from the daily notes that say their inbox moved there", () => {
		const daily = (path: string, to: string) => ({ path, tool: "edit_note" as const, before: "## Capture\n\n- stuff", after: `## Capture\n\n- Moved to [[${to}]]` });
		const out = ensureSources(
			[
				{ path: "Topics/Career.md", tool: "create_note", before: "", after: "# Career\n\n- Elkhorn Oil and Gas\n" },
				{ path: "Topics/Immunology.md", tool: "create_note", before: "", after: "# Immunology\n\n- receptors\n\n## Sources\n\n- [[Daily/2026-09-14]]\n" },
				{ path: "Topics/Funding.md", tool: "edit_note", before: "# Funding\n\n## Sources\n\n- [[Daily/2026-08-01]]\n", after: "# Funding\n\n- NDSEG\n\n## Sources\n\n- [[Daily/2026-08-01]]\n" },
				daily("Daily/2026-09-01.md", "Topics/Career"),
				daily("Daily/2026-09-21.md", "Career"),
				daily("Daily/2026-09-14.md", "Topics/Immunology"),
				daily("Daily/2026-09-22.md", "Topics/Funding"),
			],
			DAILY,
		);
		expect(out[0].after).toBe("# Career\n\n- Elkhorn Oil and Gas\n\n## Sources\n\n- [[Daily/2026-09-01]]\n- [[Daily/2026-09-21]]\n");
		// Already complete: untouched.
		expect(out[1].after).toBe("# Immunology\n\n- receptors\n\n## Sources\n\n- [[Daily/2026-09-14]]\n");
		// An existing Sources section gains the day that was missing.
		expect(out[2].after).toBe("# Funding\n\n- NDSEG\n\n## Sources\n\n- [[Daily/2026-09-22]]\n- [[Daily/2026-08-01]]\n");
		// Daily notes are never given a Sources section themselves.
		expect(out.slice(3).every((c) => !c.after.includes("## Sources"))).toBe(true);
	});

	it.each([
		["## Sources", "## Sources\n\n- [[Daily/2026-09-01]]\n"],
		["## Sources\n\n- [[Daily/2026-08-01]]", "## Sources\n\n- [[Daily/2026-09-01]]\n- [[Daily/2026-08-01]]\n"],
		["## Sources\r\n\r\n- [[Daily/2026-08-01]]", "## Sources\r\n\r\n- [[Daily/2026-09-01]]\r\n- [[Daily/2026-08-01]]\r\n"],
		["## Sources of power", "## Sources of power\n\n## Sources\n\n- [[Daily/2026-09-01]]\n"],
		["see [[Daily/2026-09-01 b]]", "see [[Daily/2026-09-01 b]]\n\n## Sources\n\n- [[Daily/2026-09-01]]\n"],
	])("a note that ends in %j gets the day under Sources", (end, wanted) => {
		const nl = end.includes("\r") ? "\r\n" : "\n";
		const day = { path: "Daily/2026-09-01.md", tool: "edit_note" as const, before: "- Moved to [[A]]\n- belt", after: "- Moved to [[A]]" };
		expect(ensureSources([{ path: "Topics/A.md", tool: "edit_note", before: "", after: `# A${nl}${nl}${end}` }, day], DAILY)[0].after).toBe(`# A${nl}${nl}${wanted}`);
	});

	it("leaves a run with nothing to add exactly as it was", () => {
		const changes = [{ path: "Topics/A.md", tool: "create_note" as const, before: "", after: "# A\n" }];
		expect(ensureSources(changes, DAILY)).toEqual(changes);
	});
});

describe("a scheduled run that failed, was stopped or finished", () => {
	// Wednesday 2026-11-18 02:00: the nightly job is due (last run the night before).
	const lastRuns = { daily: new Date(2026, 10, 17, 2, 5).getTime() };
	const at = (h: number, m: number) => new Date(2026, 10, 18, h, m);

	it("is recorded as run only when it finished or was stopped by the user", () => {
		expect(afterRun("done", 1000)).toEqual({ record: true, gaveUp: false });
		expect(afterRun("stopped", 1000)).toEqual({ record: true, gaveUp: false });
		// A success after earlier failures clears them.
		expect(afterRun("done", 1000, { failures: 2, retryAt: 500 })).toEqual({ record: true, gaveUp: false });
		expect(afterRun("failed", 1000).record).toBe(false);
	});

	it("is retried after 5, 15 and 60 minutes, then given up until the next scheduled time", () => {
		expect(RETRY_DELAYS_MS).toEqual([300_000, 900_000, 3_600_000]);
		const start = at(2, 0).getTime();
		const first = afterRun("failed", start);
		expect(first).toEqual({ record: false, retry: { failures: 1, retryAt: start + 300_000 }, gaveUp: false });
		const second = afterRun("failed", first.retry!.retryAt, first.retry);
		expect(second.retry).toEqual({ failures: 2, retryAt: start + 300_000 + 900_000 });
		const third = afterRun("failed", second.retry!.retryAt, second.retry);
		expect(third.retry?.failures).toBe(3);
		expect(third.retry!.retryAt - second.retry!.retryAt).toBe(3_600_000);
		// The fourth failure in a row ends it: recorded, and the user is told once.
		expect(afterRun("failed", third.retry!.retryAt, third.retry)).toEqual({ record: true, gaveUp: true });
	});

	it("stays due while it has not been recorded, but not before its retry time", () => {
		// Before the fix the run was recorded when it started, so a failure was not due again.
		expect(dueJobs(at(2, 1), S, lastRuns)).toEqual(["daily"]);
		const retry: JobRetry = afterRun("failed", at(2, 1).getTime()).retry!;
		expect(dueJobs(at(2, 2), S, lastRuns, { daily: retry })).toEqual([]);
		expect(dueJobs(at(2, 5), S, lastRuns, { daily: retry })).toEqual([]);
		expect(dueJobs(at(2, 6), S, lastRuns, { daily: retry })).toEqual(["daily"]);
		// Once recorded (success, stop or giving up) it is not due until the next night.
		const recorded = { daily: at(2, 7).getTime() };
		expect(dueJobs(at(2, 8), S, recorded)).toEqual([]);
		expect(dueJobs(new Date(2026, 10, 19, 2, 0), S, recorded)).toEqual(["daily"]);
	});

	it("does not hold back the other job", () => {
		const both = { daily: new Date(2026, 10, 17, 2, 5).getTime(), digest: new Date(2026, 10, 10).getTime() };
		const retry: JobRetry = { failures: 1, retryAt: at(9, 30).getTime() };
		expect(dueJobs(at(9, 0), S, both, { daily: retry })).toEqual(["digest"]);
	});
});

describe("OverlayVault", () => {
	it("keeps writes in memory and reports them as changes", async () => {
		const base = new FakeVault({ "Daily/2026-11-17.md": "## Capture\n- idea", "Topics/Old.md": "old" });
		const o = new OverlayVault(base);
		await o.create("Topics/Ideas.md", "# Ideas\n- idea");
		await o.modify("Daily/2026-11-17.md", "## Capture\n- Moved to [[Topics/Ideas]]");
		expect(await o.read("Topics/Ideas.md")).toBe("# Ideas\n- idea");
		expect(o.resolve("Ideas")).toBe("Topics/Ideas.md");
		expect(o.exists("Topics/Ideas.md")).toBe(true);
		expect(o.listNotes().map((n) => n.path)).toContain("Topics/Ideas.md");
		expect(o.getMetadata("Topics/Ideas.md").headings).toEqual(["# Ideas"]);
		// The real vault is untouched.
		expect(base.exists("Topics/Ideas.md")).toBe(false);
		expect(await base.read("Daily/2026-11-17.md")).toBe("## Capture\n- idea");
		expect(await o.changes()).toEqual([
			{ path: "Topics/Ideas.md", tool: "create_note", before: "", after: "# Ideas\n- idea" },
			{ path: "Daily/2026-11-17.md", tool: "edit_note", before: "## Capture\n- idea", after: "## Capture\n- Moved to [[Topics/Ideas]]" },
		]);
	});

	it("refuses moves and deletions, and drops edits that end where they started", async () => {
		const base = new FakeVault({ "A.md": "a" });
		const o = new OverlayVault(base);
		await expect(o.trash()).rejects.toThrow(/scheduled run/);
		await expect(o.rename()).rejects.toThrow(/scheduled run/);
		await expect(o.create("A.md", "x")).rejects.toThrow(/Already exists/);
		await o.modify("A.md", "b");
		await o.modify("A.md", "a");
		expect(await o.changes()).toEqual([]);
	});
});

describe("a run while changes of the one before still wait for review", () => {
	const TOPIC = "Topics/Robots.md";
	const day = (n: number) => `Daily/2026-12-${n}.md`;
	/** What the job does with one daily note: its item goes to the topic note, a link stays. */
	const move = async (vault: OverlayVault, from: string, item: string) => {
		if (vault.exists(TOPIC)) await vault.modify(TOPIC, `${await vault.read(TOPIC)}- ${item}\n`);
		else await vault.create(TOPIC, `# Robots\n\n- ${item}\n`);
		await vault.modify(from, "## Capture\n- Moved to [[Topics/Robots]]\n");
	};
	const run = async (base: FakeVault, q: PendingQueue, since: string, work: (v: OverlayVault) => Promise<void>) => {
		const o = new OverlayVault(base, dailyNotesBefore("Daily", since));
		await o.startFrom(q.list(), DAILY);
		await work(o);
		q.add("daily", await o.changes((id) => q.fate(id)));
	};
	/** Approves all of the queue. */
	const approve = async (base: FakeVault, q: PendingQueue) => {
		for (const c of reviewOrder(q.list(), DAILY)) {
			const plan = await planPending(c, base);
			if (!plan.ok) throw new Error(plan.reason);
			await (c.tool === "create_note" ? base.create(c.path, plan.after) : base.modify(c.path, plan.after));
		}
	};

	it.each([
		["a topic note that is there", { [TOPIC]: "# Robots\n\n" }],
		["one that the first run made", {}],
	])("nothing that was moved is lost: %s", async (_what, topic: Record<string, string>) => {
		const base = new FakeVault({ ...topic, [day(20)]: "## Capture\n- belt snapped\n", [day(24)]: "## Capture\n- new motor\n" });
		const q = new PendingQueue();
		await run(base, q, "2026-12-19", (v) => move(v, day(20), "belt snapped"));
		// Four nights later the first day is out of its sight.
		await run(base, q, "2026-12-23", async (v) => {
			expect(await v.read(TOPIC)).toContain("- belt snapped");
			await expect(v.read(day(20))).rejects.toThrow();
			await move(v, day(24), "new motor");
		});
		expect(q.list().map((c) => c.path).sort()).toEqual([day(20), day(24), TOPIC].sort());
		await approve(base, q);
		expect(await base.read(TOPIC)).toBe("# Robots\n\n- belt snapped\n- new motor\n");
		expect(await base.read(day(20))).toContain("Moved to");
	});

	it("an edit of the user's between the runs, elsewhere in the note, stands in nobody's way", async () => {
		const base = new FakeVault({ [TOPIC]: "# Robots\n\nintro\n\n## Notes\n\n- one\n", [day(20)]: "## Capture\n- belt\n", [day(21)]: "## Capture\n- motor\n" });
		const q = new PendingQueue();
		await run(base, q, "2026-12-18", (v) => move(v, day(20), "belt"));
		await base.modify(TOPIC, "# Robots\n\nintro, written anew\n\n## Notes\n\n- one\n");
		await run(base, q, "2026-12-19", (v) => move(v, day(21), "motor"));
		await approve(base, q);
		expect(await base.read(TOPIC)).toBe("# Robots\n\nintro, written anew\n\n## Notes\n\n- one\n- belt\n- motor\n");
	});

	it("what it leaves as it was is not queued a second time", async () => {
		const base = new FakeVault({ [day(20)]: "## Capture\n- belt\n" });
		const q = new PendingQueue();
		await run(base, q, "2026-12-18", (v) => move(v, day(20), "belt"));
		const ids = q.list().map((c) => c.id);
		await run(base, q, "2026-12-18", async () => {});
		expect(q.list().map((c) => c.id)).toEqual(ids);
	});

	it("a change that no longer fits the note is not built on", async () => {
		const base = new FakeVault({ [TOPIC]: "- one\n" });
		const o = new OverlayVault(base);
		const waiting: PendingChange = { id: 1, job: "daily", path: TOPIC, tool: "edit_note", before: "- two\n", after: "- 2\n", summary: "", time: 1 };
		await o.startFrom([waiting, { ...waiting, path: "Gone.md" }], DAILY);
		expect(o.unfit).toEqual([TOPIC, "Gone.md"]);
		expect(await o.read(TOPIC)).toBe("- one\n");
		expect(await o.changes()).toEqual([]);
	});

	it("a daily note whose items were in a change that no longer fits still has them for the run", async () => {
		const base = new FakeVault({ [TOPIC]: "- one\n", [day(20)]: "- belt\n", [day(21)]: "- motor\n" });
		const o = new OverlayVault(base);
		const w = (id: number, path: string, before: string, after: string): PendingChange => ({ id, job: "daily", path, tool: "edit_note", before, after, summary: "", time: 1 });
		await o.startFrom([w(1, day(20), "- belt\n", "- Moved to [[Robots]]\n"), w(2, day(21), "- motor\n", "- Moved to [[Motors]]\n"), w(3, TOPIC, "- two\n", "- two\n- belt\n")], DAILY);
		expect([await o.read(day(20)), await o.read(day(21)), await o.read(TOPIC)]).toEqual(["- belt\n", "- Moved to [[Motors]]\n", "- one\n"]);
	});

	it("a change built on a waiting one still knows where the items of that one went", async () => {
		const base = new FakeVault({ [day(21)]: "- belt\n- oil\n" });
		const q = new PendingQueue();
		q.add("daily", [{ path: day(21), tool: "edit_note", before: "- belt\n", after: "- Moved to [[Topics/Robots]]\n", earlier: ["shed"] }]);
		for (const fate of ["waiting", "written"] as const) {
			const o = new OverlayVault(base);
			await o.startFrom(q.list(), DAILY);
			await o.modify(day(21), "- Moved to [[Motors]]\n");
			const [change] = await o.changes(() => fate);
			expect(change.earlier).toEqual(fate === "waiting" ? ["topics/robots", "shed"] : undefined);
			expect(["Topics/Robots.md", "Topics/Motors.md", "Shed.md", "Other.md"].map((path) => movesTo(change, path))).toEqual([fate === "waiting", true, fate === "waiting", false]);
		}
		// It is kept over a restart; one that was written by hand and cannot be read is not taken for a change.
		const again = new PendingQueue();
		again.load(JSON.parse(JSON.stringify([...q.toJSON(), { ...q.list()[0], earlier: "shed" }, { ...q.list()[0], earlier: [1] }])));
		expect(again.list()).toEqual(q.list());
	});

	it.each([
		["the note it names got something", "- belt", "- Moved to [[Robots]]", [TOPIC], true],
		["another note did", "- belt", "- Moved to [[Robots]]", ["Topics/Motors.md"], false],
		["one of the two it names did", "- belt\n- oil", "- Moved to [[Robots]], [[Motors]]", [TOPIC], false],
		["both did", "- belt\n- oil", "- Moved to [[Robots]], [[Topics/Motors]]", [TOPIC, "Topics/Motors.md"], true],
		["the day it names is no place", "- belt", "- Moved to [[Robots]] on [[2026-12-20]], see [[Daily/2026-12-19]]", [TOPIC], true],
		["nothing was taken out", "- belt", "- belt, see [[Robots]]", [], true],
		["the line was there from another night", "- Moved to [[Robots]]\n- belt", "- Moved to [[Robots]]", [TOPIC], true],
		["it was, and nothing came to the note", "- Moved to [[Robots]]\n- belt", "- Moved to [[Robots]]", ["Topics/Motors.md"], false],
		["no note is named, and something was written", "- belt", "- done", [TOPIC], true],
		["no note is named, and nothing was written", "- belt", "- done", [], false],
	])("items have arrived: %s", (_what, before, after, got, arrived) => {
		expect(itemsArrived({ before, after }, got, DAILY)).toBe(arrived);
	});

	it("a daily note's change is not proposed when its items got nowhere", async () => {
		const base = new FakeVault({ [TOPIC]: "# Robots\n", "Motors.md": "m\n", [day(19)]: "- a\n", [day(20)]: "- belt\n", [day(21)]: "- motor\n", [day(22)]: "- oil\n" });
		const o = new OverlayVault(base);
		await o.startFrom([{ id: 1, job: "daily", path: TOPIC, tool: "edit_note", before: "# Robots\n", after: "# Robots\n- belt\n", summary: "", time: 1 }], DAILY);
		await o.modify(day(19), "- Moved to [[Nowhere]]\n");
		await o.modify(day(20), "- Moved to [[Robots]]\n");
		await o.modify("Motors.md", "m\n- motor\n");
		await o.modify(day(21), "- Moved to [[Motors]]\n");
		const paths = async (fate: "waiting" | "written" | "gone") => (await o.proposals(DAILY, () => fate)).map((c) => c.path);
		// What an earlier night proposed and still waits, or was written, counts too.
		expect([await paths("waiting"), await paths("written"), await paths("gone")]).toEqual([[day(20), "Motors.md", day(21)], [day(20), "Motors.md", day(21)], ["Motors.md", day(21)]]);
		await base.trash("Motors.md");
		expect(await paths("waiting")).toEqual([day(20)]);
	});

	it.each([
		// Written anew by the model, as it was asked to.
		["call the dentist Monday 14:00", "Dentist appointment: Monday at 14:00 (to call)", true],
		["book the flight", "- Flight booking", true],
		["[ ] buy a 12 V supply", "- 12 V supply, still to buy", true],
		["the gantry motors skip at 3000", "Gantry: the motor skips from 3000 on", true],
		["const speed = 9600;", "```js\nconst speed = 9600;\n```", true],
		["```", "", true],
		["### Morning", "", true],
		["---", "", true],
		["9", "7 of 9", true],
		["9", "7 of 8", false],
		["call the plumber", "call the dentist", false],
		["prune the apple tree", "# Garden\n\n- tulips", false],
		["日本語のメモ", "別のメモ", false],
		["see https://example.org/a", "https://example.org/a, to be seen", true],
	])("the item %j in %j: found %s", (item, text, found) => {
		expect(withoutTrace([item], text)).toEqual(found ? [] : [item]);
	});

	it("an item is told from one that is nearly the same, wherever the words of both stand", () => {
		const [anna, bernd] = ["email Anna about the trip costs", "email Bernd about the trip costs"];
		const left = (text: string, single: string[] = [], items = [bernd], beside = [anna, bernd]) => withoutTrace(items, text, single, beside);
		// Line by line it is Anna's as little as Bernd's; together it is hers.
		expect(left("# Trip costs\n- write an email\n- Anna knows")).toEqual([bernd]);
		expect(left("# Trip costs\n- write an email\n- Bernd knows")).toEqual([]);
		expect(left(`- ${anna}\n- ${bernd}`, [], [anna, bernd])).toEqual([]);
		expect(left("- email Anna and Bernd about the trip costs", [], [anna, bernd])).toEqual([]);
		// Her name in a line about something else is no trace of her item.
		expect(left(`- ${bernd}\n- Anna has the key of the shed`, [], [anna])).toEqual([anna]);
		// Nor is a line that stood there before, unless it says all of it.
		expect(left("", [`- ${anna}`], [bernd], [bernd])).toEqual([bernd]);
		expect(left("", ["- email to Bernd: costs of the trip"], [bernd], [bernd])).toEqual([]);
		expect(left("", ["delta gamma beta alpha, and more"], ["alpha beta gamma delta"])).toEqual([]);
		expect(left("", ["alpha beta gamma delta"], ["alpha beta gamma delta zeta"])).toEqual(["alpha beta gamma delta zeta"]);
	});

	it("a picture is there when it is shown or linked, and other forms of a word are the word", () => {
		expect(withoutTrace(["![[plan.png]]"], "see [[Files/Plan.png|the plan]]")).toEqual([]);
		expect(withoutTrace(["![](img/plan.png)"], "![[plan.png]]")).toEqual([]);
		expect(withoutTrace(["![[plan.png]]"], "the plan is no png yet")).toEqual(["![[plan.png]]"]);
		expect(withoutTrace(["![](img/plan.png)"], "the plan is no png yet")).toEqual(["![](img/plan.png)"]);
		expect(withoutTrace(["Anna is arriving"], "Anna will arrive")).toEqual([]);
		expect(withoutTrace(["Reise nach Rom"], "die Reisen nach Rom")).toEqual([]);
	});

	it("code is there only when nearly all of each line is", () => {
		const code = (line: string) => `\`\`\`sh\n${line}\n\`\`\``;
		const line = "rsync --delete photos backup";
		expect(withoutTrace([code(line)], code(line))).toEqual([]);
		expect(withoutTrace([code(line)], code("rsync photos backup"))).toEqual([code(line)]);
		expect(withoutTrace([code(line)], "", [line])).toEqual([]);
		expect(withoutTrace([code(line)], "", ["rsync photos backup"])).toEqual([code(line)]);
	});

	it("items come back below the line that took their place, also behind code and at the very end", () => {
		expect(withLinesBack({ before: "```\na\n```\n- belt\n- oil\n## Log\n", after: "```\na\n```\n- Moved to [[X]]\n## Log\n" }, ["oil"])).toBe("```\na\n```\n- Moved to [[X]]\n- oil\n## Log\n");
		expect(withLinesBack({ before: "## Capture\n- oil", after: "## Capture" }, ["oil"])).toBe("## Capture\n- oil");
		expect(withLinesBack({ before: "## Capture\n\n- oil", after: "## Capture\n" }, ["oil"])).toBe("## Capture\n\n- oil");
	});

	it.each([
		["## Capture\n\n- belt\n- oil\n- cat\n", "## Capture\n\n- Moved to [[Robots]]\n", ["oil"], "## Capture\n\n- Moved to [[Robots]]\n- oil\n"],
		["## Capture\n\n- belt\n- oil\n\n## Log\n\n- up at 7\n", "## Capture\n\n- Moved to [[Robots]]\n\n## Log\n\n- up at 7\n", ["oil"], "## Capture\n\n- Moved to [[Robots]]\n- oil\n\n## Log\n\n- up at 7\n"],
		// Nothing was put in their place.
		["## Capture\n\n- belt\n- oil\n\n## Log\n", "## Capture\n\n## Log\n", ["oil"], "## Capture\n\n- oil\n## Log\n"],
		["- belt\r\n  - [ ] oil\r\n", "- Done\r\n", ["oil"], "- Done\r\n  - [ ] oil\r\n"],
		["- belt\n- oil", "", ["belt", "oil"], "- belt\n- oil\n"],
		["- belt", "- Done", [], "- Done"],
	])("in %j → %j the items %j stay: %j", (before, after, items, wanted) => {
		expect(withLinesBack({ before, after }, items)).toBe(wanted);
	});

	it.each([
		["the same", "```bash\nsort -u a.txt\nwc -l a.txt\n```", true],
		["with another language", "```shell\nsort -u a.txt\nwc -l a.txt\n```", true],
		["without a language", "    ```\n    sort -u a.txt\n    wc -l a.txt\n    ```", true],
		["one of its lines", "```bash\nsort -u a.txt\n```", false],
		["only its name", "```bash\n```", false],
	])("a block of code is in a note when each of its lines is: %s", (_what, text, found) => {
		const block = "```bash\nsort -u a.txt\nwc -l a.txt\n```";
		expect(withoutTrace([block], text)).toEqual(found ? [] : [block]);
	});

	describe("what a model did with an inbox, and what of it has to stay in the daily note", () => {
		const DAILY = "Daily/2026-12-20.md";
		/** The daily note after a run that wrote `topic` into Topics/Garden and made `after` of the daily note. */
		const night = async (before: string, after: string, topic: string, had = "# Garden\n") => {
			const base = new FakeVault({ [DAILY]: before, "Topics/Garden.md": had });
			const over = new OverlayVault(base);
			await over.modify("Topics/Garden.md", `${had}${topic}`);
			await over.modify(DAILY, after);
			const change = (await over.proposals(dailyNotes("Daily", "Topics"))).find((c) => c.path === DAILY);
			return change?.after ?? "(nothing is changed)";
		};

		it("a line that says where an item went is not the item", async () => {
			const before = "## Capture\n\n- order 50 tulip bulbs from Dietz by Friday\n- the hose leaks at the second joint\n";
			for (const [told, where] of [["[[Topics/Garden]]", "a link"], ["Topics/Garden", "the name alone"]]) {
				const after = await night(before, `## Capture\n\n- Moved tulip bulb order (Dietz) to ${told}\n- Moved hose leak to ${told}\n`, "- the hose leaks at the second joint\n");
				expect(after, where).toContain("- order 50 tulip bulbs from Dietz by Friday");
				expect(after, where).not.toContain("- the hose leaks at the second joint");
			}
			expect(await night("- call Mira about the oil, her number is 0171 2233445\n- belt broke\n", "- call Mira (oil, number)\n- Moved to [[Topics/Garden]]\n", "- belt broke\n")).toContain("0171 2233445");
		});

		it("an item about the topic itself is not in the line that says where it went", async () => {
			const bulbs = "- order garden bulbs from Dietz, the red ones only";
			const hose = "- the hose leaks at the second joint";
			for (const told of ["Moved garden bulbs order (Dietz) to [[Topics/Garden]]", "Moved garden bulbs order (Dietz) to Topics/Garden", "Moved bulbs order (Dietz) to Garden", "Garden bulbs from Dietz (order) → [[Topics/Garden]]", "Garden bulbs from Dietz (order) → Topics/Garden", "Garden bulbs from Dietz (order) → Garden", "Garden bulbs from Dietz (order) → Topics", "Bulbs order (Dietz) -> Garden", "Bestellung bulbs order (Dietz) nach Garden.", "Bulbs order (Dietz) (Garden)"])
				for (const line of ["", "- Moved to [[Topics/Garden]]\n"]) {
					// (The line of an earlier night: the link is no new one then.)
					const after = await night(`## Capture\n\n${line}${bulbs}\n${hose}\n`, `## Capture\n\n${line}- ${told}\n- Moved hose leak to [[Topics/Garden]]\n`, `${hose}\n`);
					expect(after, told + line).toContain(bulbs);
					expect(after, told + line).not.toContain(hose);
				}
		});

		it("nor in one that names a topic note the run did not write", async () => {
			const base = new FakeVault({ [DAILY]: "- order tulip bulbs from Dietz, the red ones only\n- the gantry belt is loose\n", "Topics/Garden.md": "# Garden\n", "Topics/Robots.md": "# Robots\n" });
			for (const told of ["Moved tulip bulbs order (Dietz) to Topics/Garden", "Tulip bulbs from Dietz (order) → Garden"]) {
				const over = new OverlayVault(base);
				await over.modify("Topics/Robots.md", "# Robots\n\n- the gantry belt is loose\n");
				await over.modify(DAILY, `- ${told}\n- Moved gantry belt to Topics/Robots\n`);
				const after = (await over.proposals(dailyNotes("Daily", "Topics"))).find((c) => c.path === DAILY)?.after;
				expect(after, told).toContain("- order tulip bulbs from Dietz, the red ones only");
				expect(after, told).not.toContain("- the gantry belt is loose");
			}
		});

		it("a note called by one letter is named only by that letter alone, and a folder in a folder by its own name", async () => {
			const night2 = async (topic: string, before: string, line: string) => {
				const base = new FakeVault({ [DAILY]: `- ${before}\n- belt broke\n`, [topic]: "# x\n" });
				const over = new OverlayVault(base);
				await over.modify(topic, "# x\n\n- belt broke\n");
				await over.modify(DAILY, `- ${line}\n- Moved to [[${topic.replace(".md", "")}]]\n`);
				return (await over.proposals(dailyNotes("Daily", "Notes/Topics"))).find((c) => c.path === DAILY)?.after.split("\n").includes(`- ${before}`) ?? false;
			};
			const C = "Notes/Topics/C.md";
			// It says where the item went: the item is not there any more.
			expect(await night2(C, "learn pointers from the old book", "C: learn pointers (old book)")).toBe(true);
			expect(await night2(C, "learn the C pointers from the old book", "Learn pointers from the old book: C")).toBe(true);
			expect(await night2(C, "learn pointers from the old book", "Topics: learn pointers (old book)")).toBe(true);
			// It is the item in other words, with a "c" in some of them.
			expect(await night2(C, "learn the C pointers from the old book", "learn C pointers (old book)")).toBe(false);
			expect(await night2(C, "read the chapter on logic today", "read today: the chapter on logic")).toBe(false);
			expect(await night2(C, "read my notes on logic today", "read today my notes about logic")).toBe(false);
		});

		it("a word of an item within the line that says where another went is not the item", async () => {
			// Lines without the sign of a list, and code of one short word.
			expect(await night("tulips\nbelt broke\n", "Moved to [[Topics/tulips]] and [[Topics/Garden]]\n", "- belt broke\n")).not.toBe("Moved to [[Topics/tulips]] and [[Topics/Garden]]\n");
			expect(await night("garden\nthe hose leaks\n", "Moved to Topics/garden\n", "- the hose leaks\n", "# Plants\n")).toBe("Moved to Topics/garden\ngarden\n");
			for (const code of ["ls", "gard", "Moved", "to"]) expect(await night(`- belt broke\n\`\`\`sh\n${code}\n\`\`\`\n`, "- Moved to [[Topics/gardens]], see [[Topics/Garden]] and tools\n".replace("[[Topics/gardens]], see ", ""), "- belt broke\n", "# Plants\n"), code).toContain(`\`\`\`sh\n${code}\n\`\`\``);
		});

		it("what was only added to where it stood stays as it is", async () => {
			const before = "- belt broke\ntulips\n- oil\n```sh\nls\n```\n";
			const after = "- belt broke, see [[Topics/Garden]]\ntulips (red)\n- [x] oil\n- Moved to [[Topics/Garden]]\n```sh\nls -la\n```\n";
			expect(await night(before, after, "- something\n")).toBe(after);
		});

		it("whatever is moved and however the model says so, every item is in the topic note or still in the daily one", () =>
			each(400, async (r) => {
				const pool = [
					"hand in essay1 for Dr. Fuchs", "hand in essay2 for Dr. Fuchs", "read chapter 3", "read chapter 4", "read chapter 34", "call Martin about the garden fence", "call Martha about the garden fence",
					"https://github.com/foo/bar", "https://github.com/foo/bar/issues/12", "bug: https://github.com/foo/bar/issues/1", "![[plan.png]]", "![[floor plan.png]]", "see ![[plan 2.png]] for the garden wall",
					"garden chairs", "order garden bulbs from Dietz", "order bulbs from Dietz for the topics", "the hose leaks", "Moved the hose to the shed", "tulips", "topics for Monday",
				];
				const items = r.many(1, 6, () => r.pick(pool)).filter((item, i, all) => all.indexOf(item) === i);
				const moved = items.filter(() => r.chance(2));
				const sign = r.pick(["- ", "- [ ] ", "* ", ""]);
				const lines = (list: string[], mark: string) => list.map((item) => `${mark}${item}\n`).join("");
				// What a model says of an item it takes out: a few of its words, or none, and where it went.
				const about = (item: string) => item.split(" ").filter(() => !r.chance(3)).join(" ");
				const told = r.pick([
					() => "- Moved to [[Topics/Garden]]\n",
					() => items.map((item) => `- Moved ${about(item)} to [[Topics/Garden]]\n`).join(""),
					() => items.map((item) => `- Moved ${about(item)} to Topics/Garden\n`).join(""),
					() => items.map((item) => `- ${about(item)} → Garden\n`).join(""),
					() => items.map((item) => `- ${about(item)}: Garden\n`).join(""),
					() => "- Done\n",
					() => "",
				])();
				const earlier = r.chance(3) ? "- Moved to [[Topics/Garden]]\n" : "";
				const before = `## Capture\n\n${earlier}${lines(items, sign)}\n## Log\n\n- up at 7\n`;
				const after = await night(before, `## Capture\n\n${earlier}${told}\n## Log\n\n- up at 7\n`, lines(moved, "- "));
				if (after === "(nothing is changed)") return;
				const daily = after.split("\n");
				// (With something behind it, "tulips: Garden", it is still there in full.)
				const stands = (item: string) => daily.some((l) => l.replace(/^[-*] (?:\[.\] )?/, "").startsWith(item));
				for (const item of items) expect(moved.includes(item) || stands(item), `${item}\n${before}→\n${after}\nmoved: ${moved.join(", ")}`).toBe(true);
				// And none of those that were moved stands in both.
				for (const item of moved) expect(daily.includes(sign + item), `${item} twice\n${after}`).toBe(false);
			}));

		it("an item that was worded anew where it stood does not come back", async () => {
			expect(await night("- call Mira about the oil\n- belt broke\n", "- call Mira because of the oil\n- Moved to [[Topics/Garden]]\n", "- belt broke\n")).toBe("- call Mira because of the oil\n- Moved to [[Topics/Garden]]\n");
		});

		it.each([
			["a screenshot", "- ![[Pasted image 20261220101010.png]]", "- ![[Pasted image 20261220184512.png]]"],
			["a picture with an address", "- ![](img/tulip%20one.png)", "- ![](img/tulip%20two.png)"],
			["a video", "- https://www.youtube.com/watch?v=dQw4w9WgXcQ", "- https://www.youtube.com/watch?v=kkQ9TmWn1pA"],
			["a video with words", "- how to prune: https://youtu.be/dQw4w9WgXcQ", "- how to prune: https://youtu.be/kkQ9TmWn1pA"],
			["a name", "- call Martin", "- call Martha"],
			["a name in one that is the same otherwise", "- email Anna about the trip to the lake", "- email Bernd about the trip to the lake"],
			["a thing in one that is the same otherwise", "- ask Mira for the belt of the gantry", "- ask Mira for the oil of the gantry"],
			["a word with a number", "- hand in essay1", "- hand in essay2"],
			["one with more around it", "- hand in essay1 for Dr. Fuchs by Monday", "- hand in essay2 for Dr. Fuchs by Monday"],
			["a number", "- read chapter 3", "- read chapter 4"],
			["a longer number", "- pay invoice 1177", "- pay invoice 117"],
			["a page below it", "- https://github.com/foo/bar/issues/12", "- https://github.com/foo/bar"],
			["a page above it", "- https://github.com/foo/bar", "- https://github.com/foo/bar/issues/12"],
			["a file whose name ends the same", "- ![[floor plan.png]]", "- ![[plan.png]]"],
			["an address with brackets", "- https://en.wikipedia.org/wiki/Mercury_(planet)", "- https://en.wikipedia.org/wiki/Mercury_(element)"],
			["an address with an apostrophe", "- https://en.wikipedia.org/wiki/Newton's_laws", "- https://en.wikipedia.org/wiki/Newton's_method"],
		])("%s is not taken for another one that is like it", async (_what, moved, forgotten) => {
			expect(await night(`## Capture\n\n${moved}\n${forgotten}\n`, "## Capture\n\n- Moved to [[Topics/Garden]]\n", `${moved}\n`)).toBe(`## Capture\n\n- Moved to [[Topics/Garden]]\n${forgotten}\n`);
			expect(await night(`## Capture\n\n${moved}\n${forgotten}\n`, "## Capture\n\n- Moved to [[Topics/Garden]]\n", `${moved}\n${forgotten}\n`)).toBe("## Capture\n\n- Moved to [[Topics/Garden]]\n");
		});

		it("the properties of the note are no items, and nothing is put between them", async () => {
			const head = "---\nprocessed: true\nmood: 4\n---\n";
			const before = "---\nprocessed: false\nmood: 4\n---\n## Capture\n\n- belt broke\n- ask Mira about oil\n";
			expect(await night(before, `${head}## Capture\n\n- Moved to [[Topics/Garden]]\n`, "- belt broke\n- ask Mira about oil\n")).toBe(`${head}## Capture\n\n- Moved to [[Topics/Garden]]\n`);
			expect(await night(before, `${head}## Capture\n\n- Moved to [[Topics/Garden]]\n`, "- belt broke\n")).toBe(`${head}## Capture\n\n- Moved to [[Topics/Garden]]\n- ask Mira about oil\n`);
			// The line "Moved to" stood there already: the only new line is the one in the properties.
			const second = before.replace("- belt", "- Moved to [[Topics/Garden]]\n- belt");
			expect(await night(second, `${head}## Capture\n\n- Moved to [[Topics/Garden]]\n`, "- belt broke\n")).toBe(`${head}## Capture\n\n- Moved to [[Topics/Garden]]\n- ask Mira about oil\n`);
			expect(withLinesBack({ before: "---\na: 1\n---\n- belt\n", after: "---\na: 1\n---\n" }, ["belt"])).toBe("---\na: 1\n---\n- belt\n");
		});

		it("nothing is put into a block of code", async () => {
			const code = "```py\nvalve = open(3)\nsleep(20)\n```\n";
			const log = "\n## Log\n\n- up at 7\n";
			const noted = code.replace("sleep(20)", "sleep(20)  # seconds");
			expect(await night(`- belt broke\n\n${code}${log}`, `- Moved to [[Topics/Garden]]\n\n${noted}${log}`, "- belt broke\n")).toBe(`- Moved to [[Topics/Garden]]\n\n${noted}${log}`);
			const other = code.replace("sleep(20)", "sleep(30)");
			expect(await night(`- belt broke\n\n${code}${log}`, `- Moved to [[Topics/Garden]]\n\n${other}${log}`, "- belt broke\n")).toBe(`- Moved to [[Topics/Garden]]\n\n${other}${code}${log}`);
			expect(withLinesBack({ before: "```\nerror 17\n```\n- belt\n- oil\n", after: "```\nerror 17\n```\n" }, ["oil"])).toBe("```\nerror 17\n```\n- oil\n");
		});

		it("a block of code whose remark is gone has not arrived", async () => {
			const block = "```bash\n# only with the main tap shut, or the hose bursts\n./water.sh\n```\n";
			expect(await night(`- belt broke\n${block}`, "- Moved to [[Topics/Garden]]\n", "- belt broke\n```bash\n./water.sh\n```\n")).toContain("# only with the main tap shut");
			expect(await night(`- belt broke\n${block}`, "- Moved to [[Topics/Garden]]\n", `- belt broke\n${block}`)).toBe("- Moved to [[Topics/Garden]]\n");
		});
	});

	it.each([
		["the whole block", "- sort\n```py\na.sort()\n```\n- oil\n", "- Moved to [[X]]\n", ["```py\na.sort()\n```"], "- Moved to [[X]]\n```py\na.sort()\n```\n"],
		["without the indentation of the item it was in", "- sort\n    ```py\n    if a:\n        b()\n    ```\n", "- Moved to [[X]]\n", ["```py\nif a:\nb()\n```"], "- Moved to [[X]]\n```py\nif a:\n    b()\n```\n"],
		["with it, when the item stays too", "- sort\n  ```py\n  a\n  ```\n", "- Moved to [[X]]\n", ["sort", "```py\na\n```"], "- Moved to [[X]]\n- sort\n  ```py\n  a\n  ```\n"],
		["and no single line of one", "```py\na\n```\n", "- Moved to [[X]]\n", ["```py", "a", "```"], "- Moved to [[X]]\n"],
	])("a block of code comes back as one: %s", (_what, before, after, items, wanted) => {
		expect(withLinesBack({ before, after }, items)).toBe(wanted);
	});

	it.each([
		// The nightly prompt gathers code in a note of its own. What becomes of it there does not leave half a block here.
		["the block got another language", "```python\nnumbers.sort(reverse=True)\n```", []],
		["the block lost its language", "```\nnumbers.sort(reverse=True)\n```", []],
		["the block was forgotten", "Sort numbers: see the docs.", ["```py", "numbers.sort(reverse=True)", "```"]],
	])("the daily note keeps whole blocks: %s", async (_what, text, stays) => {
		const base = new FakeVault({ [day(20)]: "## Capture\n\n- sort numbers\n\n```py\nnumbers.sort(reverse=True)\n```\n\n## Log\n\n- up at 7\n" });
		const o = new OverlayVault(base);
		await o.create("Code.md", `# Code\n\nSort numbers\n\n${text}\n`);
		await o.modify(day(20), "## Capture\n\n- Moved to [[Code]]\n\n## Log\n\n- up at 7\n");
		expect((await o.proposals(DAILY)).find((c) => c.path === day(20))?.after).toBe(["## Capture", "", "- Moved to [[Code]]", ...stays, "", "## Log", "", "- up at 7", ""].join("\n"));
	});

	it("the common words of a long note are no trace of an item, but one line that says it is", async () => {
		const house = "# House\n\n- call the landlord on Monday\n- the kitchen needs paint\n- Tuesday is bin day\n- the sink was replaced\n- boiler: serviced in May by Fuchs\n";
		const base = new FakeVault({ "House.md": house, [day(20)]: "- call the plumber on Tuesday about the kitchen sink\n- Fuchs serviced the boiler in May\n- order a filter\n" });
		const o = new OverlayVault(base);
		await o.modify("House.md", `${house}- a filter has to be ordered\n`);
		await o.modify(day(20), "- Moved to [[House]]\n");
		expect((await o.proposals(DAILY)).find((c) => c.path === day(20))?.after).toBe("- Moved to [[House]]\n- call the plumber on Tuesday about the kitchen sink\n");
		// In a note that is new, the words may be spread over its lines.
		const other = new OverlayVault(base);
		await other.create("Plumber.md", "# Plumber\n\n- call on Tuesday\n- kitchen: the sink\n");
		await other.modify(day(20), "- Moved to [[Plumber]]\n- Fuchs serviced the boiler in May\n- order a filter\n");
		expect((await other.proposals(DAILY)).find((c) => c.path === day(20))?.after).toBe("- Moved to [[Plumber]]\n- Fuchs serviced the boiler in May\n- order a filter\n");
	});

	it("an item that was ticked or worded anew in its place does not come back beside itself", async () => {
		const items = "- [ ] call Bernhard about the fees\n- [ ] ask Mira for the oil\n- [ ] buy a belt\n- drill\n";
		const base = new FakeVault({ [TOPIC]: "# Robots\n", [day(20)]: items });
		const after = async (text: string) => {
			const o = new OverlayVault(base);
			await o.modify(TOPIC, "# Robots\n\n- belt: to buy\n");
			await o.modify(day(20), text);
			return (await o.proposals(DAILY)).find((c) => c.path === day(20))?.after;
		};
		const kept = "- [x] call Bernhard about the fees\n- Ask Mira for the oil.\n- Moved to [[Robots]]\n- [ ] drill\n";
		expect(await after(kept)).toBe(kept);
		// A line that tells of several items is none of them, and one that names a note is no item.
		expect(await after("- Moved belt, drill, Mira and Bernhard to [[Robots]]\n")).toBe("- Moved belt, drill, Mira and Bernhard to [[Robots]]\n- [ ] call Bernhard about the fees\n- [ ] ask Mira for the oil\n- drill\n");
		expect(await after("- Moved to [[Drill]] and [[Robots]]\n")).toBeUndefined();
	});

	it("an item the run wrote nowhere stays in its daily note, the others go", async () => {
		const base = new FakeVault({ [TOPIC]: "# Robots\n", [day(20)]: "## Capture\n\n- the belt is too loose\n- ask Mira about the oil\n" });
		const o = new OverlayVault(base);
		await o.modify(TOPIC, "# Robots\n\n- Belt: too loose\n");
		await o.modify(day(20), "## Capture\n\n- Moved to [[Robots]]\n");
		expect((await o.proposals(DAILY)).find((c) => c.path === day(20))?.after).toBe("## Capture\n\n- Moved to [[Robots]]\n- ask Mira about the oil\n");
		// When the line does not say where the items went, the change does.
		await o.create("Oil.md", "ask Mira about oil\n");
		await o.modify(day(20), "## Capture\n\n- Done\n");
		const done = (await o.proposals(DAILY)).find((c) => c.path === day(20))!;
		expect([done.after, done.earlier]).toEqual(["## Capture\n\n- Done\n", ["topics/robots", "oil"]]);
		expect(["Oil.md", TOPIC, "Other.md"].map((path) => movesTo({ ...done, after: "- Moved to [[Other 2]]" }, path))).toEqual([true, true, false]);
		// Only those that got something: a note the run also wrote is not among them.
		await o.create("Cats.md", "# Cats\n\nfeed them at 7\n");
		expect((await o.proposals(DAILY)).find((c) => c.path === day(20))?.earlier).toEqual(["topics/robots", "oil"]);
		await o.modify("Cats.md", "# Cats\n\nask Mira about oil\n");
		await o.modify(day(20), "## Capture\n\n- Moved to [[Cats]] and [[Robots]]\n");
		// All is said by the links now.
		expect((await o.proposals(DAILY)).find((c) => c.path === day(20))?.earlier).toBeUndefined();
		// With no trace of any there is nothing to propose for it.
		await o.modify("Cats.md", "# Cats\n");
		await o.modify("Oil.md", "nothing\n");
		await o.modify(TOPIC, "# Robots\n\n- something else entirely\n");
		await o.modify(day(20), "## Capture\n");
		expect((await o.proposals(DAILY)).map((c) => c.path)).toEqual([TOPIC, "Oil.md", "Cats.md"]);
	});

	it("what the user writes while the run goes on is no part of its change", async () => {
		const base = new FakeVault({ [TOPIC]: "# Robots\n\nintro\n\n## Notes\n\n- one\n" });
		const o = new OverlayVault(base);
		await o.modify(TOPIC, "# Robots\n\nintro\n\n## Notes\n\n- one\n- belt\n");
		await base.modify(TOPIC, "# Robots\n\nintro, written anew\n\n## Notes\n\n- one\n");
		await o.modify(TOPIC, "# Robots\n\nintro\n\n## Notes\n\n- one\n- belt\n- motor\n");
		const q = new PendingQueue();
		q.add("daily", await o.changes());
		await approve(base, q);
		expect(await base.read(TOPIC)).toBe("# Robots\n\nintro, written anew\n\n## Notes\n\n- one\n- belt\n- motor\n");
	});

	it("of a change that was turned down while the run went on, only what the run added is proposed", async () => {
		const long = "# Robots\n\n- one\n- two\n- three\n- four\n";
		const base = new FakeVault({ [TOPIC]: long, [day(21)]: "d\n" });
		const w = { job: "daily" as const, summary: "", time: 1 };
		for (const [added, left] of [["# Robots\n\n- motor\n- one\n- two\n- three\n- four\n- belt\n", []], ["# Robots\n\n- one\n- two\n- three\n- four\n- belt, mended\n", [TOPIC, "New.md"]]] as const) {
			const o = new OverlayVault(base);
			await o.startFrom([{ ...w, id: 1, path: TOPIC, tool: "edit_note", before: long, after: `${long}- belt\n` }, { ...w, id: 2, path: "New.md", tool: "create_note", before: "", after: "n\n" }], DAILY);
			await o.modify(TOPIC, added);
			if (left.length) await o.modify("New.md", "n\nand more\n");
			const changes = await o.changes(() => "gone");
			expect(o.left).toEqual(left);
			expect(changes).toEqual(left.length ? [] : [{ path: TOPIC, tool: "edit_note", before: long, after: "# Robots\n\n- motor\n- one\n- two\n- three\n- four\n" }]);
		}
	});

	it("what is approved, made or deleted while the run goes on is taken as it is then", async () => {
		const base = new FakeVault({ "A.md": "a\n" });
		const o = new OverlayVault(base);
		await o.startFrom([{ id: 1, job: "daily", path: TOPIC, tool: "create_note", before: "", after: "- belt\n", summary: "", time: 1 }], DAILY);
		await o.modify(TOPIC, "- belt\n- motor\n");
		await o.modify("A.md", "b\n");
		await o.create("New.md", "from the run\n");
		await base.create(TOPIC, "- belt\n");
		await base.trash("A.md");
		await base.create("New.md", "from the user\n");
		expect(await o.changes(() => "written")).toEqual([
			{ path: TOPIC, tool: "edit_note", before: "- belt\n", after: "- belt\n- motor\n" },
			{ path: "New.md", tool: "create_note", before: "", after: "from the run\n" },
		]);
		expect(o.left).toEqual(["A.md"]);
		expect(o.listNotes().map((n) => n.path).sort()).toEqual(["New.md", TOPIC]);
	});

	it("a note is found where the run put it, by its path, a link or its name", async () => {
		const base = new FakeVault({ "Work/Gantry.md": "g", [day(20)]: "d" });
		const o = new OverlayVault(base, dailyNotesBefore("Daily", "2026-12-24"));
		await o.create("Topics/New Motor.md", "m");
		expect(o.fileAt("topics/new motor.md")).toBe("Topics/New Motor.md");
		expect(o.fileAt("work/gantry.md")).toBe("Work/Gantry.md");
		expect(o.linkTarget("New Motor#Data", "Work/Gantry.md")).toBe("Topics/New Motor.md");
		expect(o.linkTarget("Gantry", "Topics/New Motor.md")).toBe("Work/Gantry.md");
		expect(o.linkTarget("2026-12-20", "Work/Gantry.md")).toBeNull();
		expect([o.fileAt(day(20)), o.resolve(day(20)), o.exists(day(20))]).toEqual([null, null, false]);
		const none = new Set<string>();
		expect([o.hasOwnName("Work/Gantry.md", none), o.hasOwnName("Else/New Motor.md", none), o.hasOwnName("Else/New Motor.md", new Set(["Topics/New Motor.md"]))]).toEqual([true, false, true]);
	});

	it("a daily note is shown after the notes its items move to", () => {
		const c = (path: string, job: "daily" | "digest" = "daily"): PendingChange => ({ id: 1, job, path, tool: "edit_note", before: "", after: "", summary: "", time: 1 });
		expect(reviewOrder([c("Daily/1.md"), c("Topics/B.md"), c("Daily/2026/2.md"), c("Topics/A.md")], DAILY).map((x) => x.path)).toEqual(["Topics/B.md", "Topics/A.md", "Daily/1.md", "Daily/2026/2.md"]);
		// The digest can lie among the daily notes; it is none.
		expect(reviewOrder([c("Daily/Digest 1.md", "digest"), c("Topics/A.md")], DAILY).map((x) => x.path)).toEqual(["Daily/Digest 1.md", "Topics/A.md"]);
	});

	it.each([
		["- belt", "- Moved to [[Topics/Robots]]", true],
		["- belt", "- Moved to [[robots|there]]", true],
		["- belt", "- Moved to [there](Topics/Robots.md)", true],
		["- belt", "- Moved to [there](<../My%20Topics/Robots.md>)", false],
		// The line of an earlier move is still there, and new items stood under it.
		["- Moved to [[Topics/Robots]]\n- motor", "- Moved to [[Topics/Robots]]", true],
		["see [[Topics/Robots]]\n- belt", "see [[Topics/Robots]]", true],
		// Nothing was taken out.
		["see [[Topics/Robots]]\n\n- belt", "see [[Topics/Robots]]\n- belt, mended", false],
		["- belt", "- belt\n- see [[Topics/Robots]]", false],
		["- belt", "- Moved to [[Topics/Robots 2]]", false],
		["see [[Topics/Robots 2]]\n- belt", "see [[Topics/Robots 2]]\n- Moved to [[Topics/Robots]]", true],
	])("%j → %j may move items to the note: %s", (before, after, moves) => {
		expect(movesTo({ before, after }, TOPIC)).toBe(moves);
	});

	it.each([
		["Daily", "Topics", "Daily/2026-12-20.md daily/2026-12-20.MD Daily/Sunday.md Daily/2026/12/2026-12-20.md", "Topics/1.md Dailys/2026-12-20.md Daily/Templates/Day.md 2026-12-20.md"],
		["Daily", "Daily/Topics", "Daily/2026-12-20.md Daily/2026/2026-12-20.md", "Daily/Topics/Robots 2.md Daily/Topics/x/2026.md"],
		["Notes", "Notes", "Notes/2026-12-20.md", "Notes/Robots.md"],
		["", "", "2026-12-20.md 2026/12/2026-12-20.md 20.12.2026.md", "Robots.md|Digest 2026-12-20.md|2026-12-20 Meeting.md|R2.md"],
	])("with the daily notes in %j and the topics in %j", (daily, topics, yes, no) => {
		const isDaily = dailyNotes(`/${daily}/`, topics);
		const list = (s: string) => s.split(s.includes("|") ? "|" : / (?=\S+\.md)/i);
		expect(list(yes).filter((p) => !isDaily(p))).toEqual([]);
		expect(list(no).filter(isDaily)).toEqual([]);
	});

	it("when a note's change is gone, so are those of the daily notes whose items it held, in one step", () => {
		const q = new PendingQueue();
		const seen = [] as number[];
		q.add("daily", [
			{ path: TOPIC, tool: "edit_note", before: "a", after: "b" },
			{ path: day(20), tool: "edit_note", before: "- belt", after: "- Moved to [[Robots]]" },
			{ path: day(21), tool: "edit_note", before: "- motor", after: "- Moved to [[Motors]]" },
			{ path: "Topics/Motors.md", tool: "edit_note", before: "x", after: "see [[Robots]]" },
		]);
		q.add("digest", [{ path: "Daily/Digest.md", tool: "edit_note", before: "x", after: "[[Robots]] moved on" }]);
		q.onChange(() => seen.push(q.size));
		expect(q.dropMovesTo(TOPIC, DAILY).map((c) => c.path)).toEqual([day(20)]);
		expect(q.dropMovesTo("Topics/None.md", DAILY)).toEqual([]);
		expect(q.list().map((c) => c.path)).toEqual([TOPIC, day(21), "Topics/Motors.md", "Daily/Digest.md"]);
		expect(seen).toEqual([4]);
		const [topic, moved] = q.list();
		q.remove(topic.id, true);
		q.remove(moved.id);
		expect([topic.id, moved.id, q.list()[0].id].map((id) => q.fate(id))).toEqual(["written", "gone", "waiting"]);
	});
});

describe("PendingQueue and planPending", () => {
	it("queues, replaces a job's older change to the same note, and round-trips through JSON", () => {
		const q = new PendingQueue();
		let events = 0;
		q.onChange(() => events++);
		q.add("daily", [{ path: "A.md", tool: "edit_note", before: "1", after: "2" }], 10);
		q.add("daily", [{ path: "A.md", tool: "edit_note", before: "2", after: "3" }], 20);
		expect(q.size).toBe(1);
		expect(q.list()[0]).toMatchObject({ before: "2", after: "3", summary: "Nightly: process my daily notes: edit A.md", time: 20 });
		const copy = new PendingQueue();
		copy.load(JSON.parse(JSON.stringify(q.toJSON())));
		expect(copy.list()).toEqual(q.list());
		copy.add("digest", [{ path: "B.md", tool: "create_note", before: "", after: "x" }]);
		expect(copy.list()[1].id).toBe(q.list()[0].id + 1);
		q.remove(q.list()[0].id);
		expect(q.size).toBe(0);
		expect(events).toBe(3);
	});

	it("applies a change onto a note edited elsewhere since, refuses overlaps and stale creates", async () => {
		const before = "# Day\n\n## Capture\n- idea one\n\n## Log\n- slept\n";
		const after = "# Day\n\n## Capture\n- Moved to [[Topics/Ideas]]\n\n## Log\n- slept\n";
		const vault = new FakeVault({ "D.md": before.replace("- slept", "- slept\n- ran 5k") });
		const q = new PendingQueue();
		const [edit] = q.add("daily", [{ path: "D.md", tool: "edit_note", before, after }]);
		const plan = await planPending(edit, vault);
		expect(plan).toMatchObject({ ok: true });
		if (plan.ok) expect(plan.after).toContain("- Moved to [[Topics/Ideas]]\n\n## Log\n- slept\n- ran 5k");

		await vault.modify("D.md", before.replace("- idea one", "- idea one, edited"));
		expect(await planPending(edit, vault)).toMatchObject({ ok: false });

		const [create] = q.add("digest", [{ path: "Digests/W.md", tool: "create_note", before: "", after: "x" }]);
		expect(await planPending(create, vault)).toMatchObject({ ok: true, after: "x" });
		await vault.create("Digests/W.md", "mine");
		expect(await planPending(create, vault)).toMatchObject({ ok: false, reason: expect.stringMatching(/created in the meantime/) });
	});
});

describe("digest", () => {
	it("picks the week's notes, writes the prompt and the note", () => {
		const now = new Date(2026, 10, 18, 18, 0);
		const day = 86_400_000;
		const notes = [
			{ path: "A.md", basename: "A", folder: "", mtime: now.getTime() - 1 * day, ctime: 0, size: 1 },
			{ path: "B.md", basename: "B", folder: "", mtime: now.getTime() - 10 * day, ctime: 0, size: 1 },
			{ path: "P/C.md", basename: "C", folder: "P", mtime: now.getTime() - 2 * day, ctime: 0, size: 1 },
		];
		const recent = recentNotes(notes, now);
		expect(recent.map((n) => n.path)).toEqual(["A.md", "P/C.md"]);
		expect(digestPrompt("2026-11-18", [{ path: "P/C.md", text: "chess" }])).toContain("--- P/C ---\nchess");
		expect(digestPath("Digests/", "2026-11-18")).toBe("Digests/Digest 2026-11-18.md");
		expect(digestPath("", "2026-11-18")).toBe("Digest 2026-11-18.md");
		const note = renderDigest("2026-11-18", "### Projects\n- x [[A]]", recent);
		expect(note).toMatch(/^# Weekly digest, week ending 2026-11-18\n\n### Projects/);
		expect(note).toContain("## Notes changed this week\n\n- [[A]] (2026-11-17)\n- [[P/C]] (2026-11-16)");
	});
});
