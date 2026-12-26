/**
 * What in a markdown text is certainly code, for safe-markdown.ts.
 *
 * What stands in code is shown and never loaded, so it can be left as it is. But whether something is
 * code depends on everything before it: a formula, a link or a word in *stars* that starts first takes
 * a backtick with it, and Obsidian does not read all of that as other programs do. Whoever writes a
 * text to trick the reader looks for such places. So the text is read in several ways, and only what
 * is code by all of them is "code"; what is code by some is "doubt". The way that counts most is
 * Obsidian's own (`obsidian` below): its rules were found out by giving its reader thousands of texts.
 * The other is CommonMark, the common standard. Pure: no DOM, no Obsidian.
 *
 * No part may take time that grows with the square of the text: a small model can get stuck and write
 * the same few characters thousands of times. See STEPS.
 */

export interface Line {
	start: number;
	text: string;
}

function linesOf(text: string): Line[] {
	const out: Line[] = [];
	let start = 0;
	for (const m of text.matchAll(/\r\n|\n|\r|$/g)) {
		if (m.index < start) continue;
		out.push({ start, text: text.slice(start, m.index) });
		start = m.index + m[0].length;
		if (!m[0]) break;
	}
	return out;
}

/** More quotes and lists, or emphasis and links, inside each other than anyone writes. */
const DEEP = 60;
/** How many characters after a link's "](" are looked through for its end. */
const FAR = 4000;
/** How many characters may be looked at, counting each time, to find the inline code of one text. What is not found by then counts as not certain. */
const STEPS = 20_000_000;

/** Places in the text, from the first character to after the last. */
type Spans = [number, number][];

/* ------------------------------------------------------------------- blocks of lines --- */

/** One way of reading the text: which lines are a code block, and which lines form one paragraph (or heading, or item), where inline code can be. */
interface Reading {
	/** The line belongs to a code block, its fences included. */
	code: boolean[];
	/** The line is code only because it is indented (Obsidian's only). */
	indented: boolean[];
	/** The line opens a code block. */
	opens: boolean[];
	/** The line closes one. */
	closes: boolean[];
	/** Where in the text the words of each code block start (Obsidian's only). */
	starts: number[];
	/** Lines with the same number are one block of running text; -1 is a line where nothing is inline code, and UNSURE one of which nothing can be told. */
	block: number[];
	/** The line is a row of a table: each cell is read by itself. */
	row: boolean[];
	/** Where in the text the words of the line start, after the marks of its quotes and lists. */
	words: number[];
	/** The line is given on as it is, as raw HTML (or is in a formula or comment). */
	raw: boolean[];
	/** Lines that begin with a comment of HTML, a block of its own that is closed further on. */
	comments: Set<number>;
	/** The line is a comment, or in a formula: nothing in it is drawn as a tag or a picture. */
	hidden: ("comment" | "formula" | undefined)[];
	/** The line is a comment of Obsidian's, or has the end of one. */
	commented: boolean[];
	/** Whether running text is read as Obsidian does. */
	obsidian: boolean;
	/** What was found out about the inline code around a line, kept by its block. */
	known: Map<number, (Spans | null)[]>;
}

const UNSURE = -2;

const NAME = "[a-z][a-z0-9-]*";
const ATTRIBUTE = "\\s+[a-z_:][\\w.:-]*(?:\\s*=\\s*(?:[^\"'=<>`\\u0000-\\u0020]+|'[^']*'|\"[^\"]*\"))?";
const TAG = `<${NAME}(?:${ATTRIBUTE})*\\s*/?>|</${NAME}\\s*>`;

/** The tags that start raw HTML wherever they begin a line, by every way of reading. */
const BLOCK_TAGS = "address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|meta|nav|noframes|ol|optgroup|option|p|param|section|title|summary|table|tbody|td|tfoot|th|thead|tr|track|ul";
const blockTag = (names: string) => new RegExp(`^ {0,3}</?(?:${names})(?:\\s|/?>|$)`, "i");
/** HTML that starts a block of raw HTML, in which backticks mean nothing. It ends with a blank line, or as written behind it. */
const HTML: [RegExp, RegExp | null][] = [
	[/^ {0,3}<(?:script|pre|style)(?:[\s>]|$)/i, /<\/(?:script|pre|style)>/i],
	[/^ {0,3}<!--/, /-->/],
	[/^ {0,3}<\?/, /\?>/],
	[/^ {0,3}<!\[CDATA\[/, /\]\]>/],
	[/^ {0,3}<![a-z]/i, />/],
	[blockTag(`${BLOCK_TAGS}|hgroup|pre|source`), null],
];
/**
 * The common standard has two more tags. (Any of the four ends what one of them has started.) Three it does not
 * have: "</pre>" below a line of words is a word like another, and a backtick before it can have its partner behind it.
 */
const COMMON_HTML: [RegExp, RegExp | null][] = [[/^ {0,3}<(?:script|pre|style|textarea)(?:[\s>]|$)/i, /<\/(?:script|pre|style|textarea)>/i], ...HTML.slice(0, -1), [blockTag(`${BLOCK_TAGS}|search`), null]];
/** Whether a line starts with HTML that is given on as it is, even when the tag has no end. */
export const startsHtml = (line: string) => HTML.some(([re]) => re.test(line));

/** Any other tag starts one when it is alone on its line, and not in the middle of a paragraph. */
const HTML_ALONE = new RegExp(`^ {0,3}(?:${TAG})\\s*$`, "i");

/*
 * In the expressions below [ \t] and \s are not the same: a no-break space, which pages of the web are
 * full of, is a word like any other after the "```" that should close a block.
 */

/** What a paragraph, a quote or a list can be ended by. Of a line that is not indented by four; what must be so is said where it is used. */
const FENCE = /^[ \t]*(`{3,}(?=[^`]*$)|~{3,})/;
const QUOTE = /^[ \t]*> ?/;
const HEADING = /^[ \t]*#{1,6}(?:[ \t]|$)/;
const RULE = /^[ \t]*([-*_])(?: *\1){2,} *$/;
const ITEM = /^[ \t]*([-*+]|\d+[.)])(?=[ \t]|$)/;
/** In the middle of a paragraph only a "1." starts a list. */
const FIRST_ITEM = /^[ \t]*(?:[-*+]|1[.)])(?=[ \t]|$)/;
const FOOTNOTE = /^[ \t]*\[\^[^\]\t ]+\]:/;
const FORMULA = /^ *(\${2,})[^$]*$/;
const COMMENT = /^ *%%[^%]*$/;
const INDENTED = /^(?: {4}|\t)/;
const BLANK = /^[ \t]*$/;
/** The box of a task and the head of a callout: what follows is a block of its own. */
const TASK = /^\[.\][ \t]/;
const CALLOUT = /^\[![^\]]+\][+-]?(?:\s|$)/;

function closesFence(line: string, fence: string): boolean {
	const m = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
	return !!m && m[1][0] === fence[0] && m[1].length >= fence.length;
}

/** How many columns the space in front of a line takes. */
function indentOf(line: string): number {
	let columns = 0;
	for (const c of line) {
		if (c === " ") columns++;
		else if (c === "\t") columns += 4 - (columns % 4);
		else break;
	}
	return columns;
}

/** A line without so many columns of the space in front of it. A tab goes as a whole. */
function dedent(line: string, columns: number): string {
	let i = 0;
	for (let at = 0; at < columns && /[ \t]/.test(line[i] ?? ""); i++) at = line[i] === "\t" ? at + 4 - (at % 4) : at + 1;
	return line.slice(i);
}

/** The line under the head of a table: each cell has a "-" or ":", and only the first can be empty. */
function isTableRule(line: string): boolean {
	if (!line.includes("|", 1) || !/^[\s|:-]*$/.test(line)) return false;
	const cells = line.split("|");
	return cells.some((c) => c.trim()) && cells.slice(1, -1).every((c) => c.trim());
}

function reading(lines: Line[], obsidian: boolean): Reading {
	return { code: [], indented: [], opens: [], closes: [], starts: [], block: lines.map(() => -1), row: [], words: lines.map((l) => l.start), raw: [], comments: new Set(), hidden: [], commented: [], obsidian, known: new Map() };
}

