import { INVALID_ARGUMENTS, type ChatMessage, type ToolCall } from "./types";

/**
 * The OpenAI-compatible wire format (`/v1/chat/completions`, `/v1/embeddings`, `/v1/models`) that
 * LM Studio, llama.cpp's server, Jan and vLLM speak. Only the translation lives here (messages
 * out, streamed deltas in); the HTTP calls are in `OllamaClient`, which switches on the provider.
 * Pure: no I/O.
 */

export type Provider = "ollama" | "openai";

/** Our conversation in OpenAI's shape: tool calls carry ids and tool results point back at them. */
export function toOpenAIMessages(messages: ChatMessage[]): Record<string, unknown>[] {
	const out: Record<string, unknown>[] = [];
	/** The last assistant message's calls that have not been answered yet, in order: `was` is the id a result names. */
	let open: { id: string; was: string }[] = [];
	let n = 0;
	// Every call has to have a result, or such a server refuses the whole chat from then on: also one that was not made because of Stop, or because the model kept repeating itself.
	const close = () => {
		for (const { id } of open) out.push({ role: "tool", tool_call_id: id, content: "Not executed." });
		open = [];
	};
	for (const m of messages) {
		if (m.role !== "tool") close();
		if (m.role === "assistant") {
			// Some servers give two calls one id. Sent back like that, it is not clear which result is whose, and the chat is refused.
			const used = new Set<string>();
			const calls = (m.tool_calls ?? []).map((c) => {
				const was = c.id ?? `call_${n++}`;
				let id = was;
				while (used.has(id)) id = `call_${n++}`;
				used.add(id);
				return { ...c, id, was };
			});
			open = calls.map(({ id, was }) => ({ id, was }));
			const msg: Record<string, unknown> = { role: "assistant", content: m.content || (calls.length ? null : "") };
			if (calls.length) msg.tool_calls = calls.map((c) => ({ id: c.id, type: "function", function: { name: c.function.name, arguments: JSON.stringify(c.function.arguments ?? {}) } }));
			out.push(msg);
		} else if (m.role === "tool") {
			const call = open.find((c) => c.was === m.tool_call_id) ?? open[0];
			open = open.filter((c) => c !== call);
			out.push({ role: "tool", tool_call_id: call?.id ?? `call_${n++}`, content: m.content });
		} else if (m.images?.length) {
			out.push({ role: m.role, content: [{ type: "text", text: m.content }, ...m.images.map((b64) => ({ type: "image_url", image_url: { url: `data:image/png;base64,${b64}` } }))] });
		} else out.push({ role: m.role, content: m.content });
	}
	close();
	return out;
}

/** Server-sent events from a streaming body: each `data:` payload parsed as JSON, until `[DONE]` (`onDone`). */
export async function* sse(body: ReadableStream<Uint8Array>, signal?: AbortSignal, onDone?: () => void): AsyncGenerator<Record<string, unknown>> {
	const reader = body.getReader();
	const decoder = new TextDecoder();
	let buffer = "";
	try {
		for (;;) {
			const value = await readPiece(reader, signal);
			if (!value) break;
			buffer += decoder.decode(value, { stream: true });
			let idx: number;
			while ((idx = buffer.indexOf("\n")) >= 0) {
				const line = buffer.slice(0, idx).trim();
				buffer = buffer.slice(idx + 1);
				if (!line.startsWith("data:")) continue;
				const data = line.slice(5).trim();
				if (data === "[DONE]") return onDone?.();
				if (data) yield streamedObject(data);
			}
		}
		const rest = buffer.trim();
		if (/^data:\s*\[DONE\]$/.test(rest)) onDone?.();
		else if (rest.startsWith("data:")) yield streamedObject(rest.slice(5).trim());
	} finally {
		reader.releaseLock();
	}
}

/** The server went away in the middle of a reply: it crashed, ran out of memory, or something between closed the connection. */
export class BrokenStreamError extends Error {}

/** What of a streaming body is read next; null at its end. */
export async function readPiece(reader: ReadableStreamDefaultReader<Uint8Array>, signal?: AbortSignal): Promise<Uint8Array | null> {
	if (signal?.aborted) {
		await reader.cancel();
		throw new DOMException("Aborted", "AbortError");
	}
	try {
		const { value, done } = await reader.read();
		return done ? null : value;
	} catch (err) {
		if (signal?.aborted) throw err;
		throw new BrokenStreamError((err as Error).message);
	}
}

/** One JSON object of a stream. One that cannot be read was cut off. */
export function streamedObject(text: string): Record<string, unknown> {
	try {
		return JSON.parse(text) as Record<string, unknown>;
	} catch {
		throw new BrokenStreamError(`the server's answer could not be read: ${text.slice(0, 80)}`);
	}
}

/** Whether the arguments of a call have all come. */
function isWhole(args: string): boolean {
	try {
		return typeof JSON.parse(args) === "object";
	} catch {
		return false;
	}
}

