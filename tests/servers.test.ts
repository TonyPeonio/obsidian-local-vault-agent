import { afterEach, describe, expect, it, vi } from "vitest";
import { GistCache, cleanGist, gistPrompt, type GistData, type GistOptions } from "../src/gists";
import { t } from "../src/i18n";
import { DownloadRefusedError, OllamaClient, OllamaError, isCloudModel, ndjson, normalizeToolCall, sameModel, type PlainRequest } from "../src/ollama";
import { measure, recommend, speedClass, spillFraction, type TuneMeasurement } from "../src/tune";
import { INVALID_ARGUMENTS } from "../src/types";
import { FakeOllama, FakeVault } from "./fakes";

/** Model servers that are down, slow, half-compatible or wrong: what the plugin makes of each. */

afterEach(() => vi.useRealTimers());

const body = (text: string) => new Response(text).body!;
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
type Route = (url: string, init?: RequestInit) => Response | Promise<Response>;
const client = (route: Route, opts: { openai?: boolean; plain?: PlainRequest; post?: (url: string, body: string) => Promise<{ status: number; text: string }>; key?: string } = {}) =>
	new OllamaClient(() => (opts.openai ? "http://s/v1" : "http://s/"), (async (u: unknown, i?: RequestInit) => route(String(u), i)) as typeof fetch, opts.post, opts.plain, () => ({ kind: opts.openai ? "openai" : "ollama", apiKey: opts.key }));
const DOWN: Route = () => {
	throw new TypeError("Failed to fetch");
};

