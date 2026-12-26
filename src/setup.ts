import type { FoundServer } from "./find-servers";
import type { MachineTier } from "./hardware";
import { t } from "./i18n";
import { isCloudModel, sameModel, type ModelInfo } from "./ollama";
import { describeChange, measuredSlow, slowBundlePlan, slowOffer, type SlowSettings, type SpeedTest } from "./slow-machine";

/**
 * The first-run checklist: is the model server there, is there a chat model that can call tools,
 * an embedding model, a built index. Each step says what is wrong in one line and which fix to
 * offer. Pure: the dialog fills it in with live data.
 */

export type { MachineTier } from "./hardware";

export type StepState = "ok" | "missing" | "warn" | "unknown";

/** What a button of the checklist does: download a model, switch to an installed one, build the index, open settings, open Ollama's download page, open the page that says how a server on another computer is reached, use another server found on this computer, set up for a slow machine or put that back. */
export type SetupFix =
	| { kind: "pull"; model: string; role: "chat" | "embed" }
	| { kind: "use"; model: string; role: "chat" | "embed" }
	| { kind: "index" }
	| { kind: "settings" }
	| { kind: "getOllama" }
	| { kind: "network" }
	| { kind: "server"; server: FoundServer }
	| { kind: "slow" }
	| { kind: "slowBack" };

export interface SetupStep {
	id: "server" | "chat" | "embed" | "index" | "speed" | "memory";
	state: StepState;
	detail: string;
	/** The fix to offer. */
	fix?: SetupFix;
	/** A second way, offered beside it as the quieter button. */
	alt?: SetupFix;
}

/** The chat model the README recommends for each machine (benchmarked on qwen3.5). */
export const RECOMMENDED: Record<MachineTier, string> = {
	"24": "qwen3.5:35b-a3b",
	"12": "qwen3.5:9b",
	"8": "qwen3.5:4b",
	cpu: "qwen3.5:4b",
};
export const RECOMMENDED_EMBED = "nomic-embed-text";

/** Download sizes in MB, as ollama.com lists them (December 2026). Models not listed here have no size on their button. */
const DOWNLOAD_MB: Record<string, number> = { "qwen3.5:35b-a3b": 22000, "qwen3.5:9b": 6600, "qwen3.5:4b": 3300, "nomic-embed-text": 274 };

/** "3.3 GB", "274 MB". */
function formatMb(mb: number): string {
	return mb >= 1000 ? `${(mb / 1000).toFixed(mb >= 10000 ? 0 : 1)} GB` : `${Math.round(mb)} MB`;
}

/** The size of the downloads together, or "" when one of them is not known. */
export function downloadSize(models: string[]): string {
	const sizes = models.map((m) => DOWNLOAD_MB[m]);
	return sizes.length > 0 && sizes.every((s) => s !== undefined) ? formatMb(sizes.reduce((a, b) => a + b, 0)) : "";
}

/** Ollama's download page, opened in the browser. */
export const OLLAMA_DOWNLOAD_URL = "https://ollama.com/download";

/** How a server on another computer is reached, step by step for each system; opened in the browser. */
export const NETWORK_GUIDE_URL = "https://github.com/TonyPeonio/obsidian-local-vault-agent/blob/main/docs/models.md#ollama-from-a-different-machine-or-on-mobile";

/** Models that are probably embedding models (by capability, else by name). */
export function isEmbedding(m: ModelInfo): boolean {
	return m.capabilities ? m.capabilities.includes("embedding") && !m.capabilities.includes("completion") : /embed|bge|e5-|gte-|minilm/i.test(m.name);
}

/** Models that can call tools (by capability when the server says, else every non-embedding model). */
export function canCallTools(m: ModelInfo): boolean {
	return m.capabilities ? m.capabilities.includes("tools") : !isEmbedding(m);
}

