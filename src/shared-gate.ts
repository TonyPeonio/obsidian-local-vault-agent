import type { BusyGate } from "./busy";
import { lectureActivity, onLectureActivity, type LectureActivity } from "./lecture-companion";

/**
 * The model gate shared with Lecture Companion (status only, no locks). Each plugin tells the other
 * what it is doing with the model; each side's background work waits while the other side has work
 * the user started. Here: what this plugin reports (`ActivityReporter`), and how its scheduled jobs
 * and background gists wait while Lecture Companion records or writes something the user asked for
 * (`waitForLectureCompanion`, `LectureCompanionHold`). A wait is bounded (a stuck flag must not starve
 * the jobs), work already running is never stopped, and a Lecture Companion that is absent, older
 * (no `activity`) or switched off mid-wait lets the work go ahead at once, without a word.
 * Pure: no Obsidian imports; timers and the clock are passed in.
 */

/** What this plugin is doing with the chat model (its API's `activity()`). */
export interface LvaActivity {
	/** A turn the user started is running: a chat message, a slash command that uses the model, a quiz step. */
	chat: boolean;
	/** A scheduled job is running. */
	background: boolean;
}

/** Lecture Companion's `activity()` (LC 0.8.0), as `src/lecture-companion.ts` reads it. */
export type LcActivity = LectureActivity;

/** After this long of Lecture Companion reporting busy, background work goes ahead anyway. */
export const SHARED_GATE_MAX_WAIT_MS = 10 * 60_000;
/** How often a waiting job looks again (also when Lecture Companion calls back, to notice it being switched off). */
export const SHARED_GATE_POLL_MS = 5_000;

/** This plugin's activity, from who holds the busy gate. */
export function busyActivity(gate: Pick<BusyGate, "holder">): LvaActivity {
	const owner = gate.holder?.owner;
	return { chat: owner === "chat" || owner === "quiz", background: owner === "job" };
}

/**
 * `activity()` and `onActivity()` of this plugin's API, driven by the busy gate. A subscriber is
 * called only when the activity really changes (stopping a turn that has not unwound yet is not a
 * change), a subscriber that throws does not keep the others from being called, and `dispose()`
 * (on unload) drops every subscription.
 */
export class ActivityReporter {
	private subscribers = new Set<() => void>();
	private last: LvaActivity;
	private off: (() => void) | null;

	constructor(private gate: Pick<BusyGate, "holder" | "onChange">) {
		this.last = busyActivity(gate);
		this.off = gate.onChange(() => this.changed());
	}

	activity(): LvaActivity {
		return busyActivity(this.gate);
	}

	/** Calls `cb` whenever `activity()` would return something different. Returns an unsubscribe function. */
	onActivity(cb: () => void): () => void {
		if (!this.off || typeof cb !== "function") return () => undefined;
		// A wrapper per subscription: the same function subscribed twice is unsubscribed one at a time.
		const entry = () => cb();
		this.subscribers.add(entry);
		return () => {
			this.subscribers.delete(entry);
		};
	}

	dispose(): void {
		this.off?.();
		this.off = null;
		this.subscribers.clear();
	}

	private changed(): void {
		const now = busyActivity(this.gate);
		if (now.chat === this.last.chat && now.background === this.last.background) return;
		this.last = now;
		for (const s of Array.from(this.subscribers)) {
			try {
				s();
			} catch {
				// Another plugin's callback failed: that is its own business, the others are still told.
			}
		}
	}
}

/** Lecture Companion's API as found now (only its optional `activity` and `onActivity` matter here), or null. */
function read(getApi: () => unknown): object | null {
	try {
		const api = getApi();
		return api && typeof api === "object" ? api : null;
	} catch {
		return null;
	}
}

/**
 * True when Lecture Companion records or runs a request the user started, false when it does not,
 * null when there is nothing to ask (not installed, switched off, older without `activity`, or
 * `activity` threw): then nothing waits.
 */
export function lectureCompanionBusy(api: unknown): boolean | null {
	const a = lectureActivity(api);
	return a === null ? null : a.recording === true || a.summarizing === true;
}

