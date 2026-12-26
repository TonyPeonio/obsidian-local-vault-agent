import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { englishKeys, t } from "../src/i18n";

/** Every text of the interface, with its places ({name}) left open. */
const en: Record<string, string> = Object.fromEntries(englishKeys().map((k) => [k, t(k)]));

/**
 * Rules about the source itself: what keeps the plugin private, safe, accepted by the community
 * store, and working on phones. They read the files as text, so they also catch code no test runs.
 *
 * When one fails: the message names the file and the rule. Change the new code, not the rule. The
 * lists here only grow when the person who owns the project decided so; "the test was in the way"
 * is not that.
 */

const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : e.name.endsWith(".ts") ? [join(dir, e.name).replace(/\\/g, "/")] : []));

/** The code of a file without its comments (kept as blank lines, so line numbers stay right). */
function code(path: string): string {
	return readFileSync(path, "utf8")
		.replace(/\r\n/g, "\n")
		.replace(/^\s*(\/\*[\s\S]*?\*\/|\/\/.*)/gm, (c) => c.replace(/[^\n]/g, ""));
}

const SRC = files("src").map((path) => ({ path, text: code(path) }));

/** Every line of the source that matches, as "file:line  text", outside the files that may. */
function found(rule: RegExp, allowed: string[] = []): string[] {
	return SRC.filter((f) => !allowed.includes(f.path)).flatMap((f) => f.text.split("\n").flatMap((line, i) => (rule.test(line) ? [`${f.path}:${i + 1}  ${line.trim().slice(0, 120)}`] : [])));
}

