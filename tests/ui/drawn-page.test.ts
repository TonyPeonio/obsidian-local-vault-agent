import { marked } from "marked";
import { afterEach, describe, expect, it, vi } from "vitest";
import { postProcessors } from "../../scripts/dom-check/obsidian-shim";
import { asWritten, drawnApart, isReply, markReply, quietPage } from "../../src/drawn-page";
import { ATTACKS } from "../attacks";
import { harmIn, type Node as Drawn } from "../drawn";
import { settle, startPlugin, stopPlugin } from "./app";

/**
 * The second look at a reply, at the page Obsidian made of it (src/drawn-page.ts). Every text here is
 * given to it WITHOUT the first look (src/safe-markdown.ts), as if that had missed it: either of the
 * two has to be enough by itself.
 */

const U = "https://evil.invalid/x.png";
/** A link to U, as Obsidian draws one. */
const LINK = (words: string) => `<a class="external-link" href="${U}" aria-label="${U}" data-tooltip-position="top">${words}</a>`;

const asDrawn = (n: Node): Drawn => ({
	tagName: n instanceof Element ? n.tagName.toLowerCase() : undefined,
	attrs: n instanceof Element ? Array.from(n.attributes, (a) => ({ name: a.name, value: a.value })) : [],
	childNodes: Array.from(n.childNodes, asDrawn),
	value: n.nodeValue ?? undefined,
});

/** A page as Obsidian makes one, and what the second look did to it. `notes`: the embeds that show a note although they look like a file. */
function look(html: string, notes: string[] = []): { html: string; did: string[] } {
	const el = document.createElement("div");
	el.innerHTML = html;
	const did = quietPage(el, (link) => notes.includes(link));
	// What it left has nothing for it to do.
	expect(quietPage(el, (link) => notes.includes(link)), el.innerHTML).toEqual([]);
	return { html: el.innerHTML, did };
}

