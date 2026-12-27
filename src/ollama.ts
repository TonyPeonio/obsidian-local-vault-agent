import { BrokenStreamError, ThinkSplitter, ToolCallAccumulator, embeddingVectors, modelContext, fromOpenAIChoice, modelIds, openAIOptions, readPiece, reasoningIn, sse, streamedObject, toOpenAIMessages, type Provider } from "./openai";
import { t } from "./i18n";
import { INVALID_ARGUMENTS, type ChatMessage, type OllamaToolSpec, type ToolCall } from "./types";

export interface ModelInfo {
	name: string;
	size: number;
	parameterSize?: string;
	capabilities?: string[];
}

export interface ChatRequest {
	model: string;
	messages: ChatMessage[];
	tools?: OllamaToolSpec[];
	/** Enable reasoning for thinking-capable models. Leave undefined to use the model default. */
	think?: boolean;
	options?: {
		num_ctx?: number;
		temperature?: number;
		top_p?: number;
		top_k?: number;
		presence_penalty?: number;
		repeat_penalty?: number;
		num_predict?: number;
	};
	keep_alive?: string;
	/** "json", or a JSON schema, to constrain the reply (structured output). */
	format?: "json" | Record<string, unknown>;
	signal?: AbortSignal;
	onDelta?(delta: { content?: string; thinking?: string }): void;
}

export interface ChatResponse {
	message: ChatMessage;
	/** Why the reply ended, in the server's words ("stop", "length"); "broken" when the server went away before its end. */
	doneReason?: string;
	promptTokens?: number;
	completionTokens?: number;
	/** Nanoseconds, as Ollama reports them; present on the final chunk. */
	loadDuration?: number;
	promptEvalDuration?: number;
	evalDuration?: number;
}

/** A model currently loaded by Ollama (`/api/ps`). */
export interface RunningModel {
	name: string;
	/** Total memory the model plus its context take, in bytes. */
	size: number;
	/** The part of `size` that is on the GPU; the rest is in system RAM. */
	sizeVram: number;
	contextLength?: number;
}

export class OllamaError extends Error {
	constructor(
		message: string,
		public readonly status?: number,
		/** The server did answer, with this error. Without a status when it came in a reply with status 200: a chat is asked again by the status. */
		public readonly answered: boolean = status !== undefined,
	) {
		super(message);
		this.name = "OllamaError";
	}
}

/**
 * Ollama runs, but refuses a download that the page asks for, and only the page can be told how far
 * one is. It takes such requests from the origins it knows, and Obsidian's on an iPhone or iPad is
 * none of them. Another try from this device ends in the same way.
 */
export class DownloadRefusedError extends OllamaError {}

/**
 * Non-streaming POST used as a fallback when `fetch` is blocked (CORS). Obsidian's
 * `requestUrl` bypasses CORS but cannot stream. Injected so this file stays
 * free of Obsidian imports.
 */
export type FallbackPost = (
	url: string,
	body: string,
) => Promise<{ status: number; text: string }>;

type FetchLike = typeof fetch;

/**
 * A plain (non-streaming) HTTP request; in Obsidian this is `requestUrl`, which avoids CORS and is
 * what the plugin guidelines ask for. Injected so this file stays free of Obsidian imports.
 */
export type PlainRequest = (url: string, method: "GET" | "POST", body?: string, headers?: Record<string, string>) => Promise<{ status: number; text: string }>;

/** Which server the client talks to, and its key when it wants one (OpenAI-compatible servers only). */
export interface ProviderConfig {
	kind: Provider;
	apiKey?: string;
}

/**
 * The global `fetch`, used only where a reply has to be streamed (chat tokens, model download
 * progress): Obsidian's `requestUrl` returns the whole body at once, and a slow local model
 * streaming its answer is the experience the chat is built on.
 */
const streamingFetch: FetchLike = (...args) => window.fetch(...args);

/**
 * Minimal Ollama HTTP client: streaming chat with tool calls, embeddings and model listing.
 */
export class OllamaClient {
	constructor(
		private getBaseUrl: () => string,
		private fetchImpl: FetchLike = streamingFetch,
		private fallbackPost?: FallbackPost,
		private plainRequest?: PlainRequest,
		private getProvider: () => ProviderConfig = () => ({ kind: "ollama" }),
	) {}

	get baseUrl(): string {
		return this.getBaseUrl().replace(/\/+$/, "");
	}

	/** "ollama" or "openai" (an OpenAI-compatible server: LM Studio, llama.cpp, Jan, vLLM). */
	get provider(): Provider {
		return this.getProvider().kind;
	}

	private headers(): Record<string, string> {
		const key = this.getProvider().apiKey?.trim();
		return key ? { Authorization: `Bearer ${key}` } : {};
	}

