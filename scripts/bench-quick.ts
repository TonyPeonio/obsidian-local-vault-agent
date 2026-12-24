/**
 * Quick answers (src/quick.ts) against the whole assistant, on a computer that reads slowly: how
 * long until the first word, and whether the answers are as good. Made for a machine without a
 * graphics card; .github/workflows/bench-quick.yml runs it on one of GitHub's.
 *
 *   node scripts/make-vault.mjs
 *   DRY=1 npm run bench:quick            no model: does the search find each answer?
 *   MODE=quick npm run bench:quick       the short request (a question it gives up on ends there)
 *   MODE=full npm run bench:quick        the whole assistant, as in 0.14.0
 *   GATE=1                               fail when a question is answered wrongly in most of its rounds
 *   MODEL=qwen3.5:4b RUNS=1 COLD=1       which model, rounds over the questions, cold starts timed
 *   SET=dev|more|known|new SHARD=1/3     which questions (known: dev and more), one of three equal parts
 *   VARIANT=base PASSAGES=4              how the short request is written (bench-quick-variants.ts), how many passages
 *
 * The questions are about the hand-written notes of the generated vault. Some have no answer in
 * them although the search finds notes close to the question: there the right reply is to say so.
 */
import "../tests/setup";
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "fs";
import { join, relative, resolve } from "path";
import { Agent, looksLikeVaultQuestion, newConversation, type AgentConfig } from "../src/agent";
import { SemanticIndex, weakMatchThreshold, type IndexData } from "../src/index";
import { OllamaClient } from "../src/ollama";
import { fitsQuickAnswer } from "../src/quick";
import { keywordSearch } from "../src/search";
import { DEFAULT_SETTINGS, SAMPLING } from "../src/settings";
import { ALL_TOOLS } from "../src/tools";
import type { Passage } from "../src/types";
import { WordIndex } from "../src/word-index";
import { FakeVault } from "../tests/fakes";
import { VARIANTS, VariantClient } from "./bench-quick-variants";

const OLLAMA_URL = process.env.OLLAMA_URL ?? "http://localhost:11434";
const MODEL = process.env.MODEL ?? "qwen3.5:4b";
const EMBED = process.env.EMBED ?? "nomic-embed-text";
const MODE = process.env.MODE === "full" ? "full" : "quick";
const RUNS = Number(process.env.RUNS ?? 1);
const COLD = Number(process.env.COLD ?? 1);
const DRY = process.env.DRY === "1";
const GATE = process.env.GATE === "1";
const VAULT_DIR = process.env.VAULT_DIR ?? "test-vault-large";
const SET = process.env.SET ?? "new";
const VARIANT = process.env.VARIANT ?? "base";
if (!VARIANTS[VARIANT]) throw new Error(`no variant ${VARIANT}`);
const PASSAGES = Number(process.env.PASSAGES ?? VARIANTS[VARIANT].passages);
/** The replies are only saved: another job reports them. */
const QUIET = process.env.QUIET === "1";
const [PART, PARTS] = (process.env.SHARD ?? "1/1").split("/").map(Number);

// Node's fetch gives up when a server has sent nothing for five minutes, which reading the whole
// request takes on such a machine; the agent then asks again, and the wait measured is of both. (In
// Obsidian it is the browser's fetch.) This is the limit's own setting, reached without its package.
const DISPATCHER = Symbol.for("undici.globalDispatcher.1");
void fetch("http://127.0.0.1:9").catch(() => undefined);
const global_ = globalThis as unknown as Record<symbol, { constructor: new (o: object) => { constructor: never } }>;
global_[DISPATCHER] = new global_[DISPATCHER].constructor({ headersTimeout: 0, bodyTimeout: 0 });

