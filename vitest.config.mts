import { configDefaults, defineConfig } from "vitest/config";
import path from "path";

const file = (p: string) => path.resolve(__dirname, p);
/** Takes as long as all the others together. `npm run test:quick` leaves it out; CI and a release do not. */
const SLOW = ["tests/never-hangs.test.ts"];

/**
 * Three groups, all run by `npm test`. "core": the code without a screen, under plain Node.
 * "ui" (tests/ui): the panels, dialogs and settings, on a page in memory (happy-dom) with a fuller
 * stand-in for Obsidian; no window opens. A new test file is picked up by its folder.
 */
export default defineConfig({
	test: {
		projects: [
			{
				test: { name: "core", testTimeout: 20_000, include: ["tests/*.test.ts"], exclude: [...configDefaults.exclude, ...SLOW], environment: "node", setupFiles: [file("tests/setup.ts")] },
				resolve: { alias: { obsidian: file("tests/obsidian-mock.ts") } },
			},
			{
				test: { name: "slow", testTimeout: 20_000, include: SLOW, environment: "node", setupFiles: [file("tests/setup.ts")] },
				resolve: { alias: { obsidian: file("tests/obsidian-mock.ts") } },
			},
			{
				test: { name: "ui", testTimeout: 20_000, include: ["tests/ui/**/*.test.ts"], environment: "happy-dom", setupFiles: [file("tests/setup.ts")] },
				resolve: { alias: { obsidian: file("tests/ui/obsidian.ts") } },
			},
		],
	},
});