/** Tool calls arrive in pieces (`delta.tool_calls[i].function.arguments` a few characters at a time); this puts them together. */
export class ToolCallAccumulator {
	private parts: { order: number; id?: string; name: string; args: string }[] = [];
	/** Which of `parts` a number or an id stands for now. */
	private at = new Map<number | string, number>();
	/** The call that began last with an id and no number: pieces with neither belong to it. */
	private latest: number | null = null;

	/**
	 * Which call a piece belongs to. The format asks for a number (`index`); servers that leave it out send whole
	 * calls, or an id with the first piece. And some number every call 0, or give them all one id: a piece with a
	 * name begins a new call when the one before it is complete, or came in the same list.
	 */
	private placeOf(d: { index?: number; id?: string; function?: { name?: string; arguments?: string } }, pos: number, alone: boolean, inThisList: ReadonlySet<number>): number {
		const key = typeof d.index === "number" ? d.index : d.id ? d.id : alone && this.latest !== null ? this.parts[this.latest].id! : pos;
		let there = this.at.get(key);
		// The id of a call that began without one.
		if (there === undefined && typeof key === "string" && this.at.has(pos) && !this.parts[this.at.get(pos)!].id) there = this.at.get(pos)!;
		if (there !== undefined && d.function?.name && this.parts[there].name) {
			const own = d.id !== undefined && d.id === this.parts[there].id;
			if (inThisList.has(there) || (!own && isWhole(this.parts[there].args) && (d.id || d.function.arguments))) there = undefined;
		}
		if (there === undefined) {
			there = this.parts.length;
			this.parts.push({ order: typeof d.index === "number" ? d.index : there, name: "", args: "" });
		}
		this.at.set(key, there);
		if (typeof key === "string") this.latest = there;
		return there;
	}

	add(deltas: unknown): void {
		if (!Array.isArray(deltas)) return;
		const inThisList = new Set<number>();
		for (const [pos, raw] of deltas.entries()) {
			const d = raw as { index?: number; id?: string; function?: { name?: string; arguments?: string } };
			const i = this.placeOf(d, pos, deltas.length === 1, inThisList);
			inThisList.add(i);
			const cur = this.parts[i];
			if (d.id) cur.id = d.id;
			// (Some say the name again with every piece of the arguments, of which the first may be empty.)
			if (d.function?.name && d.function.name !== cur.name) cur.name += d.function.name;
			if (typeof d.function?.arguments === "string") cur.args += d.function.arguments;
		}
	}

	calls(): ToolCall[] {
		return this.parts
			.map((p, i) => ({ ...p, i }))
			.sort((a, b) => a.order - b.order)
			.filter((p) => p.name)
			.map((p) => {
				let args: unknown = {};
				try {
					args = p.args.trim() ? JSON.parse(p.args) : {};
				} catch {
					args = { [INVALID_ARGUMENTS]: p.args.slice(0, 300) };
				}
				if (!args || typeof args !== "object" || Array.isArray(args)) args = {};
				return { id: p.id ?? `call_${p.i}`, function: { name: p.name, arguments: args as Record<string, unknown> } };
			});
	}
}

/** Reasoning in a field of its own: `reasoning_content` (llama.cpp, DeepSeek) or `reasoning` (vLLM, others). */
export function reasoningIn(m: { reasoning_content?: unknown; reasoning?: unknown }): string {
	if (typeof m.reasoning_content === "string" && m.reasoning_content) return m.reasoning_content;
	return typeof m.reasoning === "string" ? m.reasoning : "";
}

/** The message of a non-streamed completion. */
export function fromOpenAIChoice(json: Record<string, unknown>): ChatMessage {
	const choice = (Array.isArray(json.choices) ? json.choices[0] : undefined) as { message?: { content?: unknown; reasoning_content?: unknown; reasoning?: unknown; tool_calls?: unknown } } | undefined;
	const m = choice?.message ?? {};
	// Read as the streamed reply is: reasoning in the text, or in a field of its own.
	const inline = new ThinkSplitter();
	const parts = [inline.feed(typeof m.content === "string" ? m.content : ""), inline.flush()];
	const out: ChatMessage = { role: "assistant", content: parts.map((p) => p.content).join("") };
	const thinking = reasoningIn(m) + parts.map((p) => p.thinking).join("");
	if (thinking) out.thinking = thinking;
	const acc = new ToolCallAccumulator();
	acc.add(m.tool_calls);
	const calls = acc.calls();
	if (calls.length) out.tool_calls = calls;
	return out;
}

/** Ollama-style options mapped to the OpenAI request fields servers accept. */
export function openAIOptions(options: { temperature?: number; top_p?: number; presence_penalty?: number; num_predict?: number; top_k?: number } = {}): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	if (options.temperature !== undefined) out.temperature = options.temperature;
	if (options.top_p !== undefined) out.top_p = options.top_p;
	if (options.presence_penalty !== undefined) out.presence_penalty = options.presence_penalty;
	if (options.num_predict !== undefined) out.max_tokens = options.num_predict;
	// top_k is not in the OpenAI API, but llama.cpp, LM Studio and vLLM all accept it.
	if (options.top_k !== undefined) out.top_k = options.top_k;
	return out;
}

