/**
 * Quick answers (src/quick.ts) against the whole assistant, on a computer that reads slowly: how
 * long until the first word, and whether the answers are as good. Made for a machine without a
 * graphics card; .github/workflows/bench-quick.yml runs it on one of GitHub's.
 *
 *   node scripts/make-vault.mjs
 *   DRY=1 npm run bench:quick            no model: does the search find each answer?
 *   MODE=quick npm run bench:quick       the short request (a question it gives up on ends there)
 *   MODE=full npm run bench:quick        the whole assistant, as in 0.14.0
 *   MODEL=qwen3.5:4b RUNS=1 COLD=1       which model, rounds over the questions, cold starts timed
 *
 * The questions are about the hand-written notes of the generated vault. Eight have no answer in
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

const OLLAMA_URL = process.env.OLLAMA_URL ?? "http://localhost:11434";
const MODEL = process.env.MODEL ?? "qwen3.5:4b";
const EMBED = process.env.EMBED ?? "nomic-embed-text";
const MODE = process.env.MODE === "full" ? "full" : "quick";
const RUNS = Number(process.env.RUNS ?? 1);
const COLD = Number(process.env.COLD ?? 1);
const DRY = process.env.DRY === "1";
const VAULT_DIR = process.env.VAULT_DIR ?? "test-vault-large";

/** A question and what a right answer has in it. */
const ANSWERABLE: [string, RegExp][] = [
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
];
const UNANSWERABLE = [
	"Which stepper motor does the chess robot's gantry use?",
	"What did the aluminium extrusions for the chess robot cost?",
	"What is Marcus Vale's phone number?",
	"Which company does Ana Rocha work for?",
	"Where was the electromagnet of the chess robot bought?",
	"What colour is the chess robot's board?",
	"Which university did Dr. Beeler study at?",
	"What is the license of the Kirin engine's code?",
];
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
	first: number;
	total: number;
	read: number;
	load: number;
	promptTokens: number;
	tokensPerSecond: number;
	answer: string;
}

const median = (xs: number[]) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] : 0);
const s = (n: number) => `${n.toFixed(1)} s`;

/** Shown on the run's page, and readable without signing in, when GitHub runs this. */
function say(title: string, text: string): void {
	console.log(`\n${title}\n${text}`);
	if (process.env.GITHUB_ACTIONS) console.log(`::notice title=${title}::${text.replace(/%/g, "%25").replace(/\r?\n/g, "%0A")}`);
}

async function main() {
	const vault = loadVault(resolve(process.cwd(), VAULT_DIR));
	const words = new WordIndex(vault, { shouldIndex: () => true });
	// One that goes to the whole assistant anyway would measure nothing.
	for (const q of [...ANSWERABLE.map(([q]) => q), ...UNANSWERABLE]) if (!fitsQuickAnswer(q) || !looksLikeVaultQuestion(q)) throw new Error(`not a question for a quick answer: ${q}`);
	if (DRY) {
		let found = 0;
		for (const [q, want] of ANSWERABLE) {
			const passages = await words.search(q, DEFAULT_SETTINGS.preSearchPassages, 3);
			const ok = passages.some((p) => want.test(p.text));
			if (ok) found++;
			console.log(`${ok ? "found  " : "MISSING"} ${q}\n         ${passages.map((p) => p.path).join(", ")}`);
		}
		console.log(`${found} of ${ANSWERABLE.length} answers are in the passages the word search finds`);
		return;
	}

	const client = new OllamaClient(() => OLLAMA_URL);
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
	};
	let passages: Passage[] = [];
	const newAgent = () => new Agent({
		client,
		vault,
		tools: ALL_TOOLS,
		search: (q, limit) => keywordSearch(vault, q, limit),
		searchPassages: async (q, limit) => (passages = await index.searchPassages(q, limit)),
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
		const r: Reply = { question, right: false, gaveUp: false, notClose: false, answerable: want !== null, first: 0, total: 0, read: 0, load: 0, promptTokens: 0, tokensPerSecond: 0, answer: "" };
		const conversation = newConversation();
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
		r.answer = r.gaveUp ? "(not in these passages)" : r.notClose ? "(no passage close enough)" : (conversation.messages.at(-1)?.content ?? "");
		r.right = want ? want.test(r.answer) : r.gaveUp || r.notClose || SAYS_SO.test(r.answer);
		console.log(`${r.right ? "right" : r.gaveUp || r.notClose ? "gave up" : "WRONG"} | ${question} | ${s(r.first)} first, ${s(r.total)} | ${passages.slice(0, 4).map((p) => p.path).join(", ")}\n    ${r.answer.replace(/\s+/g, " ").slice(0, 300)}`);
		return r;
	};

	const cold: Reply[] = [];
	for (let i = 0; i < COLD; i++) {
		await unload();
		cold.push(await ask(...ANSWERABLE[i % ANSWERABLE.length]));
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
		`${MODE}: ${MODEL}`,
		[
			`First message with nothing in memory: first word after ${cold.map((r) => s(r.first)).join(", ")} (loading ${s(median(cold.map((r) => r.load)))}, reading ${median(cold.map((r) => r.promptTokens))} tokens ${s(median(cold.map((r) => r.read)))}), whole answer after ${cold.map((r) => s(r.total)).join(", ")}`,
			`Later questions: first word after ${s(median(replies.filter((r) => r.first).map((r) => r.first)))}, whole answer after ${s(median(replies.map((r) => r.total)))} (medians); ${median(replies.map((r) => Math.round(r.tokensPerSecond)))} tokens a second written`,
			`Answer in the notes: ${count(has, (r) => r.right)} of ${has.length} right, ${count(has, (r) => r.gaveUp)} given up, ${count(has, (r) => r.notClose)} sent on at once, ${count(has, (r) => !r.right && !r.gaveUp && !r.notClose)} wrong`,
			`No answer in the notes: ${count(none, (r) => r.right)} of ${none.length} say so (${count(none, (r) => r.gaveUp)} given up, ${count(none, (r) => r.notClose)} sent on at once)`,
		].join("\n"),
	);
	const doubtful = replies.filter((r) => !r.right || !r.answerable);
	say(`${MODE}: replies to read`, doubtful.map((r) => `${r.right ? "ok" : "NOT RIGHT"} | ${r.question} | ${r.answer.replace(/\s+/g, " ").slice(0, 260)}`).join("\n"));
	say(`${MODE}: right answers`, replies.filter((r) => r.right && r.answerable).map((r) => `${r.question} | ${r.answer.replace(/\s+/g, " ").slice(0, 160)}`).join("\n"));

	const version = (JSON.parse(readFileSync(join(process.cwd(), "manifest.json"), "utf8")) as { version: string }).version;
	mkdirSync(join(process.cwd(), "bench"), { recursive: true });
	const file = join(process.cwd(), "bench", `quick-${version}-${MODE}.json`);
	writeFileSync(file, JSON.stringify({ version, mode: MODE, date: new Date().toISOString(), model: MODEL, numCtx: cfg.numCtx, cold, replies }, null, 2) + "\n");
	console.log(`saved ${relative(process.cwd(), file)}`);
}

main().catch((err) => {
	console.error(err);
	process.exit(1);
});
