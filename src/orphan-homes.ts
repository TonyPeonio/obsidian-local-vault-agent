import { orphanHomeKey } from "./garden-memory";
import {
	Edits,
	LEGACY_SUGGESTIONS_NOTE,
	NO_TASKS,
	basenameOf,
	countMentions,
	dailyNoteTest,
	findMention,
	link,
	maskProse,
	mentionName,
	plural,
	stripFrontmatter,
	type GardenPlan,
} from "./gardener";
import { cosine } from "./index";
import type { VaultAccess } from "./types";

/**
 * Where an orphan belongs, worked out from the vault with no model call. "Suggest links for
 * orphans" used to hand the model a list of titles and ask it to find a home for each; a small
 * local model searched once per title, read every orphan although told not to, and ran out of room
 * before it wrote a proposal. Everything it was searching for is already in the vault's own
 * structure, so the plugin reads it off directly and says which evidence it used:
 *
 * 1. a note that already names the orphan in its prose ("mentions it by name"),
 * 2. the hub of its folder: a folder note, an index note, or the one note the folder's notes
 *    gather on ("the hub of its folder"),
 * 3. with the semantic index ready, the closest note by the note vectors ("closest by meaning").
 *
 * Otherwise the orphan has no good home, and the proposal says so rather than guess. Nothing here
 * writes: `planOrphanLinks` turns an approved proposal into one diff per home note.
 */

export type HomeEvidence = "mention" | "hub" | "meaning";

export interface OrphanHome {
	orphan: string;
	/** The note that should link to it. */
	home: string;
	evidence: HomeEvidence;
	/** Cosine similarity, for "meaning". */
	score?: number;
}

export interface OrphanProposal {
	homes: OrphanHome[];
	/** Orphans nothing in the vault places. */
	homeless: string[];
	/** Listed in the report, but linked or gone by the time the button was used. */
	settled: string[];
	/** Homes that would have been proposed had the user not turned them down (garden-memory). */
	withheld: number;
	/** Whether the note vectors were there to ask. */
	semantic: boolean;
	/** For the homeless: up to three notes that are the nearest thing to a home, for the question to the model. */
	candidates: Record<string, string[]>;
}

export interface OrphanHomeOptions {
	/** Folder of daily notes ("" for none known). A daily note is never a hub or a home by meaning. */
	dailyFolder?: string;
	/** Paths to leave out entirely: excluded folders and the conventions note, as for the report. */
	exclude?: (path: string) => boolean;
	/** Unit vectors per note from the semantic index. */
	noteVectors?: Map<string, Float32Array>;
	/** A home the user turned down for this orphan. */
	refused?: (orphan: string, home: string) => boolean;
	/** An orphan whose name the user no longer wants linked where it is merely written ("Link mentions" turned down for it everywhere): a mention is then no evidence. */
	noMention?: (orphan: string) => boolean;
	/** Cosine similarity at or above which the closest note is proposed. */
	minSimilarity?: number;
}

/**
 * The closest note is proposed only at or above this cosine similarity. A note vector is the mean
 * of the note's chunk vectors, which pulls every note towards the middle of the vault: two notes
 * that merely share a subject area are assumed to sit around 0.5 to 0.65 (an assumption, never
 * measured; the concept links use 0.6 for "related", which is a list to choose from), and the
 * gardener compares two notes as possible duplicates from 0.9. A home is one note proposed on its
 * own, so it has to be clearly nearer than "same area": 0.75, between the two. It was chosen from
 * those two anchors, not measured on a vault.
 */
export const MIN_HOME_SIMILARITY = 0.75;

/**
 * ...and it has to stand out: no two other notes within this much of it, turned-down ones
 * included. Notes built on one template (person notes, lectures from one slide deck) all score
 * high against each other, which is why the gardener checks shared lines before it calls two notes
 * duplicates. Here a family like that shows as several notes about equally near, and none of them
 * is the home; one note well ahead of the rest is. Two others and not one, so that two good homes
 * do not cancel each other; a home the user turned down still counts, so refusing one member of a
 * family does not hand the orphan to the next. Reasoned, not measured, and it does not catch a
 * family of exactly two.
 */
export const HOME_LEAD = 0.05;