/** The line at which the properties on top end, or -1. They are shown as they are, as code is. */
const frontEnd = (lines: Line[]) => (lines[0].text === "---" ? lines.findIndex((l, i) => i > 0 && /^---[ \t]*$/.test(l.text)) : -1);

/* ------------------------------------------------------------- the blocks of Obsidian --- */

/** A line, or what is left of it within a quote or an item: always its end. `n` is -1 for one that is not in the text. */
interface Row {
	n: number;
	text: string;
}

/** How many characters are looked through for the end of a definition. */
const WINDOW = 4000;
/** So far into a footnote Obsidian looks whether something else starts. */
const NOTE_WINDOW = 1024;

/**
 * Where the definition of a link ("[name]: address "title"") that starts `text` ends; -1 when it is
 * none. The address and the title can each stand on a line of their own, and a title go on over many.
 * An address in "<…>" also: "[a]: <b" takes the lines after it along, a "```" too. null: it goes on
 * after the end of `text`.
 */
function definitionEnd(text: string): number | null {
	const label = /^[ \t]*\[(?!\^)(?:[^\]\\]|\\[^])+\]:[\t \n]*/.exec(text);
	if (!label) return /^[ \t]*\[(?!\^)(?:[^\]\\]|\\[^])*$/.test(text) ? null : -1;
	let i = label[0].length;
	const pointed = /^<[^>[\]]*>/.exec(text.slice(i))?.[0] ?? "";
	if (!pointed && text[i] === "<") return /[>[\]]/.test(text.slice(i)) ? -1 : null;
	i += pointed.length;
	// "<>https://…" is that address.
	if (pointed.length < 3) {
		const bare = /^[^\s[\]]+/.exec(text.slice(i));
		if (!bare) return i < text.length ? -1 : null;
		i += bare[0].length;
	}
	const gap = /^[\t \n]*/.exec(text.slice(i))![0].length;
	const open = text[i + gap] ?? "";
	if (open && "\"'(".includes(open)) {
		if (gap === 0) return -1;
		const close = open === "(" ? ")" : open;
		for (i += gap + 1; i < text.length && text[i] !== close; i++) if (text[i] === "\n" && (text[++i] === "\n" || text[i] === close)) return -1;
		if (i++ >= text.length) return null;
	}
	i += /^[ \t]*/.exec(text.slice(i))![0].length;
	return i >= text.length || text[i] === "\n" ? i : -1;
}

/**
 * The blocks as Obsidian's own reader makes them. It works from the outside in: a quote, a list or a
 * footnote is first cut out as a whole, by rules that know nothing of what is in it (a list ends in
 * the middle of a code block), then the marks are taken off its lines and what is left is read by
 * itself. So does this. The order of the steps in blocks() is that of Obsidian.
 */
class ObsidianBlocks {
	readonly out: Reading;
	private id = 0;
	/** From some line on nothing can be told. */
	private lost = false;
	/** The last line in which the name of a definition can end. */
	private lastLabel: number;

	constructor(
		private lines: Line[],
		front: boolean,
	) {
		this.out = reading(lines, true);
		this.lastLabel = lines.reduce((last, l, n) => (l.text.includes("]:") ? n : last), -1);
		const first = front ? frontEnd(lines) + 1 : 0;
		for (let n = 0; n < first; n++) this.put({ n, text: "" }, { code: true });
		this.blocks(
			lines.slice(first).map((l, i) => ({ n: first + i, text: first + i === 0 ? l.text.replace(/^\ufeff/, "") : l.text })),
			0,
		);
	}

	private put(row: Row, is: { code?: boolean; opens?: boolean; block?: number; row?: boolean; raw?: boolean; hidden?: "comment" | "formula" } = {}): void {
		if (row.n < 0) return;
		const { out } = this;
		out.code[row.n] = is.code ?? false;
		out.opens[row.n] = is.opens ?? false;
		out.block[row.n] = is.block ?? -1;
		out.row[row.n] = is.row ?? false;
		out.words[row.n] = this.lines[row.n].start + this.lines[row.n].text.length - row.text.length;
		if (is.raw) out.raw[row.n] = true;
		out.hidden[row.n] = is.hidden;
	}

	/** Too deep or too long to follow: nothing from this line on is certainly code. */
	private giveUp(rows: Row[], k: number): void {
		this.lost = true;
		const from = rows.slice(k).find((r) => r.n >= 0)?.n ?? this.lines.length;
		for (let n = from; n < this.lines.length; n++) this.put({ n, text: this.lines[n].text }, { block: UNSURE });
	}

	private blocks(rows: Row[], depth: number): void {
		if (depth > DEEP) return this.giveUp(rows, 0);
		for (let k = 0; k < rows.length && !this.lost; ) {
			const row = rows[k];
			const { text } = row;
			const next = rows[k + 1]?.text;
			const fence = FENCE.exec(text)?.[1];
			if (BLANK.test(text)) {
				if (this.out.hidden[row.n] === undefined) this.put(row);
				k++;
			} else if (INDENTED.test(text)) k = this.indented(rows, k);
			else if (FORMULA.test(text) && next !== undefined) k = this.formula(rows, k);
			else if (COMMENT.test(text)) k = this.comment(rows, k);
			else if (fence) k = this.fenced(rows, k, fence);
			else if (QUOTE.test(text)) k = this.quote(rows, k, depth);
			else if (HEADING.test(text)) this.put(rows[k++], { block: ++this.id });
			else if (RULE.test(text)) this.put(rows[k++]);
			else if (ITEM.test(text)) k = this.list(rows, k, depth);
			else if (isUnderlined(next)) {
				this.put(row, { block: ++this.id });
				this.put(rows[k + 1]);
				k += 2;
			} else k = this.html(rows, k) ?? this.note(rows, k, depth) ?? this.definition(rows, k) ?? this.table(rows, k) ?? this.paragraph(rows, k);
		}
	}

	private indented(rows: Row[], k: number): number {
		let end = k;
		for (let j = k; j < rows.length; j++) {
			if (INDENTED.test(rows[j].text)) end = j;
			else if (!BLANK.test(rows[j].text)) break;
		}
		for (let j = k; j <= end; j++) {
			this.put(rows[j], { code: true });
			if (rows[j].n >= 0) this.out.indented[rows[j].n] = true;
		}
		this.startsAt(rows.slice(k, end + 1));
		return end + 1;
	}

	/** Remembers where the words of a code block start. */
	private startsAt(inner: Row[]): void {
		const first = inner.find((r) => r.text.trim());
		if (first) this.out.starts.push(this.out.words[first.n] + first.text.length - first.text.trimStart().length);
	}

	private formula(rows: Row[], k: number): number {
		const closes = new RegExp(`^[^$]*\\\${${FORMULA.exec(rows[k].text)![1].length},} *$`);
		let end = k + 1;
		while (end < rows.length - 1 && !closes.test(rows[end].text)) end++;
		for (let j = k; j <= end; j++) this.put(rows[j], { hidden: "formula", raw: j > k });
		return end + 1;
	}

	/** After its "%%" the line goes on as a line of its own. */
	private comment(rows: Row[], k: number): number {
		this.put(rows[k], { hidden: "comment" });
		if (rows[k].n >= 0) this.out.commented[rows[k].n] = true;
		for (let j = k + 1; j < rows.length; j++) {
			if (rows[j].n >= 0) this.out.commented[rows[j].n] = true;
			this.put(rows[j], { hidden: "comment", raw: true });
			const end = rows[j].text.indexOf("%%");
			if (end < 0) continue;
			rows[j] = { n: rows[j].n, text: rows[j].text.slice(end + 2) };
			return j;
		}
		return rows.length;
	}

	private fenced(rows: Row[], k: number, fence: string): number {
		this.put(rows[k], { code: true, opens: true });
		let end = k + 1;
		while (end < rows.length && !closesFence(rows[end].text, fence)) this.put(rows[end++], { code: true });
		this.startsAt(rows.slice(k + 1, end));
		if (end === rows.length) return end;
		this.put(rows[end], { code: true });
		if (rows[end].n >= 0) this.out.closes[rows[end].n] = true;
		return end + 1;
	}

