import { log } from "./log";
import type { ChatStorage } from "./past-chats";

/**
 * What the plugin keeps in a file of its own and the user would miss: the change history, the
 * changes waiting for a review, the chat, and what /garden learned. A file that cannot be read (cut
 * short by a crash or by a sync) counts as an empty one, and the next change would be written over
 * it; what is in it is copied aside first. No Obsidian imports.
 */

type Storage = Pick<ChatStorage, "exists" | "read" | "write" | "remove">;

/**
 * Copies a file that cannot be made sense of to "<name>-unreadable.json" beside it, for the user to
 * look into. An earlier copy may be the good one, so it is not written over: the next is called
 * "-unreadable-2". The same text is not copied twice; `made` is false then. Throws when there is no such
 * file, or it cannot be read or copied now.
 */
export async function copyAside(storage: Storage, path: string): Promise<{ copy: string; made: boolean }> {
	const text = await storage.read(path);
	for (let n = 1; ; n++) {
		const copy = path.replace(/\.json$/, `-unreadable${n > 1 ? `-${n}` : ""}.json`);
		if (!(await storage.exists(copy))) {
			await storage.write(copy, text);
			return { copy, made: true };
		}
		if ((await storage.read(copy)) === text) return { copy, made: false };
	}
}

/** The text of a file, null when there is none. One that a sync or a virus scanner holds is asked for again for a moment, before it throws. */
export async function readPatiently(storage: Pick<Storage, "exists" | "read">, path: string): Promise<string | null> {
	for (let i = 1; ; i++) {
		try {
			return (await storage.exists(path)) ? await storage.read(path) : null;
		} catch (err) {
			if (i === 5) throw err;
		}
		await new Promise((r) => window.setTimeout(r, 200));
	}
}

export class KeptFile {
	/** The file held something else, or could not be read at all: it is not written over before that is copied aside. */
	private unread = false;
	/** One write at a time, so that an older list never ends up over a newer one. */
	private last: Promise<void> = Promise.resolve();

	/** `onCopied` is told the name of a copy that was made. `valid` says whether what is in the file is what the plugin wrote there; without it that is a list. */
	constructor(
		private storage: Storage,
		private path: string,
		private onCopied: (copy: string) => void,
		private valid: (data: unknown) => boolean = Array.isArray,
	) {}

	/** What is in the file; null when there is nothing. */
	async read(): Promise<unknown> {
		const text = await this.text();
		if (text !== null) {
			try {
				const data: unknown = JSON.parse(text);
				if (this.valid(data)) return data;
			} catch {
				// Something else, as below.
			}
			// Nothing is in it, or, after a power cut, nothing but zeros: there is nothing to keep.
			if (!text.split("\0").join("").trim()) return null;
			this.unread = true;
		}
		// (What cannot be copied now is copied before the first write.)
		if (this.unread) await this.setAside().catch(() => undefined);
		return null;
	}

	private async text(): Promise<string | null> {
		try {
			return await readPatiently(this.storage, this.path);
		} catch {
			this.unread = true;
			return null;
		}
	}

	private async setAside(): Promise<void> {
		if (!(await this.storage.exists(this.path))) return;
		const { copy, made } = await copyAside(this.storage, this.path);
		if (made) this.onCopied(copy);
	}

	write(data: unknown): Promise<void> {
		return this.writeText(JSON.stringify(data));
	}

	writeText(text: string): Promise<void> {
		return this.next(() => this.storage.write(this.path, text));
	}

	remove(): Promise<void> {
		return this.next(async () => {
			if (await this.storage.exists(this.path)) await this.storage.remove(this.path);
		});
	}

	private next(change: () => Promise<void>): Promise<void> {
		this.last = this.last
			.then(async () => {
				// The file as it is now: a sync may have put another one there since the start.
				if (this.unread) await this.setAside();
				await change();
				this.unread = false;
			})
			.catch((err: unknown) => log.warn(`${this.path.slice(this.path.lastIndexOf("/") + 1)} could not be saved: ${err instanceof Error ? err.message : String(err)}`));
		return this.last;
	}
}
