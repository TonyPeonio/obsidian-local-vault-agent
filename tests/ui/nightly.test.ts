import { afterEach, describe, expect, it } from "vitest";
import { localDate } from "../../src/note-lines";
import { each, type Random } from "../random";
import { PLUGIN_DIR, startPlugin, stopPlugin, until, type Reply, type StartOptions, type Started } from "./app";

/**
 * The nightly job and the review of what it made, in the whole plugin, with a scripted model. An
 * item moves from the inbox of a daily note to a topic note in two changes, and each can be turned
 * down, no longer fit, or come while something else is going on. The one rule: an item that was in
 * a note is in a note afterwards, whatever happened in between.
 */

const T = "Topics/Garden.md";
const O = "Topics/Shed.md";
const day = (back: number) => localDate(new Date(Date.now() - back * 86_400_000));
const dayNote = (back: number) => `Daily/${day(back)}.md`;
const inbox = (...items: string[]) => `## Capture\n\n${items.map((i) => `- ${i}\n`).join("")}`;
const moved = (...to: string[]) => inbox(`Moved to ${to.map((x) => `[[${x.replace(/\.md$/, "")}]]`).join(", ")}`);

/** A change that waits in the queue. */
const edit = (path: string, before: string, after: string, over: object = {}) => ({ path, tool: "edit_note", before, after, ...over });

async function open(o: StartOptions & { waiting?: object[]; daily?: string | null }): Promise<Started> {
	const { waiting = [], daily = "Daily", ...rest } = o;
	const files = {
		...rest.files,
		...(daily === null ? {} : { ".obsidian/daily-notes.json": JSON.stringify({ folder: daily }) }),
		...(waiting.length ? { [`${PLUGIN_DIR}/pending.json`]: JSON.stringify(waiting.map((x, i) => ({ id: i + 1, job: "daily", summary: "earlier night", time: 1000, ...x }))) } : {}),
	};
	const p = await startPlugin({ ...rest, files });
	await until("the queue", () => p.plugin.pending.size === waiting.length);
	if (daily) await until("the daily folder", () => (p.plugin as any).dailyFolder === daily);
	return p;
}

const append = (path: string, content: string): Reply => ({ tool: "append_to_note", args: { path, content } });
const capture = (path: string, new_text: string): Reply => ({ tool: "replace_section", args: { path, heading: "Capture", new_text } });
/** The two steps of a night: the item goes to the topic note, and the inbox says where. */
const moves = (from: string, to: string, item: string): Reply[] => [append(to, `- ${item}`), capture(from, `- Moved to [[${to.replace(/\.md$/, "")}]]`)];

/** Runs the nightly job; `meanwhile` happens after its last change and before it ends. */
async function night(p: Started, replies: Reply[], meanwhile?: () => unknown): Promise<void> {
	let go = () => {};
	const wait = new Promise<void>((r) => (go = r));
	p.server.replies = [...replies, { content: "All of it is compiled.", wait } as Reply];
	const asked = p.server.chats.length;
	const run = (p.plugin as any).runJob("daily", false) as Promise<void>;
	await until("the job's last step", () => p.server.chats.length === asked + replies.length + 1);
	await meanwhile?.();
	go();
	await run;
}

type Answer = "Approve" | "Reject";

/** Walks the review to its end; returns the notes that were shown, in order. */
async function review(p: Started, answer: (path: string) => Answer | Promise<Answer> = () => "Approve"): Promise<string[]> {
	const shown: string[] = [];
	let over = p.plugin.pending.size === 0;
	const done = over ? Promise.resolve() : p.plugin.reviewPending().then(() => void (over = true));
	for (;;) {
		await until("a dialog or the end", () => over || p.dialog);
		if (over) break;
		const text = p.dialog!.modalEl.textContent ?? "";
		const path = p.plugin.pending.list().map((c) => c.path).concat(shown).find((x) => text.includes(x)) ?? text.slice(0, 80);
		shown.push(path);
		const dialog = p.dialog;
		await p.click(await answer(path));
		await until("the next", () => over || p.dialog !== dialog);
	}
	await done;
	return shown;
}

/** An edit made by the user, or a note they make. */
const put = (p: Started, path: string, text: string) => (p.app.text(path) === null ? p.app.addNote(path, text) : p.app.edit(path, text));
const queued = (p: Started) => p.plugin.pending.list().map((c) => c.path);
const count = (text: string | null, what: string) => (text ?? "").split(what).length - 1;