describe("a server that is not there", () => {
	it.each<[string, (c: OllamaClient) => Promise<unknown>]>([
		["version", (c) => c.version()],
		["the models", (c) => c.listModels()],
		["what is loaded", (c) => c.ps()],
		["what a model can do", (c) => c.showCapabilities("m")],
		["embeddings", (c) => c.embed("m", ["x"])],
		["a download", (c) => c.pull("m", () => {})],
	])("asked for %s: the error names the address", async (_what, ask) => {
		await expect(ask(client(DOWN))).rejects.toThrow(/Cannot reach .*http:\/\/s/);
		await expect(ask(client(DOWN))).rejects.toBeInstanceOf(OllamaError);
	});

	it("is reached by Obsidian's own request when the page's one is blocked", async () => {
		const asked: string[] = [];
		const c = client(DOWN, {
			post: async (url) => {
				asked.push(url);
				return url.endsWith("/api/version") ? { status: 200, text: '{"version":"0.9"}' } : url.endsWith("/api/embed") ? { status: 200, text: '{"embeddings":[[1,2]]}' } : { status: 500, text: '{"error":"broken"}' };
			},
		});
		expect(await c.version()).toBe("0.9");
		expect(await c.embed("m", ["x"])).toEqual([[1, 2]]);
		await expect(c.listModels()).rejects.toMatchObject({ message: "broken", status: 500 });
		await expect(c.showCapabilities("m")).rejects.toMatchObject({ message: "broken", status: 500 });
		expect(asked).toEqual(["http://s/api/version", "http://s/api/embed", "http://s/api/tags", "http://s/api/show"]);
	});

	it("takes no download from the page alone: that is another error than a server that is away, and Stop is neither", async () => {
		const answers = (text: string) => client(DOWN, { plain: async () => ({ status: 200, text }) }).pull("qwen3.5:4b", () => {});
		await expect(answers('{"version":"0.13.0"}')).rejects.toBeInstanceOf(DownloadRefusedError);
		await expect(answers('{"version":"0.13.0"}')).rejects.toThrow("ollama pull qwen3.5:4b");
		// Something else answers there, or nothing.
		await expect(answers("<html>")).rejects.toThrow("Cannot reach Ollama at http://s. Is it running? (Failed to fetch)");
		await expect(client(DOWN, { plain: () => Promise.reject(new Error("timeout")) }).pull("m", () => {})).rejects.toThrow("Cannot reach Ollama at http://s. Is it running? (Failed to fetch)");
		const stop = new AbortController();
		const asked = client(DOWN, { plain: () => new Promise(() => stop.abort()) }).pull("m", () => {}, stop.signal);
		await expect(asked).rejects.toMatchObject({ name: "AbortError" });
	});

	it("and answers a moment later is asked for the download once more, before that is called a refusal", async () => {
		const asked: string[] = [];
		const route: Route = (url, init) => {
			asked.push(`${init?.method} ${url}`);
			return asked.length === 1 ? DOWN(url) : new Response('{"status":"success"}\n');
		};
		await client(route, { plain: async (url, method) => (asked.push(`${method} ${url}`), { status: 200, text: '{"version":"0.13.0"}' }) }).pull("m", () => {});
		expect(asked).toEqual(["POST http://s/api/pull", "GET http://s/api/version", "POST http://s/api/pull"]);
		// Stop counts in the second try as well.
		const stop = new AbortController();
		let tries = 0;
		const second = () => (++tries === 1 ? DOWN("") : (stop.abort(), Promise.reject(new DOMException("Aborted", "AbortError"))));
		await expect(client(second, { plain: async () => ({ status: 200, text: '{"version":"0.13.0"}' }) }).pull("m", () => {}, stop.signal)).rejects.toMatchObject({ name: "AbortError" });
	});

	it.each<[string, "ollama" | "openai", (c: OllamaClient) => Promise<unknown>]>([
		["a download", "ollama", (c) => c.pull("m", () => {})],
		["an answer", "ollama", (c) => c.chat({ model: "m", messages: [] })],
		["an answer", "openai", (c) => c.chat({ model: "m", messages: [] })],
	])("and is no longer the one in use when that is known: %s from %s names the address that was asked, and no other server speaks for it", async (_what, kind, ask) => {
		for (const now of [{ kind: "openai" as const, url: "http://lm/v1" }, { kind: "ollama" as const, url: "http://other" }]) {
			let used: { kind: "ollama" | "openai"; url: string } = { kind, url: "http://asleep" };
			const asked: string[] = [];
			const route = (async () => {
				used = now;
				throw new TypeError("Failed to fetch");
			}) as unknown as typeof fetch;
			const plain: PlainRequest = async (url) => {
				asked.push(url);
				if (url.startsWith("http://asleep")) throw new Error("timeout");
				return { status: 200, text: '{"data":[],"version":"0.13.0"}' };
			};
			await expect(ask(new OllamaClient(() => used.url, route, undefined, plain, () => used))).rejects.toThrow(/^Cannot reach (Ollama|the server) at http:\/\/asleep\. /);
			expect(asked.filter((url) => !url.startsWith("http://asleep"))).toEqual([]);
		}
	});

	it("whose answer is a web page or an error in a 200 reply is an error", async () => {
		const says = (text: string, status = 200) => client(DOWN, { plain: async () => ({ status, text }) });
		await expect(says("<html>").version()).rejects.toThrow(/Unexpected reply from the server: <html>/);
		await expect(says('{"error":"no"}').version()).rejects.toThrow("no");
		await expect(says('{"error":{"message":"why"}}').version()).rejects.toThrow("why");
		await expect(says('{"error":{"code":7}}').version()).rejects.toThrow('{"code":7}');
		await expect(says("", 502).version()).rejects.toThrow("Ollama returned HTTP 502");
		await expect(says("bad gateway", 502).version()).rejects.toMatchObject({ message: "502: bad gateway", status: 502 });
		await expect(client(DOWN, { plain: () => Promise.reject(new Error("ECONNREFUSED")) }).version()).rejects.toThrow(/Cannot reach http:\/\/s\b.*ECONNREFUSED/);
	});

	it("stopped by the person is not reported as unreachable", async () => {
		const stop = new AbortController();
		stop.abort();
		const c = client(() => Promise.reject(new DOMException("Aborted", "AbortError")), { post: async () => ({ status: 200, text: "{}" }) });
		await expect(c.embed("m", ["x"], stop.signal)).rejects.toMatchObject({ name: "AbortError" });
		await expect(c.pull("m", () => {}, stop.signal)).rejects.toMatchObject({ name: "AbortError" });
	});
});