/**
 * Separates reasoning a server sends inline, as `<think>…</think>` at the start of the reply,
 * from the reply itself. llama.cpp's server and vLLM send reasoning in its own field; LM Studio
 * and others leave the tags in the text unless told otherwise, and the chat would then show the
 * model's scratch work as its answer, and feed it back to the model on the next step. Fed the
 * stream piece by piece; a tag cut in two by a chunk boundary is handled.
 */
export class ThinkSplitter {
	/** "after": the tag is closed, and the blank lines behind it are no part of the answer, whichever piece they come in. */
	private state: "start" | "thinking" | "after" | "content" = "start";
	private held = "";

	feed(piece: string): { content: string; thinking: string } {
		let text = this.held + piece;
		this.held = "";
		let content = "";
		let thinking = "";
		while (text) {
			if (this.state === "content") {
				content += text;
				break;
			}
			if (this.state === "after") {
				text = text.replace(/^\s+/, "");
				if (text) this.state = "content";
				continue;
			}
			if (this.state === "start") {
				const lead = text.replace(/^\s+/, "");
				if (lead.startsWith("<think>")) {
					this.state = "thinking";
					text = lead.slice("<think>".length);
					continue;
				}
				// Not enough yet to know whether the reply opens with the tag.
				if (lead.length < "<think>".length && "<think>".startsWith(lead)) {
					this.held = text;
					break;
				}
				this.state = "content";
				continue;
			}
			const end = text.indexOf("</think>");
			if (end >= 0) {
				thinking += text.slice(0, end);
				this.state = "after";
				text = text.slice(end + "</think>".length);
				continue;
			}
			// Keep back a tail that could be the start of the closing tag.
			let keep = 0;
			for (let k = Math.min(text.length, "</think>".length - 1); k > 0; k--) {
				if ("</think>".startsWith(text.slice(-k))) {
					keep = k;
					break;
				}
			}
			thinking += text.slice(0, text.length - keep);
			this.held = text.slice(text.length - keep);
			break;
		}
		return { content, thinking };
	}

	/** What was held back when the stream ended (an unfinished tag is text after all). */
	flush(): { content: string; thinking: string } {
		const rest = this.held;
		this.held = "";
		return this.state === "thinking" ? { content: "", thinking: rest } : { content: rest, thinking: "" };
	}
}

/**
 * The context window an OpenAI-compatible server has `model` loaded with, when its model list
 * says: llama.cpp's server reports it as `meta.n_ctx` (checked against a real server), LM Studio's
 * own list (`/api/v0/models`) as `loaded_context_length` (from its documentation, not tried).
 * Undefined when the server does not say, which is most of them.
 */
export function modelContext(json: Record<string, unknown>, model: string): number | undefined {
	const rows = Array.isArray(json.data) ? (json.data as Record<string, unknown>[]) : [];
	const wanted = model.trim().toLowerCase();
	const named = (r: Record<string, unknown>) => {
		const names: unknown[] = Array.isArray(r.aliases) ? [r.id, ...(r.aliases as unknown[])] : [r.id];
		return names.some((x) => typeof x === "string" && x.toLowerCase() === wanted);
	};
	const row = rows.find(named) ?? (rows.length === 1 ? rows[0] : undefined);
	if (!row) return undefined;
	const meta = (row.meta ?? {}) as Record<string, unknown>;
	const n = [meta.n_ctx, row.loaded_context_length].find((v) => typeof v === "number" && v > 0);
	return typeof n === "number" ? n : undefined;
}

/**
 * The context size to budget a prompt for: the plugin's setting, or the size the server says it
 * has the model loaded with when that is smaller. A server that does not say (`reported`
 * undefined) leaves the setting as it is.
 */
export function effectiveContext(setting: number, reported: number | undefined): number {
	return reported !== undefined && reported > 0 && reported < setting ? reported : setting;
}

/** `/v1/models` → model ids. */
export function modelIds(json: Record<string, unknown>): string[] {
	return Array.isArray(json.data) ? (json.data as { id?: unknown }[]).map((m) => (typeof m.id === "string" ? m.id : "")).filter(Boolean) : [];
}

/** `/v1/embeddings` → vectors in input order. */
export function embeddingVectors(json: Record<string, unknown>, count: number): number[][] | null {
	if (!Array.isArray(json.data)) return null;
	const rows = (json.data as { index?: number; embedding?: unknown }[]).slice().sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
	const vecs = rows.map((r) => r.embedding).filter((e): e is number[] => Array.isArray(e));
	return vecs.length === count ? vecs : null;
}