afterEach(stopPlugin);

describe("what the user does while the job runs", () => {
	it("what they write in a note the job changes stays, also when nothing of it is shown", async () => {
		const d = dayNote(0);
		const p = await open({ notes: { [T]: "# Garden\n\nintro\n\n## Beds\n\n- roses\n", [d]: `${inbox("prune apple", "buy twine", "north bed is dry")}\n## Log\n- breakfast\n` } });
		await night(p, moves(d, T, "prune apple, buy twine, north bed is dry"), () => {
			p.app.edit(d, `${p.app.text(d)}- call the plumber\n`);
			p.app.edit(T, p.app.text(T)!.replace("intro", "intro, written anew at noon"));
		});
		await review(p);
		expect(p.app.text(d)).toBe(`${moved(T)}\n## Log\n- breakfast\n- call the plumber\n`);
		expect(p.app.text(T)!.split(/\n+/).slice(0, 5)).toEqual(["# Garden", "intro, written anew at noon", "## Beds", "- roses", "- prune apple, buy twine, north bed is dry"]);
	});

	it("nor is it lost in a note an earlier change waits for", async () => {
		const [old, d] = [dayNote(4), dayNote(1)];
		const garden = "# Garden\n\nintro\n\n## Beds\n\n- roses\n";
		const p = await open({ notes: { [T]: garden, [old]: inbox("tulips"), [d]: inbox("prune apple") }, waiting: [edit(T, garden, `${garden}- tulips\n`), edit(old, inbox("tulips"), moved(T))] });
		await night(p, moves(d, T, "prune apple"), () => p.app.edit(T, garden.replace("intro", "intro, written anew")));
		await review(p);
		expect(p.app.text(T)!.split(/\n+/).slice(0, 6)).toEqual(["# Garden", "intro, written anew", "## Beds", "- roses", "- tulips", "- prune apple"]);
		expect([p.app.text(old), p.app.text(d)]).toEqual([moved(T), moved(T)]);
	});

	it.each(["renamed", "deleted"])("when the note the items were to go to is %s, they stay in the daily note", async (how) => {
		const d = dayNote(1);
		const p = await open({ notes: { [T]: "# Garden\n", [d]: inbox("prune apple", "twine") } });
		await night(p, moves(d, T, "prune apple, twine"), () => (how === "deleted" ? p.app.fileManager.trashFile(p.app.file(T)) : p.app.fileManager.renameFile(p.app.file(T), "Topics/Kitchen garden.md")));
		expect(queued(p)).toEqual([]);
		expect(p.app.text(d)).toBe(inbox("prune apple", "twine"));
	});

	const waiting = (): StartOptions & { waiting: object[] } => ({
		notes: { [T]: "# Garden\n\n- roses\n", [dayNote(4)]: inbox("tulips"), [dayNote(1)]: inbox("prune apple") },
		waiting: [edit(T, "# Garden\n\n- roses\n", "# Garden\n\n- roses\n- tulips\n"), edit(dayNote(4), inbox("tulips"), moved(T))],
	});

	it("a review whose dialog is open when the job ends writes nothing twice", async () => {
		const p = await open(waiting());
		let reviewing: Promise<string[]> | undefined;
		let answer = (_: Answer) => {};
		await night(p, moves(dayNote(1), T, "prune apple"), async () => {
			reviewing = review(p, () => new Promise<Answer>((r) => (answer = r)));
			await p.dialogWith(T);
		});
		await until("the newer change", () => p.plugin.pending.list().some((c) => c.path === T && c.after.includes("prune apple")));
		answer("Approve");
		expect(await reviewing).toEqual([T]);
		// Nothing was written, and that was said; the daily note waits with it.
		expect(p.app.text(T)).toBe("# Garden\n\n- roses\n");
		expect(p.notices.some((n) => n.startsWith(`${T}: a job that has just ended`))).toBe(true);
		await review(p);
		expect([count(p.app.text(T), "tulips"), count(p.app.text(T), "prune apple")]).toEqual([1, 1]);
		expect([p.app.text(dayNote(4)), p.app.text(dayNote(1))]).toEqual([moved(T), moved(T)]);
	});

	it("a change that is turned down does not come back with the job's next one", async () => {
		const p = await open(waiting());
		await night(p, moves(dayNote(1), T, "prune apple"), () => review(p, () => "Reject"));
		await review(p);
		expect([count(p.app.text(T), "tulips"), count(p.app.text(T), "prune apple")]).toEqual([0, 1]);
		expect([p.app.text(dayNote(4)), p.app.text(dayNote(1))]).toEqual([inbox("tulips"), moved(T)]);
	});

	it("a change that is approved is not proposed again", async () => {
		const p = await open(waiting());
		await night(p, moves(dayNote(1), T, "prune apple"), () => review(p));
		await review(p);
		expect([count(p.app.text(T), "tulips"), count(p.app.text(T), "prune apple")]).toEqual([1, 1]);
	});
});

