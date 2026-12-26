import type { CitationMode } from "./citations";
import { DEFAULT_CONCEPT_FOLDERS } from "./concepts";
import { allChecksOn, normalizeChecks, type GardenChecks } from "./garden-checks";
import type { JobId } from "./scheduler";
import type { Provider } from "./openai";
import type { OutlineSize } from "./outline";
import { DEFAULT_PROMPTS_FOLDER } from "./own-prompts";
import { DEFAULT_PAST_CHATS, normalizePastChats } from "./past-chats";
import { normalizeReadSpeed, type ReadSpeed } from "./quick";
import { DEFAULT_PASSAGES, normalizeOutlineSize, normalizePassages, normalizeSlowChanges, normalizeSpeedTest, type SlowChange, type SpeedTest } from "./slow-machine";

export interface LocalVaultAgentSettings {
	/** "ollama" (default) or an OpenAI-compatible server (LM Studio, llama.cpp, Jan, vLLM). */
	provider: Provider;
	ollamaUrl: string;
	/** Base URL of the OpenAI-compatible API, ending in /v1. */
	openaiUrl: string;
	/** Bearer token for the OpenAI-compatible server, if it wants one. Never put in a problem report. */
	openaiKey: string;
	/** Language answers are written in; "" = the language of the question. */
	answerLanguage: string;
	/** The setup checklist has been shown once (first open of the chat). */
	setupShown: boolean;
	/** The one-question feedback survey: "ask" until answered or dismissed. */
	survey: "ask" | "done";
	/** Answers given so far, to ask the survey only after the agent has been used a little. */
	answeredTurns: number;
	model: string;
	embeddingModel: string;
	semanticSearch: boolean;
	numCtx: number;
	temperature: number;
	/** "auto" uses the model default, "on"/"off" force it. */
	thinking: "auto" | "on" | "off";
	showThinking: boolean;
	maxIterations: number;
	maxToolResultChars: number;
	autoApproveEdits: boolean;
	/** When the model stops to ask "shall I proceed?", answer yes for the user (a few times per turn). */
	autoContinue: boolean;
	/** /garden learns from approved, rejected and hand-made fixes (garden-memory.json in the plugin folder). */
	gardenLearning: boolean;
	/** Which checks /garden makes; one that is off is left out of the report and of what it learns (garden-checks). */
	gardenChecks: GardenChecks;
	keepAlive: string;
	/** Load the model and have it read the system prompt when the chat box is first focused, before a message is sent. */
	warmUp: boolean;
	/** Search the vault for a question before the model's first reply. */
	preSearch: boolean;
	/** Folder prefixes (one per line in the UI) that are never searched or indexed. */
	excludedFolders: string[];
	extraSystemPrompt: string;
	/** A note whose contents are always in the system prompt (vault conventions), like CLAUDE.md. */
	conventionsNote: string;
	/** Generate one-line gists of every note with the chat model (background) for the outline. */
	gists: boolean;
	/** Bumped when a default changes in a way existing settings should pick up. */
	settingsVersion: number;
	/** "Process my daily notes": the inbox heading inside each daily note (without '#'). */
	dailyInboxHeading: string;
	/** "Process my daily notes": folder for the compiled topic notes ("" = vault root). */
	dailyTopicsFolder: string;
	/** "Process my daily notes": replace a compiled inbox with a link to its topic note. */
	dailyMoveItems: boolean;
	/** Paragraph citations under answers: off, heading links (never writes), or block ids written on approval. */
	citations: CitationMode;
	/** Ollama model that reads images and scanned pages; "" = the chat model when it can see. */
	visionModel: string;
	/** Folders whose notes are concept/topic notes, for "Suggest concept links". */
	conceptFolders: string[];
	/** Quiz: questions per quiz. */
	quizQuestions: number;
	/** Quiz: folder of the review notes the missed questions go to. */
	quizReviewFolder: string;
	/** Scheduled jobs (run when Obsidian is open at or after the time; changes wait for approval). */
	nightlyDaily: boolean;
	nightlyTime: string;
	weeklyDigest: boolean;
	digestDay: number;
	digestTime: string;
	digestFolder: string;
	/** When each scheduled job last ran (ms). */
	jobRuns: Partial<Record<JobId, number>>;
	/** The vault outline in the system prompt: "full", or "short" for half the share of the window. */
	outlineSize: OutlineSize;
	/** How many passages the search made before the first reply hands the model. */
	preSearchPassages: number;
	/** What "Set up for a slow machine" changed and has not been put back (old value and new, per setting); empty when it is not in place. */
	slowMachine: SlowChange[];
	/** What the last speed test measured, so the setup checklist can offer the set-up for a slow machine; null before the first test. */
	speedTest: SpeedTest | null;
	/** Answer a question from the passages found alone where the model needs long to read (see quick.ts). */
	quickAnswers: boolean;
	/** How many chats left with "New chat" are kept (0: none); see past-chats.ts. */
	pastChats: number;
	/** Every note in this folder is a command of the chat (see own-prompts.ts); empty for none. */
	promptsFolder: string;
	/** How fast the chat model reads, learned from its replies; null before the first. */
	readSpeed: ReadSpeed | null;
	/** Said once that the model runs without a graphics card: that does not change from one session to the next. */
	processorNoticeShown: boolean;
}

