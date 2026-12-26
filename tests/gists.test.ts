import { afterEach, describe, expect, it, vi } from "vitest";
import { GistCache, cleanGist, gistPrompt, type GistData, type GistStatus } from "../src/gists";
import { FakeOllama, FakeVault } from "./fakes";

class MemoryStore {
	data: GistData | null = null;
	saves = 0;
	async load() {
		return this.data;
	}
	async save(d: GistData) {
		this.data = JSON.parse(JSON.stringify(d));
		this.saves++;
	}
}

const LONG = "# Chess Robot\n\n" + "The gantry moves pieces with an electromagnet and sometimes drags neighbours. ".repeat(3);

function setup(turns: { content: string }[], opts: { enabled?: boolean; busy?: () => boolean } = {}) {
	const vault = new FakeVault({
		"Projects/Chess Robot.md": LONG,
		"Recipes/Pasta.md": "Boil water, add pasta.",
		"Templates/Daily.md": "template",
	});
	const ollama = new FakeOllama(turns);
	const store = new MemoryStore();
	const gists = new GistCache(ollama.asClient(), vault, store, {
		getModel: () => "fake",
		isEnabled: () => opts.enabled ?? true,
		shouldIndex: (p) => !p.startsWith("Templates/"),
		isBusy: opts.busy,
		sleep: async () => {},
	});
	return { vault, ollama, store, gists };
}

describe("gist helpers", () => {
	it("cleans model output into one short line", () => {
		expect(cleanGist('Summary: "Notes on the  chess\nrobot."')).toBe("Notes on the chess robot.");
		expect(cleanGist("<think>hmm</think>\nA gist.")).toBe("A gist.");
		expect(cleanGist("word ".repeat(100)).length).toBeLessThanOrEqual(240);
		expect(cleanGist("word ".repeat(100))).toMatch(/…$/);
	});
	it("sends the head of the note with the path", () => {
		const p = gistPrompt("A/B.md", "x".repeat(50), 20);
		expect(p).toContain("Note path: A/B.md");
		expect(p).toContain("x".repeat(20) + "\n[…]");
	});
});

