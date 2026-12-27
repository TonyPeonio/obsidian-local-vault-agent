import { afterEach, describe, expect, it } from "vitest";
import { guessMachine, type MachineGuess } from "../../src/hardware";
import { t } from "../../src/i18n";
import { change, control, settle, startPlugin, stopPlugin, until, type Started } from "./app";

/** The first hours on a computer without a graphics card: what it is told, and whether that helps it. */

afterEach(stopPlugin);

/** The computer the plugin runs on, as the page would have found it out. */
function runsOn(p: Started, renderer: string, ramGb = 16): void {
	(p.plugin as unknown as { machineSeen: MachineGuess }).machineSeen = guessMachine({ renderer, ramGb });
}
const INTEL = "ANGLE (Intel, Intel(R) UHD Graphics 620 (0x00005917) Direct3D11 vs_5_0 ps_5_0, D3D11)";
const RTX = "ANGLE (NVIDIA, NVIDIA GeForce RTX 5070 (0x00002F04) Direct3D11 vs_5_0 ps_5_0, D3D11)";

describe("how long the first answers take", () => {
	const long = "word ".repeat(200);
	const notes: Record<string, string> = {};
	for (let i = 0; i < 12; i++) notes[`Projects/Robot ${i}.md`] = `${long} [[Robot 0]]\n\n- [ ] do it\n`;
	/** The questions of the empty chat, each with whether a longer wait is said under it. */
	const starters = (p: Started) => Array.from(p.panel.querySelectorAll(".lva-starter"), (e) => [e.textContent!.split(" ")[0], e.nextElementSibling?.textContent === t("slow.starter")]);

	it("is said under the questions of the empty chat that need the whole assistant, on a computer without a graphics card", async () => {
		const p = await startPlugin({ notes });
		runsOn(p, INTEL);
		await p.chat();
		expect(starters(p)).toEqual([["What", false], ["Summarize", true], ["Which", true]]);
	});

	it.each([
		["with a graphics card", RTX, null],
		["with a small one, which was never measured", "ANGLE (NVIDIA, NVIDIA GeForce GTX 1650 (0x00001F82) Direct3D11 vs_5_0 ps_5_0, D3D11)", null],
		["whose speed was measured and is not that slow", INTEL, 170],
	])("is not said on a computer %s", async (_what, renderer, tokensPerSecond) => {
		const p = await startPlugin({ notes });
		runsOn(p, renderer);
		if (tokensPerSecond) (p.plugin as unknown as { learnReadSpeed(n: number): void }).learnReadSpeed(tokensPerSecond);
		await p.chat();
		expect(starters(p)).toEqual([["What", false], ["Summarize", false], ["Which", false]]);
	});

	it("is said in the checklist when everything is there, for the machine that is picked", async () => {
		const p = await startPlugin({ settings: { semanticSearch: false } });
		runsOn(p, INTEL);
		p.plugin.openSetup();
		const dialog = await p.dialogWith(t("setup.done"));
		expect(dialog.modalEl.textContent).toContain(t("slow.ready"));
		change(control(dialog.modalEl, t("setup.recommend")), "8");
		await until("the list of the other machine", () => dialog.modalEl.textContent!.includes(t("setup.done")) && !dialog.modalEl.textContent!.includes(t("slow.ready")));
	});

	it("a question clicked before anything was measured is told minutes", async () => {
		const p = await startPlugin({ notes, settings: { semanticSearch: false } });
		runsOn(p, INTEL);
		await p.chat();
		p.server.replies = [{ content: "These." }];
		p.server.running = [{ name: "test-model", size: 5.9e9, size_vram: 0 }];
		// The server reads: not a word comes yet.
		let read = () => {};
		const reading = new Promise<void>((r) => (read = r));
		const answer = globalThis.fetch;
		globalThis.fetch = async (...a: Parameters<typeof fetch>) => (await reading, answer(...a));
		p.panel.querySelectorAll<HTMLElement>(".lva-starter")[2].click();
		await until("the wait", () => /about \d+ min[^…]*here…/.test(p.panel.textContent!));
		const [, tokens, minutes] = /Reading about ([\d.]+)k tokens, about (\d+) min/.exec(p.panel.textContent!)!;
		expect(Number(minutes)).toBeGreaterThanOrEqual(Math.floor((Number(tokens) * 1000) / 40 / 60));
		read();
		await p.answered();
	});
});

