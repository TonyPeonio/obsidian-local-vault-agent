import { describe, expect, it } from "vitest";
import { OverlayVault, PendingQueue, dailyNotes, dailyNotesBefore, ensureSources, movesTo, planPending, reviewOrder } from "../src/scheduler";
import { FakeVault } from "./fakes";
import { type Random, each } from "./random";

/**
 * Whole weeks of nights and reviews, made up: whatever the model writes and however the user answers, at whatever time,
 * an item of a daily note is in some note at the end. (That it stands in two notes can happen, and is only a nuisance.)
 */

const isDaily = dailyNotes("Daily", "Topics");
const dayPath = (day: number) => `Daily/2027-01-${String(day).padStart(2, "0")}.md`;
const TOPICS = ["Topics/Haus.md", "Topics/Garten.md"];

/** Words that are in no other item, so that an item cannot be found by chance. */
function words() {
	let n = 6;
	const word = () => {
		let s = "";
		for (let k = ++n; k > 0; k = Math.floor(k / 20)) s += "bcdfghjklmnpqrstvwxz"[k % 20] + "aeiou"[k % 5];
		return `${s}rum`;
	};
	return (count: number) => Array.from({ length: count }, word).join(" ");
}

type Answer = "approve" | "reject" | "stop";

/** What "Review waiting changes" does with the queue. */
async function review(queue: PendingQueue, vault: FakeVault, answer: () => Answer): Promise<void> {
	const later: string[] = [];
	const drop = (item: { id: number; path: string }) => {
		queue.remove(item.id);
		if (!isDaily(item.path)) queue.dropMovesTo(item.path, isDaily);
	};
	for (const item of reviewOrder(queue.list(), isDaily)) {
		if (queue.fate(item.id) !== "waiting") {
			if (!isDaily(item.path)) later.push(item.path);
			continue;
		}
		if (isDaily(item.path) && later.some((path) => movesTo(item, path))) continue;
		const plan = await planPending(item, vault);
		if (!plan.ok) {
			if (plan.there) queue.remove(item.id, true);
			else drop(item);
			continue;
		}
		const said = answer();
		if (said === "stop") return;
		if (said === "reject") {
			drop(item);
			continue;
		}
		if (vault.exists(item.path)) await vault.modify(item.path, plan.after);
		else await vault.create(item.path, plan.after);
		queue.remove(item.id, true);
	}
}