/**
 * The note a folder's notes link to or from the most is its hub only when it is connected to at
 * least this many other notes lying directly in that folder (links into subfolders or elsewhere do
 * not count: at the top of the vault that would be every link there is). One or two links between neighbours are ordinary
 * cross-references; three notes of one folder gathered on one note is the smallest thing that
 * reads as a table of contents.
 */
export const HUB_MIN_LINKS = 3;

/**
 * ...and to at least this many times as many as the runner-up. When two notes of a folder are
 * about equally connected, neither is "the" hub and picking one would be a guess.
 */
export const HUB_LEAD = 2;

/** Names an index note goes by, in the order they are preferred. Matched without case and without a leading number or underscore ("00 Index", "_index"). */
const INDEX_NAMES = ["index", "home", "moc", "readme", "overview", "contents"];
/** "<Folder> Notes" and the like, in the order they are preferred. */
const INDEX_SUFFIXES = ["notes", "moc", "index", "overview", "home", "hub"];

const noMd = (path: string) => path.replace(/\.md$/i, "");
const dirOf = (path: string) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");

/**
 * A note whose name holds one of # ^ [ ] | cannot be the target of a wikilink: Obsidian reads
 * [[C# Notes]] as the note "C" with a heading. Such a note stays an orphan whatever is written, so
 * no home is proposed for it and no link to it is ever planned.
 */
