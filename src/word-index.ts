import { breather } from "./breathe";
import { chunkMarkdown, unchunkedText, type Chunk } from "./chunker";
import type { NearNote } from "./index";
import { LexicalIndex, lexTokens, wordForms, wordPassages } from "./retrieval";
import { hasSigns, signsOf } from "./search";
import type { NoteInfo, Passage, VaultAccess } from "./types";

/**
 * Passage search for a vault that has no embedding index: the notes are read, cut into the same
 * sections the embedding index uses and searched by their words (`LexicalIndex`). No model is
 * asked for anything, so it works without an embedding model and while the chat model is busy.
 *
 * Nothing is built until the first search. That one reads every note once; later searches read
 * only the notes whose modification time or size changed since, and drop the ones that are gone
 * or no longer to be indexed (a folder added to the excluded folders is out of the very next
 * search). Pure: no Obsidian imports.
 */

export interface WordIndexOptions {
	/** The same test the embedding index makes: a markdown note outside the excluded folders. */
	shouldIndex: (path: string) => boolean;
	now?: () => Date;
	/** After how long a note that could not be read is tried again, though it has not changed: `RETRY_MS` when absent. */
	retryMs?: number;
	/** How long a search waits for one note's text; for as long as it takes when absent. */
	patienceMs?: number;
	/** What somebody else knows not to be readable, and tries again when there is a reason to: no search does. */
	cannotBeRead?: (note: Version) => boolean;
	/** Told of a note for which `cannotBeRead` said yes, and which could be read here all the same (`near`). */
	canBeRead?: (path: string) => void;
	/** Waited for before the vault is compared: that other one may try such notes once more. */
	before?: () => Promise<void>;
}

/**
 * Another program holds a note for a moment, or it is in a cloud and not here for hours. The search
 * that tries it waits for that, so not every search does.
 */
export const RETRY_MS = 60_000;

/** After one that did not come in time, the others get only this long: most of what is on this disk comes sooner. */
const LITTLE_MS = 20;

/** A note in the version the vault lists. */
export type Version = Pick<NoteInfo, "path" | "mtime" | "size">;

interface WordFile {
	mtime: number;
	size: number;
	chunks: Chunk[];
}

export class WordIndex {
	/** The words of the notes that are held. */
	readonly lex = new LexicalIndex();
	private files = new Map<string, WordFile>();
	/** The notes that could not be read: which version, and when that was tried. */
	private unreadable = new Map<string, { mtime: number; size: number; at: number }>();
	/** The comparison with the vault under way: searches wait for it instead of starting a second one beside it. */
	private syncing: Promise<void> | null = null;

	constructor(
		private vault: VaultAccess,
		private opts: WordIndexOptions,
	) {}

	/** How many notes are held. */
	get size(): number {
		return this.files.size;
	}

	/** Forgets everything; the next search reads the vault again. */
	clear(): void {
		this.lex.clear();
		this.files.clear();
		this.unreadable.clear();
	}

	/** This version of the note cannot be read: no search tries it for a while. */
	cannotRead(note: Version): void {
		this.unreadable.set(note.path, { mtime: note.mtime, size: note.size, at: performance.now() });
	}

	/** The next search tries this note again, or all, that could not be read before. */
	tryAgain(path?: string): void {
		if (path === undefined) this.unreadable.clear();
		else this.unreadable.delete(path);
	}

	/** Whether this version of the note is known not to be readable, so that no search tries it. */
	knownUnreadable(note: Version): boolean {
		const before = this.unreadable.get(note.path);
		return !!before && before.mtime === note.mtime && before.size === note.size && performance.now() - before.at < (this.opts.retryMs ?? RETRY_MS);
	}

	/** The notes that could not be read when that was last tried, so long ago or longer. */
	heldFor(ms: number): Version[] {
		const since = performance.now() - ms;
		return Array.from(this.unreadable).flatMap(([path, { mtime, size, at }]) => (at <= since ? [{ path, mtime, size }] : []));
	}

	/**
	 * The text of a note; null when it cannot be read, also when that is known from before. Undefined when it
	 * has not come within `patienceMs`: no search tries it beside this one, and it is held once it has come.
	 */
	async read(note: Version, patienceMs = this.opts.patienceMs): Promise<string | null | undefined> {
		if (this.knownUnreadable(note) || this.opts.cannotBeRead?.(note)) return null;
		let late = false;
		const reading = (async () => {
			try {
				const text = await this.vault.read(note.path);
				this.unreadable.delete(note.path);
				if (late) this.hold(note, text);
				return text;
			} catch {
				this.cannotRead(note);
				return null;
			}
		})();
		if (patienceMs === undefined) return reading;
		let timer = 0;
		const tooLate = new Promise<undefined>((resolve) => {
			timer = window.setTimeout(() => {
				late = true;
				this.cannotRead(note);
				resolve(undefined);
			}, patienceMs);
		});
		try {
			return await Promise.race([reading, tooLate]);
		} finally {
			window.clearTimeout(timer);
		}
	}

	private hold(note: Version, content: string): void {
		const chunks = chunkMarkdown(content);
		this.files.set(note.path, { mtime: note.mtime, size: note.size, chunks });
		this.lex.setFile(note.path, chunks.map((c) => ({ heading: c.crumb, text: c.text })), noteTitle(note.path), unchunkedText(content));
	}

	private drop(path: string): void {
		this.files.delete(path);
		this.lex.remove(path);
	}