	/**
	 * The context window the server has `model` loaded with, when it can be asked: an
	 * OpenAI-compatible server is not told a context size per request as Ollama is, so the size it
	 * was started with is the real one, whatever the plugin's setting says. Undefined when the
	 * server does not say, or for Ollama (which takes the plugin's setting).
	 */
	async serverContext(model: string): Promise<number | undefined> {
		if (this.provider !== "openai") return undefined;
		try {
			return await this.askContext(model);
		} catch {
			return undefined;
		}
	}

	/** `serverContext`, except that a server which cannot be reached is an error, not "does not say". */
	private async askContext(model: string): Promise<number | undefined> {
		const listed = modelContext(await this.openAIModels(), model);
		if (listed !== undefined) return listed;
		// LM Studio keeps the loaded size in its own list, beside the OpenAI-style one.
		const root = this.baseUrl.replace(/\/v1$/i, "");
		if (root === this.baseUrl || !this.plainRequest) return undefined;
		try {
			const r = await this.plainRequest(`${root}/api/v0/models`, "GET", undefined, this.headers());
			return r.status < 400 ? modelContext(parseJsonBody(r.text), model) : undefined;
		} catch {
			return undefined;
		}
	}

	/**
	 * What each server said about each model's window, by server address and model (null: it does
	 * not say). `replied` is set once the model has answered a chat request after that: a server
	 * that loads a model on its first request (LM Studio) can only say the size from then on.
	 */
	private contexts = new Map<string, { size: number | null; replied: boolean }>();
	private contextAsks = new Map<string, Promise<number | undefined>>();

	private contextKey(model: string): string {
		return `${this.baseUrl}\n${model.trim().toLowerCase()}`;
	}

	/** The window the server said it has `model` loaded with, as last learned; sends nothing. */
	knownContext(model: string): number | undefined {
		if (this.provider !== "openai") return undefined;
		return this.contexts.get(this.contextKey(model))?.size ?? undefined;
	}

	/**
	 * `serverContext`, asked once per server address and model and remembered, so that it is not
	 * asked with every message; `again` asks anew (the model may have been loaded with another size
	 * since: the agent does this when it warms the model). A server that could not be reached is
	 * asked again the next time; one that answered without a size is not, until the model has
	 * replied once (see `contexts`).
	 */
	async loadedContext(model: string, again = false): Promise<number | undefined> {
		if (this.provider !== "openai") return undefined;
		const key = this.contextKey(model);
		const known = this.contexts.get(key);
		if (known && !again) return known.size ?? undefined;
		const running = this.contextAsks.get(key);
		if (running) return running;
		const ask = (async () => {
			try {
				const size = (await this.askContext(model)) ?? null;
				this.contexts.set(key, { size, replied: this.contexts.get(key)?.replied ?? false });
				return size ?? undefined;
			} catch {
				return this.contexts.get(key)?.size ?? undefined;
			} finally {
				this.contextAsks.delete(key);
			}
		})();
		this.contextAsks.set(key, ask);
		return ask;
	}

	/** After a reply from `model`: a server that had no size to give before it was loaded is asked once more, in the background. */
	private afterReply(model: string): void {
		const known = this.contexts.get(this.contextKey(model));
		if (!known || known.replied) return;
		known.replied = true;
		if (known.size === null) void this.loadedContext(model, true);
	}

	async version(): Promise<string> {
		if (this.provider === "openai") {
			await this.openAIModels();
			return "OpenAI-compatible";
		}
		const res = await this.get("/api/version");
		return typeof res.version === "string" ? res.version : "unknown";
	}

	/**
	 * `/models` of an OpenAI-compatible server. A 2xx reply that is not a model list (some other
	 * route or server answering, typically a URL without /v1) is an error, not "0 models".
	 */
	private async openAIModels(): Promise<Record<string, unknown>> {
		const res = await this.get("/models");
		if (!Array.isArray(res.data)) throw new OllamaError(`${this.baseUrl} did not return a model list. Does the URL end in /v1?`);
		return res;
	}

	async listModels(): Promise<ModelInfo[]> {
		if (this.provider === "openai") return modelIds(await this.openAIModels()).map((name) => ({ name, size: 0 }));
		const res = await this.get("/api/tags");
		const models = Array.isArray(res.models) ? res.models : [];
		return models.map((m: Record<string, unknown>) => {
			const details = (m.details ?? {}) as Record<string, unknown>;
			return {
				name: String(m.name),
				size: Number(m.size ?? 0),
				parameterSize: typeof details.parameter_size === "string" ? details.parameter_size : undefined,
				capabilities: Array.isArray(m.capabilities) ? (m.capabilities as string[]) : undefined,
			};
		});
	}