/** Why the agent cannot use an installed model, or null when it can (as far as the server says). */
export function unusableReason(model: ModelInfo): string | null {
	// An empty list is a server that could not tell (a model file it cannot inspect), not a model that
	// can do nothing: it is judged by its name, as when no list is sent. Hiding a model that works is
	// worse than listing one that does not.
	const m = model.capabilities?.length ? model : { ...model, capabilities: undefined };
	if (isEmbedding(m)) return "embedding model";
	if (!canCallTools(m)) return "cannot call tools";
	return null;
}

/** The largest model file, in GB, worth suggesting per tier: it has to fit beside its context. */
const FITS_GB: Record<MachineTier, number> = { "24": 22.5, "12": 9, "8": 6, cpu: 6 };

/**
 * The best chat model among those already installed, or null when none can be used: the one
 * recommended for the machine, else another of the family the plugin is measured on, else the
 * largest that fits, else the smallest there is. Never one that runs on Ollama's servers
 * ("gpt-oss:120b-cloud"): the plugin promises that notes stay on this computer, so sending them
 * away has to be the user's own choice in the model list.
 */
export function bestInstalled(models: ModelInfo[], tier: MachineTier): ModelInfo | null {
	const usable = models.filter((m) => unusableReason(m) === null && !isCloudModel(m.name));
	const recommended = usable.find((m) => sameModel(m.name, RECOMMENDED[tier]));
	if (recommended) return recommended;
	const fits = usable.filter((m) => m.size <= FITS_GB[tier] * 1e9);
	if (fits.length === 0) return usable.reduce<ModelInfo | null>((a, b) => (a && a.size <= b.size ? a : b), null);
	const measured = (m: ModelInfo) => (/^qwen3\.5\b/i.test(m.name) ? 1 : 0);
	return fits.reduce((a, b) => (measured(b) - measured(a) || b.size - a.size) > 0 ? b : a);
}

/** Whether a failed message says that the model is not installed. */
export function isModelMissing(message: string): boolean {
	return /\bmodel\b.*\bnot found\b|try pulling it first/i.test(message);
}

/** Whether a failed message is one the setup checklist can mend: no server, or a model that is not there or cannot call tools. */
export function isSetupProblem(message: string): boolean {
	return isModelMissing(message) || /^Cannot reach |does not support tools/i.test(message);
}

/**
 * Whether a failed message says that the model did not fit into the memory: "yes" in the server's
 * own words, "maybe" when it only broke off, or says itself that this may be the reason. Null for
 * everything else. The checklist has nothing to mend then, so this is not a setup problem.
 */
export function memoryProblem(message: string): "yes" | "maybe" | null {
	if (/may have crashed or run out of memory|may be due to resource limitations/i.test(message)) return "maybe";
	return /requires more system memory|too large for system memory|out of memory|(?:insufficient|not enough) (?:system |free |available )?memory|unable to allocate/i.test(message) ? "yes" : null;
}

/** What the plugin knows about the server when it checks it outside the setup checklist. */
export interface ServerCheck {
	provider: "ollama" | "openai";
	baseUrl: string;
	/** null when the server could not be reached. */
	models: ModelInfo[] | null;
	serverError?: string;
	chatModel: string;
	embeddingModel: string;
	semanticSearch: boolean;
}

/**
 * One sentence for the user when the server or a chosen model is missing, or null when all is
 * there. `log` is the same for the plugin's log, without the advice.
 */
export function serverProblem(c: ServerCheck): { message: string; log: string } | null {
	if (!c.models) {
		const why = c.serverError ? ` (${c.serverError})` : "";
		return {
			message: `Local Vault Agent cannot reach ${c.provider === "ollama" ? "Ollama" : "the model server"} at ${c.baseUrl}${why}. Start it or fix the URL in settings.`,
			log: `Server unreachable at ${c.baseUrl}${why}`,
		};
	}
	const models = c.models;
	const missing: string[] = [];
	if (!models.some((m) => sameModel(m.name, c.chatModel))) missing.push(c.chatModel);
	if (c.semanticSearch && !models.some((m) => sameModel(m.name, c.embeddingModel))) missing.push(c.embeddingModel);
	if (missing.length === 0) return null;
	const one = missing.length === 1;
	return {
		message: `Local Vault Agent: model${one ? "" : "s"} not installed: ${missing.join(", ")}. Open the setup checklist to download ${one ? "it" : "them"}, or pick another model in settings.`,
		log: `Models not installed: ${missing.join(", ")}`,
	};
}

