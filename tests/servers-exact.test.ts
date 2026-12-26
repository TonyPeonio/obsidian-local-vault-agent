import { describe, expect, it } from "vitest";
import { OllamaClient, OllamaError, normalizeToolCall, type ChatRequest, type ChatResponse } from "../src/ollama";
import { ThinkSplitter, ToolCallAccumulator, embeddingVectors, fromOpenAIChoice, modelContext, modelIds, openAIOptions, toOpenAIMessages, type Provider } from "../src/openai";
import { INVALID_ARGUMENTS, type ChatMessage, type OllamaToolSpec } from "../src/types";
import { each, markdown, type Random } from "./random";

/**
 * The talk with the model server, to the letter: what is sent, what is read out of the answer, and
 * what a refusal, a cut line or Stop leads to. Found by breaking the code on purpose
 * (docs/development.md, "Do the tests notice?"); servers.test.ts has the servers as a whole.
 */

const KINDS: Provider[] = ["ollama", "openai"];
/** How a request gets through: the page's own, Obsidian's, or Obsidian's older one that can only post. */
type Way = "fetch" | "plain" | "post";
interface Sent {
	way: Way;
	url: string;
	body: Record<string, unknown>;
	/** The header with the key, or null. */
	key: string | null;
}
interface Answer {
	status?: number;
	text: string | null;
}

/** A server that can be reached one way only (or none) and writes down every request, those that did not get through too. */
function server(kind: Provider, way: Way | "none", answer: (sent: Sent) => Answer, base = "http://s", apiKey?: string) {
	const sent: Sent[] = [];
	const take = (by: Way, url: string, body?: string, headers?: HeadersInit): Answer => {
		const s = { way: by, url, body: (body ? JSON.parse(body) : {}) as Record<string, unknown>, key: new Headers(headers).get("Authorization") };
		sent.push(s);
		if (sent.length > 9) throw new Error("asked again and again");
		if (by !== way) throw new TypeError("Failed to fetch");
		return answer(s);
	};
	const whole = async (by: Way, url: string, body?: string, headers?: Record<string, string>) => {
		const a = take(by, url, body, headers);
		return { status: a.status ?? 200, text: a.text ?? "" };
	};
	const client = new OllamaClient(
		() => base,
		(async (url: unknown, init?: RequestInit) => {
			const a = take("fetch", String(url), init?.body as string | undefined, init?.headers);
			return new Response(a.text, { status: a.status });
		}) as typeof fetch,
		way === "none" ? undefined : (url, body) => whole("post", url, body),
		way === "plain" ? (url, _method, body, headers) => whole("plain", url, body, headers) : undefined,
		() => ({ kind, apiKey }),
	);
	return { client, sent };
}

const chat = (c: OllamaClient, over: Partial<ChatRequest> = {}) => c.chat({ model: "m", messages: [{ role: "user", content: "hi" }], ...over });
/** An answer in the server's own stream format, a line for each of `chunks`. */
const lines = (kind: Provider, chunks: unknown[]) => chunks.map((c) => (kind === "ollama" ? `${JSON.stringify(c)}\n` : `data: ${JSON.stringify(c)}\n\n`)).join("");
const DONE: Record<Provider, string> = { ollama: '{"message":{"content":"ok"},"done":true}\n', openai: 'data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n' };
/** How a server says that the answer is whole. */
const END: Record<Provider, string> = { ollama: '{"done":true}\n', openai: "data: [DONE]\n\n" };
const TOOL: OllamaToolSpec = { type: "function", function: { name: "read_note", description: "d", parameters: { type: "object", properties: {} } } };

/** `text` in pieces of odd lengths. */
function pieces(r: Random, text: string): string[] {
	const out: string[] = [];
	for (let at = 0; at < text.length; ) out.push(text.slice(at, (at += 1 + r.below(12))));
	return out;
}

/** What a chat gives back for the stream `text`, and what the chat view was handed on the way. */
async function read(kind: Provider, text: string): Promise<{ reply: ChatResponse; deltas: unknown[] }> {
	const deltas: unknown[] = [];
	const reply = await chat(server(kind, "fetch", () => ({ text })).client, { onDelta: (d) => deltas.push(d) });
	return { reply, deltas };
}