	/** Models Ollama currently has loaded, with how much of each sits on the GPU. */
	async ps(): Promise<RunningModel[]> {
		if (this.provider === "openai") return [];
		const res = await this.get("/api/ps");
		const models = Array.isArray(res.models) ? res.models : [];
		return models.map((m: Record<string, unknown>) => ({
			name: typeof m.name === "string" ? m.name : typeof m.model === "string" ? m.model : "",
			size: Number(m.size ?? 0),
			sizeVram: Number(m.size_vram ?? 0),
			contextLength: typeof m.context_length === "number" ? m.context_length : undefined,
		}));
	}

	/** Returns capability tags for a model ("tools", "thinking", "embedding", ...). */
	async showCapabilities(model: string): Promise<string[]> {
		// OpenAI-compatible servers do not say; tool calling is assumed, vision must be set explicitly.
		if (this.provider === "openai") return ["completion", "tools"];
		const res = await this.post("/api/show", { model });
		return Array.isArray(res.capabilities) ? (res.capabilities as string[]) : [];
	}

	async embed(model: string, inputs: string[], signal?: AbortSignal): Promise<number[][]> {
		if (inputs.length === 0) return [];
		if (this.provider === "openai") {
			const vecs = embeddingVectors(await this.post("/embeddings", { model, input: inputs }, signal), inputs.length);
			// (With a status: the server did answer, so the texts may be at fault, see embed-note.ts.)
			if (!vecs) throw new OllamaError("The server returned an unexpected embeddings payload", 200);
			return vecs;
		}
		const res = await this.post("/api/embed", { model, input: inputs }, signal);
		const embeddings = res.embeddings;
		if (!Array.isArray(embeddings) || embeddings.length !== inputs.length) {
			throw new OllamaError("Ollama returned an unexpected embeddings payload", 200);
		}
		return embeddings as number[][];
	}

	async chat(req: ChatRequest): Promise<ChatResponse> {
		if (this.provider === "openai") {
			let reply: ChatResponse;
			try {
				reply = await this.chatOpenAI(req);
			} catch (err) {
				// LM Studio accepts only response_format json_schema or text and answers 400 to json_object.
				// The 400 comes before any token, so asking again without it repeats nothing; callers that
				// want JSON also say so in the prompt.
				if (!(req.format && err instanceof OllamaError && err.status === 400 && /response_format/i.test(err.message))) throw err;
				reply = await this.chatOpenAI({ ...req, format: undefined });
			}
			this.afterReply(req.model);
			return reply;
		}
		const body: Record<string, unknown> = {
			model: req.model,
			messages: req.messages.map(toWireMessage),
			stream: true,
			options: req.options ?? {},
		};
		if (req.tools && req.tools.length > 0) body.tools = req.tools;
		if (req.think !== undefined) body.think = req.think;
		if (req.keep_alive) body.keep_alive = req.keep_alive;
		if (req.format) body.format = req.format;

		// (Remembered: another server can be chosen while this one is waited for, and the error names the one that was asked.)
		const base = this.baseUrl;
		const url = `${base}/api/chat`;
		let response: Response;
		try {
			// `fetch` rather than `requestUrl` because only `fetch` can stream the reply.
			response = await this.fetchImpl(url, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(body),
				signal: req.signal,
			});
		} catch (err) {
			if (req.signal?.aborted) throw err;
			// Typically a CORS / network failure. Fall back to a non-streaming request.
			if (this.fallbackPost) {
				body.stream = false;
				let r: { status: number; text: string };
				try {
					r = await abortable(this.fallbackPost(url, JSON.stringify(body)), req.signal);
				} catch (e) {
					if (req.signal?.aborted) throw e;
					throw new OllamaError(`Cannot reach Ollama at ${base}. Is it running? (${(e as Error).message})`);
				}
				if (r.status >= 400) throw new OllamaError(extractError(r.text, r.status), r.status);
				const json = parseJsonBody(r.text);
				const message = fromWireMessage((json.message ?? {}) as Record<string, unknown>);
				req.onDelta?.({ content: message.content, thinking: message.thinking });
				return {
					message,
					doneReason: typeof json.done_reason === "string" ? json.done_reason : undefined,
					promptTokens: typeof json.prompt_eval_count === "number" ? json.prompt_eval_count : undefined,
					completionTokens: typeof json.eval_count === "number" ? json.eval_count : undefined,
					...durations(json),
				};
			}
			throw new OllamaError(
				`Cannot reach Ollama at ${base}. Is it running? (${(err as Error).message})`,
			);
		}