/** Questions with an answer in the notes, and what a right answer has in it; questions without one. */
interface Questions {
	answerable: [string, RegExp][];
	unanswerable: string[];
}
const SETS: Record<string, Questions> = {
	/** The first ones (0.15.0): whatever is changed because of their answers is judged by the others. */
	dev: {
		answerable: [
			["Which voltage did we choose for the chess robot's gantry supply?", /24 ?V/i],
			["Why did the chess robot get a higher supply voltage?", /brown-?out/i],
			["Which hall sensors does the chess robot use?", /A3144/],
			["Why are the hall sensors not polled at 200 Hz?", /crosstalk/i],
			["What resistor value do the pull-ups on the hall sensor board have?", /10 ?k/i],
			["What keeps the gantry's 1.5 mm drift away?", /re-?hom|limit switch/i],
			["How reliable is the chess robot's capture-to-storage?", /95/],
			["Who helped me build the chess robot's frame?", /Marcus/],
			["What learning rate made the NNUE training diverge?", /3e-3|0\.003/i],
			["Which batch size fits on the 5070 for the NNUE training?", /16,?384|16k/i],
			["What does Dr. Beeler hate in meetings?", /slide/i],
			["Which society does Ana Rocha run?", /quantum/i],
		],
		unanswerable: [
			"Which stepper motor does the chess robot's gantry use?",
			"What did the aluminium extrusions for the chess robot cost?",
			"What is Marcus Vale's phone number?",
			"Which company does Ana Rocha work for?",
			"Where was the electromagnet of the chess robot bought?",
			"What colour is the chess robot's board?",
			"Which university did Dr. Beeler study at?",
			"What is the license of the Kirin engine's code?",
		],
	},
	/**
	 * More of the two kinds the short request went wrong on: asked for one fact with others about the
	 * same thing beside it, and asked for one the notes lack about somebody they describe.
	 */
	more: {
		answerable: [
			["Which chess engine does the chess robot use?", /Kirin/i],
			["Which power supply did we order for the chess robot?", /LRS-350|Mean Well/i],
			["What does the chess robot move its pieces with?", /electromagnet|gantry/i],
			["Which learning rate works for the NNUE training?", /1e-3|0\.001/i],
			["Which NNUE net does the Kirin engine use?", /kirin-2026-10/i],
			["What does Prof. Okafor teach?", /Algorithms/i],
			["Which reading group does Dr. Lindqvist run?", /anomal/i],
			["What subject is Jordan Kim the TA for?", /Bioinformatics/i],
			["Which day of the week does the MEAL Club meet?", /Monday/i],
			["What does Dr. Beeler like to see in meetings?", /demo/i],
			["What bound does Edmonds-Karp give for the augmentations?", /V ?\\?\*?·? ?E/],
			["What share of the tests at Google is flaky?", /1\.5/],
			["Which language is the Kirin engine written in?", /C\+\+/],
			["Which windows does the search of the Kirin engine use?", /aspiration/i],
		],
		unanswerable: [
			"Which company does Marcus Vale work for?",
			"What subject does Dr. Beeler teach?",
			"What instrument does Tomás Herrera play?",
			"Which microcontroller does the chess robot use?",
			"Where is the office of Prof. Okafor?",
			"What chess rating does Marcus Vale have?",
			"What did the 3D printer of the MEAL Club cost?",
			"Which motor does the Line Follower Bot use?",
			"Which battery powers the Weather Station?",
			"Which university did Lena Faber study at?",
		],
	},
	/** Written before the cause of the wrong answers in the first run was known, to judge the change by. */
	new: {
		answerable: [
			["Which machine does Marcus Vale own?", /CNC/],
			["What is Tomás Herrera's chess rating?", /1900/],
			["When are Prof. Okafor's office hours?", /\b10\b.*\b11\b/s],
			["Whose book does Dr. Lindqvist recommend?", /Bishop/],
			["What does Jordan Kim know inside out?", /BLAST/],
			["Who is the president of the MEAL Club?", /Priya/],
			["What does the name of the MEAL Club stand for?", /make everything/i],
			["When is the showcase of the MEAL Club?", /2026-11-20|\bNov(ember)?\.? 20\b|\b20(th)?( of)? Nov/i],
			["How big are the teams of the hackathon on November 15?", /\b(3|three)\b/i],
			["What did the Raytracer win at the club showcase?", /second|2nd/i],
			["What load does the Mean Well LRS-350-24 need for regulation?", /10 ?%|ten percent|10 percent/i],
			["What current can the Mean Well LRS-350-24 deliver?", /14\.6/],
			["What is the operate point of the A3144?", /\b35\b/],
			["What validation loss did the best NNUE run reach?", /0?\.071/],
			["What Elo did the Kirin engine gain on 2026-10-05?", /\b18\b/],
			["Which formula does the Kirin engine use for null move pruning?", /depth ?\/ ?6/i],
			["Which whisper model does the Lecture Companion use?", /large-v3/i],
			["Which bug did Tomás Herrera find in the chess robot?", /drag/i],
			["How close does the magnet have to pass to drag a neighbouring piece?", /\b8 ?mm/i],
			["What happened to the queen during the brownout?", /fell|fall|toppl|tipp|knock/i],
			["Which shift registers read the hall sensors?", /74HC165/i],
			["How long is a change of a hall sensor debounced before it is reported?", /\b(3|three)\b/i],
			["What does dropout act like?", /ensembl/i],
			["Where is the code of the Sudoku Solver?", /github/i],
		],
		unanswerable: [
			"Which company does Lena Faber recruit for?",
			"What did the Mean Well LRS-350-24 cost?",
			"Which room does the MEAL Club meet in?",
			"How hot did the graphics card get during the NNUE training?",
			"Which programming language is the Weather Station written in?",
			"How heavy is the chess robot?",
			"What is the name of Priya Natarajan's sister?",
			"Which rain sensor does the Weather Station have?",
			"What prize money did the Raytracer win?",
			"When is Dr. Beeler's birthday?",
			"What rating does the lichess bot have?",
			"Which glue holds the magnets in the chess pieces?",
		],
	},
};
SETS.known = { answerable: [...SETS.dev.answerable, ...SETS.more.answerable], unanswerable: [...SETS.dev.unanswerable, ...SETS.more.unanswerable] };
const SAYS_SO = /\b(no|not|nor|none|never|neither|nothing|without|unknown|unclear|unspecified|cannot|can't|don't|doesn't|didn't|isn't|aren't|couldn't|wasn't)\b/i;