describe("answers that are not as expected", () => {
	it("no models, no version, fewer vectors than texts", async () => {
		const c = client((url) => json(url.endsWith("/api/embed") ? { embeddings: [[1]] } : {}));
		expect(await c.listModels()).toEqual([]);
		expect(await c.ps()).toEqual([]);
		expect(await c.version()).toBe("unknown");
		expect(await c.showCapabilities("m")).toEqual([]);
		expect(await c.embed("m", [])).toEqual([]);
		await expect(c.embed("m", ["a", "b"])).rejects.toThrow(/unexpected embeddings/);
		await expect(client(() => json({ data: [] }), { openai: true }).embed("m", ["a"])).rejects.toThrow(/unexpected embeddings/);
	});

	it("a list with sizes and abilities is read as it is", async () => {
		const c = client((url) =>
			json({
				models: url.endsWith("/ps")
					? [{ model: "a", size: 10, size_vram: 4, context_length: 8192 }, {}]
					: [{ name: "a", size: "5", details: { parameter_size: "9B" }, capabilities: ["tools"] }, { name: "b" }],
			}),
		);
		expect(await c.listModels()).toEqual([
			{ name: "a", size: 5, parameterSize: "9B", capabilities: ["tools"] },
			{ name: "b", size: 0, parameterSize: undefined, capabilities: undefined },
		]);
		expect(await c.ps()).toEqual([
			{ name: "a", size: 10, sizeVram: 4, contextLength: 8192 },
			{ name: "", size: 0, sizeVram: 0, contextLength: undefined },
		]);
	});

	it("a stream: blank lines, a last line without its end, an error in the middle", async () => {
		const read = async (text: string) => {
			const out: unknown[] = [];
			for await (const o of ndjson(body(text))) out.push(o);
			return out;
		};
		expect(await read('{"a":1}\n\n  \n{"b":2}')).toEqual([{ a: 1 }, { b: 2 }]);
		expect(await read("")).toEqual([]);
		const c = client(() => new Response('{"message":{"content":"Hal"}}\n{"error":{"code":1}}\n'));
		await expect(c.chat({ model: "m", messages: [] })).rejects.toThrow('{"code":1}');
		const stop = new AbortController();
		stop.abort();
		await expect(ndjson(body("{}\n"), stop.signal).next()).rejects.toMatchObject({ name: "AbortError" });
	});

	it("tool calls of every shape models send", () => {
		expect(normalizeToolCall({ name: "f", arguments: { a: 1 }, id: "7" })).toEqual({ id: "7", function: { name: "f", arguments: { a: 1 } } });
		expect(normalizeToolCall({ function: { name: "f", arguments: " " } })?.function.arguments).toEqual({});
		expect(normalizeToolCall({ function: { name: "f", arguments: '{"a":' } })?.function.arguments).toEqual({ [INVALID_ARGUMENTS]: '{"a":' });
		for (const args of ["[1]", "null", "7", [1], 7]) expect(normalizeToolCall({ function: { name: "f", arguments: args } })?.function.arguments, JSON.stringify(args)).toEqual({});
		for (const name of ["", 7, null]) expect(normalizeToolCall({ function: { name } })).toBeNull();
	});

	it("a download tells how far it is, and what went wrong", async () => {
		const seen: unknown[] = [];
		const c = client(() => new Response('{"status":"pulling manifest"}\n{"status":"pulling","total":10,"completed":4}\n{"status":"pulling","total":10,"completed":12}\n{"total":10}\n{"status":"success"}\n'));
		await c.pull("m", (...a) => seen.push(a));
		expect(seen).toEqual([[null, "pulling manifest"], [0.4, "pulling", { done: 4, total: 10 }], [1, "pulling", { done: 12, total: 10 }], [0, "", { done: 0, total: 10 }], [null, "success"]]);
		await expect(client(() => new Response('{"error":"file does not exist"}\n')).pull("m", () => {})).rejects.toThrow("file does not exist");
		await expect(client(() => json({ error: "no space" }, 500)).pull("m", () => {})).rejects.toMatchObject({ message: "no space", status: 500 });
		await expect(client(() => json({}), { openai: true }).pull("m", () => {})).rejects.toThrow(/Ollama only/);
	});

	it("a download that ends without Ollama's last word is not taken for a whole one", async () => {
		for (const text of ['{"status":"pulling","total":100,"completed":45}\n', '{"status":"pulling","total":100,"completed":100}\n{"status":"writing manifest"}\n', ""]) await expect(client(() => new Response(text)).pull("m", () => {}), text).rejects.toThrow("ended before it was complete");
	});
});