	private quote(rows: Row[], k: number, depth: number): number {
		const inner: Row[] = [];
		let callout = false;
		let j = k;
		for (; j < rows.length; j++) {
			const { n, text } = rows[j];
			const marks = QUOTE.exec(text)?.[0];
			// A line can lack them, when it is none that starts something else.
			if (marks === undefined && (!text.trim() || INDENTED.test(text) || breaks(rows, j) || isUnderlined(rows[j + 1]?.text))) break;
			let rest = text.slice(marks?.length ?? 0);
			const head = j === k ? CALLOUT.exec(rest)?.[0] : undefined;
			if (head !== undefined) {
				callout = true;
				rest = rest.slice(head.length);
			}
			inner.push({ n, text: rest });
		}
		// The title of a callout is read by itself.
		if (callout && inner[0].text) this.blocks([inner.shift()!], depth + 1);
		if (!this.lost) this.blocks(inner, depth + 1);
		return j;
	}

	private list(rows: Row[], k: number, depth: number): number {
		const items: { rows: Row[]; indent: number }[] = [];
		let kind = "";
		/** Empty lines that belong to the item only if more of it comes. */
		let blanks: Row[] = [];
		let blank = false;
		let j = k;
		for (; j < rows.length; j++) {
			const { text } = rows[j];
			const item = items[items.length - 1];
			const mark = item && indentOf(text) >= item.indent ? null : markOf(text);
			if (mark?.kind) {
				if (kind && mark.kind !== kind) break;
				kind = mark.kind;
				if (RULE.test(text)) break;
				if (blanks.length > 0) item.rows.push({ n: -1, text: "" });
				for (const b of blanks) this.put(b);
				blanks = [];
				blank = false;
				items.push({ rows: [rows[j]], indent: mark.columns });
				continue;
			}
			const columns = mark?.columns ?? indentOf(text);
			const before = blank;
			blank = !text.trim();
			if (columns >= item.indent || columns > 4 || (!blank && !before && !breaksItem(text))) {
				for (const b of blanks) item.rows.push(b);
				item.rows.push(rows[j]);
				blanks = [];
			} else if (blank) blanks.push(rows[j]);
			else break;
		}
		for (const item of items) if (!this.lost) this.blocks(withoutMarks(item.rows), depth + 1);
		return j - blanks.length;
	}

	private html(rows: Row[], k: number): number | null {
		const first = rows[k].text.replace(/^[ \t]+/, "");
		if (first[0] !== "<") return null;
		const html = HTML.find(([re]) => re.test(first)) ?? (HTML_ALONE.test(first) ? [HTML_ALONE, null] : undefined);
		if (!html) return null;
		const end = html[1];
		this.put(rows[k], { raw: true });
		let closed = !!end?.test(first);
		let j = k + 1;
		for (; j < rows.length && !closed; j++) {
			closed = end ? end.test(rows[j].text) : rows[j].text === "";
			this.put(rows[j], { raw: true });
		}
		if (closed && html === HTML[1] && rows[k].n >= 0) this.out.comments.add(rows[k].n);
		return j;
	}

	private note(rows: Row[], k: number, depth: number): number | null {
		const marks = FOOTNOTE.exec(rows[k].text)?.[0];
		if (!marks) return null;
		const inner: Row[] = [];
		/** How far into the footnote the line starts. */
		let passed = 0;
		let j = k;
		for (; j < rows.length; j++) {
			const { n, text } = rows[j];
			const own = j === k ? text.slice(marks.length) : text;
			const columns = indentOf(own);
			// A space after the ":" keeps the first line from being an empty one.
			const rest = columns > 4 ? dedent(own, 4) : j === k && BLANK.test(own) ? own : own.replace(/^[ \t]+/, "");
			if (j > k && rest && columns < 4 && (inner[inner.length - 1].text === "" || breaksNote(rows, j, passed))) break;
			inner.push({ n, text: rest });
			passed += text.length + 1;
		}
		while (inner.length > 0 && inner[inner.length - 1].text === "") inner.pop();
		const end = k + Math.max(1, inner.length);
		this.put(rows[k]);
		// Its last line has an end, when another one follows.
		if (end < rows.length) inner.push({ n: -1, text: "" });
		this.blocks(inner, depth + 1);
		return end;
	}

	private definition(rows: Row[], k: number): number | null {
		if (!/^[ \t]*\[(?!\^)/.test(rows[k].text)) return null;
		const { text, whole } = together(rows, k, WINDOW);
		const end = definitionEnd(text);
		if (!whole && (end === null || end === text.length)) {
			// "[0, 1) is half open": without a "]:" further on it is none, however long the text is.
			if ((rows.slice(k).find((r) => r.n >= 0)?.n ?? 0) > this.lastLabel) return null;
			this.giveUp(rows, k);
			return rows.length;
		}
		if (end === null || end < 0) return null;
		const last = k + text.slice(0, end).split("\n").length - 1;
		for (let j = k; j <= last; j++) this.put(rows[j]);
		return last + 1;
	}

	private table(rows: Row[], k: number): number | null {
		if (!startsTable(rows, k)) return null;
		const outer = startsWithBar(rows[k].text);
		let j = k;
		for (; j < rows.length && rows[j].text.includes("|", 1) && startsWithBar(rows[j].text) === outer; j++) this.put(rows[j], j === k + 1 ? {} : { block: ++this.id, row: true });
		return j;
	}

	private paragraph(rows: Row[], k: number): number {
		const block = ++this.id;
		this.put(rows[k], { block });
		let j = k + 1;
		for (; j < rows.length; j++) {
			const { text } = rows[j];
			// Deeper than any mark it goes on, also over a line that has nothing but a tab in it.
			const front = /^[ \t]*/.exec(text)![0];
			const deep = front.includes("\t") || (front.length >= 4 && front !== text);
			if (!deep && (!text.trim() || breaks(rows, j))) break;
			this.put(rows[j], { block });
		}
		return j;
	}
}

const isUnderlined = (next: string | undefined) => /^(?:-+|=+)$/.test(next ?? "");
const startsWithBar = (line: string) => line.trimStart().startsWith("|");

function startsTable(rows: Row[], k: number): boolean {
	const [head, rule] = [rows[k]?.text, rows[k + 1]?.text];
	return head !== undefined && rule !== undefined && head.includes("|", 1) && isTableRule(rule) && startsWithBar(head) === startsWithBar(rule);
}

/** The lines from `k` on as one text, up to so many characters; `whole`: these are all. */
function together(rows: Row[], k: number, most: number): { text: string; whole: boolean } {
	let text = rows[k].text;
	let j = k + 1;
	for (; j < rows.length && text.length < most; j++) text += "\n" + rows[j].text;
	return { text: text.slice(0, most), whole: j === rows.length && text.length <= most };
}

/** Whether a line starts something of its own. The first is for an item whose mark it lacks, the second for a paragraph, and for a quote. */
const breaksItem = (text: string) => [HEADING, FENCE, COMMENT, RULE].some((re) => re.test(text));
const breaks = (rows: Row[], k: number) =>
	breaksItem(rows[k].text) || [FIRST_ITEM, QUOTE].some((re) => re.test(rows[k].text)) || (FORMULA.test(rows[k].text) && k + 1 < rows.length) || startsHtml(rows[k].text.replace(/^[ \t]+/, ""));

/** The same for a footnote. `passed`: how much of it there was before. */
function breaksNote(all: Row[], k: number, passed: number): boolean {
	const start = passed + /^[ \t]*/.exec(all[k].text)![0].length;
	if (start >= NOTE_WINDOW) return false;
	const { text } = together(all, k, NOTE_WINDOW - passed);
	const rows = text.replace(/^[ \t]+/, "").split("\n").map((t) => ({ n: -1, text: t }));
	return (breaks(rows, 0) && !COMMENT.test(rows[0].text)) || isUnderlined(rows[1]?.text) || FOOTNOTE.test(rows[0].text) || (definitionEnd(rows.map((r) => r.text).join("\n")) ?? -1) >= 0 || startsTable(rows, 0);
}

/** The mark of an item, and how many columns there are before its words. Without one the number of columns is that of the space in front, and one more after a sign that could have been one. */
function markOf(line: string): { kind: string | null; columns: number } {
	const front = /^[ \t]*/.exec(line)![0];
	const mark = /^(?:([-*+])|\d+([.)]))/.exec(line.slice(front.length));
	let columns = indentOf(line);
	if (!mark) return { kind: null, columns };
	columns += mark[0].length;
	const space = /^(?:\t| {1,4}(?! )| |$)/.exec(line.slice(front.length + mark[0].length))?.[0];
	if (space === undefined) return { kind: null, columns };
	return { kind: mark[1] ?? mark[2], columns: space === "\t" ? columns + 4 - (columns % 4) : columns + space.length };
}

