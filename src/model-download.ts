import { t } from "./i18n";
import { DownloadRefusedError } from "./ollama";
import { formatProgress, type SetupFix } from "./setup";

/**
 * The steps of the setup that take their time: downloading models, choosing them, building the index.
 * The plugin keeps one run of them for as long as it is loaded. The checklist only shows it, so
 * whoever closes the checklist and opens it again finds the same download with its Cancel button,
 * and a second one is never begun beside it.
 */

/** A fix that is run here. The others (another server, a page in the browser, the settings) are done at once by the checklist. */
export type LongFix = Extract<SetupFix, { kind: "pull" | "use" | "index" }>;

export function isLongFix(fix: SetupFix): fix is LongFix {
	return fix.kind === "pull" || fix.kind === "use" || fix.kind === "index";
}

/** A download that is running. `role` is also the id of its step in the setup checklist. */
export interface ModelDownload {
	model: string;
	role: "chat" | "embed";
	/** How far it is: "1.2 GB of 3.3 GB (36%)", or what the server is doing. */
	progress: string;
}

/** A download that broke off, and why. */
export interface FailedDownload {
	model: string;
	role: "chat" | "embed";
	/** The words of the server, or of the connection. */
	error: string;
	/** The server takes no downloads from this device: nothing has arrived, and another try cannot help. */
	refused?: boolean;
}

/** Whether Ollama itself is too old for the model: another try cannot help, a newer Ollama does. */
export function needsNewerOllama(error: string): boolean {
	return /newer version of Ollama/i.test(error);
}

/** What the checklist, and a notice when it is closed, say about a download that broke off. */
export function failedText(f: FailedDownload): string {
	if (f.refused) return t("setup.failed.refused", { model: f.model });
	if (needsNewerOllama(f.error)) return t("setup.failed.oldOllama", { model: f.model });
	// Ollama's errors can have line breaks, and a full stop that would stand before the bracket.
	return t("setup.failed", { model: f.model, error: f.error.replace(/\s+/g, " ").trim().replace(/\.$/, "") });
}

/** "Downloading qwen3.5:4b: 1.2 GB of 3.3 GB (36%)", in the checklist and in the chat's status line. */
export function downloadText(d: ModelDownload): string {
	return t("setup.pulling", { model: d.model, pct: d.progress });
}

/** What a notice says of the models that have arrived. */
function readyText(models: string[]): string {
	const last = models[models.length - 1];
	return models.length === 1 ? t("setup.ready", { model: last }) : t("setup.ready.more", { models: models.slice(0, -1).join(", "), last });
}

export interface SetupJobs {
	/** Which server the plugin uses now. It can be changed in the settings, or by a sync, while a download runs. */
	server(): string;
	pull(model: string, onProgress: (fraction: number | null, status: string, bytes?: { done: number; total: number }) => void, signal: AbortSignal): Promise<void>;
	use(model: string, role: "chat" | "embed"): Promise<void>;
	buildIndex(): Promise<void>;
	/** A notice that stays until it is clicked, with the way back to the checklist: for whoever closed it and went away. */
	tell(text: string): void;
}

/** What has changed: a run began, went on to its next step, got further with a download, or is over. */
export type SetupNews = "begun" | "next" | "progress" | "ended";

export class SetupRun {
	running = false;
	download: ModelDownload | null = null;
	/** The last download that broke off, until the next try. */
	failed: FailedDownload | null = null;
	private stop: AbortController | null = null;
	/** The server this run is for. */
	private server = "";
	/** Who wants to know, and whether it is an open checklist, which shows itself how a download ended. */
	private listeners = new Map<(news: SetupNews) => void, boolean>();

	constructor(private jobs: SetupJobs) {}

	/** Subscribe to what changes. Returns an unsubscribe function. */
	onChange(listener: (news: SetupNews) => void, isChecklist = false): () => void {
		this.listeners.set(listener, isChecklist);
		return () => this.listeners.delete(listener);
	}

	/** The download whose model is used when it is there: not one for a server that is no longer the one in use. */
	get coming(): ModelDownload | null {
		return this.jobs.server() === this.server ? this.download : null;
	}

	private changed(news: SetupNews): void {
		for (const listener of Array.from(this.listeners.keys())) listener(news);
	}

	private get checklistOpen(): boolean {
		return Array.from(this.listeners.values()).includes(true);
	}

	/**
	 * Runs the steps in order; the first that fails ends it, and is thrown. Does nothing while a run
	 * is under way. Whoever closed the checklist is told once, when nothing is left to download: who
	 * reads that a model is ready may close Obsidian, and that would end the next download.
	 */
	async run(fixes: LongFix[]): Promise<void> {
		if (this.running) return;
		this.running = true;
		this.failed = null;
		this.server = this.jobs.server();
		const ready: string[] = [];
		try {
			for (const [i, fix] of fixes.entries()) {
				this.download = fix.kind === "pull" ? { model: fix.model, role: fix.role, progress: formatProgress(null, "") } : null;
				this.changed(i === 0 ? "begun" : "next");
				if (fix.kind === "pull") {
					await this.pull(fix.model, fix.role, ready);
					// The model is not on the other server, and what is missing there is another question.
					if (this.jobs.server() !== this.server) {
						if (!this.checklistOpen) this.jobs.tell(t("setup.ready.elsewhere", { model: fix.model }));
						return;
					}
					// The role comes from the step that offered the download, never from the model's name (bge-m3 has no "embed" in it).
					await this.jobs.use(fix.model, fix.role);
					ready.push(fix.model);
				} else if (fix.kind === "use") await this.jobs.use(fix.model, fix.role);
				else await this.jobs.buildIndex();
			}
			if (ready.length > 0 && !this.checklistOpen) this.jobs.tell(readyText(ready));
		} finally {
			this.running = false;
			this.download = null;
			this.changed("ended");
		}
	}

	/** One download. `ready` are the models that arrived before it. */
	private async pull(model: string, role: "chat" | "embed", ready: string[]): Promise<void> {
		const stop = (this.stop = new AbortController());
		try {
			await this.jobs.pull(model, (fraction, status, bytes) => this.progress(formatProgress(fraction, status, bytes)), stop.signal);
		} catch (err) {
			if (stop.signal.aborted) throw new Error(t("setup.cancelled"));
			this.failed = { model, role, error: (err as Error).message, ...(err instanceof DownloadRefusedError ? { refused: true } : {}) };
			if (!this.checklistOpen) this.jobs.tell(`${ready.length > 0 ? readyText(ready) : "Local Vault Agent:"} ${failedText(this.failed)}`);
			throw err;
		} finally {
			this.stop = null;
		}
	}

	/** Ollama reports many times a second; only what reads differently is passed on. */
	private progress(text: string): void {
		if (!this.download || this.download.progress === text) return;
		this.download.progress = text;
		this.changed("progress");
	}

	/** Stops the download; what has arrived stays with Ollama. */
	cancel(): void {
		this.stop?.abort();
	}
}