describe("what a server is sent", () => {
	const sentTo = async (kind: Provider, over: Partial<ChatRequest>) => {
		const s = server(kind, "fetch", () => ({ text: DONE[kind] }));
		await chat(s.client, over);
		expect(s.sent).toHaveLength(1);
		return s.sent[0].body;
	};

	it("Ollama gets the pictures, the reasoning, the calls and the name of the tool that answered: without them the model is blind or loses the thread", async () => {
		const messages: ChatMessage[] = [
			{ role: "user", content: "look", images: ["AAA", "BBB"] },
			{ role: "assistant", content: "", thinking: "I need the note", tool_calls: [{ function: { name: "read_note", arguments: { path: "A.md" } } }] },
			{ role: "tool", content: "text of A", tool_name: "read_note" },
		];
		expect((await sentTo("ollama", { messages })).messages).toMatchObject(messages);
	});

	it.each(KINDS)("%s does not get what the chat keeps for itself: passages, cards and undo numbers would fill the window", async (kind) => {
		const kept = { cacheKey: "KEPT", found: { hits: ["KEPT"] }, said: { hits: ["KEPT"] }, quick: "KEPT", ok: "KEPT", changes: ["KEPT"], context: "KEPT", nudge: "KEPT", about: "KEPT" };
		const messages = (["user", "assistant", "tool"] as const).map((role) => ({ role, content: `from ${role}`, ...kept })) as unknown as ChatMessage[];
		const body = JSON.stringify(await sentTo(kind, { messages }));
		expect(body).toContain("from tool");
		expect(body).not.toContain("KEPT");
	});

	it("what is set is sent, and an empty setting is left out: Ollama refuses an empty keep-alive, the others an empty list of tools", async () => {
		const schema = { type: "object", properties: { q: { type: "string" } } };
		expect(await sentTo("ollama", { tools: [TOOL], keep_alive: "30m", format: "json", think: false, options: { num_ctx: 8192 } })).toMatchObject({ stream: true, tools: [TOOL], keep_alive: "30m", format: "json", think: false, options: { num_ctx: 8192 } });
		expect((await sentTo("ollama", { format: schema })).format).toEqual(schema);
		const bare = await sentTo("ollama", { tools: [], keep_alive: "" });
		for (const key of ["tools", "keep_alive", "format", "think"]) expect(bare, key).not.toHaveProperty(key);
		expect(await sentTo("openai", { tools: [TOOL] })).toMatchObject({ tools: [TOOL] });
		expect(await sentTo("openai", { tools: [] })).not.toHaveProperty("tools");
	});

	it("an OpenAI-compatible server is asked to stream and to count its tokens: else no word is seen until the end, nor how full the window is", async () => {
		expect(await sentTo("openai", {})).toMatchObject({ stream: true, stream_options: { include_usage: true } });
	});

	it("every setting of the model reaches such a server under its own name, a zero too", () => {
		expect(openAIOptions({ temperature: 0, top_p: 0.8, presence_penalty: 1.5, num_predict: 512, top_k: 20 })).toEqual({ temperature: 0, top_p: 0.8, presence_penalty: 1.5, max_tokens: 512, top_k: 20 });
		expect(openAIOptions({ temperature: 0.3, top_p: 0, presence_penalty: 0, top_k: 0 })).toEqual({ temperature: 0.3, top_p: 0, presence_penalty: 0, top_k: 0 });
		expect(JSON.stringify([openAIOptions({}), openAIOptions()])).toBe("[{},{}]");
	});

	it("a download is asked for as a stream: else the bar stands still until the model is there", async () => {
		const s = server("ollama", "fetch", () => ({ text: '{"status":"success"}\n' }));
		await s.client.pull("qwen3.5:4b", () => {});
		expect(s.sent).toMatchObject([{ way: "fetch", url: "http://s/api/pull", body: { model: "qwen3.5:4b", stream: true } }]);
	});

	it.each(["fetch", "plain"] as const)("the key goes with every request by %s, or a server that wants one answers none; it stands in a header only, and in no error", async (way) => {
		const answers = server("openai", way, (x) => ({ text: x.url.endsWith("/chat/completions") ? (way === "plain" ? "{}" : DONE.openai) : '{"data":[{"id":"m","index":0,"embedding":[1]}]}' }), "http://s/v1", "SECRET");
		await answers.client.listModels();
		await answers.client.embed("m", ["x"]);
		await answers.client.loadedContext("m");
		await chat(answers.client);
		expect(answers.sent.length).toBeGreaterThan(3);
		for (const x of answers.sent) expect([x.url, x.key]).toEqual([x.url, "Bearer SECRET"]);
		expect(JSON.stringify(answers.sent.map((x) => [x.url, x.body]))).not.toContain("SECRET");
		for (const to of [way, "none"] as const) {
			const c = server("openai", to, () => ({ status: 401, text: '{"error":"wrong key"}' }), "http://s/v1", "SECRET").client;
			for (const ask of [() => chat(c), () => c.listModels(), () => c.embed("m", ["x"])]) await expect(ask()).rejects.toThrow(/^(?![^]*SECRET)/);
		}
	});

	it("slashes at the end of the address do not end up in the middle of it", async () => {
		const s = server("ollama", "plain", () => ({ text: '{"models":[]}' }), "http://s//");
		await s.client.listModels();
		expect(s.sent.map((x) => x.url)).toEqual(["http://s/api/tags"]);
	});

	it.each([
		["http://s/v1", "http://s/api/v0/models"],
		["http://s/V1/", "http://s/api/v0/models"],
		["http://s/v1/lm/v1", "http://s/v1/lm/api/v0/models"],
	])("LM Studio at %s is asked for the size of its window at %s", async (base, own) => {
		const s = server("openai", "plain", (x) => ({ text: x.url === own ? '{"data":[{"id":"m","loaded_context_length":4096}]}' : '{"data":[{"id":"m"}]}' }), base);
		expect(await s.client.serverContext("m")).toBe(4096);
	});

	it("Ollama's own questions are not put to another server, nor the other's to Ollama", async () => {
		const other = server("openai", "plain", () => ({ status: 404, text: "no such route" }));
		expect(await other.client.ps()).toEqual([]);
		// It does not say what a model can do: tools are assumed, seeing is not.
		const can = await other.client.showCapabilities("m");
		expect(can).toContain("tools");
		expect(can).not.toContain("vision");
		expect(other.sent).toEqual([]);
		const ollama = server("ollama", "plain", () => ({ text: '{"data":[{"id":"m","meta":{"n_ctx":2048}}]}' }));
		expect(await ollama.client.serverContext("m")).toBeUndefined();
		expect(ollama.sent).toEqual([]);
	});

	it("the window another server had says nothing once Ollama is chosen at the same address", async () => {
		let kind: Provider = "openai";
		const c = new OllamaClient(() => "http://s", undefined, undefined, async () => ({ status: 200, text: '{"data":[{"id":"m","meta":{"n_ctx":2048}}]}' }), () => ({ kind }));
		expect(await c.loadedContext("m")).toBe(2048);
		kind = "ollama";
		expect([c.knownContext("m"), await c.loadedContext("m")]).toEqual([undefined, undefined]);
	});
});

