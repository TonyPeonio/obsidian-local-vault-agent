import { breather, pause } from "./breathe";
import { chunkMarkdown, unchunkedText } from "./chunker";
import { PLAIN, RefusedNote, embedNote } from "./embed-note";
import { shortReason, type LeftOut } from "./left-out";
import { sameModel, type OllamaClient } from "./ollama";
import { LexicalIndex, absentFrom, dateTerms, fuseKeyed, meaningfulTerms, NUMBER_IN_DATE, tellingTerms, withoutDays, wordPassages, type LexHit } from "./retrieval";
import { queryTerms, snippetNear } from "./search";
import type { Passage, SearchHit, VaultAccess } from "./types";
import { amongMeaning, amongWords, worthOf, type Vouched } from "./unread-passages";
import { WordIndex, type Version } from "./word-index";

/**
 * Semantic index: embeds note chunks with an Ollama embedding model and answers
 * cosine-similarity queries. Persistence is delegated to a `store` so this file has no
 * Obsidian dependency.
 */

export interface StoredChunk {
	heading: string;
	/** The heading with its parent headings (see `Chunk.crumb`); absent in indexes saved before 0.9.0. */
	crumb?: string;
	text: string;
	/** Base64-encoded Float32Array. */
	vec: string;
}

/**
 * What a chunk's vector was computed from. 2 (0.9.0): the note title and the heading PATH, where
 * 1 used the title and the nearest heading only. A stored note with another value is chunked
 * again on the next sync; chunks whose embedded text did not change keep their vectors.
 */
export const EMBED_FORMAT = 3;

export interface StoredFile {
	mtime: number;
	/**
	 * The note's size in bytes as the vault reported it beside `mtime`. A note whose text changed
	 * while its modification time stayed the same (a sync tool that restores times) is read again
	 * when its size differs. Absent in an entry saved before this was kept: such a note is compared
	 * by its time alone until it is next read.
	 */
	size?: number;
	chunks: StoredChunk[];
	/** `EMBED_FORMAT` the chunks were embedded with; absent means 1. */
	fmt?: number;
	/**
	 * The note's text that is in no chunk: its properties and its headings (`unchunkedText`), kept
	 * for the word index's "no note contains this word". Absent in an entry saved before this was
	 * kept: such a note is read again on the next sync (its vectors are kept, nothing is embedded).
	 */
	rest?: string;
	/** The note's name its vectors were made with, while that is another one than it has now: it was renamed and is to be embedded again. */
	title?: string;
	/**
	 * Why this version of the note is not in the index: it could not be read, or the server refused
	 * it. There are no chunks then. (An earlier build takes the entry for one that is out of date.)
	 */
	leftOut?: string;
	/** Beside `leftOut`: it could not be read. (The text of a note the server refused can be, and a search does.) */
	unreadable?: true;
}

export interface IndexData {
	version: 1;
	model: string;
	dims: number;
	files: Record<string, StoredFile>;
}

/** How many files the index is split over when the store supports shards. */
export const SHARDS = 32;

/** The small file that says what the shard files hold (sharded stores). */
export interface IndexManifest {
	version: 2;
	model: string;
	dims: number;
	shards: number;
}

/**
 * Where the index is kept. `load`/`save` handle it as one document (small vaults in tests and
 * scripts, and indexes saved by versions before 0.8.0). A store that also has the shard methods
 * keeps it as `SHARDS` files plus a manifest: one edited note then rewrites one shard, not the
 * whole index, and no single string has to hold every vector (at 50,000 notes the one-file form
 * is past what a JavaScript string can be).
 */
export interface IndexStore {
	load(): Promise<IndexData | IndexManifest | null>;
	save(data: IndexData): Promise<void>;
	loadShard?(shard: number): Promise<Record<string, StoredFile> | null>;
	saveShard?(shard: number, files: Record<string, StoredFile>): Promise<void>;
	saveManifest?(manifest: IndexManifest): Promise<void>;
}

export interface IndexStatus {
	enabled: boolean;
	building: boolean;
	indexedFiles: number;
	totalChunks: number;
	pending: number;
	lastError?: string;
	/** Notes that could not be read or that the server refused, while it takes others; absent when there are none. */
	leftOut?: LeftOut[];
}

export interface IndexOptions {
	getModel: () => string;
	isEnabled: () => boolean;
	shouldIndex: (path: string) => boolean;
	onStatus?: (status: IndexStatus) => void;
	/** Max chunks per embedding request. */
	batchSize?: number;
	/** The current time, for questions that name a day ("yesterday", "September 10"); the clock by default. */
	now?: () => Date;
}

function encodeVec(f: Float32Array): string {
	const bytes = new Uint8Array(f.buffer, f.byteOffset, f.byteLength);
	let bin = "";
	for (let i = 0; i < bytes.length; i += 0x8000) {
		bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000) as unknown as number[]);
	}
	return btoa(bin);
}

function decodeVec(s: string): Float32Array {
	const bin = atob(s);
	const bytes = new Uint8Array(bin.length);
	for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
	return new Float32Array(bytes.buffer);
}

/** Scales a vector to unit length in place, so similarity is a plain dot product. */
function normalize(v: Float32Array): Float32Array {
	let n = 0;
	for (let i = 0; i < v.length; i++) n += v[i] * v[i];
	n = Math.sqrt(n);
	if (n > 0 && Math.abs(n - 1) > 1e-6) for (let i = 0; i < v.length; i++) v[i] /= n;
	return v;
}

function dot(a: Float32Array, b: Float32Array): number {
	let d = 0;
	const n = Math.min(a.length, b.length);
	for (let i = 0; i < n; i++) d += a[i] * b[i];
	return d;
}

/** Which shard a note's entry lives in (FNV-1a of the path). */
export function shardOf(path: string, shards = SHARDS): number {
	let h = 2166136261;
	for (let i = 0; i < path.length; i++) {
		h ^= path.charCodeAt(i);
		h = Math.imul(h, 16777619) >>> 0;
	}
	return h % shards;
}

/** A chunk in memory: its vector as numbers (unit length), not base64. */
interface MemChunk {
	heading: string;
	crumb: string;
	text: string;
	vec: Float32Array;
}

/** A stored note from an older embed format is given this mtime, which no real note has, so the next sync chunks it again. */
const STALE_MTIME = -1;

/**
 * Before a word is said to be in no note, the notes the index has not read in their current
 * version are read and searched for it. That is done for up to this many notes and this much
 * text; past either (a first index under way, the embedding server down for a whole vault) the
 * statement is not made at all.
 */
export const UNREAD_CHECK_NOTES = 100;
export const UNREAD_CHECK_CHARS = 2_000_000;

/**
 * So long a search waits for a note the index has not read, which is on this disk as a rule and there at
 * once. One that has to come out of a cloud first is found by the searches after it has come.
 */
const PATIENCE_MS = 100;

/** After how long a search has the notes that could not be read tried once more (`SemanticIndex.tryHeld`). */
export const HELD_MS = 5 * 60_000;
/** After this they are indexed: a note that is indexed while a search goes on may be in neither half of it, the index and what it lacks. */
const AFTER_SEARCH_MS = 1000;

/**
 * The index counts as holding the vault while at most one note in this many of those it holds is
 * still missing from it (see `SemanticIndex.whole`): a note or two just created, not the nine
 * tenths of a vault that a first index has yet to reach. The allowance is for notes created in an
 * index that was complete; it is never given to a build, a rebuild or a change of model, whose
 * last notes are as much the vault as its first. The same share of the notes may be left out
 * because they cannot be read or the server refuses them (`SemanticIndex.refused`), or one such note
 * would keep a vault of thousands from ever being searched by meaning.
 */
export const WHOLE_SHARE = 20;

/**
 * So many notes refused one after the other, and none in the index yet: this server takes a word but
 * no note, and the rest of the vault need not be sent to it at every start to find that out.
 */
export const REFUSED_FROM_THE_FIRST = 20;

export interface PassageSearchOptions {
	/** false: embeddings only, as before 0.9.0. Default: embeddings and word matching together. */
	lexical?: boolean;
	/** How the two scores are combined: "blend" (default) mixes the normalised scores, "rrf" fuses the ranks. */
	fusion?: "blend" | "rrf";
	/** The say of word matching: its share of the mix for "blend" (default 0.3), its weight for "rrf" (default 1). */
	lexWeight?: number;
	/** Added to a passage that contains every word of the question ("blend" only; default 0.45: enough for the best such passage to pass the best by meaning alone). */
	coverBonus?: number;
	/** false: do not look for days the question names. */
	dates?: boolean;
	/** Only passages of the notes this says true for (a search within some notes or folders). */
	only?: (path: string) => boolean;
}

