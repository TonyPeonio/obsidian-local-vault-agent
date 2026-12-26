import { linkedPath, localDate, propertiesLength, withoutAtEnd } from "./note-lines";
import { tellingWords } from "./retrieval";
import { carryOnto } from "./undo";
import type { FileInfo, NoteInfo, NoteMetadata, VaultAccess } from "./types";

/**
 * Scheduled jobs: a nightly "Process my daily notes" and a weekly digest note. Obsidian has no
 * background service, so a job runs when Obsidian is open at or after its time (checked on load and
 * every minute). A job never writes: it runs against an `OverlayVault`, which keeps every write in
 * memory, and what it would have written is queued as pending changes. The user reviews them as
 * ordinary diffs the next time they are at the keyboard; a change whose note was edited in the
 * meantime is carried over when it does not overlap the edit and refused when it does.
 * Pure: no Obsidian imports.
 */

export type JobId = "daily" | "digest";

export interface ScheduleSettings {
	/** Run "Process my daily notes" every night. */
	nightlyDaily: boolean;
	/** "HH:MM", local time. */
	nightlyTime: string;
	/** Write a digest note once a week. */
	weeklyDigest: boolean;
	/** 0 = Sunday … 6 = Saturday. */
	digestDay: number;
	digestTime: string;
	/** Folder for digest notes ("" = vault root). */
	digestFolder: string;
}

/** Minutes after midnight for "HH:MM", or null when malformed. */
export function parseTime(hhmm: string): number | null {
	const m = /^\s*(\d{1,2}):(\d{2})\s*$/.exec(hhmm);
	if (!m) return null;
	const h = Number(m[1]);
	const min = Number(m[2]);
	return h < 24 && min < 60 ? h * 60 + min : null;
}

/** The most recent moment at or before `now` the job was scheduled for (local time), or null when it is off. */
export function lastScheduled(job: JobId, now: Date, s: ScheduleSettings): Date | null {
	if (job === "daily" ? !s.nightlyDaily : !s.weeklyDigest) return null;
	const minutes = parseTime(job === "daily" ? s.nightlyTime : s.digestTime);
	if (minutes === null) return null;
	const at = new Date(now.getFullYear(), now.getMonth(), now.getDate(), Math.floor(minutes / 60), minutes % 60, 0, 0);
	if (job === "daily") {
		if (at.getTime() > now.getTime()) at.setDate(at.getDate() - 1);
		return at;
	}
	const day = ((Math.floor(s.digestDay) % 7) + 7) % 7;
	at.setDate(at.getDate() - ((at.getDay() - day + 7) % 7));
	if (at.getTime() > now.getTime()) at.setDate(at.getDate() - 7);
	return at;
}

/**
 * Jobs whose latest scheduled time has passed since they last ran. A job with no recorded run is
 * not due: turning a job on records "now" as its last run, so it first runs at its next time.
 * A job that failed is not due again before its `retryAt` (see `afterRun`).
 */
export function dueJobs(now: Date, s: ScheduleSettings, lastRuns: Partial<Record<JobId, number>>, retries: Partial<Record<JobId, JobRetry>> = {}): JobId[] {
	const out: JobId[] = [];
	for (const job of ["daily", "digest"] as JobId[]) {
		const at = lastScheduled(job, now, s);
		const last = lastRuns[job];
		const retry = retries[job];
		if (retry && retry.retryAt > now.getTime()) continue;
		if (at && typeof last === "number" && last < at.getTime()) out.push(job);
	}
	return out;
}

/**
 * How a scheduled run ended: it produced its changes (possibly none), the user stopped it, it
 * threw, or it was not started because what it works on is out of bounds (the daily notes folder
 * is excluded). Only a failure is tried again; a skipped run is recorded like a finished one, or it
 * would be due again at every check.
 */
export type JobOutcome = "done" | "stopped" | "failed" | "skipped";

/** A job that failed and is waiting to be tried again (kept in memory: a restart tries again at once). */
export interface JobRetry {
	/** Failed attempts for the scheduled time that is due. */
	failures: number;
	/** Not before this moment (ms). */
	retryAt: number;
}

/** Waits before a failed scheduled run is tried again; after the last one the run is given up until the job's next scheduled time. */
export const RETRY_DELAYS_MS = [5 * 60_000, 15 * 60_000, 60 * 60_000];

export interface AfterRun {
	/** Record the run as the job's last run, so it is not due again until its next scheduled time. */
	record: boolean;
	/** Set when the run failed and will be tried again. */
	retry?: JobRetry;
	/** True when the last retry failed too: the run is recorded and the user is told. */
	gaveUp: boolean;
}

/**
 * What a finished scheduled run means for the schedule. The run is recorded only now, not when it
 * starts: a run that failed (Ollama not running at 2 a.m.) is tried again after 5, 15 and 60
 * minutes instead of being skipped until the next night, and Obsidian closing in the middle of a
 * run leaves it due. A run the user stopped is recorded: they said no for this time.
 */
export function afterRun(outcome: JobOutcome, now: number, previous?: JobRetry): AfterRun {
	if (outcome !== "failed") return { record: true, gaveUp: false };
	const failures = (previous?.failures ?? 0) + 1;
	const delay = RETRY_DELAYS_MS[failures - 1];
	if (delay === undefined) return { record: true, gaveUp: true };
	return { record: false, retry: { failures, retryAt: now + delay }, gaveUp: false };
}

/**
 * A vault that reads through to `base` and keeps every write in memory. Creating and editing notes
 * works as usual inside the run (later steps see earlier writes); moving, deleting and attachments
 * are refused, since those cannot wait in a queue as a diff.
 */
export class OverlayVault implements VaultAccess {
	private writes = new Map<string, string>();
	private created = new Set<string>();
	/** The waiting changes the run began with (`startFrom`): their number in the queue, the note without them and with them. */
	private start = new Map<string, { id: number; base: string; text: string; links: string[] }>();
	/** The daily notes whose waiting change is out of the run's sight, without it: a topic note that waits has their items. */
	private past: { id: number; base: string }[] = [];
	/** Every other note as it was when the run first wrote to it. */
	private first = new Map<string, string>();
	/** Topic notes with a waiting change that no longer fits them, after `startFrom`: the run did not see it. */
	readonly unfit: string[] = [];
	/** Notes whose change could not be kept, after `changes`: they are gone, or the change was built on one that was turned down. */
	readonly left: string[] = [];

	/**
	 * `hidden` takes notes out of the run's sight altogether: not listed, not found, not read, not
	 * written. The nightly job is told to leave daily notes older than two days alone; told is not
	 * enough for a 9B model (it compiled June's notes in a run meant for September onward), so
	 * those notes are simply not there for it.
	 */
	constructor(
		private base: VaultAccess,
		private hidden: (path: string) => boolean = () => false,
	) {}

	/**
	 * Begins with the changes of earlier runs that still wait for review, as far as they fit the vault as
	 * it is now. The run then sees what was already done, and what it adds to one of those notes comes on
	 * top of it. Without this a later run's change to a topic note took the place of the earlier one, while
	 * the daily note whose items had moved there still said "Moved to [[…]]": approved, the items were gone.
	 */
	async startFrom(waiting: readonly PendingChange[], isDaily: (path: string) => boolean): Promise<void> {
		const fits: { w: PendingChange; base: string; text: string }[] = [];
		for (const w of waiting) {
			const plan = await planPending(w, this.base);
			if (plan.ok) fits.push({ w, base: plan.before, text: plan.after });
			else if (!plan.there) this.unfit.push(w.path);
		}
		for (const { w, base, text } of fits) {
			if (this.hidden(w.path)) this.past.push({ id: w.id, base });
			// Its items were to go to a note that does not have them: for this run they still stand in the daily note.
			if (this.hidden(w.path) || (isDaily(w.path) && this.unfit.some((path) => !isDaily(path) && movesTo(w, path)))) continue;
			if (w.tool === "create_note") this.created.add(w.path);
			this.writes.set(w.path, text);
			this.start.set(w.path, { id: w.id, base, text, links: [...linkTargets(w.after), ...(w.earlier ?? [])] });
		}
	}

	private refuse(path: string): never {
		throw new Error(`${path} is outside what this scheduled run covers; leave it alone.`);
	}

	listNotes(): NoteInfo[] {
		const notes = this.base
			.listNotes()
			.filter((n) => !this.hidden(n.path))
			.map((n) => (this.writes.has(n.path) ? { ...n, size: this.writes.get(n.path)!.length } : n));
		for (const path of this.created) {
			// (Approved in the review while the run goes on: it is among the others now.)
			if (this.base.exists(path)) continue;
			const name = path.split("/").pop() ?? path;
			notes.push({ path, basename: name.replace(/\.md$/i, ""), folder: path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "", mtime: Date.now(), ctime: Date.now(), size: this.writes.get(path)?.length ?? 0 });
		}
		return notes;
	}

	/** The note this run created that a path or name means. */
	private createdAs(pathOrName: string): string | null {
		const p = pathOrName.trim().replace(/^\[\[|\]\]$/g, "").replace(/^\/+/, "");
		for (const c of [p, `${p}.md`]) if (this.created.has(c)) return c;
		const name = p.replace(/\.md$/i, "").toLowerCase();
		for (const c of this.created) if ((c.split("/").pop() ?? "").replace(/\.md$/i, "").toLowerCase() === name) return c;
		return null;
	}

	private shown(path: string | null): string | null {
		return path && !this.hidden(path) ? path : null;
	}

	resolve(pathOrName: string): string | null {
		return this.createdAs(pathOrName) ?? this.shown(this.base.resolve(pathOrName));
	}

	exists(path: string): boolean {
		return this.created.has(path) || (this.base.exists(path) && !this.hidden(path));
	}

	async read(path: string): Promise<string> {
		if (this.hidden(path)) this.refuse(path);
		const held = this.writes.get(path);
		return held !== undefined ? held : this.base.read(path);
	}

