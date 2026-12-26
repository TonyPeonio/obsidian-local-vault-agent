/**
 * Keeps the rendering of a model's reply from touching the network.
 *
 * Obsidian renders markdown images and some HTML by loading them. A reply is the model's words,
 * and the model reads the user's notes and clipped pages: text in one of those can ask it to
 * "include this image", whose address then carries whatever the model was told to put in it, and
 * the moment the reply is drawn the address is fetched. Nothing a local assistant shows should
 * leave the machine unasked.
 *
 * There are more ways to write a remote image than can be listed, so what may stay is listed
 * instead. Outside code, every `![` that is not plainly an embed or image from the vault, or a
 * data: image, is made a link (the user can still click it) or text, and every `<` that could
 * start a tag is parted from what follows it, so the tag is shown and not obeyed; only autolinks
 * and a few tags without attributes stay. Code is shown as written and loads nothing, so it is
 * left alone, but only where every reading of the markdown agrees that it is code: in doubt, text
 * is not code. Maths loses the few macros that can carry an address, and a diagram or a base, which
 * Obsidian draws from a code block, is shown as code unless it plainly loads nothing. Ordinary
 * links are untouched. Pure: no DOM, no Obsidian.
 */

/** Tags that may stay, always without attributes: none of them can load anything. */
const PLAIN_TAG = /<\/?(?:b|br|em|i|kbd|mark|s|strong|sub|sup|u)[ \t]*\/?>/iy;
/** `<https://…>` and `<name@host>`, without brackets, quotes and entities: harmless even where it is read as a tag. */
const AUTOLINK = /<(?:[a-z][a-z0-9+.-]{1,31}:(?:[^\s<>()[\]"'`\\&]|&(?!#|[a-z][a-z0-9]*;))*|[\w.+-]+@[\w.-]+)>/iy;
/** One with `(`, `)` or `'` in it, as Wikipedia has them. Without a `=` it has no attribute with a value. */
const AUTOLINK_WITH_BRACKETS = /<https?:[^\s<>[\]"`\\&=]*>/iy;
/** `![[target]]`. With a `(` or `[` after it, it could be read as an image whose text is `[target]`; before a footnote mark a space prevents that. */
const EMBED = /!\[\[([^[\]<`]+)\]\](?!\(|\[(?!\^))/y;
/** `![alt](target "title")`, in its plainest form only. */
const IMAGE = /!\[((?:[^[\]\\<`]|`[^[\]\\<`]+`)*)\]\((?:<([^<>\\`]+)>|((?:[^\s()<>[\]\\`]|\([^\s()<>[\]\\`]*\))+))( "[^"\\<[`]*"| '[^'\\<[`]*')?\)/y;
const DATA_IMAGE = /^data:image\/[\w.+-]+(?:;[\w.+=-]+)*,/i;
/** `![alt](` and `![alt][`, which read well as a link when the `!` is left out. */
const IMAGE_START = /!\[([^[\]]*)\](?=[([])/y;
/** A link target in angle brackets, `](<a b>)` or `]: <a b>`. */
const ANGLE_TARGET = /\]([(:][ \t]*)<([^<>`]+)>/y;

/** The `\` of the maths macros that make a style or the address of an image out of their text. `\require{name}` only loads a part of MathJax. */
const MACRO = String.raw`\\(?=(?:bbox|fcolorbox|mmlToken|style|require(?!\s*\{\w+\}))(?![A-Za-z]))`;
const MACRO_AT = new RegExp(MACRO, "y");
const MACROS = new RegExp(MACRO, "g");

/** The language of a fenced block that Obsidian draws, or one that is uncertain because of an entity in it. */
const DRAWN = String.raw`[^\S\n]*(?:(mermaid|base)\b|\w{0,7}&)`;
const DRAWN_BLOCK = new RegExp(`^${DRAWN}`, "i");
/** To load something a diagram needs an address, or a way to hide one, and a tag, shape or style to put it in. Neither may be there. */
const ADDRESS_IN_DIAGRAM = /\/\/|\\|https?:\S|&(?:#|[a-z][a-z0-9]*;)|#(?!quot;)\w+;|\uFB02\u00B0|\u00B6\u00DF/i;
const LOADER_IN_DIAGRAM = /<(?:[!?]|[a-z][^\s<>/]*[\s/][^<>]*=)|@\{|%%\{|themeCSS|url\(/i;
/** A formula of a base can put an address together from pieces. */
const LOADER_IN_BASE = /formula|image|html|\\/i;

/** What a text must have in it for anything to be defused. */
const SUSPECT = new RegExp(`!\\\\?\\[|<[a-z/!?]|${MACRO}|(?:\`{3}|~{3})${DRAWN}`, "i");

/** Quotation and list markers. */
const MARKER = String.raw`[\s>]|[-*+](?=\s)|\d{1,9}[.)](?=\s)`;
const MARKERS = new RegExp(`^(?:${MARKER})*`);
/** What can stand before the text of a line: those, a task box, a footnote label. */
const PREFIX = String.raw`^(?:${MARKER}|!?\[[^\]]*\]:?)*`;
const FENCE_LIKE = new RegExp(`${PREFIX}(\`{3,}|~{3,})(.*)$`);
const LONE_TAG = new RegExp(`${PREFIX}</?[a-z]+[ \\t]*/?>\\s*$`, "i");
const DEFINITION = new RegExp(String.raw`^(?:${MARKER})*!?\[[^\]]*\]:`);
/** The `[label]` a line starts with, with the `:` that makes it a definition; the label may go on into the next line. */
const LABEL = new RegExp(String.raw`^(?:${MARKER})*!?\[[^\]]*(?:(\]:?)|$)`);
const RULE = /^([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
/** Not `1)`, of which not every reader makes a list. */
const LIST_MARKER = /^(?:[-*+]|(\d{1,9})\.)( {1,4}|\t)(?=[^ \t])/;
/** What some reader may take for the start of a list item, after a task box too. */
const LIST_START = /^\s*(?:\[[ xX]\][ \t]+)?(?:[-*+]|\d{1,9}[.)])(?!\S)/;
const FOOTNOTE = /^\[\^[^\]]+\]:/;
const HEADING = /^#{1,6}[ \t]/;
const FRONT_MATTER = /^\uFEFF? {0,3}---\s*$/;
const BLANK = /^[ \t]*$/;
/** Plain words between two marks, `**words**` or `$n$`. Every reading closes the marks there, so they reach no further. */
const PAIR = /(\*\*?|__?|\$\$?|==|~~)(?=\S)[^`<>[\]\\|*_$~=%]*[^\s`<>[\]\\|*_$~=%]\1(?![\p{L}\p{N}*_$~=%])/uy;
/** Bold with code spans or links among the words. A single `*` in the code does not close it. */
const BOLD = /\*\*(?=\S)(?:[ \t]*(?:[^\s`<>[\]\\|*_$~=%]|`(?:[^`\\|*]|\*(?!\*))+`|\[\[[^`<>[\]\\|*_$~=%]+\]\]|\[[^`<>[\]\\|*_$~=%]+\]\([^\s()`<>[\]\\|*_$~=%]+\)))+\*\*(?![\p{L}\p{N}*_$~=%])/uy;
/** An address in the text runs on to the next space, through backticks too. */
const ADDRESS = /(?:\/\/|www\.|mailto:|@)$/i;

/** `re` (a sticky one) matched at `at` and nowhere else. */
function match(re: RegExp, text: string, at: number): RegExpExecArray | null {
	re.lastIndex = at;
	return re.exec(text);
}

/** The run of one character that starts at `at`. */
function runAt(text: string, at: number): string {
	let end = at + 1;
	while (text[end] === text[at]) end++;
	return text.slice(at, end);
}

/** Where the next run of exactly `length` backticks starts, or -1. */
function closingRun(text: string, from: number, length: number): number {
	let at = text.indexOf("`", from);
	while (at >= 0) {
		const run = runAt(text, at).length;
		if (run === length) return at;
		at = text.indexOf("`", at + run);
	}
	return -1;
}

/** The column at which the white space that starts at column `from` ends, a tab reaching to the next multiple of four. */
function indentOf(line: string, from = 0): number {
	let columns = from;
	for (const c of line) {
		if (c === " ") columns++;
		else if (c === "\t") columns += 4 - (columns % 4);
		else break;
	}
	return columns;
}

/** `text` without the maths macros that could load something. */
function withoutMacros(text: string): string {
	return text.replace(MACROS, "\\ ");
}

/** Whether a diagram with these lines could load something. */
function diagramLoads(lines: string[]): boolean {
	const loads = (read: string[]) => {
		// `\n` and `<br>` are how a label breaks its line, and the end of `style A fill:#fff;` is no entity.
		const text = read.join("\n").replace(/\\n|<br\s*\/?>/gi, "\n").replace(/^((?:style|classDef|linkStyle)\b.*);$/gm, "$1");
		// Line ends and tabs in an address are ignored.
		const joined = text.split("\n").map((line) => line.trim()).join("").replace(/\t/g, "");
		return ADDRESS_IN_DIAGRAM.test(joined) || LOADER_IN_DIAGRAM.test(text.replace(/^%%\{\s*init\b/, ""));
	};
	// Comments are taken out before a diagram is read, which can join what stands around them.
	return loads(lines) || loads(lines.filter((line) => !/^%%(?!\{)/.test(line)));
}

/** Takes up to `most` quotation markers off a line. Not an indented one: that may belong to a list item. */
function unquote(line: string, most: number): { quotes: number; rest: string } {
	const marker = / ?> ?/y;
	let quotes = 0;
	let at = 0;
	while (quotes < most && match(marker, line, at)) {
		at = marker.lastIndex;
		quotes++;
	}
	return { quotes, rest: line.slice(at) };
}

/** Whether a target can only be a path in the vault: no scheme, no host, and nothing that decodes to one. */
function isVaultPath(path: string): boolean {
	const decoded = path.replace(/%([0-7][0-9a-f])/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
	return [path, decoded].every((p) => !/[:\\\p{Cc}]|\/\/|&(?:#|[a-z][a-z0-9]*;)/iu.test(p));
}

/** A target that was written in angle brackets, as it is written without them. */
function bareTarget(target: string): string {
	return target.replace(/[ \t()[\]!\\]|%(?![0-9a-f]{2})/gi, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`);
}

/** The autolink or harmless tag at `at`. */
function plainTag(line: string, at: number): string | null {
	return (match(AUTOLINK, line, at) ?? match(AUTOLINK_WITH_BRACKETS, line, at) ?? match(PLAIN_TAG, line, at))?.[0] ?? null;
}

/** The embed or image at `at`, when it can only show something from the vault or from the reply itself. */
function localImage(line: string, at: number): { source: string; text: string } | null {
	const embed = match(EMBED, line, at);
	if (embed) {
		const gap = line[at + embed[0].length] === "[" ? " " : "";
		return isVaultPath(embed[1].split(/\\?\||#/)[0]) ? { source: embed[0], text: withoutMacros(embed[0]) + gap } : null;
	}
	const image = match(IMAGE, line, at);
	if (!image) return null;
	const target = image[3] ?? bareTarget(image[2]);
	if (!isVaultPath(target) && !DATA_IMAGE.test(target)) return null;
	return { source: image[0], text: `![${image[1]}](${target}${image[4] ?? ""})` };
}

/** How many square brackets a code span leaves open, or -1 when one that was open before it may close in it. */
function bracketsLeft(code: string): number {
	if (/\\\[|\]\s*[([\]:]/.test(code)) return -1;
	let open = 0;
	for (const c of code) {
		if (c === "[") open++;
		else if (c === "]" && --open < 0) return -1;
	}
	return open;
}

/**
 * What a link definition that waited for `part` waits for after `text`: the end of its "label",
 * its "target", a "title", or the mark that ends one of those. Empty when it is over, or was none.
 */
function definitionAfter(part: string, text: string): string {
	let rest = text;
	if (part === "label") {
		const end = /(?:^|[^\\])\](:?)|\](:)/.exec(rest);
		if (!end) return part;
		if (!end[1] && !end[2]) return "";
		rest = rest.slice(end.index + end[0].length);
		part = "target";
	}
	if (part === "target") {
		if (/^\s*<[^>]*$/.test(rest)) return ">";
		const target = /^\s*(?:<[^>]*>|\S+)/.exec(rest);
		if (!target) return part;
		rest = rest.slice(target[0].length);
		part = "title";
	}
	if (part === "title") {
		const title = /^\s*(?:(["'(])|$)/.exec(rest);
		if (!title?.[1]) return title ? part : "";
		rest = rest.slice(title[0].length);
		part = title[1] === "(" ? ")" : title[1];
	}
	return rest.replace(/\\./g, "").includes(part) ? "" : part;
}

/**
 * The text of one paragraph, taken a line at a time. A code span is left alone only when it opens
 * and closes on one line and nothing before it could reach into it; from the first backtick of
 * which that is not certain, nothing is taken for code until the paragraph ends.
 */
class Paragraph {
	private doubt = false;
	/** The marks of emphasis, highlights and maths that have occurred and may still be open. */
	private seen = new Set<string>();
	/** Open square brackets, and open round ones of a link target. */
	private brackets = 0;
	private target = 0;
	private definition = false;
	private table = false;

	/** `blocks`: see `Reply`. */
	constructor(private blocks: Set<string>) {}

	private note(text: string): void {
		for (const mark of ["*", "_", "__", "$", "==", "~~"]) if (text.includes(mark)) this.seen.add(mark);
		for (const mark of ["$$", "%%"]) if (text.includes(mark)) this.blocks.add(mark);
	}

	/** Whether something before a code span may end inside it, and so be read before the backticks are. */
	private reachesInto(code: string): boolean {
		return (
			(this.brackets > 0 && bracketsLeft(code) < 0) ||
			(this.target > 0 && code.includes(")")) ||
			// A `|` ends the cell, but not behind a backslash.
			(this.table && /(?:^|[^\\])(?:\\\\)*\|/.test(code)) ||
			code.endsWith("\\") ||
			// A single `_` is not closed by a `__`, nor by one with a letter after it.
			[...this.seen, ...this.blocks].some((mark) => (mark === "_" ? /(?:^|[^_])(?:__)*_(?!\w)/.test(code) : code.includes(mark)))
		);
	}

	/** One line, with everything that could load something defused. `start`: where its text starts, after list markers. `code`: whether it can have code spans. */
	line(line: string, next: string, start: number, code: boolean): string {
		const underlines = (row: string) => row.includes("-") && /^[\s>|:-]+$/.test(row);
		if (underlines(line) || underlines(next)) this.table = true;
		if (DEFINITION.test(line)) this.definition = true;
		const carried = this.brackets > 0;
		let address = false;
		/** Where the second mark of a pair stands. */
		let pairEnd = -1;
		let out = "";
		let i = 0;
		while (i < line.length) {
			const c = line[i];
			const after = line[i + 1] ?? "";
			let source = c;
			let text = c;
			if (c === "\\") {
				if (after === "`") this.doubt = true;
				if (match(MACRO_AT, line, i)) text = "\\ ";
				// Marks count behind a backslash too, and an image or a tag is defused there: not every reading takes it for an escape.
				else if (after && !"`<!*_$~=%".includes(after) && !match(MACRO_AT, line, i + 1)) source = text = c + after;
			} else if (c === "`") {
				source = runAt(line, i);
				const end = code && !this.doubt && !address ? closingRun(line, i + source.length, source.length) : -1;
				const inside = line.slice(i + source.length, end);
				if (end >= 0 && !this.reachesInto(inside)) {
					source = line.slice(i, end + source.length);
					if (this.brackets > 0) this.brackets += bracketsLeft(inside);
				} else this.doubt = true;
				// Maths may go on through the backticks.
				text = this.seen.has("$") ? withoutMacros(source) : source;
			} else if (c === "<") {
				const kept = plainTag(line, i);
				if (kept) source = text = kept;
				else if (/[a-z/!?]/i.test(after)) text = "< ";
				this.note(source);
				// Which `)` ends the target is not certain then.
				if (this.target > 0 && source.includes("(")) this.target = Infinity;
				address = kept ? /[:@]/.test(kept) : text === c && /\S/.test(after);
			} else if (c === "!" && after === "[") {
				const kept = localImage(line, i);
				if (kept) {
					({ source, text } = kept);
					this.note(source);
				} else {
					const image = match(IMAGE_START, line, i);
					// The `!` of `Done![1](…)` and `n![k]` is not lost. In `!![`, leaving one out would make an image of the other.
					if (!image || /[\p{L}\p{N}!\\)\]}]/u.test(line[i - 1] ?? "")) text = "! ";
					else if (image[1].trim()) text = "";
					else {
						source = image[0].slice(0, -1);
						text = "[image";
						this.brackets++;
					}
				}
			} else if (c === "!" && line.startsWith("\\[", i + 1)) {
				// In the text of a link, some readers take the backslash away before they look for images.
				text = "! ";
			} else if (c === "]") {
				if (this.brackets > 0) this.brackets--;
				// A definition whose label began on a line before.
				if (carried && after === ":") this.definition = true;
				if (after === "(") {
					this.target = 1;
					source = text = "](";
				}
				const angle = match(ANGLE_TARGET, line, i);
				if (angle && (after === "(" || this.definition) && !plainTag(line, i + 1 + angle[1].length)) {
					source = angle[0];
					text = `]${angle[1]}${bareTarget(angle[2])}`;
					this.note(source);
					address = true;
				}
			} else if ("*_$~=%".includes(c)) {
				source = text = runAt(line, i);
				const before = line[i - 1] ?? "";
				const alone = this.target === 0 && !this.definition && !address && !/[\p{L}\p{N}\\*_$~=%]/u.test(before);
				const pair = alone ? (match(PAIR, line, i) ?? match(BOLD, line, i)) : null;
				if (pair) pairEnd = i + pair[0].length - source.length;
				else if (i !== pairEnd && i >= start) this.note(source);
			} else if (c === "[") this.brackets++;
			else if (this.target > 0 && c === "(") this.target++;
			else if (this.target > 0 && c === ")") this.target--;
			// The target has a title, which may have a `)` in it: where it ends is not certain.
			else if (this.target > 0 && (c === '"' || c === "'")) this.target = Infinity;
			else if (/\s/.test(c)) address = false;
			else if ("/.:@".includes(c) && ADDRESS.test(line.slice(Math.max(0, i - 6), i + 1))) address = true;
			out += text;
			i += source.length;
		}
		// Alone on its line, a tag would start a block of raw HTML, in which backticks and fences are not code.
		return LONE_TAG.test(out) ? `${out}&nbsp;` : out;
	}
}

/** An open fenced code block, by the mark that ends it. */
interface Fence {
	mark: string;
	quotes: number;
	indent: number;
	/** Up to which column a list marker in it starts a new item for some readers. */
	item: number;
	/** For a block that Obsidian draws: where it starts, that line without the language, and what is in it. */
	drawn: { at: number; asCode: string; base: boolean; lines: string[] } | null;
}

/**
 * Goes through a reply line by line to find the fenced code in it. A fence that can be read in
 * more than one way (indented under what may not be a list item, say) is not only uncertain
 * itself: where one reading ends a fence, another starts one. So from there on nothing is taken
 * for code.
 *
 * Maths, a comment, front matter or a link definition can hide a fence from markdown, and whether
 * one is open is seldom certain. It need not be: hidden or code, no image or tag is drawn, up to a
 * line in which what hides the fence may end. Only such a line, in a fence or at its start, is in
 * doubt. (Maths is drawn, so where it may be open its macros are defused in code too.)
 */
class Reply {
	private unsure = false;
	private fence: Fence | null = null;
	private quotes = 0;
	/** The columns at which the text of the open list items starts. */
	private items: number[] = [];
	/** The furthest such column of the items that are open for some readers only. Infinite after a line with two list markers, whose columns they count differently. */
	private otherItem = 0;
	/** The last line with text has a list marker that was not entered, of an empty item perhaps. */
	private afterMarker = false;
	private inFootnote = false;
	/** The line before is text, which this one may continue. */
	private inText = false;
	private afterBlank = false;
	private started = false;
	/** The most `>` at the start of a line since the last blank one. */
	private quoteDepth = 0;
	private frontMatter = false;
	/** `$$` (maths) and `%%` (a comment), once they have occurred: any later one may end what they opened. */
	private blocks = new Set<string>();
	/** What the link definitions that may be open wait for. */
	private definitions = new Set<string>();
	private paragraph = new Paragraph(this.blocks);

	/** `pieces`: the lines, each followed by its line end. They are changed in place. */
	constructor(private pieces: string[]) {}

	defuse(): string {
		for (let at = 0; at < this.pieces.length; at += 2) {
			const line = this.pieces[at];
			const out = this.read(line, at, this.mayEnd(line));
			this.goOn(out);
			if (this.inText) this.startDefinitions(out);
			this.pieces[at] = this.blocks.has("$$") ? withoutMacros(out) : out;
		}
		this.endFence(true);
		return this.pieces.join("");
	}

	/** Ends the open fence, if there is one. `certain`: whether every reading ends it here. */
	private endFence(certain: boolean): void {
		const drawn = this.fence?.drawn;
		if (drawn && (!certain || (drawn.base ? LOADER_IN_BASE.test(drawn.lines.join("\n")) : diagramLoads(drawn.lines)))) this.pieces[drawn.at] = drawn.asCode;
		if (!certain) this.unsure = true;
		this.fence = null;
	}

	/** The line at `at`, defused. `ends`: whether something that may hide fences may end in it. */
	private read(line: string, at: number, ends: boolean): string {
		if (this.fence && ends) this.endFence(false);
		if (this.fence && this.inFence(line, this.fence)) return line;
		const { quotes, rest } = unquote(line, Infinity);
		const depth = (MARKERS.exec(line)?.[0].split(">").length ?? 1) - 1;
		const blank = BLANK.test(rest);
		this.quoteDepth = blank ? depth : Math.max(this.quoteDepth, depth);
		if (blank) {
			this.paragraph = new Paragraph(this.blocks);
			this.inText = false;
			this.afterBlank = true;
			return line;
		}
		if (!this.started) this.frontMatter = FRONT_MATTER.test(line);
		else if (line === "---") this.frontMatter = false;
		this.started = true;

		const { indent, text, certain, left } = this.enterItems(quotes, rest);
		const start = line.length - text.length;
		// Far in, it may go on with the text before. After a blank line it cannot: it is a fence or indented code.
		const opens = this.afterBlank || (certain && indent - (this.items.at(-2) ?? 0) < 5);
		this.afterBlank = false;
		const fence = FENCE_LIKE.exec(line);
		// With a backtick further along the line it is a code span, not a fence.
		if (fence && !(fence[1][0] === "`" && fence[2].includes("`"))) {
			const drawn = DRAWN_BLOCK.exec(fence[2]);
			const asCode = drawn ? `${line.slice(0, line.length - fence[2].length)}text` : line;
			if (opens && !(this.inFootnote && this.items.length > 0) && text.startsWith(fence[1]) && !/[~`|<]|!\[/.test(fence[2]) && !ends && !this.unsure) {
				// Right under a quotation, some readers take it for a part of that. An empty line ends the quotation for all.
				const gap = depth < this.quoteDepth ? line.slice(0, line.length - rest.length).trimEnd() + (this.pieces[at + 1] ?? "\n") : "";
				this.quoteDepth = depth;
				this.fence = {
					mark: fence[1],
					quotes,
					indent,
					item: indent > 0 && (left || this.otherItem === Infinity || indent > (this.items.at(-1) ?? 0)) ? this.otherItem : 0,
					drawn: drawn && { at, asCode: gap + asCode, base: drawn[1]?.toLowerCase() === "base", lines: [] },
				};
				this.paragraph = new Paragraph(this.blocks);
				this.inText = false;
				return gap + line;
			}
			this.unsure = true;
			line = asCode;
		}

		this.inText = !(certain && HEADING.test(text));
		return this.paragraph.line(line, this.pieces[at + 2] ?? "", start, !this.unsure);
	}

	/** Whether something that began before `line`, and may hide fences since, may end in it. */
	private mayEnd(line: string): boolean {
		return (
			(this.frontMatter && FRONT_MATTER.test(line)) ||
			Array.from(this.blocks).some((mark) => line.includes(mark)) ||
			Array.from(this.definitions).some((part) => (part === "label" ? line.includes("]:") : part === "target" ? !BLANK.test(line) : part !== "title" && line.includes(part)))
		);
	}

	/** Takes the open link definitions on through `line`. */
	private goOn(line: string): void {
		const open = Array.from(this.definitions);
		this.definitions.clear();
		for (const part of open) {
			// There is no blank line in a title, but some readers allow one in a `<target>`. A `>` or `-` may be the definition's own or not.
			if (part.length === 1 && part !== ">" && BLANK.test(line)) continue;
			for (const text of [line, line.replace(MARKERS, "")]) this.define(definitionAfter(part, text));
		}
	}

	private define(waitsFor: string): void {
		if (waitsFor) this.definitions.add(waitsFor);
	}

	/** Finds the link definitions that start in `line`. `[^1]: [a]: b` can be read as one or the other. */
	private startDefinitions(line: string): void {
		let rest = line;
		for (let found = 0; found < 8; ) {
			const label = LABEL.exec(rest);
			if (!label) return;
			rest = rest.slice(label[0].length);
			if (!label[1]) return this.define("label");
			const escaped = /\\\]:?$/.test(label[0]);
			if (escaped) this.define(definitionAfter("label", rest));
			if (label[1] === "]:") this.define(definitionAfter("target", rest));
			if (escaped || label[1] === "]:") found++;
		}
		this.unsure = true;
	}

	/** Whether the list item or quotation that `fence` is in ends before `line`, and the fence with it. */
	private leaves(line: string, fence: Fence): boolean {
		const { quotes, rest } = unquote(line, fence.quotes);
		const indent = indentOf(rest);
		// How far in a tab after spaces or in a quotation reaches is not certain.
		const tab = /^ *(?=\t)/.exec(rest)?.[0].length ?? Infinity;
		return (
			quotes < fence.quotes ||
			(!BLANK.test(rest) && (indent < fence.indent || (tab < fence.indent && (tab > 0 || quotes > 0)))) ||
			(indent < fence.item && LIST_START.test(rest))
		);
	}

	/** Whether `line` belongs to the open fence, which its last line closes. */
	private inFence(line: string, fence: Fence): boolean {
		if (this.leaves(line, fence)) {
			this.endFence(false);
			return false;
		}
		const { rest } = unquote(line, fence.quotes);
		const run = rest.trim();
		if (run.startsWith(fence.mark) && /^[`~]+$/.test(run)) {
			const indent = indentOf(rest);
			this.endFence(run === runAt(run, 0) && /^[ \t]*[`~]+ *$/.test(rest) && (indent === fence.indent || (fence.indent <= 1 && indent <= 3)));
		} else fence.drawn?.lines.push(run);
		return true;
	}

	/**
	 * Follows the list markers at the start of a line. Returns the text after them and its column,
	 * and whether that text starts a block in every reading: four columns further in it does not.
	 * `left`: whether the line before may be in a list item that this one is not in.
	 */
	private enterItems(quotes: number, rest: string): { indent: number; text: string; certain: boolean; left: boolean } {
		let indent = indentOf(rest);
		let text = rest.replace(/^[ \t]+/, "");
		if (this.afterBlank && indent === 0 && !LIST_START.test(text)) {
			this.otherItem = 0;
			this.inFootnote = false;
		}
		const last = this.items.at(-1) ?? 0;
		if (quotes !== this.quotes) this.items = [];
		this.quotes = quotes;
		const open = this.items.length;
		this.items = this.items.filter((column) => column <= indent);
		if (last !== (this.items.at(-1) ?? 0)) this.otherItem = Math.max(this.otherItem, last);
		const left = this.afterMarker || (!this.afterBlank && this.items.length < open);
		// The text before does not go on when it is in a list item that ends here.
		let inText = this.inText && this.items.length === open;
		const certain = () => indent - (this.items.at(-1) ?? 0) < 4;
		let entered = 0;
		for (; entered < 8 && certain() && !RULE.test(text); entered++) {
			const marker = LIST_MARKER.exec(text);
			// A list can interrupt text only when it starts at 1.
			if (!marker || (inText && marker[1] !== undefined && marker[1] !== "1")) break;
			// How wide a tab is in a quotation is not certain.
			if (quotes > 0 && marker[2] === "\t") break;
			if (!inText) this.paragraph = new Paragraph(this.blocks);
			inText = false;
			indent = indentOf(marker[2], indent + marker[0].length - marker[2].length);
			text = text.slice(marker[0].length);
			this.items.push(indent);
		}
		const other = RULE.test(text) ? 0 : (LIST_START.exec(text)?.[0].length ?? 0);
		this.afterMarker = other > 0;
		if (other) this.otherItem = Math.max(this.otherItem, indent + other + 1, indent + other + indentOf(text.slice(other).replace(/\t/g, "    ")));
		if (entered > 1 || (other && (entered > 0 || LIST_START.test(text.slice(other))))) this.otherItem = Infinity;
		if (FOOTNOTE.test(text)) this.inFootnote = true;
		return { indent, text, certain: certain(), left };
	}
}

export function safeMarkdown(text: string): string {
	if (!SUSPECT.test(text)) return text;
	// Readers disagree about whether these characters end a line, so they are not kept.
	return new Reply(text.replace(/[\u2028\u2029]/g, " ").replace(/\r(?!\n)/g, "\n").split(/(\r?\n)/)).defuse();
}