/**
 * Whether to look at the server when Obsidian starts. Only when a scheduled job is switched on,
 * and then without a notice: someone who never opens the chat in a session is not told, on every
 * launch, that Ollama is not running.
 */
export function checksServerAtStartup(s: { nightlyDaily: boolean; weeklyDigest: boolean }): boolean {
	return s.nightlyDaily || s.weeklyDigest;
}

export interface SetupInput {
	provider: "ollama" | "openai";
	/** null when the server could not be reached. */
	models: ModelInfo[] | null;
	serverError?: string;
	chatModel: string;
	embeddingModel: string;
	semanticSearch: boolean;
	/** Semantic search is switched on, and this device does without the index (see this-device.ts): `semanticSearch` is false then. */
	notHere?: boolean;
	index: { indexedFiles: number; building: boolean; pending: number; lastError?: string | null; leftOut?: unknown[]; /** Made with another embedding model than the one chosen: not used until it is made again. */ outdated?: boolean };
	notes: number;
	tier: MachineTier;
	/** Other model servers found running on this computer while the configured one did not answer. */
	found?: FoundServer[];
	/** A phone or tablet: the model has to run on another computer. */
	mobile?: boolean;
	/** The configured address is another computer's. */
	remote?: boolean;
	/** The settings the set-up for a slow machine works on, and what the last speed test measured. Without it the checklist has its four steps. */
	slow?: SlowSettings & { speedTest: SpeedTest | null };
	/** This computer runs the model, has no graphics card of its own and only this much memory, in GB (see `littleMemory`). */
	littleMemoryGb?: number | null;
}

/**
 * A fifth step, only when there is something to press: the last speed test (with the chat model
 * now chosen) measured a slow machine and the set-up would change something, or the set-up is in
 * place and can be put back. A machine that was not measured, or not slow, gets no such step,
 * unless it has so little memory that the model may not load: then no speed can be measured, and
 * the same set-up is what helps. A model that was measured did load, so the memory is not named.
 */
export function speedStep(i: Pick<SetupInput, "chatModel" | "slow" | "littleMemoryGb">): SetupStep | null {
	if (!i.slow) return null;
	const speed = i.slow.speedTest;
	const slow = measuredSlow(speed, i.chatModel);
	const little = i.littleMemoryGb && !(speed && sameModel(speed.model, i.chatModel)) ? i.littleMemoryGb : null;
	const offer = slowOffer(i.slow, slow || little !== null);
	if (!offer || (!offer.apply && !offer.putBack)) return null;
	const id = little === null ? "speed" : "memory";
	if (offer.putBack) return { id, state: "ok", detail: `Set up for a slow machine. It changed: ${i.slow.slowMachine.map(describeChange).join("; ")}.`, fix: { kind: "slowBack" } };
	if (little !== null) return { id, state: "warn", detail: t("memory.step", { gb: Math.round(little), changes: slowBundlePlan(i.slow).map(describeChange).join("; ") }), fix: { kind: "slow" } };
	return {
		id,
		state: "warn",
		detail: `The last speed test measured about ${Math.round(speed?.tokensPerSecond ?? 0)} tokens a second with ${speed?.model ?? i.chatModel}: a slow machine. One press gives the model less to read with every message (${slowBundlePlan(i.slow).map(describeChange).join("; ")}). How much faster that makes it was not measured, and you can put it back.`,
		fix: { kind: "slow" },
	};
}

