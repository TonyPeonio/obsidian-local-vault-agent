import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { englishKeys, t } from "../src/i18n";
import { SLASH_COMMANDS } from "../src/mentions";
import { DEFAULT_SETTINGS } from "../src/settings";
import { ALL_TOOLS } from "../src/tools";

/** Every text of the interface, with its places ({name}) left open. */
const en: Record<string, string> = Object.fromEntries(englishKeys().map((k) => [k, t(k)]));

/**
 * The documentation, the release files and the workflows agree with the code. When one of these
 * fails after a change, the document named in the message has to say what is true now.
 */

const read = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const json = (p: string) => JSON.parse(read(p));
const flat = (p: string) => read(p).replace(/\s+/g, " ");
const DOCS = ["README.md", "SECURITY.md", "CONTRIBUTING.md", "AGENTS.md", ...readdirSync("docs").filter((f) => f.endsWith(".md")).map((f) => `docs/${f}`)];

interface Versions {
	manifest: { version: string; minAppVersion: string };
	beta: { version: string; minAppVersion: string };
	package: string;
	lock: string[];
	list: Record<string, string>;
	/** The tag that is being released, in the release job. */
	tag?: string;
}

/**
 * What is wrong with the version numbers. The store reads manifest.json and versions.json on main, so a
 * beta may be in neither; only the release job of a beta copies manifest-beta.json over manifest.json.
 */
function wrongVersions(v: Versions): string[] {
	const wrong: string[] = [];
	const [stable, beta] = [v.manifest.version, v.beta.version];
	const order = (s: string) => s.split(/[-.]/).filter((x) => x !== "beta").map(Number).concat(s.includes("-") ? [] : [Infinity]).slice(0, 4);
	const older = (a: string, b: string) => order(a).map((x, i) => (x === order(b)[i] ? 0 : x - order(b)[i])).find((d) => d !== 0)! < 0;
	for (const s of [stable, beta]) if (!/^\d+\.\d+\.\d+(?:-beta\.\d+)?$/.test(s)) return [`"${s}" is no version`];
	const releasing = stable.includes("-") && stable === beta && v.tag === stable;
	if (stable.includes("-") && !releasing) wrong.push(`manifest.json has a beta (${stable}): every user of the store would get it`);
	if (!stable.includes("-") && v.list[stable] !== v.manifest.minAppVersion) wrong.push(`versions.json has no ${stable}, or another Obsidian for it`);
	for (const s of Object.keys(v.list)) if (s.includes("-")) wrong.push(`versions.json has a beta (${s})`);
	if (older(beta, stable)) wrong.push(`manifest-beta.json (${beta}) is older than manifest.json (${stable})`);
	if (v.package !== stable && !(beta.includes("-") && v.package === beta) && !releasing) wrong.push(`package.json has ${v.package}, manifest.json ${stable}`);
	if (v.lock.some((s) => s !== v.package)) wrong.push(`package-lock.json has ${v.lock.join(" and ")}, package.json ${v.package}`);
	const { version: _, ...a } = v.manifest;
	const { version: __, ...b } = v.beta;
	if (JSON.stringify(a) !== JSON.stringify(b)) wrong.push("manifest-beta.json differs from manifest.json in more than its version");
	return wrong;
}