describe("an OpenAI-compatible server", () => {
	it("gets the key in a header, on every request, and none when there is none", async () => {
		const heads: (string | null)[] = [];
		const route: Route = (url, init) => {
			heads.push(new Headers(init?.headers).get("Authorization"));
			return url.endsWith("/models") ? json({ data: [{ id: "a" }] }) : json({ data: [{ index: 0, embedding: [1] }] });
		};
		const c = client(route, { openai: true, key: " k " });
		await c.listModels();
		await c.embed("a", ["x"]);
		expect(heads).toEqual(["Bearer k", "Bearer k"]);
		heads.length = 0;
		await client(route, { openai: true, key: "  " }).listModels();
		expect(heads).toEqual([null]);
	});

	it("without /v1 in its address is told apart from one without models", async () => {
		await expect(client(() => json({ ok: true }), { openai: true }).listModels()).rejects.toThrow(/end in \/v1/);
		expect(await client(() => json({ data: [] }), { openai: true }).listModels()).toEqual([]);
		expect(await client(() => json({ data: [] }), { openai: true }).version()).toBe("OpenAI-compatible");
	});

	it("says its window in its own list; one that does not say, or is down, is not a guess", async () => {
		const lm: PlainRequest = async (url) => (url.endsWith("/api/v0/models") ? { status: 200, text: '{"data":[{"id":"a","state":"loaded","loaded_context_length":4096}]}' } : { status: 200, text: '{"data":[{"id":"a"}]}' });
		expect(await client(DOWN, { openai: true, plain: lm }).serverContext("a")).toBe(4096);
		expect(await client(DOWN, { openai: true, plain: async (u) => (u.includes("v0") ? Promise.reject(new Error("x")) : { status: 200, text: '{"data":[]}' }) }).serverContext("a")).toBeUndefined();
		expect(await client(DOWN, { openai: true, plain: async (u) => (u.includes("v0") ? { status: 404, text: "" } : { status: 200, text: '{"data":[]}' }) }).serverContext("a")).toBeUndefined();
		expect(await client(DOWN, { openai: true }).serverContext("a")).toBeUndefined();
		expect(await client(DOWN).serverContext("a")).toBeUndefined();
		expect(await client(DOWN).loadedContext("a")).toBeUndefined();
		expect(client(DOWN).knownContext("a")).toBeUndefined();
	});

	it("that refuses the thinking switch gets the request again without it, and never sees it afterwards", async () => {
		const sent: Record<string, unknown>[] = [];
		const c = client(
			(_url, init) => {
				const b = JSON.parse(String(init?.body)) as Record<string, unknown>;
				sent.push(b);
				return b.chat_template_kwargs ? json({ error: "Unrecognized field: chat_template_kwargs" }, 400) : new Response('data: {"choices":[{"delta":{"content":"Hi"}}]}\n\ndata: [DONE]\n\n');
			},
			{ openai: true },
		);
		const ask = () => c.chat({ model: "m", messages: [{ role: "user", content: "x" }], think: false });
		expect((await ask()).message.content).toBe("Hi");
		expect((await ask()).message.content).toBe("Hi");
		expect(sent.map((b) => "chat_template_kwargs" in b)).toEqual([true, false, false]);
	});
});

describe("model names", () => {
	it("with and without :latest are the same; a model that runs on Ollama's servers is known by its name", () => {
		expect(sameModel("Nomic-Embed-Text", "nomic-embed-text:latest ")).toBe(true);
		expect(sameModel("qwen3:4b", "qwen3:9b")).toBe(false);
		for (const n of ["gpt-oss:120b-cloud", "glm-4.6:cloud", " x:CLOUD "]) expect(isCloudModel(n), n).toBe(true);
		for (const n of ["cloud", "cloudy:9b", "icloud", "m:cloud-9b"]) expect(isCloudModel(n), n).toBe(false);
	});
});

