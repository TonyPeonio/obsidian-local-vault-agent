import { applyChecks, type GardenChecks } from "./garden-checks";
import { applyLearned, type GardenMemory } from "./garden-memory";
import type { GardenReport } from "./gardener";

/**
 * "Check this note" and "Check this folder": the report of /garden, restricted to one note or one
 * folder. There is no second analysis: `gardenVault` looks at the whole vault as it always does
 * (whether a note is an orphan, or a copy, or which link of it moved can only be said with the
 * rest of the vault in view), and what it found is cut down to the findings that are about the
 * note or the folder. The same checks, the same memory of what was turned down, the same
 * rendering, buttons and diffs follow.
 *
 * What a check is not: a report in the sequence /garden keeps count of. It does not become the
 * "previous report" that the next /garden compares itself with, and its findings are not counted
 * as seen; an approved or rejected diff from one of its buttons is learned from like any other.
 */
export type GardenScope =
	| {
			kind: "note";
			path: string;
			/** A daily note: /garden never calls one an orphan or a stub, so the clean line does not claim it looked. */
			daily?: boolean;
	  }
	/** `path` without slashes at either end; "" is the whole vault. */
	| { kind: "folder"; path: string };

/** A folder's path as the scope carries it: forward slashes, none at either end ("" for the vault root). */
export function folderPath(path: string): string {
	return path.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
}

/** Whether `path` is the note, or lies in the folder at any depth. */
export function inScope(scope: GardenScope, path: string): boolean {
	if (scope.kind === "note") return path === scope.path;
	return scope.path === "" || path.startsWith(`${scope.path}/`);
}

/**
 * The findings of `r` that are about the scope, and `notes` as the number of notes looked at. A
 * finding belongs to the note it would be fixed in: a broken link or an unlinked mention to the
 * note that holds it, a duplicate to both of its notes. A new object; `r` is left as it is.
 */
export function scopeReport(r: GardenReport, scope: GardenScope, notes: number): GardenReport {
	const has = (path: string) => inScope(scope, path);
	return {
		...r,
		notes,
		broken: r.broken.filter((b) => has(b.path)),
		// One note is not asked about its inbox: the button for inboxes processes every daily note.
		inboxes: scope.kind === "note" ? [] : r.inboxes.filter((i) => has(i.path)),
		mentions: r.mentions.filter((m) => has(m.path)),
		duplicates: r.duplicates.filter((d) => has(d.a) || has(d.b)),
		orphans: r.orphans.filter(has),
		stubs: r.stubs.filter((s) => has(s.path)),
	};
}

/**
 * The report to show for a scope, from the uncut report of the whole vault: restricted to the
 * scope, then what was learned applied (`memory`, null with learning off), then the checks that
 * are off taken out, then cut to length. `said` is what the memory did, for the chat. Nothing is
 * recorded and `memory` is not changed.
 */
export function scopedReport(
	raw: GardenReport,
	scope: GardenScope,
	opts: { notes: number; checks: GardenChecks; memory: GardenMemory | null; exists: (path: string) => boolean; cap: number; cut: (r: GardenReport) => GardenReport },
): { report: GardenReport; said: string[] } {
	const scoped = scopeReport(raw, scope, opts.notes);
	if (!opts.memory) return { report: opts.cut(applyChecks(scoped, opts.checks)), said: [] };
	const { report, said } = applyLearned(opts.memory, scoped, opts.exists, opts.cap, opts.cut, opts.checks);
	return { report, said };
}