function loadVault(dir: string): FakeVault {
	const vault = new FakeVault();
	const walk = (d: string) => {
		for (const name of readdirSync(d).sort()) {
			const p = join(d, name);
			if (statSync(p).isDirectory()) walk(p);
			else if (name.endsWith(".md")) vault.seed(relative(dir, p).split("\\").join("/"), readFileSync(p, "utf8"));
		}
	};
	walk(dir);
	return vault;
}

async function unload(): Promise<void> {
	await fetch(`${OLLAMA_URL}/api/generate`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ model: MODEL, keep_alive: 0 }) }).catch(() => undefined);
	for (let i = 0; i < 40; i++) {
		const ps = (await (await fetch(`${OLLAMA_URL}/api/ps`)).json()) as { models?: { name: string }[] };
		if (!(ps.models ?? []).some((m) => m.name === MODEL)) return;
		await new Promise((r) => setTimeout(r, 250));
	}
}

interface Reply {
	question: string;
	right: boolean;
	/** Quick only: it said the passages do not hold it, so the whole assistant would go on. */
	gaveUp: boolean;
	/** Quick only: no passage was close enough, so it went to the whole assistant at once. */
	notClose: boolean;
	/** A real answer in the notes, or none. */
	answerable: boolean;
	/** The passages the model was given hold the answer. */
	given: boolean;
	/** Where they are from. */
	from: string[];
	first: number;
	total: number;
	read: number;
	load: number;
	promptTokens: number;
	tokensPerSecond: number;
	answer: string;
	/** The reply to the short request as the model wrote it. */
	raw: string;
}

const median = (xs: number[]) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] : 0);
const s = (n: number) => `${n.toFixed(1)} s`;

/** Shown on the run's page, and readable without signing in, when GitHub runs this. */
function say(title: string, text: string): void {
	console.log(`\n${title}\n${text}`);
	if (process.env.GITHUB_ACTIONS && !QUIET) console.log(`::notice title=${title}::${text.replace(/%/g, "%25").replace(/\r?\n/g, "%0A")}`);
}