describe("a version is the same everywhere", () => {
	const version: string = json("manifest.json").version;

	it("in the manifests, the package, its lock file and the list of versions (`npm version <x> --no-git-tag-version` writes them all)", () => {
		const lock = json("package-lock.json");
		expect(wrongVersions({ manifest: json("manifest.json"), beta: json("manifest-beta.json"), package: json("package.json").version, lock: [lock.version, lock.packages[""].version], list: json("versions.json"), tag: process.env.GITHUB_REF_NAME })).toEqual([]);
	});

	it("a beta is made as the guide says, and one that would reach the users of the store is not", () => {
		const m = (v: string) => ({ version: v, minAppVersion: "1.7.2" });
		const at = (stable: string, beta: string, pkg = stable, more: Partial<Versions> = {}): Versions => ({ manifest: m(stable), beta: m(beta), package: pkg, lock: [pkg, pkg], list: { [stable]: "1.7.2" }, ...more });
		const good = { "a release": at("1.0.0", "1.0.0"), "a beta by hand": at("1.0.0", "1.1.0-beta.1"), "a beta by npm": at("1.0.0", "1.1.0-beta.1", "1.1.0-beta.1"), "the job that releases it": at("1.1.0-beta.1", "1.1.0-beta.1", "1.0.0", { list: { "1.0.0": "1.7.2" }, tag: "1.1.0-beta.1" }), "after ten betas": at("1.1.0", "1.2.0-beta.10") };
		for (const [what, v] of Object.entries(good)) expect(wrongVersions(v), what).toEqual([]);
		const bad = {
			"a beta in manifest.json": at("1.1.0-beta.1", "1.1.0-beta.1", "1.1.0-beta.1", { list: {} }),
			"a beta in versions.json": at("1.0.0", "1.1.0-beta.1", "1.0.0", { list: { "1.0.0": "1.7.2", "1.1.0-beta.1": "1.7.2" } }),
			"the lock file forgotten": at("1.1.0", "1.1.0", "1.1.0", { lock: ["1.0.0", "1.0.0"] }),
			"the package forgotten": at("1.1.0", "1.1.0", "1.0.0"),
			"the beta manifest forgotten": at("1.1.0", "1.0.0"),
			"the beta of the version that is out": at("1.1.0", "1.1.0-beta.2"),
			"the list forgotten": at("1.1.0", "1.1.0", "1.1.0", { list: { "1.0.0": "1.7.2" } }),
			"no version": at("1.1", "1.1"),
		};
		for (const [what, v] of Object.entries(bad)) expect(wrongVersions(v), what).toHaveLength(1);
	});

	it("has its release notes", () => {
		for (const v of new Set([version, json("manifest-beta.json").version as string])) {
			expect(existsSync(`release-notes/${v}.md`), `release-notes/${v}.md`).toBe(true);
			expect(read(`release-notes/${v}.md`).trim().length).toBeGreaterThan(200);
		}
	});

	it("the store's rules for the manifest: an id without 'obsidian', a description of at most 250 characters that ends with a full stop", () => {
		const m = json("manifest.json");
		expect(m.id).toBe("local-vault-agent");
		expect(`${m.id} ${m.name} ${m.description}`.toLowerCase()).not.toContain("obsidian");
		expect(m.description.length).toBeLessThanOrEqual(250);
		expect(m.description).toMatch(/\.$/);
		expect(m.isDesktopOnly).toBe(false);
	});
});

describe("links and pictures in the documents", () => {
	/** GitHub's name for a heading. */
	const anchor = (h: string) => h.toLowerCase().replace(/`|\*|\[|\]\([^)]*\)/g, "").replace(/[^\p{L}\p{N}\s_-]/gu, "").trim().replace(/\s/g, "-");

	it("lead somewhere", () => {
		const broken: string[] = [];
		for (const doc of DOCS) {
			for (const m of read(doc).replace(/```[\s\S]*?```/g, "").matchAll(/\]\(([^)\s]+)\)|(?:src|href)="([^"]+)"/g)) {
				const link = m[1] ?? m[2];
				if (/^[a-z]+:/i.test(link)) continue;
				const [file, hash] = link.split("#");
				const target = file ? join(dirname(doc), decodeURIComponent(file)) : doc;
				if (!existsSync(target)) broken.push(`${doc}: ${link}`);
				else if (hash && target.endsWith(".md")) {
					const names = Array.from(read(target).matchAll(/^#{1,6}\s+(.+)$/gm), (h) => anchor(h[1]));
					if (!names.includes(hash)) broken.push(`${doc}: ${link} (no such heading)`);
				}
			}
		}
		expect(broken).toEqual([]);
	});
});

describe("what whoever changes the code is told", () => {
	const both = ["AGENTS.md", "docs/development.md"];
	const words = (doc: string) => Array.from(read(doc).replace(/```[\s\S]*?```/g, "").matchAll(/`([^`\n]+)`/g), (m) => m[1]);

	it("every command there is one", () => {
		const scripts = Object.keys(json("package.json").scripts);
		const named = both.flatMap((doc) => Array.from(read(doc).matchAll(/npm run ([a-z][\w-]*(?::[\w-]+)*)/g), (m) => m[1]));
		expect(named.length).toBeGreaterThan(15);
		// ("npm run bench:*" stands for all of them.)
		expect(named.filter((s) => !scripts.some((x) => x === s || x.startsWith(`${s}:`)))).toEqual([]);
		// The quick ones leave something out, so neither may take the place of the whole.
		expect(json("package.json").scripts.test).toBe("vitest run");
		expect(json("package.json").scripts.build).toContain("eslint . --max-warnings 0");
	});

	it("every file named there exists", () => {
		const paths = both.flatMap((doc) => words(doc).filter((w) => /^(?:src|tests|docs|scripts|e2e-tests|release-notes|\.github)\/[\w./-]*$/.test(w)).map((w) => ({ doc, w })));
		expect(paths.length).toBeGreaterThan(40);
		expect(paths.filter(({ w }) => !existsSync(w))).toEqual([]);
	});

	it("every name of the code in AGENTS.md is in the code", () => {
		const all = (dir: string): string => readdirSync(dir, { withFileTypes: true }).map((e) => (e.isDirectory() ? all(`${dir}/${e.name}`) : e.name.endsWith(".ts") ? read(`${dir}/${e.name}`) : "")).join("\n");
		const code = all("src") + all("tests");
		const names = words("AGENTS.md").map((w) => w.replace(/\(.*\)$/, "")).filter((w) => /^[a-z]+[A-Z]\w*$|^[A-Z][A-Za-z]*[a-z][A-Z]\w*$|^[A-Z]{2,}(?:_[A-Z]+)+$/.test(w));
		expect(names.length).toBeGreaterThan(30);
		expect(names.filter((n) => !new RegExp(`\\b${n}\\b`).test(code))).toEqual([]);
	});
});

describe("what the guide describes is what there is", () => {
	const guide = flat("docs/guide.md");
	const everything = DOCS.map(flat).join(" ");

	it("every command of the chat", () => {
		expect(SLASH_COMMANDS.filter((c) => !new RegExp(`\`${c.name}[\` ]`).test(everything)).map((c) => c.name)).toEqual([]);
	});

	it("every setting, by the name it has on the settings page", () => {
		// (The seven checks of the vault report are told of together.)
		const names = Object.entries(en).filter(([k]) => /^set\..*\.name$/.test(k) && !k.startsWith("set.gardenCheck.")).map(([, name]) => name);
		expect(names.length).toBeGreaterThan(40);
		expect(names.filter((name) => !everything.includes(name))).toEqual([]);
	});

	it("every tool the model has, and how many", () => {
		const NUMBER: Record<number, string> = { 18: "eighteen", 19: "nineteen", 20: "twenty", 21: "twenty-one", 22: "twenty-two" };
		expect(guide).toContain(`The model gets ${NUMBER[ALL_TOOLS.length]} tools`);
		expect(ALL_TOOLS.filter((x) => !guide.includes(`\`${x.name}\``)).map((x) => x.name)).toEqual([]);
	});

	it("every command of the command palette", () => {
		const names = Object.entries(en).filter(([k]) => k.startsWith("cmd.") && k !== "cmd.prompt").map(([, v]) => v.replace(/ \([^)]*\)$/, ""));
		expect(names.length).toBeGreaterThan(20);
		expect(names.filter((n) => !everything.toLowerCase().includes(n.toLowerCase()))).toEqual([]);
	});
});