export const unlinkable = (path: string): boolean => /[#^[\]|]/.test(noMd(path));
const UNLINKABLE_WHY = "its name contains a character a link cannot carry (# ^ [ ] |)";

/** How a home is explained in the proposal. */
export function evidenceLabel(h: OrphanHome): string {
	if (h.evidence === "mention") return "mentions it by name";
	if (h.evidence === "hub") return "the hub of its folder";
	return `closest by meaning (${Math.round((h.score ?? 0) * 100)}%)`;
}

/** The home each of `orphans` (the ones the report lists) should be linked from, or that there is none. Reads the vault, changes nothing. */
export async function proposeOrphanHomes(vault: VaultAccess, orphans: string[], opts: OrphanHomeOptions = {}): Promise<OrphanProposal> {
	const isDaily = dailyNoteTest(opts.dailyFolder);
	const refused = opts.refused ?? (() => false);
	const minSimilarity = opts.minSimilarity ?? MIN_HOME_SIMILARITY;
	const notes = vault.listNotes().filter((n) => !(opts.exclude?.(n.path) ?? false) && n.path !== LEGACY_SUGGESTIONS_NOTE);
	const paths = new Set(notes.map((n) => n.path));
	const byLower = new Map<string, string>();
	for (const n of notes) byLower.set(n.path.toLowerCase(), n.path);

	// Who is connected to whom, in either direction, among the notes that count.
	const neighbours = new Map<string, Set<string>>();
	const connect = (a: string, b: string) => {
		if (a === b || !paths.has(a) || !paths.has(b)) return;
		for (const [x, y] of [[a, b], [b, a]] as const) {
			const set = neighbours.get(x);
			if (set) set.add(y);
			else neighbours.set(x, new Set([y]));
		}
	};
	for (const n of notes) {
		const meta = vault.getMetadata(n.path);
		for (const raw of meta.links) {
			const target = (raw.split("#")[0] ?? "").split("|")[0]?.trim() ?? "";
			const to = target ? vault.resolve(target) : null;
			if (to) connect(n.path, to);
		}
		for (const b of meta.backlinks) connect(n.path, b);
	}
	const linked = (path: string) => (neighbours.get(path)?.size ?? 0) > 0;

	const listed = new Set(orphans);
	const settled = orphans.filter((o) => !paths.has(o) || linked(o));
	const open = orphans.filter((o) => paths.has(o) && !linked(o));
	// A note without any link is an orphan whether or not the report had room to list it.
	const isOrphan = (path: string) => listed.has(path) || !linked(path);

	const nameCount = new Map<string, number>();
	for (const n of notes) nameCount.set(n.basename.toLowerCase(), (nameCount.get(n.basename.toLowerCase()) ?? 0) + 1);

	// (a) Who names each orphan in prose: one pass over the vault, each note masked at most once,
	// and only when it contains one of the names at all.
	const wanted = open
		.filter((o) => !unlinkable(o) && !(opts.noMention?.(o) ?? false))
		.map((o) => ({ orphan: o, m: mentionName(basenameOf(o)) }))
		// A name two notes share says nothing about which of them is meant.
		.filter((x): x is { orphan: string; m: { name: string; exact: boolean } } => x.m !== null && nameCount.get(x.m.name.toLowerCase()) === 1);
	const namedBy = new Map<string, { path: string; count: number }[]>();
	if (wanted.length) {
		for (const n of notes) {
			const text = await vault.read(n.path);
			const lower = text.toLowerCase();
			const hits = wanted.filter((w) => w.orphan !== n.path && lower.includes(w.m.name.toLowerCase()));
			if (hits.length === 0) continue;
			const masked = maskProse(text);
			const maskedLower = masked.toLowerCase();
			for (const w of hits) {
				// As in the report: the notes under a folder named after the note all say its name.
				if (n.path.toLowerCase().startsWith(noMd(w.orphan).toLowerCase() + "/")) continue;
				const folder = dirOf(w.orphan);
				if (folder && basenameOf(folder).toLowerCase() === basenameOf(w.orphan).toLowerCase() && n.path.toLowerCase().startsWith(folder.toLowerCase() + "/")) continue;
				const count = countMentions(masked, maskedLower, w.m);
				if (count === 0) continue;
				const list = namedBy.get(w.orphan);
				if (list) list.push({ path: n.path, count });
				else namedBy.set(w.orphan, [{ path: n.path, count }]);
			}
		}
	}

	// (b) The hub of a folder, by name: the folder note (inside the folder, or beside it), then an index note.
	const children = new Map<string, string[]>();
	for (const n of notes) {
		const list = children.get(n.folder);
		if (list) list.push(n.path);
		else children.set(n.folder, [n.path]);
	}
	const namedHubs = new Map<string, string[]>();
	const hubsByName = (folder: string): string[] => {
		const known = namedHubs.get(folder);
		if (known) return known;
		const out: string[] = [];
		const add = (path: string | undefined) => {
			if (path && !isDaily(path) && !out.includes(path)) out.push(path);
		};
		const name = basenameOf(folder).toLowerCase();
		if (folder) {
			add(byLower.get(`${folder}/${name}.md`.toLowerCase()));
			const parent = dirOf(folder);
			add(byLower.get(`${parent ? `${parent}/` : ""}${name}.md`.toLowerCase()));
		}
		const plain = (path: string) =>
			basenameOf(path)
				.toLowerCase()
				.replace(/^[\d\s._-]+/, "")
				.trim();
		const inside = [...(children.get(folder) ?? [])].sort();
		for (const index of INDEX_NAMES) for (const p of inside) if (plain(p) === index) add(p);
		if (folder) for (const suffix of INDEX_SUFFIXES) for (const p of inside) if (plain(p) === `${name} ${suffix}`) add(p);
		namedHubs.set(folder, out);
		return out;
	};
	// ...and by its links: the one note directly in the folder that the folder's notes gather on.
	const linkedHubs = new Map<string, string | null>();
	const hubByLinks = (folder: string): string | null => {
		const known = linkedHubs.get(folder);
		if (known !== undefined) return known;
		const ranked = (children.get(folder) ?? [])
			.filter((p) => !isDaily(p))
			.map((p) => ({ p, d: Array.from(neighbours.get(p) ?? []).filter((q) => dirOf(q) === folder).length }))
			.sort((x, y) => y.d - x.d || x.p.localeCompare(y.p));
		const top = ranked[0];
		const hub = top && top.d >= HUB_MIN_LINKS && top.d >= HUB_LEAD * (ranked[1]?.d ?? 0) ? top.p : null;
		linkedHubs.set(folder, hub);
		return hub;
	};
	/**
	 * The folders to look in for an orphan's hub: its own, then each parent, nearest first. Not the
	 * vault root for a note inside a folder: a Home note at the top links to areas, not to a note
	 * three folders down.
	 */
	const foldersOf = (orphan: string): string[] => {
		const out: string[] = [];
		for (let f = dirOf(orphan); ; f = dirOf(f)) {
			if (f || out.length === 0) out.push(f);
			if (!f) return out;
		}
	};
	const isFolderHubOf = (orphan: string, home: string) => foldersOf(orphan).some((f) => hubsByName(f).includes(home));

	const vectors = opts.noteVectors;
	const chosen = new Map<string, string>();
	const proposal: OrphanProposal = { homes: [], homeless: [], settled, withheld: 0, semantic: vectors !== undefined, candidates: {} };

	/** Turned-down homes already counted: one note can be asked about as a mention and again as a hub. */
	const counted = new Set<string>();
	/** What may never be a home for this orphan, whatever the evidence. */
	const fits = (orphan: string, home: string): boolean => {
		if (home === orphan || !paths.has(home)) return false;
		// Two orphans pointing at each other are still an island.
		if (chosen.get(home) === orphan) return false;
		// Another orphan is a home only as the hub of this one's folder: a folder note nothing links to yet.
		return !isOrphan(home) || isFolderHubOf(orphan, home);
	};
	/** `fits`, and not turned down; a home left out for that reason is counted, so the proposal can say so. */
	const free = (orphan: string, home: string): boolean => {
		if (!fits(orphan, home)) return false;
		if (!refused(orphan, home)) return true;
		if (!counted.has(`${orphan}|${home}`)) proposal.withheld++;
		counted.add(`${orphan}|${home}`);
		return false;
	};

	for (const orphan of open) {
		// Nothing can link to it, so it has no home and the model is not asked about it either.
		if (unlinkable(orphan)) {
			proposal.homeless.push(orphan);
			continue;
		}
		let home: OrphanHome | null = null;
		const named = [...(namedBy.get(orphan) ?? [])].sort((x, y) => y.count - x.count || x.path.localeCompare(y.path));
		for (const n of named) {
			if (!free(orphan, n.path)) continue;
			home = { orphan, home: n.path, evidence: "mention" };
			break;
		}
		const tried = new Set<string>();
		for (const folder of home ? [] : foldersOf(orphan)) {
			const byName = hubsByName(folder);
			// The note that is the hub of this folder has its own home further up.
			if (byName[0] === orphan) continue;
			const byLinks = hubByLinks(folder);
			for (const hub of [...byName, ...(byLinks ? [byLinks] : [])]) {
				if (tried.has(hub)) continue;
				tried.add(hub);
				if (!free(orphan, hub)) continue;
				home = { orphan, home: hub, evidence: "hub" };
				break;
			}
			if (home) break;
		}
		// (c) The closest note by meaning: never an orphan, a daily note or anything left out above.
		let nearest: { path: string; score: number }[] = [];
		const mine = vectors?.get(orphan);
		if (!home && vectors && mine) {
			for (const [path, vec] of vectors) {
				if (path === orphan || !paths.has(path) || isDaily(path) || isOrphan(path)) continue;
				nearest.push({ path, score: cosine(mine, vec) });
			}
			nearest.sort((x, y) => y.score - x.score || x.path.localeCompare(y.path));
			nearest = nearest.slice(0, 8);
		}
		if (!home) {
			for (const n of nearest) {
				if (n.score < minSimilarity) break;
				if (!free(orphan, n.path)) continue;
				// Close is not enough when several notes are about as close (HOME_LEAD): then none is proposed.
				// Counted over all the near notes, so one that was turned down is still part of the family.
				const family = nearest.filter((m) => m !== n && Math.abs(m.score - n.score) < HOME_LEAD).length;
				if (family >= 2) break;
				home = { orphan, home: n.path, evidence: "meaning", score: n.score };
				break;
			}
		}
		if (home) {
			proposal.homes.push(home);
			chosen.set(orphan, home.home);
			continue;
		}
		proposal.homeless.push(orphan);
		// The nearest things to a home, for the question to the model: by meaning when the index is
		// there, then the best-connected notes of its folders, then notes that share a word of its title.
		const near: string[] = [];
		const offer = (path: string) => {
			if (near.length < 3 && !near.includes(path) && fits(orphan, path) && !refused(orphan, path) && !isDaily(path) && !isOrphan(path)) near.push(path);
		};
		for (const n of nearest) offer(n.path);
		for (const folder of foldersOf(orphan)) {
			// Under a folder, anywhere below it; at the top of the vault only the notes that lie there too
			// (everything is "below" the root, and the best-connected note of a whole vault is no neighbour).
			const ranked = notes
				.filter((n) => (folder ? n.path.startsWith(`${folder}/`) : n.folder === ""))
				.map((n) => ({ p: n.path, d: neighbours.get(n.path)?.size ?? 0 }))
				.filter((x) => x.d > 0)
				.sort((x, y) => y.d - x.d || x.p.localeCompare(y.p));
			for (const r of ranked.slice(0, 3)) offer(r.p);
		}
		const words = (basenameOf(orphan).toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) ?? []).filter((w) => !INDEX_SUFFIXES.includes(w));
		if (near.length < 3 && words.length) {
			const sharing = notes
				.map((n) => ({ p: n.path, shared: words.filter((w) => n.basename.toLowerCase().includes(w)).length }))
				.filter((x) => x.shared > 0)
				.sort((x, y) => y.shared - x.shared || x.p.localeCompare(y.p));
			for (const s of sharing.slice(0, 6)) offer(s.p);
		}
		if (near.length) proposal.candidates[orphan] = near;
	}
	return proposal;
}