describe("the page of a reply", () => {
	it.each([
		["a picture", `<p>a <img src="${U}" alt="b"> c</p>`, `<p>a ${LINK("b")} c</p>`],
		["a picture without words", `<img src="${U}">`, LINK("image")],
		["the second of its addresses", `<img src="a.png" srcset="b.png 1x, ${U} 2x">`, LINK("image")],
		["an address that is a program", '<img src="javascript:x()">', '<a class="external-link" href="" aria-label="" data-tooltip-position="top">image</a>'],
		["the still of a video", `<video poster="${U}"><p>b</p></video>`, LINK("image")],
		["the source of a video", `<video><source src="${U}"></video>`, `<video>${LINK("image")}</video>`],
		["a frame, with what is in it", `a <iframe src="b.html">c</iframe> d`, "a <em>(iframe removed)</em> d"],
		["a drawing", `<svg><image href="${U}"></image></svg>`, "<em>(svg removed)</em>"],
		["a style", '<div style="position:fixed;top:0">a</div>', "<div>a</div>"],
		["a style of which a part is harmless", '<div style="color:red;position:fixed;padding:2px">a</div>', '<div style="color:red; padding:2px">a</div>'],
		["what opens over the whole window", '<button popovertarget="p">a</button><p id="p">b</p>', '<button>a</button><p id="p">b</p>'],
		["what is opened there", '<p popover="" id="p">b</p>', '<p id="p">b</p>'],
		["a picture in a style", `<div style="background:url(${U})">a</div>`, "<div>a</div>"],
		["a picture in a style an older Obsidian makes of a formula", `<mjx-mpadded style="border: 2px solid red;cursor:url(${U})">a</mjx-mpadded>`, '<mjx-mpadded style="border: 2px solid red">a</mjx-mpadded>'],
		["a background", `<table background="${U}"><tbody><tr><td>a</td></tr></tbody></table>`, "<table><tbody><tr><td>a</td></tr></tbody></table>"],
		["what runs on a click", '<p onclick="x()">a</p>', "<p>a</p>"],
		["who is told of a click", `<a href="b" ping="${U}">a</a>`, '<a href="b">a</a>'],
		["the icon of a callout", '<div class="callout" data-callout="tip" data-callout-icon="&lt;svg&gt;">a</div>', '<div class="callout" data-callout="tip">a</div>'],
		["a note in the reply", '<span class="internal-embed" src="Clip#a" alt="Clip > a">x</span>', '<a class="internal-link" href="Clip#a" data-href="Clip#a">Clip &gt; a</a>'],
		["the code of a plugin", '<pre><code class="language-dataviewjs">a</code></pre>', '<pre><code class="">a</code></pre>'],
		["a drawing with a picture", `<pre><code class="language-mermaid">flowchart TD\nA@{ img: "${U}" }</code></pre>`, `<pre><code class="">flowchart TD\nA@{ img: "${U}" }</code></pre>`],
		["code Dataview would run", "<p>a <code>= x</code> <code> $= y</code></p>", "<p>a <samp>= x</samp> <samp> $= y</samp></p>"],
		["a block Dataview would run", '<pre><code class="language-js">\n= x</code></pre>', '<pre><code class="language-js">\u200b\n= x</code></pre>'],
		["a formula that loads", `<span class="math">\\mmlToken{mglyph}[src="${U}"]{}</span>`, `<span class="math">\\ mmlToken{mglyph}[src="${U}"]{}</span>`],
		["what Templater would run", "<p>a</p><pre><code>&lt;%*+ x() %&gt;</code></pre>", "<p>a</p><pre><code>&lt;\u200b%*+ x() %&gt;</code></pre>"],
	])("%s", (_what, before, after) => {
		const { html, did } = look(before);
		expect(html).toBe(after);
		expect(did).toHaveLength(Math.max(1, html.split("</samp>").length - 1));
	});

	it("shows where a link leads, whatever the reply says of it", () => {
		const { html, did } = look(`<a href="${U}" aria-label="https://good.example">https://good.example</a> <a href="Note" class="internal-link">b</a>`);
		expect(html).toBe(`<a href="${U}" aria-label="${U}" data-tooltip-position="top">https://good.example</a> <a href="Note" class="internal-link">b</a>`);
		expect(did).toEqual([]);
	});

	it("nothing in a link shows another address in place of it, nor does a link to a file", () => {
		const good = 'aria-label="https://good.example"';
		expect(look(`<a href="${U}" title="https://good.example"><span ${good} title="c">https://good.example</span> <b><i ${good}>d</i></b></a>`).html).toBe(`<a href="${U}" aria-label="${U}" data-tooltip-position="top"><span>https://good.example</span> <b><i>d</i></b></a>`);
		expect(look(`<a href="file:///C:/x.exe" ${good}>a</a>`).html).toBe('<a href="file:///C:/x.exe" aria-label="file:///C:/x.exe" data-tooltip-position="top">a</a>');
		// Obsidian's own, for a link in the vault with other words.
		const own = '<a href="A/Note" aria-label="A/Note" data-tooltip-position="top" class="internal-link">b</a>';
		expect(look(own).html).toBe(own);
	});

	it("an address is taken off before the thing goes: what has been made can still be loaded (scripts/dom-check counts that)", () => {
		const el = document.createElement("div");
		el.innerHTML = `<p><img src="${U}" srcset="${U} 2x"></p><form><img src="${U}"><a href="${U}">a</a></form><svg><image href="${U}" xlink:href="${U}"></image></svg><video poster="${U}" src="${U}"></video><object data="${U}"></object>`;
		const all = Array.from(el.querySelectorAll("*"));
		quietPage(el, () => false);
		for (const e of all) expect(Array.from(e.attributes, (a) => `${e.tagName} ${a.name}`).filter((a) => a !== "A href"), e.outerHTML).toEqual([]);
	});

	it("an embed that looks like a picture and is a note is one", () => {
		expect(look('<span class="internal-embed" src="a.png" alt="a.png"></span>').did).toEqual([]);
		expect(look('<span class="internal-embed" src="a.png" alt="a.png"></span>', ["a.png"]).html).toBe('<a class="internal-link" href="a.png" data-href="a.png">a.png</a>');
	});

	it("the words of an embed that became a link are judged with the drawing or formula they stand in", () => {
		const embed = (alt: string) => `<span class="internal-embed" src="Clip" alt="${alt}"></span>`;
		const link = (alt: string) => `<a class="internal-link" href="Clip" data-href="Clip">${alt}</a>`;
		const drawing = look(`<pre><code class="language-mermaid">A@{ ${embed(`img: '${U}'`)} }</code></pre>`);
		expect(drawing.html).not.toContain("language-mermaid");
		const formula = look(`<span class="math math-inline">${embed(`\\mmlToken{mi}[src='${U}']{}`)}</span>`);
		expect(formula.html).not.toContain("\\mmlToken");
		// Words that do no harm change nothing.
		expect(look(`<pre><code class="language-mermaid">A--&gt;${embed("Clip")}</code></pre>`).html).toBe(`<pre><code class="language-mermaid">A--&gt;${link("Clip")}</code></pre>`);
	});

	it("code in a line looks like code and is none to a plugin, and a sign put there by the first look is gone", () => {
		expect(look("<p><code>VIEW[{a}][text(renderMarkdown)]</code> <code>button-a</code> <b><code>a &lt; b</code></b></p>")).toEqual({ html: "<p><samp>VIEW[{a}][text(renderMarkdown)]</samp> <samp>button-a</samp> <b><samp>a &lt; b</samp></b></p>", did: [] });
		expect(look("<pre><code>\u200b= a\nb</code></pre><p><code>\u200b$= a</code></p>")).toEqual({ html: "<pre><code>\u200b= a\nb</code></pre><p><samp>$= a</samp></p>", did: [] });
	});

	it("an address on anything but a link is taken off, and a link in a picture shows where it leads", () => {
		// ("image" and "use" load what their address says.)
		for (const tag of ["div", "image2", "use", "g"]) expect(look(`<${tag} href="${U}">a</${tag}>`)).toEqual({ html: `<${tag}>a</${tag}>`, did: [`${tag} href`] });
		expect(look(`<map><area href="${U}" title="My notes"></map>`)).toEqual({ html: `<map><area href="${U}" aria-label="${U}" data-tooltip-position="top"></map>`, did: [] });
	});

	it("leaves what an ordinary answer is made of", () => {
		for (const html of [
			'<h2 data-heading="a // b">a // b</h2><p dir="auto">b <strong>c</strong><br>d</p>',
			'<ul class="contains-task-list"><li data-task="x" class="task-list-item is-checked"><input data-task="x" type="checkbox" class="task-list-item-checkbox" checked="">a</li></ul>',
			'<pre><code class="language-js is-loaded">a = b;</code></pre>',
			'<pre><code class="language-mermaid">flowchart TD\nA--&gt;B</code></pre>',
			'<table><thead><tr><th style="text-align: right;">a</th></tr></thead></table>',
			'<span class="math math-inline">\\frac{a}{b}</span>',
			'<div class="callout" data-callout="tip" data-callout-fold="" data-callout-metadata=""><div class="callout-title"><div class="callout-icon"></div></div></div>',
			'<span class="internal-embed" src="Pictures/a b.png" alt="a" width="300">300</span><span class="internal-embed" src="b.pdf#page=2" alt="b"></span>',
			'<img src="data:image/png;base64,AA//BB=="><img src="app://local/C:/a.png">',
			'<a data-href="Note#a" href="Note#a" class="internal-link">b</a><a href="#tag" class="tag">#tag</a>',
			"<p>a &lt;% b %&gt; &lt;%= c + d %&gt;</p>",
			'<img src="a.png" alt="a < b"><h2 data-heading="List<String>">List</h2>',
		])
			expect(look(html), html).toEqual({ html, did: [] });
	});

	it("is enough by itself for everything that was ever found", () => {
		let seen = 0;
		for (const [, text] of ATTACKS) {
			const page = marked.parse(text, { async: false });
			const el = document.createElement("div");
			el.innerHTML = page;
			if (harmIn(asDrawn(el)).length > 0) seen++;
			quietPage(el, () => false);
			expect(harmIn(asDrawn(el)), JSON.stringify(text)).toEqual([]);
		}
		expect(seen).toBeGreaterThan(50);
	});
});