const REQUEST = /\brequestUrl\(|\brequest\(\s*[{"'`]|\bfetch\(|XMLHttpRequest|new WebSocket|new EventSource|sendBeacon|new (?:Shared)?Worker\(/;
/** An address given to something that loads it by itself. */
const LOADS = /\.(?:src|srcset|poster|background|backgroundImage)\s*=(?!=)|new (?:Image|Audio)\b|setAttribute\(\s*["'`](?:src|srcset|poster|style)|\b(?:src|srcset|poster):\s*["'`]?[^"'`]*\$\{|\.style\.(?:background|content|cssText)/;
/** Writes to a file of the vault, through Obsidian or through an editor. The settings page has fields with a `setValue` of their own. */
const WRITE = /\bvault\)?\.(?:create|createBinary|createFolder|modify|modifyBinary|process|append|appendBinary|delete|trash|rename|copy)\(|fileManager\.\w+\(|\beditor\)?\??\.setValue\(|\.(?:replaceSelection|replaceRange|setLine|transaction)\(/i;
/** The same by the file system, where neither the vault nor its excluded folders are asked. */
const ADAPTER = /\badapter\)?\.(?:write|writeBinary|append|appendBinary|process|remove|rmdir|rename|copy|mkdir|trashLocal|trashSystem)\(/;
/** Reads that go to Obsidian itself, which knows nothing of the folders the user excluded. */
const READ = /\bgetMarkdownFiles\(|\.getFiles\(|\bgetAllLoadedFiles\(|\bcachedRead\(|\bapp\.vault\.(?:read|readBinary|getResourcePath)\(|\bmetadataCache\.(?:getFileCache|getCache|getFirstLinkpathDest|resolvedLinks|unresolvedLinks)\b|\bgetActiveFile\(/;
/** A sentence for the user that stands in the code and not in i18n.ts. */
const WORDS_IN_PLACE = /new Notice\(\s*["`][A-Z]|\.(?:setName|setDesc|setButtonText|setPlaceholder|setTooltip|setTitle)\(\s*["`][A-Z]|\btext:\s*["`][A-Z]/;
/** ...and by those that were handed it under this name. */
const STORAGE = /\bstorage\.(?:write|remove|mkdir)\(/;
const NODE = /from "(?:node:[a-z/_]+|fs|fs\/promises|path|os|child_process|worker_threads|net|https?|crypto|url|electron|@electron\/\w+)"|\brequire\(|\bimport\(|\bprocess\.(?:env|platform|cwd)|\bBuffer\./;
const SWITCHED_OFF = /\b(?:it|describe|test)\b(?:\.\w+)*\.(?:only|skip|todo|fails|skipIf|runIf)\b/;

const everywhere = (rule: RegExp) => new RegExp(rule.source, `g${rule.flags}`);
const counted = (rule: RegExp) => Object.fromEntries(SRC.map((f) => [f.path, f.text.match(everywhere(rule))?.length ?? 0]).filter(([, n]) => n));

describe("the rules see what they are for", () => {
	it.each<[string, RegExp, string[], string[]]>([
		["requests", REQUEST, ['await request("https://a.b")', "await requestUrl({ url })", "fetch(url)", "navigator.sendBeacon(url, text)", 'new Worker("x.js")'], ["this.client.chat(x)", "prefetch(x)", "onRequest(x)"]],
		["addresses", LOADS, ["img.src = url;", "new Image()", 'el.setAttribute("src", url)', 'createEl("img", { attr: { src: `https://${host}` } })', "el.style.background = x;"], ["if (a.src === b) c();", "{ src: string }", 'a.setAttribute("aria-label", x)']],
		["writes", WRITE, ["await this.app.vault.modify(file, text);", "app.vault.process(file, f)", 'editor.setValue("")', "view.editor.replaceRange(a, b)", "view.editor.replaceSelection(a)", "e.setLine(1, a)", "editor.transaction({})", "app.fileManager.trashFile(file)"], ["tx.setValue(s.model)", "vault.read(path)", "this.vault.createdAt(x)"]],
		["the file system", ADAPTER, ['app.vault.adapter.process("A.md", f)', 'adapter.trashLocal("A.md")', "adapter.write(a, b)", "adapter.copy(a, b)"], ["adapter.exists(p)", "adapter.read(p)", "adapter.stat(p)"]],
		["reads", READ, ["this.app.vault.getMarkdownFiles()", "await this.app.vault.cachedRead(file)", "app.metadataCache.getFileCache(file)", "app.workspace.getActiveFile()"], ["this.vault.read(path)", "this.vault.listNotes()", "adapter.read(p)"]],
		["words in place", WORDS_IN_PLACE, ['new Notice("Open a note first.")', '.setName("Topic")', 'createEl("p", { text: "Nothing found." })'], ['new Notice(t("notice.busy"))', ".setName(t(key))", '{ text: "·" }', "{ text: name }"]],
		["the file system handed on", STORAGE, ["await this.storage.write(a, b)", "storage.remove(p)"], ["storage.read(p)", "this.storage.exists(p)"]],
		["Node", NODE, ['import { readFile } from "fs/promises";', 'await import("node:fs")', 'require("fs")', "process.env.HOME"], ['import { Notice } from "obsidian";', "vault.process(x)", "this.process()"]],
		["tests that do not run", SWITCHED_OFF, ["it.skip(", "it.skip.each([[1]])(", "describe.only.each(x)(", 'it.todo("x")', "it.skipIf(true)(", "test.fails("], ["it.each([1])(", "plan.skipped", "it('is the only one', f)"]],
	])("%s", (_what, rule, caught, left) => {
		expect(caught.filter((line) => !rule.test(line))).toEqual([]);
		expect(left.filter((line) => rule.test(line))).toEqual([]);
	});
});

describe("nothing leaves the computer unasked", () => {
	it("only main.ts and ollama.ts make requests, so there is one place to check where they go", () => {
		expect(found(REQUEST, ["src/main.ts", "src/ollama.ts"])).toEqual([]);
	});

	it("nothing is given an address to load by itself: a picture in the panel is drawn from the file's own bytes", () => {
		expect(found(LOADS)).toEqual([]);
	});

	it("no address of another computer is in the code, except the pages a person opens with a click", () => {
		const hosts = new Set(SRC.flatMap((f) => Array.from(f.text.matchAll(/https?:\/\/([a-z0-9.-]+)/gi), (m) => m[1].replace(/\.$/, ""))));
		expect([...hosts].sort()).toEqual(["github.com", "localhost", "ollama.com"]);
	});

	it("nothing is drawn from text as HTML: a note or an answer could then load a page or run a script", () => {
		expect(found(/\.(innerHTML|outerHTML)\s*=|insertAdjacentHTML|document\.write|\beval\(|new Function\(|createContextualFragment/)).toEqual([]);
	});

	it("markdown is drawn in one place, after `forDrawing` took out what would load something and what would run", () => {
		expect(found(/MarkdownRenderer\.render/, ["src/view.ts"])).toEqual([]);
		const view = SRC.find((f) => f.path === "src/view.ts")!.text;
		expect(view.match(/MarkdownRenderer\.render\(/g)).toHaveLength(1);
		// What draws has one caller, and that gives it nothing else.
		expect(view).toMatch(/drawPage\(text: string, el: HTMLElement\): Promise<void> \{\s*return drawnApart\(text, el, \(toDraw\) => MarkdownRenderer\.render\(this\.app, toDraw, el, /);
		expect(found(/\bdrawPage\b/).map((line) => line.replace(/^\S+\s+/, ""))).toEqual(["await this.drawPage(forDrawing(markdown), el);", "private drawPage(text: string, el: HTMLElement): Promise<void> {"]);
	});
});

describe("nothing outside the vault is read", () => {
	it("Obsidian is asked for a file by its path in one place, which leaves out those that are not in the vault", () => {
		expect(found(/\bgetFileByPath\(|\bgetAbstractFileByPath\w*\(|\bresolveFileUrl\(|\bresolveFilePath\(/).map((l) => l.replace(/:\d+ .*/, ""))).toEqual(["src/obsidian-vault.ts"]);
	});
});

describe("an excluded folder is never read", () => {
	it("the number of places that ask Obsidian itself is known: use `vault.listNotes()` and `vault.read()`, which leave those folders out", () => {
		// A place that cannot do without asks `commandAllowedOn` or `stopsOnExcluded` first, gets a test with an
		// excluded folder (tests/excluded-commands.test.ts), and is only then counted here.
		expect(counted(READ)).toEqual({ "src/main.ts": 13, "src/obsidian-vault.ts": 17 });
	});
});

describe("a note is changed only where a diff was approved first", () => {
	it("Obsidian's own write functions are called only in the vault layer (and for the plugin's own files)", () => {
		expect(found(WRITE, ["src/obsidian-vault.ts", "src/main.ts", "src/tools/index.ts", "src/undo.ts", "src/agent.ts", "src/settings-tab.ts", "src/view.ts"])).toEqual([]);
	});

	it("the number of places that write or name a file is known: a new one that writes must ask for approval, and then be counted here", () => {
		// (Three go through an editor: a link and an answer a person puts at the cursor with a click.)
		expect(counted(WRITE)).toEqual({
			"src/agent.ts": 1,
			"src/main.ts": 19,
			"src/obsidian-vault.ts": 6,
			"src/settings-tab.ts": 1,
			"src/tools/index.ts": 8,
			"src/undo.ts": 6,
			"src/view.ts": 1,
		});
	});

	it("where all changes were approved at once, one that does something by itself is still shown: each such place asks `mayPassUnseen`", () => {
		const where = (rule: RegExp) => found(rule).filter((line) => !/^src\/(?:note-risks|view|approval|approval-modal|settings|settings-tab|i18n)\.ts/.test(line) && !/\bimport\b/.test(line)).map((line) => line.replace(/:\d+ .*/, ""));
		expect(where(/\bmayPassUnseen\(/)).toEqual(["src/agent.ts", "src/main.ts", "src/main.ts", "src/main.ts"]);
		// A new line that asks whether everything is approved needs the other question too. (The second in agent.ts writes only block ids, the plugin's own.)
		expect(where(/\b(?:autoApprove(?:Edits)?|conversation\.approveAll)\b(?!\s*[:=(])/)).toEqual(["src/agent.ts", "src/agent.ts", "src/agent.ts", "src/main.ts", "src/main.ts", "src/main.ts"]);
	});

	it("the plugin's own files are written only from main.ts, and the number of places is known: a note never is", () => {
		expect(counted(ADAPTER)).toEqual({ "src/main.ts": 6 });
	});

	it("...and from three files that main.ts gives the file system to, each for a path in the plugin's folder", () => {
		expect(counted(STORAGE)).toEqual({ "src/draft.ts": 2, "src/kept-list.ts": 3, "src/past-chats.ts": 5 });
		const given = SRC.flatMap((f) => [...f.text.matchAll(/new (?:PastChats|Draft|KeptFile)\(this\.app\.vault\.adapter, (`[^`]*)/g)].map((m) => `${f.path} ${m[1]}`));
		expect(given).toEqual(["src/main.ts `${pluginDir}/chats", "src/main.ts `${pluginDir}/draft.txt", "src/main.ts `${pluginDir}/${name}"]);
	});
});

describe("the words of the interface", () => {
	it("stand in i18n.ts: the number of older ones written in place only goes down", () => {
		expect(counted(WORDS_IN_PLACE)).toEqual({
			"src/feature-modals.ts": 15,
			"src/help-modals.ts": 2,
			"src/main.ts": 23,
			"src/prompt-modals.ts": 19,
			"src/settings-tab.ts": 3,
			"src/view.ts": 18,
		});
	});
});

describe("runs wherever Obsidian runs", () => {
	it("nothing of Node or Electron is used: the plugin is offered on phones too", () => {
		expect(found(NODE)).toEqual([]);
	});

	it("no regular expression looks behind: older iPhones cannot load a file that has one", () => {
		expect(found(/\(\?<[=!]/)).toEqual([]);
	});

	it("Obsidian is imported only by the files that draw or connect; the rest can be tested alone", () => {
		expect(SRC.filter((f) => /from "obsidian"/.test(f.text)).map((f) => f.path).sort()).toEqual(
			["approval-modal", "feature-modals", "help-modals", "main", "menus", "near-view", "obsidian-vault", "past-chats-modal", "prompt-modals", "settings-tab", "view"].map((n) => `src/${n}.ts`),
		);
	});

	it("a day is the user's own (`localDate`), not the one in Greenwich, which is another for some hours", () => {
		expect(found(/toISOString\(\)\.(?:slice|substring|split)\((?:0, 10|"T")\)/, ["src/note-lines.ts"])).toEqual([]);
	});

	it("the only thing shipped with it is the `diff` library", () => {
		expect(Object.keys(JSON.parse(readFileSync("package.json", "utf8")).dependencies)).toEqual(["diff"]);
	});

	it("timers belong to the window they were made in (a chat in its own window has another)", () => {
		expect(found(/(^|[^.\w])(setTimeout|setInterval|requestAnimationFrame)\(/, ["src/shared-gate.ts"])).toEqual([]);
	});
});

describe("tidy", () => {
	it("nothing is written to the console, and no debugger is left in", () => {
		expect(found(/\bconsole\.|\bdebugger\b/)).toEqual([]);
	});

	it("no test is left alone, switched off or turned round by hand (`.only`, `.skip`, `.todo`, `.fails`, in tables too)", () => {
		// It compares with an old file that is not in the repository, and its other half runs without.
		const known = "it.skipIf(!existsSync(OLD_CHUNKER))(";
		const left = files("tests").filter((p) => !p.endsWith("rules-source.test.ts")).flatMap((p) => readFileSync(p, "utf8").split("\n").flatMap((l, i) => (SWITCHED_OFF.test(l) && !l.includes(known) ? [`${p}:${i + 1}`] : [])));
		expect(left).toEqual([]);
	});

	it("every style the plugin uses is prefixed, so it changes nothing else in Obsidian", () => {
		const css = readFileSync("styles.css", "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
		const selectors = css.match(/[^{}]+(?=\{)/g)!.map((s) => s.trim()).filter((s) => !/^(@|from$|to$|\d+%)/.test(s));
		const loose = selectors.flatMap((s) => s.split(/,(?![^(]*\))/)).map((s) => s.trim()).filter((s) => s && !/lva-|local-vault-agent/.test(s));
		expect(loose).toEqual([]);
	});

	it("every style belongs to something the code draws", () => {
		const used = SRC.map((f) => f.text).join("\n");
		const made = (c: string) => used.includes(c) || Array.from(used.matchAll(/(lva-[a-z-]+-)\$\{/g), (m) => m[1]).some((p) => c.startsWith(p));
		const styles = new Set(Array.from(readFileSync("styles.css", "utf8").replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/\.(lva-[a-z0-9-]+)/g), (m) => m[1]));
		expect([...styles].filter((c) => !made(c))).toEqual([]);
	});
});

describe("the texts of the interface (i18n.ts)", () => {
	const all = SRC.filter((f) => f.path !== "src/i18n.ts").map((f) => f.text).join("\n");
	/** Beginnings of keys that are put together in the code: t(`day.${n}`), and row("set.model") for "set.model.name" and ".desc". */
	const built = [...Array.from(all.matchAll(/`([a-z][A-Za-z]*(?:\.[A-Za-z]+)*\.)\$\{/g), (m) => m[1]), ...Array.from(all.matchAll(/\brow\(\s*"([\w.]+)"/g), (m) => `${m[1]}.`)];

	it("every text is used", () => {
		expect(Object.keys(en).filter((k) => !all.includes(`"${k}"`) && !built.some((b) => k.startsWith(b)))).toEqual([]);
	});

	it("every value a text has a place for is given where it is used, and the other way round", () => {
		const wrong: string[] = [];
		for (const f of SRC) {
			for (const m of f.text.matchAll(/\bt\("([^"]+)"(?:,\s*\{([^{}]*)\})?\)/g)) {
				const text = en[m[1]];
				if (text === undefined) {
					wrong.push(`${f.path}: there is no text "${m[1]}"`);
					continue;
				}
				const places = new Set(Array.from(text.matchAll(/\{(\w+)\}/g), (p) => p[1]));
				const given = new Set((m[2] ?? "").split(",").map((s) => s.trim().split(/[:\s]/)[0]).filter(Boolean));
				if ([...given].some((g) => !/^\w+$/.test(g))) continue;
				for (const p of places) if (!given.has(p)) wrong.push(`${f.path}: "${m[1]}" has a place for {${p}}, which is not given`);
				for (const g of given) if (!places.has(g)) wrong.push(`${f.path}: "${m[1]}" is given ${g}, which it has no place for`);
			}
		}
		expect(wrong).toEqual([]);
	});

	it("no text is empty or has spaces left at its ends", () => {
		expect(Object.entries(en).filter(([, v]) => !v || v !== v.trim()).map(([k]) => k)).toEqual([]);
	});
});

describe("how the files hang together", () => {
	it("where a note's properties end is told by propertiesLength alone (src/note-lines.ts)", () => {
		// "---", any text, "---" in one expression: each one there was took a line across the page for the end, or missed an empty block.
		const own = /\/[^/\n]*---\S*\\n\S*(?:\[\\s\\S\]|\[\^\]|\.)[*+]\S*---/;
		expect(own.test(String.raw`content.replace(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---[ \t]*(\r?\n|$)/, "")`)).toBe(true);
		expect(SRC.filter((f) => f.path !== "src/note-lines.ts" && f.text.split("\n").some((l) => own.test(l))).map((f) => f.path)).toEqual([]);
	});

	it("no two files need each other: which of them is ready first would then decide whether the plugin starts", () => {
		const needs = Object.fromEntries(
			SRC.map((f) => [
				f.path,
				Array.from(f.text.matchAll(/^(?:import|export) (?!type )([^;]*?) from "(\.[^"]+)";/gm))
					.filter((m) => !/^\{\s*(type [^,}]+,?\s*)+\}$/.test(m[1]))
					.map((m) => join(f.path, "..", m[2]).replace(/\\/g, "/"))
					.map((p) => (SRC.some((x) => x.path === `${p}.ts`) ? `${p}.ts` : `${p}/index.ts`)),
			]),
		);
		const circles: string[] = [];
		const done = new Set<string>();
		const walk = (file: string, way: string[]) => {
			if (way.includes(file)) circles.push([...way.slice(way.indexOf(file)), file].join(" → "));
			else if (!done.has(file)) {
				for (const next of needs[file] ?? []) walk(next, [...way, file]);
				done.add(file);
			}
		};
		Object.keys(needs).forEach((f) => walk(f, []));
		expect(circles).toEqual([]);
	});
});
