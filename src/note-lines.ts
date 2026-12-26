/**
 * How a note's lines are read, in one place: where its properties end, and which lines stand in a
 * fenced code block, where a "#" begins no heading. Pure functions, no Obsidian imports.
 */

/**
 * The length of the properties block a note begins with, its last line and that line's end with
 * it; 0 without one. As Obsidian reads it: from a first line "---" to the next line that is
 * "---", which may be the very next one.
 */
export function propertiesLength(content: string): number {
	if (!/^---\r?\n/.test(content)) return 0;
	const end = /\n---[ \t]*(?:\r?\n|\r?$)/.exec(content);
	return end ? end.index + end[0].length : 0;
}

/** The path a "[words](address)" link means: "%C3%9Cbersicht.md" is Übersicht.md. One that is written wrong is taken as it stands. */
export function linkedPath(address: string): string {
	try {
		return decodeURIComponent(address);
	} catch {
		return address.replace(/%20/g, " ");
	}
}

/** The text without any of these signs at its end. (`/[…]+$/` begins anew at each of them, wherever they stand.) */
export function withoutAtEnd(text: string, signs: string): string {
	let end = text.length;
	while (end > 0 && signs.includes(text[end - 1])) end--;
	return text.slice(0, end);
}

/**
 * The text with every stretch from `open` to the next `close` replaced, as `/open[^]*?close/g` would. That
 * expression looks through the whole rest of the text again for each `open` that is never closed.
 */
export function replaceBetween(text: string, open: string, close: string, by: (stretch: string) => string): string {
	let out = "";
	let from = 0;
	for (;;) {
		const at = text.indexOf(open, from);
		const end = at < 0 ? -1 : text.indexOf(close, at + open.length);
		if (end < 0) return out + text.slice(from);
		out += text.slice(from, at) + by(text.slice(at, end + close.length));
		from = end + close.length;
	}
}

/**
 * What heading a line is: how deep, and its words ("" for a "#" alone), without the "#" that may close it
 * ("## Plan ##", but "# C#" is all name). Null for another line. Read in steps: one expression for all of
 * it stood still for minutes on a line with a few thousand spaces in its middle.
 */
export function headingIn(line: string): { level: number; text: string } | null {
	const mark = /^(#{1,6})\s/.exec(line);
	if (!mark) return null;
	const words = line.slice(mark[1].length).trim();
	let end = words.length;
	while (words[end - 1] === "#") end--;
	return { level: mark[1].length, text: end === 0 || /\s/.test(words[end - 1]) ? words.slice(0, end).trimEnd() : words };
}

const FENCE = /^\s*(`{3,}|~{3,})(.*)$/;

/** How many columns some space takes: a tab goes on to the next fourth. */
function columns(space: string): number {
	let at = 0;
	for (const c of space) at = c === "\t" ? at + 4 - (at % 4) : at + 1;
	return at;
}

/**
 * Says of a note's lines, given one after the other, whether each belongs to a fenced code block.
 * Code between three backticks on one line opens none, and a block ends only with a line of the
 * same sign that is at least as long as the one it began with. One in a list ("- ```sh") ends at
 * the latest with the list's item: with a line that is not indented so far and stands after an empty one,
 * or is itself a heading, another item or a fence. (Code that was pasted without its indentation is
 * still code.) All items a line can still belong to are kept: a block behind "  - a" may be of the item
 * above it.
 */
export class CodeFences {
	/** The block that is open; `item`: how far in the words of the list's item stand that it is in, 0 for none. */
	private open: { sign: string; length: number; item: number } | null = null;
	/** The same of all items that are not ended, each inside the one before it. */
	private items: number[] = [];
	private blank = true;

	/** Whether a code block is open after the lines so far. */
	get inside(): boolean {
		return this.open !== null;
	}

	/** Whether this line, the next of the note, is in a code block or begins or ends one. */
	take(line: string): boolean {
		const l = line.replace(/\r$/, "");
		const mark = /^\s*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+(?:\[.\][ \t]+)?)+/.exec(l)?.[0] ?? "";
		const indent = columns(/^[ \t]*/.exec(l)?.[0] ?? "");
		const blank = !l.trim();
		// Whether it cannot be the rest of a paragraph above it, which may stand anywhere.
		const begins = !blank && (this.blank || mark !== "" || /^\s*(?:#{1,6}\s|`{3}|~{3}|[-*_]{3,}\s*$)/.test(l));
		if (begins && this.open && indent < this.open.item) this.open = null;
		if (this.open) {
			const m = FENCE.exec(l);
			// (Four spaces are too many for the end of a block that stands in no list.)
			if (m && m[1][0] === this.open.sign && m[1].length >= this.open.length && !m[2].trim() && (this.open.item || indent < 4)) this.open = null;
			this.blank = blank;
			return true;
		}
		if (begins) while (this.items.length && this.items[this.items.length - 1] > indent) this.items.pop();
		let at = indent;
		for (const m of mark.trimStart().matchAll(/([-*+]|\d{1,9}[.)])([ \t]+)/g)) {
			const space = columns(m[2]);
			// (More than four are the beginning of indented code.)
			this.items.push((at += m[1].length + (space > 4 ? 1 : space)));
		}
		this.blank = blank;
		const m = FENCE.exec(l.slice(mark.length));
		if (!m || (m[1][0] === "`" && m[2].includes("`"))) return false;
		const item = this.items[this.items.length - 1] ?? 0;
		// Farther in than that it is a line of text or of indented code.
		if (!mark && indent - item > 3) return false;
		this.open = { sign: m[1][0], length: m[1].length, item };
		return true;
	}
}

/**
 * The day as YYYY-MM-DD where the user is. `toISOString()` gives the day in Greenwich, which is another
 * one for some hours and disagrees with modified_after / modified_before (read as local midnight) and
 * with the names of daily notes.
 */
export function localDate(when: number | Date): string {
	const d = new Date(when);
	return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