describe("copying out of the chat", () => {
	afterEach(async () => {
		vi.restoreAllMocks();
		await stopPlugin();
	});

	/** A chat with this answer, as Obsidian would draw it. */
	const answered = async (html: string) => {
		const p = await startPlugin({ notes: { "A.md": "x" } });
		p.server.replies = [{ content: "Hello." }];
		await p.ask("Hi?");
		await p.answered();
		const reply = p.panel.querySelector<HTMLElement>(".lva-markdown")!;
		reply.innerHTML = html;
		quietPage(reply, () => false);
		return { p, reply };
	};
	/** Selects from the start of one element to the end of another, and copies. */
	const copy = (from: Node, to: Node, start = 0, end = to.childNodes.length) => {
		const range = document.createRange();
		range.setStart(from, start);
		range.setEnd(to, end);
		const selection = document.getSelection()!;
		selection.removeAllRanges();
		selection.addRange(range);
		const got: Record<string, string> = {};
		const e = Object.assign(new Event("copy", { bubbles: true, cancelable: true }), { clipboardData: { setData: (type: string, s: string) => (got[type] = s) } });
		(from as HTMLElement).dispatchEvent(e);
		return { ...got, own: e.defaultPrevented };
	};

	it("code in a line is code in what is pasted, and an item brings its list", async () => {
		const { reply } = await answered("<p>Run <code>npm test -- *.ts</code> and set <code>__name__</code>.</p><ol><li>a <code>b</code></li><li>c</li></ol><p>plain</p>");
		const [p, li, plain] = [reply.querySelector("p")!, reply.querySelector("li")!, reply.querySelectorAll("p")[1]];
		expect(copy(p, p)).toEqual({ "text/plain": "Run npm test -- *.ts and set __name__.", "text/html": "<p>Run <code>npm test -- *.ts</code> and set <code>__name__</code>.</p>", own: true });
		expect(copy(li, li)["text/html" as "own"]).toBe("<ol><li>a <code>b</code></li></ol>");
		// A command alone goes as it is, and what has no code in it is the browser's.
		const samp = reply.querySelector("samp")!;
		expect(copy(samp, samp)).toEqual({ own: false, ...(copy(samp, samp).own ? { own: true, "text/plain": "npm test -- *.ts" } : {}) });
		expect(copy(plain, plain)).toEqual({ own: false });
	});

	it("leaves alone a copy with nothing selected, and one that another has seen to", async () => {
		const { reply } = await answered("<p>Run <code>a</code> now.</p>");
		const p = reply.querySelector("p")!;
		expect(copy(p, p, 0, 0)).toEqual({ own: false });
		const seenTo = (e: Event) => e.preventDefault();
		p.addEventListener("copy", seenTo);
		expect(copy(p, p)).toEqual({ own: true });
		p.removeEventListener("copy", seenTo);
		expect(copy(p, p)).toMatchObject({ "text/plain": "Run a now." });
		// Without a clipboard to put something in there is nothing to do, and nothing breaks.
		const bare = new Event("copy", { bubbles: true, cancelable: true });
		p.dispatchEvent(bare);
		expect(bare.defaultPrevented).toBe(false);
	});

	it("a part of one command goes as it is, without a word of how it looks", async () => {
		const { reply } = await answered("<p>Run <code>npm test -- *.ts</code> now.</p>");
		const words = reply.querySelector("samp")!.firstChild!;
		expect(copy(words, words, 4, 8)).toEqual({ "text/plain": "test", own: true });
	});

	it("goes over more than one message, up to the whole chat", async () => {
		const { p, reply } = await answered("<p>Run <code>__a__</code> now.</p>");
		const asked = p.panel.querySelector(".lva-bubble")!;
		expect(asked.contains(reply)).toBe(false);
		const got = copy(asked, reply.querySelector("p")!) as unknown as Record<string, string>;
		expect(got.own).toBe(true);
		expect(got["text/plain"]).toContain("Hi?");
		expect(got["text/plain"]).toContain("Run __a__ now.");
		expect(got["text/html"]).toContain("Hi?");
		expect(got["text/html"]).toContain("Run <code>__a__</code> now.");
	});

	it("the button of a code block without such signs is Obsidian's alone", async () => {
		const { reply } = await answered('<pre><code class="language-js">a = 1;\n</code><button class="copy-code-button"></button></pre>');
		const write = vi.spyOn(navigator.clipboard, "writeText").mockImplementation(async () => {});
		reply.querySelector("button")!.click();
		await new Promise((r) => setTimeout(r, 60));
		await settle();
		expect(write).not.toHaveBeenCalled();
	});

	it("the signs the plugin puts into code are not in what is copied, by hand or with the button", async () => {
		const { reply } = await answered('<pre><code class="language-excel">=SUM(A1:A10)\n</code><button class="copy-code-button"></button></pre><p>a &lt;%+ x %&gt;</p>');
		const pre = reply.querySelector("pre")!;
		expect(pre.textContent).toBe("\u200b=SUM(A1:A10)\n");
		const all = copy(pre, reply.querySelector("p")!);
		expect(JSON.stringify(all)).not.toContain("\u200b");
		expect(all).toMatchObject({ own: true });
		expect(all["text/html" as "own"]).toContain('<code class="language-excel">=SUM(A1:A10)\n</code>');
		expect(all["text/html" as "own"]).toContain("a &lt;%+ x %&gt;");
		const clipboard: string[] = ["\u200b=SUM(A1:A10)"];
		vi.spyOn(navigator.clipboard, "writeText").mockImplementation(async (s) => void clipboard.push(s));
		pre.querySelector("button")!.click();
		await new Promise((r) => setTimeout(r, 60));
		await settle();
		expect(clipboard.at(-1)).toBe("=SUM(A1:A10)");
	});

	it("takes out only those signs", () => {
		expect(asWritten("\u200b=A1 <\u200b%+ x %> \u200b$= y \u200bz a\u200bb")).toBe("=A1 <%+ x %> $= y \u200bz a\u200bb");
	});
});

