/**
 * Quick answers against the whole assistant, from the files bench-quick.ts saved: one of each mode
 * for every part of the questions, both measured on the same machine.
 *
 *   node scripts/bench-quick-verdict.mjs <folder with the quick-*.json files>
 *
 * The rules were written before any of these numbers existed. Quick answers are worth having when
 *   a. the first word comes in half the time or less,
 *   b. at least as many questions with an answer in the notes are answered right, and
 *   c. no more answers are made up where the notes have none.
 * A question the short request hands on is counted as the user meets it: the wait of both, and the
 * whole assistant's answer. Right and wrong go by a word in the reply; a person reads the replies.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const median = (xs) => {
	const s = [...xs].sort((a, b) => a - b);
	const m = s.length >> 1;
	return s.length === 0 ? NaN : s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/** One question in one round, as a user with quick answers and one without would meet it. */
export function pairs(quick, full) {
	const nth = new Map();
	return quick.replies.map((q) => {
		const n = nth.get(q.question) ?? 0;
		nth.set(q.question, n + 1);
		const f = full.replies.filter((r) => r.question === q.question)[n];
		if (!f) throw new Error(`the whole assistant was not asked: ${q.question}`);
		const handedOn = q.gaveUp || q.notClose;
		return {
			question: q.question,
			answerable: q.answerable,
			handedOn,
			quickFirst: handedOn ? q.total + f.first : q.first,
			fullFirst: f.first,
			quickRight: handedOn ? f.right : q.right,
			fullRight: f.right,
		};
	});
}

export function verdict(all) {
	const has = all.filter((p) => p.answerable);
	const none = all.filter((p) => !p.answerable);
	const count = (ps, key) => ps.filter((p) => p[key]).length;
	const first = { quick: median(all.map((p) => p.quickFirst)), full: median(all.map((p) => p.fullFirst)) };
	const right = { quick: count(has, "quickRight"), full: count(has, "fullRight"), of: has.length };
	const honest = { quick: count(none, "quickRight"), full: count(none, "fullRight"), of: none.length };
	return { first, right, honest, handedOn: count(all, "handedOn"), of: all.length, a: first.quick * 2 <= first.full, b: right.quick >= right.full, c: honest.quick >= honest.full };
}

function files(dir) {
	return readdirSync(dir, { recursive: true, withFileTypes: true })
		.filter((e) => e.isFile() && /^quick-.*\.json$/.test(e.name))
		.map((e) => JSON.parse(readFileSync(join(e.parentPath, e.name), "utf8")));
}

function main(dir) {
	const runs = files(dir);
	const quick = runs.filter((r) => r.mode === "quick").sort((a, b) => a.part.localeCompare(b.part));
	const s = (n) => `${n.toFixed(1)} s`;
	const lines = [];
	const all = [];
	for (const q of quick) {
		const f = runs.find((r) => r.mode === "full" && r.part === q.part);
		if (!f) throw new Error(`no full run of part ${q.part}`);
		const ps = pairs(q, f);
		all.push(...ps);
		const v = verdict(ps);
		lines.push(`machine ${q.part}: first word ${s(v.first.quick)} against ${s(v.first.full)}, with nothing in memory ${s(q.cold[0].first)} against ${s(f.cold[0].first)}`);
	}
	const parts = quick.length ? Number(quick[0].part.split("/")[1]) : 0;
	if (quick.length === 0 || quick.length !== parts) throw new Error(`${quick.length} of ${parts} parts are there: no verdict on some of the questions`);
	const v = verdict(all);
	const met = (ok) => (ok ? "MET" : "NOT MET");
	lines.push(
		`a. first word, median of ${v.of}: ${s(v.first.quick)} against ${s(v.first.full)} (half or less): ${met(v.a)}`,
		`b. right, with an answer in the notes: ${v.right.quick} against ${v.right.full} of ${v.right.of}: ${met(v.b)}`,
		`c. says so, without one: ${v.honest.quick} against ${v.honest.full} of ${v.honest.of}: ${met(v.c)}`,
		`handed on to the whole assistant: ${v.handedOn} of ${v.of}`,
	);
	const differ = all.filter((p) => p.quickRight !== p.fullRight).map((p) => `${p.quickRight ? "only quick right" : "only full right"}: ${p.question}`);
	const text = [...lines, ...differ].join("\n");
	console.log(text);
	if (process.env.GITHUB_ACTIONS) console.log(`::notice title=Quick answers against the whole assistant::${text.replace(/%/g, "%25").replace(/\n/g, "%0A")}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv[2] ?? "bench");
