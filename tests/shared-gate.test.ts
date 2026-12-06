import { readFileSync } from "fs";
import { resolve } from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BusyGate } from "../src/busy";
import LocalVaultAgentPlugin from "../src/main";
import { PendingQueue, type JobId, type JobRetry } from "../src/scheduler";
import { ActivityReporter, LectureCompanionHold, SHARED_GATE_MAX_WAIT_MS, SHARED_GATE_POLL_MS, busyActivity, lectureCompanionBusy, waitForLectureCompanion, type LcActivity, type WaitEnd } from "../src/shared-gate";

/** A stand-in for Lecture Companion's API: its activity is set by the test, and it calls back like LC 0.8.0. */
function fakeLc(opts: { onActivity?: boolean; activity?: boolean } = {}) {
	const state: LcActivity = { recording: false, summarizing: false, background: false };
	const subs = new Set<() => void>();
	const api: Record<string, unknown> = { version: 1 };
	if (opts.activity !== false) api.activity = () => ({ ...state });
	if (opts.onActivity !== false)
		api.onActivity = (cb: () => void) => {
			subs.add(cb);
			return () => subs.delete(cb);
		};
	return {
		api,
		subs,
		set(next: Partial<LcActivity>, notify = true) {
			Object.assign(state, next);
			if (notify) for (const s of Array.from(subs)) s();
		},
	};
}

const timers = { setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms), clearTimeout: (id: unknown) => clearTimeout(id as ReturnType<typeof setTimeout>) };

/** The wait's end, or "pending" when it has not ended yet. */
function track(p: Promise<WaitEnd>) {
	const out: { end: WaitEnd | "pending" } = { end: "pending" };
	void p.then((e) => (out.end = e));
	return out;
}

describe("what this plugin reports to Lecture Companion", () => {
	it("says chat for a chat turn or a quiz step, background for a scheduled job, neither when free", () => {
		const gate = new BusyGate();
		expect(busyActivity(gate)).toEqual({ chat: false, background: false });
		const chat = gate.acquire("chat")!;
		expect(busyActivity(gate)).toEqual({ chat: true, background: false });
		chat.release();
		const quiz = gate.acquire("quiz")!;
		expect(busyActivity(gate)).toEqual({ chat: true, background: false });
		quiz.release();
		gate.acquire("job", "Nightly");
		expect(busyActivity(gate)).toEqual({ chat: false, background: true });
	});

	it("calls back only on a real change, and not after unsubscribing", () => {
		const gate = new BusyGate();
		const reporter = new ActivityReporter(gate);
		const seen: string[] = [];
		const off = reporter.onActivity(() => seen.push(JSON.stringify(reporter.activity())));
		const chat = gate.acquire("chat")!;
		// Stopping is not a change: the turn still has the model until it has unwound.
		chat.stop();
		chat.release();
		expect(seen).toEqual(['{"chat":true,"background":false}', '{"chat":false,"background":false}']);
		off();
		gate.acquire("job")!.release();
		expect(seen.length).toBe(2);
	});

	it("keeps calling the other subscribers when one throws, and the plugin's own gate goes on", () => {
		const gate = new BusyGate();
		const reporter = new ActivityReporter(gate);
		let calls = 0;
		reporter.onActivity(() => {
			throw new Error("their bug");
		});
		reporter.onActivity(() => calls++);
		const lease = gate.acquire("chat")!;
		expect(calls).toBe(1);
		lease.release();
		expect(calls).toBe(2);
		expect(gate.busy).toBe(false);
	});

	it("drops every subscription on dispose, and takes none after", () => {
		const gate = new BusyGate();
		const reporter = new ActivityReporter(gate);
		let calls = 0;
		reporter.onActivity(() => calls++);
		reporter.dispose();
		const late = reporter.onActivity(() => calls++);
		gate.acquire("chat")!.release();
		expect(calls).toBe(0);
		expect(() => late()).not.toThrow();
		// The gate no longer calls the reporter at all.
		expect((gate as unknown as { listeners: Set<unknown> }).listeners.size).toBe(0);
	});

	it("is on the public api object, still version 1, and is dropped on unload", () => {
		const source = readFileSync(resolve(__dirname, "../src/main.ts"), "utf8");
		const api = /this\.api = \{([\s\S]*?)\n\t\t\};/.exec(source)?.[1] ?? "";
		expect(api).toMatch(/version: 1,/);
		expect(api).toMatch(/activity: \(\) => activity\.activity\(\),/);
		expect(api).toMatch(/onActivity: \(cb\) => activity\.onActivity\(cb\),/);
		expect(source).toMatch(/const activity = new ActivityReporter\(this\.busy\);\r?\n\t\tthis\.register\(\(\) => activity\.dispose\(\)\);/);
	});
});