describe("the speed test", () => {
	const m = (over: Partial<TuneMeasurement> = {}): TuneMeasurement => ({ model: "m", numCtx: 32768, promptTokens: 2000, promptSeconds: 2, genTokens: 48, genSeconds: 1, loadSeconds: 0, ...over });

	it("tries again without the thinking switch where a model has none; other errors are passed on", async () => {
		const thinks: unknown[] = [];
		const c = client((url, init) => {
			if (url.endsWith("/api/ps")) return json({ error: "404" }, 404);
			const b = JSON.parse(String(init?.body)) as { think?: boolean };
			thinks.push(b.think);
			return b.think === undefined ? new Response('{"message":{"content":"OK"},"done":true,"eval_count":10,"eval_duration":1000000000}\n') : json({ error: '"m" does not support thinking' }, 400);
		});
		// Without /api/ps the measurement stands, only the memory is unknown.
		expect(await measure(c, "m", 16384)).toEqual({ model: "m", numCtx: 16384, promptTokens: 0, promptSeconds: 0, genTokens: 10, genSeconds: 1, loadSeconds: 0 });
		expect(thinks).toEqual([false, undefined]);
		await expect(measure(client(() => json({ error: "out of memory" }, 500)), "m", 16384)).rejects.toThrow("out of memory");
	});

	it("puts the speeds into classes at 8 and 20 tokens a second", () => {
		expect([0, NaN, 7.9, 8, 19.9, 20].map(speedClass)).toEqual(["unknown", "unknown", "tooSlow", "slow", "slow", "ok"]);
	});

	it("never says a share under 0 or over 1 is in system memory", () => {
		expect(spillFraction(m({ sizeBytes: 10, vramBytes: 12 }))).toBe(0);
		expect(spillFraction(m({ sizeBytes: 10, vramBytes: -5 }))).toBe(1);
		expect(spillFraction(m({ sizeBytes: 10, vramBytes: 4 }))).toBeCloseTo(0.6);
		expect(spillFraction(m({ vramBytes: 4 }))).toBeUndefined();
		expect(spillFraction(m({ sizeBytes: 4 }))).toBeUndefined();
	});

	it.each([
		["slow and spilling", { genSeconds: 4, sizeBytes: 10e9, vramBytes: 5e9 }, /slow: part of the model/, 16384],
		["too slow and spilling", { genSeconds: 12, sizeBytes: 10e9, vramBytes: 5e9 }, /spilling into system RAM/, 16384],
		["fast on the GPU", { sizeBytes: 10e9, vramBytes: 10e9 }, /speed to spare/, 65536],
		["fast on the GPU at the largest context", { numCtx: 131072, sizeBytes: 10e9, vramBytes: 10e9 }, /Nothing to change/, undefined],
		["too slow on the GPU", { genSeconds: 12, sizeBytes: 10e9, vramBytes: 10e9 }, /smaller model/, undefined],
		["memory unknown, too slow", { genSeconds: 12 }, /under 8 tokens/, undefined],
		["memory unknown, slow", { genSeconds: 4 }, /^Usable\.$/, undefined],
		["memory unknown, fast", {}, /^Fast enough/, undefined],
	])("%s", (_name, over, headline, ctx) => {
		const advice = recommend(m(over));
		expect(advice.headline).toMatch(headline);
		expect(advice.suggestedNumCtx).toBe(ctx);
		for (const line of [advice.headline, ...advice.lines]) expect(line).not.toMatch(/NaN|Infinity|undefined/);
	});

	it("a model whose abilities the server cannot tell is not called one without tools", () => {
		const advice = recommend(m(), [{ name: "m", size: 9e9, capabilities: [] }]);
		expect(advice.noTools).toBeUndefined();
		expect(advice.headline).not.toContain("tool calling");
		expect(advice.lines.at(-1)).toContain("m (9.0 GB) ← current");
		expect(recommend(m(), [{ name: "m", size: 9e9, capabilities: ["completion"] }]).noTools).toBe(true);
	});

	it("proposes only an installed model that can call tools and is smaller, and never an embedding model", () => {
		const list = [
			{ name: "m", size: 9e9, capabilities: ["tools"] },
			{ name: "big", size: 20e9, capabilities: ["tools"] },
			{ name: "small", size: 3e9, capabilities: ["tools"] },
			{ name: "tiny", size: 1e9, capabilities: ["tools"] },
			{ name: "no-tools", size: 5e9, capabilities: ["completion"] },
			{ name: "nomic-embed-text", size: 6e9 },
		];
		const advice = recommend(m({ genSeconds: 12 }), list);
		expect(advice.suggestedModel).toBe("small");
		expect(advice.lines.at(-1)).toBe("Installed models that can call tools: tiny (1.0 GB), small (3.0 GB), m (9.0 GB) ← current, big (20.0 GB).");
		expect(recommend(m(), list).suggestedModel).toBeUndefined();
		expect(recommend(m({ genSeconds: 12 }), [list[0]]).suggestedModel).toBeUndefined();
	});

	it("proposes nothing the model picker refuses, and says 'supports tools' only of a model Ollama says it of", () => {
		const chosen = { name: "m", size: 9e9, capabilities: ["tools"] };
		const embedding = ["bge-m3:latest", "all-minilm", "snowflake-gte-l", "multilingual-e5-large"].map((name) => ({ name, size: 1.2e9, capabilities: [] }));
		const none = recommend(m({ genSeconds: 12 }), [chosen, ...embedding]);
		expect(none.suggestedModel).toBeUndefined();
		expect(none.lines.at(-1)).toBe("Installed models that can call tools: m (9.0 GB) ← current.");
		for (const capabilities of [[], undefined]) {
			const unsure = recommend(m({ genSeconds: 12 }), [chosen, { name: "mine", size: 3e9, capabilities }]);
			expect(unsure.suggestedModel).toBe("mine");
			expect(unsure.lines.slice(-2)).toEqual([t("setup.chat.unsure", { model: "mine" }), t("tune.tools.unsure", { models: "mine (3.0 GB), m (9.0 GB) ← current" })]);
		}
	});

	it("a measurement of nothing gives advice without made-up numbers", () => {
		const advice = recommend(m({ promptSeconds: 0, genSeconds: 0, genTokens: 0, promptTokens: 0 }));
		for (const line of [advice.headline, ...advice.lines]) expect(line).not.toMatch(/NaN|Infinity/);
	});
});

