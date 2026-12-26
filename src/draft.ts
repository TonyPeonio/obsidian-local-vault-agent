import { readPatiently } from "./kept-list";
import { log } from "./log";
import type { ChatStorage } from "./past-chats";

/**
 * What was typed into the message box and not sent, so that it is there again after the panel was
 * closed or Obsidian was restarted. It has a small file of its own: the chat's file can be a million
 * characters long and is no place for something that changes while a person types. The file is the
 * text itself, so there is no form in which it could be broken, and it exists only while there is
 * something to keep. No Obsidian imports.
 */

/** While someone types, the file is written this often at most. */
const EVERY_MS = 3000;

export class Draft {
	/** What the message box holds; null until the file was read or something was typed. */
	private text: string | null = null;
	/** The file is read once: after that, what is here is as new as the file or newer. */
	private wasRead = false;
	/** What the file holds; null when that is not known. */
	private stored: string | null = null;
	/** The file is there and could not be read: what it holds is not in the message box, so it stays in front of what is written now. */
	private held = false;
	private before = "";
	private timer: number | null = null;
	/** One write at a time, so that an older text never ends up over a newer one. */
	private last: Promise<void> = Promise.resolve();

	constructor(
		private storage: Pick<ChatStorage, "exists" | "read" | "write" | "remove">,
		private path: string,
	) {}

	/** The text for the message box of a panel that opens. What was typed there while the file was read is the caller's to add. */
	async load(): Promise<string> {
		if (this.wasRead) return this.text ?? "";
		const text = await this.read();
		this.wasRead = true;
		this.text ??= text;
		return text;
	}

	private async read(): Promise<string> {
		try {
			const text = (await readPatiently(this.storage, this.path)) ?? "";
			this.stored = text;
			return text;
		} catch (err) {
			this.held = true;
			log.warn(`The unsent text could not be read: ${err instanceof Error ? err.message : String(err)}`);
			return "";
		}
	}

	/** The message box holds this text now. It is in the file a few seconds later. */
	typed(text: string): void {
		if (text === this.text) return;
		this.text = text;
		this.timer ??= window.setTimeout(() => void this.flush(), EVERY_MS);
	}

	/** Writes at once what is not in the file yet: the person turns to something else, or Obsidian closes. */
	flush(): Promise<void> {
		if (this.timer !== null) window.clearTimeout(this.timer);
		this.timer = null;
		this.last = this.last.then(() => this.write()).catch((err: unknown) => log.warn(`The unsent text could not be saved: ${err instanceof Error ? err.message : String(err)}`));
		return this.last;
	}

	private async write(): Promise<void> {
		const text = this.text;
		if (text === null || text === this.stored) return;
		if (this.held) {
			if (!text) return;
			if (await this.storage.exists(this.path)) this.before = await this.storage.read(this.path);
			this.held = false;
		}
		const all = [this.before, text].filter((s) => s.trim()).join("\n\n");
		if (all) await this.storage.write(this.path, all);
		else if (await this.storage.exists(this.path)) await this.storage.remove(this.path);
		this.stored = text;
	}
}