/**
 * The lines of an item without the space that stands for its mark. All lose the same: as much as the
 * mark takes, or as the line that is indented least of those that are at all.
 */
function withoutMarks(rows: Row[]): Row[] {
	const [marks, front, mark, space] = /^([ \t]*)([-*+]|\d+[.)])( {1,4}(?! )| |\t|$)/.exec(rows[0].text)!;
	// (A number with one digit counts as two, where the words would start at an odd place.)
	const wide = /^0*\d\.$/.test(mark) ? marks.length % 2 : 0;
	let least = indentOf(front + " ".repeat(mark.length + wide) + space);
	for (const { text } of rows.slice(1)) if (text.trim() && indentOf(text) > 0) least = Math.min(least, indentOf(text));
	return rows.map(({ n, text }, i) => ({ n, text: i === 0 ? text.slice(marks.length).replace(TASK, "") : dedent(text, least) }));
}

/* ------------------------------------------------- the blocks of the common standard --- */

/** Tabs as the spaces they stand for. */
function untabbed(s: string): string {
	if (!s.includes("\t")) return s;
	let out = "";
	for (const c of s) out += c === "\t" ? " ".repeat(4 - (out.length % 4)) : c;
	return out;
}

/** Where the words `rest`, the end of a line with its tabs as spaces, start in it. */
function wordsStart(line: string, rest: string): number {
	let left = rest.replace(/\s/g, "").length;
	let i = line.length;
	while (left > 0 && i > 0) if (/\S/.test(line[--i])) left--;
	return i;
}

/** More space in front makes indented code of these, which is never certain (see readAsCommon). */
const near = (re: RegExp) => new RegExp(re.source.replace("^[ \\t]*", "^ {0,3}"));
const [NEAR_FENCE, NEAR_QUOTE, NEAR_HEADING, NEAR_RULE, NEAR_ITEM, NEAR_NOTE] = [FENCE, QUOTE, HEADING, RULE, ITEM, FOOTNOTE].map(near);

/** The rule of a table by the common standard. ("- | -" is an item of a list.) With one column it needs a "|" or ":", and its head no "|", though Obsidian wants one. */
const COMMON_RULE = /^ {0,3}(?!-[ \t])(?=.*[|:])(?:\|[ \t]*)?:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*(?:\|[ \t]*)?$/;
/** The address of a link and its title, as the common standard has them: 32 brackets can stand in each other. */
const inBrackets = (deep: number): string => String.raw`(?:[^\0- ()\\\x7f]|\\[^\0- \x7f]|\\(?=[ \t\n]|$)${deep > 0 ? String.raw`|\(${inBrackets(deep - 1)}*\)` : ""})`;
const TARGET = String.raw`(?:<(?:[^<>\n\\]|\\.)*>|(?!<)${inBrackets(32)}+)(?:[ \t\n]+(?:"(?:[^"\\]|\\[^])*"|'(?:[^'\\]|\\[^])*'|\((?:[^()\\]|\\[^])*\)))?`;
/** The "(address "title")" of a link. */
const LINK = new RegExp(String.raw`\([ \t\n]*(?:${TARGET}[ \t\n]*)?\)`, "y");
/** The address of a link at the beginning of a paragraph, up to the end of the line. "[^1]: x" is one where footnotes are not known. */
const ADDRESS = new RegExp(String.raw`\[(?!\s*\])(?:[^[\]\\]|\\[^])+\]:[ \t\n]*${TARGET}[ \t]*(?:\n|$)`, "y");

/**
 * Which lines are code blocks, and which are paragraphs, as CommonMark has it. `lazy`: a line that
 * continues the paragraph of a quote or item without its marks; in that programs differ. `front`:
 * properties on top. Code that is only indented counts as text here, so it is never certain to be code; nor is
 * a block in a footnote, because the standard knows no footnotes.
 * `strict`: by the letter of that standard. Indented code is a block of its own, so a backtick in it has no
 * partner in the paragraph below; and "[^1]: `" is no footnote but a link's address, which is over with its line.
 * `narrow`: a table can have just one column. The standard knows no tables; some programs without footnotes know these.
 * `apart`: an indented line right below such an address is a code block, as VS Code's preview has it.
 */
