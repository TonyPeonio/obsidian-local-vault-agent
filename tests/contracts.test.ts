import { describe, expect, it } from "vitest";
import { buildSystemPrompt } from "../src/agent";
import { LECTURE_TOOLS } from "../src/lecture-companion";
import { conventionsTemplate, editSelectionPrompt, processDailyNotesPrompt, reformatPrompt, summarizePrompt } from "../src/prompts";
import { quickSystemPrompt } from "../src/quick";
import { redact, safeSettings } from "../src/report";
import { keywordSearch } from "../src/search";
import { DEFAULT_SETTINGS, SETTINGS_VERSION, migrateSettings, type LocalVaultAgentSettings } from "../src/settings";
import { ALL_TOOLS } from "../src/tools";
import { planRevert } from "../src/undo";
import type { ApprovalDecision, ApprovalRequest, ChangeRecord, ToolContext, ToolDefinition } from "../src/types";
import { readImage } from "../src/vision";
import { FakeVault } from "./fakes";
import { each, sentence } from "./random";

/**
 * What other parts, older versions and the measurements rely on, written out as tables. A change
 * here is a decision, not a repair: change a table only together with what depends on it (the
 * comment above each table says what that is).
 */

const TOOLS: ToolDefinition[] = [...ALL_TOOLS, ...LECTURE_TOOLS, readImage];

/**
 * The tools and their parameters, "?" for one that may be left out. The model's instructions name
 * them, saved chats hold calls to them, and docs/benchmarks.md was measured with them: after a
 * change run `npm run e2e:large` and compare.
 */
const PARAMETERS: Record<string, string> = {
	search_passages: "query:string, limit?:integer",
	search_notes: "query:string, limit?:integer",
	read_note: "path:string, offset?:integer",
	read_section: "path:string, heading:string",
	find_in_note: "path:string, pattern:string, regex?:boolean, limit?:integer",
	grep_vault: "pattern:string, regex?:boolean, folder?:string, path_contains?:string, context?:integer, limit?:integer, notes_only?:boolean",
	list_sections: "heading?:string, containing?:array, folder?:string, path?:string, level?:integer, only_matching?:boolean, limit?:integer",
	list_notes: "folder?:string, tag?:string, name_contains?:string, sort?:string, modified_after?:string, modified_before?:string, limit?:integer",
	list_files: "folder?:string, extension?:string, name_contains?:string, limit?:integer",
	read_file: "path:string, offset?:integer",
	vault_overview: "",
	get_active_note: "",
	create_note: "path:string, content:string",
	edit_note: "path:string, old_text:string, new_text:string, replace_all?:boolean",
	edit_notes: "edits:array",
	append_to_note: "path:string, content:string",
	replace_section: "path:string, heading:string, new_text:string",
	replace_note: "path:string, content:string",
	move_note: "path:string, new_path:string",
	delete_file: "path:string",
	list_lectures: "course?:string, since?:string, until?:string, contains?:string",
	lecture_transcript: "path:string, query?:string",
	read_image: "path:string, page?:integer, question?:string",
};

const NOTE = "Ideas/Plan.md";
const TEXT = "# Plan\n\nalpha\n\n## Next\n\nbeta\n";

/** One good call of every tool that writes. A new one must be added here, which tests that it asks first. */
const WRITES: Record<string, Record<string, unknown>> = {
	create_note: { path: "New", content: "x" },
	edit_note: { path: NOTE, old_text: "alpha", new_text: "gamma" },
	edit_notes: { edits: [{ path: NOTE, old_text: "alpha", new_text: "gamma" }] },
	append_to_note: { path: NOTE, content: "more" },
	replace_section: { path: NOTE, heading: "Next", new_text: "gamma" },
	replace_note: { path: NOTE, content: "gamma" },
	move_note: { path: NOTE, new_path: "Archive/Plan" },
	delete_file: { path: NOTE },
};

/** One call of every tool that only reads. */
const READS: Record<string, Record<string, unknown>> = {
	search_passages: { query: "alpha" },
	search_notes: { query: "alpha" },
	read_note: { path: NOTE },
	read_section: { path: NOTE, heading: "Next" },
	find_in_note: { path: NOTE, pattern: "alpha" },
	grep_vault: { pattern: "alpha" },
	list_sections: { heading: "Next" },
	list_notes: {},
	list_files: {},
	read_file: { path: "a.txt" },
	vault_overview: {},
	get_active_note: {},
	list_lectures: {},
	lecture_transcript: { path: NOTE },
	read_image: { path: "a.png" },
};

