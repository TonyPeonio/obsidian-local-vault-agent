import { t } from "./i18n";

/** A download that broke off, and why. `role` is also the id of its step in the setup checklist. */
export interface FailedDownload {
	model: string;
	role: "chat" | "embed";
	/** The words of the server, or of the connection. */
	error: string;
}

/** Whether Ollama itself is too old for the model: another try cannot help, a newer Ollama does. */
export function needsNewerOllama(error: string): boolean {
	return /newer version of Ollama/i.test(error);
}

/** What the checklist, and a notice when it is closed, say about a download that broke off. */
export function failedText(f: FailedDownload): string {
	if (needsNewerOllama(f.error)) return t("setup.failed.oldOllama", { model: f.model });
	// Ollama's errors can have line breaks, and a full stop that would stand before the bracket.
	return t("setup.failed", { model: f.model, error: f.error.replace(/\s+/g, " ").trim().replace(/\.$/, "") });
}
