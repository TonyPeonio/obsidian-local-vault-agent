import { Lexer } from "marked";
import { Code } from "../src/code-in-markdown";
import type { Random } from "./random";

/**
 * The two ways of reading in src/code-in-markdown.ts, each by itself, for tests/readers.test.ts.
 *
 * How a text is read by CommonMark, asked of two: of `marked`, which knows nothing of the plugin, and of
 * the plugin's own reader. Every line of such a text holds a word of its own, W0W, W1W and so on, and of
 * each it is said what it stands in, and whether it stands in one paragraph with the word before it.
 */
export type Kinds = Record<string, { kind: "code" | "raw" | "inline code" | "text"; block: number }>;

interface Token {
	type: string;
	raw: string;
	text: string;
	tokens?: Token[];
	items?: Token[];
	header?: Token[];
	rows?: Token[][];
	codeBlockStyle?: string;
}

const WORD = /W\d+W/g;

/** What `marked` says; null for a text with code that is only indented, which the plugin takes for words on purpose. */
export function asMarkedReads(text: string): Kinds | null {
	const out: Kinds = {};
	let block = 0;
	let indented = false;
	const put = (s: string, kind: Kinds[string]["kind"]) => {
		for (const [w] of s.matchAll(WORD)) out[w] ??= { kind, block };
	};
	const inline = (tokens: Token[] = []) => {
		for (const t of tokens) {
			if (t.type === "codespan") put(t.raw, "inline code");
			else inline(t.tokens);
		}
	};
	const walk = (tokens: Token[]) => {
		for (const t of tokens) {
			block++;
			if (t.type === "code") {
				indented ||= t.codeBlockStyle === "indented";
				put(t.raw, "code");
			} else if (t.type === "html") put(t.raw, "raw");
			else if (t.type === "table")
				for (const row of [t.header!, ...t.rows!]) {
					block++;
					for (const cell of row) {
						inline(cell.tokens);
						put(cell.text, "text");
					}
				}
			else if (t.type === "blockquote") walk(t.tokens!);
			else if (t.type === "list") for (const i of t.items!) walk(i.tokens!);
			else {
				inline(t.tokens);
				put(t.raw, "text");
			}
		}
	};
	walk(new Lexer({ gfm: true }).lex(text) as unknown as Token[]);
	return indented ? null : out;
}

/** What the plugin's reader says. */
export function asThePluginReads(text: string): Kinds {
	const code = new Code(text);
	// (The first is Obsidian's way of reading, the second the common one.)
	const r = code["readings"][1];
	const out: Kinds = {};
	for (const m of text.matchAll(WORD)) {
		const n = code.lineAt(m.index);
		const inCode = code["inline"](n, r).some((spans) => spans?.some(([from, to]) => from <= m.index && m.index < to));
		out[m[0]] = { kind: r.code[n] ? "code" : r.raw[n] ? "raw" : inCode ? "inline code" : "text", block: r.block[n] };
	}
	return out;
}

/** One line for a text: the kind of each word, and "+" where it belongs to the words before it. */
export function said(all: Kinds, words: Iterable<string>): string {
	let last: Kinds[string] | undefined;
	return Array.from(words, (w) => {
		const now = all[w];
		const same = last && now && last.block === now.block && !/code$|raw/.test(`${last.kind} ${now.kind}`.replace(/inline code/g, ""));
		last = now;
		return `${same ? "+" : ""}${now?.kind ?? "?"}`;
	}).join(", ");
}

/** The lines of the code blocks, the inline code and the lines of raw HTML, as the plugin takes Obsidian to read them; null when it says that it cannot tell. */
export function asObsidianReads(text: string): { code: string[]; inline: string[]; raw: string[] } | null {
	const c = new Code(text);
	const r = c["readings"][0];
	if (r.block.includes(-2)) return null;
	const out = { code: [] as string[], inline: [] as string[], raw: [] as string[] };
	const seen = new Set<unknown>();
	const endOf = (n: number) => c.lines[n].start + c.lines[n].text.length;
	for (let n = 0; n < c.lines.length; n++) {
		const words = text.slice(r.words[n], endOf(n)).trim();
		if (r.code[n] && !r.opens[n] && !r.closes[n] && words) out.code.push(words);
		if (r.raw[n] && !r.hidden[n] && !r.commented[n] && words) out.raw.push(words);
		const [spans] = c["inline"](n, r);
		if (spans === null) return null;
		if (!spans || seen.has(spans)) continue;
		seen.add(spans);
		for (const [from, to] of spans) {
			const [first, last] = [c.lineAt(from), c.lineAt(to - 1)];
			let s = text.slice(from, Math.min(to, endOf(first)));
			for (let m = first + 1; m <= last; m++) s += `\n${text.slice(r.words[m], Math.min(to, endOf(m)))}`;
			out.inline.push(s.replace(/^(`+)([^]*?)\1$/, "$2").replace(/\s+/g, " ").trim());
		}
	}
	out.inline.sort();
	return out;
}

const FRONT = ["", "", "", "", "", "> ", "- ", "  ", "   ", "1. ", "2. ", ">", "* ", "10) ", "> > ", "- - ", "> - ", " ", "- > ", "+ ", ">  ", "-\t", ">\t", "1.\t", "-    ", "-   ", "    ", "\t", "     "];
const REST = ["W", "W", "W", "```W", "~~~W", "```", "~~~", "````", "# W", "---", "===", "<div>W", "<div>", "</div>W", "<!-- W", "W -->", "<script>W", "W</script>", "| a | W |", "|---|---|", "W | b", "", "", "", "***", "W ```", "<b> W", "a `W` b", "`W", "W`", "a \\`W` b`", "``W`` c `", "<b c=\"`\"> W `", "| `W` | b |", "<https://a.b/`> W`", "<!-- ` --> W`", "a `<b W` c>", "<?W", "W?>", "<pre>W", "W</pre>", "<!A W>", "<![CDATA[ W", "<b>", "</b>", "a | `W", "\tW", "W\t| b", "<textarea>W", "W</textarea>", "</search>", "<search x>W"];

/** A made-up text of a few lines. */
export function tangledLines(r: Random): string {
	const lines = r.many(2, 7, () => r.pick(FRONT) + r.pick(REST));
	// (A tag alone in an item: `marked` takes the lines below the item along.)
	for (const [i, l] of lines.entries()) if (/(?:[-*+]|\d[.)])\s+<\/?b>$/.test(l)) lines[i] = l.replace(/<\/?b>$/, "W");
	// (What stands between two "---" on top is no markdown.)
	if (lines[0] === "---") lines[0] = "W";
	return lines.map((l, i) => l.replace("W", `W${i}W`)).join("\n");
}