describe("the conversation, as an OpenAI-compatible server wants it", () => {
	const call = (name: string, id?: string) => ({ ...(id ? { id } : {}), function: { name, arguments: {} } });
	/** Of each result, the call it is said to answer. */
	const answered = (calls: ReturnType<typeof call>[], results: Partial<ChatMessage>[]) => {
		const out = toOpenAIMessages([{ role: "assistant", content: "", tool_calls: calls }, ...results.map((r): ChatMessage => ({ role: "tool", content: "", ...r }))]);
		const asked = out[0].tool_calls as { id: string; function: { name: string } }[];
		return out.slice(1).map((m) => asked.find((c) => c.id === m.tool_call_id)?.function.name);
	};

	it.each<[string, ReturnType<typeof call>[], Partial<ChatMessage>[], (string | undefined)[]]>([
		["results without a number, in the order of the calls", [call("a"), call("b"), call("c")], [{}, {}, {}], ["a", "b", "c"]],
		["results in another order, by their numbers", [call("a", "1"), call("b", "2")], [{ tool_call_id: "2" }, { tool_call_id: "1" }], ["b", "a"]],
		["a number nobody gave, as in a chat begun with another server", [call("a", "1"), call("b", "2")], [{ tool_call_id: "9" }, { tool_call_id: "8" }], ["a", "b"]],
		["one with a number and one without", [call("a", "1"), call("b", "2")], [{ tool_call_id: "1" }, {}], ["a", "b"]],
		["one number for all", [call("a", "0"), call("b", "0"), call("c", "0")], [{ tool_call_id: "0" }, { tool_call_id: "0" }, { tool_call_id: "0" }], ["a", "b", "c"]],
		["one number for two, which a call without one would get", [call("a", "call_0"), call("b", "call_0"), call("c")], [{ tool_call_id: "call_0" }, { tool_call_id: "call_0" }, {}], ["a", "b", "c"]],
	])("%s: each result stands under its own call, not under another note's", (_name, calls, results, names) => {
		expect(answered(calls, results)).toEqual(names);
	});

	it("a call that was not made (Stop, or the model repeated itself) has a result all the same, before the next message: such a server refuses the chat otherwise", () => {
		const made = toOpenAIMessages([
			{ role: "assistant", content: "", tool_calls: [call("a", "1"), call("b", "2"), call("c", "3")] },
			{ role: "tool", content: "one", tool_call_id: "1" },
			{ role: "user", content: "Go on" },
			{ role: "assistant", content: "", tool_calls: [call("d", "4")] },
		]);
		expect(made.map((m) => [m.role, m.tool_call_id, m.role === "tool" ? m.content : undefined])).toEqual([
			["assistant", undefined, undefined],
			["tool", "1", "one"],
			["tool", "2", "Not executed."],
			["tool", "3", "Not executed."],
			["user", undefined, undefined],
			["assistant", undefined, undefined],
			["tool", "4", "Not executed."],
		]);
	});

	it("a result whose call is gone still has a number of its own: without one the whole chat is refused", () => {
		const ids = toOpenAIMessages([{ role: "tool", content: "x" }, { role: "tool", content: "y" }]).map((m) => m.tool_call_id);
		expect(new Set(ids).size).toBe(2);
		for (const id of ids) expect(id).toMatch(/^[\w-]+$/);
	});

	it("an answer without calls has a text, an empty one too, and no empty list of calls", () => {
		expect(toOpenAIMessages([{ role: "assistant", content: "" }, { role: "assistant", content: "Yes", tool_calls: [] }])).toEqual([
			{ role: "assistant", content: "" },
			{ role: "assistant", content: "Yes" },
		]);
	});
});

describe("a server that refuses", () => {
	const ASK: Record<string, (c: OllamaClient) => Promise<unknown>> = {
		"a question": (c) => chat(c),
		"the list of models": (c) => c.listModels(),
		"embeddings": (c) => c.embed("m", ["x"]),
		"a download": (c) => c.pull("m", () => {}),
	};
	const ROWS: [string, Provider, Way][] = [
		["a question", "ollama", "fetch"],
		["a question", "ollama", "post"],
		["a question", "openai", "fetch"],
		["a question", "openai", "plain"],
		["a question", "openai", "post"],
		["a download", "ollama", "fetch"],
		...["the list of models", "embeddings"].flatMap((what) => KINDS.flatMap((kind) => (["fetch", "plain", "post"] as const).map((way): [string, Provider, Way] => [what, kind, way]))),
	];
	const error = async (p: Promise<unknown>): Promise<OllamaError> => {
		const err: unknown = await p.then(
			() => new Error("nothing was refused"),
			(e) => e,
		);
		expect(err).toBeInstanceOf(OllamaError);
		return err as OllamaError;
	};

	it.each(ROWS)("%s (%s, by %s): its own words and number are the error, and it is not asked a second time", async (what, kind, way) => {
		const refused = async (status: number, text: string) => {
			const s = server(kind, way, () => ({ status, text }));
			const err = await error(ASK[what](s.client));
			expect(err.status).toBe(status);
			expect(s.sent.filter((x) => x.way === way)).toHaveLength(1);
			expect(s.sent.at(-1)?.way).toBe(way);
			return err.message;
		};
		expect(await refused(400, '{"error":"the model is busy"}')).toBe("the model is busy");
		expect(await refused(502, "\n bad gateway \n")).toBe("502: bad gateway");
		// No words at all: the number says something, "502: " looks like a fault of the plugin.
		const silent = await refused(502, " \n");
		expect(silent).toContain("502");
		expect(silent.trim()).not.toMatch(/:$/);
		// A whole web page is no message for a notice.
		const page = await refused(500, `<html>${"<p>Internal error</p>".repeat(300)}`);
		expect(page).toMatch(/^500: <html>/);
		expect(page.length).toBeLessThan(1000);
	});

	it.each(ROWS)("%s (%s, by %s): the words are found where OpenAI's format has them as well", async (what, kind, way) => {
		const said = '{"error":{"message":"model not loaded","type":"x","code":null}}';
		for (const status of [400, 404, 500, 503]) {
			const err = await error(ASK[what](server(kind, way, () => ({ status, text: said })).client));
			expect([err.status, err.message]).toEqual([status, "model not loaded"]);
		}
	});

	it.each(["fetch", "plain", "post"] as const)("the switch for thinking (by %s): the question goes out again without it, and never with it after that", async (way) => {
		const s = server("openai", way, ({ body }) =>
			body.chat_template_kwargs ? { status: 400, text: '{"error":{"message":"Unrecognized request argument supplied: chat_template_kwargs"}}' } : way === "fetch" ? { text: DONE.openai } : { text: '{"choices":[{"message":{"content":"ok"}}]}' },
		);
		for (const think of [false, true]) expect((await chat(s.client, { think })).message.content).toBe("ok");
		expect(s.sent.filter((x) => x.way === way).map((x) => x.body.chat_template_kwargs !== undefined)).toEqual([true, false, false]);
	});

	it.each(["fetch", "plain", "post"] as const)("a refusal for another reason (by %s) is told, and not taken for one of that switch", async (way) => {
		const s = server("openai", way, () => ({ status: 400, text: '{"error":{"message":"The prompt is too long"}}' }));
		expect((await error(chat(s.client, { think: false }))).message).toBe("The prompt is too long");
		expect(s.sent.filter((x) => x.way === way)).toHaveLength(1);
	});

	it("an answer by Obsidian's older way that is an error or a web page is told as such, not shown as an empty answer", async () => {
		for (const kind of KINDS) {
			expect((await error(chat(server(kind, "post", () => ({ text: '{"error":"boom"}' })).client))).message, kind).toBe("boom");
			expect((await error(chat(server(kind, "post", () => ({ text: "<html>" })).client))).message, kind).toContain("<html>");
			expect((await error(server(kind, "post", () => ({ text: "<html>" })).client.embed("m", ["x"]))).message, kind).toContain("<html>");
		}
	});

	it("an error in a reply that says 200 is told in the server's words, without quotes or brackets", async () => {
		const said = async (text: string) => (await error(server("openai", "plain", () => ({ text })).client.listModels())).message;
		expect(await said('{"error":"no such route"}')).toBe("no such route");
		expect(await said('{"error":{"message":"no such route","code":404}}')).toBe("no such route");
		expect((await said(`<html>${"x".repeat(5000)}`)).length).toBeLessThan(1000);
	});

	it.each(KINDS)("%s: an error in the middle of an answer ends it, and is not taken for a short answer", async (kind) => {
		const start = kind === "ollama" ? { message: { content: "Hal" } } : { choices: [{ delta: { content: "Hal" } }] };
		const after = (e: unknown) => error(chat(server(kind, "fetch", () => ({ text: lines(kind, [start, { error: e }]) })).client));
		expect((await after("out of memory")).message).toBe("out of memory");
		expect((await after({ message: "context too long", code: 400 })).message).toContain("context too long");
	});

	it("a download that breaks off says why", async () => {
		const after = (e: unknown) => error(server("ollama", "fetch", () => ({ text: lines("ollama", [{ status: "pulling" }, { error: e }]) })).client.pull("m", () => {}));
		expect((await after("no space left")).message).toBe("no space left");
		expect((await after({ message: "file does not exist" })).message).toContain("file does not exist");
	});

	// The agent asks once more after these words (`isTransient` in agent.ts).
	it.each([...KINDS.map((kind): [string, Provider] => ["a question", kind]), ["a download", "ollama"] as [string, Provider]])("%s (%s) that gets an answer without a body is an error, not an empty answer", async (what, kind) => {
		expect((await error(ASK[what](server(kind, "fetch", () => ({ text: null })).client))).message).toMatch(/empty response body/);
	});

	it.each(ROWS.filter((r) => r[2] === "fetch"))("%s (%s, by %s) where nothing listens: the error names the address and keeps the reason", async (what, kind) => {
		const { message } = await error(ASK[what](server(kind, "none", () => ({ text: "" })).client));
		expect(message).toContain("http://s");
		expect(message).toContain("Failed to fetch");
	});

	const REFUSED_FORMAT = "'response_format.type' must be 'json_schema' or 'text'";
	it.each<[string, Partial<ChatRequest>, number, string]>([
		["a format that was not asked for", {}, 400, REFUSED_FORMAT],
		["a fault of the server's own that names the format", { format: "json" }, 500, REFUSED_FORMAT],
		["an unknown field when the thinking switch was not sent", {}, 400, "Unrecognized request argument supplied: top_k"],
		["a fault of the server's own that names a field", { think: false }, 500, "unknown field in template"],
	])("the same question is not asked again and again: %s", async (_name, over, status, text) => {
		const s = server("openai", "fetch", () => ({ status, text: JSON.stringify({ error: text }) }));
		expect(await error(chat(s.client, over))).toMatchObject({ message: text, status });
		expect(s.sent).toHaveLength(1);
	});
});