	/** Brings the word index in line with the vault as it is now. */
	private sync(): Promise<void> {
		if (this.syncing) return this.syncing;
		const run = this.compare();
		this.syncing = run;
		// Cleared from outside the comparison: one that finds nothing to read ends before it could be
		// stored here, and cleared from inside it would then be kept for good and never run again.
		const done = () => {
			if (this.syncing === run) this.syncing = null;
		};
		void run.then(done, done);
		return run;
	}

	/** One pass over the vault's list of notes: reads the new and the changed, drops the gone and the excluded. */
	private async compare(): Promise<void> {
		if (this.opts.before) await this.opts.before();
		const live = new Set<string>();
		const breathe = breather();
		let { patienceMs } = this.opts;
		for (const note of this.vault.listNotes()) {
			if (!this.opts.shouldIndex(note.path)) continue;
			live.add(note.path);
			const have = this.files.get(note.path);
			if (have && have.mtime === note.mtime && have.size === note.size) continue;
			const content = await this.read(note, patienceMs);
			if (typeof content !== "string") {
				// Gone since it was listed, refused by the vault, or not here yet: not searched.
				this.drop(note.path);
				if (content === undefined) patienceMs = LITTLE_MS;
				continue;
			}
			this.hold(note, content);
			await breathe();
		}
		for (const path of Array.from(this.files.keys())) if (!live.has(path)) this.drop(path);
	}

	/**
	 * The sections that best match the query's words, best first, at most `perNote` from one note
	 * (see `wordPassages`). `only` narrows the search to the notes it says true for. `beside` is an index
	 * of other notes, which count too for how rare a word is.
	 */
	async search(query: string, limit: number, perNote = 3, opts: { only?: (path: string) => boolean; beside?: LexicalIndex } = {}): Promise<Passage[]> {
		await this.sync();
		const only = opts.only;
		return wordPassages(this.lex, query, limit, perNote, (path, idx) => this.files.get(path)?.chunks[idx], {
			// Asked again at the moment of the search: the setting may have changed while the notes were read.
			skip: (path) => !this.opts.shouldIndex(path) || (only !== undefined && !only(path)),
			now: this.opts.now?.(),
			...(opts.beside ? { among: [this.lex, opts.beside] } : {}),
		});
	}

	/**
	 * Reads the note somebody has on the screen. Obsidian could, so it is there, whatever is known from before: the sync that
	 * held it has let go of it, or opening it brought it out of the cloud. Throws when it cannot be read all the same.
	 */
	private async readOpen(path: string): Promise<void> {
		const note = this.opts.shouldIndex(path) ? this.vault.listNotes().find((n) => n.path === path) : undefined;
		if (!note) return;
		this.hold(note, await this.vault.read(path));
		this.unreadable.delete(path);
		if (this.opts.cannotBeRead?.(note)) this.opts.canBeRead?.(path);
	}

	/**
	 * The notes with the most telling words in common with this one, best first, each with the section that has most of them;
	 * null when the note is not to be read. It is one that somebody has open (`readOpen`).
	 */
	async near(path: string, limit: number, skip?: (path: string) => boolean): Promise<NearNote[] | null> {
		await this.sync();
		if (!this.files.has(path)) await this.readOpen(path);
		const own = this.files.get(path);
		if (!own || !this.opts.shouldIndex(path)) return null;
		const words = new Map<string, number>();
		/** How this note writes a word, to show it: the index has it in a form that need not be one. */
		const written = new Map<string, string>();
		const count = (text: string, times: number) => {
			for (const w of lexTokens(text)) words.set(w, (words.get(w) ?? 0) + times);
			for (const [form, w] of wordForms(text)) if (!written.has(form)) written.set(form, w);
		};
		// The name says what the note is about, more than any one line of it.
		count(noteTitle(path), 3);
		// Not its headings: notes made from one template have those in common, whatever they are about.
		for (const c of own.chunks) count(c.text, 1);
		const out: NearNote[] = [];
		for (const h of this.lex.near(path, words, limit, (p) => !this.opts.shouldIndex(p) || (skip?.(p) ?? false))) {
			const chunk = this.files.get(h.path)?.chunks[h.idx];
			if (!chunk) continue;
			// As the passage shown writes them, so that they are found in it.
			const there = wordForms(chunk.text);
			const shared = joinSigns(h.shared.map((form) => there.get(form) ?? written.get(form) ?? form), chunk.text);
			out.push({ path: h.path, score: h.score, heading: chunk.heading, crumb: chunk.crumb, text: chunk.text, shared });
		}
		return out;
	}
}

/** Pairs of signs that run into each other in the passage as the one word they are of: "锂电" and "电池" as "锂电池". */
function joinSigns(words: string[], text: string): string[] {
	for (const [i, first] of words.entries()) {
		for (const [k, second] of words.entries()) {
			if (i === k || !hasSigns(first) || !hasSigns(second)) continue;
			const [shared, ...rest] = signsOf(second);
			const both = first + rest.join("");
			if (rest.length === 0 || !first.endsWith(shared) || !text.includes(both)) continue;
			return joinSigns(words.flatMap((w, n) => (n === Math.min(i, k) ? [both] : n === Math.max(i, k) ? [] : [w])), text);
		}
	}
	return words;
}

function noteTitle(path: string): string {
	const base = path.split("/").pop() ?? path;
	return base.replace(/\.md$/i, "");
}