		if (!response.ok) {
			const text = await response.text();
			throw new OllamaError(extractError(text, response.status), response.status);
		}
		if (!response.body) throw new OllamaError("Ollama returned an empty response body");

		const message: ChatMessage = { role: "assistant", content: "" };
		let thinking = "";
		const toolCalls: ToolCall[] = [];
		let doneReason: string | undefined;
		let promptTokens: number | undefined;
		let completionTokens: number | undefined;
		let timing: ReturnType<typeof durations> = {};

		let finished = false;
		for await (const chunk of whileItLasts(ndjson(response.body, req.signal))) {
			if (chunk.error) {
				throw new OllamaError(typeof chunk.error === "string" ? chunk.error : JSON.stringify(chunk.error));
			}
			const m = (chunk.message ?? {}) as Record<string, unknown>;
			if (typeof m.content === "string" && m.content.length > 0) {
				message.content += m.content;
				req.onDelta?.({ content: m.content });
			}
			if (typeof m.thinking === "string" && m.thinking.length > 0) {
				thinking += m.thinking;
				req.onDelta?.({ thinking: m.thinking });
			}
			if (Array.isArray(m.tool_calls)) {
				for (const tc of m.tool_calls as Record<string, unknown>[]) {
					const call = normalizeToolCall(tc);
					if (call) toolCalls.push(call);
				}
			}
			if (chunk.done) {
				finished = true;
				doneReason = chunk.done_reason as string | undefined;
				promptTokens = chunk.prompt_eval_count as number | undefined;
				completionTokens = chunk.eval_count as number | undefined;
				timing = durations(chunk);
			}
		}