/** Length and check number of each text (see "the words the model reads"). */
const MEASURED_WORDS: Record<string, string> = {
	append_to_note: "294 6r06hz",
	create_note: "369 9naebb",
	delete_file: "457 1lpkn1j",
	"edit the selection": "526 quvc3s",
	edit_note: "770 19msyjb",
	edit_notes: "1415 1u4io20",
	find_in_note: "732 8lrnqx",
	get_active_note: "229 wccwso",
	grep_vault: "1176 5q3taf",
	lecture_transcript: "604 1h3ewzd",
	list_files: "826 14528i7",
	list_lectures: "772 116pfm8",
	list_notes: "1045 131nmbx",
	list_sections: "1368 gqevtr",
	move_note: "470 rylmfn",
	"process the daily notes": "1952 pslztv",
	read_file: "424 1gfxeii",
	read_image: "650 70b9d8",
	read_note: "534 1xf6n2z",
	read_section: "622 5n2eg9",
	"reformat a note": "446 160revw",
	replace_note: "477 13qed88",
	replace_section: "742 1alu396",
	search_notes: "510 11e5cvp",
	search_passages: "675 wr5rkx",
	"summarize a note": "91 lezxig",
	"the conventions note": "677 1a8ofjy",
	"the instructions": "7517 1ubtvzd",
	"the instructions of a quick answer": "871 8e6gx0",
	vault_overview: "166 ha3dl8",
};

function context(decision: ApprovalDecision = "approve", over: Partial<ToolContext> = {}) {
	const vault = new FakeVault({ [NOTE]: TEXT, "Other.md": "see [[Plan]]\n" });
	vault.seedFile("a.txt");
	vault.seedFile("a.png");
	const asked: ApprovalRequest[] = [];
	const recorded: Pick<ChangeRecord, "tool" | "path" | "before" | "after">[] = [];
	const ctx: ToolContext = {
		vault,
		search: (q, limit) => keywordSearch(vault, q, limit),
		approve: async (req) => (asked.push(req), decision),
		maxResultChars: 12000,
		configDir: ".obsidian",
		recordChange: (c) => void recorded.push(c),
		readAttachmentText: async () => "text",
		describeImage: async () => "a picture",
		lectures: { courses: () => [], lectures: () => [], transcript: async () => [{ start: 1, text: "hello" }] },
		...over,
	};
	const all = async () => Object.fromEntries(await Promise.all(vault.listNotes().map(async (n) => [n.path, await vault.read(n.path)])));
	return { ctx, vault, asked, recorded, all };
}

/** The number of characters, and a number that is another one when a single character is. */
function fingerprint(text: string): string {
	let h = 5381;
	for (let i = 0; i < text.length; i++) h = (Math.imul(h, 33) ^ text.charCodeAt(i)) >>> 0;
	return `${text.length} ${h.toString(36)}`;
}

describe("the words the model reads", () => {
	it("are the measured ones", () => {
		// A better sentence can make the answers worse, and only a model shows it. So this is a stop sign, not a ban: the owner runs
		// `npm run e2e:large` (or the workflow bench-quick, for the short request) before and after, and then the line here changes too.
		const vault = new FakeVault({ [NOTE]: TEXT, "Other.md": "see [[Plan]]\n" });
		const config = { model: "m", numCtx: 32768, temperature: 0.2, keepAlive: "5m", maxIterations: 12, maxToolResultChars: 12000, autoApprove: false, autoContinue: true, extraSystemPrompt: "" };
		const now: Record<string, string> = {
			"the instructions": fingerprint(buildSystemPrompt(vault, config, "Be kind.")),
			"the instructions of a quick answer": fingerprint(quickSystemPrompt({ language: "", extra: "", conventions: null })),
			"reformat a note": fingerprint(reformatPrompt(NOTE, TEXT)),
			"summarize a note": fingerprint(summarizePrompt(NOTE)),
			"edit the selection": fingerprint(editSelectionPrompt(NOTE, "alpha", "shorter")),
			"process the daily notes": fingerprint(processDailyNotesPrompt({ folder: "Daily", heading: "Capture", destination: "Topics", move: true })),
			"the conventions note": fingerprint(conventionsTemplate()),
			...Object.fromEntries(TOOLS.map((tool) => [tool.name, fingerprint(JSON.stringify([tool.description, tool.parameters]))])),
		};
		expect(now).toEqual(MEASURED_WORDS);
	});
});