describe("Stop", () => {
	it.each(KINDS)("a question to %s that was stopped is not sent a second time another way", async (kind) => {
		const stop = new AbortController();
		let second = 0;
		const other = async () => {
			second++;
			return { status: 200, text: "{}" };
		};
		const stopped = (() => {
			stop.abort();
			return Promise.reject(new DOMException("Aborted", "AbortError"));
		}) as typeof fetch;
		await expect(chat(new OllamaClient(() => "http://s", stopped, other, other, () => ({ kind })), { signal: stop.signal })).rejects.toMatchObject({ name: "AbortError" });
		expect(second).toBe(0);
	});

	// A late failure that nobody waits for any more would be an unhandled rejection, which fails the run.
	it.each<[string, () => Promise<never>]>([
		["never answers", () => new Promise(() => {})],
		["fails later", () => Promise.reject(new Error("late"))],
	])("pressed as the second way begins, it frees the chat at once, also when that request %s", async (_name, late) => {
		for (const kind of KINDS) {
			const stop = new AbortController();
			const down = (() => Promise.reject(new TypeError("Failed to fetch"))) as typeof fetch;
			const post = () => {
				stop.abort();
				return late();
			};
			await expect(chat(new OllamaClient(() => "http://s", down, post, undefined, () => ({ kind })), { signal: stop.signal }), kind).rejects.toMatchObject({ name: "AbortError" });
		}
	});

	describe.each(KINDS)("when the connection to %s breaks in the middle of an answer", (kind) => {
		const delta = (content: string) => lines(kind, [kind === "ollama" ? { message: { content } } : { choices: [{ delta: { content } }] }]);
		const two = delta("The gantry uses ") + delta("two GT2 ");
		const broken = (text: string, failing = false) =>
			new OllamaClient(
				() => "http://s",
				(async () => {
					const left = [text];
					return new Response(new ReadableStream<Uint8Array>({ pull: (c) => (left.length ? c.enqueue(new TextEncoder().encode(left.shift())) : failing ? c.error(new TypeError("network error")) : c.close()) }));
				}) as unknown as typeof fetch,
				undefined,
				undefined,
				() => ({ kind }),
			);

		it.each([["between two pieces", two, false], ["in a piece", two + delta("belts").slice(0, 25), false], ["with an error", two, true]] as const)("%s, what was written is kept and marked", async (_where, text, failing) => {
			const reply = await chat(broken(text, failing), { onDelta: () => undefined });
			expect([reply.message.content, reply.doneReason]).toEqual(["The gantry uses two GT2 ", "broken"]);
			// Half a quiz question or half a summary is of no use to anyone.
			await expect(chat(broken(text, failing))).rejects.toThrow("in the middle of its answer");
		});

		it("before the first word, that is said in plain words", async () => {
			for (const failing of [false, true]) await expect(chat(broken("", failing), { onDelta: () => undefined })).rejects.toThrow("in the middle of its answer");
		});
	});

	it.each(KINDS)("while %s works out the meaning of a text (a search, or the model still loading): the wait ends at once, whichever way it was asked", async (kind) => {
		const down = (() => Promise.reject(new TypeError("Failed to fetch"))) as typeof fetch;
		const never = () => new Promise<{ status: number; text: string }>(() => {});
		for (const way of ["plain", "post"] as const) {
			const stop = new AbortController();
			const c = new OllamaClient(() => "http://s", down, way === "post" ? never : undefined, way === "plain" ? never : undefined, () => ({ kind }));
			const asked = c.embed("m", ["x"], stop.signal);
			setTimeout(() => stop.abort(), 5);
			await expect(asked, way).rejects.toMatchObject({ name: "AbortError" });
		}
	});

	it.each(KINDS)("in the middle of an answer from %s: nothing more is written, and the server is told to stop", async (kind) => {
		const stop = new AbortController();
		let told = false;
		const line = new TextEncoder().encode(lines(kind, [kind === "ollama" ? { message: { content: "a" } } : { choices: [{ delta: { content: "a" } }] }]));
		// Long, not endless: a chat that does not stop has to fail here, not hang.
		let left = 200;
		const long = new ReadableStream<Uint8Array>({ pull: (c) => (left-- > 0 ? c.enqueue(line) : c.close()), cancel: () => void (told = true) });
		const c = new OllamaClient(() => "http://s", (async () => new Response(long)) as unknown as typeof fetch, undefined, undefined, () => ({ kind }));
		let got = "";
		const onDelta = (d: { content?: string }) => {
			got += d.content ?? "";
			if (got.length === 3) stop.abort();
		};
		await expect(chat(c, { signal: stop.signal, onDelta })).rejects.toMatchObject({ name: "AbortError" });
		expect([got, told]).toEqual(["aaa", true]);
	});
});