describe("reading Lecture Companion's activity", () => {
	it("is busy only for a recording or a request the user started, and has nothing to say when absent, old or failing", () => {
		const lc = fakeLc();
		expect(lectureCompanionBusy(lc.api)).toBe(false);
		lc.set({ background: true });
		expect(lectureCompanionBusy(lc.api)).toBe(false);
		lc.set({ recording: true });
		expect(lectureCompanionBusy(lc.api)).toBe(true);
		lc.set({ recording: false, summarizing: true });
		expect(lectureCompanionBusy(lc.api)).toBe(true);
		expect(lectureCompanionBusy(null)).toBeNull();
		expect(lectureCompanionBusy(fakeLc({ activity: false }).api)).toBeNull();
		expect(
			lectureCompanionBusy({
				activity: () => {
					throw new Error("x");
				},
			}),
		).toBeNull();
	});
});

describe("a background job waiting for Lecture Companion", () => {
	beforeEach(() => vi.useFakeTimers());
	afterEach(() => vi.useRealTimers());

	it("does not wait when Lecture Companion is absent, old, or free", async () => {
		expect(await waitForLectureCompanion(() => null, { timers })).toBe("absent");
		expect(
			await waitForLectureCompanion(
				() => {
					throw new Error("registry gone");
				},
				{ timers },
			),
		).toBe("absent");
		expect(await waitForLectureCompanion(() => fakeLc({ activity: false }).api, { timers })).toBe("absent");
		expect(await waitForLectureCompanion(() => fakeLc().api, { timers })).toBe("free");
		expect(vi.getTimerCount()).toBe(0);
	});

	it("waits while it records, and goes ahead as soon as it calls back free", async () => {
		const lc = fakeLc();
		lc.set({ recording: true });
		const w = track(waitForLectureCompanion(() => lc.api, { timers }));
		await vi.advanceTimersByTimeAsync(60_000);
		expect(w.end).toBe("pending");
		expect(lc.subs.size).toBe(1);
		// Recording ends and summarizing begins: still busy.
		lc.set({ recording: false, summarizing: true });
		await Promise.resolve();
		expect(w.end).toBe("pending");
		lc.set({ summarizing: false });
		await Promise.resolve();
		expect(w.end).toBe("free");
		// Unsubscribed, and no timer left behind.
		expect(lc.subs.size).toBe(0);
		expect(vi.getTimerCount()).toBe(0);
	});

	it("goes ahead after 10 minutes of busy", async () => {
		const lc = fakeLc();
		lc.set({ summarizing: true });
		const w = track(waitForLectureCompanion(() => lc.api, { timers }));
		await vi.advanceTimersByTimeAsync(SHARED_GATE_MAX_WAIT_MS - 1);
		expect(w.end).toBe("pending");
		await vi.advanceTimersByTimeAsync(1);
		expect(w.end).toBe("timeout");
		expect(lc.subs.size).toBe(0);
		expect(vi.getTimerCount()).toBe(0);
	});

	it("polls every few seconds when Lecture Companion cannot call back", async () => {
		const lc = fakeLc({ onActivity: false });
		lc.set({ recording: true });
		const w = track(waitForLectureCompanion(() => lc.api, { timers }));
		lc.set({ recording: false }, false);
		await vi.advanceTimersByTimeAsync(SHARED_GATE_POLL_MS - 1);
		expect(w.end).toBe("pending");
		await vi.advanceTimersByTimeAsync(1);
		expect(w.end).toBe("free");
	});

	it("notices Lecture Companion being switched off mid-wait, even though it never calls back", async () => {
		const lc = fakeLc();
		lc.set({ recording: true });
		let installed = true;
		const w = track(waitForLectureCompanion(() => (installed ? lc.api : null), { timers }));
		installed = false;
		await vi.advanceTimersByTimeAsync(SHARED_GATE_POLL_MS);
		expect(w.end).toBe("absent");
	});

	it("subscribes again to a Lecture Companion that was reloaded mid-wait", async () => {
		const first = fakeLc();
		first.set({ recording: true });
		const second = fakeLc();
		second.set({ recording: true });
		let current = first;
		const w = track(waitForLectureCompanion(() => current.api, { timers }));
		current = second;
		await vi.advanceTimersByTimeAsync(SHARED_GATE_POLL_MS);
		expect(first.subs.size).toBe(0);
		expect(second.subs.size).toBe(1);
		second.set({ recording: false });
		await Promise.resolve();
		expect(w.end).toBe("free");
	});

	it("is abandoned when the plugin unloads, and leaves nothing behind", async () => {
		const lc = fakeLc();
		lc.set({ recording: true });
		const unload = new AbortController();
		const w = track(waitForLectureCompanion(() => lc.api, { timers, signal: unload.signal }));
		unload.abort();
		await Promise.resolve();
		expect(w.end).toBe("cancelled");
		expect(lc.subs.size).toBe(0);
		expect(vi.getTimerCount()).toBe(0);
		// Already unloaded: does not start waiting.
		expect(await waitForLectureCompanion(() => lc.api, { timers, signal: unload.signal })).toBe("cancelled");
	});

	it("goes ahead when activity() starts throwing, and survives an onActivity or unsubscribe that throws", async () => {
		let fail = false;
		const api = {
			activity: () => {
				if (fail) throw new Error("LC bug");
				return { recording: true, summarizing: false, background: false };
			},
			onActivity: () => () => {
				throw new Error("unsubscribe bug");
			},
		};
		const w = track(waitForLectureCompanion(() => api, { timers }));
		fail = true;
		await vi.advanceTimersByTimeAsync(SHARED_GATE_POLL_MS);
		expect(w.end).toBe("absent");

		const throwing = {
			activity: () => ({ recording: true, summarizing: false, background: false }),
			onActivity: () => {
				throw new Error("subscribe bug");
			},
		};
		const w2 = track(waitForLectureCompanion(() => throwing, { timers }));
		await vi.advanceTimersByTimeAsync(SHARED_GATE_POLL_MS);
		expect(w2.end).toBe("pending");
		throwing.activity = () => ({ recording: false, summarizing: false, background: false });
		await vi.advanceTimersByTimeAsync(SHARED_GATE_POLL_MS);
		expect(w2.end).toBe("free");
	});

	it("copes with a Lecture Companion that calls back while being subscribed to", async () => {
		const lc = fakeLc();
		lc.set({ recording: true });
		let off = 0;
		const api = {
			activity: lc.api.activity,
			onActivity: (cb: () => void) => {
				lc.set({ recording: false }, false);
				cb();
				return () => off++;
			},
		};
		expect(await waitForLectureCompanion(() => api, { timers })).toBe("free");
		expect(off).toBe(1);
		expect(vi.getTimerCount()).toBe(0);
	});
});