describe("the numbers the documents give are the defaults", () => {
	const settings = flat("docs/settings.md");
	it.each([
		["**Context window (num_ctx)** — default 32768", DEFAULT_SETTINGS.numCtx, 32768],
		["**Temperature** — default 0.6", DEFAULT_SETTINGS.temperature, 0.6],
		["**Note gists** — off by default", DEFAULT_SETTINGS.gists, false],
		["**Search before the first reply** — on by default", DEFAULT_SETTINGS.preSearch, true],
		["It hands over four passages", DEFAULT_SETTINGS.preSearchPassages, 4],
		["**Quick answers on a slow computer** — on by default", DEFAULT_SETTINGS.quickAnswers, true],
		["**Vault outline** — *Full* by default", DEFAULT_SETTINGS.outlineSize, "full"],
		["**Past chats to keep** — 100", DEFAULT_SETTINGS.pastChats, 100],
		["**Get the model ready while you type** — on by default", DEFAULT_SETTINGS.warmUp, true],
		["**Folder of your prompts** — `Prompts` by default", DEFAULT_SETTINGS.promptsFolder, "Prompts"],
		["**Conventions note** — `AGENT.md` by default", DEFAULT_SETTINGS.conventionsNote, "AGENT.md"],
	])("%s", (sentence, now, then) => {
		expect(settings).toContain(sentence);
		expect(now).toEqual(then);
	});
});

