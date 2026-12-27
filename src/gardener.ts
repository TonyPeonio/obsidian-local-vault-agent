import { breather } from "./breathe";
import { allChecksOn, checkedList, checkedNoteList, notCheckedLine, type GardenCheck } from "./garden-checks";
import { copyKey, mentionKey, repointKey, type Finding } from "./garden-memory";
import type { GardenScope } from "./garden-scope";
import { Code } from "./code-in-markdown";
import { cosine } from "./index";
import { extractSection } from "./tools";
import { CodeFences, linkedPath, localDate, propertiesLength, replaceBetween } from "./note-lines";
import type { NoteInfo, VaultAccess } from "./types";

/**
 * The vault gardener: a deterministic pass over the whole vault that finds the things a
 * person never gets round to — broken links, orphan notes, names of notes mentioned without
 * a link, stub notes, daily-note inboxes that filled up, duplicate notes — and reports them in
 * the chat with a button per section. The report itself writes nothing to the vault: a checklist
 * note would put dozens of open tasks into every task query over the vault.
 *
 * What can be fixed mechanically is fixed mechanically (`planLinkRepairs`, `planMentionLinks`,
 * `planCopyRemoval`): the plugin works out the exact edits and shows each as a diff, with no
 * model involved, so repointing forty links takes a second instead of ten minutes of a local
 * model reading notes it does not need to read. The model is only asked where judgment is
 * needed: which of two similar notes to merge. Where an orphan belongs is worked out from the
 * vault too (orphan-homes.ts): a small local model given fifteen titles searched for each, read
 * every note and ran out of room before it proposed anything.
 */

export interface GardenOptions {
	/** Folder of daily notes ("" for none known); daily notes are exempt from orphan/stub checks. */
	dailyFolder?: string;
	/** Heading of the inbox section inside daily notes. */
	inboxHeading?: string;
	/** Paths to leave out entirely (templates, the conventions note). */
	exclude?: (path: string) => boolean;
	/** Unit vectors per note from the semantic index, for near-duplicate detection. */
	noteVectors?: Map<string, Float32Array>;
	now?: Date;
	/** Cosine similarity at or above which two notes are compared line by line as possible duplicates. */
	duplicateThreshold?: number;
	/**
	 * Leave the lists at their full length; the caller cuts them with `capReport`. For what
	 * garden-memory leaves out first: a finding the user turned down must not take a place in the
	 * list from one they have not seen.
	 */
	uncapped?: boolean;
}

export interface BrokenLink {
	path: string;
	target: string;
	/** The one existing note or file with the name the link asks for: the link's target was moved. */
	suggestion?: string;
	/** The suggestion comes from a folder rename learned from the user's earlier fixes (garden-memory). */
	learned?: boolean;
}

export interface DuplicatePair {
	/** The note to keep (for identical copies: the one with more links to it). */
	a: string;
	b: string;
	/** Share of `b`'s lines that `a` also has, 0–1; 1 for identical copies. */
	score: number;
	/** One is a copy of the other and can go (`isCopy`): the names are alike, the text is the same once blank lines are set aside, the links lead to the same notes, and it has no property the other lacks. */
	identical: boolean;
}

export interface GardenReport {
	generated: string;
	notes: number;
	broken: BrokenLink[];
	orphans: string[];
	mentions: { path: string; target: string; count: number }[];
	stubs: { path: string; chars: number }[];
	inboxes: { path: string; lines: number }[];
	duplicates: DuplicatePair[];
}

const CAP = { broken: 60, orphans: 40, mentions: 50, stubs: 30, inboxes: 40, duplicates: 20 };

/** The checklist note earlier versions wrote. Never written any more; left out of the analysis and offered for deletion while it exists. */
export const LEGACY_SUGGESTIONS_NOTE = "Vault Suggestions.md";

/** Findings shown per section in the chat; a button acts on the ones shown, so nothing is changed that was not listed. */
export const CHAT_CAP = 15;

/** Up to this many notes, near-duplicate detection compares every pair; above it, only notes that share a line. */
export const EXHAUSTIVE_PAIRS = 1500;

/** More notes than this with one text and different names are notes made from a template. */
const MOST_OF_ONE_TEXT = 50;

/** Two notes the index calls similar are reported only when they share at least this share of their lines. */
const MIN_LINE_OVERLAP = 0.5;

export function basenameOf(path: string): string {
	return (path.split("/").pop() ?? path).replace(/\.md$/i, "");
}

const noMd = (path: string) => path.replace(/\.md$/i, "");

/** How a link names a note: without its ending, but "Smith.pdf.md" with it, because [[Smith.pdf]] leads to the PDF. */
export function linkPath(path: string): string {
	const short = noMd(path);
	return /\.(?:pdf|canvas|base|png|jpe?g|gif|svg|webp|bmp|avif|mp3|wav|m4a|ogg|3gp|flac|mp4|webm|ogv|mov|mkv)$/i.test(short) ? path : short;
}

/**
 * A note whose path holds one of # ^ [ ] | cannot be the target of a wikilink: Obsidian reads
 * [[C# Notes]] as the note "C" with a heading. Nothing here writes a link to such a note: it would lead
 * to another one, or nowhere.
 */