describe("an answer that arrives in pieces", () => {
	it.each(KINDS)("of %s is what the model wrote, wherever the network cuts it: in a letter, a line end, between blank lines", (kind) =>
		each(80, async (r) => {
			const text = markdown(r, 6);
			const end = r.pick(["\n", "\r\n", "\n\n", "\r\n\r\n"]);
			const chunks = pieces(r, text).map((p) => lines(kind, [kind === "ollama" ? { message: { content: p } } : { choices: [{ delta: { content: p } }] }]).trim());
			chunks.push(END[kind].trim());
			const bytes = new TextEncoder().encode(`${r.pick(["", end])}${chunks.join(end)}${r.pick(["", end, `${end}  `])}`);
			let at = 0;
			const body = new ReadableStream<Uint8Array>({ pull: (c) => (at < bytes.length ? c.enqueue(bytes.slice(at, (at += 1 + r.below(40)))) : c.close()) });
			const deltas: { content?: string }[] = [];
			const client = new OllamaClient(() => "http://s", (async () => new Response(body)) as unknown as typeof fetch, undefined, undefined, () => ({ kind }));
			const reply = await chat(client, { onDelta: (d) => deltas.push(d) });
			expect(reply.message.content).toBe(text);
			expect(deltas.map((d) => d.content).join("")).toBe(text);
		}));

	it("the model's reasoning between its tags is told from the answer, wherever it is cut", () =>
		each(400, (r) => {
			const bits = ["<", "</", "</thi", "think>", "<think>", "k", " ", "\n", "so 2 < 3", "</b>", "日本", "</think>"];
			const text = () => r.many(0, 8, () => r.pick(bits)).join("");
			const thought = text().split("</think>").join("?");
			const answer = text();
			const fed = (whole: string) => {
				const s = new ThinkSplitter();
				const parts = [...pieces(r, whole).map((p) => s.feed(p)), s.flush()];
				return { content: parts.map((p) => p.content).join(""), thinking: parts.map((p) => p.thinking).join("") };
			};
			const split = fed(`${r.pick(["", "\n", " \n\n"])}<think>${thought}</think>${r.pick(["", "\n\n", " "])}${answer}`);
			expect(split.thinking).toBe(thought);
			// Blank lines between the two belong to neither.
			expect(split.content.trimStart()).toBe(answer.trimStart());
			// Never closed: all of it is reasoning, half a closing tag at the end too.
			expect(fed(`<think>${thought}`)).toEqual({ content: "", thinking: thought });
			// Not opened at the start: all of it is the answer, half an opening tag too.
			if (!answer.trimStart().startsWith("<think>")) expect(fed(answer)).toEqual({ content: answer, thinking: "" });
		}));

	it.each(KINDS)("two answers of %s at the same time, a chat and an overview in the background, stay apart", async (kind) => {
		const stream = (who: string) => {
			const args = (part: string) => (kind === "ollama" ? { message: { tool_calls: [{ function: { name: `tool_${who}`, arguments: { path: who } } }] } } : { choices: [{ delta: { tool_calls: [{ index: 0, function: part ? { arguments: part } : { name: `tool_${who}` } }] } }] });
			const words = Array.from({ length: 20 }, (_, i) => `${who}${i} `);
			const delta = (d: object) => (kind === "ollama" ? { message: d } : { choices: [{ delta: d }] });
			const chunks = [delta(kind === "ollama" ? { thinking: `about ${who}` } : { content: `<think>about ${who}` }), ...(kind === "ollama" ? [] : [delta({ content: "</think>" })]), ...words.map((content) => delta({ content })), args(""), ...(kind === "ollama" ? [] : [args('{"path":'), args(`"${who}"}`)])];
			const left = [...chunks.map((c) => lines(kind, [c])), END[kind]].map((c) => new TextEncoder().encode(c));
			return { body: new ReadableStream<Uint8Array>({ pull: (c) => (left.length ? c.enqueue(left.shift()) : c.close()) }), text: words.join("") };
		};
		const both = { a: stream("a"), b: stream("b") };
		const c = new OllamaClient(() => "http://s", (async (_url: unknown, init: RequestInit) => new Response(both[(JSON.parse(String(init.body)) as { model: "a" | "b" }).model].body)) as unknown as typeof fetch, undefined, undefined, () => ({ kind }));
		const replies = await Promise.all((["a", "b"] as const).map((model) => chat(c, { model })));
		expect(replies.map((x) => x.message)).toMatchObject((["a", "b"] as const).map((who) => ({ content: both[who].text, thinking: `about ${who}`, tool_calls: [{ function: { name: `tool_${who}`, arguments: { path: who } } }] })));
	});

	it("the blank lines behind the closing tag are no part of the answer, whichever piece they come in", () => {
		for (const cut of [["<think>a</think>\n\nYes. \n\nNo."], ["<think>a</think>", "\n\n", "Yes. ", "\n\nNo."], ["<think>a</th", "ink>\n", "\nYes.", " \n", "\nNo."], [..."<think>a</think>\n\nYes. \n\nNo."]]) {
			const s = new ThinkSplitter();
			const parts = [...cut.map((p) => s.feed(p)), s.flush()];
			expect(parts.map((p) => p.content).join(""), JSON.stringify(cut)).toBe("Yes. \n\nNo.");
			expect(parts.map((p) => p.thinking).join("")).toBe("a");
		}
	});

	it("is shown as it comes: only what may still become a tag waits", () => {
		const s = new ThinkSplitter();
		expect(s.feed("Yes")).toEqual({ content: "Yes", thinking: "" });
		const t = new ThinkSplitter();
		t.feed("<think>");
		expect(t.feed("so")).toEqual({ content: "", thinking: "so" });
	});
});

