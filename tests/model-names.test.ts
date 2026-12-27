import { describe, expect, it } from "vitest";
import { t } from "../src/i18n";
import { canonicalModelName, placementWarning, runsOnProcessor, sameModel } from "../src/ollama";

describe("placementWarning", () => {
	it("warns when the chat model is partly in system RAM and names the fix", () => {
		const running = [
			{ name: "qwen3.5:9b", size: 12.6e9, sizeVram: 9.1e9, contextLength: 98304 },
			{ name: "nomic-embed-text:latest", size: 0.3e9, sizeVram: 0.3e9 },
		];
		expect(placementWarning(running, "qwen3.5:9b")).toMatch(/only partly on the GPU \(9\.1 of 12\.6 GB at a 96k context\).*Lower the context window/);
		expect(placementWarning(running, "nomic-embed-text")).toBeUndefined();
		expect(placementWarning([{ name: "qwen3.5:9b", size: 8e9, sizeVram: 8e9 }], "qwen3.5:9b")).toBeUndefined();
		expect(placementWarning([], "qwen3.5:9b")).toBeUndefined();
	});

	it("says nothing about a card where there is none: a model with nothing on the GPU is another case", () => {
		for (const contextLength of [undefined, 16384, 32768]) {
			const running = [{ name: "qwen3.5:4b", size: 5.9e9, sizeVram: 0, contextLength }];
			expect(placementWarning(running, "qwen3.5:4b")).toBeUndefined();
			expect(runsOnProcessor(running, "qwen3.5:4b")).toBe(true);
		}
		expect(runsOnProcessor([{ name: "qwen3.5:4b", size: 5.9e9, sizeVram: 1e9 }], "qwen3.5:4b")).toBe(false);
		expect(runsOnProcessor([{ name: "nomic-embed-text", size: 0.3e9, sizeVram: 0 }], "qwen3.5:4b")).toBe(false);
	});

	it("advises only what would change something: a smaller window than the one in use, a smaller model than the one in use", () => {
		const partly = (model: string, contextLength?: number, file = 6.6e9) => placementWarning([{ name: model, size: 9e9, sizeVram: 4e9, contextLength }], model, file)?.replace(/^.*several times slower\. /, "");
		expect(partly("qwen3.5:9b", 65536)).toBe("Lower the context window in settings (32768, or 16384 on an 8 GB card) or pick a smaller model such as qwen3.5:4b.");
		expect(partly("qwen3.5:9b")).toBe("Lower the context window in settings (32768, or 16384 on an 8 GB card) or pick a smaller model such as qwen3.5:4b.");
		expect(partly("qwen3.5:9b", 32768)).toBe("Lower the context window in settings to 16384 or pick a smaller model such as qwen3.5:4b.");
		expect(partly("qwen3.5:9b", 16384)).toBe("Pick a smaller model such as qwen3.5:4b.");
		expect(partly("qwen3.5:4b", 32768)).toBe("Lower the context window in settings to 16384.");
		expect(partly("qwen3.5:4b", 16384)).toMatch(/^Close other programs that use the graphics card/);
		// A model whose file is smaller than the one it would name, however much it takes with its window; and one whose file is not known.
		for (const file of [2e9, 0]) {
			expect(partly("llama3.2:3b", 32768, file)).toBe("Lower the context window in settings to 16384.");
			expect(partly("llama3.2:3b", 16384, file)).toBe(t("placement.others"));
		}
		expect(placementWarning([{ name: "llama3.2:3b", size: 9e9, sizeVram: 4e9, contextLength: 16384 }], "llama3.2:3b")).toContain(t("placement.others"));
	});
});

describe("model names", () => {
	it("treats an untagged name and its :latest form as the same model, case-insensitively", () => {
		expect(sameModel("nomic-embed-text", "nomic-embed-text:latest")).toBe(true);
		expect(sameModel("nomic-embed-text:latest", "nomic-embed-text")).toBe(true);
		expect(sameModel("Qwen3.5:9b", "qwen3.5:9b")).toBe(true);
		expect(sameModel(" qwen3.5:9b ", "qwen3.5:9b")).toBe(true);
	});

	it("keeps different tags and different names apart", () => {
		expect(sameModel("qwen3.5:9b", "qwen3.5:4b")).toBe(false);
		expect(sameModel("qwen3.5:9b", "qwen3.5")).toBe(false);
		expect(sameModel("nomic-embed-text", "mxbai-embed-large")).toBe(false);
		expect(sameModel("hf.co/OBLITERATUS/gemma-4-E4B-it-OBLITERATED:Q4_K_M", "hf.co/obliteratus/gemma-4-e4b-it-obliterated:q4_k_m")).toBe(true);
	});

	it("canonicalises the way ollama list reports names", () => {
		expect(canonicalModelName("nomic-embed-text:latest")).toBe("nomic-embed-text");
		expect(canonicalModelName("qwen3.5:9b")).toBe("qwen3.5:9b");
		expect(canonicalModelName("")).toBe("");
	});

	it("finds an installed model in a listing the way the startup check and the settings test do", () => {
		const listed = [{ name: "nomic-embed-text:latest" }, { name: "qwen3.5:9b" }];
		const missing = ["qwen3.5:9b", "nomic-embed-text", "phi4:14b"].filter((want) => !listed.some((m) => sameModel(m.name, want)));
		expect(missing).toEqual(["phi4:14b"]);
	});
});
