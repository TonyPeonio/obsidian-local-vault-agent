import { describe, expect, it } from "vitest";
import { t } from "../src/i18n";
import { SetupRun, type LongFix, type SetupJobs } from "../src/model-download";

/** The run of downloads behind the setup checklist: what is told to whoever closed it, and when. */

const CHAT: LongFix = { kind: "pull", model: "qwen3.5:9b", role: "chat" };
const EMBED: LongFix = { kind: "pull", model: "nomic-embed-text", role: "embed" };
const broken = "Local Vault Agent: The download of qwen3.5:9b broke off (network error).";

/** A run whose jobs only write down what they were asked. `fails`: the model whose download breaks off. */
function make(over: Partial<SetupJobs> = {}, fails?: string) {
	const did: string[] = [];
	const run = new SetupRun({
		server: () => "ollama http://localhost:11434",
		pull: async (model) => {
			did.push(`pull ${model}`);
			if (model === fails) throw new Error("network error.");
		},
		use: async (model, role) => void did.push(`use ${model} ${role}`),
		buildIndex: async () => void did.push("index"),
		tell: (text) => void did.push(text),
		...over,
	});
	return { run, did };
}

describe("the notice about finished downloads", () => {
	it("comes once, when nothing is left to download, and names all that is there", async () => {
		const { run, did } = make();
		await run.run([CHAT, EMBED]);
		expect(did).toEqual(["pull qwen3.5:9b", "use qwen3.5:9b chat", "pull nomic-embed-text", "use nomic-embed-text embed", "Local Vault Agent: qwen3.5:9b and nomic-embed-text are downloaded and ready."]);
	});

	it.each([CHAT, EMBED])("comes for one model alone, whichever it is", async (fix) => {
		const { run, did } = make();
		await run.run([fix, { kind: "index" }]);
		expect(did.at(-1)).toBe(t("setup.ready", { model: fix.model }));
		expect(did.filter((d) => d.startsWith("Local Vault Agent"))).toHaveLength(1);
	});

	it("does not come while the checklist is open, nor when nothing was downloaded", async () => {
		const { run, did } = make();
		await run.run([{ kind: "use", model: "old", role: "chat" }, { kind: "index" }]);
		const close = run.onChange(() => undefined, () => true);
		await run.run([CHAT, EMBED]);
		expect(did.join()).not.toContain("Local Vault Agent");
		close();
	});

	it("names what is there and what broke off when only the first arrived", async () => {
		const { run, did } = make({}, "nomic-embed-text");
		await expect(run.run([CHAT, EMBED])).rejects.toThrow("network error");
		expect(did.filter((d) => d.startsWith("Local Vault Agent"))).toEqual([`${t("setup.ready", { model: "qwen3.5:9b" })} ${t("setup.failed", { model: "nomic-embed-text", error: "network error" })}`]);
		const first = make({}, "qwen3.5:9b");
		await expect(first.run.run([CHAT, EMBED])).rejects.toThrow("network error");
		expect(first.did).toEqual(["pull qwen3.5:9b", expect.stringContaining(broken)]);
	});
});

describe("another server chosen during a download", () => {
	it("gets neither its model nor the next one, unless the first is chosen again before the end", async () => {
		let server = "ollama http://localhost:11434";
		const seen: (string | undefined)[] = [];
		const { run, did } = make({
			server: () => server,
			pull: async () => {
				seen.push(run.coming?.model);
				server = "openai http://localhost:1234/v1";
				seen.push(run.coming?.model, run.download?.model);
			},
		});
		await run.run([CHAT, EMBED]);
		expect(did).toEqual([t("setup.ready.elsewhere", { models: "qwen3.5:9b" })]);
		// It is on its way, but not for the server in use.
		expect(seen).toEqual(["qwen3.5:9b", undefined, "qwen3.5:9b"]);
		expect([run.running, run.failed]).toEqual([false, null]);
		// From then on what is downloaded is for the other one; a change that was taken back is none.
		const back = make({ server: () => server, pull: async () => void ((server = "x"), (server = "openai http://localhost:1234/v1")) });
		await back.run.run([CHAT]);
		expect(back.did[0]).toBe("use qwen3.5:9b chat");
	});

	it.each([
		[false, "closed"],
		[true, "closed"],
		[false, "open"],
		[true, "open"],
	])("during the second one: all that arrived is named, and none of it is called ready (breaks off: %s, checklist %s)", async (breaks, checklist) => {
		let server = "ollama http://localhost:11434";
		const { run, did } = make({
			server: () => server,
			pull: async (model) => {
				if (model === CHAT.model) return;
				server = "openai http://localhost:1234/v1";
				if (breaks) throw new Error("network error");
			},
		});
		// (Open, it shows the other server, which has no row for any of this.)
		if (checklist === "open") run.onChange(() => undefined, () => true);
		await run.run([CHAT, EMBED]).catch(() => undefined);
		expect(did.filter((d) => !d.startsWith("use"))).toEqual([breaks ? `${t("setup.ready.elsewhere", { models: "qwen3.5:9b" })} ${t("setup.failed", { model: "nomic-embed-text", error: "network error" })}` : t("setup.ready.elsewhere", { models: "qwen3.5:9b, nomic-embed-text" })]);
		// Why it broke off belongs into the checklist of the server it came from alone.
		expect(run.failedHere).toBeNull();
		server = "ollama http://localhost:11434";
		expect(run.failedHere?.model).toBe(breaks ? "nomic-embed-text" : undefined);
	});
});