	async create(path: string, content: string): Promise<void> {
		if (this.hidden(path)) this.refuse(path);
		if (this.exists(path)) throw new Error(`Already exists: ${path}`);
		this.created.add(path);
		this.writes.set(path, content);
	}

	async modify(path: string, content: string): Promise<void> {
		if (this.hidden(path)) this.refuse(path);
		if (!this.exists(path)) throw new Error(`Note not found: ${path}`);
		if (!this.writes.has(path)) this.first.set(path, await this.base.read(path));
		this.writes.set(path, content);
	}

	listAttachments(): FileInfo[] {
		return this.base.listAttachments();
	}

	resolveFile(path: string): string | null {
		return this.resolve(path) ?? this.shown(this.base.resolveFile(path));
	}

	fileAt(path: string): string | null {
		const lower = path.replace(/^\/+/, "").toLowerCase();
		return Array.from(this.created).find((c) => c.toLowerCase() === lower) ?? this.shown(this.base.fileAt(path));
	}

	folderAt(path: string): string | null {
		const lower = `${path.replace(/^\/+/, "").toLowerCase()}/`;
		return this.base.folderAt(path) ?? Array.from(this.created).find((c) => c.toLowerCase().startsWith(lower))?.slice(0, lower.length - 1) ?? null;
	}

	linkTarget(link: string, source: string): string | null {
		return this.shown(this.base.linkTarget(link, source)) ?? this.createdAs(link.split("#")[0]);
	}

	leadsToHidden(link: string, source: string): boolean {
		return this.base.leadsToHidden(link, source);
	}

	linkCount(source: string, target: string): number {
		return this.base.linkCount(source, target);
	}

	linkedFromHidden(path: string): boolean {
		return this.base.linkedFromHidden(path);
	}

	hasOwnName(path: string, without: ReadonlySet<string>): boolean {
		const name = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
		return this.base.hasOwnName(path, without) && !Array.from(this.created).some((c) => c !== path && !without.has(c) && c.slice(c.lastIndexOf("/") + 1).toLowerCase() === name);
	}

	async trash(): Promise<void> {
		throw new Error("Deleting is not possible in a scheduled run; only new notes and edits can wait for approval.");
	}

	readBinary(path: string): Promise<ArrayBuffer> {
		return this.base.readBinary(path);
	}

	async createBinary(): Promise<void> {
		throw new Error("Attachments cannot be written in a scheduled run.");
	}

	async rename(): Promise<void> {
		throw new Error("Moving is not possible in a scheduled run; only new notes and edits can wait for approval.");
	}