interface MemFile {
	mtime: number;
	/** See `StoredFile.size`. */
	size?: number;
	chunks: MemChunk[];
	/** See `StoredFile.rest`. */
	rest: string;
	/** See `StoredFile.title`. */
	title?: string;
	/** Length of the sum of the chunk vectors, worked out when it is first needed (`nearNotes`). */
	sumLength?: number;
}

/** Notes compared between two pauses that let the window breathe (`nearNotes`). */
const NEAR_SLICE = 2000;

/** A note close to another one, with the passage of it that is closest. */
export interface NearNote {
	path: string;
	/** By meaning: the cosine of the two notes' mean vectors. By words: no scale, only an order. */
	score: number;
	heading: string;
	crumb: string;
	text: string;
	/** By words: the telling words both have, the weightiest first. */
	shared?: string[];
}

export function cosine(a: Float32Array, b: Float32Array): number {
	let dot = 0;
	let na = 0;
	let nb = 0;
	const n = Math.min(a.length, b.length);
	for (let i = 0; i < n; i++) {
		dot += a[i] * b[i];
		na += a[i] * a[i];
		nb += b[i] * b[i];
	}
	if (na === 0 || nb === 0) return 0;
	return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

/**
 * The cosine score under which the best passage is "not a close match", for embedding models it
 * has been measured on (`npm run bench:retrieval`: with nomic-embed-text every question the
 * benchmark vault cannot answer scored under 0.68 and 93% of the answerable ones over it; 0.64
 * leaves a margin, so a real match is not called weak). Undefined for other models: their scores
 * are on another scale.
 */
export function weakMatchThreshold(model: string): number | undefined {
	return /nomic-embed-text/i.test(model) ? 0.64 : undefined;
}

/** nomic-embed models want task prefixes; other models are passed through unchanged. */
export function embedInput(model: string, text: string, kind: "query" | "document"): string {
	if (/nomic-embed/i.test(model)) {
		return `${kind === "query" ? "search_query" : "search_document"}: ${text}`;
	}
	return text;
}

export class SemanticIndex {
	private model: string;
	private dims = 0;
	private files = new Map<string, MemFile>();
	/** Kept in step with `files`, so status() costs nothing however large the vault is. */
	private totalChunks = 0;
	private queue = new Set<string>();
	/**
	 * Notes whose current text the index does not hold: created or edited since it last read them,
	 * waiting in the queue, or not embedded because the server did not answer. Path → a mark that
	 * changes with every new edit, so an indexing pass that read the older text does not clear it.
	 * Kept from vault events and from `syncAll`, so it costs nothing per search and is as large as
	 * what is out of date, not as the vault.
	 */
	private unread = new Map<string, number>();
	private unreadSeq = 0;
	/**
	 * Notes that were taken up and could not be read, or that the server refused while it embedded
	 * other texts: which version of the note, and why. They are tried again when they change and with
	 * each `syncAll` (at every start, and with "Update"). They stay in `unread`. Saved with the index,
	 * so that such a note is known for one after a start before the server answers, too.
	 */
	private refused = new Map<string, { mtime: number; size?: number; reason: string; unreadable?: true }>();
	/** Whether the index has been compared with the vault (`syncAll`) since it was loaded or switched on: before that, what it lacks is unknown. */
	private compared = false;
	/**
	 * The index is known not to hold the vault: it was emptied (a rebuild, another embedding model),
	 * or a comparison with the vault found more missing than `WHOLE_SHARE` allows, or a pass that
	 * followed a comparison ended (cancelled, the server down) before it had embedded every note.
	 * It stays so until no note is missing, however few are left: the tail of a build is not "a
	 * note or two just created".
	 */
	private short = false;
	private processing = false;
	/**
	 * The note the indexing pass is reading or embedding now, and whether it was deleted, renamed or
	 * moved out of the indexed folders since the pass took it up (`remove` and `rename` say so).
	 * The pass then throws its result away: written under the old path it would be a note that no
	 * longer exists, found by every search until the next start.
	 */
	private inHand: string | null = null;
	private inHandGone = false;
	/** The indexing pass under way, or the last one. */
	private running: Promise<void> = Promise.resolve();
	private building = false;
	private lastError: string | undefined;
	/** Why the index could not be saved the last time; gone with the next save that works. */
	private saveError: string | undefined;
	private saveTimer: number | null = null;
	private abort: AbortController | null = null;
	private dirty = false;
	private dirtyShards = new Set<number>();
	/**
	 * What is on the disk is another index than this one: that of another model, or the one a rebuild
	 * is to replace. Hours of work are in it, and it stays until this one has a passage: the server may
	 * embed none, or Obsidian may be closed before. A note without text (empty, only properties) is in the
	 * index without a passage and without the server, and proves nothing.
	 */
	private replacing = false;
	/** The parts of that other index which may hold notes that are excluded or gone since (`siftKept`). */
	private sift = new Set<number>();
	/** The parts of a first save with another model are being written over it: the disk has neither index whole until that is done. */
	private halfSaved = false;
	/** How often the index was begun again: a save under way sees by it that what it writes is of the one before. */
	private begun = 0;
	/** The question whether the server embeds at all, asked before the index is emptied (`beginAgain`), one after another. */
	private beginning: Promise<unknown> = Promise.resolve();
	private asking: AbortController | null = null;
	/** Settles with the last `syncAll` that was called, for `idle`. */
	private syncing: Promise<unknown> = Promise.resolve();
	/** How often the work was cancelled. */
	private stops = 0;
	/** The words of the notes the index has not got as they are now (`unread`). It reads one only when a search needs it, and once. */
	private aside: WordIndex;
	/** The notes that could not be read are being tried once more (`tryHeld`). */
	private trying = false;
	/**
	 * What is saved has been read (or there is nothing saved, or it is broken). It is read when the
	 * index is first needed, not at every start: it can be hundreds of megabytes. Until then nothing
	 * is embedded and nothing is written, or the vault would be embedded again and the first notes of
	 * that written over a good index.
	 */
	private loaded = false;
	private loading: Promise<void> | null = null;
	/** A comparison with the vault was asked for when the file could not be read: it is made as soon as it can. */
	private compareLater = false;
	private lastFlush = Date.now();
	/** Model, dimensions and shard count of the manifest on disk, so an unchanged one is not written again. */
	private manifestKey = "";
	/** The flush in progress: flushes run one after another, never side by side. */
	private flushing: Promise<void> = Promise.resolve();
	/**
	 * Word index over the same chunks; needs no model. Built on the first search, not at start-up
	 * (at 50,000 notes it takes seconds and a hundred megabytes that a session without a question
	 * never needs), and kept in step with `files` from then on.
	 */
	private lex = new LexicalIndex();
	private lexBuilt = false;
	private lexBuilding: Promise<void> | null = null;
	/** Notes that changed while the word index was being built; brought up to date when it is done. */
	private lexStale = new Set<string>();

	constructor(
		private client: OllamaClient,
		private vault: VaultAccess,
		private store: IndexStore,
		private opts: IndexOptions,
	) {
		this.model = opts.getModel();
		// (A note that could not be read is tried again with each comparison, by `drain`, and by `tryHeld`. No search waits for that.)
		this.aside = new WordIndex(vault, { shouldIndex: (path) => this.unread.has(path) && opts.shouldIndex(path), now: opts.now, retryMs: Infinity, patienceMs: PATIENCE_MS });
	}

	private get sharded(): boolean {
		return !!(this.store.loadShard && this.store.saveShard && this.store.saveManifest);
	}

	private setFile(path: string, file: MemFile | null): void {
		const old = this.files.get(path);
		if (old) this.totalChunks -= old.chunks.length;
		if (file) {
			this.files.set(path, file);
			this.totalChunks += file.chunks.length;
			if (file.chunks.length > 0) this.replacing = false;
		} else this.files.delete(path);
		this.refused.delete(path);
		this.lexUpdate(path);
		this.dirty = true;
		this.dirtyShards.add(shardOf(path));
	}

	/** Brings the word index's entry for one note in line with `files` (once the index exists). */
	private lexUpdate(path: string): void {
		if (this.lexBuilding) this.lexStale.add(path);
		if (!this.lexBuilt) return;
		const file = this.files.get(path);
		if (file) this.lex.setFile(path, file.chunks.map((c) => ({ heading: c.crumb, text: c.text })), noteTitle(path), file.rest);
		else this.lex.remove(path);
	}

	/** Builds the word index from what is in memory, in slices, so a large vault does not freeze the window. */
	private ensureLex(): Promise<void> {
		if (this.lexBuilt) return Promise.resolve();
		this.lexBuilding ??= (async () => {
			// Not before `lexBuilding` is set: a small vault is done without a pause, and the promise
			// stored after it was over would stay there, so that no rebuild ever built the words again.
			await Promise.resolve();
			this.lex.clear();
			this.lexStale.clear();
			const breathe = breather();
			for (const [path, file] of Array.from(this.files)) {
				this.lex.setFile(path, file.chunks.map((c) => ({ heading: c.crumb, text: c.text })), noteTitle(path), file.rest);
				await breathe();
			}
			this.lexBuilt = true;
			this.lexBuilding = null;
			// Notes that were edited, added or removed meanwhile.
			for (const path of this.lexStale) this.lexUpdate(path);
			this.lexStale.clear();
		})();
		return this.lexBuilding;
	}

	private clear(): void {
		// What is being embedded right now is for the index that is thrown away, perhaps by another model.
		if (this.inHand !== null) this.inHandGone = true;
		// A word index that is being built goes on with the notes there were: they are looked at again after it.
		if (this.lexBuilding) for (const path of this.files.keys()) this.lexStale.add(path);
		else this.lexStale.clear();
		this.files.clear();
		this.refused.clear();
		this.lex.clear();
		this.lexBuilt = false;
		this.totalChunks = 0;
		this.dims = 0;
		this.model = this.opts.getModel();
		this.dirty = true;
		this.replacing = !this.halfSaved;
		this.begun++;
		this.short = true;
		for (let i = 0; i < SHARDS; i++) this.dirtyShards.add(i);
		this.siftAll();
	}

	private siftAll(): void {
		for (let i = 0; i < SHARDS; i++) this.sift.add(i);
	}

	/**
	 * Empties the index, for a rebuild or for another embedding model. After that every note is embedded
	 * anew, which takes hours without a graphics card, so the server is asked for the vector of one word
	 * first. When it gives none (it is not running, or has not got the model), the index stays as it is.
	 * False: there is nothing to go on with.
	 */
	private async beginAgain(force: boolean, stops: number): Promise<boolean> {
		let answered: string | null = null;
		for (;;) {
			// Cancelled or switched off while the server was asked.
			if (this.stops !== stops || !this.opts.isEnabled()) return false;
			// Begun by another call, or the earlier model was set again.
			if (!force && !this.outdated) return true;
			const model = this.opts.getModel();
			if (this.totalChunks === 0 || answered === model) {
				this.clear();
				return true;
			}
			const asking = (this.asking = new AbortController());
			try {
				await this.client.embed(model, [PLAIN], asking.signal);
				answered = model;
			} catch (err) {
				if (asking.signal.aborted || model !== this.opts.getModel()) continue;
				this.lastError = (err as Error).message;
				// It is kept, but not what it has of folders that were excluded since.
				for (const path of [...this.files.keys(), ...this.refused.keys()]) if (!this.opts.shouldIndex(path)) this.remove(path);
				this.emit();
				return false;
			}
		}
	}

	/** Back to where nothing saved was read yet, for an index without a single passage: the model that is set again may be the one the saved index was made with. */
	private forget(): void {
		if (this.inHand !== null) this.inHandGone = true;
		for (const path of Array.from(this.files.keys())) this.setFile(path, null);
		this.queue.clear();
		this.unread.clear();
		this.refused.clear();
		this.dims = 0;
		this.compared = false;
		this.dirty = false;
		this.dirtyShards.clear();
		this.loaded = false;
	}

	/**
	 * How many notes are waiting to be read with no entry in the index at all (an edited note has its
	 * earlier text there and is not one). Those that were tried and refused do not count while they
	 * are few (`lacksTooMany`). Counted no further than one past `enough`.
	 */
	private missingCount(enough = Infinity): number {
		const few = !this.lacksTooMany;
		let missing = 0;
		for (const path of this.unread.keys()) {
			if (!this.files.has(path) && !(few && this.refused.has(path)) && ++missing > enough) break;
		}
		return missing;
	}

	/** Whether more notes were refused than the index can do without and still stand for the vault. Those it has an earlier text of do not count. */
	get lacksTooMany(): boolean {
		let refused = 0;
		for (const path of this.refused.keys()) if (!this.files.has(path)) refused++;
		return refused > this.files.size / WHOLE_SHARE;
	}

	/** The note was tried and is not to be had: the others go on without it. */
	private leaveOut(path: string, version: { mtime: number; size?: number } | undefined, message: string, mark: number | undefined, unreadable?: true): void {
		// Deleted, renamed or excluded while it was tried: nobody's to name.
		if (this.inHandGone || !this.opts.shouldIndex(path)) return;
		// Asked for twice, and held by another program only the second time: the index has it as it is.
		const has = this.files.get(path);
		if (has && version && has.title === undefined && sameVersion(has, version.mtime, version.size)) {
			if (this.unread.get(path) === mark && !this.queue.has(path)) this.unread.delete(path);
			return;
		}
		const before = this.refused.get(path);
		const now = { mtime: version?.mtime ?? 0, size: version?.size, reason: shortReason(message), unreadable };
		this.refused.set(path, now);
		// A note with an earlier text in the index is saved with that, and is tried again for its time.
		if (this.files.has(path) || (before && before.reason === now.reason && before.unreadable === unreadable && sameVersion(before, now.mtime, now.size))) return;
		this.dirtyShards.add(shardOf(path));
		// Before the first note is embedded there is nothing to save, and the index of another model may still be on the disk.
		if (this.files.size === 0) return;
		this.dirty = true;
		this.scheduleSave();
	}

	private adopt(files: Record<string, StoredFile>): void {
		for (const [path, f] of Object.entries(files)) {
			// Renamed to this name while the index was being read: that is the newer one.
			if (this.files.has(path)) continue;
			if (typeof f.leftOut === "string") {
				this.refused.set(path, { mtime: f.mtime, ...(typeof f.size === "number" ? { size: f.size } : {}), reason: f.leftOut, ...(f.unreadable ? { unreadable: true } : {}) });
				if (f.unreadable && typeof f.size === "number") this.aside.cannotRead({ path, mtime: f.mtime, size: f.size });
				continue;
			}
			const chunks = f.chunks.map((c) => ({ heading: c.heading, crumb: c.crumb ?? c.heading, text: c.text, vec: normalize(decodeVec(c.vec)) }));
			// An older embed format stays searchable as it is, and is chunked again on the next sync. So
			// is an entry without the words outside its chunks: until that sync has read the note, it is
			// out of date like any other and `absentWords` reads it (or says nothing).
			this.files.set(path, { mtime: (f.fmt ?? 1) === EMBED_FORMAT && f.rest !== undefined ? f.mtime : STALE_MTIME, ...(typeof f.size === "number" ? { size: f.size } : {}), ...(typeof f.title === "string" ? { title: f.title } : {}), chunks, rest: f.rest ?? "" });
			this.totalChunks += chunks.length;
			this.lexUpdate(path);
		}
	}

	/** Reads what is saved, once. `syncAll` does it by itself when it has not been done. */
	load(): Promise<void> {
		if (this.loaded) return Promise.resolve();
		this.loading ??= this.readSaved().finally(() => (this.loading = null));
		return this.loading;
	}

	private async readSaved(): Promise<void> {
		let loaded: IndexData | IndexManifest | null = null;
		// (Read once more, it may just be written.)
		await this.flushing;
		try {
			loaded = await this.store.load();
		} catch (err) {
			this.lastError = `Could not load index: ${(err as Error).message}`;
			// Text that is no JSON is no index, and is made anew. A file that is only held by another
			// program (a sync, a virus scanner) is left as it is, and read again the next time.
			if (!(err instanceof SyntaxError)) return this.emit();
		}
		// The model set now, which may be another one than when the plugin was started. An index of
		// yet another model is not taken over below, and stays on the disk until a note is embedded.
		this.model = this.opts.getModel();
		try {
			if (typeof loaded?.model === "string" && sameModel(loaded.model, this.model)) {
				this.files.clear();
				this.refused.clear();
				this.totalChunks = 0;
				this.replacing = false;
				this.model = loaded.model;
				this.dims = loaded.dims;
				if (loaded.version === 2) {
					if (!this.store.loadShard) throw new Error("the index is stored in shards this build cannot read");
					for (let i = 0; i < loaded.shards; i++) {
						try {
							const shard = await this.store.loadShard(i);
							if (shard) this.adopt(shard);
						} catch (err) {
							// One unreadable shard (a write cut short by a crash) costs only its own notes:
							// syncAll embeds them again, and the next save replaces the bad file.
							this.lastError = `Could not load index: part ${i} is unreadable (${(err as Error).message})`;
							this.dirty = true;
							if (i < SHARDS) this.dirtyShards.add(i);
						}
					}
					// Another shard count (a future build's): rewrite everything in this build's layout.
					if (loaded.shards !== SHARDS) {
						this.dirty = true;
						for (let i = 0; i < SHARDS; i++) this.dirtyShards.add(i);
					} else this.manifestKey = `${loaded.model}|${loaded.dims}|${SHARDS}`;
				} else if (loaded.version === 1) {
					this.adopt(loaded.files);
					// An index from before 0.8.0 (one file): move it into shards on the next save.
					if (this.sharded) {
						this.dirty = true;
						for (let i = 0; i < SHARDS; i++) this.dirtyShards.add(i);
						this.scheduleSave();
					}
				}
			} else if (loaded) {
				// A stored index for another model: it survives until a note is embedded. Its shard files must
				// not outlive the first save of the new one, or their old vectors are loaded as current next time.
				this.replacing = true;
				if (this.sharded) for (let i = 0; i < SHARDS; i++) this.dirtyShards.add(i);
				// Which notes were excluded or deleted since it was saved, nobody has noted.
				this.siftAll();
			}
		} catch (err) {
			this.lastError = `Could not load index: ${(err as Error).message}`;
		}
		this.loaded = true;
		// Nothing was saved: there is nothing new to tell.
		if (loaded || this.lastError) this.emit();
	}

	status(): IndexStatus {
		const leftOut = Array.from(this.refused, ([path, { reason }]) => ({ path, reason })).filter((n) => this.opts.shouldIndex(n.path));
		return {
			enabled: this.opts.isEnabled(),
			building: this.building || this.processing,
			indexedFiles: this.files.size,
			totalChunks: this.totalChunks,
			pending: this.queue.size,
			lastError: this.lastError ?? this.saveError,
			...(leftOut.length ? { leftOut } : {}),
		};
	}

	/** Whether there is something to search by meaning. Not while another embedding model is set than the index was made with: vectors of two models say nothing about each other. */
	get ready(): boolean {
		return this.opts.isEnabled() && this.files.size > 0 && !this.outdated;
	}

	/** Whether the index was made with another embedding model than the one set now. `syncAll` begins it again. */
	get outdated(): boolean {
		return !sameModel(this.model, this.opts.getModel());
	}

	/**
	 * Whether the index holds the vault, all but a few notes of it. `ready` is true from the first
	 * note that was embedded: while a first index, a rebuild or a change of embedding model is under
	 * way, most of the vault is not in the index yet, and a search of it is a search of that part
	 * which says nothing of the rest. A search that has to cover the vault (`/find`, the search
	 * before the first reply) asks here and goes by the words of the whole vault until this is true.
	 * A note counts as missing when it is waiting to be read and the index has no entry for it; one
	 * that was edited since is in the index with its earlier text and does not count.
	 *
	 * Never true before the index has been compared with the vault (just loaded, or the excluded
	 * folders were edited: what it lacks is unknown then), and never during a build, a rebuild or a
	 * change of model until its last note is embedded (`short`, and any pass that follows a
	 * comparison): the one-in-`WHOLE_SHARE` allowance is only for notes created since in an index
	 * that was complete. Notes that were tried and could not be read or embedded have the same
	 * allowance at any time: waiting for them would be waiting for good.
	 */
	get whole(): boolean {
		if (!this.ready || !this.compared || this.short) return false;
		const allowed = this.building ? 0 : this.files.size / WHOLE_SHARE;
		return this.missingCount(allowed) <= allowed;
	}

	/** The indexed text of a note (its chunks joined), when its index entry is current; for keyword search without a disk read. `size` is the note's size as the vault lists it now. */
	textFor(path: string, mtime: number, size?: number): string | undefined {
		const f = this.files.get(path);
		if (!f || !sameVersion(f, mtime, size) || !this.opts.shouldIndex(path)) return undefined;
		return f.chunks.map((c) => (c.heading ? `${c.heading}\n${c.text}` : c.text)).join("\n");
	}

	/**
	 * Queue every note that is missing from the index or whose modification time or size differs
	 * from what the index read. Both come with the vault's list of notes, so no file is opened. A
	 * note changed without either moving (same length, time restored) cannot be seen this way; only
	 * a rebuild reads it again. A rebuild, and another embedding model, begin the index again, once the
	 * server has shown that it embeds (`beginAgain`).
	 */
	syncAll(force = false): Promise<void> {
		const pass = this.sync(force);
		this.syncing = Promise.allSettled([this.syncing, pass]);
		return pass;
	}

	private async sync(force: boolean): Promise<void> {
		if (!this.opts.isEnabled()) return;
		const stops = this.stops;
		// Nothing was embedded with the model that was set until now, so what is saved is still what it was before that one.
		const saved = () => !force && !this.halfSaved && this.totalChunks === 0 && this.outdated;
		while (!this.loaded || saved()) {
			if (this.loaded) this.forget();
			await this.load();
			// Switched off while it was read.
			if (!this.opts.isEnabled()) return;
			// (Another call may have begun to read it once more.)
			if (this.loaded || this.loading) continue;
			// A rebuild needs nothing of what could not be read.
			this.compareLater = !force;
			if (this.compareLater) return;
			this.loaded = true;
		}
		this.compareLater = false;
		if (force || this.outdated) {
			const begins = this.beginning.then(() => this.beginAgain(force, stops));
			this.beginning = begins.catch(() => undefined);
			if (!(await begins)) return;
		}
		const live = new Set<string>();
		let sized = false;
		for (const note of this.vault.listNotes()) {
			if (!this.opts.shouldIndex(note.path)) continue;
			live.add(note.path);
			const stored = this.files.get(note.path);
			// Another version than the one that was refused: nothing is known against it.
			const refused = this.refused.get(note.path);
			if (refused && !sameVersion(refused, note.mtime, note.size)) {
				this.refused.delete(note.path);
				// (Excluded before it is tried again, its name would stay on the disk.)
				this.dirty = true;
				this.dirtyShards.add(shardOf(note.path));
			}
			if (!stored || !sameVersion(stored, note.mtime, note.size) || stored.title !== undefined) {
				this.queue.add(note.path);
				if (!this.unread.has(note.path)) this.unread.set(note.path, ++this.unreadSeq);
			} else if (stored.size === undefined) {
				// An entry saved before sizes were kept, current by its time: it takes the size the vault
				// reports now, without a read, so a later change that keeps the time is seen.
				stored.size = note.size;
				this.dirty = true;
				this.dirtyShards.add(shardOf(note.path));
				sized = true;
			}
		}
		if (sized) this.scheduleSave();
		for (const path of [...this.files.keys(), ...this.refused.keys()]) {
			if (!live.has(path)) this.remove(path);
		}
		// So is the note being embedded right now, which may have no entry yet.
		if (this.inHand !== null && !live.has(this.inHand)) this.inHandGone = true;
		// A note marked unread that is gone, or no longer indexed (its folder was excluded), is nobody's to read.
		for (const path of Array.from(this.unread.keys())) {
			if (!live.has(path)) this.unread.delete(path);
		}
		this.compared = true;
		this.building = this.queue.size > 0;
		const missing = this.missingCount();
		if (missing === 0) this.short = false;
		else if (this.files.size === 0 || missing > this.files.size / WHOLE_SHARE) this.short = true;
		this.emit();
		await this.process();
		// (A pass that read something has saved, and with that gone through it, already.)
		if (this.replacing && this.sift.size > 0) this.scheduleSave();
	}

	/** Cancel in-flight embedding work. Queued files are kept for the next sync. */
	cancel(): void {
		this.stops++;
		this.asking?.abort();
		this.abort?.abort();
		// It may have been switched off, and with nothing under way nobody else would say so.
		this.emit();
	}

	/**
	 * A note was created or changed just now. Called at once from the vault's events, while
	 * `enqueue` follows after the typing pause: from this moment the index's text of the note is
	 * known to be out of date, so nothing is claimed about the vault's words without reading it.
	 */
	touch(path: string): void {
		if (!this.opts.shouldIndex(path)) return;
		// Switched off, the index does not follow the vault; the next sync finds what changed.
		if (!this.opts.isEnabled()) this.compared = false;
		else this.unread.set(path, ++this.unreadSeq);
	}

	/**
	 * Which notes are indexed has changed (the excluded folders were edited): a folder that was
	 * left out may now be in view with notes the index never read, and no event says which. Until
	 * the next `syncAll` compares the two, nothing is claimed about the vault's words.
	 */
	scopeChanged(): void {
		this.compared = false;
		this.siftAll();
	}

	/**
	 * Asks, once per note and search, whether a note in the index is still one to index. A folder
	 * added to the excluded folders keeps its entries until the next `syncAll` removes them (a
	 * setting typed letter by letter must not throw away and re-embed a folder at every key), and a
	 * stored index is loaded before it is compared with the settings. Until then the entries are
	 * there and must not be seen: every search and every list of the index's notes asks here, so
	 * nothing of an excluded note reaches the model from the moment the setting says so. Asked of
	 * the ranked candidates in order, not of every note, so it costs nothing at 50,000 notes.
	 */
	private inView(): (path: string) => boolean {
		const known = new Map<string, boolean>();
		return (path) => {
			let v = known.get(path);
			if (v === undefined) known.set(path, (v = this.opts.shouldIndex(path)));
			return v;
		};
	}

	/** The first `n` of a ranked list whose notes are in view. */
	private firstInView<T extends { path: string }>(ranked: T[], n: number, inView: (path: string) => boolean): T[] {
		const out: T[] = [];
		for (const r of ranked) {
			if (out.length >= n) break;
			if (inView(r.path)) out.push(r);
		}
		return out;
	}

	enqueue(path: string): void {
		if (!this.opts.shouldIndex(path)) return;
		if (!this.opts.isEnabled()) {
			this.compared = false;
			return;
		}
		this.queue.add(path);
		if (!this.unread.has(path)) this.unread.set(path, ++this.unreadSeq);
		void this.process();
	}

	remove(path: string): void {
		if (path === this.inHand) this.inHandGone = true;
		if (this.files.has(path) || this.refused.has(path)) {
			this.setFile(path, null);
			this.scheduleSave();
		}
		if (this.replacing) {
			this.sift.add(shardOf(path));
			this.scheduleSave();
		}
		this.queue.delete(path);
		this.unread.delete(path);
		this.emit();
	}

	rename(oldPath: string, newPath: string): void {
		const entry = this.files.get(oldPath);
		// Not read yet under its old name (just created, edited since, or moved in from a folder that is not indexed): not read under the new one either.
		const unread = !entry || this.unread.has(oldPath);
		this.remove(oldPath);
		if (this.opts.shouldIndex(newPath)) {
			if (entry) {
				// The name is part of what was embedded: with a new one the note is embedded again, or it
				// would be found by its old name for good. Until then its old vectors serve.
				const { title: earlier, ...rest } = entry;
				const title = earlier ?? noteTitle(oldPath);
				const renamed = title !== noteTitle(newPath);
				this.setFile(newPath, renamed ? { ...rest, title } : rest);
				this.scheduleSave();
				if (renamed && !unread && this.opts.isEnabled()) {
					this.queue.add(newPath);
					void this.process();
				}
			}
			if (unread) {
				this.unread.set(newPath, ++this.unreadSeq);
				// Read now: no later event names the new path (the pause after an edit ends with the old
				// name, which is gone by then), so it would stay unread until the next start.
				if (this.opts.isEnabled()) {
					this.queue.add(newPath);
					void this.process();
				} else this.compared = false;
			}
		}
		this.emit();
	}

	private async queryVector(query: string, signal?: AbortSignal): Promise<Float32Array> {
		const model = this.opts.getModel();
		const [qv] = await this.client.embed(model, [embedInput(model, query, "query")], signal);
		return normalize(new Float32Array(qv));
	}

	async search(query: string, limit: number, signal?: AbortSignal): Promise<SearchHit[]> {
		if (!this.ready) return [];
		const q = await this.queryVector(query, signal);
		// Only the best chunk per note, and only numbers until the top `limit` are known: at 50,000
		// notes, building a hit object with a snippet for every note was most of the query time.
		const best: { path: string; score: number; idx: number }[] = [];
		for (const [path, file] of this.files) {
			let top = -2;
			let idx = -1;
			for (let i = 0; i < file.chunks.length; i++) {
				const s = dot(q, file.chunks[i].vec);
				if (s > top) {
					top = s;
					idx = i;
				}
			}
			if (idx >= 0) best.push({ path, score: top, idx });
		}
		best.sort((a, b) => b.score - a.score);
		const terms = queryTerms(query);
		return this.firstInView(best, limit, this.inView()).map((b) => {
			const chunk = this.files.get(b.path)!.chunks[b.idx];
			return { path: b.path, score: b.score, heading: chunk.crumb || undefined, snippet: snippetNear(chunk.text, terms) };
		});
	}

	/**
	 * Chunk-level search: the best-matching sections across the vault, verbatim, at most
	 * `perNote` from any one note so a single long note cannot crowd out the others. Two scores
	 * are combined: by meaning (embeddings) and by words (BM25 over the same chunks), because an
	 * embedding blurs exactly what notes are full of: names, identifiers, numbers, a rare term.
	 * A question that names a day ("September 10", "yesterday") also keeps places for the
	 * sections and notes dated that day, which neither score finds from the words alone.
	 */
	async searchPassages(query: string, limit: number, perNote = 3, signal?: AbortSignal, opts: PassageSearchOptions = {}): Promise<Passage[]> {
		if (!this.ready) return [];
		await this.tryHeld();
		const q = await this.queryVector(query, signal);
		const pool = Math.max(limit * 4, 24);
		type Cand = { path: string; idx: number; dense: number; lex: number; words?: { matched: number; terms: number }; dated: boolean; score: number };
		const key = (h: { path: string; idx: number }) => `${h.path}\n${h.idx}`;
		const dense: Cand[] = [];
		for (const [path, file] of this.files) {
			const mine: Cand[] = [];
			for (let i = 0; i < file.chunks.length; i++) mine.push({ path, idx: i, dense: dot(q, file.chunks[i].vec), lex: 0, dated: false, score: 0 });
			if (mine.length > perNote) mine.sort((x, y) => y.dense - x.dense);
			for (let i = 0; i < Math.min(perNote, mine.length); i++) dense.push(mine[i]);
		}
		dense.sort((x, y) => y.dense - x.dense);
		// A note that is still in the index and no longer to be indexed is left out of the ranking itself, so the notes in view fill the result.
		const indexed = this.inView();
		const only = opts.only;
		const inView = only ? (path: string) => indexed(path) && only(path) : indexed;
		let ranked: Cand[];
		let byWords: LexHit[] = [];
		if (opts.lexical === false) ranked = this.firstInView(dense, limit, inView);
		else {
			await this.ensureLex();
			// "September 10" is `2026-09-10` in a file name or a heading: search the day as notes write it.
			const dates = opts.dates === false ? [] : dateTerms(query, this.opts.now?.() ?? new Date());
			const lexical = this.lex.search(query, pool, (path, idx) => this.files.get(path)?.chunks[idx]?.text, dates, (path) => !inView(path));
			byWords = lexical;
			const densePool = this.firstInView(dense, pool, inView);
			const cands = new Map<string, Cand>();
			for (const d of densePool) cands.set(key(d), d);
			for (const h of lexical) {
				let c = cands.get(key(h));
				if (!c) {
					const vec = this.files.get(h.path)?.chunks[h.idx]?.vec;
					if (!vec) continue;
					cands.set(key(h), (c = { path: h.path, idx: h.idx, dense: dot(q, vec), lex: 0, dated: false, score: 0 }));
				}
				c.lex = h.score;
				c.words = { matched: h.matched, terms: h.terms };
			}
			const all = Array.from(cands.values());
			if ((opts.fusion ?? "blend") === "rrf") {
				const fused = fuseKeyed(
					[densePool.map((h) => ({ key: key(h), item: h })), lexical.map((h) => ({ key: key(h), item: cands.get(key(h)) as Cand })).filter((e) => e.item)],
					all.length,
					60,
					[1, opts.lexWeight ?? 1],
				);
				for (const f of fused) f.item.score = f.fused;
			} else {
				// Both scores brought to 0..1 over the candidates, then mixed: unlike rank fusion this keeps
				// "far ahead of the rest", so one passage with the exact rare term is not outvoted by
				// passages that are merely middling on both.
				let dMin = Infinity;
				let dMax = -Infinity;
				let lMax = 0;
				for (const c of all) {
					dMin = Math.min(dMin, c.dense);
					dMax = Math.max(dMax, c.dense);
					lMax = Math.max(lMax, c.lex);
				}
				const w = opts.lexWeight ?? 0.3;
				// A passage with every word of the question is rare for a sentence and decisive for a name or an identifier.
				const cover = opts.coverBonus ?? 0.45;
				for (const c of all) {
					c.score = (1 - w) * (dMax > dMin ? (c.dense - dMin) / (dMax - dMin) : 1) + w * (lMax > 0 ? c.lex / lMax : 0);
					if (c.words && c.words.matched === c.words.terms) c.score += cover;
				}
			}
			all.sort((x, y) => y.score - x.score);
			if (dates.length) {
				for (const c of all) {
					const where = `${c.path}\n${this.files.get(c.path)?.chunks[c.idx]?.crumb ?? ""}`;
					c.dated = dates.some((d) => where.includes(d));
				}
			}
			// Most places go to passages dated the day the question names; the rest are the best of
			// everything, with the per-note limit over both. Dated passages are ranked by their words,
			// not by meaning: the note named after the day comes first, then sections headed by it,
			// and among those the one whose heading or text has the question's other words ("What
			// did I get done on the 21st?" is the "Done" section, which by meaning lost to a to-do
			// list for the next day).
			const taken = new Map<string, number>();
			const picked: Cand[] = [];
			const take = (c: Cand): boolean => {
				const n = taken.get(c.path) ?? 0;
				if (picked.includes(c) || n >= perNote) return false;
				taken.set(c.path, n + 1);
				picked.push(c);
				return true;
			};
			if (dates.length) {
				let reserved = Math.max(Math.ceil(limit / 2), limit - 2);
				for (const c of all.filter((x) => x.dated).sort((x, y) => y.lex - x.lex || y.score - x.score)) {
					if (reserved <= 0) break;
					if (take(c)) reserved--;
				}
			}
			for (const c of all) {
				if (picked.length >= limit) break;
				take(c);
			}
			ranked = picked;
		}
		/** Those that match well: close to the question, as far as that is known of the embedding model, or of a day it names. */
		const good = new Set<Passage>();
		const close = weakMatchThreshold(this.model) ?? -Infinity;
		const found = ranked.flatMap((r): Passage[] => {
			const chunk = this.files.get(r.path)?.chunks[r.idx];
			if (!chunk) return [];
			const p: Passage = { path: r.path, heading: chunk.heading, crumb: chunk.crumb, text: chunk.text, score: r.dense, words: r.words };
			if (r.dated || r.dense >= close) good.add(p);
			return [p];
		});
		return opts.lexical === false ? found : amongMeaning(found, await this.vouchedFor(query, limit, perNote, byWords, only), limit, (p) => good.has(p));
	}

	/**
	 * Passages of the notes the index has nothing of (the server refused them, or they were written
	 * just now), for a search by meaning, which cannot rank them. By their words then, and only where
	 * these speak for the passage. `sure`: it has all of the question, or more of its words than any passage the
	 * index has (`byWords`); one word more than none is a coincidence. `perhaps`: it has a word of it that no note in
	 * the index has, or more of its words only when those of a date count, whose numbers count only beside its month.
	 */
	private async vouchedFor(query: string, limit: number, perNote: number, byWords: LexHit[], only?: (path: string) => boolean): Promise<Vouched> {
		const none: Vouched = { sure: [], perhaps: [] };
		if (!this.fewUnread || meaningfulTerms(query).length === 0) return none;
		if (!Array.from(this.unread.keys()).some((path) => !this.files.has(path))) return none;
		const found = await this.aside.search(query, limit, perNote, { only: (path) => !this.files.has(path) && (!only || only(path)), beside: this.lex });
		if (found.length === 0) return none;
		/** The same without the days it names: a 23 is no "September 23", and a note with one is not about that day. */
		const dayless = withoutDays(query, this.opts.now?.() ?? new Date());
		const lacking = this.lex.lacking(dayless);
		/** Those of these words that a passage has, by the same test as the notes. */
		const which = (words: string[], path: string, p: { crumb?: string; text: string }) => {
			const lex = new LexicalIndex();
			lex.setFile(path, [{ heading: p.crumb ?? "", text: p.text }], noteTitle(path));
			return words.filter((w) => lex.hasWord(w)).length;
		};
		/** Whether a passage has more of these words than any that the index found, and at least two. */
		const moreOf = (words: string[]) => {
			let most = 1;
			for (const h of byWords) {
				const chunk = this.files.get(h.path)?.chunks[h.idx];
				if (chunk) most = Math.max(most, which(words, h.path, chunk));
			}
			return (p: Passage) => which(words, p.path, p) > most;
		};
		const telling = tellingTerms(query);
		const besides = tellingTerms(dayless);
		const months = telling.filter((w) => !besides.includes(w) && !NUMBER_IN_DATE.test(w));
		const more = moreOf(telling);
		const moreBesides = moreOf(besides);
		const sure = found.filter((p) => p.words?.matched === p.words?.terms || (more(p) && moreBesides(p)));
		return { sure, perhaps: found.filter((p) => !sure.includes(p) && (which(lacking, p.path, p) > 0 || (more(p) && which(months, p.path, p) > 0))) };
	}

	/** Whether the notes the index has not got as they are now are read quickly. Those that are left out do not count: they are few (`whole`), and one is read once, or known not to be readable. */
	private get fewUnread(): boolean {
		return this.unread.size - this.refused.size <= UNREAD_CHECK_NOTES;
	}

	/**
	 * Passage search by words alone over the sections this index holds: no embedding is asked for
	 * (see `wordPassages`). For when the embedding model does not answer, or must not be asked
	 * because the chat model is at work. The same notes are in view as for `searchPassages`.
	 * Notes it has not got as they are now are read and searched too: always while they are few, and
	 * however many they are before it is said that no note has the words. They stand where their words
	 * put them, the rarest first.
	 */
	async searchWords(query: string, limit: number, perNote = 3, opts: Pick<PassageSearchOptions, "only"> = {}): Promise<Passage[]> {
		if (!this.ready) return [];
		await this.tryHeld();
		await this.ensureLex();
		const indexed = this.inView();
		const only = opts.only;
		const found = wordPassages(this.lex, query, limit, perNote, (path, idx) => this.files.get(path)?.chunks[idx], {
			skip: (path) => !indexed(path) || (only !== undefined && !only(path)),
			now: this.opts.now?.(),
		});
		if (this.unread.size === 0) {
			// What was read for them is not needed any more.
			if (this.aside.size > 0) this.aside.clear();
			return found;
		}
		if (found.length > 0 && !this.fewUnread) return found;
		const unread = await this.aside.search(query, limit, perNote, { only, beside: this.lex });
		if (unread.length === 0) return found;
		return amongWords(found, unread, limit, worthOf([...found, ...unread], query, [this.lex, this.aside.lex], this.opts.now?.()));
	}

	/**
	 * Note-level search: the notes whose best passage answers best, ranked exactly as
	 * `searchPassages` ranks passages (meaning and words together, days named in words), each with
	 * the heading path of that passage and the part of it nearest the question's words.
	 */
	async searchNotes(query: string, limit: number, signal?: AbortSignal, opts: PassageSearchOptions = {}): Promise<SearchHit[]> {
		const terms = queryTerms(query);
		return (await this.searchPassages(query, limit, 1, signal, opts)).map((p) => ({ path: p.path, score: p.score, heading: (p.crumb ?? p.heading) || undefined, snippet: snippetNear(p.text, terms) }));
	}

	/** Whether this version of a note could not be read the last time: the index tries it again with the next comparison (or `tryHeld`), and nobody else has to wait for it. */
	couldNotRead(note: Version): boolean {
		return this.opts.isEnabled() && !this.outdated && this.aside.knownUnreadable(note);
	}

	/** Somebody could read this note, which the index could not: no search leaves it out any more, and it is indexed. */
	readAgain(path: string): void {
		this.aside.tryAgain(path);
		this.enqueue(path);
	}

	/**
	 * A sync lets go of a note, a cloud is there again, and nobody says so. Some minutes after a note could not be read
	 * (`HELD_MS`), a search begins with this, and it is tried once more. One after another, or a cloud would be
	 * asked for all of them at once; the search goes on after a moment, and those after it do not wait at all.
	 */
	async tryHeld(): Promise<void> {
		if (this.trying || !this.opts.isEnabled() || this.outdated) return;
		const held = this.aside.heldFor(HELD_MS);
		if (held.length === 0) return;
		this.trying = true;
		const all = this.tryEach(held).finally(() => (this.trying = false));
		let timer = 0;
		await Promise.race([all, new Promise<void>((resolve) => (timer = window.setTimeout(resolve, PATIENCE_MS)))]);
		window.clearTimeout(timer);
	}

	private async tryEach(held: Version[]): Promise<void> {
		for (const note of held) {
			// (Switched off meanwhile, or Obsidian is being closed.)
			if (!this.opts.isEnabled()) return;
			const there = this.opts.shouldIndex(note.path) && this.vault.exists(note.path);
			try {
				if (there) await this.vault.read(note.path);
				this.aside.tryAgain(note.path);
				if (there) window.setTimeout(() => this.enqueue(note.path), AFTER_SEARCH_MS);
			} catch {
				this.aside.cannotRead(note);
			}
		}
	}

	/** How many notes the index has not read in their current version (see `absentWords`). */
	get unreadCount(): number {
		return this.unread.size;
	}

	/**
	 * The question's words that appear in no note of the vault as it is now (see
	 * `LexicalIndex.absentWords`). The word index answers for the notes it has read. A note created
	 * or edited since (the ten seconds before a change is indexed, an index still being built, an
	 * embedding server that is down) is read here and searched for the words the index lacks: in the
	 * benchmark a note made after indexing held "belts", the model was told no note did, and it
	 * answered that the vault had nothing on them. A word is called absent only when that check
	 * could be made: not before the index has been compared with the vault, and not while more is
	 * unread than is cheap to read. The cost follows the unread notes, not the vault, and is paid
	 * only for a question with a word the index lacks.
	 */
	async absentWords(query: string): Promise<string[]> {
		// Only once the word index exists (a passage search builds it): an unbuilt index would call every word absent.
		if (!this.ready || !this.lexBuilt || !this.compared) return [];
		let absent = this.lex.absentWords(query);
		if (absent.length === 0 || this.unread.size === 0) return absent;
		if (this.unread.size > UNREAD_CHECK_NOTES) return [];
		const seq = this.unreadSeq;
		let chars = 0;
		// (One that is gone without a word from the vault is not listed: there is no text to hold the word; the next sync forgets the note.)
		for (const note of this.vault.listNotes()) {
			if (!this.unread.has(note.path) || !this.vault.exists(note.path)) continue;
			const text = await this.aside.read(note);
			if (typeof text !== "string") return [];
			chars += text.length;
			if (chars > UNREAD_CHECK_CHARS) return [];
			absent = absentFrom(absent, `${noteTitle(note.path)}\n${text}`);
			if (absent.length === 0) return absent;
		}
		// A note changed while these were being read: what was checked is not the vault as it is now.
		return this.unreadSeq === seq ? absent : [];
	}

	/** One unit vector per indexed note: the normalised mean of its chunk vectors. */
	noteVectors(): Map<string, Float32Array> {
		const out = new Map<string, Float32Array>();
		for (const [path, file] of this.files) {
			if (file.chunks.length === 0 || !this.opts.shouldIndex(path)) continue;
			out.set(path, meanVector(file.chunks));
		}
		return out;
	}

	/**
	 * The notes closest in meaning to this one, closest first, each with its closest passage; null
	 * when the index has no text of the note. The score is the cosine of `noteVectors`' two vectors,
	 * worked out from the chunk vectors as they are, so nothing is allocated per note, and in slices:
	 * this runs each time another note is opened, and must not hold up the window in a large vault.
	 * A note for which `skip` says true takes no place.
	 */
	async nearNotes(path: string, limit: number, skip?: (path: string) => boolean): Promise<NearNote[] | null> {
		await this.tryHeld();
		const own = this.files.get(path);
		if (!own || own.chunks.length === 0 || !this.opts.shouldIndex(path)) return null;
		const mean = meanVector(own.chunks);
		const ranked: { path: string; score: number; chunk: MemChunk }[] = [];
		let compared = 0;
		for (const [other, file] of Array.from(this.files)) {
			if (other === path || file.chunks.length === 0) continue;
			if (++compared % NEAR_SLICE === 0) await pause();
			// Emptied or read by another model meanwhile: vectors of another kind say nothing about this note.
			if (file.chunks[0].vec.length !== mean.length) continue;
			let sum = 0;
			let most = -Infinity;
			let closest = file.chunks[0];
			for (const c of file.chunks) {
				let dot = 0;
				for (let i = 0; i < mean.length; i++) dot += mean[i] * c.vec[i];
				sum += dot;
				if (dot > most) {
					most = dot;
					closest = c;
				}
			}
			const length = (file.sumLength ??= sumLength(file.chunks));
			if (length > 0) ranked.push({ path: other, score: sum / length, chunk: closest });
		}
		ranked.sort((x, y) => y.score - x.score || x.path.localeCompare(y.path));
		const inView = this.inView();
		return this.firstInView(ranked, limit, (p) => inView(p) && !skip?.(p)).map((r) => ({ path: r.path, score: r.score, heading: r.chunk.heading, crumb: r.chunk.crumb, text: r.chunk.text }));
	}

	/** Resolves when no note is being indexed. For scripts and tests (the benchmark waits for a planted note as a user's next question waits out the pause); the plugin never waits for the index. */
	async idle(): Promise<void> {
		let last: Promise<unknown>;
		do {
			last = this.syncing;
			await last;
			await this.loading;
			while (this.processing) await this.running;
		} while (last !== this.syncing);
	}

	/** Works through the queue. While a run is under way it takes what was queued since too, so that run is what there is to wait for; one that was cancelled takes nothing more, and another follows it. */
	private process(): Promise<void> {
		if (!this.loaded) {
			return this.load().then(() => {
				if (this.loaded && this.opts.isEnabled()) return this.compareLater ? this.syncAll() : this.process();
			});
		}
		if (this.processing) return this.abort?.signal.aborted ? this.running.then(() => (this.opts.isEnabled() ? this.process() : undefined)) : this.running;
		this.running = this.drain();
		return this.running;
	}

	private async drain(): Promise<void> {
		this.processing = true;
		this.abort = new AbortController();
		const signal = this.abort.signal;
		const batchSize = this.opts.batchSize ?? 64;
		// One pass over the vault for modification times, not one per queued note: looking each note
		// up in the full list made a first index of N notes cost N² (25 minutes of nothing at 50,000).
		type Stat = { mtime: number; size: number };
		const statIn = (path: string): Stat | undefined => {
			const n = this.vault.listNotes().find((x) => x.path === path);
			return n && { mtime: n.mtime, size: n.size };
		};
		let stats: Map<string, Stat> | null = null;
		const statOf = (path: string): Stat | undefined => {
			if (this.queue.size < 8 && !stats) return statIn(path);
			stats ??= new Map(this.vault.listNotes().map((n) => [n.path, { mtime: n.mtime, size: n.size }]));
			return stats.get(path) ?? statIn(path);
		};
		let lastEmit = 0;
		const refusedFirst: string[] = [];
		try {
			while (this.queue.size > 0 && !signal.aborted) {
				// Another model was set, and nobody has begun the index again yet: its vectors do not belong in this one.
				// (Or the saved one is being read once more, for the model that is set again.)
				if (this.outdated || !this.loaded) break;
				const path = this.queue.values().next().value as string;
				this.queue.delete(path);
				// In a folder excluded since. What there is of it goes with the next sync.
				if (!this.opts.shouldIndex(path)) continue;
				if (!this.vault.exists(path)) {
					this.remove(path);
					continue;
				}
				const stat = statOf(path);
				const mark = this.unread.get(path);
				this.inHand = path;
				this.inHandGone = false;
				let content: string;
				try {
					content = await this.vault.read(path);
					this.aside.tryAgain(path);
				} catch (err) {
					// Deleted between the look and the read: one note less, not an error that ends the pass.
					if (!this.vault.exists(path)) this.remove(path);
					// There and not to be read (held by another program, or not on this disk but in a cloud): the others are.
					else {
						this.leaveOut(path, stat, (err as Error).message, mark, true);
						if (stat) this.aside.cannotRead({ path, ...stat });
					}
					continue;
				}
				// By the name that is set now: it may be written another way than the index has it, and a server may know only that one.
				const model = this.outdated ? this.model : this.opts.getModel();
				const chunks = chunkMarkdown(content);
				// A chunk whose heading and text are unchanged keeps its vector; only new or edited
				// chunks go to the embedding model. A note that grows a paragraph at a time (a lecture
				// being transcribed, a daily note being typed) otherwise had every chunk embedded again
				// on each save, which on a laptop is a GPU burst every few seconds for nothing.
				const chunkKey = (c: { crumb: string; text: string }) => `${c.crumb}\n${c.text}`;
				const known = new Map<string, Float32Array>();
				const had = this.files.get(path);
				if (had && had.title === undefined) for (const c of had.chunks) known.set(chunkKey(c), c.vec);
				const vecs: (Float32Array | undefined)[] = chunks.map((c) => known.get(chunkKey(c)));
				const missing = chunks.map((_, i) => i).filter((i) => vecs[i] === undefined);
				const inputs = missing.map((i) =>
					embedInput(model, `${noteTitle(path)}${chunks[i].crumb ? ` > ${chunks[i].crumb}` : ""}\n${chunks[i].text}`, "document"),
				);
				let vectors: number[][];
				try {
					vectors = await embedNote((texts) => this.client.embed(model, texts, signal), inputs, batchSize, () => this.inHandGone);
				} catch (err) {
					if (err instanceof RefusedNote) {
						this.leaveOut(path, stat, err.message, mark);
						if (this.totalChunks > 0 || refusedFirst.push(path) < REFUSED_FROM_THE_FIRST) continue;
						for (const p of refusedFirst) if (this.refused.delete(p)) this.queue.add(p);
						throw err;
					}
					// Nobody waits for it any more, and it may have been asked of a model that is not set now: whether the server is away the next note tells.
					if (this.inHandGone && !signal.aborted) continue;
					// The server is away: this note waits with those after it, or it alone would be missing once they are read.
					if (!signal.aborted) this.queue.add(path);
					throw err;
				}
				// Deleted, renamed or moved to an excluded folder while it was being read or embedded: what
				// was computed belongs to a path that is gone (a rename has queued the new one).
				if (this.inHandGone || !this.opts.shouldIndex(path)) continue;
				if (vectors.length && this.dims === 0) this.dims = vectors[0].length;
				vectors.forEach((v, k) => (vecs[missing[k]] = normalize(new Float32Array(v))));
				this.inHand = null;
				this.setFile(path, { mtime: stat?.mtime ?? Date.now(), ...(stat ? { size: stat.size } : {}), rest: unchunkedText(content), chunks: chunks.map((c, i) => ({ heading: c.heading, crumb: c.crumb, text: c.text, vec: vecs[i] as Float32Array })) });
				// The index now holds the text that was read, unless the note changed again meanwhile.
				if (this.unread.get(path) === mark && !this.queue.has(path)) this.unread.delete(path);
				this.lastError = undefined;
				this.scheduleSave();
				// During a long build: tell listeners a few times a second, not once per note, and put
				// what is done on disk every minute so a crash or a closed laptop does not lose it.
				const now = Date.now();
				if (now - lastEmit > 250 || this.queue.size === 0) {
					lastEmit = now;
					this.emit();
				}
				if (this.sharded && now - this.lastFlush > 60_000) await this.flush();
			}
			// Everything is read: what went wrong before is over.
			if (!signal.aborted && this.queue.size === 0 && Array.from(this.unread.keys()).every((path) => this.refused.has(path))) this.lastError = undefined;
		} catch (err) {
			if (!signal.aborted) this.lastError = (err as Error).message;
		} finally {
			this.inHand = null;
			this.processing = false;
			// Every note is in the index: it holds the vault again. A pass that followed a comparison
			// and ended with notes still missing (cancelled, the server not answering) leaves a build
			// unfinished, whatever share is left.
			if (this.missingCount() === 0) this.short = false;
			else if (this.building) this.short = true;
			// The comparison was to try these again and has not come to them: a search does.
			if (this.building) for (const path of this.queue) this.aside.tryAgain(path);
			this.building = false;
			this.abort = null;
			this.emit();
			await this.flush();
		}
	}

	private scheduleSave(): void {
		if (this.saveTimer !== null) window.clearTimeout(this.saveTimer);
		this.saveTimer = window.setTimeout(() => void this.flush(), 3000);
	}

	/** Every note there is something to save of. */
	private savedPaths(): string[] {
		return [...this.files.keys(), ...Array.from(this.refused.keys()).filter((path) => !this.files.has(path))];
	}

	private stored(path: string): StoredFile {
		const file = this.files.get(path);
		if (!file) {
			const { mtime, size, reason, unreadable } = this.refused.get(path)!;
			return { mtime, ...(size !== undefined ? { size } : {}), chunks: [], leftOut: reason, ...(unreadable ? { unreadable } : {}) };
		}
		return { mtime: file.mtime, ...(file.size !== undefined ? { size: file.size } : {}), fmt: EMBED_FORMAT, rest: file.rest, ...(file.title !== undefined ? { title: file.title } : {}), chunks: file.chunks.map((c) => ({ heading: c.heading, ...(c.crumb !== c.heading ? { crumb: c.crumb } : {}), text: c.text, vec: encodeVec(c.vec) })) };
	}

	/** Saves what changed. Calls queue up: a second flush starting while one is still writing could have its newer shard overwritten by the first one's older copy. */
	flush(): Promise<void> {
		this.flushing = this.flushing.then(() => this.doFlush());
		return this.flushing;
	}

	private async doFlush(): Promise<void> {
		if (this.saveTimer !== null) {
			window.clearTimeout(this.saveTimer);
			this.saveTimer = null;
		}
		// (Read halfway, it would be written without the other half.)
		if (!this.loaded) return;
		if (this.replacing) return this.siftKept();
		if (!this.dirty) return;
		this.dirty = false;
		this.lastFlush = Date.now();
		const shards = Array.from(this.dirtyShards);
		this.dirtyShards.clear();
		try {
			if (this.sharded) {
				// Only the shards that changed are written, and each is built when its turn comes: during a
				// first build that is all of them, and together they are larger than the index itself.
				// While one is written the window has time for other things.
				const begun = this.begun;
				const key = `${this.model}|${this.dims}|${SHARDS}`;
				if (key !== this.manifestKey) this.halfSaved = true;
				const paths = new Map<number, string[]>(shards.map((i) => [i, []]));
				for (const path of this.savedPaths()) paths.get(shardOf(path))?.push(path);
				for (const i of shards) {
					const files: Record<string, StoredFile> = {};
					// (One that is gone since, like every note that changes from here on, has marked its shard again: the next save has it.)
					for (const path of paths.get(i)!) if (this.files.has(path) || this.refused.has(path)) files[path] = this.stored(path);
					await this.store.saveShard!(i, files);
					// Begun again meanwhile, and all shards marked with that: the ones written here are of the
					// earlier index, perhaps of another model, and what is left of it on the disk stays for now.
					if (this.begun !== begun) return;
				}
				// The manifest almost never changes; not rewriting it leaves no moment at which a crash can cut it short.
				if (key !== this.manifestKey) {
					await this.store.saveManifest!({ version: 2, model: this.model, dims: this.dims, shards: SHARDS });
					this.manifestKey = key;
				}
				this.halfSaved = false;
			} else {
				const files: Record<string, StoredFile> = {};
				for (const path of this.savedPaths()) files[path] = this.stored(path);
				await this.store.save({ version: 1, model: this.model, dims: this.dims, files });
			}
			this.saveError = undefined;
		} catch (err) {
			this.dirty = true;
			for (const i of shards) this.dirtyShards.add(i);
			this.saveError = `Could not save index: ${(err as Error).message}`;
			this.emit();
		}
	}

	/**
	 * Takes the notes that are excluded or gone since out of the index that stays on the disk while this
	 * one replaces it: it is kept for its hours of work, not for the text of a folder nobody may read any
	 * more. One part at a time, and only the parts that can have such notes.
	 */
	private async siftKept(): Promise<void> {
		// (The excluded folders are still being typed.)
		if (this.sift.size === 0 || !this.compared) return;
		const there = new Set(this.vault.listNotes().map((n) => n.path));
		const kept = (files: Record<string, StoredFile>) => {
			const all = Object.entries(files);
			const some = all.filter(([path]) => there.has(path) && this.opts.shouldIndex(path));
			return some.length < all.length ? Object.fromEntries(some) : null;
		};
		const parts = Array.from(this.sift);
		this.sift.clear();
		this.saveError = undefined;
		/** What could not be done is tried again with the next save, and keeps none of the others from being done. */
		const failed = (err: unknown, ...left: number[]) => {
			for (const i of left) this.sift.add(i);
			this.saveError = `Could not save index: ${(err as Error).message}`;
		};
		try {
			const saved = await this.store.load();
			if (saved?.version === 1) {
				const files = kept(saved.files);
				if (files) await this.store.save({ ...saved, files });
			} else if (saved && this.sharded) {
				for (const i of parts) await this.siftPart(i, kept).catch((err: unknown) => failed(err, i));
			}
		} catch (err) {
			failed(err, ...parts);
		}
		if (this.saveError) this.emit();
	}

	private async siftPart(i: number, kept: (files: Record<string, StoredFile>) => Record<string, StoredFile> | null): Promise<void> {
		let files: Record<string, StoredFile> | null;
		try {
			files = kept((await this.store.loadShard!(i)) ?? {});
		} catch (err) {
			// Held by another program.
			if (!(err instanceof SyntaxError)) throw err;
			// A write cut short by a crash. Nobody can use the notes in it again, but their text can be read in it.
			files = {};
		}
		if (files) await this.store.saveShard!(i, files);
	}

	private emit(): void {
		this.opts.onStatus?.(this.status());
	}
}

function vectorSum(chunks: MemChunk[]): Float32Array {
	const sum = new Float32Array(chunks[0].vec.length);
	for (const c of chunks) for (let i = 0; i < sum.length; i++) sum[i] += c.vec[i];
	return sum;
}

/** The normalised mean of a note's chunk vectors. */
function meanVector(chunks: MemChunk[]): Float32Array {
	return normalize(vectorSum(chunks));
}

function sumLength(chunks: MemChunk[]): number {
	let square = 0;
	for (const x of vectorSum(chunks)) square += x * x;
	return Math.sqrt(square);
}

/** Whether an index entry was read from the note as the vault lists it now: the same modification time and, when the entry has one, the same size. */
function sameVersion(entry: { mtime: number; size?: number }, mtime: number, size?: number): boolean {
	return entry.mtime === mtime && (entry.size === undefined || size === undefined || entry.size === size);
}

function noteTitle(path: string): string {
	const base = path.split("/").pop() ?? path;
	return base.replace(/\.md$/i, "");
}