describe("the tools", () => {
	it("have the names and parameters they had", () => {
		const now = Object.fromEntries(
			TOOLS.map((tool) => {
				const p = tool.parameters as { properties: Record<string, { type?: string }>; required?: string[] };
				return [tool.name, Object.entries(p.properties).map(([k, v]) => `${k}${p.required?.includes(k) ? "" : "?"}:${v.type}`).join(", ")];
			}),
		);
		expect(now).toEqual(PARAMETERS);
	});

	it.each(TOOLS.map((tool) => [tool.name, tool] as const))("%s is described, and what it requires exists", (_, tool) => {
		const p = tool.parameters as { type: string; properties: Record<string, { description?: string }>; required?: string[] };
		expect(tool.name).toMatch(/^[a-z]+(_[a-z]+)*$/);
		expect(tool.description.length).toBeGreaterThan(20);
		expect(p.type).toBe("object");
		for (const key of p.required ?? []) expect(Object.keys(p.properties)).toContain(key);
	});

	it("each is in one of the two lists above, by whether it writes", () => {
		expect(TOOLS.filter((x) => x.mutates).map((x) => x.name).sort()).toEqual(Object.keys(WRITES).sort());
		expect(TOOLS.filter((x) => !x.mutates).map((x) => x.name).sort()).toEqual(Object.keys(READS).sort());
	});

	it.each(Object.entries(WRITES))("%s asks before it writes, writes what was shown, and can be undone", async (name, args) => {
		const tool = TOOLS.find((x) => x.name === name)!;
		const no = context("reject");
		const before = await no.all();
		// (edit_notes goes on with the next note, so it says it in its answer.)
		if (name === "edit_notes") expect(await tool.execute(args, no.ctx)).toContain("0 of 1 edit applied");
		else await expect(tool.execute(args, no.ctx)).rejects.toThrow("REJECTED");
		expect(no.asked).toHaveLength(1);
		expect(await no.all()).toEqual(before);
		expect(no.recorded).toEqual([]);

		const yes = context();
		await tool.execute(args, yes.ctx);
		expect(yes.asked).toHaveLength(1);
		expect(yes.recorded).toHaveLength(1);
		expect(yes.recorded[0]).toMatchObject({ before: yes.asked[0].before, after: yes.asked[0].after });
		// A moved note is found again where it went.
		expect(yes.recorded[0].path).toBe(name === "move_note" ? "Archive/Plan.md" : yes.asked[0].path);
		const after = await yes.all();
		expect(after).not.toEqual(before);
		if (name !== "delete_file" && name !== "move_note") expect(after[yes.asked[0].path]).toBe(yes.asked[0].after);
		// A tool that makes a note under another name than create_note would leave an empty one behind here: it needs a case in planRevert.
		await (await planRevert({ ...yes.recorded[0], id: 1, time: 0, turn: 0, summary: "" }, yes.vault)).apply();
		expect(await yes.all()).toEqual(before);
	});

	it.each(Object.entries(WRITES).filter(([n]) => n !== "create_note" && n !== "move_note"))("%s writes nothing over a note that changed while its diff was open", async (name, args) => {
		const tool = TOOLS.find((x) => x.name === name)!;
		const c = context();
		c.ctx.approve = async () => {
			await c.vault.modify(NOTE, `${TEXT}written meanwhile\n`);
			return "approve";
		};
		await tool.execute(args, c.ctx).catch(() => undefined);
		expect(await c.vault.read(NOTE).catch(() => "gone")).toContain("written meanwhile");
	});

	it.each(Object.entries(READS))("%s changes nothing and asks nothing", async (name, args) => {
		const tool = TOOLS.find((x) => x.name === name)!;
		const c = context();
		const before = await c.all();
		const out = await tool.execute(args, c.ctx);
		expect(out.length).toBeGreaterThan(0);
		expect(await c.all()).toEqual(before);
		expect(c.asked).toEqual([]);
	});

	it("whatever arguments the model makes up, a tool answers or says what is wrong with them; it never breaks", () =>
		each(1500, async (r) => {
			const tool = r.pick(TOOLS);
			const keys = Object.keys((tool.parameters as { properties: object }).properties);
			const value = (): unknown => r.pick<unknown>([undefined, null, "", " ", 0, -5, 1e12, NaN, true, [], {}, [null], [{}], "alpha", NOTE, "[[Plan]]", "../x", "(", "Next", "## Next", sentence(r), [{ path: NOTE }], { path: NOTE }, "99999"]);
			const args = Object.fromEntries(keys.filter(() => !r.chance(4)).map((k) => [k, value()]));
			try {
				expect(typeof (await tool.execute(args, context(r.pick(["approve", "reject"])).ctx))).toBe("string");
			} catch (err) {
				// An error of JavaScript itself is a fault; the model can do nothing with "x is not a function".
				expect(err, `${tool.name} ${JSON.stringify(args)}: ${(err as Error).message}`).not.toBeInstanceOf(TypeError);
				expect(err).not.toBeInstanceOf(RangeError);
				expect((err as Error).message.length).toBeGreaterThan(5);
			}
		}));

	it("no result is longer than was asked for", async () => {
		const notes = Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`Folder ${i % 7}/Note ${i}.md`, `# Note ${i}\n\n${"alpha beta gamma. ".repeat(300)}\n\n## Next\n\nalpha\n`]));
		for (const [name, args] of Object.entries(READS)) {
			const vault = new FakeVault({ ...notes, [NOTE]: `# Plan\n\n## Next\n\n${"alpha line\n".repeat(5000)}` });
			vault.seedFile("a.txt");
			vault.seedFile("a.png");
			const c = context("approve", { vault, maxResultChars: 3000, search: (q, l) => keywordSearch(vault, q, l), readAttachmentText: async () => "alpha ".repeat(9000), describeImage: async () => "alpha ".repeat(9000), lectures: { courses: () => ["A"], lectures: () => Array.from({ length: 500 }, (_, i) => ({ path: `L ${i}.md`, course: "A", date: "2026-01-02", kind: "lecture" as const, sentence: "alpha ".repeat(20) })), transcript: async () => Array.from({ length: 900 }, (_, i) => ({ start: i, text: "alpha ".repeat(20) })) } });
			const out = await TOOLS.find((x) => x.name === name)!.execute(args, c.ctx);
			// (What a picture says is cut by the agent, as the last limit for every tool: `executeTool`.)
			if (name !== "read_image") expect(out.length, name).toBeLessThanOrEqual(3400);
		}
	});
});