		if (thinking) message.thinking = thinking;
		if (toolCalls.length) message.tool_calls = toolCalls;
		if (!finished) doneReason = brokenOff(message, req);
		return { message, doneReason, promptTokens, completionTokens, ...timing };
	}

	/**
	 * Downloads a model into Ollama (`/api/pull`), reporting progress as a fraction (0–1, or null while
	 * the size is not known yet) and the status line Ollama sends. Rejects when it breaks off, also
	 * when the stream only ends early.
	 */
	async pull(model: string, onProgress: (fraction: number | null, status: string, bytes?: { done: number; total: number }) => void, signal?: AbortSignal): Promise<void> {
		if (this.provider !== "ollama") throw new OllamaError("Downloading models works with Ollama only; load the model in your server's own app.");
		// Another server can be chosen while this one is waited for: what is said here is about the one that was asked.
		const base = this.baseUrl;
		const ask = () => this.fetchImpl(`${base}/api/pull`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ model, stream: true }), signal });
		let response: Response;
		try {
			response = await ask();
		} catch (err) {
			if (signal?.aborted) throw err;
			const away = new OllamaError(`Cannot reach Ollama at ${base}. Is it running? (${(err as Error).message})`);
			if (this.provider !== "ollama" || this.baseUrl !== base) throw away;
			// Obsidian's own request gets through where the page's is refused.
			await abortable(this.version(), signal).catch((e: Error) => {
				throw signal?.aborted ? e : away;
			});
			// It may only have been starting, or the network was gone for a moment: refused is what fails now that it is known to run.
			response = await ask().catch((e: Error) => {
				throw signal?.aborted ? e : new DownloadRefusedError(t("setup.failed.refused", { model }));
			});
		}
		if (!response.ok) throw new OllamaError(extractError(await response.text(), response.status), response.status);
		if (!response.body) throw new OllamaError("Ollama returned an empty response body");
		// Ollama's last word when all of it is there. A connection that is closed early ends the stream in the same way, without it.
		let complete = false;
		for await (const chunk of ndjson(response.body, signal)) {
			if (chunk.error) throw new OllamaError(typeof chunk.error === "string" ? chunk.error : JSON.stringify(chunk.error));
			const total = typeof chunk.total === "number" ? chunk.total : 0;
			const done = typeof chunk.completed === "number" ? chunk.completed : 0;
			const status = typeof chunk.status === "string" ? chunk.status : "";
			if (status === "success") complete = true;
			if (total > 0) onProgress(Math.min(1, done / total), status, { done, total });
			else onProgress(null, status);
		}
		if (!complete) throw new OllamaError("The download ended before it was complete.");
	}

	/** Set once a server has refused `chat_template_kwargs`: it is then left out for the rest of the session. */
	private noThinkSwitch = false;

	/** Whether this refusal is of `chat_template_kwargs`; the request is then sent again without it. */
	private refusesThinkSwitch(sent: boolean, status: number, text: string): boolean {
		if (!sent || status < 400 || status >= 500 || !/chat_template_kwargs|unrecognized|unknown (field|parameter|argument)|extra (fields|inputs)|not permitted/i.test(text)) return false;
		this.noThinkSwitch = true;
		return true;
	}

	/** Chat through `/v1/chat/completions`, streamed (server-sent events), with tool calls. */
	private async chatOpenAI(req: ChatRequest): Promise<ChatResponse> {
		const body: Record<string, unknown> = {
			model: req.model,
			messages: toOpenAIMessages(req.messages),
			stream: true,
			stream_options: { include_usage: true },
			...openAIOptions(req.options),
		};
		// Thinking on or off, the way llama.cpp's server and vLLM take it per request (the chat
		// template's own switch). Without it a Qwen3-style model on these servers always thinks,
		// whatever the plugin's setting says: twice the time per step and no more accurate on the
		// benchmark. A server that rejects the field gets the request again without it.
		const thinkSwitch = req.think !== undefined && !this.noThinkSwitch;
		if (thinkSwitch) body.chat_template_kwargs = { enable_thinking: req.think };
		if (req.tools?.length) body.tools = req.tools;
		if (req.format === "json") body.response_format = { type: "json_object" };
		const base = this.baseUrl;
		const url = `${base}/chat/completions`;
		const headers = { "Content-Type": "application/json", ...this.headers() };
		let response: Response;
		try {
			response = await this.fetchImpl(url, { method: "POST", headers, body: JSON.stringify(body), signal: req.signal });
		} catch (err) {
			if (req.signal?.aborted) throw err;
			if (this.plainRequest || this.fallbackPost) {
				body.stream = false;
				delete body.stream_options;
				const payload = JSON.stringify(body);
				let r: { status: number; text: string };
				try {
					r = await abortable(this.plainRequest ? this.plainRequest(url, "POST", payload, this.headers()) : this.fallbackPost!(url, payload), req.signal);
				} catch (e) {
					if (req.signal?.aborted) throw e;
					throw new OllamaError(`Cannot reach the server at ${base}. Is it running? (${(e as Error).message})`);
				}
				if (this.refusesThinkSwitch(thinkSwitch, r.status, r.text)) return this.chatOpenAI(req);
				if (r.status >= 400) throw new OllamaError(extractError(r.text, r.status), r.status);
				return wholeOpenAIReply(parseJsonBody(r.text), req);
			}
			throw new OllamaError(`Cannot reach the server at ${base}. Is it running? (${(err as Error).message})`);
		}
		if (!response.ok) {
			const text = await response.text();
			if (this.refusesThinkSwitch(thinkSwitch, response.status, text)) return this.chatOpenAI(req);
			throw new OllamaError(extractError(text, response.status), response.status);
		}
		if (!response.body) throw new OllamaError("The server returned an empty response body");
		// A plain JSON answer to a streamed request: an error sent with status 200 (LM Studio does this for an
		// unknown route, e.g. a URL without /v1) or a server that ignores `stream`. Read as events it would
		// have no `data:` line and look like an empty reply.
		if ((response.headers.get("content-type") ?? "").includes("application/json")) return wholeOpenAIReply(parseJsonBody(await response.text()), req);
		const message: ChatMessage = { role: "assistant", content: "" };
		let thinking = "";
		const calls = new ToolCallAccumulator();
		let doneReason: string | undefined;
		let promptTokens: number | undefined;
		let completionTokens: number | undefined;
		let timing: { promptEvalDuration?: number; evalDuration?: number } = {};
		const inline = new ThinkSplitter();
		const take = (part: { content: string; thinking: string }) => {
			if (part.content) {
				message.content += part.content;
				req.onDelta?.({ content: part.content });
			}
			if (part.thinking) {
				thinking += part.thinking;
				req.onDelta?.({ thinking: part.thinking });
			}
		};
		let finished = false;
		for await (const chunk of whileItLasts(sse(response.body, req.signal, () => (finished = true)))) {
			if (chunk.error) throw new OllamaError(typeof chunk.error === "string" ? chunk.error : JSON.stringify(chunk.error));
			const choice = (Array.isArray(chunk.choices) ? chunk.choices[0] : undefined) as { delta?: { content?: unknown; reasoning_content?: unknown; reasoning?: unknown; tool_calls?: unknown }; finish_reason?: unknown } | undefined;
			const d = choice?.delta ?? {};
			// Reasoning inline in the text (<think>…</think>) is taken out of it.
			if (typeof d.content === "string" && d.content) take(inline.feed(d.content));
			const reasoned = reasoningIn(d);
			if (reasoned) take({ content: "", thinking: reasoned });
			calls.add(d.tool_calls);
			if (typeof choice?.finish_reason === "string") doneReason = choice.finish_reason;
			const usage = chunk.usage as { prompt_tokens?: number; completion_tokens?: number } | undefined;
			if (usage) {
				promptTokens = usage.prompt_tokens;
				completionTokens = usage.completion_tokens;
			}
			const took = timings(chunk);
			if (took) {
				timing = took.timing;
				completionTokens ??= took.written;
			}
		}
		take(inline.flush());
		if (thinking) message.thinking = thinking;
		const toolCalls = calls.calls();
		if (toolCalls.length) message.tool_calls = toolCalls;
		if (!finished && !doneReason) doneReason = brokenOff(message, req);
		return { message, doneReason, promptTokens, completionTokens, ...timing };
	}

	private async get(path: string): Promise<Record<string, unknown>> {
		const url = `${this.baseUrl}${path}`;
		if (this.plainRequest) return this.viaPlain(url, "GET");
		try {
			const res = await this.fetchImpl(url, { headers: this.headers() });
			if (!res.ok) throw new OllamaError(extractError(await res.text(), res.status), res.status);
			return (await res.json()) as Record<string, unknown>;
		} catch (err) {
			if (err instanceof OllamaError) throw err;
			if (this.fallbackPost) {
				// requestUrl-based fallback only supports POST in our interface; GET endpoints
				// in Ollama also accept POST with an empty body for /api/tags and /api/version.
				const r = await this.fallbackPost(url, "");
				if (r.status >= 400) throw new OllamaError(extractError(r.text, r.status), r.status);
				return parseJsonBody(r.text);
			}
			throw new OllamaError(
				`Cannot reach Ollama at ${this.baseUrl}. Is it running? (${(err as Error).message})`,
			);
		}
	}

	private async post(
		path: string,
		body: Record<string, unknown>,
		signal?: AbortSignal,
	): Promise<Record<string, unknown>> {
		const url = `${this.baseUrl}${path}`;
		const payload = JSON.stringify(body);
		if (this.plainRequest) return this.viaPlain(url, "POST", payload, signal);
		try {
			const res = await this.fetchImpl(url, {
				method: "POST",
				headers: { "Content-Type": "application/json", ...this.headers() },
				body: payload,
				signal,
			});
			if (!res.ok) throw new OllamaError(extractError(await res.text(), res.status), res.status);
			return (await res.json()) as Record<string, unknown>;
		} catch (err) {
			if (err instanceof OllamaError) throw err;
			if (signal?.aborted) throw err;
			if (this.fallbackPost) {
				const r = await abortable(this.fallbackPost(url, payload), signal);
				if (r.status >= 400) throw new OllamaError(extractError(r.text, r.status), r.status);
				return parseJsonBody(r.text);
			}
			throw new OllamaError(
				`Cannot reach Ollama at ${this.baseUrl}. Is it running? (${(err as Error).message})`,
			);
		}
	}

	private async viaPlain(url: string, method: "GET" | "POST", body?: string, signal?: AbortSignal): Promise<Record<string, unknown>> {
		let r: { status: number; text: string };
		try {
			r = await abortable(this.plainRequest!(url, method, body, this.headers()), signal);
		} catch (err) {
			if (signal?.aborted) throw err;
			throw new OllamaError(`Cannot reach ${this.baseUrl}. Is it running? (${(err as Error).message})`);
		}
		if (r.status >= 400) throw new OllamaError(extractError(r.text, r.status), r.status);
		return parseJsonBody(r.text);
	}
}