describe("what is read out of an answer", () => {
	it("of Ollama: text, reasoning, calls and counts; what is empty or has no name is left out", async () => {
		const { reply, deltas } = await read(
			"ollama",
			lines("ollama", [
				{ message: { role: "assistant", content: "", thinking: "hm" } },
				{},
				{ message: { content: "Hi", thinking: "" } },
				{ message: { content: null, thinking: null, tool_calls: [{ function: { arguments: {} } }, { function: { name: "read_note", arguments: { path: "A" } } }] } },
				{ message: { content: "" }, done: true, done_reason: "length", prompt_eval_count: 12, eval_count: 3, eval_duration: 5, prompt_eval_duration: 6, load_duration: 7 },
			]),
		);
		expect(reply).toEqual({
			message: { role: "assistant", content: "Hi", thinking: "hm", tool_calls: [{ function: { name: "read_note", arguments: { path: "A" } } }] },
			doneReason: "length",
			promptTokens: 12,
			completionTokens: 3,
			evalDuration: 5,
			promptEvalDuration: 6,
			loadDuration: 7,
		});
		expect(deltas).toEqual([{ thinking: "hm" }, { content: "Hi" }]);
		expect((await read("ollama", lines("ollama", [{ message: { content: "Hi", tool_calls: [] } }]))).reply.message).toEqual({ role: "assistant", content: "Hi" });
	});

	it("of Ollama in one piece (the page's own requests are blocked): the same, and nothing made up from values of another kind", async () => {
		const get = async (json: unknown) => {
			const s = server("ollama", "post", () => ({ text: JSON.stringify(json) }));
			const deltas: unknown[] = [];
			const reply = await chat(s.client, { onDelta: (d) => deltas.push(d) });
			expect(s.sent.at(-1)).toMatchObject({ way: "post", url: "http://s/api/chat", body: { stream: false } });
			return { reply, deltas };
		};
		const full = await get({ message: { content: null, thinking: "hm", tool_calls: [{ function: { arguments: {} } }, { function: { name: "read_note", arguments: '{"path":"A"}' } }] }, done_reason: "length", prompt_eval_count: 12, eval_count: 3, eval_duration: 5, prompt_eval_duration: 6, load_duration: 7 });
		expect(full.reply).toEqual({
			message: { role: "assistant", content: "", thinking: "hm", tool_calls: [{ function: { name: "read_note", arguments: { path: "A" } } }] },
			doneReason: "length",
			promptTokens: 12,
			completionTokens: 3,
			evalDuration: 5,
			promptEvalDuration: 6,
			loadDuration: 7,
		});
		const odd = await get({ message: { content: "Hi", thinking: 7, tool_calls: [{}] }, done_reason: 1, prompt_eval_count: "12", eval_count: "3", eval_duration: "5" });
		expect(odd.reply).toEqual({ message: { role: "assistant", content: "Hi" } });
		expect(odd.deltas).toMatchObject([{ content: "Hi" }]);
		expect((await get({})).reply).toEqual({ message: { role: "assistant", content: "" } });
	});

	const say = (delta: unknown, more: object = {}) => ({ choices: [{ delta, ...more }] });
	it.each<[string, unknown[], Partial<ChatResponse>, unknown[]]>([
		["a first part with a role and no text", [say({ role: "assistant", content: null }), say({ content: "" }), say({ content: "Hi" })], { message: { role: "assistant", content: "Hi" } }, [{ content: "Hi" }]],
		["reasoning in llama.cpp's field", [say({ content: null, reasoning_content: "hm" }), say({ reasoning_content: "", content: "Hi" })], { message: { role: "assistant", content: "Hi", thinking: "hm" } }, [{ thinking: "hm" }, { content: "Hi" }]],
		["reasoning in vLLM's field", [say({ reasoning: "hm" }), say({ reasoning: null, content: "Hi" })], { message: { role: "assistant", content: "Hi", thinking: "hm" } }, [{ thinking: "hm" }, { content: "Hi" }]],
		["the same reasoning in both is read once", [say({ reasoning_content: "hm", reasoning: "hm" })], { message: { role: "assistant", content: "", thinking: "hm" } }, [{ thinking: "hm" }]],
		["one of the two fields empty, the other filled", [say({ reasoning_content: "", reasoning: "h" }), say({ reasoning_content: null, reasoning: "m" })], { message: { role: "assistant", content: "", thinking: "hm" } }, [{ thinking: "h" }, { thinking: "m" }]],
		["a reply that ends on a sign that could have begun a tag", [say({ content: "<" })], { message: { role: "assistant", content: "<" } }, [{ content: "<" }]],
		["the reason for the end and the counts", [say({ content: "Hi" }, { finish_reason: null }), { ...say({}, { finish_reason: "length" }), usage: null }, { choices: [], usage: { prompt_tokens: 12, completion_tokens: 3 } }], { message: { role: "assistant", content: "Hi" }, doneReason: "length", promptTokens: 12, completionTokens: 3 }, [{ content: "Hi" }]],
		["times without the one for writing are no measurement", [{ ...say({ content: "Hi" }), timings: { prompt_ms: 5, predicted_n: 4 } }], { message: { role: "assistant", content: "Hi" } }, [{ content: "Hi" }]],
		["an empty list of calls is no call", [say({ content: "Hi", tool_calls: [] })], { message: { role: "assistant", content: "Hi" } }, [{ content: "Hi" }]],
	])("of an OpenAI-compatible server: %s", async (_name, chunks, reply, deltas) => {
		expect(await read("openai", `${lines("openai", chunks)}data: [DONE]\n\n`)).toEqual({ reply, deltas });
	});

	it.each(["plain", "post"] as const)("of such a server in one piece (by %s): asked without streaming, which could not be read", async (way) => {
		const s = server("openai", way, () => ({ text: '{"choices":[{"message":{"content":"Hi","reasoning_content":"hm"}}],"usage":{"prompt_tokens":12,"completion_tokens":3}}' }));
		expect(await chat(s.client)).toMatchObject({ message: { role: "assistant", content: "Hi", thinking: "hm" }, promptTokens: 12, completionTokens: 3 });
		const { body } = s.sent.at(-1)!;
		expect(body.stream).toBe(false);
		// Servers refuse this one when nothing is streamed.
		expect(body).not.toHaveProperty("stream_options");
	});

	it.each(["fetch", "plain", "post"] as const)("of the others in one piece (by %s): why it ended, its reasoning and its times, as in a stream", async (way) => {
		const say = async (choice: unknown, more = {}) => {
			const deltas: { content?: string; thinking?: string }[] = [];
			const s = server("openai", way, () => ({ text: JSON.stringify({ choices: [choice], ...more }) }));
			if (way === "fetch") {
				// A server that ignores `stream` answers with one JSON object.
				const text = JSON.stringify({ choices: [choice], ...more });
				const c = new OllamaClient(() => "http://s", (async () => new Response(text, { headers: { "content-type": "application/json" } })) as unknown as typeof fetch, undefined, undefined, () => ({ kind: "openai" }));
				return { reply: await chat(c, { onDelta: (d) => deltas.push(d) }), deltas };
			}
			return { reply: await chat(s.client, { onDelta: (d) => deltas.push(d) }), deltas };
		};
		// Cut off at the limit: the chat says so only when it is told.
		expect((await say({ message: { content: "The first ha" }, finish_reason: "length" })).reply.doneReason).toBe("length");
		const inline = await say({ message: { content: "<think>hm</think>\n\nYes." }, finish_reason: "stop" });
		expect(inline.reply.message).toEqual({ role: "assistant", content: "Yes.", thinking: "hm" });
		expect(inline.deltas).toEqual([{ content: "Yes.", thinking: "hm" }]);
		for (const field of ["reasoning", "reasoning_content"]) expect((await say({ message: { content: "Yes.", [field]: "hm" } })).reply.message).toEqual({ role: "assistant", content: "Yes.", thinking: "hm" });
		const timed = (await say({ message: { content: "Yes." } }, { timings: { prompt_ms: 2, predicted_ms: 3, predicted_n: 7 } })).reply;
		expect([timed.promptEvalDuration, timed.evalDuration, timed.completionTokens]).toEqual([2e6, 3e6, 7]);
	});

	it("without anyone watching (an overview, a picture, a quiz) reasoning ends no answer", async () => {
		const ollama = server("ollama", "fetch", () => ({ text: lines("ollama", [{ message: { thinking: "hm" } }, { message: { content: "Hi" } }]) + END.ollama }));
		const openai = server("openai", "fetch", () => ({ text: lines("openai", [say({ reasoning: "hm" }), say({ content: "Hi" })]) + END.openai }));
		for (const { client } of [ollama, openai]) expect((await chat(client)).message).toEqual({ role: "assistant", content: "Hi", thinking: "hm" });
	});

	it.each([[{}], [{ choices: [] }], [{ choices: null }], [{ choices: [{}] }], [{ choices: [{ message: { content: null, reasoning_content: null, tool_calls: null } }] }], [{ choices: [{ message: { content: "", reasoning_content: "", tool_calls: [] } }] }], [{ choices: [{ message: { content: 7, reasoning_content: 7, tool_calls: "x" } }] }]])("a whole answer with nothing in it is an empty one, not a crash: %j", (json) => {
		expect(fromOpenAIChoice(json)).toEqual({ role: "assistant", content: "" });
	});
});