function sentenceList(items: string[]): string {
	return items.length <= 1 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

/** What the button under the proposal says; "" when there is nothing to add. */
export function addLinksLabel(p: OrphanProposal): string {
	return p.homes.length ? `Add ${p.homes.length === 1 ? "this link" : `these ${p.homes.length} links`}` : "";
}

/** The proposal as the assistant's reply: one line per orphan with a home, the rest in one sentence. */
export function renderOrphanProposal(p: OrphanProposal): string {
	const out: string[] = [];
	if (p.homes.length) {
		out.push("**Links for orphans** — worked out from your vault, without the model. Nothing has been changed; the button below adds them, each note as a diff you approve.", "");
		for (const h of p.homes) out.push(`- ${link(h.orphan)} ← ${link(h.home)} — ${evidenceLabel(h)}`);
	} else {
		out.push("**Links for orphans** — worked out from your vault, without the model. Nothing has been changed.");
	}
	if (p.homeless.length) {
		const why = p.semantic ? "" : " Closeness by meaning was not used: semantic search is off or its index is not ready.";
		const placeable = p.homeless.filter((o) => !unlinkable(o));
		if (placeable.length) out.push("", `No good home for ${sentenceList(placeable.map(link))}.${why}`);
		// Named without brackets: a link to such a note is exactly what does not work.
		const cannot = p.homeless.filter(unlinkable).map((o) => `\`${noMd(o)}\``);
		if (cannot.length) out.push("", `No link can point to ${sentenceList(cannot)}: ${cannot.length === 1 ? UNLINKABLE_WHY : UNLINKABLE_WHY.replace("its name contains", "their names contain")}. Renaming ${cannot.length === 1 ? "it" : "them"} is the way out.`);
	}
	if (p.settled.length) out.push("", `Linked or gone since the report: ${sentenceList(p.settled.map(link))}.`);
	if (p.homes.length === 0 && p.homeless.length === 0 && p.settled.length === 0) out.push("", "There are no orphans to place.");
	if (p.withheld > 0) out.push("", `*Left out ${plural(p.withheld, "home")} you turned down before; \`/garden-restore\` brings ${p.withheld === 1 ? "it" : "them"} back.*`);
	return out.join("\n");
}

/** Headings that already are a note's place for links to other notes, in the order they are preferred. "Related concepts" is what the concept links write. */
const RELATED_HEADINGS = ["related", "related notes", "related links", "see also", "links", "related concepts"];

/**
 * `content` with `items` (wikilinks) added as list items under the note's related section: the
 * first of the headings above it already has, otherwise a new "## Related" at the end. A heading
 * inside frontmatter or a code block is not a heading, and nothing is ever inserted into either.
 * Every line of the note keeps its own ending (a new line takes its neighbour's), and the note
 * keeps whether it ends in a newline. Returns `content` unchanged
 * when every item is in the section already, and null when there is no safe place (the note ends
 * inside a code block that was never closed).
 */
export function addRelatedLinks(content: string, items: string[]): string | null {
	if (items.length === 0) return content;
	const nl = content.includes("\r\n") ? "\r\n" : "\n";
	const lines = content.split(/\r?\n/);
	// Which lines are prose, and whether a code block is still open after each line.
	const prose: boolean[] = [];
	const openAfter: boolean[] = [];
	let fence: { ch: string; len: number } | null = null;
	let frontmatterEnd = -1;
	if (/^---\s*$/.test(lines[0] ?? "")) frontmatterEnd = lines.findIndex((l, i) => i > 0 && /^---\s*$/.test(l));
	for (let i = 0; i < lines.length; i++) {
		if (i <= frontmatterEnd) {
			prose.push(false);
			openAfter.push(false);
			continue;
		}
		const m = /^\s{0,3}(`{3,}|~{3,})/.exec(lines[i] ?? "");
		if (fence) {
			prose.push(false);
			if (m && m[1][0] === fence.ch && m[1].length >= fence.len && /^\s{0,3}[`~]+\s*$/.test(lines[i] ?? "")) fence = null;
		} else if (m) {
			prose.push(false);
			fence = { ch: m[1][0], len: m[1].length };
		} else prose.push(true);
		openAfter.push(fence !== null);
	}
	const headingAt = (i: number) => (prose[i] ? /^#{1,6}\s+(.+?)\s*#*\s*$/.exec(lines[i] ?? "") : null);
	let at = -1;
	for (const wanted of RELATED_HEADINGS) {
		at = lines.findIndex((_, i) => headingAt(i)?.[1]?.toLowerCase() === wanted);
		if (at >= 0) break;
	}
	const bullets = items.map((i) => `- ${i}`);
	if (at < 0) {
		if (openAfter[lines.length - 1]) return null;
		const body = content.replace(/\s+$/, "");
		// The new lines end the way the note's last line of text does (its own terminator, else the one before it, else the dominant one).
		const eol = /^[^\S\r\n]*(\r?\n)/.exec(content.slice(body.length))?.[1] ?? (body.match(/\r?\n/g) ?? []).pop() ?? nl;
		const tail = /\r?\n$/.test(content) ? eol : "";
		return `${body}${body ? `${eol}${eol}` : ""}## Related${eol}${eol}${bullets.join(eol)}${tail}`;
	}
	let end = at + 1;
	while (end < lines.length && !headingAt(end)) end++;
	let insert = end;
	while (insert > at + 1 && !(lines[insert - 1] ?? "").trim()) insert--;
	if (openAfter[insert - 1]) return null;
	const have = lines.slice(at, end).join("\n").toLowerCase();
	const fresh = bullets.filter((b) => !have.includes(b.slice(2).toLowerCase()));
	if (fresh.length === 0) return content;
	// A blank line after the heading, or after prose the section ends in; a list is simply continued.
	const continues = insert > at + 1 && /^\s*[-*+]\s/.test(lines[insert - 1] ?? "");
	const added = continues ? fresh : ["", ...fresh];
	// ...and one before a heading that followed without any.
	if (insert < lines.length && (lines[insert] ?? "").trim()) added.push("");
	// Spliced into the text as it is, so every existing line keeps its own ending: a note with mixed
	// endings is not rewritten from top to bottom for the sake of one list item.
	const seps = content.match(/\r?\n/g) ?? [];
	let offset = 0;
	for (let k = 0; k < insert; k++) offset += (lines[k] ?? "").length + (seps[k]?.length ?? 0);
	// The new lines end the way the line before them does.
	const eol = seps[insert - 1] ?? seps[insert - 2] ?? nl;
	// At the very end of a note without a final newline there is no ending to follow: lead with one instead.
	const text = insert >= lines.length ? added.map((l) => eol + l).join("") : added.map((l) => l + eol).join("");
	return content.slice(0, offset) + text + content.slice(offset);
}

