import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS, SETTINGS_VERSION, isExcluded, migrateSettings } from "../src/settings";

describe("migrateSettings", () => {
	it("fills defaults for a fresh install", () => {
		const s = migrateSettings(null);
		expect(s).toEqual(DEFAULT_SETTINGS);
		expect(s.settingsVersion).toBe(SETTINGS_VERSION);
	});

	it("moves a version-1 user still on the old 0.3 temperature default to the new default", () => {
		const s = migrateSettings({ temperature: 0.3, model: "qwen3:14b" });
		expect(s.temperature).toBe(DEFAULT_SETTINGS.temperature);
		expect(s.model).toBe("qwen3:14b");
		expect(s.settingsVersion).toBe(SETTINGS_VERSION);
	});

	it("moves a user still on the old 'auto' thinking default to off, and keeps an explicit choice", () => {
		expect(migrateSettings({ thinking: "auto", settingsVersion: 2 }).thinking).toBe("off");
		expect(migrateSettings({ thinking: "auto" }).thinking).toBe("off");
		expect(migrateSettings({ thinking: "on", settingsVersion: 2 }).thinking).toBe("on");
		expect(migrateSettings({ thinking: "auto", settingsVersion: 3 }).thinking).toBe("auto");
	});

	it("version 4: gists go off and a context window above 32k comes back to 32k, once", () => {
		expect(DEFAULT_SETTINGS.gists).toBe(false);
		expect(migrateSettings({ gists: true, settingsVersion: 3 }).gists).toBe(false);
		expect(migrateSettings({ gists: true, settingsVersion: 4 }).gists).toBe(true);
		expect(migrateSettings({ numCtx: 98304, settingsVersion: 3 }).numCtx).toBe(32768);
		expect(migrateSettings({ numCtx: 98304 }).numCtx).toBe(32768);
		expect(migrateSettings({ numCtx: 16384, settingsVersion: 3 }).numCtx).toBe(16384);
		expect(migrateSettings({ numCtx: 98304, settingsVersion: 4 }).numCtx).toBe(98304);
	});

	it("keeps a temperature the user chose", () => {
		expect(migrateSettings({ temperature: 0.1 }).temperature).toBe(0.1);
		expect(migrateSettings({ temperature: 0.3, settingsVersion: 2 }).temperature).toBe(0.3);
	});
});

describe("what an answer links to", () => {
	it("is headings on a new install, so that asking a question never asks to write", () => {
		expect(migrateSettings(null).citations).toBe("headings");
	});

	it("stays as it was on an install already in use", () => {
		expect(migrateSettings({ citations: "blocks", model: "qwen3:14b" }).citations).toBe("blocks");
		expect(migrateSettings({ citations: "off" }).citations).toBe("off");
		expect(migrateSettings({ model: "qwen3:14b" }).citations).toBe("blocks");
	});
});

describe("the first-run checklist flag", () => {
	it("is off for a new install, and on for saved settings from before the flag existed", () => {
		expect(migrateSettings(null).setupShown).toBe(false);
		expect(migrateSettings({ model: "qwen3:14b" }).setupShown).toBe(true);
		expect(migrateSettings({}).setupShown).toBe(true);
	});

	it("keeps a saved value", () => {
		expect(migrateSettings({ setupShown: false, settingsVersion: SETTINGS_VERSION }).setupShown).toBe(false);
		expect(migrateSettings({ setupShown: true }).setupShown).toBe(true);
	});
});

describe("isExcluded", () => {
	it("matches folder prefixes case-insensitively", () => {
		expect(isExcluded("Templates/Daily.md", ["templates"])).toBe(true);
		expect(isExcluded("Projects/Templates.md", ["templates"])).toBe(false);
	});
});