describe("an item leaves its daily note only when it got into the other note", () => {
	it("a change 0.17.0 left waiting, whose items were lost from the topic note's, takes nothing out of the daily note", async () => {
		const [old, d] = [dayNote(4), dayNote(3)];
		const p = await open({ notes: { [T]: "# Garden\n", [old]: inbox("tulips from Anna"), [d]: inbox("prune apple") }, waiting: [edit(old, inbox("tulips from Anna"), moved(T)), edit(T, "# Garden\n", "# Garden\n- prune apple\n"), edit(d, inbox("prune apple"), moved(T))] });
		await review(p, () => "Approve");
		expect(p.app.text(old)).toBe(inbox("tulips from Anna"));
		expect(p.app.text(d)).toBe(moved(T));
		expect(p.app.text(T)).toContain("- prune apple");
		expect(p.notices.join("\n")).toContain(`${old} stays as it is`);
	});

	it("also when that note's change no longer fits and a later night writes to the note", async () => {
		const [old, d] = [dayNote(5), dayNote(1)];
		const garden = "# Garden\n\nThe list so far.\n- roses\n";
		const p = await open({ notes: { [T]: garden, [old]: inbox("tulips from Anna"), [d]: inbox("prune apple") }, waiting: [edit(T, garden, `${garden}- tulips from Anna\n`), edit(old, inbox("tulips from Anna"), moved(T))] });
		p.app.edit(T, garden.replace("roses", "white roses"));
		await night(p, moves(d, T, "prune apple"));
		expect(queued(p).sort()).toEqual([d, T].sort());
		await review(p);
		expect([p.app.text(old), p.app.text(d)]).toEqual([inbox("tulips from Anna"), moved(T)]);
	});

	it.each([
		["a link to it in the log", "## Log\n- an hour in the [[Topics/Garden]]\n\n", ""],
		["a link to a note whose name begins the same", "## Log\n- cleaned the [[Topics/Garden tools]]\n\n", ""],
		["the line of an earlier night in the inbox", "", "- Moved to [[Topics/Garden]]\n"],
	])("with %s", async (_what, log, earlier) => {
		const d = dayNote(1);
		const before = `${log}## Capture\n\n${earlier}- prune apple\n- twine\n`;
		const p = await open({ notes: { [T]: "# Garden\n", [d]: before }, waiting: [edit(T, "# Garden\n", "# Garden\n- prune apple, twine\n"), edit(d, before, `${log}${moved(T)}`)] });
		expect(await review(p, () => "Reject")).toEqual([T]);
		expect([p.app.text(d), queued(p)]).toEqual([before, []]);
	});

	it("with daily notes in folders by year", async () => {
		const d = `Daily/${day(1).slice(0, 4)}/${day(1)}.md`;
		const p = await open({ notes: { [T]: "# Garden\n", [d]: inbox("prune apple") }, waiting: [edit(d, inbox("prune apple"), moved(T)), edit(T, "# Garden\n", "# Garden\n- prune apple\n")] });
		expect(await review(p, () => "Reject")).toEqual([T]);
		expect(p.app.text(d)).toBe(inbox("prune apple"));
	});

	it("also when Obsidian is quit between the two dialogs", async () => {
		const d = dayNote(1);
		const notes = { [T]: "# Garden\n", [O]: "# Shed\n", [d]: inbox("prune apple", "twine") };
		const p = await open({ notes, waiting: [edit(T, "# Garden\n", "# Garden\n- prune apple\n"), edit(O, "# Shed\n", "# Shed\n- twine\n"), edit(d, notes[d], moved(T, O))] });
		void p.plugin.reviewPending();
		await p.dialogWith(T);
		await p.click("Reject");
		await p.dialogWith(O);
		const saved = await until("the saved queue", () => {
			const list = JSON.parse(p.app.hidden.get(`${PLUGIN_DIR}/pending.json`) as string) as { path: string }[];
			return list.length === 1 && list;
		});
		expect(saved.map((c) => c.path)).toEqual([O]);
	});

	it("notes at the top of the vault are no daily notes: each is shown, and a digest is never held back", async () => {
		const d = `${day(1)}.md`;
		const digest = `Digest ${day(0)}.md`;
		const p = await open({
			daily: null,
			notes: { "Robots.md": "# Robots\n", "Motors.md": "# Motors\n", [d]: inbox("oil") },
			waiting: [
				edit(d, inbox("oil"), moved("Motors.md")),
				edit("Robots.md", "# Robots\n", "# Robots\n- belt\n"),
				edit("Motors.md", "# Motors\n", "# Motors\n- oil; see [[Robots]]\n"),
				edit(digest, "", "- [[Robots]] moved on\n", { job: "digest", tool: "create_note" }),
			],
		});
		expect(await review(p, (path) => (path === "Robots.md" ? "Reject" : "Approve"))).toEqual(["Robots.md", "Motors.md", digest, d]);
		expect([p.app.text("Motors.md"), p.app.text(digest), p.app.text(d)]).toEqual(["# Motors\n- oil; see [[Robots]]\n", "- [[Robots]] moved on\n", moved("Motors.md")]);
	});

	it("undoing the last batch takes back a topic note together with every daily note whose items it held", async () => {
		const p = await open({
			notes: { [T]: "# Garden\n", [dayNote(4)]: inbox("tulips"), [dayNote(1)]: inbox("prune apple") },
			waiting: [edit(T, "# Garden\n", "# Garden\n- tulips\n"), edit(dayNote(4), inbox("tulips"), moved(T))],
		});
		await night(p, moves(dayNote(1), T, "prune apple"));
		await review(p);
		const back = () => p.app.text(T) === "# Garden\n" && [4, 1].every((n) => !p.app.text(dayNote(n))!.includes("Moved"));
		p.run("undo-last-message");
		for (;;) {
			await until("the next diff or the end", () => back() || p.dialog);
			if (back()) break;
			const dialog = p.dialog;
			await p.click("Approve");
			await until("the next", () => p.dialog !== dialog);
		}
		expect([p.app.text(T), p.app.text(dayNote(4)), p.app.text(dayNote(1))]).toEqual(["# Garden\n", inbox("tulips"), inbox("prune apple")]);
	});
});