	getMetadata(path: string): NoteMetadata {
		const held = this.writes.get(path);
		if (held === undefined) return this.base.getMetadata(path);
		const meta = this.created.has(path) ? { tags: [], links: [], backlinks: [], headings: [], frontmatter: {} } : this.base.getMetadata(path);
		return {
			...meta,
			headings: Array.from(held.matchAll(/^(#{1,6}) (.+)$/gm), (m) => `${m[1]} ${m[2]}`),
			links: Array.from(held.matchAll(/\[\[([^\]|#]+)/g), (m) => m[1]),
		};
	}

	getActiveNotePath(): string | null {
		return null;
	}

	getActiveFilePath(): string | null {
		return null;
	}

	getSelection(): string | null {
		return null;
	}

	/**
	 * What the run would write, one change per note. `before` is the note as the run found it, never as it
	 * is now: a run takes minutes, and what the user wrote meanwhile would count as taken out by the run.
	 * What was there when it began and stayed is not among it: it waits already. `fate` tells what became
	 * of a change it began with, because the user can review while it runs.
	 */
	async changes(fate: (id: number) => Fate = () => "waiting"): Promise<QueuedChange[]> {
		const out: QueuedChange[] = [];
		this.left.length = 0;
		for (const [path, after] of this.writes) {
			const start = this.start.get(path);
			if (after === start?.text) continue;
			const fated = start ? fate(start.id) : null;
			// Written meanwhile, it is a note to edit like any other.
			const made = this.created.has(path) && fated !== "written";
			if (!made && !this.base.exists(path)) {
				this.left.push(path);
				continue;
			}
			const before = made ? "" : start ? (fated === "written" ? start.text : start.base) : (this.first.get(path) ?? "");
			// Turned down meanwhile: only what the run added to it is proposed, if that can be told apart.
			const kept = start && fated === "gone" ? (made ? null : withoutStart(start.base, start.text, after)) : after;
			if (kept === null) this.left.push(path);
			else if (before !== kept) {
				// The run may have replaced the line that says where the items of the waiting change went.
				const now = linkTargets(kept);
				const earlier = fated === "waiting" ? start!.links.filter((l) => !now.includes(l)) : [];
				out.push({ path, tool: made ? "create_note" : "edit_note", before, after: kept, ...(earlier.length ? { earlier } : {}) });
			}
		}
		return out;
	}

	/** What the notes in the folders of `paths` are called, and these folders, in small letters: words that tell where an item went. */
	private placeNames(paths: readonly string[]): string[] {
		const folderOf = (path: string) => path.slice(0, path.lastIndexOf("/") + 1).toLowerCase();
		const folders = new Set(paths.map(folderOf).filter(Boolean));
		const beside = this.listNotes().map((n) => n.path).filter((path) => folders.has(folderOf(path)));
		const names = [...paths, ...beside].map((path) => path.slice(path.lastIndexOf("/") + 1).replace(/\.md$/i, "").toLowerCase());
		return Array.from(new Set([...names, ...Array.from(folders, (f) => f.split("/").slice(-2)[0])])).filter(Boolean);
	}

	/**
	 * The changes to propose: `changes` without those of daily notes whose items did not get where they were
	 * to go. A single line that no other note shows a trace of stays in its daily note, whatever the model said of it.
	 */
	async proposals(isDaily: (path: string) => boolean, fate: (id: number) => Fate = () => "waiting"): Promise<QueuedChange[]> {
		const found = await this.changes(fate);
		const topics = (paths: string[]) => paths.filter((path) => !isDaily(path));
		const standing = Array.from(this.start.values()).filter((s) => fate(s.id) !== "gone");
		const cleaned = withoutDays(this.listNotes().map((n) => n.path).concat(found.map((c) => c.path)).filter(isDaily), isDaily);
		/** The items of every daily note this run or an earlier one took some out of: what an item is not to be mistaken for. */
		const days = [...found.filter((c) => isDaily(c.path)).map((c) => c.before), ...Array.from(this.start).flatMap(([path, s]) => (isDaily(path) && standing.includes(s) ? [s.base] : [])), ...this.past.filter((p) => fate(p.id) !== "gone").map((p) => p.base)];
		const inboxes = days.flatMap((text) => itemsOf(text).map((item) => item.says));
		const changes = found.map((c) => (isDaily(c.path) || fate(this.start.get(c.path)?.id ?? -1) === "gone" ? c : withEarlierItems(c, this.start.get(c.path), inboxes, cleaned)));
		const written = topics(changes.map((c) => c.path));
		/** Every note items can have gone to, as it was and as it will be: what tonight's run made of it, or what waits from an earlier one. */
		const texts = new Map(topics(Array.from(this.start.keys())).flatMap((path) => (standing.includes(this.start.get(path)!) ? [[path, { before: this.start.get(path)!.base, after: this.start.get(path)!.text }] as const] : [])));
		for (const c of changes) if (!isDaily(c.path)) texts.set(c.path, { before: c.before, after: c.after });
		const doneIn = (text: string) => text.split("\n").filter(isDone).map((l) => unstamped(plainItem(l)));
		const ticked = new Set(days.flatMap(doneIn));
		/** The items that are in none of these notes. In what is new there its words may stand anywhere; the old text of a long note has every common word. */
		const missing = (items: readonly string[], notes: { before: string; after: string }[], trace: ReturnType<typeof tracer>, day: string) => {
			// (One that only got another sign, "-" for "*", was there.)
			const parts = notes.map((n) => addedLines(n, unmarked));
			// (A heading that was there is no item: the note on the garden has one with that word.)
			const [added, old] = [parts.flatMap((p) => p.added), parts.flatMap((p) => p.old.filter((l) => !/^#{1,6}\s/.test(l)))];
			const sources = new Set(notes.flatMap((n) => sourceLines(n.after)));
			const toDo = (lines: string[]) => lines.filter((l) => !isDone(l));
			const open = new Set(toDo(day.split("\n")).map((l) => unstamped(plainItem(l))));
			// What is ticked in the daily note can have gone to a line that is ticked as well. (Another item is not there because
			// it was done before, nor because it is done in another daily note: "water the plants" is to be done again.)
			const done = new Set(doneIn(day).filter((i) => !open.has(i)));
			const which = (is: (item: string) => boolean) => items.filter((i) => is(unstamped(i)));
			return [
				...trace(which((i) => done.has(i)), added.join("\n"), old, sources),
				...trace(which((i) => !done.has(i) && ticked.has(i)), toDo(added).join("\n"), toDo(old), sources),
				...trace(which((i) => !done.has(i) && !ticked.has(i)), added.join("\n"), toDo(old), sources),
			];
		};
		const all = Array.from(texts.values());
		return changes.flatMap((c) => {
			if (!isDaily(c.path)) return [c];
			if (topics(this.left).some((path) => movesTo(c, path))) return [];
			// Only what this run took out: what an earlier one did is in the notes that one wrote.
			const s = this.start.get(c.path);
			const own = { before: s && standing.includes(s) ? s.text : c.before, after: c.after };
			// ("5. Januar dentist" and "6. Januar dentist" are two items, though a number there is mostly the sign of a list.)
			const listed = Array.from(new Set(own.before.split("\n").map((l) => l.trim()).filter((l) => /^\d+\.\s+\p{L}/u.test(l))));
			const withNumber = (says: string) => {
				const twins = listed.filter((l) => plainItem(l) === says);
				return twins.length > 1 ? twins : [says];
			};
			const items = Array.from(new Set(takenOut(own).flatMap(withNumber)));
			const trace = tracer([...itemsOf(own.before).flatMap((item) => withNumber(item.says)), ...inboxes], cleaned, c.path.slice(c.path.lastIndexOf("/") + 1).replace(/\.md$/i, ""), datedIn(own.before));
			// A note that only waits from an earlier night got nothing from this one, unless the items stand in it already.
			const had = topics(Array.from(this.start.keys())).filter((path) => {
				const w = this.start.get(path);
				return w !== undefined && standing.includes(w) && items.every((item) => linesOf(item).every((line) => w.text.includes(line)));
			});
			if (!itemsArrived(own, [...written, ...had], isDaily)) return [];
			// One that was ticked or worded anew where it stood is not gone. (A line that tells of several is none of them.)
			const inPlace = addedLines(own).added.map(plainItem);
			const places = this.placeNames([...written, ...had]);
			const noNumbers = (text: string) => text.replace(/\d+/g, " ");
			const isStill = (item: string, l: string) => trace([item], l).length === 0 && withoutTrace([noNumbers(l)], noNumbers(item)).length === 0 && !saysWhere(l, item, places);
			const gone = items.filter((item) => !inPlace.some((l) => isStill(item, l)));
			const absent = missing(gone, all, trace, own.before);
			const after = withLinesBack(own, absent.map((i) => (listed.includes(i) ? plainItem(i) : i)));
			// (All of them are back, but for an empty line.)
			const lines = (text: string) => text.split("\n").map((l) => l.trim()).filter(Boolean).join("\n");
			if (lines(after) === lines(own.before)) return [];
			// Where the items are that no link in the note tells of ("- Done"): when that note is turned down, they have to stay here.
			const named = Array.from(texts).filter(([path]) => linksTo(after, path)).map(([, note]) => note);
			const lost = new Set(absent);
			const unsaid = missing(gone, named, trace, own.before).filter((item) => !lost.has(item));
			const into = Array.from(texts).filter(([path, note]) => !linksTo(after, path) && missing(unsaid, [note], trace, own.before).length < unsaid.length).map(([path]) => path.replace(/\.md$/i, "").toLowerCase());
			const earlier = Array.from(new Set([...(c.earlier ?? []), ...into]));
			return [{ ...c, after, ...(earlier.length ? { earlier } : {}) }];
		});
	}
}

/**
 * Whether the line `l` tells where the item went ("Moved the oil to [[Garden]]", "Oil → Topics/Garden") and
 * so is not the item itself, worded anew. It names a place the item does not name, or names it once more or at
 * its end: an item can be about the garden. `places`: what the notes that items go to are called, and their folders.
 */
function saysWhere(l: string, item: string, places: readonly string[]): boolean {
	const [line, was] = [l.toLowerCase(), item.toLowerCase()];
	// The word the job is told to use.
	const sign = /\bmoved\b|[→⇒➡➔]|[-=]>/;
	if (sign.test(line) && !sign.test(was)) return true;
	if (withoutLinks(l, linkTargets(item)) !== l) return true;
	// "C" and "IT" are in many words, and count only as words of their own.
	const words = (text: string) => text.split(/[^\p{L}\p{N}]+/u);
	const times = (text: string, name: string) => (/^[\p{L}\p{N}]{1,3}$/u.test(name) ? words(text).filter((w) => w === name).length : text.split(name).length - 1);
	const last = (text: string, name: string) => withoutAtEnd(text, " .,;:!?)]*_").endsWith(name) && times(text, name) > 0;
	return places.some((name) => times(line, name) > times(was, name) || (last(line, name) && !last(was, name)));
}

/** Daily notes in `folder` whose name is a date before `since` (YYYY-MM-DD): what a job that covers `since` onward must not see. */
export function dailyNotesBefore(folder: string, since: string): (path: string) => boolean {
	const prefix = folder.replace(/^\/+|\/+$/g, "");
	return (path) => {
		const dir = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
		// In the folder itself, or in folders by year and month ("Daily/2026/12") within it.
		const deeper = dir.startsWith(prefix ? `${prefix}/` : "") && dir.slice(prefix ? prefix.length + 1 : 0).split("/").every((step) => /^\d/.test(step));
		const date = dir === prefix ? /\d{4}-\d{2}-\d{2}/.exec(path.slice(dir.length))?.[0] : deeper ? /^\/(\d{4}-\d{2}-\d{2})/.exec(path.slice(dir.length))?.[1] : undefined;
		return date !== undefined && date < since;
	};
}

/**
 * Which notes a job takes for daily notes: those in their folder, also in folders by year or month within
 * it, but not the topic notes when these lie there too. Without a folder of their own, the notes named by a
 * date alone: "Digest 2026-12-25" and every other note at the top of the vault is none.
 */
export function dailyNotes(dailyFolder: string, topicsFolder: string): (path: string) => boolean {
	const [daily, topics] = [dailyFolder, topicsFolder].map((f) => f.replace(/^\/+|\/+$/g, "").toLowerCase());
	return (written) => {
		const path = written.toLowerCase();
		const at = path.lastIndexOf("/");
		const dir = path.slice(0, Math.max(0, at));
		const name = path.slice(at + 1).replace(/\.md$/, "");
		if (!daily) return /^[\d._ -]{6,}$/.test(name);
		if (dir === daily) return topics !== daily || /\d/.test(name);
		return dir.startsWith(`${daily}/`) && /\d/.test(name) && !(topics.startsWith(`${daily}/`) && `${dir}/`.startsWith(`${topics}/`));
	};
}

/** `earlier`: other notes its items went to than those the text links to: what the change it was built on linked to, and where the items were found. */
type QueuedChange = { path: string; tool: "create_note" | "edit_note"; before: string; after: string; earlier?: string[] };

/** What the links of a text name: a path or a name, without the ending, in small letters. */
function linkTargets(text: string): string[] {
	return Array.from(text.matchAll(/\[\[([^\]|#\\]+)|\]\(<?((?:[^()<>#\n]|\([^()<>#\n]*\))+)/g), (m) => (m[1] ?? linkedPath(m[2])).trim().replace(/^\/+|\.md$/gi, "").toLowerCase());
}

/** Whether a text, or a list of what links name, leads to the note `path`: by its path or by its name. */
function linksTo(from: string | readonly string[], path: string): boolean {
	const links = typeof from === "string" ? linkTargets(from) : from;
	const target = path.replace(/\.md$/i, "").toLowerCase();
	return links.includes(target) || links.includes(target.slice(target.lastIndexOf("/") + 1));
}

/**
 * Whether a change to a daily note can be one that moves items to the note `path`: it takes lines out,
 * and the note then links there ("Moved to [[Topics/X]]"). The link may have been there before, from a move
 * of another day, or the line names no note at all ("Moved to Topics/X" without the brackets): where it
 * cannot be told, an item that stays in the daily note is no harm, and one that is in no note any more is.
 * `path` is a note items can move to, not a daily one.
 */
export function movesTo(change: Pick<QueuedChange, "before" | "after" | "earlier">, path: string): boolean {
	if (linksTo(change.earlier ?? [], path)) return true;
	if (takenOut(change).length === 0) return false;
	const was = new Set(change.before.split("\n").map((l) => l.trim()));
	const added = change.after.split("\n").filter((l) => !was.has(l.trim()));
	return linksTo(change.after, path) || linkTargets(added.join("\n")).length === 0;
}

/** What an item says, without the signs of a list. */
const plainItem = (line: string) => line.trim().replace(/^(?:[-*+]|\d+[.)])\s+(?:\[.\]\s+)?/, "");

/** The line a code block begins with, in a list or a quote as well: the signs before it, and its own. */
const FENCE = /^\s*(?:>\s*|[-*+]\s+|\d+[.)]\s+)*(?:(`{3,})[^`]*|(~{3,})[^\n]*)$/;

/**
 * The items of a note: every line that is not empty, and a code block as one, with the lines around it: half
 * of a block, or a lone ```, would make code of all that stands below. `says` is what tells it from others,
 * `from` and `to` are its lines. The properties of the note are none.
 */
function itemsOf(text: string): { says: string; from: number; to: number; block: boolean }[] {
	const lines = text.split("\n");
	const out: { says: string; from: number; to: number; block: boolean }[] = [];
	for (let i = propertyLines(text); i < lines.length; i++) {
		if (!lines[i].trim()) continue;
		const fence = FENCE.exec(lines[i]);
		const sign = fence?.[1] ?? fence?.[2];
		const end = sign ? lines.findIndex((l, j) => j > i && new RegExp(`^[\\s>]*\\${sign[0]}{${sign.length},}\\s*$`).test(l)) : -1;
		if (end < 0) out.push({ says: plainItem(lines[i]), from: i, to: i + 1, block: false });
		else {
			out.push({ says: lines.slice(i, end + 1).map((l) => l.trim()).join("\n"), from: i, to: end + 1, block: true });
			i = end;
		}
	}
	return out;
}

/** How many lines the properties of a note take. */
function propertyLines(text: string): number {
	const head = text.slice(0, propertiesLength(text));
	return head === "" ? 0 : head.replace(/\n$/, "").split("\n").length;
}

/** What has to be found of an item: the item, or every line of code in a block, but not how the block is marked. */
const linesOf = (item: string) => (item.includes("\n") ? item.split("\n").slice(1, -1).filter(Boolean) : [item]);

/** The lines of a text after a change, trimmed: those the change put there, and those that were there. `by`: what of a line has to be the same. */
function addedLines(change: Pick<QueuedChange, "before" | "after">, by = (line: string) => line): { added: string[]; old: string[] } {
	const was = new Set(change.before.split("\n").map((l) => by(l.trim())));
	const lines = change.after.split("\n").map((l) => l.trim()).filter(Boolean);
	return { added: lines.filter((l) => !was.has(by(l))), old: lines.filter((l) => was.has(by(l))) };
}

/** A task that is done. */
const isDone = (line: string) => /^\s*(?:[-*+]|\d+[.)])\s+\[[xX]\]\s/.test(line);

/** A line without the days on which the Tasks plugin noted that it was added, done or given up. */
const unstamped = (line: string) => line.replace(/\s?[➕✅❌]\uFE0F?\s*\d{4}-\d\d-\d\d/gu, "");

/** The items of a note of which such a day says something: another one there differs only in it ("water the plants ✅ 2027-01-04" and the same of the day after), or it is no task. */
function datedIn(text: string): Set<string> {
	const lines = text.split("\n").map((l) => l.trim()).filter((l) => unstamped(l) !== l);
	const seen = new Map<string, Set<string>>();
	for (const l of lines) seen.set(unstamped(l), (seen.get(unstamped(l)) ?? new Set()).add(l));
	return new Set(lines.filter((l) => !/^(?:[-*+]|\d+[.)])\s+\[.\]\s/.test(l) || seen.get(unstamped(l))!.size > 1).map((l) => unstamped(plainItem(l))));
}

/** What a line says, however it is marked: "* call Anna" and "1. **call** Anna" are the same one. */
const unmarked = (line: string) => plainItem(line).replace(/[*_~`]+/g, "").replace(/\s+/g, " ").trim();

/** A line without the links that lead anywhere but to `known`: "Moved to [[Robots]]" says nothing of robots. */
const withoutLinks = (line: string, known: string[]) => line.replace(/!?\[\[[^[\]\n]*\]\]|\[[^[\]\n]*\]\((?:[^()\n]|\([^()\n]*\))*\)/g, (link) => (linkTargets(link).some((l) => known.includes(l)) ? link : ""));

/**
 * What a text shows or where on the web it leads: addresses, and the files of embeds. Part of one is another:
 * "plan.png" and "floor plan.png", a page and one below it. `files`: the files it only links to as well.
 */
function addressesIn(text: string, files = false): { addresses: string[]; rest: string } {
	const addresses: string[] = [];
	const rest = text
		// (No "[" or "(" within: a long row of them would take forever.)
		.replace(/(!?)\[\[([^[\]|#\n]+)(?:[|#][^[\]\n]*)?\]\]|(!?)\[[^[\]\n]*\]\((?!https?:)<?((?:[^()<>\n]|\([^()<>\n]*\))+)>?\)/g, (all: string, shown?: string, wiki?: string, shownToo?: string, path?: string) => {
			if (!files && !shown && !shownToo) return all;
			addresses.push(linkedPath((wiki ?? path ?? "").trim()).split("/").pop()!.toLowerCase());
			return " ";
		})
		// Brackets that are closed within it belong to it: "Mercury_(planet)".
		// (Chinese and Japanese put no space behind one, only a sign of theirs.)
		.replace(/https?:\/\/(?:[^\s<>[\]()"'`|，。、；：！？（）「」『』【】《》]|\([^\s<>[\]()"'`|，。、；：！？（）「」『』【】《》]*\)|'(?=[\p{L}\p{N}]))+/gu, (url) => {
			addresses.push(linkedPath(withoutAtEnd(url, ".,;:!?*_/…”’»")));
			return " ";
		});
	return { addresses, rest };
}

/**
 * The numbers of a text: "05" as 5, "1.250,00" and "1 250" as 1250, and none that is nothing but zeros ("14:00" is "14 Uhr").
 * `apart`: "112,118" as 112 and 118, but not "1.250", "5,000" or "1,250 €".
 */
function numbersIn(text: string, apart = false): string[] {
	const joined = text.replace(/[€$£¥]?\d+(?:[.,'’ \u00a0\u202f]\d+)*(?:\s?[€$£¥])?/g, (run) =>
		run.replace(/^[€$£¥]?\d{1,3}(?:[.,'’ \u00a0\u202f]\d{3})+(?!\d)/, (all) => (apart && !/[.'’]|\D000/.test(all) && !(all.includes(",") && /[€$£¥]/.test(run)) ? all : all.replace(/\D/g, ""))),
	);
	return Array.from(joined.matchAll(/\d+/g), (m) => m[0].replace(/^0+/, "")).filter(Boolean);
}

/** The words that say something, without the numbers, which are looked for by themselves. */
const wordsOf = (text: string) => Array.from(tellingWords(text.replace(SIGNS, " "))).filter((w) => !/^\d+$/.test(w));

/** The signs of the languages that write no spaces between words, or hang endings on them: each is looked for by itself, a foreign word in Katakana as one. */
const SIGNS = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Hangul}]|[\p{Script=Katakana}ー]+/gu;

/** Two words are forms of one ("book", "booking"): "Martin" and "Martha" are not. */
function sameBeginning(a: string, b: string): boolean {
	const [short, long] = a.length < b.length ? [a, b] : [b, a];
	return long.startsWith(short.slice(0, Math.max(4, short.length - 1)));
}

/** A line of an item as it is looked for: what it shows or leads to, its numbers, and its words that say something. */
interface Traced {
	line: string;
	addresses: string[];
	numbers: string[];
	/** The same with "112,118" and "4 120 mm" as two numbers each: it is there when it is there in one of the two ways. */
	apart: string[];
	/** Those of `apart` that stand together. */
	runs: string[][];
	telling: string[];
	/** Every word as it is written, small ones, single letters and "C++" too: what tells "sheet A" from "sheet B". */
	pieces: string[];
	/** Whether it is looked for sign by sign: then in one line, for in many lines there is every sign. */
	bySign: boolean;
}

const piecesOf = (text: string) => Array.from(new Set(text.toLowerCase().match(/[\p{L}\p{N}+#]+(?:['’.:,-][\p{L}\p{N}+#]+)*/gu) ?? []));

function traced(line: string): Traced {
	const { addresses, rest } = addressesIn(line);
	const plain = rest.normalize("NFKC");
	const signs = plain.match(SIGNS) ?? [];
	// Hiragana are endings and small words, unless there is nothing else.
	const telling = signs.filter((c) => !/\p{Script=Hiragana}/u.test(c));
	const words = [...wordsOf(plain), ...(telling.length ? telling : signs)];
	return { line, addresses, numbers: numbersIn(plain), apart: numbersIn(plain, true), runs: Array.from(plain.matchAll(/\d+(?:[.,'’ \u00a0\u202f]\d+)*/g), (m) => numbersIn(m[0], true)).filter((run) => run.length > 1), telling: Array.from(new Set(words)), pieces: piecesOf(plain), bySign: signs.length > 0 };
}

/** The site an address leads to, "" for a file. */
const siteOf = (address: string) => /^https?:\/\/(?:www\.)?([^/?#]+)/.exec(address)?.[1] ?? "";

/** The same, but the address of a site itself is another one than that of a page there: "booking.com" can have become it. */
const placeOnWeb = (address: string) => siteOf(address) + (/^https?:\/\/[^/?#]+$/.test(address) ? "/" : "");

/** The words of the other items that one does not have. */
type Foreign = Pick<ReadonlySet<string>, "has">;

/** Where an item is looked for: one line, or some lines together. */
class Place {
	private starts = new Map<string, string[]>();
	private constructor(
		private words: Set<string>,
		readonly numbers: Set<string>,
		private addresses: Set<string>,
		private pieces: Set<string>,
	) {
		for (const w of words) if (/^\p{L}{4,}$/u.test(w)) this.starts.set(w.slice(0, 4), [...(this.starts.get(w.slice(0, 4)) ?? []), w]);
	}

	/** `known`: what the addresses of the items lead to (`placeOnWeb`). Any other one counts as words: an item can name it without the "https://". */
	static of(text: string, known: ReadonlySet<string>): Place {
		const { addresses, rest } = addressesIn(text);
		const plain = rest.normalize("NFKC");
		return new Place(new Set([...wordsOf(plain), ...addresses.flatMap((a) => (known.has(placeOnWeb(a)) ? [] : wordsOf(siteOf(a)))), ...(plain.match(SIGNS) ?? [])]), new Set(numbersIn(plain)), new Set(addressesIn(text, true).addresses), new Set(piecesOf(plain)));
	}

	static together(places: readonly Place[]): Place {
		const all = (of: (p: Place) => Set<string>) => new Set(places.flatMap((p) => Array.from(of(p))));
		return new Place(all((p) => p.words), all((p) => p.numbers), all((p) => p.addresses), all((p) => p.pieces));
	}

	/** Another form of a word is as good, but "essay1" is none of "essay2", nor one of the words `others`: "Maria" is another item's. */
	has(word: string, others: Foreign): boolean {
		return this.words.has(word) || (/^\p{L}{4,}$/u.test(word) && (this.starts.get(word.slice(0, 4)) ?? []).some((w) => sameBeginning(word, w) && !others.has(w)));
	}

	hasPieces(pieces: readonly string[]): boolean {
		return pieces.every((p) => this.pieces.has(p));
	}

	/** What of the item is here: its words and addresses. */
	of(item: Traced, others: Foreign): string[] {
		return [...item.telling.filter((w) => this.has(w, others)), ...item.addresses.filter((a) => this.addresses.has(a))];
	}

	/** Whether the item is here: every number and address of it, and more than half of its words, or all (`whole`). */
	shows(item: Traced, others: Foreign, whole = false): boolean {
		if (!item.addresses.every((a) => this.addresses.has(a)) || ![item.numbers, item.apart].some((all) => all.every((n) => this.numbers.has(n)))) return false;
		const known = item.addresses.length;
		if (item.telling.length === 0) return known > 0 || this.hasPieces(item.pieces);
		if (whole) return item.telling.every((w) => this.words.has(w));
		const [share, all] = [this.of(item, others).length, item.telling.length + known];
		// An address that is there counts for more than the one word "see" before it.
		return share * 2 + Math.min(known, 1) > all;
	}
}

/**
 * The items that neither `text`, all that the run wrote elsewhere, nor one of the lines `single`, which stood
 * there before, shows. Of an item it takes more than half of the words that say something, every number and every
 * address: the model was asked to write them anew, so they are not looked for letter by letter; and one that is
 * wrongly found missing is only left where it was. A line from before was not written for the item and has to
 * say all of it: last month's rent is not this month's. Code is copied, so each line of a block is looked for as it stands.
 * `beside`: all items there are. "Email Bernd about the trip" is not there because "Email Anna about the trip" is.
 */
export function withoutTrace(items: readonly string[], text: string, single: readonly string[] = [], beside: readonly string[] = items): string[] {
	return tracer(beside)(items, text, single);
}

/** `withoutTrace` for one set of items: what is asked for with each item and each line is worked out once. `cleaned`: a text without what says nothing of an item; `dated`: from `datedIn`. */
function tracer(beside: readonly string[], cleaned = (text: string) => text, today = "", dated: ReadonlySet<string> = new Set()): (items: readonly string[], text: string, single?: readonly string[], sources?: ReadonlySet<string>) => string[] {
	const once = <T>(make: (line: string) => T) => {
		const known = new Map<string, T>();
		return (line: string): T => {
			if (!known.has(line)) known.set(line, make(line));
			return known.get(line)!;
		};
	};
	const known = new Set(beside.flatMap((item) => addressesIn(item).addresses.map(placeOnWeb)));
	// (The "1." of a list is no number of the line, but the "5." of "5. Januar" is when an item begins like that.)
	const begins = (line: string) => /^\d+\.\s+\p{L}+/u.exec(line)?.[0] ?? "";
	const numbered = new Set(beside.map(begins));
	const bare = (line: string) => (dated.has(unstamped(line)) ? line : unstamped(line));
	const placeOf = once((line) => Place.of(cleaned(begins(line) && numbered.has(begins(line)) ? line : bare(plainItem(line))), known));
	const itemOf = once((line) => ({ ...traced(cleaned(bare(line))), line }));
	/** The numbers of a line outside of links, those of the days it names too. */
	const numbersOf = once((line) => numbersIn(addressesIn(withoutLinks(line, [])).rest.normalize("NFKC")));
	const others = Array.from(new Set(beside)).filter((item) => !item.includes("\n")).map(itemOf);
	const allWords = new Set(others.flatMap((o) => o.telling));
	const othersWords = once((line): Foreign => ({ has: (w) => allWords.has(w) && !itemOf(line).telling.includes(w) }));
	const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x) => b.includes(x));
	/** What tells an item from each of those that are mostly the same, and by the letter from those that say the same in other words. */
	const apartOf = once((line) => {
		const item = itemOf(line);
		const rest = others.filter((o) => o.line !== line);
		const words = rest.map((o) => item.telling.filter((w) => !o.telling.includes(w))).filter((own) => own.length > 0 && own.length * 2 < item.telling.length);
		// (The numbers of "9:00" are all in "9:30".)
		const twins = rest.filter((o) => same(o.telling, item.telling) && item.numbers.every((n) => o.numbers.includes(n)) && same(o.addresses, item.addresses));
		return { words, pieces: twins.map((o) => item.pieces.filter((p) => !o.pieces.includes(p))).filter((own) => own.length > 0) };
	});
	/** The items a line shows, with what of them it has. */
	const shownBy = once((line) => others.filter((o) => placeOf(line).shows(o, othersWords(o.line))).map((o) => ({ o, has: placeOf(line).of(o, othersWords(o.line)).length })));
	/** Whether all that a line has of the item belongs to another one, of which it shows more. */
	const isAnothers = (line: string, item: Traced) => {
		if (plainItem(line) === item.line) return false;
		const has = placeOf(line).of(item, othersWords(item.line));
		const theirs = shownBy(line).filter(({ has: more }) => more > has.length);
		return theirs.length > 0 && has.every((w) => theirs.some(({ o }) => o.telling.includes(w) || o.addresses.includes(w)));
	};
	const saysNothing = (line: string) => !/[\p{L}\p{N}]/u.test(line);
	const asCode = (line: string) => line.trim().replace(/\s+/g, " ");
	return (items, text, single = [], sources = new Set()) => {
		const lines = text.split("\n").filter((l) => l.trim());
		const everything = Place.together(lines.map(placeOf));
		const found = (line: string): boolean => {
			// A heading, the line that begins or ends code.
			if (saysNothing(line) || /^#{1,6}\s/.test(line) || FENCE.test(line)) return true;
			// Nothing but links to daily notes: each of them.
			const days = saysNothing(cleaned(line)) ? linkTargets(line) : [];
			// With a name or a place in that day it is more than the day alone, which stands below Sources and behind other items.
			const named = /\[\[[^[\]|#\n]*(?:#|\|[^[\]\n]*\p{L})/u.test(line) && ![...lines, ...single].some((l) => l.includes(line));
			if (days.length && named) return days.every((day) => lines.some((l) => linkTargets(l).includes(day) && saysNothing(cleaned(l)) && !sources.has(l) && !beside.includes(plainItem(l))));
			if (days.length) return days.every((day) => [...lines, ...single].some((l) => linkTargets(l).includes(day)));
			if (saysNothing(cleaned(line))) return [...lines, ...single].some((l) => l.includes(line));
			const read = itemOf(line);
			// "112,118" is two numbers where one line has both of them; "1.250" is none of "250" and a "1" somewhere else.
			const item = read.runs.every((run) => lines.some((l) => run.every((n) => placeOf(l).numbers.has(n)))) ? read : { ...read, apart: read.numbers };
			// A day that an item names itself has to be there like its other numbers. (Only a link to one tells where something came from.)
			// (But not the day on which it was written down.)
			const day = numbersOf(bare(today && line.startsWith(today) ? line.slice(today.length) : line)).filter((n) => !item.numbers.includes(n) && !item.apart.includes(n));
			const foreign = othersWords(line);
			if (day.length) {
				const says = (l: string) => day.every((n) => numbersOf(l).includes(n));
				if (![...lines, ...single].some((l) => says(l) && !isAnothers(l, item))) return false;
				// "The meeting of the 4th" is not that of the 5th, though the 5th stands above it.
				const own = [...lines, ...single].filter((l) => placeOf(l).shows(item, foreign));
				if (own.length && own.every((l) => !says(l) && numbersOf(l).some((n) => !placeOf(l).numbers.has(n)))) return false;
			}
			const apart = apartOf(line);
			const is = (place: Place, whole = false) => place.shows(item, foreign, whole) && apart.words.every((own) => own.filter((w) => place.has(w, foreign)).length * 2 > own.length);
			/** "Sheet A" and "sheet B" are the same but for a letter, which has to stand with the item. */
			const inLine = (l: string, whole = false) => is(placeOf(l), whole) && apart.pieces.every((own) => placeOf(l).hasPieces(own));
			if (single.some((l) => inLine(l, true))) return true;
			if (item.bySign || apart.pieces.length) {
				if (lines.some((l) => !isAnothers(l, item) && inLine(l))) return true;
				// "Dentist Monday, bring the card" can have become two lines, one below the other: each part stands in one of them.
				const parts = apart.pieces.length ? [] : line.split(/[,;，、；。]/).filter((p) => !saysNothing(p)).map((p) => itemOf(p.trim()));
				const near = (i: number) => lines.slice(i, i + parts.length);
				const own = (at: string[]) => apart.words.every((words) => words.filter((w) => at.some((l) => placeOf(l).has(w, foreign))).length * 2 > words.length);
				return parts.length > 1 && lines.some((_, i) => parts.every((p) => near(i).some((l) => !isAnothers(l, p) && placeOf(l).shows(p, foreign))) && own(near(i)));
			}
			if (!is(everything)) return false;
			const left = lines.filter((l) => !isAnothers(l, item));
			return left.length === lines.length || is(Place.together(left.map(placeOf)));
		};
		let code: Set<string> | null = null;
		const foundCode = (line: string) => {
			code ??= new Set([...lines, ...single].flatMap((l) => [l, plainItem(l), ...Array.from(l.matchAll(/`([^`\n]+)`/g), (m) => m[1])]).map(asCode));
			return saysNothing(line) || code.has(asCode(line));
		};
		return items.filter((item) => !(item.includes("\n") ? linesOf(item).every(foundCode) : found(item)));
	};
}

/**
 * What takes daily notes out of a text: the links to them, and their names where they are dates. Every topic note
 * ends with the days its content came from, and the 05 of "[[Daily/2027-01-05]]" is no trace of chapter 5.
 */
function withoutDays(paths: readonly string[], isDaily: (path: string) => boolean): (text: string) => string {
	const names = Array.from(new Set(paths.map((p) => p.slice(p.lastIndexOf("/") + 1).replace(/\.md$/i, "")))).filter((n) => (n.match(/\d/g) ?? []).length >= 4);
	const name = names.length ? new RegExp(names.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"), "g") : null;
	return (text) => {
		const left = text.replace(/\[\[([^[\]|#\n]+)(?:[|#][^[\]\n]*)?\]\]/g, (all, to: string) => (isDaily(`${to.trim().replace(/^\/+|\.md$/gi, "")}.md`) ? " " : all));
		return name ? left.replace(name, " ") : left;
	};
}

/**
 * A change to a topic note that already had one waiting, with the lines of that one in it again that this run
 * dropped: a small model writes the whole note anew with tonight's items alone. The daily notes those lines came
 * from do not have them any more, and the diff could not show it, for it begins with the note as it is in the vault.
 */
function withEarlierItems(change: QueuedChange, start: { base: string; text: string } | undefined, inboxes: readonly string[], cleaned: (text: string) => string): QueuedChange {
	if (!start) return change;
	const own = { before: start.text, after: change.after };
	// (A task that was done before is another one than the same task that is to be done again.)
	const key = (l: string) => `${isDone(l) ? "x " : ""}${unmarked(l)}`;
	const [was, before] = [new Set(start.base.split("\n").map(key)), start.text.split("\n")];
	const wrote = new Set(before.filter((l) => !was.has(key(l))).map(unmarked));
	const doneBefore = new Set(before.filter((l) => isDone(l) && was.has(key(l))).map(unmarked));
	const dropped = takenOut(own).filter((item) => linesOf(item).some((l) => wrote.has(unmarked(l))));
	const { added, old } = addedLines(own, unmarked);
	const trace = tracer([...itemsOf(start.text).map((item) => item.says), ...inboxes], cleaned, "", datedIn(start.text));
	const lost = trace(dropped, added.join("\n"), old.filter((l) => !(isDone(l) && doneBefore.has(unmarked(l)))), new Set(sourceLines(change.after)));
	const titled = [start.text, change.after].every((text) => sectionsOf(text).filter((p) => /^#\s/.test(p.heading)).length < 2);
	/** Where one of several equal lines stood that is gone. */
	const twins = twinsGone(placesIn(start.base, titled), placesIn(start.text, titled), placesIn(change.after, titled), (says) => trace([says], added.filter((l) => !goesOn(says, unmarked(l))).join("\n")).length === 0);
	if (lost.length === 0 && twins.size === 0) return change;
	// (Several can stand in one line.)
	const isDay = (item: string) => linkTargets(item).length > 0 && !/[\p{L}\p{N}]/u.test(withoutLinks(item, []));
	const nl = change.after.includes("\r\n") ? "\r\n" : "\n";
	/** What has no place in the note as it is now: it goes to its end, above the days it came from. */
	const rest: string[] = [];
	const headings = new Set<string>();
	let after = change.after;
	// Each line goes back into the section it stood in: "call Anna" below "Done" would say something else.
	for (const part of sectionsOf(start.text, titled)) {
		const was = before.slice(part.from, part.to).join("\n");
		const isLost = (item: { says: string; from: number }) => lost.includes(item.says) || twins.has(part.from + item.from);
		const items = itemsOf(was).filter(isLost).map((item) => item.says);
		// What stands below the days a note came from, and is none, is no source.
		const back = part.heading === SOURCES ? items.filter(isDay) : items;
		if (back.length < items.length) rest.push(withLinesBack({ before: was, after: "" }, items.filter((item) => !isDay(item))).trim());
		if (back.length === 0) continue;
		const lines = after.split("\n");
		const parts = sectionsOf(after, titled);
		// (What stood before all headings, or below the title: below the title.)
		const here = part.path ? parts.find((p) => p.path === part.path) : parts.filter((p) => !p.path).pop();
		if (here) {
			const now = lines.slice(here.from, here.to);
			// What stood below another item goes back below the line it followed, while that is there. Without that line,
			// below the item it belongs to, which can have got more words; when that one is gone, it comes with it.
			const all = itemsOf(was);
			const inset = all.map((item) => deep(before[part.from + item.from]));
			/** The item each one belongs to, or -1. */
			const over = inset.map((own, i) => {
				let o = i - 1;
				while (o >= 0 && (inset[o] >= own || !holds(all[o]))) o--;
				return o >= 0 && /^#{1,6}\s/.test(all[o].says) ? -1 : o;
			});
			const says = all.map((item) => unmarked(item.says));
			const said = now.map(unmarked);
			/** How far those were indented beside which a line is put back, and are now: with two signs in place of four it would belong to another one. */
			let [inWas, inNow] = ["", ""];
			const put = (i: number, at: number) => {
				const from = part.from + all[i].from;
				// (A table begins below an empty line: right below another one it would be more rows of that.)
				const gap = isRow(all[i].says) && from > 0 && !before[from - 1].trim() && now[at - 1]?.trim() ? 1 : 0;
				const own = before.slice(from - gap, part.from + all[i].to).map((l) => (l.trim() && l.startsWith(inWas) ? inNow + l.slice(inWas.length) : l));
				now.splice(at, 0, ...own);
				said.splice(at, 0, ...own.map(unmarked));
				return at + gap;
			};
			/** Where an item stands from line `from` up to `to`, maybe with more words, but not those of another one. Not below another item there, unless `any`. */
			const find = (i: number, from: number, to: number, any = false) => {
				let least = Infinity;
				const lines: number[] = [];
				for (let at = from; at < to; at++) {
					if (!any && (!now[at].trim() || deep(now[at]) > least)) continue;
					least = deep(now[at]);
					lines.push(at);
				}
				if (all[i].block) return lines.find((at) => all[i].says === now.slice(at, at + all[i].to - all[i].from).map((l) => l.trim()).join("\n")) ?? -1;
				const others = (l: string) => says.some((s) => s.length > says[i].length && goesOn(s, l));
				return lines.find((at) => said[at] === says[i]) ?? lines.find((at) => goesOn(says[i], said[at]) && !others(said[at])) ?? -1;
			};
			/** Where that ends which stands below a line. */
			const endOf = (at: number) => {
				let [end, code] = [at + 1, FENCE.test(now[at])];
				for (let i = end; i < now.length && (code || !now[i].trim() || deep(now[i]) > deep(now[at])); i++) {
					if (now[i].trim()) end = i + 1;
					if (FENCE.test(now[i])) code = !code;
				}
				return end;
			};
			/** Below the nearest of those before it that belong to the same line. */
			const placeIn = (i: number, top: number) => {
				const end = endOf(top);
				const beside = (j: number, at: number) => ([inWas, inNow] = [before[part.from + all[j].from], now[at]].map((l) => /^\s*/.exec(l)![0]));
				const child = now.findIndex((l, at) => at > top && at < end && l.trim());
				if (child < 0) beside(over[i], top);
				else beside(i, child);
				for (let j = i - 1; j > over[i]; j--) {
					// (The line below the head of a table is the same in each.)
					let at = over[j] === over[i] && !RULE.test(all[j].says) ? find(j, top + 1, end) : -1;
					if (at < 0) continue;
					beside(j, at);
					// Below a table, not between its rows.
					if (!isRow(all[i].says)) while (isRow(now[at]) && isRow(now[at + 1] ?? "")) at++;
					const to = endOf(at);
					// Nor between the head of a table and the line below it.
					return isRow(all[i].says) && isRow(now[at]) && RULE.test((now[to] ?? "").trim()) ? to + 1 : to;
				}
				return top + 1;
			};
			/** The line of an item that others belong to. One that is gone comes with them, below the one it belongs to itself. */
			const lineOf = (i: number): number => {
				const only = says.indexOf(says[i]) === says.lastIndexOf(says[i]);
				const at = only ? find(i, 0, now.length, true) : over[i] < 0 ? find(i, 0, now.length) : -1;
				if (at >= 0) return at;
				if (over[i] < 0) {
					let end = now.length;
					while (end > 1 && !now[end - 1].trim()) end--;
					[inWas, inNow] = ["", ""];
					return put(i, end);
				}
				const top = lineOf(over[i]);
				const within = find(i, top + 1, endOf(top));
				return within >= 0 ? within : put(i, placeIn(i, top));
			};
			const placed = new Set<string>();
			let last = { i: -1, end: 0 };
			all.forEach((item, i) => {
				const next = last.i === i - 1 && placed.size > 0;
				// (The line of a table that says nothing comes with its head.)
				if (over[i] < 0 || !((isLost(item) && back.includes(item.says)) || (next && RULE.test(item.says)))) return;
				const at = next && (over[i] === over[i - 1] || over[i] === i - 1) ? last.end : placeIn(i, lineOf(over[i]));
				last = { i, end: put(i, at) + item.to - item.from };
				placed.add(item.says);
			});
			after = [...lines.slice(0, here.from), withLinesBack({ before: was, after: (now.length ? now : [nl.slice(0, -1)]).join("\n") }, back.filter((says) => !placed.has(says))), ...lines.slice(here.to)].join("\n");
			continue;
		}
		// The section is gone: its heading, and those above that, say what the lines are about.
		const inside = part.above.filter((h) => parts.some((p) => p.path === h)).pop();
		const missing = [...part.above.slice(part.above.indexOf(inside ?? "") + 1), part.path].filter((h) => !headings.has(h));
		missing.forEach((h) => headings.add(h));
		// (Without the item it stood below, an indented one would be a block of code.)
		let inset = Infinity;
		const own = withLinesBack({ before: was, after: "" }, back).split("\n").map((l) => (l.trim() ? l.slice((inset = Math.min(inset, deep(l)))) : l)).join("\n");
		const text = [...missing.map((h) => h.slice(h.lastIndexOf("\n") + 1)), own.replace(/^\s*\n|\s+$/g, "")].join(nl + nl);
		if (inside === undefined) {
			rest.push(text);
			continue;
		}
		const at = parts.reduce((end, p) => (p.path === inside || p.above.includes(inside) ? p.to : end), 0);
		after = [lines.slice(0, at).join("\n").trimEnd(), text, lines.slice(at).join("\n").trim() ? lines.slice(at).join("\n") : ""].filter(Boolean).join(nl + nl);
		if (!after.endsWith("\n")) after += nl;
	}
	/** Lines are put in with the ends they had: all alike again, where they were. */
	const even = (text: string) => (nl === "\n" || /(?:^|[^\r])\n/.test(change.after) ? text : text.split("\n").map((l) => withoutAtEnd(l, "\r")).join(nl));
	if (rest.length === 0) return { ...change, after: even(after) };
	const at = sectionsOf(after).find((p) => p.heading === SOURCES)?.from;
	const [body, sources] = at === undefined ? [after, ""] : [after.split("\n").slice(0, at).join("\n"), after.split("\n").slice(at).join("\n")];
	return { ...change, after: even(`${[body.trimEnd(), ...rest, sources].filter((t) => t.trim()).join(nl + nl).trimEnd()}${nl}`) };
}

const SOURCES = "## Sources";

/** The lines below that heading, trimmed. */
const sourceLines = (text: string) => sectionsOf(text).flatMap((p) => (p.heading === SOURCES ? text.split("\n").slice(p.from + 1, p.to).map((l) => l.trim()) : []));

/**
 * The parts of a note, each from its heading to the next one; the first is what stands before all headings. `path`: its
 * heading below those it is under, for "Open" can stand under two of them; `above`: the paths of these. The title is
 * none of them (`titled`): what stands below it is found again when it was worded anew, left out or put there first.
 */
function sectionsOf(text: string, titled = true): { heading: string; path: string; above: string[]; from: number; to: number }[] {
	const lines = text.split("\n");
	const level = (heading: string) => /^#*/.exec(heading)![0].length;
	const out: ReturnType<typeof sectionsOf> = [{ heading: "", path: "", above: [], from: 0, to: lines.length }];
	let above: { heading: string; path: string }[] = [];
	for (const item of itemsOf(text)) {
		if (item.block || !/^\s{0,3}#{1,6}\s/.test(lines[item.from])) continue;
		const heading = item.says.trim();
		above = heading === SOURCES ? [] : above.filter((h) => level(h.heading) < level(heading));
		out[out.length - 1].to = item.from;
		const path = titled && level(heading) === 1 ? "" : [...above.map((h) => h.heading), heading].join("\n");
		out.push({ heading, path, above: above.map((h) => h.path), from: item.from, to: lines.length });
		if (path) above.push({ heading, path });
	}
	return out;
}

/** How far a line is indented. */
const deep = (line: string) => /^\s*/.exec(line)![0].length;

/** Whether something can stand below an item: a block of code and the row of a table have nothing of their own. */
const holds = (item: { says: string; block?: boolean }) => !item.block && !isRow(item.says);

/** An item with what it stands below: its headings, and the items it belongs to. `from`: its line. */
interface Standing {
	says: string;
	over: string[];
	from: number;
}

/** The items of a note without its sources. */
function placesIn(text: string, titled: boolean): Standing[] {
	const lines = text.split("\n");
	return sectionsOf(text, titled).flatMap((part) => {
		const over: { inset: number; says: string }[] = [];
		return itemsOf(lines.slice(part.from, part.to).join("\n")).flatMap((item) => {
			if (part.heading === SOURCES || /^#{1,6}\s/.test(item.says) || RULE.test(item.says)) return [];
			const [from, says] = [part.from + item.from, unmarked(item.says)];
			while (over.length && over[over.length - 1].inset >= deep(lines[from])) over.pop();
			const place = { says, over: [part.path, ...over.map((o) => o.says)], from };
			if (holds(item)) over.push({ inset: deep(lines[from]), says });
			return [place];
		});
	});
}

/**
 * The lines of `was` that say the same as another one and stand no longer below what they stood below, whether that
 * other one is still there or not: "Status: open" of a project that has gone. Not those of `base`, nor one that only
 * stands elsewhere now, or in other words (`isThere`).
 */
function twinsGone(base: Standing[], was: Standing[], now: Standing[], isThere: (says: string) => boolean): Set<number> {
	const by = (all: Standing[]) => {
		const map = new Map<string, Standing[]>();
		for (const p of all) map.set(p.says, [...(map.get(p.says) ?? []), p]);
		return map;
	};
	const [had, all] = [by(base), by(was)];
	// (What it belongs to can have got more words.)
	const same = (a: Standing, b: Standing) => a.over.length === b.over.length && a.over.every((o, i) => o === b.over[i] || (i > 0 && goesOn(o, b.over[i])));
	const out = new Set<number>();
	for (const [says, stood] of all) {
		const places = stood.filter((p, i) => stood.findIndex((o) => same(o, p)) === i);
		if (places.length < 2) continue;
		const here = now.filter((p) => p.says === says || (goesOn(says, p.says) && !all.has(p.says)));
		const gone = places.filter((p) => !here.some((h) => same(p, h)));
		const elsewhere = here.length - (places.length - gone.length);
		// (Which of them the others are cannot be told: all come back then, for one too many is better than one too few.)
		const lost = (elsewhere >= gone.length ? [] : gone).filter((p) => !(had.get(says) ?? []).some((h) => same(h, p)));
		if (lost.length && !isThere(says)) for (const p of lost) out.add(p.from);
	}
	return out;
}

/** The line below the head of a table. */
const RULE = /^\|[|\s:-]+$/;
const isRow = (line: string) => /^\s*\|/.test(line);

/** The text after a change with some of the items it takes out in it again: below what the change put in their place, or where they stood. */
export function withLinesBack(change: Pick<QueuedChange, "before" | "after">, items: readonly string[]): string {
	if (items.length === 0) return change.after;
	const [before, after] = [change.before.split("\n"), change.after.split("\n")];
	const [was, kept] = [new Set(before.map((l) => l.trim())), new Set(after.map((l) => l.trim()))];
	const all = itemsOf(change.before);
	const returns = all.map((item) => items.includes(item.says) && (item.block || !kept.has(before[item.from].trim())));
	// A table is one only with that line, and with an empty one above it and below it.
	all.forEach((item, i) => (returns[i] ||= i > 0 && returns[i - 1] && RULE.test(item.says)));
	const back = all.flatMap((item, i) => {
		if (!returns[i]) return [];
		const lines = before.slice(item.from, item.to);
		if (before[item.from - 1]?.trim() === "" && (isRow(item.says) || (returns[i - 1] && isRow(all[i - 1].says)))) lines.unshift(before[item.from - 1]);
		// A block that was part of an item which has gone stands for itself: with its indentation it would be none.
		const inset = item.block && !returns[i - 1] ? Math.min(...lines.filter((l) => l.trim()).map((l) => /^[ \t]*/.exec(l)![0].length)) : 0;
		return lines.map((l) => l.slice(l.trim() ? inset : 0));
	});
	if (back.length === 0) return change.after;
	// Never among the properties: a line there makes all of them unreadable.
	const top = propertyLines(change.after);
	let at = after.length - 1;
	while (at >= top && (!after[at].trim() || was.has(after[at].trim()))) at--;
	if (at < top) {
		// Nothing was put in their place: after the line that stood above the first of them.
		const above = before.slice(propertyLines(change.before), all[returns.indexOf(true)].from).filter((l) => l.trim() && kept.has(l.trim())).pop();
		at = above === undefined ? top - 1 : Math.max(top - 1, after.findIndex((l, i) => i >= top && l.trim() === above.trim()));
		if (at >= top && /^\s*#{1,6}\s/.test(after[at]) && at + 1 < after.length && !after[at + 1].trim()) at++;
	}
	// Nor between a line and what belongs to it.
	const first = deep(back.find((l) => l.trim()) ?? "");
	for (let i = at + 1; i < after.length && (!after[i].trim() || deep(after[i]) > first); i++) if (after[i].trim()) at = i;
	// Nor within a block of code: below it.
	const block = itemsOf(change.after).find((item) => item.block && item.from <= at && at < item.to);
	const to = block ? block.to : at + 1;
	const between = (a = "", b = "") => (a.trim() && b.trim() && isRow(a) !== isRow(b) ? [change.after.includes("\r\n") ? "\r" : ""] : []);
	after.splice(to, 0, ...between(after[to - 1], back[0]), ...back.slice(!back[0].trim() && !after[to - 1]?.trim() ? 1 : 0), ...between(back[back.length - 1], after[to]));
	return after.join("\n");
}

/** Whether a line begins with another one and goes on after it: "dentist: Monday", but not "dentists". */
const goesOn = (from: string, to: string) => to.startsWith(from) && !(/[\p{L}\p{N}_]$/u.test(from) && /^[\p{L}\p{N}_]/u.test(to.slice(from.length)));

/**
 * The items a change takes out of a note, without the signs of a list. One that was only added to, or ticked, is
 * still there: a line begins with it, and with a line of code one within a block. "Moved to [[Tools]]" has "ls" in it.
 */
function takenOut(change: Pick<QueuedChange, "before" | "after">): string[] {
	const lines = change.before.split("\n").map((l) => l.trim());
	const { added, old } = addedLines(change);
	const kept = new Set([...added, ...old]);
	const code = itemsOf(change.after).flatMap((item) => (item.block ? linesOf(item.says) : []));
	const says = added.map(plainItem);
	const there = (item: { says: string; from: number; block: boolean }) =>
		item.block ? linesOf(item.says).every((l) => kept.has(l) || code.some((a) => goesOn(l, a))) : kept.has(lines[item.from]) || says.some((a) => goesOn(item.says, a));
	return itemsOf(change.before).filter((item) => !there(item)).map((item) => item.says);
}

/**
 * Whether what a change takes out of a daily note can have got anywhere. A small model writes "Moved to
 * [[X]]" also when its call to write X was refused. `got`: the notes that did get something. A note that is
 * newly named has to be one of them; without a new name, one of those that are named.
 */
export function itemsArrived(change: Pick<QueuedChange, "before" | "after">, got: readonly string[], isDaily: (path: string) => boolean): boolean {
	if (takenOut(change).length === 0) return true;
	const named = linkTargets(change.after).filter((l) => !isDaily(`${l}.md`) && !/^\d{4}-\d{2}-\d{2}$/.test(l));
	const before = linkTargets(change.before);
	const added = named.filter((l) => !before.includes(l));
	const reached = (l: string) => got.some((path) => linksTo([l], path));
	return added.length ? added.every(reached) : named.length ? named.some(reached) : got.length > 0;
}

/** The queue in the order it is shown: a daily note after the notes its items move to, because they may only leave it once they are there. */
export function reviewOrder(items: readonly PendingChange[], isDaily: (path: string) => boolean): PendingChange[] {
	const last = (i: PendingChange) => Number(i.job === "daily" && isDaily(i.path));
	return [...items].sort((a, b) => last(a) - last(b));
}

/**
 * Gives every topic note a run wrote its "## Sources" section. The job is told to end each note
 * it creates with links to the daily notes the content came from, and sometimes does not; a fact
 * without its day is lost. The daily notes say where their inbox went ("Moved to [[Topics/X]]"),
 * so the list is known without asking the model: any such daily note that the topic note does not
 * link yet is added under Sources.
 */
export function ensureSources(changes: QueuedChange[], isDaily: (path: string) => boolean): QueuedChange[] {
	const link = (path: string) => path.replace(/\.md$/i, "");
	return changes.map((c) => {
		if (isDaily(c.path)) return c;
		// Daily notes this run edited that now point at this note, by path or by bare name.
		const from = changes
			.filter((d) => isDaily(d.path) && linksTo(d.after, c.path) && (movesTo(d, c.path) || !linksTo(d.before, c.path)))
			.map((d) => link(d.path))
			.filter((p) => !linksTo(c.after, p))
			.sort();
		if (from.length === 0) return c;
		const nl = c.after.includes("\r\n") ? "\r\n" : "\n";
		const lines = from.map((p) => `- [[${p}]]`).join(nl);
		const body = c.after.trimEnd();
		// The heading with the empty line after it, or at the very end with nothing under it.
		const heading = /^## Sources[ \t]*(?:(\r?\n(?:[ \t]*\r?\n)?)|$(?![^]))/m.exec(body);
		const end = heading ? heading.index + heading[0].length : 0;
		const after = heading ? `${body.slice(0, end)}${heading[1] ? "" : nl + nl}${[lines, body.slice(end)].filter(Boolean).join(nl)}${nl}` : `${body}${nl}${nl}## Sources${nl}${nl}${lines}${nl}`;
		return { ...c, after };
	});
}

export interface PendingChange {
	id: number;
	job: JobId;
	path: string;
	tool: "create_note" | "edit_note";
	before: string;
	after: string;
	summary: string;
	/** When the job produced it (ms). */
	time: number;
	/** For a daily note's change built on one of an earlier night: see `QueuedChange`. */
	earlier?: string[];
}

export const JOB_NAMES: Record<JobId, string> = { daily: "Nightly: process my daily notes", digest: "Weekly digest" };

/** What became of a waiting change: it still waits, it was written, or it is gone (turned down, replaced, no longer fitting). */
export type Fate = "waiting" | "written" | "gone";

/** Changes scheduled jobs produced and the user has not reviewed yet (saved in `pending.json`). */
export class PendingQueue {
	private items: PendingChange[] = [];
	private nextId = 1;
	private written = new Set<number>();
	private listeners = new Set<() => void>();

	get size(): number {
		return this.items.length;
	}

	list(): readonly PendingChange[] {
		return this.items;
	}

	add(job: JobId, changes: QueuedChange[], time = Date.now()): PendingChange[] {
		const added: PendingChange[] = [];
		for (const c of changes) {
			// A newer run's change to the same note replaces the unreviewed older one, which it began with
			// (`startFrom`). It is a change to the note as it was then: with the older `before` an edit of
			// the user's between the two runs would count as the job's, and stand in its own way.
			this.items = this.items.filter((i) => i.path !== c.path || i.job !== job);
			const item: PendingChange = { ...c, id: this.nextId++, job, time, summary: `${JOB_NAMES[job]}: ${c.tool === "create_note" ? "create" : "edit"} ${c.path}` };
			this.items.push(item);
			added.push(item);
		}
		if (added.length) this.emit();
		return added;
	}

	remove(id: number, written = false): void {
		const n = this.items.length;
		this.items = this.items.filter((i) => i.id !== id);
		if (written) this.written.add(id);
		if (this.items.length !== n) this.emit();
	}

	/**
	 * For a note whose change is gone: takes out the changes of the daily notes that move items there, and
	 * returns them. In one step with the other one, so the saved queue never holds "Moved to [[X]]" while
	 * nothing puts the items into X.
	 */
	dropMovesTo(path: string, isDaily: (path: string) => boolean): PendingChange[] {
		const gone = this.items.filter((i) => i.job === "daily" && i.path !== path && isDaily(i.path) && movesTo(i, path));
		if (gone.length === 0) return gone;
		this.items = this.items.filter((i) => !gone.includes(i));
		this.emit();
		return gone;
	}

	fate(id: number): Fate {
		return this.items.some((i) => i.id === id) ? "waiting" : this.written.has(id) ? "written" : "gone";
	}

	load(data: unknown): void {
		if (!Array.isArray(data)) return;
		this.items = data.filter((d): d is PendingChange => {
			const c = d as Partial<PendingChange> | null;
			return !!c && typeof c.id === "number" && typeof c.path === "string" && typeof c.after === "string" && typeof c.before === "string" && (c.earlier === undefined || (Array.isArray(c.earlier) && c.earlier.every((l) => typeof l === "string")));
		});
		this.nextId = this.items.reduce((m, c) => Math.max(m, c.id), 0) + 1;
		this.emit();
	}

	toJSON(): PendingChange[] {
		return this.items;
	}

	onChange(listener: () => void): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	private emit(): void {
		for (const l of this.listeners) l();
	}
}

/** What a run added to `text`, on `base` instead; null when the two cannot be told apart. */
function withoutStart(base: string, text: string, after: string): string | null {
	// Most often something was added at the end of the note, and both additions stand there.
	const added = after.startsWith(text.trimEnd()) ? after.slice(text.trimEnd().length) : "";
	return /^\r?\n/.test(added) ? base.trimEnd() + added : carryOnto(base, text, after);
}

/**
 * What applying a queued change means for the vault as it is now: the content to write, or why it
 * cannot be applied (the note was created, deleted or edited in an overlapping way since; `there`: it has the change already).
 */
export async function planPending(change: PendingChange, vault: VaultAccess): Promise<{ ok: true; before: string; after: string } | { ok: false; reason: string; there?: true }> {
	if (change.tool === "create_note") {
		if (vault.exists(change.path)) return (await vault.read(change.path)) === change.after ? { ok: false, reason: `${change.path} already has this change.`, there: true } : { ok: false, reason: `${change.path} was created in the meantime.` };
		return { ok: true, before: "", after: change.after };
	}
	if (!vault.exists(change.path)) return { ok: false, reason: `${change.path} no longer exists.` };
	const current = await vault.read(change.path);
	if (current === change.after) return { ok: false, reason: `${change.path} already has this change.`, there: true };
	const after = carryOnto(current, change.before, change.after);
	if (after === null) return { ok: false, reason: `${change.path} was edited since the job ran, where the job would change it.` };
	if (after === current) return { ok: false, reason: `${change.path} already has this change.`, there: true };
	return { ok: true, before: current, after };
}

/**
 * The waiting changes of daily notes that take out an item no topic note has or gets. 0.17.0 put each night's change
 * to a topic note in the place of the one that waited, so a queue it saved can say "Moved to [[X]]" of items that are nowhere.
 */
export async function movedNowhere(queue: readonly PendingChange[], vault: VaultAccess, isDaily: (path: string) => boolean): Promise<PendingChange[]> {
	const nightly = queue.filter((i) => i.job === "daily");
	const topics = nightly.filter((i) => !isDaily(i.path)).map((i) => addedLines(i));
	const out: PendingChange[] = [];
	for (const d of nightly.filter((i) => isDaily(i.path))) {
		const items = takenOut(d);
		if (items.length === 0) continue;
		// Reworded where it stood, or moved to a note whose change was approved before, it is not gone either.
		const texts = [...addedLines(d).added, ...topics.flatMap((t) => t.added)];
		const to = [...linkTargets(d.after), ...(d.earlier ?? [])];
		for (const n of vault.listNotes()) if (!isDaily(n.path) && linksTo(to, n.path)) texts.push(await vault.read(n.path).catch(() => ""));
		if (withoutTrace(items, texts.join("\n"), topics.flatMap((t) => t.old), itemsOf(d.before).map((i) => i.says)).length) out.push(d);
	}
	return out;
}

/** Notes modified in the `days` before `now`, newest first. */
export function recentNotes(notes: NoteInfo[], now: Date, days = 7): NoteInfo[] {
	const since = now.getTime() - days * 86_400_000;
	return notes.filter((n) => n.mtime >= since && n.mtime <= now.getTime() + 60_000).sort((a, b) => b.mtime - a.mtime);
}

/** The prompt that turns a week's changed notes into a digest (no tools: the notes are in the prompt). */
export function digestPrompt(weekOf: string, notes: { path: string; text: string }[]): string {
	return [
		`Write a short weekly digest of my notes for the week ending ${weekOf}. Below are the notes I created or changed this week.`,
		"Group what happened by theme in a few short sections with '###' headings (projects, courses, ideas, people, …). Under each, 2–5 bullets with the concrete facts, decisions, deadlines and open questions, each bullet ending with the wikilink of the note it came from, e.g. [[Projects/Chess Robot]]. Finish with '### Open threads': things left unfinished or to follow up.",
		"Use only what is in these notes; never invent anything. No preamble, no closing remarks; start with the first '###' heading.",
		"",
		...notes.map((n) => `--- ${n.path.replace(/\.md$/i, "")} ---\n${n.text}`),
	].join("\n");
}

export function digestPath(folder: string, weekOf: string): string {
	const f = folder.replace(/^\/+|\/+$/g, "");
	return `${f ? f + "/" : ""}Digest ${weekOf}.md`;
}

/** The digest note: the model's summary plus a list of every note changed that week. */
export function renderDigest(weekOf: string, summary: string, notes: NoteInfo[]): string {
	const list = notes.map((n) => `- [[${n.path.replace(/\.md$/i, "")}]] (${localDate(new Date(n.mtime))})`);
	return [`# Weekly digest, week ending ${weekOf}`, "", summary.trim(), "", "## Notes changed this week", "", ...list, ""].join("\n");
}
