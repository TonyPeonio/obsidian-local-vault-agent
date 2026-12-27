import { closing, Code, perhapsTag, startsHtml } from "./code-in-markdown";
import { withoutAtEnd } from "./note-lines";

/**
 * Keeps the rendering of a model's reply from touching the network or running anything.
 *
 * Obsidian renders markdown images and some HTML by loading them. A reply is the model's words,
 * and the model reads the user's notes and clipped pages: text in one of those can ask it to
 * "include this image", whose address then carries whatever the model was told to put in it, and
 * the moment the reply is drawn the address is fetched. Nothing a local assistant shows should
 * leave the machine unasked, so anything in a reply that would load a remote resource is turned
 * into a plain link (the user can still click it) or named and removed. Pictures in the vault
 * (`![[plan.png]]`), data: images and ordinary links are untouched. A note in a note (`![[Plan]]`)
 * is one in a text that goes into a note, and a link when it is drawn: Obsidian would draw all that
 * is in that note, a clipped page say, with nothing of this. Pure: no DOM, no Obsidian.
 *
 * The rule everywhere below: a thing is left alone when it is CERTAIN to be harmless (it is code
 * by every way of reading the text, or its address is certainly local). In doubt a space is put
 * into it ("< img", "! ["), which makes it words and leaves code readable. Never turn that around
 * into a list of dangerous spellings: there is always one more (tests/safe-markdown.test.ts has a few).
 *
 * A small model can get stuck and write the same few characters thousands of times, and a reply is
 * read again with every part that arrives. So nothing here may take time that grows with the square
 * of the text: a search from every mark to the end of the text is given a limit, and what is longer
 * than the limit counts as not certain.
 */

/** Longer than any label, tag or address that is written on purpose (a data: image aside). */
const LONG = 2000;
/** So much is read of a place to find the address in it. */
const FAR = 5 * LONG;
/** More attributes than a tag has that is written on purpose. */
const MANY = 100;

/* ------------------------------------------------------------- what is certainly local --- */

const NAMED: Record<string, string> = { colon: ":", sol: "/", bsol: "\\", tab: "", newline: "", amp: "&", quot: '"', apos: "'", lt: "<", gt: ">", lpar: "(", rpar: ")", num: "#", percnt: "%" };

export function decoded(s: string): string {
	return s
		.replace(/&#(?:x([0-9a-f]+)|(\d+));?/gi, (_, hex: string | undefined, dec: string) => {
			const n = hex ? parseInt(hex, 16) : Number(dec);
			return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : "";
		})
		.replace(/&([a-z]+);/gi, (whole, name: string) => NAMED[name.toLowerCase()] ?? whole);
}

