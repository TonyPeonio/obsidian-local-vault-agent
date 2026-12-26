import { repeatingTail, replyCap, type AgentConfig } from "./agent";
import { editRequest, newText, withNewText, type EditRequest, type SelectionEdit } from "./edit-selection";
import { OllamaError, type OllamaClient } from "./ollama";

/**
 * One edit of the selected text (edit-selection.ts), from the request to the note: asks the model
 * once, finds the place again, and hands both texts to the diff. Nothing is written but what was
 * approved there, and nothing is offered that the model did not finish. Pure: no Obsidian imports.
 */

export interface EditDeps {
	client: Pick<OllamaClient, "chat" | "loadedContext">;
	getConfig(): AgentConfig;
	readConventions(): Promise<string | null>;
	/** The note as it is now, with what was typed into it a moment ago; null when it is gone or in an excluded folder. */
	readNote(path: string): Promise<string | null>;
	/** Shows the diff and writes on approval. */
	write(path: string, before: string, after: string): Promise<boolean>;
}

/** What the chat's status line follows. */
export interface EditProgress {
	onAsked?(tokens: number): void;
	onDelta?(kind: "thinking" | "content", chars: number): void;
	/** The model is done; the diff comes next. */
	onAnswered?(): void;
}

export type EditOutcome =
	| { kind: "written" | "rejected" | "same" }
	/** The note changed in the meantime: the new text is there to be put in by hand. */
	| { kind: "moved"; text: string }
	/** The file could not be read again, or not be written after the approval: held by a sync, or read-only. */
	| { kind: "unwritten"; text: string; error: string }
	/** The model gave no text, or not all of it. */
	| { kind: "empty" | "cut" | "broken" }
	/** The note cannot be edited any more. Or the request does not fit the model's window, and nothing was asked. */
	| { kind: "gone" | "tooLong" | "stopped" };

/** At least so many tokens: too many are guessed rather than too few. Outside the Latin letters a sign can be a token of its own. */
function tokensIn(text: string): number {
	let other = 0;
	for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) > 0x24f) other++;
	return Math.ceil((text.length - other) / 3 + other);
}

const requestTokens = (request: EditRequest) => request.messages.reduce((n, m) => n + tokensIn(m.content) + 8, 0);

/** Whether the window holds the request and a new text somewhat longer than the old one. */
function fits(request: EditRequest, text: string, numCtx: number): boolean {
	const reply = Math.ceil(tokensIn(text) * 1.25) + 64;
	return reply <= replyCap(numCtx) && requestTokens(request) + reply <= numCtx;
}

export async function runEdit(deps: EditDeps, edit: SelectionEdit, signal: AbortSignal, on: EditProgress = {}): Promise<EditOutcome> {
	if ((await deps.readNote(edit.path)) === null) return { kind: "gone" };
	const conventions = await deps.readConventions().catch(() => null);
	// An OpenAI-compatible server says itself how large a window it has; the settings are read after that.
	await deps.client.loadedContext(deps.getConfig().model);
	const cfg = deps.getConfig();
	if (signal.aborted) return { kind: "stopped" };
	// A long conventions note is about more than one passage: rather without it than not at all.
	const request = [conventions, null].map((c) => editRequest(edit, { extra: cfg.extraSystemPrompt, conventions: c })).find((r) => fits(r, edit.text, cfg.numCtx));
	if (!request) return { kind: "tooLong" };
	on.onAsked?.(requestTokens(request));
	const reply = await ask(deps.client, cfg, request, edit.text, signal, on);
	if (signal.aborted) return { kind: "stopped" };
	on.onAnswered?.();
	if (reply.doneReason === "length" || reply.doneReason === "broken") return { kind: reply.doneReason === "length" ? "cut" : "broken" };
	const text = newText(reply.content, edit, request.tag);
	if (text === null) return { kind: "empty" };
	if (text === edit.text) return { kind: "same" };
	try {
		return await putInto(deps, edit, text);
	} catch (err) {
		// The wait for it was long, and it is nowhere else.
		return { kind: "unwritten", text, error: err instanceof Error ? err.message : String(err) };
	}
}

/** Shows the note with the new text at its place, and writes it when that is approved. */
async function putInto(deps: EditDeps, edit: SelectionEdit, text: string): Promise<EditOutcome> {
	const before = await deps.readNote(edit.path);
	const after = before === null ? null : withNewText(before, edit, text);
	if (before === null || after === null) return { kind: "moved", text };
	if (after === before) return { kind: "same" };
	if (await deps.write(edit.path, before, after)) return { kind: "written" };
	// Rejected, or the note changed under the open diff (a sync): then the text is still wanted.
	return (await deps.readNote(edit.path)) === before ? { kind: "rejected" } : { kind: "moved", text };
}

/** The one request. A reply that goes round in circles is stopped, and counts as one that was cut off. */
async function ask(client: EditDeps["client"], cfg: AgentConfig, request: EditRequest, passage: string, signal: AbortSignal, on: EditProgress): Promise<{ content: string; doneReason?: string }> {
	const step = new AbortController();
	const stop = () => step.abort();
	signal.addEventListener("abort", stop, { once: true });
	let written = "";
	let checkedAt = 0;
	let circling = false;
	const send = (think: boolean | undefined) =>
		client.chat({
			model: cfg.model,
			messages: request.messages,
			think,
			options: { num_ctx: cfg.numCtx, temperature: cfg.temperature, ...(cfg.sampling ?? {}), num_predict: replyCap(cfg.numCtx) },
			keep_alive: cfg.keepAlive,
			signal: step.signal,
			onDelta: (d) => {
				if (d.thinking) on.onDelta?.("thinking", d.thinking.length);
				if (!d.content) return;
				on.onDelta?.("content", d.content.length);
				written += d.content;
				if (written.length - checkedAt < 120) return;
				checkedAt = written.length;
				// (Unless the passage says the same thing over and over itself.)
				if (repeatingTail(written) === null || passage.includes(written.slice(-40))) return;
				circling = true;
				step.abort();
			},
		});
	const cut = { content: "", doneReason: "length" };
	try {
		let res;
		try {
			res = await send(cfg.think);
		} catch (err) {
			// Models without a thinking mode reject the switch.
			if (signal.aborted || circling || cfg.think === undefined || !(err instanceof OllamaError) || !/think/i.test(err.message)) throw err;
			res = await send(undefined);
		}
		return circling ? cut : { content: res.message.content, doneReason: res.doneReason };
	} catch (err) {
		if (signal.aborted || circling) return cut;
		throw err;
	} finally {
		signal.removeEventListener("abort", stop);
	}
}