/**
 * The edits for an approved proposal, one diff per home note however many orphans it takes in.
 * Where the home names the orphan in its prose, that mention becomes the link, as "Link mentions"
 * would do it; otherwise the link is added under the home's related section. Worked out from the
 * notes as they are now: an orphan that was linked or removed meanwhile is skipped. `noMention`
 * says where the words are to be left as they are (the user turned that very edit down under
 * "Link mentions"); the link then goes under the related section.
 */
export async function planOrphanLinks(vault: VaultAccess, homes: OrphanHome[], opts: { noMention?: (orphan: string, home: string) => boolean } = {}): Promise<GardenPlan> {
	const edits = new Edits(vault);
	const skipped: string[] = [];
	const nameCount = new Map<string, number>();
	for (const n of vault.listNotes()) nameCount.set(n.basename.toLowerCase(), (nameCount.get(n.basename.toLowerCase()) ?? 0) + 1);
	for (const h of homes) {
		const text = vault.exists(h.orphan) ? await edits.read(h.home) : null;
		if (text === null) {
			skipped.push(`${link(h.orphan)} ← ${link(h.home)}: one of the two notes is gone`);
			continue;
		}
		if (vault.getMetadata(h.home).links.some((l) => vault.resolve((l.split("#")[0] ?? "").split("|")[0]?.trim() ?? "") === h.orphan)) {
			skipped.push(`${link(h.orphan)} ← ${link(h.home)}: it links there already`);
			continue;
		}
		if (unlinkable(h.orphan)) {
			skipped.push(`\`${noMd(h.orphan)}\` ← ${link(h.home)}: ${UNLINKABLE_WHY}`);
			continue;
		}
		const target = noMd(h.orphan);
		const finding = { key: orphanHomeKey(h.orphan, h.home), label: `${link(h.home)} as the home of ${link(h.orphan)}`, section: "orphans" as const, note: h.home, orphan: h.orphan };
		// The words in the prose are this orphan's only while no other note has the same name.
		const own = h.evidence === "mention" || nameCount.get(basenameOf(h.orphan).toLowerCase()) === 1;
		const name = own && !(opts.noMention?.(h.orphan, h.home) ?? false) ? mentionName(basenameOf(h.orphan)) : null;
		const found = name ? findMention(text, name) : null;
		if (found) {
			const wikilink = found.text === target ? `[[${target}]]` : `[[${target}|${found.text}]]`;
			edits.write(h.home, text.slice(0, found.at) + wikilink + text.slice(found.at + found.text.length), `linked "${found.text}" to [[${target}]]`, finding);
			continue;
		}
		const next = addRelatedLinks(text, [`[[${target}]]`]);
		if (next === null) skipped.push(`${link(h.orphan)} ← ${link(h.home)}: the note ends inside a code block, so there is no safe place for the link`);
		else if (next === text) skipped.push(`${link(h.orphan)} ← ${link(h.home)}: it is listed there already`);
		else edits.write(h.home, next, `added [[${target}]] under its related links`, finding);
	}
	return { changes: edits.changes(), skipped };
}