describe("GistCache", () => {
	it("asks the model once per long note and uses the text itself for tiny notes", async () => {
		const { gists, ollama, store } = setup([{ content: "Problems with the chess robot's magnet dragging pieces." }]);
		await gists.syncAll();
		expect(gists.get("Projects/Chess Robot.md")).toBe("Problems with the chess robot's magnet dragging pieces.");
		expect(gists.get("Recipes/Pasta.md")).toBe("Boil water, add pasta.");
		expect(gists.get("Templates/Daily.md")).toBeUndefined();
		expect(ollama.requests).toHaveLength(1);
		expect(ollama.requests[0].think).toBe(false);
		expect(ollama.requests[0].messages[1].content).toContain("Note path: Projects/Chess Robot.md");
		expect(store.saves).toBe(1);
		expect(gists.status()).toMatchObject({ done: 2, total: 2, pending: 0, building: false });
	});

	it("only regenerates notes whose mtime changed, and follows renames and deletes", async () => {
		const { gists, ollama, vault } = setup([{ content: "first" }, { content: "second" }]);
		await gists.syncAll();
		await gists.syncAll();
		expect(ollama.requests).toHaveLength(1);
		await vault.modify("Projects/Chess Robot.md", LONG + " Updated.");
		await gists.syncAll();
		expect(ollama.requests).toHaveLength(2);
		expect(gists.get("Projects/Chess Robot.md")).toBe("second");
		gists.rename("Projects/Chess Robot.md", "Archive/Robot.md");
		expect(gists.get("Archive/Robot.md")).toBe("second");
		gists.remove("Archive/Robot.md");
		expect(gists.count).toBe(1);
	});

	it("waits while the agent is busy and does nothing when disabled", async () => {
		let busy = true;
		let polls = 0;
		const { gists, ollama } = setup([{ content: "g" }], {
			busy: () => {
				polls++;
				if (polls >= 3) busy = false;
				return busy;
			},
		});
		await gists.syncAll();
		expect(polls).toBeGreaterThanOrEqual(3);
		expect(ollama.requests).toHaveLength(1);

		const off = setup([{ content: "never" }], { enabled: false });
		await off.gists.syncAll();
		expect(off.ollama.requests).toHaveLength(0);
	});

	describe("a folder of many notes is deleted or renamed", () => {
		afterEach(() => vi.useRealTimers());

		/** 100 short notes (their own gist, so no model is asked), and how often the vault was gone through. */
		function many(enabled: boolean) {
			const vault = new FakeVault(Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`N/${i}.md`, `Short ${i}.`])));
			const walks = { n: 0 };
			const list = vault.listNotes.bind(vault);
			vault.listNotes = () => (walks.n++, list());
			const state = { enabled };
			const heard: GistStatus[] = [];
			const gists = new GistCache(new FakeOllama([]).asClient(), vault, new MemoryStore(), { getModel: () => "fake", isEnabled: () => state.enabled, shouldIndex: (p) => p.endsWith(".md"), onStatus: (s) => heard.push(s) });
			const folder = async () => {
				for (let i = 0; i < 50; i++) {
					await vault.trash(`N/${i}.md`);
					gists.remove(`N/${i}.md`);
					// The chat's status line asks at each event of the index too.
					gists.status();
				}
				for (let i = 50; i < 100; i++) {
					await vault.rename(`N/${i}.md`, `Moved/${i}.md`);
					gists.rename(`N/${i}.md`, `Moved/${i}.md`);
					gists.status();
				}
			};
			return { vault, gists, walks, heard, state, folder };
		}

		it("gists switched off: the vault is not gone through once, and nobody is told anything", async () => {
			vi.useFakeTimers();
			const s = many(false);
			await s.folder();
			await vi.advanceTimersByTimeAsync(5000);
			expect(s.walks.n).toBe(0);
			expect(s.heard).toEqual([]);
		});

		it("switched on: a few times, and what is told in the end is right", async () => {
			vi.useFakeTimers();
			const s = many(true);
			await s.gists.syncAll();
			expect(s.gists.status()).toMatchObject({ done: 100, total: 100, pending: 0 });
			s.walks.n = s.heard.length = 0;
			await s.folder();
			await vi.advanceTimersByTimeAsync(5000);
			expect(s.walks.n).toBeLessThan(5);
			expect(s.heard.length).toBeLessThan(5);
			expect(s.heard.at(-1)).toMatchObject({ done: 50, total: 50, pending: 0 });
			expect(s.gists.get("Moved/70.md")).toBe("Short 70.");
			// One more, just after the notes were counted: told as well.
			s.gists.status();
			await s.vault.trash("Moved/70.md");
			s.gists.remove("Moved/70.md");
			await vi.advanceTimersByTimeAsync(5000);
			expect(s.heard.at(-1)).toMatchObject({ done: 49, total: 49 });
			// And one without a gist yet, which was counted too.
			s.vault.seed("New.md", "Made and thrown away.");
			await vi.advanceTimersByTimeAsync(5000);
			expect(s.gists.status().total).toBe(50);
			await s.vault.trash("New.md");
			s.gists.remove("New.md");
			await vi.advanceTimersByTimeAsync(5000);
			expect(s.heard.at(-1)).toMatchObject({ done: 49, total: 49 });
		});

		it("switched off with gists from before: they follow the notes, so that they are right when it is switched on again", async () => {
			vi.useFakeTimers();
			const s = many(true);
			await s.gists.syncAll();
			s.state.enabled = false;
			s.walks.n = 0;
			await s.folder();
			await vi.advanceTimersByTimeAsync(5000);
			expect(s.walks.n).toBe(0);
			expect([s.gists.get("Moved/70.md"), s.gists.get("N/70.md"), s.gists.get("N/7.md")]).toEqual(["Short 70.", undefined, undefined]);
			s.state.enabled = true;
			await s.gists.syncAll();
			expect(s.gists.status()).toMatchObject({ done: 50, total: 50, pending: 0 });
		});

		it("while gists are written the vault is not counted for each one", async () => {
			vi.useFakeTimers();
			const s = many(true);
			// One look at each note for its time is made by the writing itself.
			await s.gists.syncAll();
			expect(s.walks.n).toBeLessThan(100 + 5);
		});
	});

	it("records an error instead of throwing", async () => {
		const { gists } = setup([]); // no scripted turn → FakeOllama throws
		await gists.syncAll();
		expect(gists.status().lastError).toMatch(/no scripted turn/);
	});
});