/** The parsed body of a 2xx reply. An `error` in it is a failure all the same: some servers send theirs with status 200. */
function parseJsonBody(text: string): Record<string, unknown> {
	let json: Record<string, unknown>;
	try {
		json = JSON.parse(text) as Record<string, unknown>;
	} catch {
		throw new OllamaError(`Unexpected reply from the server: ${text.slice(0, 200)}`, undefined, true);
	}
	const said = errorIn(json);
	if (said !== null) throw new OllamaError(said, undefined, true);
	// ("null" or a number is JSON as well, and no reply.)
	return json && typeof json === "object" ? json : {};
}

/** A completion that arrived whole (not streamed), handed to `onDelta` in one piece. */
function wholeOpenAIReply(json: Record<string, unknown>, req: ChatRequest): ChatResponse {
	const message = fromOpenAIChoice(json);
	req.onDelta?.({ content: message.content, thinking: message.thinking });
	const usage = (json.usage ?? {}) as { prompt_tokens?: number; completion_tokens?: number };
	const choice = (Array.isArray(json.choices) ? json.choices[0] : undefined) as { finish_reason?: unknown } | undefined;
	const took = timings(json);
	return {
		message,
		doneReason: typeof choice?.finish_reason === "string" ? choice.finish_reason : undefined,
		promptTokens: usage.prompt_tokens,
		completionTokens: usage.completion_tokens ?? took?.written,
		...took?.timing,
	};
}