describe("a model that does not fit into the memory", () => {
	const NO_ROOM = "model requires more system memory (7.4 GiB) than is available (3.1 GiB)";
	const refused = { error: NO_ROOM, status: 400 };
	const help = (p: Started) => p.panel.querySelector(".lva-error .lva-welcome-hint")?.textContent ?? null;
	const buttons = (p: Started) => Array.from(p.panel.querySelectorAll(".lva-error button"), (b) => b.textContent);

	it("is said in plain words under the server's own, and one button makes the window smaller and asks again", async () => {
		const p = await startPlugin();
		p.server.replies = [refused, { content: "Here I am." }];
		await p.ask("Hello?");
		await p.answered();
		expect(p.bubbles).toEqual(["Hello?", NO_ROOM]);
		expect(help(p)).toBe("There is not enough free memory for test-model with a context window of 32768 tokens. Close other programs, or let the plugin use a smaller window.");
		expect(buttons(p)).toEqual([t("memory.askAgain"), t("view.report")]);
		await p.click(t("memory.askAgain"));
		await until("the answer", () => p.bubbles.includes("Here I am."));
		await p.answered();
		// The question stands there once, on screen and for the model.
		expect(p.bubbles).toEqual(["Hello?", "Here I am."]);
		expect(p.server.chats.map((c) => c.options.num_ctx)).toEqual([32768, 16384]);
		expect(p.server.chats[1].messages.filter((m: { role: string }) => m.role === "user")).toHaveLength(1);
		expect(p.saved.numCtx).toBe(16384);
		expect(p.saved.slowMachine[0]).toEqual({ key: "numCtx", from: 32768, to: 16384 });
		expect(p.panel.textContent).toContain("Context window: 32768 → 16384");
	});

	it("with the smallest window already, the way to the checklist is offered in its place", async () => {
		const p = await startPlugin({ settings: { numCtx: 16384 } });
		p.server.replies = [refused];
		await p.ask("Hello?");
		await p.answered();
		expect(help(p)).toContain("That window is already small.");
		expect(buttons(p)).toEqual([t("view.welcome.setup"), t("view.report")]);
	});

	it("a question that had changed a note already is not asked again by itself", async () => {
		const p = await startPlugin({ notes: { "A.md": "alpha\n" } });
		p.server.replies = [{ tool: "edit_note", args: { path: "A.md", old_text: "alpha", new_text: "one" } }, refused];
		await p.ask("Change alpha to one");
		await p.dialogWith("A.md");
		await p.click(t("approve.approve"));
		await p.answered();
		expect(buttons(p)).toEqual([t("memory.smaller"), t("view.report")]);
		await p.click(t("memory.smaller"));
		await until("the window", () => p.saved.numCtx === 16384);
		await settle();
		expect(p.server.chats).toHaveLength(2);
		expect(p.bubbles[0]).toBe("Change alpha to one");
		expect(p.app.text("A.md")).toBe("one\n");
	});

	it("another error, and a server whose window the plugin does not set, get no such advice", async () => {
		const p = await startPlugin();
		p.server.replies = [{ error: "something else", status: 400 }];
		await p.ask("Hello?");
		await p.answered();
		expect([help(p), buttons(p)]).toEqual([null, [t("view.report")]]);
		p.plugin.settings.provider = "openai";
		p.server.replies = [refused];
		await p.ask("And now?");
		await p.answered();
		expect(help(p)).toBeNull();
	});

	it("is expected by the checklist on a computer with little memory and no graphics card, before any speed was measured", async () => {
		const p = await startPlugin();
		runsOn(p, INTEL, 7.8);
		p.plugin.openSetup();
		const dialog = await p.dialogWith(t("setup.memory"));
		expect(dialog.modalEl.textContent).toContain("about 8 GB of memory and no graphics card of its own");
		await p.click(t("setup.slow"));
		await until("the window", () => p.saved.numCtx === 16384);
		await until("the way back", () => Array.from(dialog.modalEl.querySelectorAll("button")).some((b) => b.textContent === t("setup.slowBack")));
		// Not on one with more memory.
		dialog.close();
		await p.plugin.putBackSlowMachine();
		runsOn(p, INTEL, 16);
		p.plugin.openSetup();
		expect((await p.dialogWith(t("setup.done"))).modalEl.textContent).not.toContain(t("setup.memory"));
	});
});