/** The current settings schema; `migrateSettings` brings older saved data up to it. */
export const SETTINGS_VERSION = 4;

/**
 * Sampling sent with every chat request besides temperature. The Qwen3 model card warns that
 * greedy or near-greedy decoding "can lead to performance degradation and endless repetitions"
 * and recommends top_p 0.8–0.95, top_k 20 and a presence penalty of 0–2 against repetition;
 * a repeated tool call forty times over is exactly that failure. The penalty is kept low
 * because tool-call JSON legitimately repeats keys.
 */
export const SAMPLING = { top_p: 0.9, top_k: 20, presence_penalty: 0.5 } as const;

export const DEFAULT_SETTINGS: LocalVaultAgentSettings = {
	provider: "ollama",
	ollamaUrl: "http://localhost:11434",
	openaiUrl: "http://localhost:1234/v1",
	openaiKey: "",
	answerLanguage: "",
	setupShown: false,
	survey: "ask",
	answeredTurns: 0,
	model: "qwen3.5:9b",
	embeddingModel: "nomic-embed-text",
	semanticSearch: true,
	numCtx: 32768,
	temperature: 0.6,
	// Off by default since 0.5.0: on the benchmark vault qwen3.5:9b passed as many checks without
	// thinking (92–94/96) as with it (90–91/96) in a third of the time and with fewer tool calls.
	thinking: "off",
	showThinking: true,
	maxIterations: 60,
	maxToolResultChars: 12000,
	autoApproveEdits: false,
	autoContinue: true,
	gardenLearning: true,
	gardenChecks: allChecksOn(),
	keepAlive: "10m",
	warmUp: true,
	preSearch: true,
	excludedFolders: ["templates", "Templates"],
	extraSystemPrompt: "",
	conventionsNote: "AGENT.md",
	// Off by default since 0.5.3: the benchmark scored the same with gists off (114 vs 113), and the
	// pass runs the chat model once per note, which is an hour's work for a large vault on a modest GPU.
	gists: false,
	settingsVersion: SETTINGS_VERSION,
	dailyInboxHeading: "Capture",
	dailyTopicsFolder: "Topics",
	dailyMoveItems: true,
	// Not "blocks": those ask to write an id into a note as soon as a question is answered, and the first
	// thing a new user did was ask a question. A heading link needs no write.
	citations: "headings",
	visionModel: "",
	conceptFolders: [...DEFAULT_CONCEPT_FOLDERS],
	quizQuestions: 5,
	quizReviewFolder: "Quiz reviews",
	nightlyDaily: false,
	nightlyTime: "02:00",
	weeklyDigest: false,
	digestDay: 0,
	digestTime: "18:00",
	digestFolder: "Digests",
	jobRuns: {},
	outlineSize: "full",
	preSearchPassages: DEFAULT_PASSAGES,
	slowMachine: [],
	speedTest: null,
	quickAnswers: true,
	pastChats: DEFAULT_PAST_CHATS,
	promptsFolder: DEFAULT_PROMPTS_FOLDER,
	readSpeed: null,
	processorNoticeShown: false,
};

/**
 * A list of folders as it is saved, or as a person writes it into the file: one text (a folder per
 * line, as in the settings), a year as a number, a list in a list. Null when it says no folder at all.
 * A folder that is kept from the model must not open because its name was written another way.
 */