export function evaluateSetup(i: SetupInput): SetupStep[] {
	const steps = evaluateBasics(i);
	const speed = speedStep(i);
	return speed ? [...steps, speed] : steps;
}

function evaluateBasics(i: SetupInput): SetupStep[] {
	const steps: SetupStep[] = [];
	const pullable = i.provider === "ollama";
	if (!i.models) {
		steps.push(serverMissing(i));
		steps.push({ id: "chat", state: "unknown", detail: "Waiting for the server." });
		steps.push({ id: "embed", state: "unknown", detail: "Waiting for the server." });
		steps.push({ id: "index", state: "unknown", detail: "Waiting for the server." });
		return steps;
	}
	steps.push({ id: "server", state: "ok", detail: `${i.models.length} model${i.models.length === 1 ? "" : "s"} available.` });

	const chat = i.models.find((m) => sameModel(m.name, i.chatModel));
	const recommended = RECOMMENDED[i.tier];
	const best = bestInstalled(i.models, i.tier);
	const pull: SetupFix = { kind: "pull", model: recommended, role: "chat" };
	// (The same question the model picker asks: a model it calls usable is not refused here.)
	if (chat && unusableReason(chat) === null) steps.push({ id: "chat", state: "ok", detail: chat.capabilities?.length === 0 ? t("setup.chat.unsure", { model: chat.name }) : `${chat.name} is installed and can call tools.` });
	else if (chat) steps.push({ id: "chat", state: "missing", detail: `${chat.name} cannot call tools, which the agent needs.`, fix: best ? { kind: "use", model: best.name, role: "chat" } : pullable ? pull : { kind: "settings" } });
	else if (best && (!pullable || sameModel(best.name, recommended))) steps.push({ id: "chat", state: "missing", detail: `${i.chatModel} is not installed, but ${best.name} is.`, fix: { kind: "use", model: best.name, role: "chat" } });
	else if (best) {
		// Something that works is here already: a download is the better model, not the only way.
		steps.push({ id: "chat", state: "missing", detail: `${recommended} is recommended for this machine. You already have ${best.name}, which can call tools; the plugin was not measured with it.`, fix: pull, alt: { kind: "use", model: best.name, role: "chat" } });
	} else steps.push({ id: "chat", state: "missing", detail: pullable ? `No chat model is installed yet. ${recommended} is recommended for this machine.` : "The server lists no chat model. Load one in it, then check again.", fix: pullable ? pull : { kind: "settings" } });

	if (!i.semanticSearch) steps.push({ id: "embed", state: "warn", detail: i.notHere ? t("setup.index.notHere") : "Semantic search is off; keyword search only.", fix: { kind: "settings" } });
	else if (i.models.some((m) => sameModel(m.name, i.embeddingModel))) steps.push({ id: "embed", state: "ok", detail: `${i.embeddingModel} is installed.` });
	else {
		const other = i.models.find(isEmbedding);
		steps.push({ id: "embed", state: "missing", detail: `${i.embeddingModel} is not installed; search falls back to keywords.`, fix: pullable ? { kind: "pull", model: i.embeddingModel || RECOMMENDED_EMBED, role: "embed" } : other ? { kind: "use", model: other.name, role: "embed" } : { kind: "settings" } });
	}

	if (!i.semanticSearch) steps.push({ id: "index", state: "warn", detail: i.notHere ? t("setup.index.notHere") : "No index without semantic search." });
	// Before the error: that is of the last try until the first note of this one is done, which can take minutes.
	else if (i.index.building) steps.push({ id: "index", state: "warn", detail: `Indexing… ${i.index.indexedFiles} of ${i.index.indexedFiles + i.index.pending} notes.` });
	else if (i.index.lastError) steps.push({ id: "index", state: "missing", detail: `Index error: ${i.index.lastError}`, fix: { kind: "index" } });
	else if (i.index.outdated && i.index.indexedFiles > 0) steps.push({ id: "index", state: "missing", detail: "Your notes were indexed with another embedding model. Until they are indexed again they are found by their words only.", fix: { kind: "index" } });
	else if (i.index.indexedFiles === 0 && i.notes > 0) steps.push({ id: "index", state: "missing", detail: `None of your ${i.notes} notes are indexed yet.`, fix: { kind: "index" } });
	else steps.push({ id: "index", state: "ok", detail: `${i.index.indexedFiles} notes indexed.${i.index.leftOut?.length ? ` ${t("index.leftOut", { n: i.index.leftOut.length })}` : ""}` });
	return steps;
}