describe("a model that runs without a graphics card", () => {
	const onProcessor = [{ name: "test-model", size: 5.9e9, size_vram: 0, context_length: 32768 }];

	it("is said once, also over a restart, and never as a card that is too small", async () => {
		const p = await startPlugin();
		p.server.running = onProcessor;
		p.server.replies = [{ content: "One." }, { content: "Two." }];
		await p.ask("Hello?");
		await p.answered();
		const said = t("placement.processor", { model: "test-model" });
		await until("the notice", () => p.notices.includes(said));
		await until("it to be remembered", () => p.saved.processorNoticeShown);
		await p.ask("And again?");
		await p.answered();
		expect(p.notices.filter((n) => n.includes("graphics card"))).toEqual([said]);
		expect(p.notices.join("\n")).not.toContain("GPU");

		const again = await startPlugin({ data: { ...p.saved } });
		again.server.running = onProcessor;
		again.server.replies = [{ content: "Three." }];
		await again.ask("Hello?");
		await again.answered();
		await until("the server to be asked how it is loaded", () => again.server.requests.some((r) => r.endsWith("/api/ps")));
		expect(again.notices.filter((n) => n.includes("graphics card"))).toEqual([]);
	});

	it("on a computer that has a card, it is the card that lies idle", async () => {
		const p = await startPlugin();
		runsOn(p, "ANGLE (NVIDIA, NVIDIA GeForce RTX 5070 (0x00002F04) Direct3D11 vs_5_0 ps_5_0, D3D11)");
		p.server.running = onProcessor;
		await p.plugin.checkPlacementOnce();
		expect(p.notices).toEqual([t("placement.unused", { model: "test-model", card: "NVIDIA GeForce RTX 5070" })]);
	});

	it("which is said once on every such computer, whatever the settings carried over from another one say", async () => {
		const said = [t("placement.unused", { model: "test-model", card: "NVIDIA GeForce RTX 5070" })];
		const device: [string, unknown][] = [];
		for (const expected of [said, []]) {
			const p = await startPlugin({ settings: { processorNoticeShown: true, slowMachine: [{ key: "numCtx", from: 32768, to: 16384 }] }, device });
			runsOn(p, "ANGLE (NVIDIA, NVIDIA GeForce RTX 5070 (0x00002F04) Direct3D11 vs_5_0 ps_5_0, D3D11)");
			p.server.running = onProcessor;
			await p.plugin.checkPlacementOnce();
			await p.plugin.checkPlacementOnce();
			expect(p.notices).toEqual(expected);
			device.push(...p.app.device);
		}
	});

	it("is not said to whoever has set the plugin up for a slow machine", async () => {
		const p = await startPlugin();
		await p.plugin.setUpForSlowMachine();
		p.server.running = onProcessor;
		await p.plugin.checkPlacementOnce();
		expect(p.notices).toEqual([]);
	});

	it("a model that is partly on a card is still said in every session, with what helps", async () => {
		const p = await startPlugin();
		p.server.running = [{ name: "test-model", size: 12e9, size_vram: 8e9, context_length: 32768 }];
		await p.plugin.checkPlacementOnce();
		await p.plugin.checkPlacementOnce();
		expect(p.notices).toHaveLength(1);
		expect(p.notices[0]).toContain("Lower the context window in settings to 16384");
	});
});