describe("the tests in a real Obsidian", () => {
	const workflow = read(".github/workflows/e2e-obsidian.yml");
	const steps = Array.from(workflow.matchAll(/grep -F "✓ ([^"]+)" wdio\.log/g), (m) => m[1]);
	const files = readdirSync("e2e-tests/specs").map((f) => ({ f, specs: Array.from(read(`e2e-tests/specs/${f}`).matchAll(/\bit\((["'`])(.+?)\1,/g), (m) => m[2]) })).filter((x) => x.specs.length);
	const specs = files.flatMap((x) => x.specs);

	it("every step of the workflow looks for a test that exists: a renamed one would fail for no reason", () => {
		expect(steps.filter((s) => !specs.some((x) => x.includes(s)))).toEqual([]);
	});

	it("a failing test turns the run red, and so does a file of tests that was never run (each file has a step of its own)", () => {
		expect(specs.length).toBeGreaterThan(30);
		expect(workflow).toContain('! grep -Eq "[0-9]+ failing" wdio.log');
		expect(files.filter((x) => !x.specs.some((s) => steps.some((step) => s.includes(step)))).map((x) => x.f)).toEqual([]);
	});
});

/**
 * The page of the plugin in Obsidian's store says in red "Review: Risks" when its scan finds much. It reads every script and
 * style of the repository except in folders and files with these names, letter by letter
 * (https://docs.obsidian.md/community-directory/faq, December 2026). Until 0.17.1 the tests in a real Obsidian lay in a folder
 * with another name, and 1,939 warnings about them stood beside the install button.
 */
const NOT_SCANNED = /^(?:node_modules|dist|build|pkg|test-vault|\.pnpm-store|\.obsidian|esbuild\.config\.mjs|version-bump\.mjs|automation|.*\.(?:tests?|specs?)\..*|tests?|__tests__|testUtils|e2e-tests|mocks|__mocks__|.*\.[cm][jt]s|vite|scripts|docs)$/;

describe("what a visitor reads first", () => {
	it("the store's short text is the one of the manifest, and keeps Obsidian's rules", () => {
		const short = /## Short description\n\n> (.+)\n/.exec(read("docs/store-listing.md"))?.[1] ?? "";
		expect(short).toBe(json("manifest.json").description);
		expect(short.length).toBeLessThanOrEqual(250);
		expect(short).toMatch(/\.$/);
	});

	it("the README's waiting times without a graphics card are the measured ones", () => {
		const [readme, measured] = [flat("README.md"), flat("docs/benchmarks.md")];
		expect(measured).toContain("| 21.0–33.9 s | 226.7–441.1 s |");
		expect(readme).toContain("its first words took 21 to 34 seconds");
		expect(readme).toContain("took 4 to 7 minutes to begin the first time");
	});

	it("whoever finds a hole learns where to tell it, and nothing leads to pages that are switched off", () => {
		expect(read("README.md")).toContain("/blob/main/SECURITY.md");
		expect(read("CONTRIBUTING.md")).toContain("(SECURITY.md)");
		expect(DOCS.filter((f) => read(f).includes("obsidian-local-vault-agent/discussions"))).toEqual([]);
	});
});

describe("what Obsidian's store scans", () => {
	it("is the plugin itself: every other script lies in a folder with a name it leaves out", () => {
		const left = new Set([".git", ".github", ".claude", ".e2e", "src"]);
		const scripts = (dir: string): string[] =>
			readdirSync(dir || ".", { withFileTypes: true }).flatMap((e) => {
				if (NOT_SCANNED.test(e.name) || (dir === "" && left.has(e.name))) return [];
				return e.isDirectory() ? scripts(`${dir}${e.name}/`) : /\.(?:[jt]sx?|css)$/.test(e.name) ? [dir + e.name] : [];
			});
		expect(scripts("").filter((f) => f !== "main.js" && f !== "styles.css")).toEqual([]);
	});

	it("the styles use nothing it has a warning for", () => {
		expect(read("styles.css").match(/clip-path|text-decoration:[^;]*\s(?:dotted|wavy|dashed|double)/g)).toBeNull();
	});
});

describe("the workflows", () => {
	const files = [...readdirSync(".github/workflows").map((f) => `.github/workflows/${f}`), ".github/actions/models/action.yml"];

	it("use one version of each action, and say what they may do", () => {
		const uses = files.flatMap((f) => Array.from(read(f).matchAll(/uses: (?!\.\/)([\w/-]+)@(\S+)(?: # (v\d+)\S*)?/g), (m) => ({ f, action: m[1], version: m[3] ?? m[2] })));
		expect(uses.length).toBeGreaterThan(10);
		for (const { action, version, f } of uses) expect(new Set(uses.filter((u) => u.action === action).map((u) => u.version)), `${action} in ${f}`).toEqual(new Set([version]));
		expect(files.filter((f) => f.includes("/workflows/") && !/^permissions:\n/m.test(read(f)))).toEqual([]);
	});

	it("the one that may write and sign runs only what is named by its exact commit", () => {
		expect(Array.from(read(".github/workflows/release.yml").matchAll(/uses: (\S+)/g), (m) => m[1]).filter((u) => !/@[0-9a-f]{40}$/.test(u))).toEqual([]);
	});

	it("test and build before anything is published", () => {
		const release = read(".github/workflows/release.yml");
		const at = (s: string) => release.indexOf(s);
		expect(at("npm test")).toBeGreaterThan(0);
		expect(at("npm run build")).toBeGreaterThan(at("npm test"));
		expect(at("gh release create")).toBeGreaterThan(at("npm run build"));
		expect(read(".github/workflows/ci.yml")).toMatch(/npm test[\s\S]*npm run build/);
	});
});