function readAsCommon(lines: Line[], opts: { lazy: boolean; front: boolean; narrow: boolean; strict?: boolean; apart?: boolean }): Reading {
	const out = reading(lines, false);
	/** The quotes, items and footnotes that are open: null for a quote, else how far the text is indented. */
	let boxes: (number | null)[] = [];
	/** Which of them are footnotes. */
	const notes: boolean[] = [];
	const inNote = () => boxes.some((_, i) => notes[i]);
	let fence = "";
	/** What ends the raw HTML that is open, and where it began. */
	let until: RegExp | null = null;
	let since = 0;
	let table = false;
	let paragraph = false;
	let id = 0;
	/** The last line with the mark of an item and nothing behind it: for `strict`. */
	let hollow = -2;
	/** The last line of indented code, and the first line of each paragraph that begins with "[": for `strict`. */
	let deep = -1;
	const lists: number[] = [];
	/** The lines of paragraphs that are indented like code. */
	const indented = new Set<number>();
	const put = (n: number, code: boolean, block: number, more: { opens?: boolean; row?: boolean; from?: number } = {}) => {
		out.code[n] = code;
		out.block[n] = block;
		out.opens[n] = more.opens ?? false;
		out.row[n] = more.row ?? false;
		out.words[n] = lines[n].start + (more.from ?? 0);
	};
	/** By the letter only spaces and tabs make an empty line. For others, Obsidian among them, a line with another kind of space is one too. */
	const isEmpty = (rest: string) => (opts.strict ? !/[^ \t\r]/.test(rest) : !rest.trim());
	/** A line without the marks of the open boxes, and of how many of them it has any. */
	const without = (line: string): { rest: string; has: number } => {
		let rest = untabbed(line);
		let has = 0;
		for (; has < boxes.length; has++) {
			const indent = boxes[has];
			if (indent === null) {
				if (!NEAR_QUOTE.test(rest)) break;
				rest = rest.replace(NEAR_QUOTE, "");
			} else if (!isEmpty(rest)) {
				if (indentOf(rest) < indent) break;
				rest = dedent(rest, indent);
			}
		}
		return { rest, has };
	};
	let first = 0;
	for (const end = opts.front ? frontEnd(lines) : -1; first <= end; first++) put(first, true, -1);
	for (let n = first; n < lines.length; n++) {
		const line = lines[n].text;
		const own = without(line);
		const { has } = own;
		let { rest } = own;
		const inside = has === boxes.length;
		if (!inside) {
			fence = "";
			until = null;
			table = false;
		}
		if (fence) {
			put(n, !inNote(), -1);
			if (closesFence(rest, fence)) {
				fence = "";
				out.closes[n] = true;
			}
			continue;
		}
		if (until !== null) {
			out.raw[n] = true;
			if (until.test(rest)) {
				if (until === HTML[1][1]) out.comments.add(since);
				until = null;
			}
			put(n, false, -1);
			continue;
		}
		if (isEmpty(rest)) {
			// (An item without a word in its first line ends with an empty one.)
			boxes = boxes.slice(0, opts.strict && hollow === n - 1 && inside ? has - 1 : has);
			table = paragraph = false;
			put(n, false, -1);
			continue;
		}
		if (table) {
			if (![NEAR_FENCE, NEAR_QUOTE, NEAR_ITEM, NEAR_HEADING, NEAR_RULE, /^ {0,3}<[a-z/!?]/i].some((re) => re.test(rest))) {
				put(n, false, ++id, { row: true, from: wordsStart(line, rest) });
				continue;
			}
			table = false;
		}
		let opened = false;
		for (;;) {
			const quote = NEAR_QUOTE.test(rest);
			const item = quote || NEAR_RULE.test(rest) ? undefined : NEAR_ITEM.exec(rest)?.[1];
			const note = !opts.strict && !quote && item === undefined && !paragraph && NEAR_NOTE.test(rest);
			// In the middle of a paragraph only a "1." with a text starts a list.
			const goesOn = item !== undefined && paragraph && inside && !opened && ((/\d/.test(item) && parseInt(item, 10) !== 1) || /^\s*\S+\s*$/.test(rest));
			if (!quote && !note && (item === undefined || goesOn)) break;
			if (boxes.length > DEEP) return { ...reading(lines, false), block: lines.map(() => UNSURE) };
			if (!opened) boxes = boxes.slice(0, has);
			opened = true;
			notes[boxes.length] = note;
			if (quote) {
				boxes.push(null);
				rest = rest.replace(NEAR_QUOTE, "");
			} else if (item !== undefined) {
				// (Of an item that begins with an empty line only one space counts.)
				const marks = /^ *\S+(?: (?= *$)| {1,4}(?! )| |$)/.exec(rest)?.[0] ?? "";
				boxes.push(marks.length);
				rest = rest.slice(marks.length);
			} else {
				boxes.push(4);
				rest = rest.replace(/^ *\[\^[^\]\t ]+\]: {0,4}/, "");
			}
		}
		if (opened) {
			paragraph = false;
			if (isEmpty(rest)) {
				if (boxes[boxes.length - 1] !== null) hollow = n;
				put(n, false, -1);
				continue;
			}
		}
		const from = wordsStart(line, rest);
		const marks = NEAR_FENCE.exec(rest)?.[1];
		const plain = NEAR_HEADING.test(rest) || NEAR_RULE.test(rest);
		const html: [RegExp, RegExp | null] | undefined = COMMON_HTML.find(([re]) => re.test(rest)) ?? (!paragraph && HTML_ALONE.test(rest) ? [HTML_ALONE, null] : undefined);
		const starts: boolean = marks !== undefined || plain || html !== undefined;
		if (!opened && !inside) {
			if (paragraph && !starts && opts.lazy) {
				put(n, false, id, { from });
				continue;
			}
			boxes = boxes.slice(0, has);
			paragraph = false;
		}
		const next = (): string => {
			if (n + 1 === lines.length) return "";
			const after = without(lines[n + 1].text);
			return after.has === boxes.length ? after.rest : "";
		};
		if (marks) {
			fence = marks;
			paragraph = false;
			put(n, !inNote(), -1, { opens: true });
		} else if (html) {
			out.raw[n] = true;
			const end = html[1] ?? /^\s*$/;
			until = end.test(rest) ? null : end;
			since = n;
			if (until === null && html === HTML[1]) out.comments.add(n);
			paragraph = false;
			put(n, false, -1);
		} else if (paragraph && /^ {0,3}(?:-+|=+)\s*$/.test(rest)) {
			paragraph = false;
			put(n, false, -1);
		} else if (opts.strict && !paragraph && !starts && indentOf(rest) >= 4) {
			if (deep !== n - 1) id++;
			deep = n;
			put(n, false, id, { from });
		} else if (!starts && isTable(rest, next(), opts.narrow)) {
			table = true;
			paragraph = false;
			put(n, false, ++id, { row: true, from });
		} else {
			if (opts.strict && !paragraph && !starts && rest.trimStart().startsWith("[")) lists.push(n);
			if (opts.apart && paragraph && indentOf(rest) >= 4) indented.add(n);
			if (starts || !paragraph) id++;
			put(n, false, id, { from });
			paragraph = !starts;
		}
	}
	for (const n of lists) {
		const parts: string[] = [];
		for (let k = n; k < lines.length && out.block[k] === out.block[n]; k++) parts.push(lines[k].text.slice(out.words[k] - lines[k].start));
		const text = parts.join("\n");
		let end = 0;
		for (let next = past(ADDRESS, text, 0); next > end; next = past(ADDRESS, text, end)) end = next;
		// Each line of the addresses by itself. What comes after them is one paragraph.
		let i = 0;
		for (let from = 0; i < parts.length && from < end; from += parts[i++].length + 1) out.block[n + i] = ++id;
		if (end > 0) for (; indented.has(n + i); i++) out.block[n + i] = -1;
	}
	return out;
}

/**
 * The simplest way of reading it: a fence is a fence wherever it stands (but the head of a table is none). It
 * knows fences only; the rest is as in `like`. So is code that is only indented, but not where one of `others`
 * has it in one paragraph with a line before it that is not: for them its backticks have partners outside of it.
 * (With one after it alone it is certain: nothing but code can begin like this.)
 */
function readPlainly(lines: Line[], like: Reading, others: Reading[]): Reading {
	const out: Reading = { ...like, code: [], opens: [], closes: [], starts: [], known: new Map() };
	/** The paragraphs of each that have had a line which is not indented. */
	const mixed = others.map(() => new Set<number>());
	const indented = (n: number) => {
		if (!like.indented[n]) others.forEach((o, i) => mixed[i].add(o.block[n]));
		return like.indented[n] && others.every((o, i) => !(o.block[n] >= 0) || !mixed[i].has(o.block[n]));
	};
	let fence = "";
	lines.forEach((l, n) => {
		const rest = l.text.replace(/^(?:[\s>]|[-*+]\s|\d{1,9}[.)]\s|\[[^\]]\]\s|\[\^[^\]\s]{1,99}\]:)*/, "");
		const f = fence || (rest.includes("|") && isTableRule((lines[n + 1]?.text ?? "").replace(/^[\s>]*/, ""))) ? null : FENCE.exec(rest);
		const deep = indented(n);
		out.code[n] = fence !== "" || f !== null || deep;
		out.opens[n] = f !== null;
		if (f) fence = f[1];
		else if (fence && closesFence(rest, fence)) {
			fence = "";
			out.closes[n] = true;
		}
	});
	return out;
}

/* --------------------------------------------------------------------- running text --- */

/** The place of the "]" that closes the "[" at `open`, or -1. */
export function closing(text: string, open: number, most = text.length): number {
	let depth = 0;
	for (let i = open; i < Math.min(text.length, open + most); i++) {
		if (text[i] === "\\") i++;
		else if (text[i] === "[") depth++;
		else if (text[i] === "]" && --depth === 0) return i;
	}
	return -1;
}

/** Where the match of a sticky expression at `i` ends; `i` when there is none. */
function past(re: RegExp, s: string, i: number): number {
	re.lastIndex = i;
	return i + (re.exec(s)?.[0].length ?? 0);
}