/** The first step when the configured server does not answer: what to do depends on where it should be running. */
function serverMissing(i: SetupInput): SetupStep {
	const why = i.serverError ? ` (${i.serverError})` : "";
	const settings: SetupFix = { kind: "settings" };
	const step = (detail: string, fix: SetupFix, alt?: SetupFix): SetupStep => ({ id: "server", state: "missing", detail, fix, ...(alt ? { alt } : {}) });
	const name = i.provider === "ollama" ? "Ollama" : "The model server";
	// The right address alone is not enough: started as it comes, the server hears only its own computer, and the message stays the same.
	const listen = t(i.provider === "ollama" ? "setup.listen.ollama" : "setup.listen.server");
	if (i.mobile) return step(`${name} is not reachable${why}. A phone or tablet cannot run the model itself: start the server on a computer in your network and set its address in settings. ${listen}`, settings, { kind: "network" });
	const other = i.found?.[0];
	if (other) {
		const n = other.models.length;
		return step(`${name} is not reachable${why}, but ${other.name} is running on this computer with ${n} model${n === 1 ? "" : "s"}.`, { kind: "server", server: other }, i.provider === "ollama" && !i.remote ? { kind: "getOllama" } : settings);
	}
	if (i.remote) return step(`${name} is not reachable at its address on another computer${why}. Start it there, or fix the URL in settings. ${listen}`, settings, { kind: "network" });
	if (i.provider === "ollama") return step(`Ollama is not running${why}. It is the free program that runs the model on your computer. Install and start it; this list notices by itself. LM Studio, Jan and llama.cpp work too.`, { kind: "getOllama" }, settings);
	return step(`The server is not reachable${why}. Start it (LM Studio: enable the local server) or fix the URL in settings.`, settings);
}

/**
 * What "Set everything up" does, in order: the first fix of every step that only needs a download,
 * an installed model or the index. Empty unless the server answers and there are at least two such
 * steps; a single one has its own button. The index is left out when the embedding model comes with
 * the plan, because choosing that model starts it.
 */
export function setupPlan(steps: SetupStep[]): SetupFix[] {
	const fixes = steps.filter((s) => s.state === "missing").map((s) => s.fix);
	if (steps[0]?.state !== "ok" || !fixes.every((f) => f?.kind === "pull" || f?.kind === "use" || f?.kind === "index")) return [];
	if (fixes.length < 2) return [];
	const plan = fixes as SetupFix[];
	const embeds = plan.some((f) => (f.kind === "pull" || f.kind === "use") && f.role === "embed");
	return embeds ? plan.filter((f) => f.kind !== "index") : plan;
}

export function setupComplete(steps: SetupStep[]): boolean {
	return steps.every((s) => s.state === "ok" || s.state === "warn");
}

/** "1.2 GB of 6.6 GB (18%)" from a pull's progress; the percentage alone when the size is not known, the server's own words before there is one. */
export function formatProgress(fraction: number | null, status: string, bytes?: { done: number; total: number }): string {
	if (fraction === null) return status || "starting…";
	const pct = `${Math.round(fraction * 100)}%`;
	return bytes && bytes.total > 0 ? `${formatMb(bytes.done / 1e6)} of ${formatMb(bytes.total / 1e6)} (${pct})` : pct;
}