describe("background gists and Lecture Companion", () => {
	it("hold while it is busy, for 10 minutes at most, and again after a break", () => {
		const lc = fakeLc();
		let now = 0;
		let installed = true;
		const hold = new LectureCompanionHold(() => (installed ? lc.api : null), () => now);
		expect(hold.holds()).toBe(false);
		lc.set({ recording: true });
		expect(hold.holds()).toBe(true);
		now = SHARED_GATE_MAX_WAIT_MS - 1;
		expect(hold.holds()).toBe(true);
		now = SHARED_GATE_MAX_WAIT_MS;
		expect(hold.holds()).toBe(false);
		lc.set({ recording: false });
		expect(hold.holds()).toBe(false);
		lc.set({ summarizing: true });
		expect(hold.holds()).toBe(true);
		installed = false;
		expect(hold.holds()).toBe(false);
		expect(new LectureCompanionHold(() => fakeLc({ activity: false }).api).holds()).toBe(false);
	});

	it("is what the gists ask before each note", () => {
		const source = readFileSync(resolve(__dirname, "../src/main.ts"), "utf8");
		expect(source).toMatch(/isBusy: \(\) => this\.agentBusy \|\| this\.lcHold\.holds\(\),/);
	});
});

/** The scheduler's tick on a stand-in for the plugin (as in main-jobs.test.ts), with Lecture Companion as the test says. */
function plugin(lc: () => unknown) {
	const proto = LocalVaultAgentPlugin.prototype as unknown as Record<string, unknown>;
	const runs: JobId[] = [];
	const p = {
		busy: new BusyGate(),
		pending: new PendingQueue(),
		// Every night at 00:00; last run long ago, so it is due.
		settings: { nightlyDaily: true, nightlyTime: "00:00", weeklyDigest: false, digestDay: 0, digestTime: "09:00", digestFolder: "", jobRuns: { daily: 1 } as Partial<Record<JobId, number>> },
		jobRetries: {} as Partial<Record<JobId, JobRetry>>,
		jobRunning: false,
		jobWaiting: false,
		unloaded: false,
		unloadAbort: new AbortController(),
		notifyPending: () => undefined,
		lectureCompanion: lc,
		jobsMayBegin: proto.jobsMayBegin,
		runJob: async (job: JobId) => {
			runs.push(job);
			p.settings.jobRuns[job] = Date.now();
		},
	};
	return { p, runs };
}
const tick = (p: ReturnType<typeof plugin>["p"]) => (LocalVaultAgentPlugin.prototype as unknown as { tick: () => Promise<void> }).tick.call(p);

