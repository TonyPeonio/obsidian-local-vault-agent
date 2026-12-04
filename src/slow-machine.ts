import { sameModel } from "./ollama";
import type { OutlineSize } from "./outline";
import { MIN_NUM_CTX, isSlowSpeed } from "./tune";

/**
 * "Set up for a slow machine": one button, offered when the speed test measured a slow machine,
 * that makes what the model reads with every message smaller. It changes three settings, each only
 * when it is larger than the bundle's value, remembers what they were, and "Put it back" restores
 * exactly those, leaving alone whatever was changed by hand in between. Pure: the plugin saves the
 * settings, the dialogs show the lines. Nothing here asks the model anything, and nothing here was
 * measured: no line promises a speed-up.
 *
 * Left out on purpose: the list of tools sent with every request. Which tools a small model can do
 * without needs a benchmark first.
 */

/** One setting the bundle changed: what it was and what the bundle made it. */
export type SlowChange =
	| { key: "numCtx"; from: number; to: number }
	| { key: "outlineSize"; from: OutlineSize; to: OutlineSize }
	| { key: "preSearchPassages"; from: number; to: number };

export type SlowKey = SlowChange["key"];

/** The settings the bundle reads and writes, and its own record of what it changed (saved with them). */
export interface SlowSettings {
	numCtx: number;
	outlineSize: OutlineSize;
	preSearchPassages: number;
	/** What the bundle changed and has not been put back; empty when it is not in place. */
	slowMachine: SlowChange[];
}

/** What the last speed test measured: which model, and how fast it wrote. */
export interface SpeedTest {
	model: string;
	tokensPerSecond: number;
}

/** The bundle's context window: the smallest the plugin recommends anywhere. */
export const SLOW_NUM_CTX = MIN_NUM_CTX;
/** The bundle's number of passages from the search made before the first reply. */
export const SLOW_PASSAGES = 3;
/** Passages from that search when nothing was set. */
export const DEFAULT_PASSAGES = 4;
/** The most `search_passages` returns. */
export const MAX_PASSAGES = 20;
/** What the setting "Passages from that search" offers: every number from 2 to 8, as the README says. */
export const PASSAGE_CHOICES: readonly number[] = [2, 3, 4, 5, 6, 7, 8];

const ORDER: SlowKey[] = ["numCtx", "outlineSize", "preSearchPassages"];
const LABEL: Record<SlowKey, string> = {
	numCtx: "Context window",
	outlineSize: "Vault outline",
	preSearchPassages: "Passages from the search before the first reply",
};

function read(s: SlowSettings, key: SlowKey): number | OutlineSize {
	return s[key];
}

function write(s: SlowSettings, key: SlowKey, value: number | OutlineSize): void {
	if (key === "outlineSize") {
		if (value === "full" || value === "short") s.outlineSize = value;
	} else if (typeof value === "number") s[key] = value;
}

/** What a press would change now: each setting only when it is larger than the bundle's value. */
export function slowBundlePlan(s: SlowSettings): SlowChange[] {
	const plan: SlowChange[] = [];
	if (s.numCtx > SLOW_NUM_CTX) plan.push({ key: "numCtx", from: s.numCtx, to: SLOW_NUM_CTX });
	if (s.outlineSize !== "short") plan.push({ key: "outlineSize", from: s.outlineSize, to: "short" });
	if (s.preSearchPassages > SLOW_PASSAGES) plan.push({ key: "preSearchPassages", from: s.preSearchPassages, to: SLOW_PASSAGES });
	return plan;
}

/**
 * Applies the bundle and returns what this press changed (nothing on a second press). The record
 * keeps the old value of every setting it changed; a setting changed again after a change by hand
 * is remembered with the value it had just before this press.
 */
export function applySlowBundle(s: SlowSettings): SlowChange[] {
	const changed = slowBundlePlan(s);
	if (changed.length === 0) return changed;
	for (const c of changed) write(s, c.key, c.to);
	const now = new Set(changed.map((c) => c.key));
	const record = [...s.slowMachine.filter((c) => !now.has(c.key)), ...changed];
	s.slowMachine = record.sort((a, b) => ORDER.indexOf(a.key) - ORDER.indexOf(b.key));
	return changed;
}

export interface PutBack {
	/** Settings given their old value back. */
	restored: SlowChange[];
	/** Settings no longer at what the bundle set: changed by hand since, and left as they are. */
	left: { change: SlowChange; now: number | OutlineSize }[];
}

/** Restores every setting that is still at what the bundle set, leaves the others, and forgets the record. */
export function putBackSlowBundle(s: SlowSettings): PutBack {
	const result: PutBack = { restored: [], left: [] };
	for (const c of s.slowMachine) {
		const now = read(s, c.key);
		if (now === c.to) {
			write(s, c.key, c.from);
			result.restored.push(c);
		} else result.left.push({ change: c, now });
	}
	s.slowMachine = [];
	return result;
}