/** Five days, each with new items and a night that moves most of what stands there. `during`: the user also reviews while the job runs. */
async function week(r: Random, during: boolean): Promise<{ items: string[]; text: string }> {
	const say = words();
	const vault = new FakeVault({ "Topics/Haus.md": "# Haus\n\n- old stone\n" });
	const queue = new PendingQueue();
	const items: string[] = [];
	const add = () => items[items.push(say(3)) - 1];
	const some = () => r.pick<Answer>(["approve", "approve", "approve", "reject", "stop"]);
	for (let day = 1; day <= 5; day++) {
		vault.seed(dayPath(day), `## Capture\n\n${r.many(1, 3, () => `- ${add()}\n`).join("")}`);
		if (day > 1 && r.chance(4)) await vault.modify(dayPath(day - 1), `${await vault.read(dayPath(day - 1))}${r.chance(2) ? "\n## Later\n\n" : ""}- ${add()}\n`);

		const run = new OverlayVault(vault, dailyNotesBefore("Daily", dayPath(Math.max(1, day - 1 - r.below(2))).slice(6, -3)));
		await run.startFrom(queue.list(), isDaily);
		for (let d = 1; d <= day; d++) {
			if (!run.exists(dayPath(d)) || r.chance(4)) continue;
			const inbox = (await run.read(dayPath(d))).split("\n");
			const open = inbox.filter((l) => l.startsWith("- ") && !l.startsWith("- Moved"));
			if (open.length === 0) continue;
			const topic = r.pick(TOPICS);
			const inVault = vault.exists(topic) ? await vault.read(topic) : "";
			const there = run.exists(topic) ? await run.read(topic) : null;
			// The model forgets some of the items, and of what an earlier night wrote.
			const got = open.filter(() => !r.chance(5));
			const kept = (there ?? `# ${topic.slice(7, -3)}\n\n`).trimEnd().split("\n").filter((l) => !l.startsWith("- ") || inVault.includes(l) || r.chance(2));
			const at = kept.indexOf("## Sources");
			const note = at < 0 ? [...kept, ...got, ...(r.chance(2) ? ["", "## Sources", "", `- [[${dayPath(d).slice(0, -3)}]]`] : [])] : [...kept.slice(0, at), ...got, "", ...kept.slice(at)];
			// Now and then its call is refused, and it takes the items out of the daily note all the same.
			if (!r.chance(8)) await (there === null ? run.create(topic, `${note.join("\n")}\n`) : run.modify(topic, `${note.join("\n")}\n`));
			await run.modify(dayPath(d), `${inbox.filter((l) => !open.includes(l)).join("\n").trimEnd()}\n\n${r.chance(6) ? "- Done" : `- Moved to [[${topic.slice(0, -3)}]]`}\n`);
		}
		if (during && r.chance(3)) await review(queue, vault, some);
		const made = await run.proposals(isDaily, (id) => queue.fate(id));
		for (const path of run.unfit) if (made.some((c) => c.path === path)) queue.dropMovesTo(path, isDaily);
		queue.add("daily", ensureSources(made, isDaily));

		if (r.chance(2)) await review(queue, vault, some);
		if (r.chance(5)) await vault.modify(TOPICS[0], (await vault.read(TOPICS[0])).replace("- old stone\n", `- old stone\n- a line of the user's ${day}\n`));
	}
	for (let i = 0; i < 2; i++) await review(queue, vault, () => "approve");
	return { items, text: (await Promise.all(vault.listNotes().map((n) => vault.read(n.path)))).join("\n") };
}

describe("made-up weeks", () => {
	it.each([[false], [true]])("no item is lost, however the user answers (while the job runs as well: %s)", (during) =>
		each(400, async (r) => {
			const { items, text } = await week(r, during);
			for (const item of items) expect(text, item).toContain(`- ${item}`);
		}),
	);
});

/** Where each line stands: the headings it is under, and the item it belongs to. */
function places(text: string): Map<string, string[]> {
	const out = new Map<string, string[]>();
	const level = (heading: string) => /^#+/.exec(heading)![0].length;
	let headings: string[] = [];
	let owner = "";
	for (const line of text.split("\n").filter((l) => l.trim())) {
		if (line.startsWith("#")) {
			headings = [...headings.filter((h) => level(h) < level(line)), line];
			owner = "";
			continue;
		}
		if (!/^\s/.test(line)) owner = line;
		out.set(line, [...(out.get(line) ?? []), [...headings, /^\s/.test(line) ? owner : ""].join(" > ")]);
	}
	return out;
}

/** The topic note as it is proposed when it waits as `first` and the next night writes it as `second`. */
async function rewritten(first: string, second: string): Promise<string> {
	const vault = new FakeVault({ [dayPath(5)]: "- fix the gate\n" });
	const queue = new PendingQueue();
	queue.add("daily", [{ path: TOPICS[0], tool: "create_note", before: "", after: first }]);
	const run = new OverlayVault(vault);
	await run.startFrom(queue.list(), isDaily);
	await run.modify(TOPICS[0], second);
	await run.modify(dayPath(5), "- Moved to [[Topics/Haus]]\n");
	return (await run.proposals(isDaily, (id) => queue.fate(id))).find((c) => c.path === TOPICS[0])!.after;
}