describe("what a topic note got tonight, and what it got on an earlier night", () => {
	const tonight = inbox("call the dentist Monday 14:00", "buy a 12 V supply");
	const waiting = (old: string) => [edit(T, "", "# Garden\n\n- tulips\n", { tool: "create_note" }), edit(old, inbox("tulips"), moved(T))];
	const everywhere = (p: Started) => p.app.paths().filter((x) => x.endsWith(".md")).map((x) => p.app.text(x)).join("\n");

	it.each<[string, Reply[]]>([
		["the model never writes to it", []],
		["its call to make the note is refused, for the note waits already", [{ tool: "create_note", args: { path: T, content: "# Garden\n\n- call the dentist Monday 14:00\n- buy a 12 V supply\n" } }]],
	])("a note that only waits from an earlier night holds none of tonight's items: %s", async (_what, first) => {
		const [old, d] = [dayNote(4), dayNote(1)];
		const p = await open({ notes: { [old]: inbox("tulips"), [d]: tonight }, waiting: waiting(old) });
		await night(p, [...first, capture(d, "- Moved to [[Topics/Garden]]")]);
		expect(queued(p).sort()).toEqual([old, T].sort());
		await review(p);
		expect(p.app.text(d)).toBe(tonight);
		for (const item of ["tulips", "dentist", "12 V supply"]) expect(everywhere(p)).toContain(item);
	});

	it("one that has them already is where they went", async () => {
		const [old, d] = [dayNote(4), dayNote(1)];
		const p = await open({ notes: { [old]: inbox("tulips"), [d]: inbox("tulips") }, waiting: waiting(old) });
		await night(p, [capture(d, "- Moved to [[Topics/Garden]]")]);
		expect(queued(p)).toContain(d);
	});

	it.each(["- Moved to Topics/Garden", "- Moved to the garden note", "- Done"])("with %j it is not said where to, so the items stay when the topic note is turned down", async (line) => {
		const d = dayNote(1);
		const p = await open({ notes: { [T]: "# Garden\n", [d]: inbox("prune apple", "twine") } });
		await night(p, [append(T, "- prune apple, twine"), capture(d, line)]);
		expect(queued(p).sort()).toEqual([d, T].sort());
		expect(await review(p, (path) => (path === T ? "Reject" : "Approve"))).toEqual([T]);
		expect(p.app.text(d)).toBe(inbox("prune apple", "twine"));
		expect(queued(p)).toEqual([]);
	});
});