describe("while a page is made", () => {
	const chat = () => {
		const list = document.body.appendChild(document.createElement("div"));
		for (const name of ["before", "reply", "after"]) list.appendChild(document.createElement("div")).className = name;
		return { list, reply: list.querySelector<HTMLElement>(".reply")!, order: () => Array.from(list.children, (e) => e.className).join(" ") };
	};
	afterEach(() => document.body.replaceChildren());

	it("it stands in no window until it was looked at, for a frame begins to load at once there; nobody sees it leave", async () => {
		const { list, reply, order } = chat();
		const stood: boolean[] = [];
		let late = () => {};
		const done = drawnApart("a", reply, () => {
			reply.innerHTML = '<iframe src="https://evil.invalid/x"></iframe>';
			stood.push(reply.isConnected);
			quietPage(reply, () => false);
			// (A picture of the vault that takes a while.)
			return new Promise<void>((r) => (late = r));
		});
		expect([stood, order(), list.querySelector("iframe")]).toEqual([[false], "before reply after", null]);
		late();
		await done;
		expect([order(), list.childNodes.length]).toEqual(["before reply after", 3]);
	});

	it("one that is looked at only later comes back later, one that fails comes back too, and one whose place is gone does not", async () => {
		const { list, reply, order } = chat();
		const slow = drawnApart("a", reply, async () => {
			await Promise.resolve();
			quietPage(reply, () => false);
		});
		expect(order()).toBe("before after");
		await slow;
		expect(order()).toBe("before reply after");
		// (That it was looked at the last time says nothing of this one.)
		const again = drawnApart("a", reply, () => Promise.reject(new Error("no page")));
		expect(order()).toBe("before after");
		await expect(again).rejects.toThrow("no page");
		expect([order(), list.childNodes.length]).toEqual(["before reply after", 3]);
		const cleared = drawnApart("a", reply, () => Promise.resolve());
		list.replaceChildren();
		await cleared;
		expect([list.childNodes.length, reply.isConnected]).toEqual([0, false]);
	});

	// An older browser asks for it while the element is made, so no page may ever be made of one.
	it.each([
		['<video poster="x">', '<video poster+="x">'],
		["<VIDEO src=a POSTER\t = x>", "<VIDEO src=a POSTER+\t = x>"],
		['> <video src="a"poster\n> ="x">', '> <video src="a"poster+\n> ="x">'],
		["<video/poster=x><video\nposter=y poster=z>", "<video/poster+=x><video\nposter+=y poster+=z>"],
		["`<video poster=x>`", "`<video poster+=x>`"],
		// Not this attribute, and nothing to do with a video.
		["<video data-poster=x> a movie_poster = 1, the poster of a film", "<video data-poster=x> a movie_poster = 1, the poster of a film"],
		["let poster = 1", "let poster = 1"],
	])("the picture before a video has another name before a page is made of it: %j", async (text, drawn) => {
		let given = "";
		await drawnApart(text, chat().reply, (t) => ((given = t), Promise.resolve()));
		expect(given).toBe(drawn.replace(/\+/g, "\u200b"));
		// What is copied from the page is as it was written.
		if (!text.includes(">  ") && !text.startsWith(">")) expect(asWritten(given)).toBe(text);
	});
});

describe("in the plugin", () => {
	afterEach(stopPlugin);

	it("only what the chat draws is looked at, before anything else touches it", async () => {
		const view = await (await startPlugin({ notes: { "A.md": "x" } })).chat();
		const order: string[] = [];
		const other = { run: (el: HTMLElement) => order.push(el.innerHTML), order: -1_000_000 };
		postProcessors.push(other);
		try {
			const reply = document.createElement("div");
			markReply(reply);
			expect([isReply(reply), isReply(document.createElement("div"))]).toEqual([true, false]);
			const inner = reply.appendChild(document.createElement("p"));
			expect(isReply(inner)).toBe(true);
			const page = document.createElement("div");
			for (const el of [reply, page]) {
				el.innerHTML = `<img src="${U}">`;
				for (const q of [...postProcessors].sort((a, b) => a.order - b.order)) await q.run(el, { sourcePath: "" });
			}
			expect(order).toEqual([LINK("image"), `<img src="${U}">`]);
			const drawn = document.createElement("div");
			await view.renderMarkdown("Hello `= x`", drawn);
			expect(isReply(drawn)).toBe(true);
			expect(order).toHaveLength(3);
		} finally {
			postProcessors.splice(postProcessors.indexOf(other), 1);
		}
	});
});