/** Where the inline code that starts with the backticks at `i` ends; `i` when they have no partner. */
function codeEnd(s: string, i: number): number {
	const run = /`+/g;
	run.lastIndex = i;
	const ticks = run.exec(s)?.[0].length;
	for (let m = run.exec(s); m; m = run.exec(s)) if (m[0].length === ticks) return m.index + ticks;
	return i;
}

/* How Obsidian ends what starts at `i`, a place in `s`. Each returns the place after it, or `i` when it is no such thing. */

function strongEnd(s: string, i: number): number {
	let words = false;
	for (let j = i + 2; j < s.length; j++) {
		if (s[j] === s[i] && s[j + 1] === s[i] && s[j + 2] !== s[i]) return words ? j + 2 : i;
		if (s[j] === "\\") j++;
		else if (!/\S/.test(s[j])) continue;
		words = true;
	}
	return i;
}

function emphasisEnd(s: string, i: number): number {
	const mark = s[i];
	let words = false;
	let before = "";
	for (let j = i + 1; j < s.length; j++) {
		let c = s[j];
		if (c === mark) {
			const next = s[j + 1] ?? "";
			if (next !== mark) {
				if (!words || before === mark) return i;
				if (mark !== "_" || !/\w/.test(next)) return j + 1;
				before = next;
				continue;
			}
			j++;
			words = true;
		} else if (c === "\\") {
			c = s[++j] ?? "";
			words = true;
		} else if (/\S/.test(c)) words = true;
		before = c;
	}
	return i;
}

/** "~~deleted~~" and "==marked==". */
function doubleEnd(s: string, i: number): number {
	const mark = s[i];
	if (/\s/.test(s[i + 2] ?? "") || s.startsWith("====", i)) return i;
	for (let j = i + 3; j < s.length; j++) if (s[j] === mark && s[j - 1] === mark && (j < i + 4 || /\S/.test(s[j - 2]))) return j + 1;
	return i;
}

function formulaEnd(s: string, i: number): number {
	const two = s[i + 1] === "$";
	let j = i + (two ? 2 : 1);
	if (!two && /[ \t]/.test(s[j] ?? "")) return i;
	for (; j < s.length; j++) {
		if (s[j] === "\\") j++;
		else if (s[j] !== "$") continue;
		else if (two && s[j + 1] === "$") return j + 2;
		// "from $5 to $10" is no formula.
		else if (!two && !/[ \t]/.test(s[j - 1]) && !/\d/.test(s[j + 1] ?? "")) return j + 1;
	}
	return i;
}

/** "^[a footnote]" in the middle of a text; the only thing here in which code is seen. */
function noteEnd(s: string, i: number): number {
	let depth = 0;
	for (let j = i + 2; j < s.length; ) {
		if (s[j] === "\\") j++;
		else if (s[j] === "`") {
			const run = past(/`+/y, s, j);
			const end = codeEnd(s, j);
			if (end === j) return i;
			j = Math.max(run, end);
			continue;
		} else if (s[j] === "[") depth++;
		else if (s[j] === "]" && depth-- === 0) return j + 1;
		j++;
	}
	return i;
}

/** The "(address "title")" of a link, from its bracket; -1 when it is too long to follow (from every "](" of a long text, that would take minutes). */
function targetEnd(s: string, i: number): number {
	const cut = s.length > i + FAR;
	const end = targetEndIn(cut ? s.slice(0, i + FAR) : s, i);
	return cut && end === i ? -1 : end;
}

function targetEndIn(s: string, i: number): number {
	const space = /\s*/y;
	let j = past(space, s, i + 1);
	if (s[j] === "<") {
		const end = past(/<[^>\n]*>/y, s, j);
		if (end === j) return i;
		j = end;
	} else
		for (let depth = 0; j < s.length && !/\s/.test(s[j]); j++) {
			if (s[j] === "(") depth++;
			else if (s[j] === ")" && depth-- === 0) break;
			else if (s[j] === "\\") j++;
		}
	const gap = past(space, s, j);
	if (gap > j && /["'(]/.test(s[gap] ?? "")) {
		const quote = s[gap] === "(" ? ")" : s[gap];
		for (j = gap + 1; j < s.length && s[j] !== quote; j++) if (s[j] === "\\") j++;
		j = past(space, s, j + 1);
	} else j = gap;
	return s[j] === ")" ? j + 1 : i;
}

/** An address of the web that is written as it is. `short`: also "http://localhost", which is none in Obsidian. */
function addressEnd(s: string, i: number, short: boolean): number {
	const host = past(/www\.|(?:https?|ftp):\/\//iy, s, i);
	if (host === i) return i;
	let end = past(short ? /[a-z0-9_.-]+/iy : /(?:[a-z0-9_-]+\.)+[a-z0-9_-]*/iy, s, host);
	if (s[end - 1] === "." && (end === s.length || s[end] === ".")) end--;
	const labels = s.slice(host, end).split(".");
	if ((labels.length < 2 && !(short && labels[0])) || labels.slice(-2).join("").includes("_")) return i;
	const path = end;
	end = Math.max(path, path + s.slice(path, past(/[^\s<]*/y, s, path)).replace(/[!*,.:?_~]+$/, "").length);
	const count = (c: string) => s.slice(path, end).split(c).length;
	if (s[end - 1] === ")") for (let more = count(")") - count("("); more > 0; more--) end = path + s.slice(path, end).lastIndexOf(")");
	if (s[end - 1] === ";") end -= /(?:&[a-z]+)?;$/i.exec(s.slice(path, end))?.[0].length ?? 0;
	return end;
}

function mailEnd(s: string, i: number): number {
	const end = past(/[\w.+-]+@[\w.-]+/y, s, i);
	const host = s.slice(i, end).split("@")[1] ?? "";
	const dot = host.indexOf(".");
	if (dot < 0 || dot === host.length - 1 || (end === s.length && /[-_]$/.test(host))) return i;
	return end === s.length && host.endsWith(".") ? end - 1 : end;
}

const ESCAPABLE = /[!-/:-@[-`{-~\n]/;
const INLINE_HTML = new RegExp(`${TAG}|<!---->|<!--(?:-?[^>-])(?:-?[^-])*-->|<\\?.*?\\?>|<![a-z]+\\s+[^>]*>|<!\\[CDATA\\[[^]*?\\]\\]>`, "iy");
const HASHTAG = /#(?!\d+(?:[^\w-]|$))[^\u2000-\u206F\u2E00-\u2E7F'!"#$%&()*+,.:;<=>?@^`{|}~[\]\\\s]+/y;

/**
 * The inline code of a paragraph as Obsidian finds it: whatever starts first takes all up to its end,
 * and what is in a link or in emphasis is read by itself. (That is why "*a `b* c`" has no code in it.)
 * null when the text is too much to follow.
 */
export function obsidianSpans(text: string, steps: { left: number }): Spans | null {
	const out: Spans = [];
	/** In a link there are no other links. */
	let link = false;
	let lost = false;

	/** Reads `s`, which stands at `at` in the text. */
	const readAll = (s: string, at: number, depth: number): void => {
		if (depth > DEEP) lost = true;
		const addresses = /www\.|https?:\/\//i.test(s);
		const mails = s.includes("@");
		const inner = (from: number, to: number) => readAll(s.slice(from, to), at + from, depth + 1);
		const label = (from: number, to: number) => {
			const before = link;
			link = true;
			inner(from, to);
			link = before;
		};

		/** Where a link, picture or footnote ends. */
		const bracketEnd = (i: number): number => {
			const open = s[i] === "!" ? i + 1 : i;
			const picture = open > i;
			if (s[open] !== "[") return i;
			const vault = past(/\[\[[^\n\r\u2028\u2029]+?\]\]/y, s, open);
			if (vault > open && !s.slice(open + 2, vault).trim().includes("[[")) return vault;
			const close = closing(s, open);
			if (close > 0 && s[close + 1] === "(" && (picture || !link)) {
				const end = targetEnd(s, close + 1);
				if (end < 0) lost = true;
				if (end > close + 1) {
					if (!picture) label(open + 1, close);
					return end;
				}
			}
			if (s[open + 1] === "^") return picture ? i : past(/\[\^[^\]\t\n ]+\]/y, s, i);
			if (close < 0 || (link && !picture)) return i;
			// "[words][name]", "[name][]" and "[name]" are links as well, whether or not the name exists.
			const name = past(/\[(?:[^\][\\]|\\[^])*\]/y, s, close + 1);
			const full = name > close + 3;
			if ((name === close + 1 && close === open + 1) || (!full && /(?:^|[^\\])(?:\\\\)*\[/.test(s.slice(open + 1, close)))) return i;
			if (!picture) label(open + 1, close);
			// After a label Obsidian takes a "[" that opens nothing along.
			return name === close + 1 && s[name] === "[" ? name + 1 : name;
		};

		/** Where what starts at `i` ends; `i` when nothing does. `fresh`: something else has just ended there. */
		const token = (i: number, fresh: boolean): number => {
			const c = s[i];
			if (/\w/.test(c)) {
				if (link || (!addresses && !mails)) if (c !== "_") return i;
				if (!link && addresses && (fresh ? /[wh]/i : /[wh]/).test(c)) {
					const end = fresh || /^(?:www\.|https?:\/\/)/.test(s.slice(i, i + 8)) ? addressEnd(s, i, false) : i;
					if (end > i) return end;
				}
			}
			if (mails && !link && /[\w.+-]/.test(c) && (fresh || i === 0 || !/[\w.+-]/.test(s[i - 1]))) {
				const end = mailEnd(s, i);
				if (end > i) return end;
			}
			if (!/[\\`<*_$!^[~=%#]/.test(c)) return i;
			steps.left -= s.length - i;
			if (steps.left < 0) lost = true;
			if (lost) return s.length;
			const two = s[i + 1] === c;
			if (c === "\\") return ESCAPABLE.test(s[i + 1] ?? "") ? i + 2 : i;
			if (c === "`") {
				const end = codeEnd(s, i);
				if (end > i) out.push([at + i, at + end]);
				return end;
			}
			if (c === "<") {
				const address = link ? i : past(/<(?:[^\s>@:]|:(?!\/))+(?:@|:\/(?=\/))[^\s>]+>/y, s, i);
				if (address > i) return address;
				const end = past(INLINE_HTML, s, i);
				if (/^<a /i.test(s.slice(i, i + 3)) && end > i) link = true;
				else if (/^<\/a>$/i.test(s.slice(i, end))) link = false;
				return end;
			}
			if (c === "*" || c === "_") {
				const strong = two ? strongEnd(s, i) : i;
				const end = strong > i ? strong : emphasisEnd(s, i);
				const marks = strong > i ? 2 : 1;
				if (end > i) inner(i + marks, end - marks);
				return end;
			}
			if (c === "~" || c === "=") {
				const end = two ? doubleEnd(s, i) : i;
				if (end > i) inner(i + 2, end - 2);
				return end;
			}
			if (c === "$") return formulaEnd(s, i);
			if (c === "%") return past(/%%.*?%%/y, s, i);
			if (c === "#") return fresh || i === 0 || /\s/.test(s[i - 1]) ? past(HASHTAG, s, i) : i;
			if (c === "^") {
				const end = s[i + 1] === "[" ? noteEnd(s, i) : i;
				if (end > i) inner(i + 2, end - 1);
				return end;
			}
			return bracketEnd(i);
		};

		let fresh = true;
		for (let i = 0; i < s.length && !lost; ) {
			const end = token(i, fresh);
			fresh = end > i;
			i = fresh ? end : i + 1;
		}
	};
	readAll(text, 0, 0);
	return lost ? null : out;
}

/**
 * What some program takes for a tag in the middle of a line. An attribute has no quote, backtick or "<" in its
 * name, so "a<b, and \`<c>\`" has none before the code; after a "=" they differ in what they take.
 */
const PERHAPS_TAG = /<\/?[a-z][^>"'`<=]*(?:=(?:[^>"']|"[^"]*"|'[^']*')*)?>/iy;

export function perhapsTag(text: string): boolean {
	return past(PERHAPS_TAG, text, 0) > 0;
}

/** Where the tag, comment or address in angle brackets at `i` ends, for a browser; the next place when it is none. */
function tagEnd(s: string, i: number): number {
	const address = past(/<[a-z][a-z0-9+.-]{1,31}:[^\s<>]*>/iy, s, i);
	if (address > i) return address;
	if (s.startsWith("<!--", i)) {
		const end = s.indexOf("-->", i + 4);
		return end < 0 ? i + 1 : end + 3;
	}
	const end = past(PERHAPS_TAG, s, i);
	return end > i ? end : i + 1;
}

/**
 * The inline code of a paragraph when only code, escapes and tags count, as in CommonMark. null when the text is too
 * much to follow. `links`: the addresses of links count as well. `bare`: and those of the web without marks.
 */
function commonSpans(s: string, steps: { left: number }, links = false, bare = false): Spans | null {
	const out: Spans = [];
	/** The "[" that are open: each can be the beginning of a link, or (true) of a picture. */
	let open: boolean[] = [];
	for (let i = 0; i < s.length; ) {
		const address = bare && /[fhw]/i.test(s[i]) && /^(?:[^a-z\d]www\.|[^a-z](?:https?|ftp):\/\/)/i.test((s[i - 1] ?? " ") + s.slice(i, i + 8));
		const target = links && open.length > 0 && s.startsWith("](", i);
		if (!address && !target && !/[\\<`]/.test(s[i])) {
			const picture = s.startsWith("![", i);
			if (picture || s[i] === "[") open.push(picture);
			else if (s[i] === "]") open.pop();
			i += picture ? 2 : 1;
			continue;
		}
		steps.left -= s.length - i;
		if (steps.left < 0) return null;
		const from = i;
		if (address) {
			// In the words of a link it is none of its own: "[https://…](https://…)".
			const words = open.length > 0 ? past(/[^\s<[\]`]+(?=\]\()/y, s, i) : i;
			i = words > i && past(LINK, s, words + 1) > words + 1 ? words : Math.max(i + 1, addressEnd(s, i, true));
		} else if (target) {
			// The address of a link is read as a whole. (In the words of a link there is no other one, but there can be a picture.)
			i = past(LINK, s, i + 1);
			if (!open.pop() && i > from + 1) open = [];
		} else if (s[i] === "\\") i += ESCAPABLE.test(s[i + 1] ?? "") ? 2 : 1;
		else if (s[i] === "<") i = tagEnd(s, i);
		else {
			const end = codeEnd(s, i);
			if (end > i) out.push([i, end]);
			i = end > i ? end : past(/`+/y, s, i);
		}
		// With a backtick in its words a link is none for some programs, and right behind most signs (a digit, "\\", "-") an address is one only for some: nothing after that is certain.
		if ((address || target) && (open.length > 0 || (address && /[^\s*_~(]/.test(s[from - 1] ?? " "))) && s.slice(from, i).includes("`")) return out;
	}
	return out;
}

/* ------------------------------------------------------------------------------ all --- */

/** Whether two lines begin a table by the common standard: the head has as many cells as the rule below it. `narrow`: one is enough, and needs no "|". */
function isTable(head: string, rule: string, narrow: boolean): boolean {
	const cells = (row: string) => cellsOf(row.trim().replace(/^\|/, "").replace(/(^|[^\\])\|$/, "$1")).length || 1;
	return COMMON_RULE.test(rule) && (narrow || (head.includes("|", 1) && rule.includes("|", 1))) && cells(head) === cells(rule);
}

/** The cells of a row: where each starts and ends. A "|" cuts through code as well. */
function cellsOf(row: string): Spans {
	const out: Spans = [];
	let from = 0;
	for (let i = 0; i <= row.length; i++) {
		if (row[i] === "\\") i++;
		else if (row[i] === "|" || i === row.length) {
			out.push([from, i]);
			from = i + 1;
		}
	}
	if (from < row.length) out.push([from, row.length]);
	return out;
}

/** What is code in a text, by every way of reading it. */
export class Code {
	readonly lines: Line[];
	private readings: Reading[] = [];
	private found = new Map<string, Spans | null>();
	/** The lines that stand together with the "|---|" of a table, without an empty line between them. */
	private table: boolean[] = [];
	/** Obsidian shows a footnote that is written in a line, "^[…]", even when it stands in a comment. */
	private notes: boolean;
	/** Where the first "%%" stands, or -1. */
	private comment: number;
	/** The last answer of nextBlock(): the block, and the line it was asked for. */
	private next = -1;
	private asked = Infinity;
	private steps = { left: STEPS };

	constructor(private text: string) {
		this.lines = linesOf(text);
		const front = frontEnd(this.lines) > 0 ? [false, true] : [false];
		for (const f of front) this.readings.push(new ObsidianBlocks(this.lines, f).out);
		for (const lazy of [true, false]) for (const f of front) this.readings.push(readAsCommon(this.lines, { lazy, front: f, narrow: true }));
		// (A line of another kind of space ends a paragraph for some, and not by the letter.)
		const otherSpace = /[^\S \t\r\n]/.test(text) && this.lines.some((l) => /[^\S \t\r]/.test(l.text.slice(l.text.trimEnd().length)));
		const byTheLetter = /[|:] *:?-|-:|- *\|/.test(text) ? [false, true] : otherSpace || / {4}|\t|\]:/.test(text) ? [false] : [];
		const aparts = /\]:/.test(text) && / {4}|\t/.test(text) ? [false, true] : [false];
		for (const narrow of byTheLetter) for (const apart of aparts) for (const f of front) this.readings.push(readAsCommon(this.lines, { lazy: true, front: f, narrow, strict: true, apart }));
		this.readings.push(readPlainly(this.lines, this.readings[0], this.readings.filter((r) => !r.obsidian)));
		this.notes = text.includes("^[");
		this.comment = text.indexOf("%%");
		for (let n = 0; n < this.lines.length; n++) {
			let end = n;
			while (end < this.lines.length && !/^[ >]*$/.test(this.lines[end].text)) end++;
			const table = this.lines.slice(n, end).some((l) => isTableRule(l.text.replace(/^[\s>]*/, "")));
			for (; n < end; n++) this.table[n] = table;
		}
	}

	lineAt(at: number): number {
		let lo = 0;
		let hi = this.lines.length - 1;
		while (lo < hi) {
			const mid = (lo + hi + 1) >> 1;
			if (this.lines[mid].start <= at) lo = mid;
			else hi = mid - 1;
		}
		return lo;
	}

	/** One way of reading has the whole line in a code block. Not when a comment with a footnote ends in it: code is only what stands behind that. */
	private isCode(r: Reading, line: number): boolean {
		return r.code[line] && !(this.notes && r.commented[line]);
	}

	/** The line is certainly in a code block; `within`: and does not open it. */
	inBlock(line: number, within = false): boolean {
		return this.readings.every((r) => this.isCode(r, line) && !(within && r.opens[line]));
	}

	/** The line can be raw HTML: every tag in it is one then, finished or not. */
	mayBeRaw(line: number): boolean {
		return this.readings.some((r) => r.raw[line]);
	}

	/** A comment begins at this place that is a block of its own by every way of reading, and is closed. */
	isComment(at: number): boolean {
		const n = this.lineAt(at);
		return /^ {0,3}$/.test(this.text.slice(this.lines[n].start, at)) && this.readings.every((r) => r.comments.has(n));
	}

	/**
	 * The place can be in a comment with a footnote, which Obsidian shows. Inline code in it goes on over the beginning
	 * of a list or a quote and over empty lines, because a comment has no blocks; and what stands before the footnote
	 * is no part of it, so a backtick there has no partner in it. Where such a comment ends is not looked for.
	 */
	inNotedComment(at: number): boolean {
		return this.notes && this.comment >= 0 && this.comment < at;
	}

	/** Whether some way of reading has the line in a comment, or cannot tell. */
	mayBeComment(line: number): boolean {
		return this.readings.some((r) => r.commented[line] || r.block[line] === UNSURE);
	}

	/** Whether some way of reading has a code block start in this line, or cannot tell. */
	mayOpen(line: number): boolean {
		return this.readings.some((r) => r.opens[line] || r.block[line] === UNSURE);
	}

	/** The text of the code block that line `n` opens. Where that is not certain, rather too much of it. */
	blockText(n: number): string {
		let end = n + 1;
		for (const r of this.readings) {
			let m = r.opens[n] ? n + 1 : this.lines.length;
			while (m < this.lines.length && r.code[m] && !r.opens[m] && !r.closes[m]) m++;
			end = Math.max(end, m);
		}
		return this.lines
			.slice(n, end)
			.map((l) => l.text)
			.join("\n");
	}

	/** Where in the text the words of the code blocks start, as Obsidian reads it. */
	wordsOfBlocks(): number[] {
		return this.readings.flatMap((r) => r.starts);
	}

	/** Where the next code block after `at` starts, or the end of the text. */
	nextBlock(at: number): number {
		const from = this.lineAt(at);
		// Kept: asked for place after place, it is mostly the same one.
		if (from < this.asked || this.next < from) {
			this.asked = this.next = from;
			while (this.next < this.lines.length && !this.inBlock(this.next)) this.next++;
		}
		return this.lines[this.next]?.start ?? this.text.length;
	}

	/** The inline code of lines `a` to `b`, whose words start at `words`; `row`: cell by cell. Most ways of reading ask the same, so the answer is kept. */
	private spansOf(a: number, b: number, words: number[], row: boolean, how: "obsidian" | "common" | "targets" | "links"): Spans | null {
		const starts = words.slice(a, b + 1);
		const key = [a, b, starts.reduce((x, y) => x + y, 0), row, how].join();
		const kept = this.found.get(key);
		if (kept !== undefined) return kept;
		const parts = starts.map((s, i) => this.text.slice(s, this.lines[a + i].start + this.lines[a + i].text.length));
		const find = how === "obsidian" ? obsidianSpans : (s: string, steps: { left: number }) => commonSpans(s, steps, how !== "common", how === "links");
		let spans: Spans | null = [];
		if (row) {
			for (const [s, e] of cellsOf(parts[0])) for (const [x, y] of find(parts[0].slice(s, e), this.steps) ?? []) spans.push([starts[0] + s + x, starts[0] + s + y]);
			if (this.steps.left < 0) spans = null;
		} else {
			const whole = parts.join("\n");
			const local = find(whole, this.steps);
			// From places in the paragraph to places in the text, line by line.
			let line = 0;
			let passed = 0;
			const place = (at: number) => {
				while (at > passed + parts[line].length) passed += parts[line++].length + 1;
				return starts[line] + at - passed;
			};
			spans = local && local.map(([s, e]) => [place(s), place(e)]);
		}
		this.found.set(key, spans);
		return spans;
	}

	/** What one way of reading says of the inline code around a line. More than one answer where a table may cut it, null for "cannot be told". */
	private inline(line: number, r: Reading): (Spans | null)[] {
		const id = r.block[line];
		if (id === UNSURE) return [null];
		if (r.code[line] || id === undefined || id < 0) return [[]];
		const how = r.obsidian ? "obsidian" : "common";
		let known = r.known.get(id);
		if (known === undefined) {
			let a = line;
			let b = line;
			while (a > 0 && r.block[a - 1] === id) a--;
			while (b + 1 < r.block.length && r.block[b + 1] === id) b++;
			known = [this.spansOf(a, b, r.words, r.row[line], how)];
			// The address of a link takes a backtick along. So does one without marks, which the standard does not know, but most programs do; it can take the "[" of a link along.
			const has = (re: RegExp) => this.lines.slice(a, b + 1).some((l) => re.test(l.text));
			if (!r.obsidian && has(/`/) && has(/\]\(|www\.|(?:https?|ftp):\/\//i)) for (const as of ["targets", "links"] as const) known.push(this.spansOf(a, b, r.words, r.row[line], as));
			r.known.set(id, known);
		}
		const out = [...known];
		if (this.table[line] && !r.row[line] && this.lines[line].text.includes("|")) out.push(this.spansOf(line, line, r.words, true, how));
		return out;
	}

	/** Every place that some way of reading takes for inline code, once. Where it cannot be told, kind() says "doubt". */
	allInline(): Spans {
		const out = new Map<string, [number, number]>();
		const seen = new Set<Spans | null>([null]);
		for (const r of this.readings)
			for (let n = 0; n < this.lines.length; n++)
				for (const spans of this.inline(n, r)) {
					if (!spans || seen.has(spans)) continue;
					seen.add(spans);
					for (const span of spans) out.set(span.join(), span);
				}
		return Array.from(out.values()).sort((a, b) => a[0] - b[0] || b[1] - a[1]);
	}

	/** Whether what stands at a place is code: certainly, perhaps, or certainly not. `also`: what counts as code besides, because a tag or a picture in it is not drawn as one. */
	kind(at: number, also: ("comment" | "formula" | undefined)[] = []): "code" | "doubt" | "text" {
		const line = this.lineAt(at);
		let yes = 0;
		let no = 0;
		const asked = new Map<Spans | null, boolean>([[null, false]]);
		for (const r of this.readings) {
			if (this.isCode(r, line)) yes++;
			else if (r.hidden[line] && also.includes(r.hidden[line]) && !(this.notes && r.hidden[line] === "comment")) continue;
			else
				for (const spans of this.inline(line, r)) {
					if (spans === null) return "doubt";
					let is = asked.get(spans);
					if (is === undefined) asked.set(spans, (is = holds(spans, at)));
					if (is) yes++;
					else no++;
				}
		}
		return no === 0 ? "code" : yes > 0 ? "doubt" : "text";
	}
}

/** Whether a place is within one of the spans, which are in order. */
function holds(spans: Spans, at: number): boolean {
	let lo = 0;
	let hi = spans.length;
	while (lo < hi) {
		const mid = (lo + hi) >> 1;
		if (spans[mid][1] <= at) lo = mid + 1;
		else hi = mid;
	}
	return lo < spans.length && spans[lo][0] < at;
}
