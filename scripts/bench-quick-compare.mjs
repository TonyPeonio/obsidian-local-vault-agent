/**
 * The variants of the short request next to each other, from the files bench-quick.ts saved.
 *
 *   node scripts/bench-quick-compare.mjs <folder with the quick-*.json files>
 *
 * How one is chosen was written before the numbers existed: none that answers a question wrongly in
 * most of its rounds; of the others the one with the fewest wrong replies, then the fewest questions
 * handed on although the notes answer them, then the fewest tokens to read. The choice is made on
 * known questions, so it says nothing yet about how good the chosen one is: the unseen ones do.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const median = (xs) => [...xs].sort((a, b) => a - b)[xs.length >> 1] ?? 0;

export function summarize(replies) {
	const passedOn = (r) => r.gaveUp || r.notClose;
	const wrong = (r) => !r.right && !passedOn(r);
	const has = replies.filter((r) => r.answerable);
	const none = replies.filter((r) => !r.answerable);
	const questions = [...new Set(replies.map((r) => r.question))];
	return {
		right: has.filter((r) => r.right).length,
		has: has.length,
		wrong: has.filter(wrong).length,
		handedOn: has.filter(passedOn).length,
		dodged: none.filter(wrong).length,
		none: none.length,
		mostly: questions.filter((q) => {
			const of = replies.filter((r) => r.question === q);
			return of.filter(wrong).length * 2 > of.length;
		}),
		tokens: median(replies.filter((r) => r.promptTokens).map((r) => r.promptTokens)),
	};
}

export function choose(table) {
	const fit = Object.entries(table).filter(([, s]) => s.mostly.length === 0);
	const keys = ([, s]) => [s.wrong + s.dodged, s.handedOn, s.tokens];
	fit.sort((a, b) => keys(a).map((k, i) => k - keys(b)[i]).find((d) => d !== 0) ?? 0);
	return fit[0]?.[0] ?? null;
}

function say(title, text) {
	console.log(`\n${title}\n${text}`);
	if (process.env.GITHUB_ACTIONS) console.log(`::notice title=${title}::${text.replace(/%/g, "%25").replace(/\r?\n/g, "%0A")}`);
}

function main(dir) {
	const runs = readdirSync(dir, { recursive: true, withFileTypes: true })
		.filter((e) => e.isFile() && /^quick-.*\.json$/.test(e.name))
		.map((e) => JSON.parse(readFileSync(join(e.parentPath, e.name), "utf8")));
	const name = (r) => (r.mode === "full" ? "the whole assistant" : r.variant);
	const replies = {};
	const parts = {};
	for (const r of runs) {
		(replies[name(r)] ??= []).push(...r.replies);
		(parts[name(r)] ??= []).push(r.part);
	}
	const table = Object.fromEntries(Object.entries(replies).map(([k, v]) => [k, summarize(v)]));
	const row = ([k, s]) =>
		`${k}: ${s.right} of ${s.has} right, ${s.wrong} wrong, ${s.handedOn} handed on | without an answer ${s.none - s.dodged} of ${s.none} say so | ${s.tokens} tokens read | parts ${parts[k].sort().join(" ")}${s.mostly.length ? ` | mostly wrong: ${s.mostly.join(" ")}` : ""}`;
	const { ["the whole assistant"]: whole, ...variants } = table;
	say("The variants", [...Object.entries(variants), ...(whole ? [["the whole assistant", whole]] : [])].map(row).concat(`chosen by the rule: ${choose(variants) ?? "none"}`).join("\n"));
	// What went wrong, in full; and of the rest one line for each question, to be read by a person.
	for (const [k, rs] of Object.entries(replies)) {
		const text = (r) => (r.raw && r.raw !== r.answer ? `${r.answer} <= ${r.raw}` : r.answer).replace(/\s+/g, " ").slice(0, 330);
		const bad = rs.filter((r) => !r.right).map((r) => `${r.gaveUp || r.notClose ? "handed on" : "WRONG"} | ${r.question} | ${r.answerable ? (r.given ? "given" : "NOT GIVEN") : "no answer"} | ${text(r)}`);
		say(`${k}: not right`, bad.join("\n") || "nothing");
	}
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv[2] ?? "bench");
