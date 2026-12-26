import { afterEach, describe, expect, it } from "vitest";
import { t } from "../../src/i18n";
import { startPlugin, stopPlugin, until } from "./app";

/** The first hours on a computer without a graphics card: what it is told, and whether that helps it. */

afterEach(stopPlugin);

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
