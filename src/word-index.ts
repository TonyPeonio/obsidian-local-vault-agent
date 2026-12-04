import { chunkMarkdown, unchunkedText, type Chunk } from "./chunker";
import { LexicalIndex, wordPassages } from "./retrieval";
import type { Passage, VaultAccess } from "./types";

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
}

interface WordFile {
	mtime: number;
	size: number;
	chunks: Chunk[];
}

/** Notes read between two pauses that let the window breathe. */
const READ_SLICE = 200;

export class WordIndex {
	private lex = new LexicalIndex();
	private files = new Map<string, WordFile>();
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
		const live = new Set<string>();
		let read = 0;
		for (const note of this.vault.listNotes()) {
			if (!this.opts.shouldIndex(note.path)) continue;
			live.add(note.path);
			const have = this.files.get(note.path);
			if (have && have.mtime === note.mtime && have.size === note.size) continue;
			let content: string;
			try {
				content = await this.vault.read(note.path);
			} catch {
				// Gone since it was listed, or refused by the vault: not searched.
				live.delete(note.path);
				continue;
			}
			const chunks = chunkMarkdown(content);
			this.files.set(note.path, { mtime: note.mtime, size: note.size, chunks });
			this.lex.setFile(note.path, chunks.map((c) => ({ heading: c.crumb, text: c.text })), noteTitle(note.path), unchunkedText(content));
			if (++read % READ_SLICE === 0) await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
		}
		for (const path of Array.from(this.files.keys())) {
			if (live.has(path)) continue;
			this.files.delete(path);
			this.lex.remove(path);
		}
	}

	/**
	 * The sections that best match the query's words, best first, at most `perNote` from one note
	 * (see `wordPassages`). `only` narrows the search to the notes it says true for.
	 */
	async search(query: string, limit: number, perNote = 3, opts: { only?: (path: string) => boolean } = {}): Promise<Passage[]> {
		await this.sync();
		const only = opts.only;
		return wordPassages(this.lex, query, limit, perNote, (path, idx) => this.files.get(path)?.chunks[idx], {
			// Asked again at the moment of the search: the setting may have changed while the notes were read.
			skip: (path) => !this.opts.shouldIndex(path) || (only !== undefined && !only(path)),
			now: this.opts.now?.(),
		});
	}
}

function noteTitle(path: string): string {
	const base = path.split("/").pop() ?? path;
	return base.replace(/\.md$/i, "");
}