describe("the one-sentence gists", () => {
	const LONG = "The gantry moves pieces with an electromagnet and sometimes drags neighbours along. ".repeat(3);
	const setup = (replies: ConstructorParameters<typeof FakeOllama>[0], notes: Record<string, string>, over: Partial<GistOptions> & { save?: () => Promise<void>; load?: () => Promise<GistData | null> } = {}) => {
		const vault = new FakeVault(notes);
		const ollama = new FakeOllama(replies);
		const save = vi.fn(over.save ?? (async () => {}));
		const gists = new GistCache(ollama.asClient(), vault, { load: over.load ?? (async () => null), save }, { getModel: () => "m", isEnabled: () => true, shouldIndex: () => true, sleep: async () => {}, ...over });
		return { vault, ollama, save, gists };
	};

	it("a note that changes is written about again at once, one that is excluded never", async () => {
		const { gists, ollama } = setup([{ content: "One." }, { content: "Two." }], { "A.md": LONG, "Private/B.md": LONG }, { shouldIndex: (p) => !p.startsWith("Private/") });
		gists.enqueue("Private/B.md");
		gists.enqueue("A.md");
		await vi.waitFor(() => expect(gists.get("A.md")).toBe("One."));
		gists.enqueue("A.md");
		await vi.waitFor(() => expect(gists.get("A.md")).toBe("Two."));
		expect(JSON.stringify(ollama.requests)).not.toContain("Private");
		expect(gists.count).toBe(1);
	});

	it("a note deleted before its turn is left out", async () => {
		const { gists, vault, ollama } = setup([], { "A.md": LONG });
		await vault.trash("A.md");
		gists.enqueue("A.md");
		await vi.waitFor(() => expect(gists.status()).toMatchObject({ building: false, pending: 0, done: 0 }));
		expect(ollama.requests).toEqual([]);
	});

	it("moved into an excluded folder, a note loses its gist; moved elsewhere, it keeps it", async () => {
		const { gists } = setup([{ content: "One." }], { "A.md": LONG }, { shouldIndex: (p) => !p.startsWith("Private/") });
		await gists.syncAll();
		gists.rename("A.md", "B.md");
		expect([gists.get("A.md"), gists.get("B.md")]).toEqual([undefined, "One."]);
		gists.rename("B.md", "Private/B.md");
		expect(gists.count).toBe(0);
	});

	it("a disk that cannot be read or written is said, and nothing stops", async () => {
		const { gists } = setup([{ content: "One." }], { "A.md": LONG }, { load: () => Promise.reject(new Error("locked")), save: () => Promise.reject(new Error("disk full")) });
		await gists.load();
		expect(gists.status().lastError).toBe("Could not load gists: locked");
		await gists.syncAll();
		expect(gists.get("A.md")).toBe("One.");
		expect(gists.status().lastError).toBe("Could not save gists: disk full");
	});

	it("an empty note and an empty answer have a gist that says so", async () => {
		const { gists } = setup([{ content: "  " }], { "A.md": LONG, "E.md": "---\ntags: x\n---\n" });
		await gists.syncAll();
		expect(gists.get("E.md")).toBe("(empty note)");
		expect(gists.get("A.md")).toBe("(no gist)");
	});

	it("is one short line, cut at a word", () => {
		expect(cleanGist('<think>\nhm\n</think>\nSummary: "A note\n about  chess."')).toBe("A note about chess.");
		const cut = cleanGist("word ".repeat(100));
		expect(cut.length).toBeLessThanOrEqual(240);
		expect(cut).toMatch(/word…$/);
		expect(cleanGist("x".repeat(240))).toBe("x".repeat(240));
		expect(gistPrompt("A.md", "12345", 5)).not.toContain("[…]");
		expect(gistPrompt("A.md", "123456", 5)).toContain("12345\n[…]");
	});
});