/** What versions people still have saved, with choices of their own in it. */
const SAVED: Record<string, Record<string, unknown>> = {
	"0.1.0": { ollamaUrl: "http://nas:11434", model: "llama3.2", embeddingModel: "nomic-embed-text", semanticSearch: true, numCtx: 16384, temperature: 0.3, maxIterations: 25, autoApproveEdits: false, excludedFolders: ["Private"], extraSystemPrompt: "Be short." },
	"0.6.0": { ollamaUrl: "http://nas:11434", model: "llama3.2", numCtx: 32768, temperature: 0.6, thinking: "on", keepAlive: "30m", excludedFolders: ["Private"], conventionsNote: "Rules.md", gists: true, settingsVersion: 4, dailyInboxHeading: "Inbox", dailyTopicsFolder: "Themen", dailyMoveItems: false },
	"0.9.0": { provider: "openai", openaiUrl: "http://localhost:8080/v1", openaiKey: "k", answerLanguage: "Deutsch", setupShown: true, survey: "done", answeredTurns: 12, model: "m", warmUp: false, preSearch: false, excludedFolders: [], citations: "blocks", settingsVersion: 4, nightlyDaily: true, nightlyTime: "03:30", jobRuns: { daily: 1_750_000_000_000 } },
	"0.12.0": { model: "m", gardenLearning: false, gardenChecks: { broken: true, orphans: false }, outlineSize: "short", preSearchPassages: 3, slowMachine: [{ key: "numCtx", from: 32768, to: 16384 }], speedTest: null, settingsVersion: 4, citations: "off", setupShown: true },
	"0.17.0": { ...DEFAULT_SETTINGS, setupShown: true, model: "m", pastChats: 500, promptsFolder: "", quickAnswers: false, digestDay: 5 },
};

