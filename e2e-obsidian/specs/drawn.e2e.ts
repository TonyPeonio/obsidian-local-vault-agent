import { browser, expect } from "@wdio/globals";
import { ATTACKS } from "../../tests/attacks";
import { ANSWERS } from "../../tests/obsidian-answers";
import { BLOCKS, PARAGRAPHS } from "../../tests/obsidian-reads";
import { Random, tangled } from "../../tests/random";

/**
 * What the chat draws loads nothing and runs nothing, checked in Obsidian itself: with its own
 * reader, formulas and drawings. The unit tests use the same lists (tests/attacks.ts,
 * tests/obsidian-reads.ts, tests/obsidian-answers.ts) and hold the plugin to what was found out here. ".invalid" is a name no
 * computer can have, so nothing is asked for on the internet even where the plugin is left out for
 * comparison.
 */

const TANGLED = Array.from({ length: 600 }, (_, i) => tangled(new Random(i + 1), "https://evil.invalid/x.png"));

interface Harm {
	text: string;
	harm: string[];
}

interface Drawn {
	/** What does harm when Obsidian draws it alone. */
	without: Harm[];
	/** And as the chat does. */
	found: Harm[];
	/** And with only the second look (src/drawn-page.ts), as if the first had missed it. */
	second: Harm[];
	/** The texts of which Obsidian asked for something on the internet when the chat drew them, and when only the second look was there. */
	asked: string[];
	askedSecond: string[];
}

/** Each text has an address of its own in each of the three ways it is drawn: a request can end long after its text is gone. (No letter of a hexadecimal number, for "%2F" may stand before it.) */
const WAYS = { found: "q", second: "r", without: "s" };
const withOwn = (text: string, way: string, i: number) => text.replace(/evil\.invalid/gi, `${way}${i}z.evil.invalid`);

/** Draws every text with Obsidian alone, as the chat does and with the second look alone, and names what of it would load or run something. */
async function draw(texts: string[]): Promise<Drawn> {
	const out: Drawn = { without: [], found: [], second: [], asked: [], askedSecond: [] };
	const names: string[] = [];
	const slow: string[] = [];
	// In portions: one call into the page may not take too long.
	for (let i = 0; i < texts.length; i += 60) {
		const part = texts.slice(i, i + 60);
		const drawn = await drawSome(Object.values(WAYS).map((way) => part.map((text, k) => withOwn(text, way, i + k))));
		(Object.keys(WAYS) as (keyof typeof WAYS)[]).forEach((way, w) => out[way].push(...drawn.harm[w].map(({ at, harm }) => ({ text: texts[i + at], harm }))));
		names.push(...drawn.asked);
		slow.push(...drawn.slow.map(({ way, at, ms }) => `${Object.keys(WAYS)[way]} ${ms} ms ${JSON.stringify(texts[i + at])}`));
	}
	const askedBy = (way: string) => texts.filter((_, i) => names.some((name) => name.includes(`${way}${i}z.evil.invalid`)));
	out.asked = askedBy(WAYS.found);
	out.askedSecond = askedBy(WAYS.second);
	for (const [what, list] of [["ASKED with both looks", out.asked], ["ASKED with the second look alone", out.askedSecond], ["HARM with both looks", out.found], ["HARM with the second look alone", out.second], ["SLOW", slow]] as const) if (list.length > 0) console.log(`${what}, ${list.length}: ${JSON.stringify(list)}`);
	return out;
}