/** "Context window: 32768 → 16384". */
export function describeChange(c: SlowChange): string {
	return `${LABEL[c.key]}: ${c.from} → ${c.to}`;
}

/** What to show after "Set up for a slow machine" was pressed: exactly what this press changed. */
export function appliedLines(changed: SlowChange[], s: SlowSettings): string[] {
	if (changed.length > 0) return ["Set up for a slow machine. Changed:", ...changed.map(describeChange), 'You can put it back at any time: "Put it back" restores these values.'];
	return [s.slowMachine.length > 0 ? "Nothing more to change: the set-up for a slow machine is already in place." : "Nothing to change: these settings are already as small as the set-up for a slow machine makes them."];
}

/** What to show after "Put it back": each value restored, and each one left alone because it was changed by hand. */
export function putBackLines(r: PutBack): string[] {
	if (r.restored.length === 0 && r.left.length === 0) return ["Nothing to put back."];
	const lines: string[] = [];
	if (r.restored.length > 0) lines.push("Put back:", ...r.restored.map((c) => `${LABEL[c.key]}: ${c.to} → ${c.from}`));
	for (const { change, now } of r.left) lines.push(`${LABEL[change.key]}: left at ${now}, which you set yourself afterwards (it was ${change.from} before the set-up).`);
	return lines;
}

/** Whether the last speed test, made with the chat model now chosen, measured a slow machine. */
export function measuredSlow(speed: SpeedTest | null | undefined, chatModel: string): boolean {
	return !!speed && sameModel(speed.model, chatModel) && isSlowSpeed(speed.tokensPerSecond);
}

export interface SlowOffer {
	/** What to say: what a press would change, or what is in place. */
	lines: string[];
	/** Offer "Set up for a slow machine". */
	apply: boolean;
	/** Offer "Put it back". */
	putBack: boolean;
}

/**
 * What the speed test's result and the setup checklist show about the bundle, or null when there
 * is nothing to say: a machine that is not slow, with nothing to put back, is not offered it.
 */
export function slowOffer(s: SlowSettings, slow: boolean): SlowOffer | null {
	const plan = slow ? slowBundlePlan(s) : [];
	const inPlace = s.slowMachine.length > 0;
	if (!inPlace && !slow) return null;
	const lines: string[] = [];
	if (inPlace) lines.push("Set up for a slow machine. It changed:", ...s.slowMachine.map(describeChange));
	if (plan.length > 0) {
		lines.push(inPlace ? "Pressing it again would change:" : "This is a slow machine. One press gives the model less to read with every message. It would change:", ...plan.map(describeChange));
		lines.push('How much faster that makes it was not measured. "Put it back" restores your values.');
	} else if (!inPlace) lines.push("This is a slow machine, and the settings are already as small as the set-up for a slow machine makes them.");
	return { lines, apply: plan.length > 0, putBack: inPlace };
}

/** The record as saved, read back: only well-formed entries for the three settings, one per setting. */
export function normalizeSlowChanges(value: unknown): SlowChange[] {
	if (!Array.isArray(value)) return [];
	const byKey = new Map<SlowKey, SlowChange>();
	for (const raw of value as unknown[]) {
		if (!raw || typeof raw !== "object") continue;
		const { key, from, to } = raw as { key?: unknown; from?: unknown; to?: unknown };
		if (key === "outlineSize") {
			if (isOutlineSize(from) && isOutlineSize(to)) byKey.set(key, { key, from, to });
		} else if (key === "numCtx" || key === "preSearchPassages") {
			if (isCount(from) && isCount(to)) byKey.set(key, { key, from, to });
		}
	}
	return ORDER.flatMap((k) => byKey.get(k) ?? []);
}

/** The remembered speed test as saved, or null when there is none or it is not one. */
export function normalizeSpeedTest(value: unknown): SpeedTest | null {
	if (!value || typeof value !== "object") return null;
	const { model, tokensPerSecond } = value as { model?: unknown; tokensPerSecond?: unknown };
	return typeof model === "string" && model !== "" && typeof tokensPerSecond === "number" && Number.isFinite(tokensPerSecond) && tokensPerSecond >= 0 ? { model, tokensPerSecond } : null;
}

/** A saved number of passages, or the default when it is not a whole number the search accepts. */
export function normalizePassages(value: unknown): number {
	return isCount(value) && value <= MAX_PASSAGES ? value : DEFAULT_PASSAGES;
}

export function normalizeOutlineSize(value: unknown): OutlineSize {
	return value === "short" ? "short" : "full";
}

function isOutlineSize(v: unknown): v is OutlineSize {
	return v === "full" || v === "short";
}

function isCount(v: unknown): v is number {
	return typeof v === "number" && Number.isInteger(v) && v >= 1;
}