describe("a tool call put together from its pieces", () => {
	const joined = (...deltas: unknown[]) => {
		const acc = new ToolCallAccumulator();
		for (const d of deltas) acc.add(d);
		return acc.calls().map((c) => [c.id, c.function.name, c.function.arguments]);
	};
	const part = (index: number | undefined, id: string | undefined, name?: string, args?: string) => ({ index, id, function: { name, arguments: args } });

	it("each piece goes to the call it is numbered for, and the calls are made in their order", () => {
		const out = [["x", "read_note", { path: "A" }], ["y", "edit_note", { path: "B" }], ["z", "move_note", { path: "C" }]];
		expect(joined([part(0, "x", "read_note", '{"path":')], [part(1, "y", "edit_note", '{"path":')], [part(0, undefined, undefined, '"A"}')], [part(1, undefined, undefined, '"B"}')], [part(2, "z", "move_note", '{"path":"C"}')])).toEqual(out);
		expect(joined([part(2, "z", "move_note", '{"path":"C"}')], [part(0, "x", "read_note", '{"path":"A"}')], [part(1, "y", "edit_note", '{"path":"B"}')])).toEqual(out);
	});

	it("without numbers their places in the list count: two notes are not read as one", () => {
		expect(joined([part(undefined, "x", "read_note", '{"path":"A"}'), part(undefined, "y", "read_note", '{"path":"B"}')])).toEqual([["x", "read_note", { path: "A" }], ["y", "read_note", { path: "B" }]]);
	});

	it("without numbers, one after the other: a new id is a new call, and what has neither belongs to the last one", () => {
		const out = [["x", "read_note", { path: "A" }], ["y", "read_note", { path: "B" }]];
		expect(joined([part(undefined, "x", "read_note", '{"path":"A"}')], [part(undefined, "y", "read_note", '{"path":"B"}')])).toEqual(out);
		expect(joined([part(undefined, "x", "read_note", '{"path":')], [part(undefined, undefined, undefined, '"A"}')], [part(undefined, "y", "read_note")], [part(undefined, undefined, undefined, '{"path":')], [part(undefined, undefined, undefined, '"B"}')])).toEqual(out);
		// Some repeat the id with every piece.
		expect(joined([part(undefined, "x", "read_note", '{"path":')], [part(undefined, "x", undefined, '"A"}')])).toEqual(out.slice(0, 1));
	});

	it("two calls are two, also when both have number 0, the same id, or neither", () => {
		const out = [["read_note", { path: "A" }], ["read_note", { path: "B" }]];
		const [a, b] = ['{"path":"A"}', '{"path":"B"}'];
		const said = (...deltas: unknown[]) => joined(...deltas).map(([, name, args]) => [name, args]);
		expect(said([part(undefined, "0", "read_note", a), part(undefined, "0", "read_note", b)])).toEqual(out);
		expect(said([part(0, "0", "read_note", a), part(0, "0", "read_note", b)])).toEqual(out);
		expect(said([part(0, "x", "read_note", a)], [part(0, "y", "read_note", b)])).toEqual(out);
		expect(said([part(0, undefined, "read_note", a)], [part(0, undefined, "read_note", b)])).toEqual(out);
		expect(said([part(undefined, undefined, "read_note", a)], [part(undefined, undefined, "read_note", b)])).toEqual(out);
		expect(said([part(0, "x", "read_note", '{"path":')], [part(0, undefined, undefined, '"A"}')], [part(0, "y", "read_note", '{"path":')], [part(0, undefined, undefined, '"B"}')])).toEqual(out);
	});

	it("one call is one, also when every piece has an id of its own (older vLLM) or says the name again", () => {
		const out = [["read_note", { path: "A" }]];
		const said = (...deltas: unknown[]) => joined(...deltas).map(([, name, args]) => [name, args]);
		expect(said([part(0, "x", "read_note", "")], [part(0, "y", undefined, '{"path":')], [part(0, "z", undefined, '"A"}')])).toEqual(out);
		expect(said([part(0, "x", "read_note", '{"path":')], [part(0, "x", "read_note", '"A"}')], [part(0, "x", "read_note", "")])).toEqual(out);
		expect(said([part(0, "x", "read_note", "")], [part(0, "x", "read_note", '{"path":')], [part(0, "x", "read_note", '"A"}')])).toEqual(out);
		expect(said([part(0, "x", "read", "")], [part(0, "x", "_note", '{"path":"A"}')])).toEqual(out);
	});

	it("a piece that brings only a number or a name spoils nothing; a call without a name is none", () => {
		expect(joined([{ index: 0, id: "x" }], [part(0, undefined, "list_notes")], [{ index: 0, function: {} }])).toEqual([["x", "list_notes", {}]]);
		expect(joined([part(0, "x", undefined, "{}")], [part(1, "y", "", "{}")])).toEqual([]);
		for (const nothing of [undefined, null, "x", {}]) expect(joined(nothing)).toEqual([]);
	});

	it("arguments that are blank or no object are none", () => {
		for (const args of ["", " \n", "null", "[1]", "7", '"x"', "true"]) expect(joined([part(0, "x", "list_notes", args)]), args).toEqual([["x", "list_notes", {}]]);
	});

	it("arguments cut off in the middle are kept short: they go back to the model with every step", () => {
		const broken = `{"content":"${"word ".repeat(2000)}`;
		const kept = [joined([part(0, "x", "create_note", broken)])[0][2], normalizeToolCall({ function: { name: "create_note", arguments: broken } })?.function.arguments].map((a) => (a as Record<string, string>)[INVALID_ARGUMENTS]);
		for (const text of kept) {
			expect(broken.startsWith(text)).toBe(true);
			expect(text.length).toBeGreaterThan(50);
			expect(text.length).toBeLessThan(1000);
		}
	});

	it("a number that is no text is not passed on as one", () => {
		expect(normalizeToolCall({ id: 7, function: { name: "f", arguments: {} } })?.id).toBeUndefined();
	});
});