export function folderList(value: unknown): string[] | null {
	if (typeof value === "number") return [String(value)];
	if (typeof value === "string") return value.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
	return Array.isArray(value) ? value.flatMap((v) => folderList(v) ?? []) : null;
}

/**
 * Saved settings from an older version, filled in with current defaults. Version 1 (no
 * `settingsVersion`) defaulted temperature to 0.3, which is close enough to greedy to make
 * small models loop; a user still on that default moves to the new one, a changed value stays.
 * Versions 1 and 2 defaulted thinking to "auto" (on, for Qwen3); a user still on that default
 * moves to "off", which benchmarked as fast and as accurate. "On" chosen explicitly stays.
 * Version 4 turns gists off (same benchmark score, an hour of GPU work on a large vault) and
 * brings a context window above 32k back to 32k once: the benchmark scored the same at 64k, the
 * history sent to the model is capped at the 32k budget anyway, and the extra KV cache is what
 * forces Ollama to evict the embedding model on a 12 GB card. Both can be set again.
 * New installs link headings under an answer since 0.14.0 (`citations`); one already in use keeps the
 * block ids it had, chosen or not.
 * The checks of /garden (`gardenChecks`) need no version: a check that was never saved is on.
 */
export function migrateSettings(data: Partial<LocalVaultAgentSettings> | null): LocalVaultAgentSettings {
	const saved: Partial<LocalVaultAgentSettings> = { ...(data ?? {}) };
	// A value of the wrong kind (a file edited by hand, or by a sync) is as good as none: with
	// "excludedFolders": null the plugin did not start at all.
	for (const key of ["excludedFolders", "conceptFolders"] as const) saved[key] = folderList(saved[key]) ?? undefined;
	const kind = (v: unknown) => (Array.isArray(v) ? "list" : v === null ? "null" : typeof v);
	for (const key of Object.keys(DEFAULT_SETTINGS) as (keyof LocalVaultAgentSettings)[]) if (DEFAULT_SETTINGS[key] !== null && kind(saved[key]) !== kind(DEFAULT_SETTINGS[key])) delete saved[key];
	const version = typeof saved.settingsVersion === "number" ? saved.settingsVersion : 1;
	// The checks of /garden came with 0.11.0: settings saved before have none and keep every check
	// on, as does a check a later version adds. Always a new object, never the defaults' own.
	const settings: LocalVaultAgentSettings = { ...DEFAULT_SETTINGS, ...saved, jobRuns: { ...(saved.jobRuns ?? {}) }, gardenChecks: normalizeChecks(saved.gardenChecks) };
	// The slow-machine set-up came with 0.12.0: settings saved before have a full outline, four
	// passages and nothing to put back. What it changed is read back entry by entry, into a new
	// array, so "Put it back" restores the same values after a restart.
	settings.outlineSize = normalizeOutlineSize(saved.outlineSize);
	settings.preSearchPassages = normalizePassages(saved.preSearchPassages);
	settings.slowMachine = normalizeSlowChanges(saved.slowMachine);
	settings.speedTest = normalizeSpeedTest(saved.speedTest);
	settings.readSpeed = normalizeReadSpeed(saved.readSpeed);
	settings.pastChats = normalizePastChats(saved.pastChats);
	// Lists of its own, never the defaults': one that is added to would change what a new install gets.
	settings.excludedFolders = [...(saved.excludedFolders ?? DEFAULT_SETTINGS.excludedFolders)];
	settings.conceptFolders = [...(saved.conceptFolders ?? DEFAULT_SETTINGS.conceptFolders)];
	// Saved settings from before the setup checklist existed: an install already in use, which
	// must not get the first-run checklist on upgrade. A new install has no saved data yet.
	if (data && saved.setupShown === undefined) settings.setupShown = true;
	if (data && saved.citations === undefined) settings.citations = "blocks";
	if (version < 2 && saved.temperature === 0.3) settings.temperature = DEFAULT_SETTINGS.temperature;
	if (version < 3 && saved.thinking === "auto") settings.thinking = "off";
	if (version < 4) {
		if (saved.gists === true) settings.gists = false;
		if (typeof saved.numCtx === "number" && saved.numCtx > 32768) settings.numCtx = 32768;
	}
	settings.settingsVersion = SETTINGS_VERSION;
	return settings;
}

export { commandAllowedOn, folderKey, isExcluded, refusedByExclusion } from "./excluded";