describe("a second night that writes a topic note anew, without much of what the first one wrote", () => {
	interface Section {
		heading: string;
		lines: string[];
		below: Section[];
	}
	const show = (sections: Section[], depth = 1): string => sections.map((s) => `${"#".repeat(depth)} ${s.heading}\n\n${s.lines.length ? `${s.lines.join("\n")}\n\n` : ""}${show(s.below, depth + 1)}`).join("");

	it.each([
		["each section has a heading of its own", false],
		["Open and Done stand under every project", true],
	])("each line stands once, below its heading and its item: %s", (_, same) =>
		each(400, async (r) => {
			const say = words();
			const lines = () => r.many(0, 2, () => [`- ${say(2)}`, ...(r.chance(3) ? r.many(1, 2, () => `  - ${say(2)}`) : [])]).flat();
			const section = (heading: string, below: Section[] = []): Section => ({ heading, lines: lines(), below });
			const projects = ["Robot", "Garden", "Trip"].slice(0, 1 + r.below(3));
			const first = section("Haus", projects.map((p) => section(p, r.chance(3) ? [] : (same ? ["Open", "Done"] : [`${p} open`, `${p} done`]).map((h) => section(h)))));
			const less = (s: Section): Section => ({ heading: s.heading, lines: s.lines.filter(() => !r.chance(3)), below: s.below.filter(() => !r.chance(4)).map(less) });
			const second = less(first);
			// A sub-item without its item would belong to another one: that is the model's doing, and not looked at here.
			second.lines = second.lines.filter((l) => !/^\s/.test(l));
			for (const s of second.below.flatMap((b) => [b, ...b.below])) s.lines = s.lines.filter((l) => !/^\s/.test(l));
			second.lines.push("- fix the gate");

			const after = await rewritten(show([first]), show([second]));
			const [was, is] = [places(show([first])), places(after)];
			for (const [line, where] of was) expect(is.get(line), `${line} in\n${after}`).toEqual(where);
			expect(after).toContain("- fix the gate\n");
		}),
	);

	it.each([["\n"], ["\r\n"]])("lists in lists, the same line below two items, items that got more words, tables and code (line end %j)", (nl) =>
		each(400, async (r) => {
			interface Item {
				says: string;
				block: string[];
				below: Item[];
			}
			const say = words();
			// "Order parts" can stand below each project, but only once below one.
			const twin = say(2);
			const block = () => {
				const row = () => `| ${say(1)} | ${say(1)} |`;
				return r.chance(2) ? ["```sh", `./${say(1)} --all`, "", `  # ${say(1)}`, "```"] : [row(), "| --- | --- |", ...r.many(1, 2, row), ...(r.chance(4) ? ["|  |  |"] : [])];
			};
			const item = (depth: number): Item => {
				const below = depth < 2 ? r.many(0, 3, () => item(depth + 1)) : [];
				return { says: depth > 0 && r.chance(4) ? twin : say(2), block: r.chance(5) ? block() : [], below: below.filter((b, i) => below.findIndex((o) => o.says === b.says) === i) };
			};
			const lines = (items: Item[], depth = 0): string[] =>
				items.flatMap((i) => [`${"  ".repeat(depth)}- ${i.says}`, ...i.block.map((l) => (l ? "  ".repeat(depth + 1) + l : l)), ...lines(i.below, depth + 1)]);
			const title = r.chance(3) ? [] : ["# Haus", ""];
			const show = (items: Item[]) => [...title, ...lines(items), ""].join(nl);
			const less = (items: Item[]): Item[] =>
				items.filter(() => !r.chance(3)).map((i) => ({ says: i.says + (r.chance(4) ? ": as before" : ""), block: r.chance(2) ? [] : i.block, below: less(i.below) }));

			const first = r.many(1, 4, () => item(0));
			const after = await rewritten(show(first), show([{ says: "fix the gate", block: [], below: [] }, ...less(first)]));

			/** Each item with all it is below, and what of a table or of code stands there. */
			const chains = (text: string) => {
				const over: string[] = [];
				return text.split(nl).flatMap((line) => {
					const [, inset, says] = /^( *)- (.*?)(?:: as before)?$/.exec(line) ?? [];
					if (says === undefined) return line.trim().length > 1 && !line.startsWith("#") ? [[...over, line.trim()].join(" > ")] : [];
					over.splice(inset.length / 2, over.length, says);
					return [over.join(" > ")];
				});
			};
			const seen = `in ${JSON.stringify(after)} after ${JSON.stringify(show(first))}`;
			expect(chains(after).filter((c) => c !== "fix the gate").sort(), seen).toEqual(chains(show(first)).sort());
			// What belongs to an item is in its old order.
			const below = (text: string) => {
				const out = new Map<string, string[]>();
				for (const c of chains(text)) if (c.includes(" > ")) out.set(c.slice(0, c.lastIndexOf(" > ")), [...(out.get(c.slice(0, c.lastIndexOf(" > "))) ?? []), c]);
				return out;
			};
			for (const [parent, children] of below(show(first))) expect(below(after).get(parent), `${parent} ${seen}`).toEqual(children);
			expect(after.split(nl).join("")).not.toMatch(/[\r\n]/);
			// A table and a block of code are whole.
			const blocks = (items: Item[], depth = 1): string[] => items.flatMap((i) => [...(i.block.length ? [i.block.map((l) => (l ? "  ".repeat(depth) + l : l)).join(nl)] : []), ...blocks(i.below, depth + 1)]);
			for (const b of blocks(first)) expect(after.split(b).length, `${b} ${seen}`).toBe(2);
		}),
	);

	it("lines indented wherever they like: each stands there once, and every table and block of code is whole", () =>
		each(400, async (r) => {
			const say = words();
			/** What a note is made of here. Only items are indented below something they need not belong to. */
			const part = (first: boolean): string[] => {
				const inset = "  ".repeat(first ? 0 : r.below(3));
				const n = r.below(10);
				if (n < 6) return [`${inset}- ${say(2)}`];
				if (n < 7) return [`${inset}\`\`\``, `${inset}./${say(1)}`, `${inset}\`\`\``];
				if (n < 8) return ["", `${inset}| ${say(1)} | b |`, `${inset}| --- | --- |`, `${inset}| ${say(1)} | d |`];
				return n < 9 ? [""] : ["", `## ${say(1)}`, ""];
			};
			const parts = r.many(2, 9, () => r.below(2)).map((_, i) => part(i === 0));
			const more = (p: string[]) => (p.length === 1 && p[0].trim().startsWith("- ") && r.chance(5) ? [`${p[0]}: as before`] : p);
			const [first, second] = [parts.flat(), ["- fix the gate", ...parts.filter(() => r.chance(2)).flatMap(more)]];
			const after = (await rewritten(`${first.join("\n")}\n`, `${second.join("\n")}\n`)).split("\n").map((l) => l.trim().replace(/: as before$/, ""));

			const seen = `in ${JSON.stringify(after)} after ${JSON.stringify(first)} and ${JSON.stringify(second)}`;
			for (const p of parts) {
				const says = p.map((l) => l.trim()).filter((l) => l);
				if (!says.length || says[0].startsWith("#")) continue;
				const at = after.indexOf(says.find((l) => /[a-z]/.test(l))!) - says.findIndex((l) => /[a-z]/.test(l));
				expect(after.slice(at, at + says.length), seen).toEqual(says);
				for (const l of says) if (/[a-z]/.test(l)) expect(after.filter((o) => o === l), `${l} ${seen}`).toHaveLength(1);
			}
			const count = (sign: string, lines: string[]) => lines.filter((l) => l.trim() === sign).length;
			expect([count("```", after), count("| --- | --- |", after)], seen).toEqual([count("```", first), count("| --- | --- |", first)]);
		}),
	);
});