/** How long llama.cpp's server read and wrote (it says so in milliseconds; Ollama's fields are nanoseconds), and how many tokens it wrote. */
function timings(json: Record<string, unknown>): { timing: { promptEvalDuration: number; evalDuration: number }; written?: number } | null {
	const t = json.timings as { prompt_ms?: number; predicted_ms?: number; predicted_n?: number } | undefined;
	if (!t || typeof t.predicted_ms !== "number") return null;
	return { timing: { promptEvalDuration: Math.round((t.prompt_ms ?? 0) * 1e6), evalDuration: Math.round(t.predicted_ms * 1e6) }, written: t.predicted_n };
}

/** The server's words in a body that says it failed: `{"error": "…"}` of Ollama, `{"error": {"message": "…"}}` of the others. null when it says nothing of the kind. */
function errorIn(json: unknown): string | null {
	const e = (json as { error?: unknown } | null)?.error;
	if (!e) return null;
	const message = (e as { message?: unknown }).message;
	return typeof e === "string" ? e : typeof message === "string" && message ? message : JSON.stringify(e);
}

/**
 * `p`, or an AbortError as soon as `signal` aborts. For Obsidian's `requestUrl`, which cannot be
 * cancelled: Stop frees the caller at once and the late reply is dropped (the server still finishes it).
 */
function abortable<T>(p: Promise<T>, signal?: AbortSignal): Promise<T> {
	if (!signal) return p;
	return new Promise<T>((resolve, reject) => {
		const onAbort = () => reject(new DOMException("Aborted", "AbortError"));
		if (signal.aborted) {
			// Keep a handler on the abandoned request so its late failure is not an unhandled rejection.
			p.catch(() => {});
			onAbort();
			return;
		}
		signal.addEventListener("abort", onAbort, { once: true });
		p.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
	});
}

function durations(chunk: Record<string, unknown>): Pick<ChatResponse, "loadDuration" | "promptEvalDuration" | "evalDuration"> {
	const num = (k: string) => {
		const v = chunk[k];
		return typeof v === "number" ? v : undefined;
	};
	const out: Pick<ChatResponse, "loadDuration" | "promptEvalDuration" | "evalDuration"> = {};
	const load = num("load_duration");
	const prompt = num("prompt_eval_duration");
	const evalD = num("eval_duration");
	if (load !== undefined) out.loadDuration = load;
	if (prompt !== undefined) out.promptEvalDuration = prompt;
	if (evalD !== undefined) out.evalDuration = evalD;
	return out;
}

function toWireMessage(m: ChatMessage): Record<string, unknown> {
	const out: Record<string, unknown> = { role: m.role, content: m.content };
	if (m.thinking) out.thinking = m.thinking;
	if (m.tool_calls?.length) out.tool_calls = m.tool_calls;
	if (m.role === "tool" && m.tool_name) out.tool_name = m.tool_name;
	if (m.images?.length) out.images = m.images;
	return out;
}

function fromWireMessage(m: Record<string, unknown>): ChatMessage {
	const out: ChatMessage = {
		role: "assistant",
		content: typeof m.content === "string" ? m.content : "",
	};
	if (typeof m.thinking === "string" && m.thinking) out.thinking = m.thinking;
	if (Array.isArray(m.tool_calls)) {
		const calls = (m.tool_calls as Record<string, unknown>[])
			.map(normalizeToolCall)
			.filter((c): c is ToolCall => c !== null);
		if (calls.length) out.tool_calls = calls;
	}
	return out;
}

export function normalizeToolCall(raw: Record<string, unknown>): ToolCall | null {
	const fn = (raw.function ?? raw) as Record<string, unknown>;
	const name = fn.name;
	if (typeof name !== "string" || !name) return null;
	let args = fn.arguments;
	if (typeof args === "string") {
		const text = args;
		try {
			args = text.trim() ? JSON.parse(text) : {};
		} catch {
			args = { [INVALID_ARGUMENTS]: text.slice(0, 300) };
		}
	}
	if (!args || typeof args !== "object" || Array.isArray(args)) args = {};
	return {
		id: typeof raw.id === "string" ? raw.id : undefined,
		function: { name, arguments: args as Record<string, unknown> },
	};
}

function extractError(text: string, status: number): string {
	try {
		const said = errorIn(JSON.parse(text));
		if (said !== null) return said;
	} catch {
		// not JSON
	}
	return text?.trim() ? `${status}: ${text.trim().slice(0, 300)}` : `Ollama returned HTTP ${status}`;
}