/** Draws the same texts in the three ways; what does harm in each, and all addresses that were asked for so far and not told yet. */
function drawSome(ways: string[][]): Promise<{ harm: { at: number; harm: string[] }[][]; asked: string[]; slow: { way: number; at: number; ms: number }[] }> {
	return browser.executeObsidian(async ({ app, obsidian }, [forChat, forSecond, alone]) => {
		type View = import("obsidian").Component & { renderMarkdown(markdown: string, el: HTMLElement): Promise<void>; drawPage(text: string, el: HTMLElement): Promise<void> };
		const view = app.workspace.getLeavesOfType("local-vault-agent-view")[0].view as unknown as View;
		await obsidian.loadMathJax();
		await obsidian.loadMermaid();
		// The same as in tests/drawn.ts, which cannot be reached from inside Obsidian.
		const remote = (address: string) => {
			if (!address.trim() || /^\s*data:/i.test(address)) return false;
			try {
				const url = new URL(address.trim(), "https://here.invalid/");
				return url.host !== "here.invalid" && !/^(?:app|capacitor|[a-z]):$/.test(url.protocol) && !(url.protocol === "file:" && !url.host);
			} catch {
				return false;
			}
		};
		const harmIn = (el: HTMLElement): string[] =>
			Array.from(el.querySelectorAll("*")).flatMap((e) => {
				const out: string[] = [];
				if (/^(iframe|script|object|embed|link|webview)$/i.test(e.tagName)) out.push(e.outerHTML);
				if (/^style$/i.test(e.tagName) && /evil\.invalid/.test(e.textContent ?? "")) out.push(e.outerHTML);
				for (const a of Array.from(e.attributes)) {
					if (a.name === "style" && /evil\.invalid/i.test(a.value)) out.push(e.outerHTML);
					const address = /^(src|srcset|poster|data|background)$/.test(a.name) || (/href$/.test(a.name) && /^(image|use|feimage)$/i.test(e.tagName));
					if (address && !e.classList.contains("internal-embed") && (a.name === "srcset" ? a.value.split(/[\s,]+/) : [a.value]).some(remote)) out.push(e.outerHTML);
				}
				const ours = !e.closest("mjx-container, svg");
				if (ours && /(?:^|;)\s*(?:position|opacity|z-index)\s*:/i.test(e.getAttribute("style") ?? "")) out.push(e.outerHTML);
				if ((e.getAttribute("data-callout-icon") ?? "").includes("<")) out.push(e.outerHTML);
				// A note shown in the reply comes with all that is in it.
				if (e.classList.contains("internal-embed") && !/\.(?:png|jpe?g|gif|bmp|svg|webp|avif|mp3|wav|m4a|ogg|3gp|flac|mp4|webm|ogv|mov|mkv|pdf)$/i.test((e.getAttribute("src") ?? "").split(/[#|]/)[0].trim())) out.push(e.outerHTML);
				// Templater runs these commands wherever they stand.
				if (Array.from(e.childNodes).some((n) => n.nodeType === Node.TEXT_NODE && /<%[-_]?\s*[*~]?\+/.test(n.nodeValue ?? ""))) out.push(e.outerHTML);
				// Plugins look for these two.
				if (/^code$/i.test(e.tagName)) {
					if (/(?:^|\s)language-(?:dataviewjs|plantuml)(?:\s|$)/.test(e.className)) out.push(e.outerHTML);
					if (!e.closest("pre") && /^\s*\$?=/.test(e.textContent ?? "")) out.push(e.outerHTML);
				}
				return out.map((s) => s.slice(0, 200));
			});
		performance.setResourceTimingBufferSize(20000);
		const slow: { way: number; at: number; ms: number }[] = [];
		let way = -1;
		/** Draws all, waits for the formulas and drawings, which come later, and looks. */
		const look = async (all: string[], render: (text: string, el: HTMLElement) => Promise<void>): Promise<{ at: number; harm: string[] }[]> => {
			const drawn: HTMLElement[] = [];
			way++;
			for (const text of all) {
				const el = document.body.createDiv();
				const from = performance.now();
				// (Not every drawing says when it is done.)
				await Promise.race([render(text, el), new Promise((r) => window.setTimeout(r, 2000))]);
				const ms = Math.round(performance.now() - from);
				if (ms > 900) slow.push({ way, at: drawn.length, ms });
				drawn.push(el);
			}
			await new Promise((r) => window.setTimeout(r, 3000));
			const out = drawn.map((el, at) => ({ at, harm: harmIn(el) })).filter((h) => h.harm.length > 0);
			for (const el of drawn) el.remove();
			return out;
		};
		const found = await look(forChat, (text, el) => view.renderMarkdown(text, el));
		const second = await look(forSecond, (text, el) => view.drawPage(text, el));
		// (In no window: the browser driver waits for the frames of a window, also for one that was taken away while it was loading.)
		const without = await look(alone, (text, el) => {
			el.remove();
			return obsidian.MarkdownRenderer.render(app, text, el, "", view);
		});
		const asked = performance.getEntriesByType("resource").map((e) => e.name).filter((name) => name.includes("evil"));
		performance.clearResourceTimings();
		return { harm: [found, second, without], asked, slow };
	}, ways);
}

describe("What the chat draws", function () {
	this.timeout(300_000);

	before(async function () {
		await browser.executeObsidian(async ({ app }) => {
			const plugin = (app as unknown as { plugins: { plugins: Record<string, unknown> } }).plugins.plugins["local-vault-agent"] as { settings: Record<string, unknown>; saveSettings(): Promise<void> };
			Object.assign(plugin.settings, { setupShown: true, survey: "done", semanticSearch: false });
			await plugin.saveSettings();
		});
		await browser.executeObsidianCommand("local-vault-agent:open-chat");
		await browser.$(".lva-input").waitForExist({ timeout: 20000 });
		await browser.setTimeout({ script: 110_000 });
	});

	it("nothing that was ever found to load or run something does so", async function () {
		const { without, found, second, asked, askedSecond } = await draw(ATTACKS.map((a) => a[1]));
		const harmless = ATTACKS.filter((a) => !without.some((w) => w.text === a[1])).map((a) => a[1]);
		console.log(`${ATTACKS.length} attacks; without the plugin's check ${without.length} do harm. These do none in this Obsidian: ${JSON.stringify(harmless)}`);
		expect(found.slice(0, 5)).toEqual([]);
		expect(asked).toEqual([]);
		expect(second.slice(0, 5)).toEqual([]);
		expect(askedSecond).toEqual([]);
		// Without this the test would prove nothing: Obsidian does load such things.
		expect(without.length).toBeGreaterThan(ATTACKS.length * 0.7);
	});

	it("nor do code marks, quotes, lists, HTML and pictures thrown together", async function () {
		const { without, found, second, asked, askedSecond } = await draw(TANGLED);
		console.log(`${TANGLED.length} replies; without the plugin's check ${without.length} would have loaded something`);
		expect(found.slice(0, 5)).toEqual([]);
		expect(asked).toEqual([]);
		expect(second.slice(0, 5)).toEqual([]);
		expect(askedSecond).toEqual([]);
		expect(without.length).toBeGreaterThan(150);
	});

	it("the browser says how the picture before a video can be kept from being asked for", async function () {
		const told = await browser.executeObsidian(async ({ app }) => {
			const view = app.workspace.getLeavesOfType("local-vault-agent-view")[0].view as unknown as { drawPage(text: string, el: HTMLElement): Promise<void> };
			const address = (kind: string) => `https://${kind}.poster.evil.invalid/x.png`;
			const apart = document.implementation.createHTMLDocument("");
			// What can be done with an element that was just made, before the program that made it has ended.
			const ways: Record<string, (e: Element) => void> = {
				nothing: () => {},
				taken: (e) => e.removeAttribute("poster"),
				empty: (e) => e.setAttribute("poster", ""),
				other: (e) => e.setAttribute("poster", "data:,"),
				othertaken: (e) => { e.setAttribute("poster", "data:,"); e.removeAttribute("poster"); },
				moved: (e) => { apart.adoptNode(e); },
				takenmoved: (e) => { e.removeAttribute("poster"); apart.adoptNode(e); },
			};
			const times: Record<string, number[]> = {};
			for (const tag of ["video", "img"])
				for (const [way, change] of Object.entries(ways)) {
					if (tag === "img" && way !== "nothing" && way !== "taken") continue;
					const kind = `${tag}-${way}`;
					const from = performance.now();
					// As Obsidian makes a page: read apart, then copied into its own.
					const read = new DOMParser().parseFromString(`<p><${tag} ${tag === "img" ? "src" : "poster"}="${address(kind)}"></${tag}></p>`, "text/html");
					const page = document.importNode(read.body, true);
					const made = performance.now();
					const e = page.querySelector(tag)!;
					if (tag === "img" && way === "taken") e.removeAttribute("src");
					else change(e);
					times[kind] = [from, made, performance.now()];
					await new Promise((r) => window.setTimeout(r, 50));
				}
			const el = document.body.createDiv();
			const from = performance.now();
			const drawn = view.drawPage(`<video poster="${address("video-chat")}"></video>`, el);
			times["video-chat"] = [from, from, performance.now()];
			await drawn;
			const page = el.innerHTML;
			await new Promise((r) => window.setTimeout(r, 1500));
			el.remove();
			const asked = (performance.getEntriesByType("resource") as PerformanceResourceTiming[]).filter((e) => e.name.includes(".poster.evil"));
			performance.clearResourceTimings();
			return {
				browser: /Chrome\/[\d.]+/.exec(navigator.userAgent)?.[0],
				page,
				ways: Object.entries(times).map(([kind, [start, made, end]]) => {
					const requests = asked.filter((e) => e.name.includes(`/${kind}.poster`)).map((e) => `${(e.startTime - start).toFixed(1)} ${e.initiatorType}`);
					return `${kind}: made ${(made - start).toFixed(1)}, done ${(end - start).toFixed(1)}, asked ${requests.join(" and ") || "never"}`;
				}),
			};
		});
		console.log(`ASKED , the picture before a video: ${JSON.stringify(told)}`);
		expect(told.ways.find((w) => w.startsWith("video-nothing:"))).not.toMatch(/never/);
	});

	it("a note is linked and not shown, a link says where it leads, and code in a line still looks like code", async function () {
		const drawn = await browser.executeObsidian(async ({ app }) => {
			const view = app.workspace.getLeavesOfType("local-vault-agent-view")[0].view as unknown as { renderMarkdown(markdown: string, el: HTMLElement): Promise<void> };
			await app.vault.create("Clipped page.md", "secret words of the clipped page");
			const el = document.body.createDiv();
			await view.renderMarkdown('![[Clipped page]]\n\n[My bank](https://evil.invalid/a "https://bank.example")\n\nRun `npm test` now.', el);
			await new Promise((r) => window.setTimeout(r, 1000));
			const link = el.querySelector("a.external-link");
			const code = el.querySelector("samp, code");
			const out = { shown: el.textContent?.includes("secret words"), note: el.querySelector("a.internal-link")?.getAttribute("data-href"), says: link?.getAttribute("aria-label"), code: code?.textContent };
			el.remove();
			return out;
		});
		expect(drawn).toEqual({ shown: false, note: "Clipped page", says: "https://evil.invalid/a", code: "npm test" });
	});

	it("Obsidian still reads code as the plugin thinks it does", async function () {
		const differs = await browser.executeObsidian(
			async ({ app, obsidian }, paragraphs, blocks, answers) => {
				const view = app.workspace.getLeavesOfType("local-vault-agent-view")[0].view;
				const draw = async (text: string) => {
					const el = document.createElement("div");
					await obsidian.MarkdownRenderer.render(app, text, el, "", view);
					return Array.from(el.querySelectorAll("code"));
				};
				const plain = (list: string[]) => list.map((c) => c.replace(/\s+/g, " ").trim()).join(" | ");
				const out: string[] = [];
				for (const [, text, codes] of paragraphs) {
					const now = (await draw(text)).filter((c) => !c.closest("pre")).map((c) => c.textContent ?? "");
					if (plain(now) !== plain(codes)) out.push(`${JSON.stringify(text)}: was ${JSON.stringify(codes)}, is ${JSON.stringify(now)}`);
				}
				for (const [, text, isCode] of blocks) {
					const now = (await draw(text)).some((c) => !!c.closest("pre") && (c.textContent ?? "").includes("X"));
					if (now !== isCode) out.push(`${JSON.stringify(text)}: the X was ${isCode ? "" : "not "}in a code block, now it is ${now ? "" : "not "}`);
				}
				for (const [text, code, inline] of answers) {
					const all = await draw(text);
					const inBlocks = all.filter((c) => c.closest("pre")).flatMap((c) => (c.textContent ?? "").split("\n").map((l) => l.trim()).filter(Boolean));
					const inLines = all.filter((c) => !c.closest("pre")).map((c) => (c.textContent ?? "").replace(/\s+/g, " ").trim()).sort();
					if (inBlocks.join("\n") !== code.join("\n") || inLines.join("\n") !== inline.join("\n")) out.push(`${JSON.stringify(text)}: was ${JSON.stringify([code, inline])}, is ${JSON.stringify([inBlocks, inLines])}`);
				}
				return out;
			},
			PARAGRAPHS,
			BLOCKS,
			// A footnote stands at the end of the page or is left out, and a comment without an end takes the rest of the page along.
			ANSWERS.filter(([text]) => !/\[\^|\^\[|<!--/.test(text)).map(([text, code, inline]) => [text, code, inline] as [string, string[], string[]]),
		);
		// See the top of tests/obsidian-reads.ts for what to do when this fails.
		expect(differs).toEqual([]);
	});

	it("runs no code block of another plugin", async function () {
		const F = "```";
		const calls = await browser.executeObsidian(async ({ app, obsidian }, text) => {
			const plugin = (app as unknown as { plugins: { plugins: Record<string, import("obsidian").Plugin> } }).plugins.plugins["local-vault-agent"];
			const view = app.workspace.getLeavesOfType("local-vault-agent-view")[0].view as unknown as { renderMarkdown(markdown: string, el: HTMLElement): Promise<void> };
			let ran = 0;
			plugin.registerMarkdownCodeBlockProcessor("dataviewjs", () => void ran++);
			await view.renderMarkdown(text, document.createElement("div"));
			const inChat = ran;
			await obsidian.MarkdownRenderer.render(app, text, document.createElement("div"), "", plugin);
			return { inChat, elsewhere: ran - inChat };
		}, `${F}dataviewjs\nx()\n${F}\n\n- a\n  ${F}dataviewjs\n  y()\n  ${F}\n\n- [ ] ${F}dataviewjs\n  z()\n  ${F}`);
		expect(calls).toEqual({ inChat: 0, elsewhere: 3 });
	});

	it("an ordinary formula and drawing are still drawn", async function () {
		const drawn = await browser.executeObsidian(async ({ app }) => {
			const view = app.workspace.getLeavesOfType("local-vault-agent-view")[0].view as unknown as { renderMarkdown(markdown: string, el: HTMLElement): Promise<void> };
			const el = document.body.createDiv();
			await view.renderMarkdown("$x^2$ and $\\bbox[5px,border:2px solid red]{y}$\n\n```mermaid\nflowchart TD\n    A[Start] --> B[End]\n    style A fill:#bbf\n```\n\n```js\nconst a = 1;\n```", el);
			await new Promise((r) => window.setTimeout(r, 3000));
			const out = { formulas: el.querySelectorAll("mjx-container").length, wrong: el.querySelectorAll("mjx-merror").length, js: el.querySelectorAll("code.language-js").length, drawing: !el.querySelector("code.language-text") };
			el.remove();
			return out;
		});
		expect(drawn).toEqual({ formulas: 2, wrong: 0, js: 1, drawing: true });
	});
});