describe("the settings", () => {
	it.each(Object.entries(SAVED))("saved by %s keep every choice, and get what is new", (version, saved) => {
		const now = migrateSettings(structuredClone(saved) as Partial<LocalVaultAgentSettings>);
		for (const [k, v] of Object.entries(saved)) {
			if (k === "settingsVersion" || k === "gardenChecks" || (version === "0.1.0" && k === "temperature")) continue;
			expect(now[k as keyof LocalVaultAgentSettings], k).toEqual(v);
		}
		expect(Object.keys(now).sort()).toEqual(Object.keys(DEFAULT_SETTINGS).sort());
		expect(now.settingsVersion).toBe(SETTINGS_VERSION);
		// Nobody who already uses it is shown the first steps again, or gets a new way of writing into notes.
		expect(now.setupShown).toBe(true);
		if (!("citations" in saved)) expect(now.citations).toBe("blocks");
	});

	it.each(Object.entries(SAVED))("saved by %s: loading twice changes nothing more", (_, saved) => {
		const once = migrateSettings(structuredClone(saved) as Partial<LocalVaultAgentSettings>);
		expect(migrateSettings(JSON.parse(JSON.stringify(once)))).toEqual(once);
	});

	it("never share a list with the defaults: changing one's own would change those of the next vault", () => {
		const a = migrateSettings(null);
		for (const [k, v] of Object.entries(a)) if (v && typeof v === "object") (Array.isArray(v) ? v.push("x" as never) : ((v as Record<string, unknown>).x = 1), expect(JSON.stringify(DEFAULT_SETTINGS[k as keyof LocalVaultAgentSettings]), k).not.toBe(JSON.stringify(v)));
	});

	it("what a new install starts with, written out", () => {
		// docs/benchmarks.md was measured with these and docs/guide.md names them. The settings version goes up only
		// together with a step in `migrateSettings`: what is saved with the old one is read with it.
		expect(DEFAULT_SETTINGS).toEqual({
			provider: "ollama", ollamaUrl: "http://localhost:11434", openaiUrl: "http://localhost:1234/v1", openaiKey: "",
			model: "qwen3.5:9b", embeddingModel: "nomic-embed-text", visionModel: "", numCtx: 32768, temperature: 0.6, thinking: "off", keepAlive: "10m", warmUp: true,
			answerLanguage: "", extraSystemPrompt: "", conventionsNote: "AGENT.md", outlineSize: "full", citations: "headings",
			semanticSearch: true, preSearch: true, preSearchPassages: 4, quickAnswers: true, pastChats: 100, excludedFolders: ["templates", "Templates"], gists: false,
			showThinking: true, autoContinue: true, maxIterations: 60, maxToolResultChars: 12000, autoApproveEdits: false,
			gardenLearning: true, gardenChecks: { moved: true, ghost: true, inboxes: true, mentions: true, duplicates: true, orphans: true, stubs: true },
			dailyInboxHeading: "Capture", dailyTopicsFolder: "Topics", dailyMoveItems: true, conceptFolders: ["Concepts", "Topics"], quizQuestions: 5, quizReviewFolder: "Quiz reviews", promptsFolder: "Prompts",
			nightlyDaily: false, nightlyTime: "02:00", weeklyDigest: false, digestDay: 0, digestTime: "18:00", digestFolder: "Digests", jobRuns: {},
			setupShown: false, survey: "ask", answeredTurns: 0, slowMachine: [], speedTest: null, readSpeed: null, processorNoticeShown: false, settingsVersion: 4,
		});
	});

	it.each([
		// Before version 4 a long context was the default, and it did not fit into the memory of most computers.
		[3, 65536, 32768],
		[3, 32768, 32768],
		[3, 16384, 16384],
		[4, 65536, 65536],
	])("saved with version %d, a context of %d is one of %d", (settingsVersion, numCtx, now) => {
		expect(migrateSettings({ settingsVersion, numCtx }).numCtx).toBe(now);
	});

	it("the safe defaults stay safe", () => {
		// A change is shown first, no scheduled job runs, nothing is asked on its own, and the server is this computer.
		expect(DEFAULT_SETTINGS).toMatchObject({ autoApproveEdits: false, nightlyDaily: false, weeklyDigest: false, gists: false, citations: "headings", provider: "ollama", ollamaUrl: "http://localhost:11434", openaiUrl: "http://localhost:1234/v1", openaiKey: "", extraSystemPrompt: "" });
	});

	/** Settings whose value may be in a report: they say nothing about the person. A new one is added here only if that holds for it. */
	const PUBLIC = ["provider", "ollamaUrl", "openaiUrl", "answerLanguage", "survey", "model", "embeddingModel", "thinking", "keepAlive", "citations", "visionModel", "nightlyTime", "digestTime", "outlineSize"];
	it("a new setting with text in it is kept out of a problem report until it is known to be harmless", () => {
		const texts = Object.entries(DEFAULT_SETTINGS).filter(([, v]) => typeof v === "string" || (Array.isArray(v) && (v.length === 0 || typeof v[0] === "string"))).map(([k]) => k);
		const marked = safeSettings(Object.fromEntries(texts.map((k) => [k, Array.isArray(DEFAULT_SETTINGS[k as keyof LocalVaultAgentSettings]) ? ["my own words"] : "my own words"])));
		const shown = Object.entries(marked).filter(([, v]) => JSON.stringify(v).includes("my own words")).map(([k]) => k);
		expect(shown.sort()).toEqual([...PUBLIC, "slowMachine"].sort());
		expect(redact("http://ada:pw@nas:11434/x?key=1")).toBe("http://nas:11434/x");
	});
});
