import { log } from "./log";
import type { ChatStorage } from "./past-chats";

/**
 * A list the plugin keeps in a file of its own and the user would miss: the change history and the
 * changes waiting for a review. A file that cannot be read (cut short by a crash or by a sync)
 * counts as an empty list, and the next change would be written over it; what is in it is copied
 * aside first. No Obsidian imports.
 */

type Storage = Pick<ChatStorage, "exists" | "read" | "write">;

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

export class KeptList {
	/** The file held something that is no list, or could not be read at all: it is not written over before that is copied aside. */
	private unread = false;
	/** One write at a time, so that an older list never ends up over a newer one. */
	private last: Promise<void> = Promise.resolve();

	/** `onCopied` is told the name of a copy that was made. */
	constructor(
		private storage: Storage,
		private path: string,
		private onCopied: (copy: string) => void,
	) {}

	/** The list in the file; null when there is none. */
	async read(): Promise<unknown[] | null> {
		const text = await this.text();
		if (text !== null) {
			try {
				const list: unknown = JSON.parse(text);
				if (Array.isArray(list)) return list as unknown[];
			} catch {
				// No list, as below.
			}
			// Nothing is in it, or, after a power cut, nothing but zeros: there is nothing to keep.
			if (!text.split("\0").join("").trim()) return null;
			this.unread = true;
		}
		// (What cannot be copied now is copied before the first write.)
		if (this.unread) await this.setAside().catch(() => undefined);
		return null;
	}

	/** The text of the file, null when there is none. One that a sync or a virus scanner holds is asked for again for a moment: it may well be a good one. */
	private async text(): Promise<string | null> {
		for (let i = 0; i < 5; i++) {
			if (i > 0) await new Promise((r) => window.setTimeout(r, 200));
			try {
				return (await this.storage.exists(this.path)) ? await this.storage.read(this.path) : null;
			} catch {
				// Asked again.
			}
		}
		this.unread = true;
		return null;
	}

	private async setAside(): Promise<void> {
		if (!(await this.storage.exists(this.path))) return;
		const { copy, made } = await copyAside(this.storage, this.path);
		if (made) this.onCopied(copy);
	}

	write(list: readonly unknown[]): Promise<void> {
		const text = JSON.stringify(list);
		this.last = this.last
			.then(async () => {
				// The file as it is now: a sync may have put another one there since the start.
				if (this.unread) await this.setAside();
				await this.storage.write(this.path, text);
				this.unread = false;
			})
			.catch((err: unknown) => log.warn(`A list of changes could not be saved: ${err instanceof Error ? err.message : String(err)}`));
		return this.last;
	}
}