/** How a note begins, for the question to the model: its first characters without frontmatter, on one line. */
function opening(content: string, chars = 200): string {
	const body = stripFrontmatter(content).replace(/\s+/g, " ").trim();
	return body.length > chars ? `${body.slice(0, chars)}…` : body;
}

/**
 * The question for the model about the orphans the vault's structure could not place: for each,
 * how it begins and three notes worked out here, to choose among. Everything the model needs is in
 * the prompt and it is told to look nowhere else, so a small model has nothing to wander into.
 * Null when no homeless orphan has a candidate: then there is nothing to choose among.
 */
export async function orphanModelPrompt(vault: VaultAccess, p: OrphanProposal): Promise<{ label: string; prompt: string; count: number } | null> {
	const asked = p.homeless.filter((o) => (p.candidates[o]?.length ?? 0) > 0 && vault.exists(o));
	if (asked.length === 0) return null;
	const blocks: string[] = [];
	for (const [i, orphan] of asked.entries()) {
		const begins = opening(await vault.read(orphan));
		blocks.push(`${i + 1}. ${link(orphan)}`, `   Begins: ${begins ? JSON.stringify(begins) : "(the note is empty)"}`, `   Candidates: ${(p.candidates[orphan] ?? []).map(link).join(", ")}`);
	}
	const prompt = [
		`Nothing links to ${asked.length === 1 ? "this note" : "these notes"} and nothing in the vault's structure says where ${asked.length === 1 ? "it belongs" : "they belong"}. For each: how it begins, and the notes that could link to it.`,
		"",
		...blocks,
		"",
		"Answer from what is written above only. Do not search, do not read any note, call no tool. Write one line per note and nothing else, in exactly this form:",
		"`[[orphan]] ← [[one of its candidates]] — a few words why`, or `[[orphan]] — no good home` when none of its candidates fits.",
		"Change nothing yet; I will tell you which links to add.",
		NO_TASKS,
	].join("\n");
	return { label: `Ask the model about the ${asked.length === 1 ? "one" : asked.length} without a home`, prompt, count: asked.length };
}
