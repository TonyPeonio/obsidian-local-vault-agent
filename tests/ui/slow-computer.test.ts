import { afterEach, describe, expect, it } from "vitest";
import { guessMachine, type MachineGuess } from "../../src/hardware";
import { t } from "../../src/i18n";
import { change, control, startPlugin, stopPlugin, until, type Started } from "./app";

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