describe("nights and reviews in any order", () => {
	/** A few nights with items for two topics; between and during them the user reviews, writes, renames and deletes. */
	async function weeks(r: Random): Promise<void> {
		const notes: Record<string, string> = { [T]: "# Garden\n\nabout it\n\n- roses\n", [O]: "# Shed\n\nabout it\n\n- rake\n" };
		const items: string[] = [];
		const p = await open({ notes });
		let n = 0;
		/** Writes to a note of the vault as a person does. */
		const write = () => {
			const path = r.pick(p.app.paths().filter((x) => x.endsWith(".md")));
			const mine = `mine${n++}`;
			const text = p.app.text(path)!;
			p.app.edit(path, r.pick([`${text}- ${mine}\n`, text.replace("about it", `about it, ${mine}`), text.replace(/^- (roses|rake)$/m, `- ${mine}`)]));
			if (p.app.text(path)!.includes(mine)) items.push(mine);
		};
		const look = () => review(p, () => (r.chance(3) ? "Reject" : "Approve"));
		const something = async () => {
			await r.pick([
				write,
				write,
				look,
				// Under another name the note is one the job knows nothing of.
				async () => {
					const topic = r.pick([T, O]);
					if (p.app.text(topic) !== null && r.chance(2)) await p.app.fileManager.renameFile(p.app.file(topic), `Topics/Old ${n++}.md`);
				},
			])();
		};
		for (let round = 0; round < 4; round++) {
			// Today's and yesterday's note get something new; what an earlier night left in them is there still.
			const steps: Reply[] = [];
			for (const d of [dayNote(1), dayNote(0)].filter(() => !r.chance(3))) {
				const item = `item${n++}`;
				items.push(item);
				put(p, d, p.app.text(d) === null ? inbox(item) : `${p.app.text(d)!.trimEnd()}\n- ${item}\n`);
				const to = r.pick([T, O]);
				if (p.app.text(to) === null) put(p, to, "# New\n");
				// The model reads the note as the run sees it, and moves every item that stands there.
				const all = {
					tool: "append_to_note",
					get args() {
						const read = (p.server.chats.at(-1)!.messages as { role: string; content: string }[]).filter((m) => m.role === "tool").at(-1)!.content;
						return { path: to, content: read.match(/- (?:item|mine)\d+$/gm)?.join("\n") ?? "- nothing" };
					},
				};
				const place = to.replace(/\.md$/, "");
				// A small model leaves out the brackets, or says that it moved the items and never does.
				const says = r.pick([`- Moved to [[${place}]]`, `- Moved to [[${place}]]`, `- Moved to ${place}`, "- Done"]);
				steps.push({ tool: "read_note", args: { path: d } }, ...(r.chance(6) ? [] : [all]), capture(d, says));
			}
			if (r.chance(2)) await something();
			if (steps.length) await night(p, steps, r.chance(2) ? something : undefined);
			if (r.chance(2)) await something();
		}
		await review(p, () => (r.chance(4) ? "Reject" : "Approve"));
		const all = p.app.paths().filter((x) => x.endsWith(".md")).map((x) => p.app.text(x));
		expect(items.filter((i) => !all.some((text) => new RegExp(`\\b${i}\\b`).test(text!)))).toEqual([]);
		await stopPlugin();
	}

	it("no item and nothing the user wrote is ever in no note", () => each(30, weeks), 120_000);
});