export const unlinkable = (path: string): boolean => /[#^[\]|]/.test(noMd(path));
export const UNLINKABLE_WHY = "its name contains a character a link cannot carry (# ^ [ ] |)";

/** In small letters, every letter in its place: "İ" alone becomes two characters otherwise, and all after it is found one off. */
export const small = (text: string) => text.replace(/İ/g, "i").toLowerCase();

export function stripFrontmatter(content: string): string {
	return content.slice(propertiesLength(content));
}

/**
 * `content` with everything that is not running prose blanked out by spaces of the same length
 * (frontmatter, code, links, URLs, tags, headings, table rows, comments), so an offset found in the
 * result is the offset in the note. A name is only ever linked where this leaves it standing.
 */
export function maskProse(content: string): string {
	const blank = (s: string) => s.replace(/[^\n]/g, " ");
	const properties = propertiesLength(content);
	const fences = new CodeFences();
	const body = content.slice(properties).split("\n");
	const outsideBlocks = blank(content.slice(0, properties)) + body.map((l) => (fences.take(l) ? blank(l) : l)).join("\n");
	return replaceBetween(outsideBlocks.replace(/```[\s\S]*?```/g, blank), "<!--", "-->", blank)
		.replace(/%%[\s\S]*?%%/g, blank)
		.replace(/\$\$[\s\S]*?\$\$/g, blank)
		.replace(/`[^`\n]*`/g, blank)
		.replace(/!?\[\[[^\]\n]{0,1000}\]\]/g, blank)
		.replace(/!?\[[^\]\n]{0,1000}\]\([^)\n]*\)/g, blank)
		// "[words][1]", "[^note]", "[1]: https://…": a link inside such brackets breaks them.
		.replace(/^ {0,3}\[[^\]\n]+\]:.*$/gm, blank)
		.replace(/\[[^[\]\n]*\]/g, blank)
		.replace(/<\/?[a-z][^<>\n]*>/gi, blank)
		.replace(/\$(?![\s$])[^$\n]*?[^\s$\\]\$(?!\d)/g, blank)
		.replace(/\b[a-z][a-z0-9+.-]{0,30}:\/\/\S+/gi, blank)
		// A tag: #LitTriage or #reading/LitTriage is not the note's name written in a sentence, and
		// turning it into a link would take the tag away. (A heading has a space after its #.)
		// The body is what Obsidian takes into a tag: letters, digits, combining marks (a name typed
		// in decomposed form), emoji with their joiners and variation selectors, _ / and -.
		.replace(/(^|[^\p{L}\p{N}_/#])#(?:[\p{L}\p{N}\p{M}\p{Extended_Pictographic}_/-]|‍|️)+/gu, blank)
		.replace(/^#{1,6}\s.*$/gm, blank)
		.replace(/^[^\S\r\n]*\|.*$/gm, blank)
		// A table whose rows begin without a bar: the row above the dashes, and all below it to the next empty line.
		.replace(/^(?=[^\n]*\|)[^\n]*\n[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)+\|?[ \t]*\r?(?:\n(?=[^\n]*\S)[^\n]*)*/gm, blank);
}

/** The running text of a note, for finding the names of other notes in it. */
export class Prose {
	private masked: string;
	private lower: string;
	private code: Code | null = null;

	constructor(private text: string) {
		this.masked = maskProse(text);
		this.lower = small(this.masked);
	}

	get empty(): boolean {
		return !this.masked.trim();
	}

	/** The words of it, in small letters. */
	words(): Set<string> {
		return new Set(this.lower.match(/[\p{L}\p{N}_]+/gu) ?? []);
	}

	/**
	 * Every place where the name `m` stands, and takes it out there: "Chess Robot" is not named by "Chess
	 * Robot Arm" when that is a note too, so the longer names are to be taken first.
	 */
	take(m: { name: string; exact: boolean }): number[] {
		const [hay, needle] = m.exact ? [this.masked, m.name] : [this.lower, small(m.name)];
		const at: number[] = [];
		for (let i = indexOfWord(hay, needle); i >= 0; i = indexOfWord(hay, needle, i + needle.length)) at.push(i);
		if (at.length === 0) return at;
		const out = (s: string) => {
			let next = "";
			let from = 0;
			for (const i of at) {
				next += s.slice(from, i) + " ".repeat(needle.length);
				from = i + needle.length;
			}
			return next + s.slice(from);
		};
		this.masked = out(this.masked);
		this.lower = out(this.lower);
		// What the mask above does not know as code: an indented block, one that is never closed, ``two backticks``.
		const code = (this.code ??= new Code(this.text));
		return at.filter((i) => code.kind(i) === "text");
	}
}

type Name = { name: string; exact: boolean };

/** The names of the notes at `paths` that hold the name `m` within a longer one, the longest first. */
export function longerNames(paths: Iterable<string>, m: Name): Name[] {
	const short = small(m.name);
	const out = new Map<string, Name>();
	for (const path of paths) {
		const base = basenameOf(path);
		if (base.length <= m.name.length || !small(base).includes(short)) continue;
		const name = mentionName(base);
		if (name) out.set(name.name, name);
	}
	return Array.from(out.values()).sort((a, b) => b.name.length - a.name.length);
}

function isWordChar(ch: string): boolean {
	return /[\p{L}\p{N}_]/u.test(ch);
}

/** Offset of the first whole-word occurrence of `needle` in `hay` at or after `from`, or -1. */
function indexOfWord(hay: string, needle: string, from = 0): number {
	// (An empty one is everywhere: whoever looks for the next would never come to an end.)
	if (!needle) return -1;
	for (;;) {
		const at = hay.indexOf(needle, from);
		if (at < 0) return -1;
		const before = at === 0 ? "" : hay[at - 1];
		const after = at + needle.length >= hay.length ? "" : hay[at + needle.length];
		if ((!before || !isWordChar(before)) && (!after || !isWordChar(after))) return at;
		from = at + needle.length;
	}
}

/** Whole-word occurrences of `needle` in `hay` (the caller lower-cases both for a case-insensitive count). */
export function countWordOccurrences(hay: string, needle: string): number {
	let count = 0;
	let from = 0;
	for (;;) {
		const at = indexOfWord(hay, needle, from);
		if (at < 0) return count;
		count++;
		from = at + needle.length;
	}
}

/**
 * Whether a note's name is distinctive enough to look for in other notes' prose, and how. Several
 * words are ("Chess Robot"); a single word only when it could not be an ordinary one (GenKIC,
 * HighFold2): a note called Classes or Properties is "mentioned" by every note that uses the word.
 * A name with a capital in it is matched as written, because that is how a name is written when it
 * is meant: "Machine Learning" the course, not every "machine learning" in a lecture.
 */
export function mentionName(basename: string): { name: string; exact: boolean } | null {
	const name = basename.trim();
	if (name.length < 6 || /^\d{4}-\d{2}-\d{2}/.test(name)) return null;
	const exact = /\p{Lu}/u.test(name);
	if (/[\s_-]/.test(name)) return { name, exact };
	// One word: only with a digit or a capital inside it (not one written all in capitals).
	const distinctive = /\d/.test(name) || (/\p{Lu}/u.test(name.slice(1)) && /\p{Ll}/u.test(name));
	return distinctive ? { name, exact: true } : null;
}

/** Where `m` is named in the prose of `content`: `longer` are the names it is only a part of (`longerNames`). */
export function mentionsIn(content: string, m: Name, longer: Name[] = []): number[] {
	const prose = new Prose(content);
	for (const l of longer) prose.take(l);
	return prose.take(m);
}

/** Offset and text of the first mention of `m` in `content`'s prose, or null. */
export function findMention(content: string, m: Name, longer: Name[] = []): { at: number; text: string } | null {
	const at = mentionsIn(content, m, longer)[0];
	return at === undefined ? null : { at, text: content.slice(at, at + m.name.length) };
}

/** Links reduced to the name they end in, "[words](folder/note.md)" too. */
const withoutFolders = (text: string) => text.replace(/\[\[([^\]|#\n]{0,500}\/)?([^\]|#\n]{1,500})((?:[|#][^\]\n]{0,500})?)\]\]/g, "[[$2$3]]").replace(/(\]\(<?)[^()<>\n:#]*\//g, "$1");

/** The note's text for comparing two notes: no frontmatter, no blank lines, links reduced to the name they end in. */
function comparable(content: string): string {
	return withoutFolders(stripFrontmatter(content))
		.split(/\r?\n/)
		.map((l) => l.trim())
		.filter(Boolean)
		.join("\n");
}

/** The properties of a note as it is written: under each name the lines of its value, the items of a list one by one. */
function properties(content: string): Map<string, Set<string>> {
	const out = new Map<string, Set<string>>();
	let values = new Set<string>();
	out.set("", values);
	for (const line of content.slice(0, propertiesLength(content)).split(/\r?\n/).filter((l) => !/^---[ \t]*$/.test(l))) {
		const key = /^([^\s#:-][^:]*):(?:\s+(.*))?$/.exec(line);
		if (key) out.set(key[1].trim(), (values = new Set()));
		const value = (key ? (key[2] ?? "") : line.replace(/^\s*-\s+/, "")).trim();
		for (const item of /^\[(?!\[).*\]$/.test(value) ? value.slice(1, -1).split(",") : [value]) {
			const plain = withoutFolders(item.trim().replace(/^(["'])([^]*)\1$/, "$2"));
			if (plain) values.add(plain);
		}
	}
	return out;
}

/** Whether every property of the text `goes` is in the text `stays` too, each with all it holds. */
function propertiesKept(goes: string, stays: string): boolean {
	const there = properties(stays);
	return Array.from(properties(goes)).every(([key, values]) => Array.from(values).every((v) => there.get(key)?.has(v)));
}

/**
 * Whether two notes are called the same, or one as a copy of the other is ("Plan 1", "Plan (conflicted
 * copy)"). Notes made from one template have the same text until they are filled in: two days, "Lecture 1"
 * and "Lecture 2", two people. None of them is a copy, and a link to one must not lead to the other.
 */
export function namesAlike(a: string, b: string): boolean {
	const [short, long] = [a, b].map((p) => small(basenameOf(p)).normalize("NFC")).sort((x, y) => x.length - y.length);
	if (short === long || long === `copy of ${short}`) return true;
	if (!long.startsWith(short)) return false;
	const rest = long.slice(short.length);
	// After a number, "-05" and ".2" belong to it: 2026-01 and 2026-01-05, 1 and 1.2.
	if (/\d$/.test(short) ? /^(?:[\s_]+\(?|\()\d{1,3}\)?$/.test(rest) : /^(?:[\s_.-]+\(?|\()\d{1,3}\)?$/.test(rest)) return true;
	// "Copy" as a word of its own, not in "copyright" or "for the copier".
	return /^[\s_.(-](?:.*[^\p{L}])?(?:cop(?:y|ie|ia)|cópia|kopi[ea]?|conflict\w*)(?!\p{L})/u.test(rest) || /^[\s_.(-]*(?:コピー|のコピー|副本|拷贝|복사본)/.test(rest);
}

/**
 * Whether the note `goes` is a copy of `stays` that can go without a loss, when their texts are
 * `comparable`: its links lead to the same notes, or to notes that are copies of each other as in a
 * folder that was copied, and it has no property the other lacks. Index notes of two projects differ in
 * nothing but where their links lead. `textOnly`: whether that is so of the text below the properties.
 */
async function isCopy(vault: VaultAccess, goes: string, stays: string, notes: Compared, textOnly = false): Promise<boolean> {
	// Each pair of notes that links lead to has to be a copy too, and what that pair links to. The notes of a folder that
	// was copied lead to one another (a year of days to the day before and after), so all that can be reached is looked at
	// in one go, each pair once and never again: `askers` has who led to it, "" for the two notes themselves.
	const askers = new Map<string, string[]>();
	const open: [string, string][] = [];
	let asking = "";
	const ask = (x: string, y: string): boolean => {
		const pair = `${x}\n${y}`;
		const known = notes.pairs.get(pair);
		if (known !== undefined) return known;
		const before = askers.get(pair);
		if (before) before.push(asking);
		else {
			askers.set(pair, [asking]);
			open.push([x, y]);
		}
		return true;
	};
	if (!(await isAlike(vault, goes, stays, notes, textOnly, ask))) return false;
	const none = new Set<string>();
	for (let p = open.pop(); p; p = open.pop()) {
		asking = p.join("\n");
		if (!propertiesKept(await notes.read(p[1]), await notes.read(p[0])) || !(await isAlike(vault, p[0], p[1], notes, false, ask))) none.add(asking);
	}
	// What leads to a pair that is no copy is none either. (The set grows while it is gone through.)
	for (const pair of none) for (const by of askers.get(pair) ?? []) none.add(by);
	for (const pair of askers.keys()) notes.pairs.set(pair, !none.has(pair));
	if (none.has("") && !textOnly) notes.pairs.set(`${goes}\n${stays}`, false);
	return !none.has("");
}

/** Whether that is so of the two notes themselves. `ask`: two different notes with one text that a link leads to, which have to be copies as well; false when it is known that they are not. */
async function isAlike(vault: VaultAccess, goes: string, stays: string, notes: Compared, textOnly: boolean, ask: (x: string, y: string) => boolean): Promise<boolean> {
	const [textGoes, textStays] = [await notes.read(goes), await notes.read(stays)];
	if (!textOnly && !propertiesKept(textGoes, textStays)) return false;
	const links = (text: string) => Array.from(text.matchAll(LINKS), (m) => (m[2] ?? linkedPath(m[4].replace(/^<|>$/g, "").split("#")[0])).trim()).filter((l) => l && !/^[a-z][a-z0-9+.-]*:/i.test(l));
	const same = async (l: string, k: string): Promise<boolean> => {
		if (vault.leadsToHidden(l, goes)) return false;
		const [x, y] = [vault.linkTarget(l, goes), vault.linkTarget(k, stays)];
		if (x === y || x === null) return true;
		if (y === null) return false;
		if (/\.md$/i.test(x) && /\.md$/i.test(y)) {
			return (await notes.text(x)) === (await notes.text(y)) && ask(x, y);
		}
		return basenameOf(x).toLowerCase() === basenameOf(y).toLowerCase() && notes.size(x) !== undefined && notes.size(x) === notes.size(y);
	};
	const [body, otherBody] = [links(stripFrontmatter(textGoes)), links(stripFrontmatter(textStays))];
	if (body.length !== otherBody.length) return false;
	for (let i = 0; i < body.length; i++) if (!(await same(body[i], otherBody[i]))) return false;
	if (textOnly) return true;
	/** Each link of the properties with the name of its property. */
	const front = (text: string) => {
		let key = "";
		return text.slice(0, text.length - stripFrontmatter(text).length).split(/\r?\n/).flatMap((line) => {
			key = /^([^\s#:-][^:]*):(?:\s|$)/.exec(line)?.[1].trim() ?? key;
			return links(line).map((to) => ({ key, to }));
		});
	};
	const others = front(textStays);
	// Only with those of the same name in the same property: Bernd's note may look like Anna's, and "up" is not "related".
	const named = (l: string) => small(basenameOf(l));
	for (const l of front(textGoes)) {
		let found = false;
		for (const k of others) found ||= k.key === l.key && named(k.to) === named(l.to) && (await same(l.to, k.to));
		if (!found) return false;
	}
	return true;
}

/**
 * What comparing notes asks for with every pair, worked out once: every note of a copied folder that links
 * back to its long index asks for the text of that index.
 */
class Compared {
	private texts = new Map<string, string>();
	private sizes: Map<string, number> | null = null;
	/** What is known of pairs of notes that links lead to, "one\nother": whether they are copies. */
	readonly pairs = new Map<string, boolean>();

	constructor(
		private vault: VaultAccess,
		readonly read: (path: string) => Promise<string>,
	) {}

	/** The text of a note as it is `comparable`. */
	async text(path: string): Promise<string> {
		let text = this.texts.get(path);
		if (text === undefined) this.texts.set(path, (text = comparable(await this.read(path))));
		return text;
	}

	/** The size of an attachment, or undefined when there is none. */
	size(path: string): number | undefined {
		return (this.sizes ??= new Map(this.vault.listAttachments().map((f) => [f.path, f.size]))).get(path);
	}
}

/** Distinct lines of substance a note consists of (quoted and callout lines left out: slide text and templates repeat across notes). */
function substantialLines(content: string): Set<string> {
	const out = new Set<string>();
	for (const l of comparable(content).split("\n")) {
		if (l.length >= 20 && !l.startsWith(">")) out.add(l.toLowerCase());
	}
	return out;
}

/** Whether a path is a daily note: inside the daily folder when one is known, otherwise named like a date. */
export function dailyNoteTest(dailyFolder?: string): (path: string) => boolean {
	const daily = (dailyFolder ?? "").replace(/^\/+|\/+$/g, "");
	return (path) => (daily ? path.startsWith(daily + "/") : /^\d{4}-\d{2}-\d{2}$/.test(basenameOf(path)));
}

export async function gardenVault(vault: VaultAccess, opts: GardenOptions = {}): Promise<GardenReport> {
	const isDaily = dailyNoteTest(opts.dailyFolder);
	const breathe = breather();
	const notes: NoteInfo[] = [];
	const texts = new Map<string, string>();
	for (const n of vault.listNotes()) {
		await breathe();
		if ((opts.exclude?.(n.path) ?? false) || n.path === LEGACY_SUGGESTIONS_NOTE) continue;
		try {
			texts.set(n.path, await vault.read(n.path));
			notes.push(n);
		} catch {
			// Deleted or locked meanwhile: the others can still be checked.
		}
	}
	const paths = new Set(notes.map((n) => n.path));

	const report: GardenReport = {
		generated: localDate(opts.now ?? new Date()),
		notes: notes.length,
		broken: [],
		orphans: [],
		mentions: [],
		stubs: [],
		inboxes: [],
		duplicates: [],
	};

	// Every file name in the vault, to tell a link whose target moved from one whose target is gone.
	const byName = new Map<string, string[]>();
	const addName = (name: string, path: string) => byName.set(name, [...(byName.get(name) ?? []), path]);
	for (const n of vault.listNotes()) addName(n.basename.toLowerCase(), n.path);
	for (const f of vault.listAttachments()) addName(`${f.basename}.${f.extension}`.toLowerCase(), f.path);

	// Broken links and orphans from the metadata.
	const linked = new Map<string, Set<string>>();
	for (const n of notes) {
		await breathe();
		const meta = vault.getMetadata(n.path);
		const seen = new Set<string>();
		const resolvedLinks = new Set<string>();
		linked.set(n.path, resolvedLinks);
		for (const raw of meta.links) {
			const target = raw.split("#")[0].split("|")[0].trim();
			if (!target || seen.has(target)) continue;
			seen.add(target);
			// As Obsidian has it: [[Old/Note]] is broken once the note lives in New/, even though a note of that name still exists.
			const resolved = vault.linkTarget(target, n.path);
			if (resolved) {
				resolvedLinks.add(resolved);
				continue;
			}
			// It works, and where it leads is not to be talked about.
			if (vault.leadsToHidden(target, n.path)) continue;
			const candidates = byName.get(noMd(target.split("/").pop() ?? target).toLowerCase()) ?? byName.get((target.split("/").pop() ?? target).toLowerCase()) ?? [];
			report.broken.push(candidates.length === 1 && !unlinkable(candidates[0]) ? { path: n.path, target, suggestion: candidates[0] } : { path: n.path, target });
		}
		// (Of a note that was deleted since it was read no links are known; that does not make it an orphan.)
		if (!isDaily(n.path) && meta.links.every((l) => l.startsWith("#")) && meta.backlinks.filter((b) => paths.has(b)).length === 0 && vault.fileAt(n.path) !== null) report.orphans.push(n.path);
	}
	// The ones that can be repaired first, so they are the ones shown.
	report.broken.sort((x, y) => Number(!x.suggestion) - Number(!y.suggestion));

	// Unlinked mentions: another note's name written out in prose without a wikilink. Not counted:
	// a name two notes share (which one is meant?), a note already linked from this one, and the
	// note a folder is named after (every lecture in Machine Learning/ says "machine learning").
	const nameCount = new Map<string, number>();
	for (const n of notes) nameCount.set(n.basename.toLowerCase(), (nameCount.get(n.basename.toLowerCase()) ?? 0) + 1);
	const names = notes.map((n) => ({ path: n.path, m: mentionName(basenameOf(n.path)) })).filter((x): x is { path: string; m: Name } => x.m !== null);
	// Each name is filed under its rarest word (the one fewest names contain), so a note is only
	// checked against the names whose rarest word it contains: checking every note against every
	// name was hours of work at 50,000 notes, and filing by first word still was when many names
	// start alike ("Lecture 1", "Lecture 2", ...).
	const nameWords = new Map<string, string[]>();
	const wordUse = new Map<string, number>();
	for (const x of names) {
		await breathe();
		const ws = Array.from(new Set(small(x.m.name).match(/[\p{L}\p{N}_]+/gu) ?? []));
		nameWords.set(x.path, ws);
		for (const w of ws) wordUse.set(w, (wordUse.get(w) ?? 0) + 1);
	}
	const namesByWord = new Map<string, typeof names>();
	for (const x of names) {
		await breathe();
		const ws = nameWords.get(x.path) ?? [];
		if (ws.length === 0) continue;
		const key = ws.reduce((best, w) => ((wordUse.get(w) ?? 0) < (wordUse.get(best) ?? 0) ? w : best), ws[0]);
		const list = namesByWord.get(key);
		if (list) list.push(x);
		else namesByWord.set(key, [x]);
	}
	for (const n of notes) {
		await breathe();
		const prose = new Prose(texts.get(n.path) ?? "");
		if (prose.empty) continue;
		const words = prose.words();
		const candidates: typeof names = [];
		for (const w of words) {
			const list = namesByWord.get(w);
			if (!list) continue;
			// Every word of the name has to be in the note before the text is searched for it.
			for (const x of list) if ((nameWords.get(x.path) ?? []).every((nw) => words.has(nw))) candidates.push(x);
		}
		candidates.sort((x, y) => y.m.name.length - x.m.name.length);
		for (const other of candidates) {
			// Taken in any case: what stands there is this name, and not a shorter one within it.
			const count = prose.take(other.m).length;
			if (count === 0 || nameCount.get(other.m.name.toLowerCase()) !== 1) continue;
			if (other.path === n.path || unlinkable(other.path) || linked.get(n.path)?.has(other.path)) continue;
			if (n.path.toLowerCase().startsWith(noMd(other.path).toLowerCase() + "/")) continue;
			// The same for a folder note kept inside its folder (Machine Learning/Machine Learning.md):
			// every note under Machine Learning/ says "machine learning".
			const folder = other.path.includes("/") ? other.path.slice(0, other.path.lastIndexOf("/")) : "";
			if (folder && basenameOf(folder).toLowerCase() === basenameOf(other.path).toLowerCase() && n.path.toLowerCase().startsWith(folder.toLowerCase() + "/")) continue;
			report.mentions.push({ path: n.path, target: other.path, count });
		}
	}
	report.mentions.sort((a, b) => b.count - a.count || a.path.localeCompare(b.path));

	// Stubs: notes with almost no body. A note with a code block or an embed is never one: a note
	// that is a single query (a task list, a dataview table) or one embedded file is complete as it is.
	for (const n of notes) {
		await breathe();
		if (isDaily(n.path)) continue;
		if (/^(```|~~~)|!\[\[|!\[[^\]\n]*\]\(/m.test(texts.get(n.path) ?? "")) continue;
		const body = stripFrontmatter(texts.get(n.path) ?? "")
			.replace(/^#{1,6}\s.*$/gm, " ")
			.replace(/\s+/g, " ")
			.trim();
		if (body.length < 80) report.stubs.push({ path: n.path, chars: body.length });
	}

	// Daily inboxes that filled up.
	const heading = (opts.inboxHeading ?? "Capture").replace(/^#+\s*/, "").trim();
	for (const n of notes) {
		await breathe();
		if (!isDaily(n.path)) continue;
		const section = extractSection(texts.get(n.path) ?? "", heading);
		if (!section) continue;
		// The empty bullets of a template are not content.
		const lines = section.text.split("\n").slice(1).filter((l) => !/^\s*(?:[-*+]|\d+[.)])?(?:\s+\[.\])?\s*$/.test(l)).length;
		if (lines >= 3) report.inboxes.push({ path: n.path, lines });
	}
	report.inboxes.sort((a, b) => b.lines - a.lines || a.path.localeCompare(b.path));

	// Identical copies: the same text in two places (a folder copied, a sync conflict). Needs no index.
	const folderSize = new Map<string, number>();
	for (const n of notes) folderSize.set(n.folder, (folderSize.get(n.folder) ?? 0) + 1);
	const compared = new Compared(vault, async (path) => texts.get(path) ?? (await vault.read(path).catch(() => "")));
	const groups = new Map<string, string[]>();
	for (const n of notes) {
		await breathe();
		const text = await compared.text(n.path);
		if (text.length < 80) continue;
		groups.set(text, [...(groups.get(text) ?? []), n.path]);
	}
	const copies = new Set<string>();
	const sameText: DuplicatePair[] = [];
	for (const group of groups.values()) {
		if (group.length < 2) continue;
		await breathe();
		// Keep the copy the vault points at: most links to it from outside the group, then the
		// fuller folder, then the shorter (un-suffixed) path.
		const rank = (p: string) => vault.getMetadata(p).backlinks.filter((b) => !group.includes(b)).length;
		const folderOf = (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");
		const ordered = group
			.map((p) => ({ p, links: rank(p), folder: folderSize.get(folderOf(p)) ?? 0 }))
			.sort((x, y) => y.links - x.links || y.folder - x.folder || x.p.length - y.p.length || x.p.localeCompare(y.p));
		const kept: string[] = [];
		for (const { p } of ordered) {
			let of: string | undefined;
			for (const k of kept) if (of === undefined && namesAlike(k, p) && (await isCopy(vault, p, k, compared))) of = k;
			if (of === undefined) kept.push(p);
			else {
				report.duplicates.push({ a: of, b: p, score: 1, identical: true });
				copies.add(p);
			}
			// The text of a template: every note made from it has it until it is filled in.
			if (kept.length > MOST_OF_ONE_TEXT) break;
		}
		// The same text under names that have nothing in common, or a copy with a property of its own (a date, a tag):
		// whether one of them can go is for the user to say.
		if (kept.length <= 3)
			for (const p of kept.slice(1)) {
				const alike = namesAlike(kept[0], p);
				if (!alike && (isDaily(p) || isDaily(kept[0]))) continue;
				if (!(await isCopy(vault, p, kept[0], compared, alike))) continue;
				sameText.push({ a: kept[0], b: p, score: 1, identical: false });
				copies.add(p);
			}
	}
	report.duplicates.push(...sameText);

	// Near-duplicates: candidates from the note vectors, kept only when the two notes really share
	// most of their lines. The vectors alone call every lecture built on the same template and slide
	// deck "100% similar"; what the user can act on is text that exists twice.
	if (opts.noteVectors) {
		const threshold = opts.duplicateThreshold ?? 0.9;
		const candidates = notes.filter((n) => !isDaily(n.path) && !copies.has(n.path) && (texts.get(n.path)?.length ?? 0) >= 200 && opts.noteVectors!.has(n.path));
		const lineSets = new Map<string, Set<string>>();
		const linesOf = (p: string) => {
			let s = lineSets.get(p);
			if (!s) lineSets.set(p, (s = substantialLines(texts.get(p) ?? "")));
			return s;
		};
		const similar: DuplicatePair[] = [];
		// Which pairs to compare. A small vault compares every pair. A large one only pairs that share
		// a substantial line that is not everywhere (a line in more than 50 notes is a template):
		// every pair is 1.2 billion vector comparisons at 50,000 notes, and a near-duplicate has to
		// share lines anyway.
		let pairsOf: (i: number) => Iterable<number>;
		if (candidates.length <= EXHAUSTIVE_PAIRS) {
			pairsOf = function* (i) {
				for (let j = i + 1; j < candidates.length; j++) yield j;
			};
		} else {
			const byLine = new Map<string, number[]>();
			for (let i = 0; i < candidates.length; i++) {
				await breathe();
				for (const l of linesOf(candidates[i].path)) {
					const list = byLine.get(l);
					if (list) list.push(i);
					else byLine.set(l, [i]);
				}
			}
			const partners = candidates.map(() => new Set<number>());
			for (const list of byLine.values()) {
				if (list.length < 2 || list.length > 50) continue;
				await breathe();
				for (let a = 0; a < list.length; a++) for (let b = a + 1; b < list.length; b++) partners[list[a]].add(list[b]);
			}
			pairsOf = (i) => partners[i];
		}
		for (let i = 0; i < candidates.length; i++) {
			await breathe();
			for (const j of pairsOf(i)) {
				if (cosine(opts.noteVectors.get(candidates[i].path)!, opts.noteVectors.get(candidates[j].path)!) < threshold) continue;
				const [x, y] = [linesOf(candidates[i].path), linesOf(candidates[j].path)];
				const [small, large] = x.size <= y.size ? [x, y] : [y, x];
				if (small.size < 3) continue;
				let shared = 0;
				for (const l of small) if (large.has(l)) shared++;
				const score = shared / small.size;
				if (score < MIN_LINE_OVERLAP) continue;
				// `a` is the fuller note, `b` the one mostly contained in it.
				const [a, b] = x.size >= y.size ? [candidates[i].path, candidates[j].path] : [candidates[j].path, candidates[i].path];
				similar.push({ a, b, score, identical: false });
			}
		}
		similar.sort((p, q) => q.score - p.score);
		report.duplicates.push(...similar);
	}

	report.orphans.sort();
	report.stubs.sort((a, b) => a.chars - b.chars);
	return opts.uncapped ? report : capReport(report);
}

/** The report with each list cut to the most a report carries. A new object; `r` is left as it is. */
export function capReport(r: GardenReport): GardenReport {
	return {
		...r,
		broken: r.broken.slice(0, CAP.broken),
		orphans: r.orphans.slice(0, CAP.orphans),
		mentions: r.mentions.slice(0, CAP.mentions),
		stubs: r.stubs.slice(0, CAP.stubs),
		inboxes: r.inboxes.slice(0, CAP.inboxes),
		duplicates: r.duplicates.slice(0, CAP.duplicates),
	};
}

export const link = (path: string) => `[[${linkPath(path)}]]`;

export type GardenSection = "broken" | "inboxes" | "mentions" | "duplicates" | "orphans" | "stubs";

function sectionLines(r: GardenReport, section: GardenSection): string[] {
	switch (section) {
		case "broken":
			return r.broken.map((b) => `${link(b.path)} links to \`[[${b.target}]]\`${b.suggestion ? ` — it is now ${link(b.suggestion)}${b.learned ? " (from your earlier fixes)" : ""}` : ""}`);
		case "inboxes":
			return r.inboxes.map((i) => `${link(i.path)} — ${plural(i.lines, "line")}`);
		case "mentions":
			return r.mentions.map((m) => `${link(m.path)} mentions ${link(m.target)} ${m.count === 1 ? "once" : `${m.count} times`} without linking`);
		case "duplicates":
			return r.duplicates.map((d) =>
				d.identical ? `${link(d.b)} is a copy of ${link(d.a)} (identical text)` : `${link(d.b)} shares ${Math.round(d.score * 100)}% of its lines with ${link(d.a)}`,
			);
		case "orphans":
			return r.orphans.map((o) => link(o));
		case "stubs":
			return r.stubs.map((s) => `${link(s.path)} — ${plural(s.chars, "character")}`);
	}
}

const SECTIONS: { id: GardenSection; title: string; about: string }[] = [
	{ id: "broken", title: "Broken links", about: "Links to notes or files that do not exist. Where the target only moved, I can repoint the link; the rest need you (recreate the file, or tell me to remove the link)." },
	{ id: "inboxes", title: "Daily inboxes with content", about: "Capture sections that grew past a line or two." },
	{ id: "mentions", title: "Unlinked mentions", about: "A note's name written in another note that does not link to it." },
	{ id: "duplicates", title: "Duplicates", about: "The same text in two notes." },
	{ id: "orphans", title: "Orphans", about: "Notes with no links in or out." },
	{ id: "stubs", title: "Stubs", about: "Notes with almost no content. Fill them in, merge them or delete them; tell me which." },
];

/** The broken links are two checks; with one of them off the section says which kind it holds. */
const MOVED_ONLY = { title: "Moved links", about: "Links to notes or files that are somewhere else now. I can repoint them." };
const GHOST_ONLY = { title: "Links to notes that do not exist", about: "Links to notes or files that are not in the vault. These need you (recreate the file, or tell me to remove the link)." };

/** The sections in their default order. */
export const GARDEN_SECTIONS: GardenSection[] = SECTIONS.map((s) => s.id);

/**
 * The report as a chat message: a plain bullet list per section (never `- [ ]`, so nothing in it
 * can turn into a task), at most CHAT_CAP findings each.
 *
 * `off` are the checks the user turned off; `r` is then already without their findings
 * (`applyChecks`). A report with nothing left says "clean" about what it did check, and every
 * report names what it did not, so nothing is hidden silently.
 *
 * `scope` is for "Check this note" and "Check this folder" (garden-scope.ts): `r` then holds the
 * findings of that note or folder only, and the first line names it instead of the vault.
 */
export function renderGardenChat(r: GardenReport, opts: { hasIndex?: boolean; order?: GardenSection[]; learned?: string[]; off?: GardenCheck[]; scope?: GardenScope } = {}): string {
	const out: string[] = [];
	const scope = opts.scope;
	const on = allChecksOn();
	for (const c of opts.off ?? []) on[c] = false;
	// One note is not asked about its inbox (garden-scope.ts), so that check is not named as left out for it.
	const off = (opts.off ?? []).filter((c) => !(scope?.kind === "note" && c === "inboxes"));
	const total = r.broken.length + r.orphans.length + r.mentions.length + r.stubs.length + r.inboxes.length + r.duplicates.length;
	const acting = "Nothing has been changed or written. The buttons below act on what is listed here (each change is shown as a diff first), or tell me what to do with any of it.";
	if (scope?.kind === "note" && total === 0) {
		// A clean note is one line: what was looked at, what the memory left out, and what is not checked.
		const head = `**Check of ${link(scope.path)}**`;
		const checkedHere = checkedNoteList(on, { daily: scope.daily, exact: opts.hasIndex === false });
		const line = checkedHere ? `${head} — nothing to suggest: ${checkedHere}.` : `${head} — nothing was checked: every check that applies to one note is turned off.`;
		return [line, ...(opts.learned ?? []), ...(off.length ? [notCheckedLine(off, true)] : [])].join(" ");
	}
	const checked = checkedList(on);
	if (scope?.kind === "note") {
		out.push(`**Check of ${link(scope.path)}** — ${acting}`);
	} else if (scope) {
		const head = `**Check of the folder \`${scope.path || "/"}\`** —`;
		if (total === 0 && !checked) out.push(`${head} nothing was checked: every check is turned off.`);
		else if (total === 0) out.push(`${head} checked ${plural(r.notes, "note")} and found nothing to suggest: no ${checked}. The folder is clean.`);
		else out.push(`${head} checked ${plural(r.notes, "note")}. ${acting}`);
	} else if (total === 0 && !checked) {
		out.push("**Vault suggestions** — nothing was checked: every check is turned off.");
	} else if (total === 0) {
		out.push(`**Vault suggestions** — checked ${plural(r.notes, "note")} and found nothing to suggest: no ${checked}. Your vault is clean.`);
	} else {
		out.push(`**Vault suggestions** — checked ${plural(r.notes, "note")}. ${acting}`);
	}
	// What was learned from how earlier suggestions were handled, said up front so nothing is hidden silently.
	if (opts.learned?.length) out.push("", ...opts.learned.map((l) => `*${l}*`));
	if (off.length) out.push("", `*${notCheckedLine(off, total === 0)}*`);
	const sections = opts.order ? [...SECTIONS].sort((a, b) => opts.order!.indexOf(a.id) - opts.order!.indexOf(b.id)) : SECTIONS;
	for (const s of sections) {
		const lines = sectionLines(r, s.id);
		if (lines.length === 0) continue;
		const head = s.id === "broken" && !on.ghost ? MOVED_ONLY : s.id === "broken" && !on.moved ? GHOST_ONLY : s;
		out.push("", `**${head.title} (${lines.length})** — ${head.about}`, "");
		for (const l of lines.slice(0, CHAT_CAP)) out.push(`- ${l}`);
		if (lines.length > CHAT_CAP) out.push(`- …and ${lines.length - CHAT_CAP} more; ${scope ? "check again" : "run /garden again"} once these are dealt with.`);
	}
	if (opts.hasIndex === false && on.duplicates) {
		out.push("", "Only exact copies are detected without semantic search; turn it on (settings → Search) to also find notes that mostly repeat another.");
	}
	return out.join("\n");
}

export type GardenAction = "repair-links" | "inboxes" | "link-mentions" | "remove-copies" | "review-similar" | "orphans";

export interface GardenFix {
	action: GardenAction;
	/** Button text. */
	label: string;
	/**
	 * What to send to the agent, for the one action that needs judgment (which of two similar notes
	 * to keep). Absent for the mechanical ones, which the plugin plans and applies itself, for the
	 * inboxes, which run "Process my daily notes", and for the orphans, whose homes the plugin
	 * proposes from the vault (orphan-homes.ts).
	 */
	prompt?: string;
}

export const NO_TASKS ="Never add checkboxes, tasks or TODO items to any note, and do not create a note to track this work; report in the chat.";

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The findings of a section that are listed in the chat, which is what its button acts on. */
function shown<T>(all: T[], keep: (x: T) => boolean): T[] {
	return all.slice(0, CHAT_CAP).filter(keep);
}

/** One action per section that has something to act on. Stubs have none: only the user knows what belongs there. */
export function gardenFixes(r: GardenReport): GardenFix[] {
	const fixes: GardenFix[] = [];
	const moved = shown(r.broken, (b) => b.suggestion !== undefined);
	if (moved.length) fixes.push({ action: "repair-links", label: `Repoint ${plural(moved.length, "moved link")}` });
	if (r.inboxes.length) fixes.push({ action: "inboxes", label: "Process daily inboxes" });
	const mentions = shown(r.mentions, () => true);
	if (mentions.length) fixes.push({ action: "link-mentions", label: `Link ${plural(mentions.length, "mention")}` });
	const copies = shown(r.duplicates, (d) => d.identical);
	if (copies.length) fixes.push({ action: "remove-copies", label: `Remove ${plural(copies.length, "identical copy", "identical copies")}` });
	const similar = shown(r.duplicates, (d) => !d.identical);
	if (similar.length) {
		fixes.push({
			action: "review-similar",
			label: "Review similar notes",
			prompt: [
				"These notes mostly repeat another note:",
				...similar.map((d) => `- ${link(d.b)} shares ${Math.round(d.score * 100)}% of its lines with ${link(d.a)}`),
				"",
				"For each pair, read both notes (read_note, each note once) and tell me in one or two lines what the first has that the second lacks, and your recommendation: merge the first into the second, or keep both and link them. Change nothing yet; I will tell you which recommendations to carry out.",
				NO_TASKS,
			].join("\n"),
		});
	}
	// No prompt: the button shows a proposal the plugin works out itself (`proposeOrphanHomes`), and
	// nothing is changed until the button under that proposal is used.
	if (r.orphans.length) fixes.push({ action: "orphans", label: "Suggest links for orphans" });
	return fixes;
}

/** One file's change, worked out without a model: shown as a diff, applied and recorded for undo like an agent edit. */
export interface PlannedChange {
	tool: "edit_note" | "delete_file";
	path: string;
	before: string;
	/** "" for a deletion (the note goes to the trash). */
	after: string;
	summary: string;
	/** The findings this change settles, so approving or rejecting it can be learned from (garden-memory). */
	findings?: Finding[];
	/** For the deletion of a copy: the note that stays instead, and its text before and after this plan. Without it the copy is the last one (`stillStays`). */
	stays?: { path: string; texts: string[] };
}

export interface GardenPlan {
	changes: PlannedChange[];
	/** Findings that no longer apply (the note changed since the report), one line each. */
	skipped: string[];
}

/** Collects edits per note, so a note with five links to repoint is one diff, not five. */
export class Edits {
	private current = new Map<string, { before: string; text: string; what: string[]; findings: Finding[] }>();
	constructor(private vault: VaultAccess) {}

	async read(path: string): Promise<string | null> {
		const held = this.current.get(path);
		if (held) return held.text;
		if (!this.vault.exists(path)) return null;
		const text = await this.vault.read(path);
		this.current.set(path, { before: text, text, what: [], findings: [] });
		return text;
	}

	write(path: string, text: string, what: string, finding?: Finding): void {
		const held = this.current.get(path);
		if (!held || held.text === text) return;
		held.text = text;
		this.also(path, what, finding);
	}

	/** Something else that the text last written to a note does. */
	also(path: string, what: string, finding?: Finding): void {
		const held = this.current.get(path);
		if (!held) return;
		held.what.push(what);
		// One suggestion can take several edits to one note (two links to the same copy): it stays one finding.
		if (finding && !held.findings.some((f) => f.key === finding.key)) held.findings.push(finding);
	}

	changes(): PlannedChange[] {
		return Array.from(this.current.entries())
			.filter(([, e]) => e.text !== e.before)
			.map(([path, e]) => ({ tool: "edit_note" as const, path, before: e.before, after: e.text, summary: `${path}: ${e.what.join("; ")}`, findings: e.findings }));
	}
}

const sameNote = (a: string, b: string) => noMd(a).toLowerCase().normalize("NFC") === noMd(b).toLowerCase().normalize("NFC");

/** The quotes around a value in the properties at `at`; "" where there are none, and in the text of the note. `front`: where the properties end. */
function quotesAt(text: string, front: number, at: number): string {
	if (at >= front) return "";
	const line = text.slice(text.lastIndexOf("\n", at - 1) + 1, at);
	let open = "";
	/** The last sign that is no space, outside of quotes. */
	let before = "";
	for (let i = 0; i < line.length; i++) {
		const c = line[i];
		if (open === '"' && c === "\\") i++;
		else if (open === "'" && c === "'" && line[i + 1] === "'") i++;
		else if (open) open = c === open ? "" : open;
		else if ((c === "'" || c === '"') && (before === "" || ":,[{-".includes(before))) open = c;
		if (/\S/.test(c)) before = c;
	}
	return open;
}

/** "[[target" of a link or embed (in a table the "|" after it has a backslash), and "](target" of a link with words. */
const LINKS = /(\[\[)([^[\]|#\n]+?)(?=\\?[\]|#])|(\]\()(<[^<>\n]+>|[^()\s]+(?:\([^()\s]*\)[^()\s]*)*)(?=\)|\s+["'])/g;

/**
 * Every link and embed of a text that is not code, "[[note]]" and "[words](note.md)" alike: `to` gets
 * the target without heading and words, and gives the file it is to lead to, as a path or by name alone,
 * or null to leave it. `changed`: the targets that are written in another way now.
 */
function moveLinks(text: string, to: (target: string) => string | null): { text: string; changed: string[] } {
	const code = new Code(text);
	const front = text.length - stripFrontmatter(text).length;
	const changed: string[] = [];
	const done = (target: string, was: string, now: string) => {
		if (now !== was) changed.push(target);
		return now;
	};
	const next = text.replace(LINKS, (whole: string, wiki: string | undefined, target: string, words: string | undefined, written: string, at: number) => {
		if (code.kind(at) === "code") return whole;
		// Between single quotes an apostrophe is written twice, between double ones a double quote with a backslash.
		const quotes = quotesAt(text, front, at);
		const read = (s: string) => (quotes === "'" ? s.replace(/''/g, "'") : quotes ? s.replace(/\\(["\\])/g, "$1") : s);
		if (wiki) {
			const plain = read(target).trim();
			const file = to(plain);
			if (file === null) return whole;
			const by = linkPath(file);
			return done(plain, whole, wiki + (quotes === "'" ? by.replace(/'/g, "''") : quotes ? by.replace(/["\\]/g, "\\$&") : by));
		}
		const angled = written.startsWith("<");
		const [asWritten, ...heading] = written.replace(/^<|>$/g, "").split("#");
		const path = read(asWritten);
		if (!path || /^[a-z][a-z0-9+.-]*:/i.test(path)) return whole;
		let plain = path;
		try {
			plain = decodeURI(path);
		} catch {
			// a percent sign that is only a percent sign
		}
		const file = to(plain);
		if (file === null) return whole;
		// A round bracket in the name would end the link early, and without its angle brackets a space in the heading.
		const plainly = (s: string, these: RegExp) => s.replace(these, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
		const by = angled ? plainly(file, quotes ? /[%<>'"\\]/g : /[%<>]/g) : plainly(encodeURI(file), quotes ? /[()']/g : /[()]/g);
		return done(plain, whole, (words ?? "") + (angled ? `<${[by, ...heading].join("#")}>` : [by, ...heading].join("#")));
	});
	return { text: next, changed };
}

/** Links whose target moved: the link is rewritten to where the note or file is now. */
export async function planLinkRepairs(vault: VaultAccess, broken: BrokenLink[]): Promise<GardenPlan> {
	const edits = new Edits(vault);
	const skipped: string[] = [];
	for (const b of broken) {
		if (!b.suggestion) continue;
		const text = await edits.read(b.path);
		const target = linkPath(b.suggestion);
		const { suggestion } = b;
		if (unlinkable(suggestion)) {
			skipped.push(`${link(b.path)} → \`${noMd(suggestion)}\`: ${UNLINKABLE_WHY}`);
			continue;
		}
		const next = text === null || !vault.fileAt(suggestion) ? null : moveLinks(text, (t) => (sameNote(t, b.target) ? suggestion : null)).text;
		if (next === null || next === text) skipped.push(`${link(b.path)} → \`[[${b.target}]]\`: the link or its new target is no longer there`);
		else
			edits.write(b.path, next, `[[${b.target}]] → [[${target}]]`, {
				// The proposal, not the broken link: turning it down leaves the link listed as broken.
				key: repointKey(b, b.suggestion),
				label: `${link(b.path)} → [[${target}]]`,
				section: "broken",
				note: b.path,
				from: b.target,
				to: b.suggestion,
			});
	}
	return { changes: edits.changes(), skipped };
}

/** The first mention of each note's name becomes a wikilink that keeps the words as written. */
export async function planMentionLinks(vault: VaultAccess, mentions: { path: string; target: string }[]): Promise<GardenPlan> {
	const edits = new Edits(vault);
	const skipped: string[] = [];
	const all = vault.listNotes().map((n) => n.path);
	for (const m of mentions) {
		if (unlinkable(m.target)) {
			skipped.push(`${link(m.path)} → \`${noMd(m.target)}\`: ${UNLINKABLE_WHY}`);
			continue;
		}
		const text = await edits.read(m.path);
		const name = mentionName(basenameOf(m.target));
		const found = text !== null && name && vault.exists(m.target) ? findMention(text, name, longerNames(all, name)) : null;
		if (text === null || !found) {
			skipped.push(`${link(m.path)}: no plain mention of ${link(m.target)} left`);
			continue;
		}
		const target = linkPath(m.target);
		// [[Note]] when the words are the note's own path, otherwise the path with the words as the alias.
		const wikilink = found.text === target ? `[[${target}]]` : `[[${target}|${found.text}]]`;
		edits.write(m.path, text.slice(0, found.at) + wikilink + text.slice(found.at + found.text.length), `linked "${found.text}" to [[${target}]]`, {
			key: mentionKey(m),
			label: `${link(m.path)}: link "${found.text}" to [[${target}]]`,
			section: "mentions",
			note: m.path,
			target: m.target,
		});
	}
	return { changes: edits.changes(), skipped };
}

/**
 * Identical copies: links to the copy, however they are written, are repointed to the note that stays,
 * then the copy goes to the trash. A copy with a link that could not be repointed is kept, also because no
 * link can name the note that stays. A pair whose notes have drifted apart since the report is skipped.
 *
 * The link edits come first and carry the pair's finding too: the first diff the user sees for a
 * copy other notes link to is such an edit, and rejecting it has to turn the copy's removal down
 * (the batch stops there, so the deletion's own diff is never reached).
 *
 * Whatever of the plan is carried out, no link may be left dead by it: tests/ui/copies.test.ts tries
 * that with vaults made at random.
 */
export async function planCopyRemoval(vault: VaultAccess, pairs: DuplicatePair[]): Promise<GardenPlan> {
	const edits = new Edits(vault);
	const skipped: string[] = [];
	/** The copies that go, each with the note that stays. */
	const going = new Map<string, string>();
	const texts = new Map<string, string>();
	const compared = new Compared(vault, async (path) => {
		let text = texts.get(path);
		if (text === undefined) texts.set(path, (text = await vault.read(path).catch(() => "")));
		return text;
	});
	for (const { a, b, identical } of pairs) {
		if (!identical) continue;
		if (!vault.exists(a) || !vault.exists(b)) skipped.push(`${link(b)}: one of the two notes is already gone`);
		else if ((await compared.text(b)) !== (await compared.text(a)) || !(await isCopy(vault, b, a, compared))) skipped.push(`${link(b)}: no longer identical to ${link(a)}`);
		else going.set(b, a);
	}
	for (const [b, a] of going)
		if (a === b || going.has(a)) {
			going.delete(b);
			skipped.push(`${link(b)}: kept, because ${link(a)} is a copy that is removed`);
		}
	const linking = (path: string) => vault.getMetadata(path).backlinks.filter((s) => s !== path);
	/** How many links to each note were found in the text of `source`. Each note is read once, not once for every copy: an index links to all of them. */
	const found = new Map<string, Map<string, number>>();
	const linksOf = async (source: string): Promise<Map<string, number>> => {
		let counts = found.get(source);
		if (counts) return counts;
		found.set(source, (counts = new Map<string, number>()));
		// Only of a note is it known how its links are written, not of a canvas.
		const text = /\.md$/i.test(source) ? await edits.read(source) : null;
		if (text !== null)
			moveLinks(text, (target) => {
				const to = vault.linkTarget(target, source);
				if (to) counts.set(to, (counts.get(to) ?? 0) + 1);
				return null;
			});
		return counts;
	};
	/** Whether all links from `source` to the copy can be changed: at least as many were found as Obsidian counts. */
	const movable = async (source: string, b: string) => ((await linksOf(source)).get(b) ?? 0) >= Math.max(1, vault.linkCount(source, b));
	// A copy that stays is a note like any other, so its own links to other copies have to be moved then.
	for (let before = -1; before !== going.size; ) {
		before = going.size;
		for (const b of going.keys()) {
			let why = vault.linkedFromHidden(b) ? "not every link to it could be changed here" : "";
			const stays = going.get(b) ?? "";
			if (!why && unlinkable(stays) && linking(b).some((source) => !going.has(source))) why = `no link can lead to \`${noMd(stays)}\`: ${UNLINKABLE_WHY}`;
			for (const source of linking(b)) if (!why && !going.has(source) && !(await movable(source, b))) why = `${link(source)} links to it in a way that could not be changed here`;
			if (!why) continue;
			going.delete(b);
			skipped.push(`${link(b)}: kept, because ${why}`);
		}
	}
	// A copy goes after the copies that link to it: should the user stop on the way, what is left has no dead link.
	const order: string[] = [];
	const seen = new Set<string>();
	const visit = (b: string) => {
		if (seen.has(b)) return;
		seen.add(b);
		for (const source of linking(b)) if (going.has(source)) visit(source);
		order.push(b);
	};
	for (const b of going.keys()) visit(b);
	const finding = (b: string, a: string): Finding => ({ key: copyKey({ a, b }), label: `${link(b)} as a copy of ${link(a)}`, section: "duplicates", note: b });
	/** What a link by name alone is to say: the name where that leads to the right note, as Obsidian writes it by default. */
	const names = new Map<string, string>();
	for (const a of new Set(going.values())) {
		// A name that a copy of another note still has would lead there until that one is gone.
		const twins = new Set(Array.from(going.keys()).filter((c) => going.get(c) === a));
		names.set(a, vault.hasOwnName(a, twins) ? a.slice(a.lastIndexOf("/") + 1) : a);
	}
	const place = new Map(order.map((b, i) => [b, i]));
	/** The notes to change, each with the copies whose links are moved in it. */
	const sources = new Map<string, Set<string>>();
	for (const b of going.keys())
		for (const source of linking(b)) {
			// (A copy that goes first is not changed any more.)
			if ((place.get(source) ?? Infinity) < (place.get(b) ?? 0) || !(await movable(source, b))) continue;
			const copies = sources.get(source);
			if (copies) copies.add(b);
			else sources.set(source, new Set([b]));
		}
	for (const [source, copies] of sources) {
		const next = moveLinks((await edits.read(source)) ?? "", (target) => {
			const b = vault.linkTarget(target, source) ?? "";
			const a = going.get(b);
			return a === undefined || !copies.has(b) ? null : target.includes("/") ? a : (names.get(a) ?? a);
		});
		const changed = new Set(next.changed.map((target) => vault.linkTarget(target, source)));
		for (const b of copies) {
			if (!changed.has(b)) continue;
			const a = going.get(b) ?? "";
			const what = [`[[${noMd(b)}]] → [[${noMd(a)}]]`, finding(b, a)] as const;
			if ((await edits.read(source)) === next.text) edits.also(source, ...what);
			else edits.write(source, next.text, ...what);
		}
	}
	const deletions: PlannedChange[] = [];
	for (const b of order) {
		const a = going.get(b) ?? "";
		deletions.push({
			tool: "delete_file",
			path: b,
			before: (await edits.read(b)) ?? "",
			after: "",
			summary: `Delete ${b} (identical to ${a}; moved to the trash)`,
			findings: [finding(b, a)],
			stays: { path: a, texts: [await vault.read(a), (await edits.read(a)) ?? ""] },
		});
	}
	return { changes: [...edits.changes(), ...deletions], skipped };
}

/** Whether the note that stays in place of a copy is still there with the same text: the dialog can be open for long. */
export async function stillStays(vault: VaultAccess, stays: { path: string; texts: string[] }): Promise<boolean> {
	if (!vault.exists(stays.path)) return false;
	const now = await vault.read(stays.path);
	return stays.texts.some((t) => comparable(t) === comparable(now) && propertiesKept(t, now));
}

/** The plan for one of the mechanical actions, from the findings listed in the chat. */
export async function planGardenAction(vault: VaultAccess, action: GardenAction, r: GardenReport): Promise<GardenPlan | null> {
	switch (action) {
		case "repair-links":
			return planLinkRepairs(vault, shown(r.broken, (b) => b.suggestion !== undefined));
		case "link-mentions":
			return planMentionLinks(vault, shown(r.mentions, () => true));
		case "remove-copies":
			return planCopyRemoval(vault, shown(r.duplicates, (d) => d.identical));
		default:
			return null;
	}
}

/** What was done, as the assistant's reply in the chat. */
export function renderPlanResult(applied: PlannedChange[], plan: GardenPlan, stopped: boolean, closed = false): string {
	const out: string[] = [];
	// `closed`: the dialog was left without a choice (Esc, the X, a click outside), which is not a rejection.
	if (applied.length === 0) out.push(stopped ? (closed ? "Nothing was changed: you closed the first change without approving it." : "Nothing was changed: you rejected the first change.") : "Nothing to change: none of the listed findings still applies.");
	else {
		out.push(`Done, without the model: ${plural(applied.length, "note")} changed. \`/undo-all\` takes all of it back.`, "");
		for (const c of applied) out.push(`- ${c.tool === "delete_file" ? `${link(c.path)} moved to the trash` : `${link(c.path)} — ${c.summary.slice(c.path.length + 2)}`}`);
		if (stopped) out.push("", `Stopped at the change you ${closed ? "closed" : "rejected"}; ${plural(plan.changes.length - applied.length, "planned change")} not applied.`);
	}
	if (plan.skipped.length) out.push("", "Skipped:", ...plan.skipped.map((s) => `- ${s}`));
	return out.join("\n");
}