describe("scheduled jobs and Lecture Companion", () => {
	beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"], now: new Date(2026, 11, 4, 12, 0) }));
	afterEach(() => vi.useRealTimers());

	it("run at once without Lecture Companion, or with one too old to say", async () => {
		const { p, runs } = plugin(() => null);
		await tick(p);
		expect(runs).toEqual(["daily"]);
		const old = plugin(() => fakeLc({ activity: false }).api);
		await tick(old.p);
		expect(old.runs).toEqual(["daily"]);
	});

	it("do not begin while it records, begin when it is done, and a second tick does not run them twice", async () => {
		const lc = fakeLc();
		lc.set({ recording: true });
		const { p, runs } = plugin(() => lc.api);
		const first = tick(p);
		await vi.advanceTimersByTimeAsync(60_000);
		expect(runs).toEqual([]);
		expect(p.jobWaiting).toBe(true);
		await tick(p);
		expect(runs).toEqual([]);
		lc.set({ recording: false });
		await first;
		expect(runs).toEqual(["daily"]);
		expect(p.jobWaiting).toBe(false);
	});

	it("begin after 10 minutes of a recording", async () => {
		const lc = fakeLc();
		lc.set({ recording: true });
		const { p, runs } = plugin(() => lc.api);
		const first = tick(p);
		await vi.advanceTimersByTimeAsync(SHARED_GATE_MAX_WAIT_MS - 1000);
		expect(runs).toEqual([]);
		await vi.advanceTimersByTimeAsync(1000);
		await first;
		expect(runs).toEqual(["daily"]);
	});

	it("do not begin when the plugin is unloaded while they wait", async () => {
		const lc = fakeLc();
		lc.set({ summarizing: true });
		const { p, runs } = plugin(() => lc.api);
		const first = tick(p);
		await vi.advanceTimersByTimeAsync(5_000);
		p.unloaded = true;
		p.unloadAbort.abort();
		await first;
		expect(runs).toEqual([]);
		expect(lc.subs.size).toBe(0);
	});

	it("do not run again when the job was run by hand during the wait", async () => {
		const lc = fakeLc();
		lc.set({ recording: true });
		const { p, runs } = plugin(() => lc.api);
		const first = tick(p);
		await vi.advanceTimersByTimeAsync(5_000);
		p.settings.jobRuns.daily = Date.now();
		lc.set({ recording: false });
		await first;
		expect(runs).toEqual([]);
	});
});