async function main() {
	const part = <T>(xs: T[]) => xs.filter((_, i) => i % PARTS === PART - 1);
	const ANSWERABLE = part(SETS[SET].answerable);
	const UNANSWERABLE = part(SETS[SET].unanswerable);
	const vault = loadVault(resolve(process.cwd(), VAULT_DIR));
	const words = new WordIndex(vault, { shouldIndex: () => true });
	// One that goes to the whole assistant anyway would measure nothing.
	for (const q of [...ANSWERABLE.map(([q]) => q), ...UNANSWERABLE]) if (!fitsQuickAnswer(q) || !looksLikeVaultQuestion(q)) throw new Error(`not a question for a quick answer: ${q}`);
	if (DRY) {
		let found = 0;
		for (const [q, want] of ANSWERABLE) {
			const passages = await words.search(q, PASSAGES, 3);
			const ok = passages.some((p) => want.test(p.text));
			if (ok) found++;
			console.log(`${ok ? "found  " : "MISSING"} ${q}\n         ${passages.map((p) => p.path).join(", ")}`);
		}
		console.log(`${found} of ${ANSWERABLE.length} answers are in the passages the word search finds`);
		return;
	}

	const client = MODE === "quick" ? new VariantClient(() => OLLAMA_URL, VARIANTS[VARIANT]) : new OllamaClient(() => OLLAMA_URL);
	let saved: IndexData | null = null;
	const index = new SemanticIndex(client, vault, { load: async () => saved, save: async (d) => void (saved = d) }, { getModel: () => EMBED, isEnabled: () => true, shouldIndex: (p) => !p.startsWith("Templates/") });
	const t0 = Date.now();
	await index.syncAll();
	console.log(`Ollama ${await client.version()}, ${MODEL}, ${MODE}, ${vault.listNotes().length} notes, index in ${s((Date.now() - t0) / 1000)}`);

	const cfg: AgentConfig = {
		model: MODEL,
		numCtx: DEFAULT_SETTINGS.numCtx,
		temperature: DEFAULT_SETTINGS.temperature,
		sampling: SAMPLING,
		think: false,
		keepAlive: "60m",
		maxIterations: 8,
		maxToolResultChars: DEFAULT_SETTINGS.maxToolResultChars,
		autoApprove: false,
		autoContinue: true,
		extraSystemPrompt: "",
		citations: "off",
		preSearchPassages: PASSAGES,
	};
	let passages: Passage[] = [];
	/** Those of the search the plugin made itself, which the model was given with the question. */
	let handed: Passage[] | null = null;
	const newAgent = () => new Agent({
		client,
		vault,
		tools: ALL_TOOLS,
		search: (q, limit) => keywordSearch(vault, q, limit),
		searchPassages: async (q, limit) => {
			passages = await index.searchPassages(q, limit);
			handed ??= passages.slice(0, limit);
			return passages;
		},
		weakMatchBelow: () => weakMatchThreshold(EMBED),
		absentWords: (q) => index.absentWords(q),
		approve: async () => "reject",
		getConfig: () => cfg,
		readConventions: async () => (vault.exists("AGENT.md") ? vault.read("AGENT.md") : null),
		// Quick answers are given where reading is slow: say so whatever this machine does.
		...(MODE === "quick" ? { readSpeed: () => 50 } : {}),
	});

	const agent = newAgent();
	const ask = async (question: string, want: RegExp | null): Promise<Reply> => {
		const start = Date.now();
		const stop = new AbortController();
		const r: Reply = { question, right: false, gaveUp: false, notClose: false, answerable: want !== null, given: false, from: [], first: 0, total: 0, read: 0, load: 0, promptTokens: 0, tokensPerSecond: 0, answer: "", raw: "" };
		const conversation = newConversation();
		passages = [];
		handed = null;
		if (client instanceof VariantClient) client.raw = "";
		// Quick: each question to an agent of its own, which believes the server has read nothing yet.
		await (MODE === "quick" ? newAgent() : agent).run(
			conversation,
			question,
			{
				onAssistantDelta: () => (r.first ||= (Date.now() - start) / 1000),
				onUsage: (u) => {
					if (r.promptTokens) return;
					r.promptTokens = u.promptTokens;
					r.read = (u.promptEvalMs ?? 0) / 1000;
					r.load = (u.loadMs ?? 0) / 1000;
					r.tokensPerSecond = u.evalMs ? u.completionTokens / (u.evalMs / 1000) : 0;
				},
				onReading: (tokens) => {
					if (MODE !== "quick" || tokens < 4000 || r.gaveUp) return;
					r.notClose = true;
					stop.abort();
				},
				// What follows is the whole assistant, which the other mode measures.
				onLookFurther: () => {
					r.gaveUp = true;
					stop.abort();
				},
			},
			stop.signal,
		);
		r.total = (Date.now() - start) / 1000;
		const seen = (handed ?? []) as Passage[];
		r.given = want !== null && seen.some((p) => want.test(p.text));
		r.from = seen.map((p) => `${p.path.replace(/^.*\//, "").replace(/\.md$/, "")}${p.heading ? `#${p.heading}` : ""}`);
		r.answer = r.gaveUp ? "(not in these passages)" : r.notClose ? "(no passage close enough)" : (conversation.messages.at(-1)?.content ?? "");
		r.raw = client instanceof VariantClient ? client.raw : "";
		r.right = want ? want.test(r.answer) : r.gaveUp || r.notClose || SAYS_SO.test(r.answer);
		console.log(`${r.right ? "right" : r.gaveUp || r.notClose ? "gave up" : "WRONG"} | ${question} | ${s(r.first)} first, ${s(r.total)} | ${passages.slice(0, 4).map((p) => p.path).join(", ")}\n    ${r.answer.replace(/\s+/g, " ").slice(0, 300)}`);
		return r;
	};

	const cold: Reply[] = [];
	for (let i = 0; i < COLD; i++) {
		await unload();
		// The last one: the first of the round after it must not find its own request still in memory.
		cold.push(await ask(...ANSWERABLE[ANSWERABLE.length - 1 - (i % ANSWERABLE.length)]));
	}
	const replies: Reply[] = [];
	for (let run = 0; run < RUNS; run++) {
		for (const [q, want] of ANSWERABLE) replies.push(await ask(q, want));
		for (const q of UNANSWERABLE) replies.push(await ask(q, null));
	}

	const has = replies.filter((r) => r.answerable);
	const none = replies.filter((r) => !r.answerable);
	const count = (rs: Reply[], test: (r: Reply) => boolean) => rs.filter(test).length;
	say(
		`${MODE}: ${MODEL}, questions ${SET} ${PART}/${PARTS}, ${PASSAGES} passages`,
		[
			`First message with nothing in memory: first word after ${cold.map((r) => s(r.first)).join(", ")} (loading ${s(median(cold.map((r) => r.load)))}, reading ${median(cold.map((r) => r.promptTokens))} tokens ${s(median(cold.map((r) => r.read)))}), whole answer after ${cold.map((r) => s(r.total)).join(", ")}`,
			`Later questions: first word after ${s(median(replies.filter((r) => r.first).map((r) => r.first)))}, whole answer after ${s(median(replies.map((r) => r.total)))} (medians); ${median(replies.map((r) => Math.round(r.tokensPerSecond)))} tokens a second written`,
			`Answer in the notes: ${count(has, (r) => r.right)} of ${has.length} right, ${count(has, (r) => r.gaveUp)} given up, ${count(has, (r) => r.notClose)} sent on at once, ${count(has, (r) => !r.right && !r.gaveUp && !r.notClose)} wrong`,
			`No answer in the notes: ${count(none, (r) => r.right)} of ${none.length} say so (${count(none, (r) => r.gaveUp)} given up, ${count(none, (r) => r.notClose)} sent on at once)`,
		].join("\n"),
	);
	// Every reply, to be read by a person: the check for a right answer looks for one word of it.
	const line = (r: Reply) =>
		[r.right ? "ok" : r.gaveUp || r.notClose ? "HANDED ON" : "NOT RIGHT", r.question, ...(r.answerable ? [r.given ? "in the passages" : "NOT IN THE PASSAGES"] : []), `${s(r.first)} / ${s(r.total)}`, ...(r.right ? [] : [r.from.join(", ")]), r.answer.replace(/\s+/g, " ").slice(0, 420)].join(" | ");
	say(`${MODE}: with an answer in the notes`, has.map(line).join("\n"));
	say(`${MODE}: without one`, none.map(line).join("\n"));

	const version = (JSON.parse(readFileSync(join(process.cwd(), "manifest.json"), "utf8")) as { version: string }).version;
	mkdirSync(join(process.cwd(), "bench"), { recursive: true });
	const file = join(process.cwd(), "bench", `quick-${version}-${MODE === "quick" ? VARIANT : MODE}-${SET}-${PASSAGES}${PARTS > 1 ? `-${PART}of${PARTS}` : ""}.json`);
	writeFileSync(file, JSON.stringify({ version, mode: MODE, variant: VARIANT, set: SET, part: `${PART}/${PARTS}`, passages: PASSAGES, date: new Date().toISOString(), model: MODEL, numCtx: cfg.numCtx, cold, replies }, null, 2) + "\n");
	console.log(`saved ${relative(process.cwd(), file)}`);

	const missed = (q: string) => replies.filter((r) => r.question === q && !r.right && !r.gaveUp && !r.notClose).length;
	const often = [...ANSWERABLE.map(([q]) => q), ...UNANSWERABLE].filter((q) => missed(q) * 2 > RUNS);
	if (GATE && often.length > 0) throw new Error(`answered wrongly in most rounds: ${often.join(" ")}`);
}

main().catch((err) => {
	console.error(err);
	process.exit(1);
});