describe("lists of a server", () => {
	it("models: those with a name; a detail of another kind is not shown", async () => {
		for (const [json, ids] of [[{ data: [{ id: "a" }, { id: 7 }, { id: "" }, {}, { id: "b" }] }, ["a", "b"]], [{ data: null }, []], [{}, []]] as const) expect(modelIds(json as Record<string, unknown>)).toEqual(ids);
		const s = server("ollama", "plain", () => ({ text: '{"models":[{"name":"a","details":{"parameter_size":7},"context_length":"8192"}]}' }));
		expect((await s.client.listModels())[0].parameterSize).toBeUndefined();
		expect((await s.client.ps())[0].contextLength).toBeUndefined();
	});

	it("vectors belong to the texts they were made of, in whatever order they come: else the search finds the wrong notes", () =>
		each(50, (r) => {
			const rows = Array.from({ length: 2 + r.below(12) }, (_, index) => ({ index, embedding: [index, 0.5] }));
			const mixed = rows.map((row) => ({ row, at: r.below(1000) })).sort((a, b) => a.at - b.at).map((x) => x.row);
			expect(embeddingVectors({ data: mixed }, rows.length)).toEqual(rows.map((x) => x.embedding));
		}));

	it("vectors without numbers stay in their order", () => {
		expect(embeddingVectors({ data: [{ embedding: [1] }, { embedding: [2] }, { embedding: [3] }] }, 3)).toEqual([[1], [2], [3]]);
	});

	it.each(["{}", '{"data":null}', '{"data":[{"index":0,"embedding":"AACAPw=="}]}', '{"data":[{"index":0}]}', '{"data":[{"index":0,"embedding":[1]},{"index":1,"embedding":[2]}]}'])("vectors that cannot be used are an error, not an index of nothing: %s", async (text) => {
		await expect(server("openai", "plain", () => ({ text })).client.embed("m", ["x"])).rejects.toThrow(/unexpected embeddings/);
	});

	const two = (row: object) => ({ data: [{ id: "other", meta: { n_ctx: 512 } }, row] });
	it.each<[string, Record<string, unknown>, number | undefined]>([
		["by one of several other names", two({ id: "C:/blob.gguf", aliases: ["q", "qwen"], meta: { n_ctx: 4096 } }), 4096],
		["by its own name beside others", two({ id: "Qwen", aliases: ["q"], meta: { n_ctx: 4096 } }), 4096],
		["with names that are no text", { data: [{ id: 7, aliases: [null] }, { id: "qwen", meta: { n_ctx: 4096 } }] }, 4096],
		["a zero is no size", two({ id: "qwen", meta: { n_ctx: 0 } }), undefined],
		["a zero in one place, the size in the other", two({ id: "qwen", meta: { n_ctx: 0 }, loaded_context_length: 4096 }), 4096],
		["a text in one place, the size in the other", two({ id: "qwen", meta: { n_ctx: "8192" }, loaded_context_length: 4096 }), 4096],
	])("the window of the model that was asked about: %s", (_name, json, size) => {
		expect(modelContext(json, " qwen ")).toBe(size);
	});
});

describe("Obsidian's own requests", () => {
	it.each(KINDS)("carry everything to %s but the stream of an answer: the page's own may be blocked", async (kind) => {
		const s = server(kind, "plain", () => ({ text: '{"version":"1","models":[],"data":[{"id":"m","index":0,"embedding":[1]}],"embeddings":[[1]],"capabilities":[]}' }));
		await s.client.version();
		await s.client.listModels();
		await s.client.ps();
		await s.client.showCapabilities("m");
		expect(await s.client.embed("m", ["x"])).toEqual([[1]]);
		await s.client.loadedContext("m");
		expect(new Set(s.sent.map((x) => x.way))).toEqual(new Set(["plain"]));
	});
});