export interface GateTimers {
	setTimeout(fn: () => void, ms: number): unknown;
	clearTimeout(id: unknown): void;
}

export interface WaitOptions {
	timers: GateTimers;
	/** Aborted on unload: the wait ends with "cancelled" and the work does not start. */
	signal?: AbortSignal;
	maxWaitMs?: number;
	pollMs?: number;
}

/** Why a wait ended: Lecture Companion is free, is not there (or cannot say), kept busy too long, or the plugin was unloaded. */
export type WaitEnd = "free" | "absent" | "timeout" | "cancelled";

/**
 * Resolves when background work may begin: at once when Lecture Companion is absent, older or not
 * busy; otherwise when it calls back (`onActivity`) or a look every `pollMs` finds it free or gone,
 * and after `maxWaitMs` at the latest. `getApi` is asked afresh each time, so a Lecture Companion
 * switched off or reloaded mid-wait is noticed (and a reloaded one is subscribed to again).
 * Never rejects.
 */
export function waitForLectureCompanion(getApi: () => unknown, opts: WaitOptions): Promise<WaitEnd> {
	if (opts.signal?.aborted) return Promise.resolve("cancelled");
	const first = lectureCompanionBusy(read(getApi));
	if (first !== true) return Promise.resolve(first === null ? "absent" : "free");
	const { timers, signal } = opts;
	return new Promise<WaitEnd>((resolve) => {
		let done = false;
		let sub: { api: object; off: (() => void) | null } | null = null;
		let poll: unknown = null;
		const unsubscribe = () => {
			const off = sub?.off;
			sub = null;
			try {
				off?.();
			} catch {
				// Its unsubscribe failed; the callback ignores calls after the end anyway.
			}
		};
		const finish = (end: WaitEnd) => {
			if (done) return;
			done = true;
			timers.clearTimeout(limit);
			if (poll !== null) timers.clearTimeout(poll);
			signal?.removeEventListener("abort", onAbort);
			unsubscribe();
			resolve(end);
		};
		const subscribe = (api: object) => {
			if (sub?.api === api) return;
			unsubscribe();
			const entry: { api: object; off: (() => void) | null } = { api, off: null };
			sub = entry;
			// Null when it cannot subscribe (older, or subscribing failed): the looks every few seconds still notice the change.
			const off = onLectureActivity(api, () => check());
			if (!off) return;
			// It may have called back already, and the wait may be over.
			if (done || sub !== entry) {
				try {
					off();
				} catch {
					// As above.
				}
			} else entry.off = off;
		};
		const check = () => {
			if (done) return;
			const api = read(getApi);
			const busy = lectureCompanionBusy(api);
			if (busy === null) return finish("absent");
			if (!busy) return finish("free");
			subscribe(api!);
		};
		const tick = () => {
			poll = null;
			check();
			if (!done) poll = timers.setTimeout(tick, opts.pollMs ?? SHARED_GATE_POLL_MS);
		};
		const onAbort = () => finish("cancelled");
		const limit = timers.setTimeout(() => finish("timeout"), opts.maxWaitMs ?? SHARED_GATE_MAX_WAIT_MS);
		signal?.addEventListener("abort", onAbort);
		poll = timers.setTimeout(tick, opts.pollMs ?? SHARED_GATE_POLL_MS);
		check();
	});
}

/**
 * For background work that asks before each step whether it may go on (gists): true while Lecture
 * Companion is busy, but no longer once it has been busy for `maxMs` without a break.
 */
export class LectureCompanionHold {
	private since: number | null = null;

	constructor(
		private getApi: () => unknown,
		private now: () => number = () => Date.now(),
		private maxMs = SHARED_GATE_MAX_WAIT_MS,
	) {}

	holds(): boolean {
		if (lectureCompanionBusy(read(this.getApi)) !== true) {
			this.since = null;
			return false;
		}
		const now = this.now();
		if (this.since === null) this.since = now;
		return now - this.since < this.maxMs;
	}
}