/** What a stream gave until the server went away. */
async function* whileItLasts(chunks: AsyncGenerator<Record<string, unknown>>): AsyncGenerator<Record<string, unknown>> {
	try {
		yield* chunks;
	} catch (err) {
		if (!(err instanceof BrokenStreamError)) throw err;
	}
}

/**
 * The end of a reply that the server never finished: "broken", when somebody has been reading it and may
 * keep what there is. To everyone else (a quiz, a summary) half an answer is none.
 */
function brokenOff(message: ChatMessage, req: ChatRequest): "broken" {
	if (req.onDelta && (message.content.trim() || message.tool_calls?.length)) return "broken";
	throw new OllamaError("The connection to the server ended in the middle of its answer. It may have crashed or run out of memory.");
}

/** Async iterator over newline-delimited JSON objects from a streaming body. */
export async function* ndjson(
	body: ReadableStream<Uint8Array>,
	signal?: AbortSignal,
): AsyncGenerator<Record<string, unknown>> {
	const reader = body.getReader();
	const decoder = new TextDecoder();
	let buffer = "";
	try {
		while (true) {
			const value = await readPiece(reader, signal);
			if (!value) break;
			buffer += decoder.decode(value, { stream: true });
			let idx: number;
			while ((idx = buffer.indexOf("\n")) >= 0) {
				const line = buffer.slice(0, idx).trim();
				buffer = buffer.slice(idx + 1);
				if (!line) continue;
				yield streamedObject(line);
			}
		}
		const rest = buffer.trim();
		if (rest) yield streamedObject(rest);
	} finally {
		reader.releaseLock();
	}
}

/** Ollama's canonical spelling: lower-case, without an explicit ":latest" tag. */
export function canonicalModelName(name: string): string {
	const n = name.trim().toLowerCase();
	return n.endsWith(":latest") ? n.slice(0, -":latest".length) : n;
}

/** A model Ollama lists but runs on its own servers ("gpt-oss:120b-cloud", "qwen3-coder:480b-cloud", "glm-4.6:cloud"). */
export function isCloudModel(name: string): boolean {
	return /[:-]cloud$/i.test(name.trim());
}

/** Same model under either spelling: "nomic-embed-text" is "nomic-embed-text:latest", which is how `ollama list` reports it. */
export function sameModel(a: string, b: string): boolean {
	return canonicalModelName(a) === canonicalModelName(b);
}

/** The smallest chat model the plugin is measured on, and the size of its file in bytes. */
const SMALLEST_MEASURED = { name: "qwen3.5:4b", size: 3.3e9 };

/**
 * A one-line warning when the chat model is only partly on the GPU (Ollama's /api/ps reports how
 * much of it is in VRAM), or undefined when all of it is, or none. A model that spills into system
 * RAM runs several times slower, and the usual cause is a context window too large for the card.
 * With nothing of it on a card there is no card to make it fit on: see `runsOnProcessor`.
 * `fileSize` is the size of the model's file, as the list of models has it: what is loaded has the
 * context window in it, so it says nothing about which of two models is the smaller one.
 */
export function placementWarning(running: RunningModel[], model: string, fileSize = 0): string | undefined {
	const m = running.find((r) => sameModel(r.name, model));
	if (!m || m.size <= 0 || m.sizeVram <= 0 || m.sizeVram >= m.size * 0.98) return undefined;
	const gb = (n: number) => (n / 1e9).toFixed(1);
	const now = m.contextLength;
	// Only what would change something is advised: a window smaller than the one in use, a model smaller than the one in use (when that is known).
	const windows = [32768, 16384].filter((n) => !now || n < now);
	const lower = windows.length === 2 ? t("placement.window.either") : windows.length === 1 ? t("placement.window", { n: windows[0] }) : "";
	const smaller = !sameModel(model, SMALLEST_MEASURED.name) && fileSize > SMALLEST_MEASURED.size;
	const advice = smaller ? (lower ? t("placement.windowOrModel", { window: lower, model: SMALLEST_MEASURED.name }) : t("placement.model", { model: SMALLEST_MEASURED.name })) : lower ? `${lower}.` : t("placement.others");
	return `${t("placement.partly", { model, onGpu: gb(m.sizeVram), size: gb(m.size), context: now ? ` ${t("placement.context", { k: Math.round(now / 1024) })}` : "" })} ${advice}`;
}

/** Whether the chat model is loaded with nothing of it on a graphics card: there is none, or Ollama cannot use it. */
export function runsOnProcessor(running: RunningModel[], model: string): boolean {
	const m = running.find((r) => sameModel(r.name, model));
	return m !== undefined && m.size > 0 && m.sizeVram <= 0;
}