/** Whether an address certainly stays on this computer: a path in the vault, a data: image, a file on this disk. */
export function isLocal(written: string): boolean {
	if (/^\s*<?data:/i.test(written)) return true;
	if (written.length > LONG) return false;
	// A backslash before a sign is no part of the address in markdown, and readers differ in when they
	// take it out; in HTML every one is a slash.
	const unescaped = (s: string) => s.replace(/\\([!-/:-@[-`{-~])/g, "$1");
	const bare = written.trim().replace(/^<|>$/g, "");
	return [decoded(bare), unescaped(decoded(bare)), decoded(unescaped(bare))].every(staysHere);
}

function staysHere(address: string): boolean {
	// Without a colon and a slash there is no other place: most addresses are done here.
	if (/^[\w .()![\]|#=-]*$/.test(address)) return true;
	// Without what a browser leaves out of an address, and with what it reads as a slash as one.
	// (A "%5C" is a "\" again when Obsidian opens the file: "file:///%5C%5Chost/share" is on another computer.)
	const url = Array.from(address, (c) => (c <= " " || (c >= "\u007f" && c <= "\u009f") ? "" : c === "\\" ? "/" : c))
		.join("")
		.replace(/%(?:2f|5c)/gi, "/");
	const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(url)?.[1].toLowerCase();
	if (scheme === undefined) return !/^[^?#]*\/\//.test(url);
	if (scheme === "data" || scheme.length === 1) return true;
	// "file://host/share" is another computer.
	if (scheme === "file") return /^file:\/{3}[^/]/i.test(url);
	return (scheme === "app" || scheme === "capacitor") && !/^[a-z]+:\/\/[^/]*\/{2}/i.test(url);
}

/** The files Obsidian shows as they are where they are embedded. Anything else is a note or made of notes. */
const SHOWN = /\.(?:avif|bmp|gif|jpe?g|png|svg|webp|3gp|flac|m4a|mp3|ogg|opus|wav|mkv|mov|mp4|ogv|webm|pdf)$/i;

/** Whether an embed of this path shows a picture, sound, video or PDF. "Note#a.png" is the note. */
export function showsFile(path: string): boolean {
	let plain = path;
	try {
		plain = decodeURIComponent(path);
	} catch {
		// Not every "%" is one of an address.
	}
	return [path, plain].every((p) => SHOWN.test(p.split("#")[0].trim()));
}

/** Whether the picture `![…](address)` is certainly a file on this computer that is shown as it is, and no note. */
function isShownHere(written: string): boolean {
	if (!isLocal(written)) return false;
	const bare = written.trim().replace(/^<|>$/g, "");
	// ("&#46;" is a "." to some readers, and the start of a heading to others.)
	return /^[a-z][a-z0-9+.-]*:/i.test(decoded(bare)) || (showsFile(bare) && showsFile(decoded(bare)));
}

/** An address as it can stand in `[…](…)`. */
function asTarget(url: string): string {
	return url.replace(/[\s<>()\\]/g, (c) => `%${c.charCodeAt(0).toString(16).padStart(2, "0")}`);
}

/* ------------------------------------------------------------------------------- images --- */

const sameLabel = (s: string) => s.replace(/[\s>]+/g, " ").trim().toLowerCase().toUpperCase();

/** The name of a footnote. */
const FOOTNOTE = /^\^[^\s\]]+$/;

/** "[name]: address", with no more of the address than one can have: a long row of these is read once then, and not from each of them to its end. */
const ADDRESS_OF_NAME = new RegExp(`\\[((?:[^\\]\\\\[]|\\\\[^])+)\\]:(?=[\\s>]*(<[^>\\n]{0,${LONG}}>\\S{0,${LONG}}|\\S{1,${LONG + 1}}))`, "g");

/** The names of the link definitions ("[name]: address") whose address is not certainly `harmless`, with that address. */
function remoteNames(text: string, harmless: (address: string) => boolean): Map<string, string> {
	const out = new Map<string, string>();
	for (const m of text.matchAll(ADDRESS_OF_NAME)) {
		// "<>https://…" is that address to Obsidian.
		const after = m[2].replace(/^<[^>\n]*>/, "");
		// "[^1]: See the plan" is a footnote, and "[^1]: https://…" with at most a title behind it an address where footnotes are not known.
		const isNote = FOOTNOTE.test(m[1]);
		if (isNote && m[2].length <= LONG) {
			const end = text.indexOf(m[2], m.index + m[0].length) + m[2].length;
			if (!/^[ \t]*(?:[\r\n"'(]|$)/.test(text.slice(end, end + LONG))) continue;
		}
		const stays = isNote ? isLocal : harmless;
		if (!stays(m[2].replace(/^<([^>\n]*)>/, "$1")) || (after && !stays(after))) out.set(sameLabel(m[1]), after || m[2]);
	}
	return out;
}

const DEST = /^\([\s>]*(<[^<>\n]*>|\S*)/;

/** Whether the address that starts `rest`, "(address…", is one of a picture that can stay; null when there is none. */
function staysAt(rest: string, drawn: boolean): boolean | null {
	// (Two more signs than an address may have, so that a longer one is seen to be one.)
	const m = DEST.exec(rest.slice(0, LONG + 2));
	if (!m) return null;
	if (!drawn || !isLocal(m[1])) return isLocal(m[1]);
	// It ends at the bracket that closes it.
	const end = m[1].startsWith("<") ? m[1] : /^(?:[^()<>\\]|\([^()<>\\]*\))*(?=\)|$)/.exec(m[1])?.[0];
	return end !== undefined && isShownHere(end);
}

interface Change {
	/** How many characters of the text it replaces. */
	length: number;
	by: string;
}

/** What to put in place of the image that starts `text` ("![…"), or null to leave it. `text` ends with its paragraph; `targets`: it has a "](" with an address that is not certainly harmless; `named`: it can have one of the names in `remote`. */
function image(text: string, remote: Map<string, string>, targets: boolean, drawn: boolean, named: boolean): Change | null {
	// "This matters![^1]" ends with a footnote. (With a bracket, an escape or code in its name it is not certain where that ends.)
	const ending = /^!\[(\^[^\]\s[\\`<$%]+)\](?![[(])/.exec(text);
	if (ending) return remote.has(sameLabel(ending[1])) ? { length: 1, by: "! " } : null;
	const link: Change = { length: 1, by: "" };
	const embed = /^!\[\[((?:[^\n[\]\\]|\\(?!\]))*)\]\](?:(?![([])|(?=\[(\^[^\]\s[\\`<$%]+)\](?!\()))/.exec(text);
	// "![[a.png|300]]", and "\|" in a table.
	if (embed && (!drawn || showsFile(embed[1].split("|")[0].replace(/\\$/, "")))) return embed[2] && remote.has(sameLabel(embed[2])) ? { length: embed[0].length, by: `${embed[0]} ` } : null;
	if (drawn && text.startsWith("![[")) return link;
	const end = closing(text, 1, LONG);
	const alt = text.slice(2, end);
	// With code, HTML, maths, a link or an escape in its words it is not certain where they end.
	if (end < 0 || /[`<\\$%]|\]\(/.test(alt)) return named || targets ? link : null;
	const rest = text.slice(end + 1);
	const stays = staysAt(rest, drawn);
	if (stays === false) {
		// ![alt](https://… "title") → [alt](https://…)
		const whole = /^!\[([^[\]]*)\]\(\s*(<[^<>\n]+>|[^()\s]+)(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*\)/.exec(text);
		if (whole) return { length: whole[0].length, by: `[${whole[1].trim() || "image"}](${whole[2].replace(/^<|>$/g, "")})` };
		return alt.trim() ? link : { length: 2, by: "[image" };
	}
	// ![alt][name] with a remote definition → [alt][name]
	const name = stays ? null : /^\[([^\]]*)\]/.exec(rest);
	if (name && remote.has(sameLabel(name[1] || alt))) return { length: end + 1, by: `[${alt || name[1]}]` };
	return remote.has(sameLabel(alt)) || (named && alt.includes("\n")) ? link : null;
}

/* --------------------------------------------------------------------------------- HTML --- */

const MEDIA = new Set(["img", "image", "audio", "video", "source", "track", "embed", "input"]);
export const REMOVED = new Set(["iframe", "script", "object", "style", "svg", "form", "link", "base", "meta", "frame", "frameset", "applet", "portal"]);
/**
 * Tags after which a browser takes everything for words until they are closed, whatever it is; `math` has other rules inside.
 * What is made of the text after them (the title of a link, say) could close them and go on with a tag of its own.
 */
const SWALLOWS = new Set(["textarea", "title", "xmp", "noembed", "noframes", "noscript", "plaintext", "math"]);
/** Attributes whose value is only words or a measure; any other is kept only with a value that is certainly local. */
const QUIET =
	/^(?:id|title|alt|width|height|align|valign|colspan|rowspan|span|start|type|value|open|controls|loop|muted|autoplay|lang|dir|name|for|target|rel|role|checked|disabled|hidden|tabindex|datetime|cite|scope|border|cellpadding|cellspacing|color|size|face|bgcolor|reversed|download|preload|loading|decoding|kind|srclang|label|default|sizes|media|summary|placeholder|aria-[\w-]*|data-(?:href|line|callout|callout-fold|callout-metadata|task|tooltip-position))$/i;

/** Attributes that open a thing over the whole window, or take the keyboard, with a value or without. */
export const REACHES = /^(?:popover\w*|command(?:for)?|interest\w*|autofocus|accesskey)$/i;

interface Attribute {
	/** Where it starts in the tag. */
	at: number;
	raw: string;
	name: string;
	value: string | null;
}

/** Reads the tag that starts `text` as a browser does. `text` ends with its paragraph; `ended` is false when the tag has no end there, `cut` when it is too long to tell. */
function parseTag(text: string): { name: string; attributes: Attribute[]; length: number; ended: boolean; cut: boolean } {
	// Only these are spaces in HTML; \s knows more.
	const name = /^<([a-z][^ \t\n\f\r/>]*)/i.exec(text) ?? ["<", ""];
	const attributes: Attribute[] = [];
	let i = name[0].length;
	/** How much was read, the values in quotes aside: a picture can stand in one. */
	let read = 0;
	for (;;) {
		while (i < text.length && /[ \t\n\f\r/]/.test(text[i])) i++;
		if (i >= text.length || read > LONG || attributes.length > MANY) return { name: name[1].toLowerCase(), attributes, length: i, ended: false, cut: i < text.length };
		if (text[i] === ">") return { name: name[1].toLowerCase(), attributes, length: i + 1, ended: true, cut: false };
		const m = /^(=?[^ \t\n\f\r/>=]*)(?:[ \t\n\f\r]*=[ \t\n\f\r]*(?:"([^"]*)(?:"|$)|'([^']*)(?:'|$)|([^ \t\n\f\r>"'][^ \t\n\f\r>]*)|))?/.exec(text.slice(i)) ?? [text[i], text[i]];
		attributes.push({ at: i, raw: m[0], name: m[1].toLowerCase(), value: m[2] ?? m[3] ?? m[4] ?? null });
		i += Math.max(1, m[0].length);
		read += 1 + m[0].length - (m[2] ?? m[3] ?? "").length;
	}
}

/** What a style may set. Nothing that lays a thing over others: an invisible link over the whole chat would take the next click. */
const LOOKS =
	/^(?:color|background(?:-color)?|text-(?:align|decoration(?:-\w+)?|transform|indent)|font(?:-(?:family|size|weight|style|variant))?|line-height|letter-spacing|word-spacing|white-space|vertical-align|(?:max-|min-)?(?:width|height)|padding(?:-\w+)?|margin(?:-\w+)?|border(?:-[\w-]+)?|list-style(?:-type)?|display|float|clear|table-layout|box-shadow|text-shadow|(?:row-|column-)?gap|flex(?:-\w+)?|(?:align|justify)-\w+|order|columns|column-count|overflow(?:-wrap|-x|-y)?|word-break)$/i;

export function isQuietStyle(style: string): boolean {
	if (!/^[\w\s:;#%.,()'"!-]*$/.test(style) || /url|image|src|attr|element|cross-fade/i.test(style) || /margin[^;]*:[^;]*-/i.test(style)) return false;
	return Array.from(style.matchAll(/(?:^|[^\w-])([\w-]+)(?=\s*:)/g)).every((m) => LOOKS.test(m[1]));
}

/** Of a style only what isQuietStyle() lets through, as an attribute; empty when nothing is left. */
export function quietStyle(style: string): string {
	const closed = (s: string) => ['"', "'"].every((q) => s.split(q).length % 2 === 1) && s.split("(").length === s.split(")").length;
	const kept = style.split(";").map((s) => s.trim()).filter((s) => s.includes(":") && closed(s) && isQuietStyle(s)).join("; ");
	return kept && isQuietStyle(kept) ? `style="${kept.replace(/"/g, "'")}"` : "";
}

function isQuiet(tag: string, a: Attribute): boolean {
	if (REACHES.test(a.name)) return false;
	// "a<b only when c>d" is no tag with a program in it.
	if (a.value === null) return true;
	if (a.name.startsWith("on")) return false;
	const value = decoded(a.value);
	// Obsidian makes a picture of the "<svg>" in data-callout-icon.
	if (/<[a-z/!?]/i.test(value)) return false;
	if (QUIET.test(a.name)) return true;
	if (a.name === "href" && (tag === "a" || tag === "area")) return true;
	// By these Obsidian and the plugins find code to draw or run, formulas, and notes to show in a note.
	if (a.name === "class") return !/\b(?:math|mermaid|internal-embed)\b|&/i.test(value) && Array.from(value.matchAll(/language-(\S*)/gi)).every((m) => PLAIN_LANGUAGES.has(m[1].toLowerCase()));
	if (a.name === "style") return isQuietStyle(value);
	return a.name === "srcset" ? value.split(/[\s,]+/).every(isLocal) : isLocal(a.value);
}

/** "< img" is no tag, and in a formula or in code it is still what was meant. */
const SPACED: Change = { length: 1, by: "< " };

/** Whether a tag of several lines, whose first is indented by `indent`, goes on so that none of them can be anything else, a quote or an item say, or the end of the box it is in. */
function goesOn(whole: string, indent: number): boolean {
	return !/`|~~~|\t/.test(whole) && whole.split("\n").slice(1).every((l) => /^ *[a-z_:/"']/i.test(l) && l.search(/\S/) >= indent);
}

/**
 * What to put in place of the HTML tag that starts `text`, or null to leave it. `until` is how far
 * the text goes before the next code block. HTML is given on as it is, so a tag that is not finished
 * goes on into what comes after it, whatever that is; `open`: any tag can, also one in the middle of
 * a line, because it can stand in raw HTML; `before`: what stands before it on its line.
 */
function tag(text: string, until: string, open: boolean, before: string): Change | null {
	if (/^<[a-z][a-z0-9+.-]*:[^\s<>]*>/i.test(text)) return null;
	const line = text.indexOf("\n");
	const first = line < 0 ? text : text.slice(0, line);
	/** Nothing is before it on its line: raw HTML that goes on over more lines starts like that. */
	const alone = /^ {0,3}$/.test(before);
	// A comment that is not closed on its line swallows what follows, as an unfinished tag does.
	if (/^<(?:[!?]|\/[^a-z])/i.test(text)) return (text.startsWith("<!--") ? first.indexOf("-->", 4) : text.startsWith("<![") ? -1 : first.indexOf(">")) < 0 ? SPACED : null;
	const t = parseTag(text.replace("</", "<"));
	/** All of it is on one line, or on lines that hold nothing but it, or it is only words. */
	const whole = t.ended ? t.length <= first.length || (alone && goesOn(text.slice(0, t.length), before.length)) : !open && !startsHtml(first);
	if (text[1] === "/") return whole ? null : SPACED;
	// The "<b" of "a<b, so use `<c>`" in running text: only a browser would take all that for a tag, and it is not given this.
	if (t.ended && !open && !startsHtml(before + first) && !perhapsTag(text)) return null;
	if (SWALLOWS.has(t.name)) return SPACED;
	/** What Obsidian shows under the mouse in place of the address. */
	const tooltip = /^(?:aria-|data-tooltip)/;
	const loud = t.attributes.filter((a) => !isQuiet(t.name, a));
	// What Obsidian shows for a link under the mouse is its address, and not what the reply says of it.
	if (t.name === "a" && t.attributes.some((a) => a.name === "href" && !isLocal(a.value ?? ""))) loud.push(...t.attributes.filter((a) => tooltip.test(a.name) && !loud.includes(a)));
	const removed = REMOVED.has(t.name);
	if (!removed && loud.length === 0 && !t.cut && whole) return null;
	// Of "i<n, and the row is `<tr style=…>`" nothing is taken out: that is what the code should show.
	if (!t.ended || text.slice(0, t.length).includes("`")) return SPACED;
	if (removed) {
		// Frames, scripts and the like are named and dropped, with what is in them unless there are words in it: whoever
		// writes "<script>" in a sentence, or the source of a page without the marks of code, wants it read.
		const close = new RegExp(`^(?:\\s|<[^<>]*>)*?<\\s*/\\s*${t.name}\\s*>`, "i").exec(until.slice(t.length, t.length + 5 * LONG));
		if (!close && (t.attributes.length === 0 || t.name === "script" || t.name === "style")) return SPACED;
		return { length: t.length + (close?.[0].length ?? 0), by: `*(${t.name} removed)*` };
	}
	const dropped = loud.filter((a) => a.name === "style" || REACHES.test(a.name) || (t.name === "a" && tooltip.test(a.name)));
	if (whole && !t.cut && dropped.length === loud.length) {
		// The tag can stay without them.
		let by = text.slice(0, t.length);
		for (const a of dropped.sort((x, y) => y.at - x.at)) {
			const kept = a.name === "style" ? quietStyle(decoded(a.value ?? "")) : "";
			const rest = by.slice(a.at + a.raw.length);
			by = (kept || !/^[\s>]/.test(rest) ? by.slice(0, a.at) : by.slice(0, a.at).trimEnd()) + kept + rest;
		}
		return { length: t.length, by };
	}
	const source = MEDIA.has(t.name) ? loud.find((a) => a.name !== "style" && a.name !== "class" && !a.name.startsWith("on")) : undefined;
	if (source) {
		// Pictures, sound and video become links to what they would have loaded.
		const value = decoded(source.value ?? "").trim();
		const url = source.name === "srcset" ? value.split(/[\s,]+/).find((u) => !isLocal(u)) : value;
		return { length: t.length, by: `[${t.name === "img" || t.name === "image" || t.name === "input" ? "image" : t.name}](${asTarget(url ?? "")})` };
	}
	return SPACED;
}

/* ---------------------------------------------------------------------------- formulas --- */

/**
 * The commands of a formula that take over what stands in them as it is: `\mmlToken` any element with
 * any attribute, `\style`, `\bbox` and `\unicode` a style, and `\fcolorbox` a colour that can go on as a style
 * (MathJax 3, which Obsidian had before; the one it has now checks it). Of the thousands of others none does (all were tried).
 */
const RAW = "mmlToken|style|bbox|unicode|fcolorbox";
const RAW_COMMAND = new RegExp(String.raw`^\\(${RAW})(?![a-z])`, "i");
const RAW_COMMANDS = new RegExp(String.raw`\\(?:${RAW})`, "i");
/** The "\" of each of them. */
const RAW_STARTS = new RegExp(String.raw`\\(?=${RAW})`, "gi");

/** With one of these in the text a command can have another name, or get its style from somewhere else. */
const MACROS = /\\[a-z]*(?:let|def|command|environment|operator|macro|after|csname)|#\d(?![0-9a-f]{2})/i;

/** What to put in place of the command that starts `text`, or null to leave it: its style follows and is harmless. */
function command(text: string, macros: boolean): Change | null {
	const name = RAW_COMMAND.exec(text);
	if (!name) return null;
	// "C:\site\style.css": its style would be the "." alone.
	if (!macros && /^[.\d]/.test(text.slice(name[0].length))) return null;
	const style = (name[1] === "bbox" ? /^\s*\[([^\][]*)\]\s*\{/ : /^\s*\{([^{}]*)\}/).exec(text.slice(name[0].length, name[0].length + LONG));
	if (name[1] !== "mmlToken" && !macros && style && isQuietStyle(style[1])) return null;
	return { length: 1, by: "\\ " };
}

/** A formula with a space in those of its commands that could load something. */
export function formulaAsWords(formula: string): string {
	const macros = MACROS.test(formula);
	return formula.replace(RAW_STARTS, (slash, at: number) => command(formula.slice(at), macros)?.by ?? slash);
}

/* ---------------------------------------------------------------------------------- all --- */

/** A tag that makes all lines after it raw HTML, code blocks included, until it is closed. */
const TAKES_ALL = /^<(?:script|style|pre|textarea|[!?])/i;

/**
 * `drawn`: the text is drawn now, and does not go into a note. `stepwise`: what comes after a tag that takes all is left for the
 * next time, when that tag is words and the code after it is code. `found`: nothing is changed; it is told of each thing that
 * would be, with its place and the address it has, "" when none can be read, and whether one can stand in what was not read of
 * it. It ends the search by returning false.
 */
function defuseOnce(text: string, drawn: boolean, stepwise: boolean, found?: (at: number, address: string, unread: boolean) => boolean): string {
	const code = new Code(text);
	const remote = remoteNames(text, drawn ? isShownHere : isLocal);
	const named = Array.from(remote.keys()).some((name) => !name.startsWith("^"));
	const macros = MACROS.test(text);
	// (The "$" of a script in a code block begins no formula.)
	const dollars = RAW_COMMANDS.test(text) ? Array.from(text.matchAll(/\$+/g)).filter((m) => code.kind(m.index) !== "code") : [];
	const last = dollars[dollars.length - 1];
	const [firstDollar, lastDollar, openDollars] = [dollars[0]?.index ?? -1, last ? last.index + last[0].length - 1 : -1, dollars.find((m) => m[0].length > 1)?.index ?? -1];
	const hasClass = /\bclass\b/i.test(text);
	/** Whether a formula can stand there: between two "$", after a "$$" that is never closed, or by its class. "C:\site\style" is a folder, also between two scripts that are full of "$". */
	const inFormula = (at: number) => hasClass || (firstDollar >= 0 && firstDollar < at && (lastDollar > at || (openDollars >= 0 && openDollars < at)));
	let out = "";
	let done = 0;
	/** From here on a tag can stand in raw HTML that goes on after a blank line. */
	const open = Array.from(text.matchAll(/<(?:pre|script|style|[!?])/gi), (m) => m.index).find((i) => code.kind(i) !== "code") ?? -1;
	const starts = new RegExp(String.raw`!\[|<(?=[a-z/!?])|${RAW_STARTS.source}`, "gi");
	/** Where the addresses stand that are not certainly harmless, and up to where the first of them is behind. */
	const targets = Array.from(text.matchAll(/\]\(/g), (m) => m.index).filter((i) => !staysAt(text.slice(i + 1, i + 3 + LONG), drawn));
	/** Where a thing can be named that a tag loads, for a tag longer than what is read of it. */
	const sources = found && text.length > FAR ? Array.from(text.matchAll(/(?:src|srcset|href|data|poster|background|style)[\s"'>]*=|&#|&equals;/gi), (m) => m.index) : [];
	let passed = 0;
	let end = -1;
	let wasNote = false;
	for (let m = starts.exec(text); m; m = starts.exec(text)) {
		const at = m.index;
		if (m[0] === "\\" && !inFormula(at)) continue;
		// What is in it is looked at by itself.
		if (text.startsWith("<!--", at) && code.isComment(at)) continue;
		const kind = code.kind(at, m[0] === "\\" ? ["comment"] : ["comment", "formula"]);
		if (kind === "code") continue;
		// An image or a tag ends with its paragraph, and that not with a line that has a tab in it (for Obsidian).
		// (In a footnote in a comment there are no paragraphs.)
		const inNote = code.inNotedComment(at) && code.mayBeComment(code.lineAt(at));
		if (end < at || inNote !== wasNote) {
			const blank = /\n[ >\r]*\n/g;
			blank.lastIndex = at;
			end = (inNote ? undefined : blank.exec(text)?.index) ?? text.length;
			wasNote = inNote;
		}
		while (passed < targets.length && targets[passed] < at) passed++;
		const part = text.slice(at, end);
		let change: Change | null;
		if (m[0] === "![") change = image(part, remote, targets[passed] < end, drawn, named || (remote.size > 0 && part.slice(0, LONG).includes("[^")));
		else if (m[0] === "<") change = tag(part, text.slice(at, code.nextBlock(at)), (open >= 0 && at > open) || code.mayBeRaw(code.lineAt(at)), text.slice(code.lines[code.lineAt(at)].start, at));
		else change = command(part, macros);
		if (change && kind === "doubt") change = m[0] === "![" ? { length: 1, by: "! " } : m[0] === "<" ? SPACED : change;
		// (In raw HTML a tag can go on after a blank line, and a style reaches to its end.)
		if (change && found) {
			const to = m[0] === "<" ? Math.max(end, code.nextBlock(at)) : end;
			let address = addressOf(text.slice(at, Math.min(at + FAR, to)), remote);
			// (Words longer than any label, and then the address.)
			if (!address && m[0] === "![" && targets[passed] < end && closing(part, 1, LONG) < 0) address = addressIn(text.slice(targets[passed], Math.min(end, targets[passed] + LONG)));
			// (Nobody writes a tag like that by hand, but a drawing has them. What is not known of the rest of it is said to be so.)
			let unread = false;
			if (!address && m[0] === "<" && to > at + FAR && sources.some((i) => i > at + FAR - 100 && i < to)) {
				const whole = parseTag(text.slice(at, to).replace("</", "<"));
				// (Closing tags lose their stroke above.)
				const ends = at + whole.length + 1;
				unread = !whole.ended && sources.some((i) => i > at + FAR - 100 && (whole.cut || i < ends));
				if (whole.ended && whole.length > FAR) address = addressOf(text.slice(at, ends), remote);
			}
			if (!found(at, address, unread)) return text;
		}
		// (Where only the addresses are wanted, a picture in a tag that would go as a whole is one of them.)
		if (!change || found) {
			starts.lastIndex = at + 1;
			continue;
		}
		out += text.slice(done, at);
		done = at + change.length;
		// "!" and then a link would be an image again.
		if (out.endsWith("!") && (change.by || text.slice(done)).startsWith("[")) out += " ";
		out += change.by;
		starts.lastIndex = done;
		if (stepwise && m[0] === "<" && TAKES_ALL.test(part)) break;
	}
	return out + text.slice(done);
}

/**
 * A reply as it can be given to Obsidian to draw: it loads nothing from the network, and no plugin
 * runs what is in it. For drawing only: what is copied or put in a note goes through safeMarkdown
 * alone, so its code blocks keep the language they were written in.
 */
export function forDrawing(text: string): string {
	// A browser leaves out a character with the number 0.
	let now = text.replace(/\0/g, "").replace(/^\ufeff+/, "");
	for (let i = 0; i < 4; i++) {
		const next = codeAsText(defused(now, true));
		if (next === now) break;
		now = next;
	}
	return commandsAsText(now);
}

/** The first address in `text` that is not certainly one of this computer, or "". */
export function addressIn(text: string): string {
	for (const m of decoded(text).matchAll(/(?:\b(?:https?|ftp|wss?|file):|[\\/]{2})[^\s"'<>()[\]{}]+/gi)) if (!isLocal(m[0])) return m[0];
	return "";
}

/** The address from which the picture, tag or formula that starts `part` would load something, or "". */
function addressOf(part: string, remote: Map<string, string>): string {
	const far = (address: string | undefined) => (address && !isLocal(address) ? decoded(address.replace(/^<([^>\n]*)>$/, "$1")).trim() : "");
	if (part.startsWith("![")) {
		const end = closing(part, 1, LONG);
		if (end < 0) return addressIn(part.slice(0, LONG));
		const [alt, rest] = [part.slice(2, end), part.slice(end + 1, end + 3 + LONG)];
		const given = /^\([\s>]*(<[^<>\n]*>|(?:[^\s()\\]|\\.|\([^\s()]*\))*)/.exec(rest)?.[1];
		const name = /^\[([^\]]*)\]/.exec(rest)?.[1] || alt;
		// With a link in its words, "![a [b](c)](https://…)", the address is somewhere behind.
		return far(given) || far(remote.get(sameLabel(name))) || far(remote.get(sameLabel(alt))) || addressIn(part.slice(0, end + 1));
	}
	if (part.startsWith("<")) {
		const t = parseTag(part.replace("</", "<"));
		if (t.name === "style") return addressIn(part.slice(t.length, t.length + LONG).split(/<\/style/i)[0]);
		// After these, and after a tag that never ends, tags are words, until something closes them that can stand in a title.
		if (!t.ended || /^<[!?]/.test(part) || SWALLOWS.has(t.name)) return /(?:src|srcset|href|data|poster|background|style)[\s"'>]*=/i.test(decoded(part)) ? addressIn(part) : "";
		for (const { name, value } of t.attributes) {
			if (!value || (name === "href" && (t.name === "a" || t.name === "area"))) continue;
			if (name === "srcset") return far(decoded(value).split(/[\s,]+/).find((u) => !isLocal(u))) || "";
			if (/^(?:src|poster|data|background|href|xlink:href)$/.test(name) && far(value)) return far(value);
			if ((name === "style" || name === "data-callout-icon") && addressIn(value)) return addressIn(value);
		}
		return "";
	}
	return addressIn(part.slice(0, LONG).split("$")[0]);
}

/** So many places are looked at in a note. A model that got stuck writes the same mark thousands of times. */
const PLACES = 300;

/**
 * The addresses from which a note with this text would load something when it is opened, and where: of pictures, frames, sound,
 * styles. For a note nothing is taken out (see note-risks.ts), so it is read as it stands, once. When there are more places than
 * anyone looks at, or a tag is longer than that, the last one has the address "".
 */
export function whatLoads(text: string): { at: number; address: string }[] {
	if (!/!\[|<[a-z/!?]/i.test(text) && !RAW_COMMANDS.test(text)) return [];
	const out: { at: number; address: string }[] = [];
	let places = 0;
	defuseOnce(text.replace(/^\ufeff/, " ").replace(/\r(?!\n)/g, "\n"), false, false, (at, address, unread) => {
		const last = ++places > PLACES || unread;
		if (address || last) out.push({ at, address: last ? "" : address });
		return !last;
	});
	return out;
}

/** `text` without anything that would load something from the network when it is drawn. */
export const safeMarkdown = (text: string): string => defused(text, false);

function defused(text: string, drawn: boolean): string {
	if (!/!\[|<[a-z/!?]/i.test(text) && !RAW_COMMANDS.test(text)) return text;
	// Obsidian does not see the mark some files begin with, and not every reader ends a line at a "\r" alone.
	let now = text.replace(/^\ufeff+/, "").replace(/\r(?!\n)/g, "\n");
	// What is taken out can change how the rest is read, so it is read again until nothing is left to do. Control characters go as well: whether one can stand in an address differs.
	for (let i = 0; i < 10; i++) {
		const next = defuseOnce(now, drawn, i < 4).replace(/[^\P{Cc}\s]/gu, "");
		if (next === now) return now;
		now = next;
	}
	return now.replace(/!+(?=\[)/g, "").replace(/<(?=[a-z/!?])/gi, "< ").replace(RAW_STARTS, "\\ ");
}

/* ----------------------------------------------------------- code that would be run --- */

/** Languages a code block is only coloured for. A plugin can draw or run the blocks of any other (`dataviewjs`, `plantuml`, …). */
export const PLAIN_LANGUAGES = new Set(
	(
		"text txt plain plaintext none output log console terminal shell-session " +
		"js javascript jsx mjs cjs ts typescript tsx json json5 jsonc jsonl ndjson html htm xhtml xml svg css scss sass less vue svelte astro graphql http uri " +
		"python py python3 pycon ipython r julia matlab octave c h cpp c++ cc hpp objectivec objc cs csharp c# fsharp f# vb vbnet java kotlin kt scala groovy clojure clj go golang rust rs swift dart zig nim d ada pascal delphi fortran cobol " +
		"ruby rb php perl pl lua haskell hs elm ocaml ml erlang elixir ex lisp elisp scheme racket prolog coq lean lean4 agda " +
		"bash sh zsh fish shell powershell ps1 pwsh bat batch cmd awk sed tcl vim " +
		"sql mysql pgsql postgresql sqlite plsql tsql mongodb cypher sparql redis " +
		"yaml yml toml ini cfg conf properties env dotenv editorconfig gitignore diff patch git docker dockerfile makefile make cmake gradle nginx apache systemd hcl terraform nix protobuf proto " +
		"md markdown mdx rst asciidoc latex tex bibtex bib typst regex csv tsv excel excel-formula " +
		"asm nasm armasm wasm llvm verilog systemverilog vhdl glsl hlsl wgsl cuda opencl solidity gdscript arduino processing scad openscad gcode qasm ebnf bnf abnf pseudocode pseudo"
	).split(" "),
);

/** Whether what follows the marks of a code block names a language that is only coloured. */
export function isPlainLanguage(info: string): boolean {
	const name = /^([\w+#-]+)(?=$|[ \t]|[{:,(=[][^&\\\f\v]*$)/.exec(info);
	return !!name && PLAIN_LANGUAGES.has(name[1].toLowerCase());
}

/**
 * Whether a drawing may be drawn: it has no address, no picture, no style or HTML that could hold
 * one, and nothing written in a way (escapes, numbered characters, "%2F") that hides such a thing.
 */
export function isQuietDrawing(drawing: string): boolean {
	// Mermaid takes "%%{…}%%" out before it reads the rest, so "i%%{wrap}%%mg" is "img". On a line of its own it hides nothing.
	if (/[^\s>][^\S\n]*%%\{/.test(drawing)) return false;
	// "\n" is a new line in the words of a drawing, and "<<interface>>" the kind of a class.
	const text = drawing.replace(/\\n/g, " ").replace(/<<\s*(\w+)[\w -]*>>/g, (whole, name: string) => ([MEDIA, REMOVED, SWALLOWS].some((s) => s.has(name.toLowerCase())) ? whole : " "));
	if (addsToPeople(drawing)) return false;
	// A tab is no part of an address.
	return [text, text.replace(/[\t\u200b-\u200f\u2060\ufeff]/g, "")].every(isQuietText);
}

/**
 * Whether a sequence diagram can give someone in it a picture or links: `properties Ada: {"icon": "…"}`, or
 * `details Ada: box`, which takes them from another part of the page. Mermaid itself, which Obsidian had up to 1.12,
 * loads the picture when it draws. Such a line need not begin with that word ("end" can stand before it), and
 * can go on in the next one after a space; what follows a colon is only said.
 */
function addsToPeople(drawing: string): boolean {
	const adds = /(?:properties|details|links?)\b/i;
	if (!/sequenceDiagram/i.test(drawing) || !adds.test(drawing)) return false;
	// "accDescr { … }" can have a colon in it, and the word right behind it.
	if (/accDescr\s*\{/i.test(drawing)) return true;
	return drawing.split(/[\r\n;]/).some((part) => {
		// A setting, "%%{init: {}}%%", is taken out before the rest is read, with the colon in it.
		const setting = /%%\{|\}\s*%%/.test(part);
		const colon = setting ? -1 : part.indexOf(":");
		return adds.test(colon < 0 ? part : part.slice(0, colon)) && (setting || colon >= 0 || /\s$/.test(part));
	});
}

function isQuietText(drawing: string): boolean {
	// "fill:#333;" is a colour, and "#333;" elsewhere a character by its number.
	const body = drawing.replace(/^([^\S\r\n]*(?:style|classDef|linkStyle)\s)(.*)$/gm, (_, start: string, rest: string) => start + rest.replace(/:\s*#[0-9a-f]{3,8}(?=\s*(?:[,;]|$))/gi, ":"));
	return (
		// The "App:" of "User->>App: opens" is someone's name, and no address.
		!/\\|\/\/|\b(?:https?|ftp|wss?|javascript|blob):\S|\b(?:app|file):\S*\/|(?:^|[\n;])[^\S\n]*(?:click|links?|callback)\b[^\n]*\b(?:https?|ftp|wss?|javascript|blob|app|file|data):|\bhref\b|\bdata:(?:[\w.+-]+\/|[,;])|url\s*\(|\bimg\b|image-set|\bsrc\s*[=:]|@import|themeCSS|!\[|\ufb02\u00b0|\u00b6\u00df|&(?:amp;)*#|(?:^|[^%])%[0-9a-f]{2}|#(?!quot;|amp;|nbsp;)\w+;/i.test(body) &&
		!/&(?!amp;|quot;|nbsp;|lt;|gt;)\w+;/i.test(body) &&
		!/(?:<|&lt;|#lt;)(?!\/?(?:br|b|i|u|em|strong|sub|sup|code|small)\s*\/?>)[a-z/!?]/i.test(body)
	);
}

/** The "<" of a command that Templater runs, "<%+ … %>" or "<%*+ … %>", wherever it stands on a page, in code as well. */
export const COMMAND = /<(?=%[-_]?\s*[*~]?\s*\+)/g;

/** What can become one on the page: "&lt;" is "<" there, "\%" is "%", and a comment and a tag that closes nothing are gone. "<%= x %>" cannot. */
const PERHAPS_COMMAND = /(?:<|&lt;?|&#(?:0*60|x0*3c);?)(?=\\?(?:%|&percnt;|&#(?:0*37|x0*25);?)(?![-_]?[*~]?\s*[=#@a-z0-9"'(/.])|<[a-z/!?])/gi;

/** Where in a text a command starts that Templater would find on the page, written in either way. */
export function commandsOnThePage(text: string, code: Code): number[] {
	const perhaps = Array.from(text.matchAll(PERHAPS_COMMAND), (m) => m.index).filter((at) => code.kind(at) !== "code");
	return Array.from(new Set([...Array.from(text.matchAll(COMMAND), (m) => m.index), ...perhaps])).sort((a, b) => a - b);
}

/** A character without width parts the "<" of such a command from its "%". */
export function commandsAsText(text: string): string {
	if (!/%|&percnt;|&#(?:0*37|x0*25)/i.test(text)) return text;
	const code = new Code(text);
	return text.replace(COMMAND, "<\u200b").replace(PERHAPS_COMMAND, (less, at: number) => (code.kind(at) === "code" ? less : `${less}\u200b`));
}

/**
 * `text` with its code shown as code. Plugins draw or run the code blocks written in their language
 * wherever Obsidian renders text, a reply included: `dataviewjs` runs JavaScript, `plantuml` sends
 * the block to a server. So does Dataview with code that starts with "=" or "$=". They look
 * at the page, so code written as HTML counts as well. Here too, what is in doubt is made harmless.
 */
export function codeAsText(text: string): string {
	// (Indented code is asked for in two steps: in one, a long run of spaces was looked through from each of them.)
	if (!/```|~~~|`[\s>]*\$?=|<\/?code/i.test(text) && !(/ {4}|\t/.test(text) && /[\s>]\$?=/.test(text))) return text;
	let now = text;
	for (let i = 0; i < 4; i++) {
		const next = codeAsTextOnce(now);
		if (next === now) break;
		now = next;
	}
	return now;
}

/** The marks of the quotes, items, callouts and footnotes a line begins with, and the space after them: code can be indented behind each. */
const BOXES = /^(?:[\s>]|[-*+](?=\s)|\d{1,9}[.)](?=\s)|\[!?[^\]\n]*\][-+:]?)*/;

/** The places where a code block with a language can begin: the line, and what stands behind its marks. */
export function namedBlocks(code: Code): { line: number; at: number; info: string }[] {
	return code.lines.flatMap((l, n) => {
		if (code.inBlock(n, true)) return [];
		const out: { line: number; at: number; info: string }[] = [];
		// Wherever they stand in the line: after a task's box or the end of a comment they open a block as well.
		// (Of backticks only the last in a line: after others, those are code within the line.)
		const lastTick = l.text.lastIndexOf("`");
		for (const m of l.text.matchAll(/`{3,}|~{3,}/g)) {
			const end = m.index + m[0].length;
			if (m[0][0] === "`" && end - 1 !== lastTick) continue;
			const info = l.text.slice(end).trimStart();
			if (!info || /^[`~]/.test(info)) continue;
			// "Put three backticks (```) before the code" opens nothing, nor does "| ``` | a code block |".
			if (!code.mayOpen(n) && !l.text.includes("%%") && /\S/.test(l.text.slice(BOXES.exec(l.text)![0].length, m.index))) continue;
			out.push({ line: n, at: l.start + l.text.length - info.length, info });
		}
		return out;
	});
}

function codeAsTextOnce(text: string): string {
	const code = new Code(text);
	const changes: (Change & { at: number })[] = [];
	/** Where a "=" would be the first of a code block. A character without width keeps it from that. */
	const equals = new Set(code.wordsOfBlocks().filter((at) => /^\$?=/.test(text.slice(at, at + 2))));
	// The same once more from the look of the lines, whatever the reader makes of them.
	/** The next line with words in it can be the first of a code block: after a fence, or because it is indented. */
	let first = false;
	/** In how many quotes the line before was indented; -1: it was not. */
	let indented = -1;
	code.lines.forEach((l, n) => {
		if (/^[\s>]*$/.test(l.text)) return;
		const deep = !code.inBlock(n) && /^[\s>]*(?: {4}|\t)/.test(l.text);
		const boxes = BOXES.exec(l.text)![0];
		if (!code.inBlock(n) && /(?: {4}|\t)\s*$/.test(boxes) && /[^\s>]/.test(boxes) && /^\$?=/.test(l.text.slice(boxes.length))) equals.add(l.start + boxes.length);
		const depth = deep ? /^[\s>]*/.exec(l.text)![0].split(">").length : -1;
		if (first || (deep && indented !== depth)) {
			const start = /^[\s>]*(?=\$?=)/.exec(l.text);
			if (start) equals.add(l.start + start[0].length);
		}
		first = /```|~~~/.test(l.text) && !code.inBlock(n, true);
		indented = depth;
	});
	for (const at of equals) changes.push({ at, length: 0, by: "\u200b" });
	for (const { line, at, info } of namedBlocks(code)) {
		if (isPlainLanguage(info) || (/^mermaid(?=$|[ \t])/.test(info) && !info.includes("&") && isQuietDrawing(code.blockText(line)))) continue;
		changes.push({ at, length: 0, by: "text " });
	}
	for (const [s, e] of code.allInline()) {
		// (In a quote the ">" of the next line is no part of it.)
		const inner = withoutAtEnd(text.slice(s, e).replace(/^`+/, ""), "`").replace(/^\s*\n[\s>]*/, "");
		if (!/^\s*\$?=/.test(inner)) continue;
		const plain = Array.from(inner.trim().replace(/\s+/g, " "), (c) => (/[\p{L}\p{N} ]/u.test(c) ? c : `&#${c.codePointAt(0)};`)).join("");
		changes.push({ at: s, length: e - s, by: `<samp>${plain}</samp>` });
	}
	// Where the inline code cannot be told, a character without width keeps the "=" from being the first.
	// (Not behind the marks that end a code block: they would not end it any more.)
	for (const m of text.matchAll(/`(?=\s*(?:\n[\s>]*)?\$?=)/g))
		if (code.kind(m.index + 1) === "doubt" || (code.inNotedComment(m.index) && !code.inBlock(code.lineAt(m.index)))) changes.push({ at: m.index + 1, length: 0, by: "\u200b" });
	for (const m of text.matchAll(/<(\/?)code(?=[\s/>])/gi)) if (code.kind(m.index) !== "code") changes.push({ at: m.index, length: m[0].length, by: `<${m[1]}samp` });
	let out = "";
	let done = 0;
	for (const c of changes.sort((a, b) => a.at - b.at)) {
		if (c.at < done) continue;
		out += text.slice(done, c.at) + c.by;
		done = c.at + c.length;
	}
	return out + text.slice(done);
}
