import { mentionTargetKey, relatedKey, type Finding } from "./garden-memory";
import { LEGACY_SUGGESTIONS_NOTE, Prose, basenameOf, dailyNoteTest, link, longerNames, mentionName, mentionsIn, plural, small, unlinkable, type GardenPlan, type PlannedChange } from "./gardener";
import { cosine } from "./index";
import { linkedNotes } from "./linked-notes";
import { addRelatedLinks } from "./orphan-homes";
import type { VaultAccess } from "./types";

/**
 * "/related": the notes close to the open one, worked out from the vault with no model call, each
 * with the reason it is listed for:
 *
 * 1. one of the two writes the other's name in its prose ("mentions this note by name", "this note
 *    mentions it"), by the rules of the gardener's unlinked mentions,
 * 2. with the semantic index ready, it is close by the note vectors and stands out there ("close by
 *    meaning (NN%)"),
 * 3. the two link to the same notes ("shares N links").
 *
 * A note the open one already links to, or that links to it, is related already and is left out;
 * such notes are listed only when nothing else was found, and the list says so. Nothing here
 * writes: `planRelatedLinks` turns the list into one diff of the open note.
 */

/** The list never holds more than this many notes. */
export const MAX_RELATED = 5;

/**
 * A note is close by meaning at or above this cosine similarity. The same number the concept links
 * use for "related", and for the same reason: this is a list to choose from, not one note proposed
 * on its own (an orphan's home needs 0.75, see orphan-homes.ts). It rests on the same assumption,
 * never measured, that two notes which merely share a subject area score around 0.5 to 0.65.
 */
export const MIN_RELATED_SIMILARITY = 0.6;

/**
 * ...and it has to stand out, as an orphan's home has to (HOME_LEAD in orphan-homes.ts): notes
 * built on one template (person notes, lectures from one slide deck) all score high against each
 * other, so a family like that shows as many notes about equally near. A home is one note, and two
 * others within the lead already make it a guess. This is a list of up to MAX_RELATED, so a note
 * is given "close by meaning" only while fewer than MAX_RELATED other notes are within this much
 * of it: a group about equally near that fits in the list is listed whole, one that does not fit
 * would be cut at an arbitrary place, and none of it is listed for its meaning. Notes the open one
 * already links to and notes the user turned down still count as near, so neither thins a family
 * out until its rest fits. Reasoned from HOME_LEAD, not measured, and it does not catch a family
 * of MAX_RELATED notes or fewer: those are listed, with how close they are.
 */
export const RELATED_LEAD = 0.05;

/**
 * Two notes "share links" from this many notes both link to. One is what any two notes of a course
 * have in common (both link to the course's note); two is the smallest overlap that says more than
 * "same folder". Reasoned, not measured.
 */
export const MIN_SHARED_LINKS = 2;

export interface RelatedNote {
	path: string;
	/** It writes the open note's name in its prose. */
	mentionsThis: boolean;
	/** The open note writes its name. */
	mentionedHere: boolean;
	/** Cosine similarity, when it is close by meaning and stands out. */
	score?: number;
	/** How many notes both link to; 0 below MIN_SHARED_LINKS. */
	shared: number;
	/** The open note links to it already (only in a list of already-linked notes). */
	linksTo: boolean;
	/** It links to the open note already (only in a list of already-linked notes). */
	linkedFrom: boolean;
}

export interface RelatedProposal {
	/** The open note. */
	note: string;
	/** Up to MAX_RELATED notes, strongest reason first. */
	related: RelatedNote[];
	/** Nothing new was found: `related` are notes it already links to or that link to it. */
	linkedOnly: boolean;
	/** Notes with a reason that the list had no room for. */
	more: number;
	/** Whether the note vectors were asked: "off" without them, "unindexed" when the open note has none yet. */
	semantic: "used" | "off" | "unindexed";
	/**
	 * Notes that are close by meaning but do not stand out (RELATED_LEAD), so that is not given as a
	 * reason for them: how many, and from how close to how close. Null when there is none.
	 */
	family: { count: number; low: number; high: number } | null;
	/** Notes that would have been listed had the user not turned them down (garden-memory). */
	withheld: number;
}

export interface RelatedOptions {
	/** Folder of daily notes ("" for none known). A daily note is never proposed. */
	dailyFolder?: string;
	/** Paths never proposed and never counted: excluded folders and the conventions note. */
	exclude?: (path: string) => boolean;
	/** Unit vectors per note from the semantic index; absent when semantic search is off or not ready. */
	noteVectors?: Map<string, Float32Array>;
	/**
	 * The keys of what the user turned down (garden-memory's dismissals), absent while nothing is
	 * learned from. A note turned down as related to this one is not listed again; a name the user no
	 * longer wants linked where it is merely written ("Link mentions" turned down for it everywhere)
	 * is no reason when it is written.
	 */
	dismissed?: ReadonlySet<string>;
	/** Cosine similarity at or above which a note is close by meaning. */
	minSimilarity?: number;
}

const noMd = (path: string) => path.replace(/\.md$/i, "");
const dirOf = (path: string) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");

/**
 * As in the report's unlinked mentions: the notes under a folder named after a note all say its
 * name, and so do the notes beside a folder note kept inside its folder. `named` is the note whose
 * name is written, `by` the note that writes it.
 */
function saysItByFolder(named: string, by: string): boolean {
	if (by.toLowerCase().startsWith(noMd(named).toLowerCase() + "/")) return true;
	const folder = dirOf(named);
	return folder !== "" && basenameOf(folder).toLowerCase() === basenameOf(named).toLowerCase() && by.toLowerCase().startsWith(folder.toLowerCase() + "/");
}

/** The notes related to `note`, or that there are none. Reads the vault, changes nothing, asks no model. */
export async function proposeRelated(vault: VaultAccess, note: string, opts: RelatedOptions = {}): Promise<RelatedProposal> {
	const isDaily = dailyNoteTest(opts.dailyFolder);
	const excluded = (path: string) => (opts.exclude?.(path) ?? false) || path === LEGACY_SUGGESTIONS_NOTE;
	const minSimilarity = opts.minSimilarity ?? MIN_RELATED_SIMILARITY;
	const notes = vault.listNotes().filter((n) => n.path === note || !excluded(n.path));
	// What may be listed at all: never the note itself, a daily note, or a note no link can point to.
	const candidates = notes.filter((n) => n.path !== note && !isDaily(n.path) && !unlinkable(n.path));
	const allowed = new Set(candidates.map((n) => n.path));

	const found = new Map<string, RelatedNote>();
	const entry = (path: string): RelatedNote => {
		let e = found.get(path);
		if (!e) found.set(path, (e = { path, mentionsThis: false, mentionedHere: false, shared: 0, linksTo: false, linkedFrom: false }));
		return e;
	};

	// The notes the open one links to, and the ones that link to it.
	const meta = vault.getMetadata(note);
	const linksTo = new Set(linkedNotes(vault, note));
	const linkedFrom = new Set(meta.backlinks.filter((b) => b !== note));

	// (1) Names. A name two notes share says nothing about which of them is meant.
	const nameCount = new Map<string, number>();
	for (const n of notes) nameCount.set(n.basename.toLowerCase(), (nameCount.get(n.basename.toLowerCase()) ?? 0) + 1);
	const nameOf = (path: string) => {
		const m = mentionName(basenameOf(path));
		return m !== null && nameCount.get(m.name.toLowerCase()) === 1 && !(opts.dismissed?.has(mentionTargetKey(path)) ?? false) ? m : null;
	};
	let own = "";
	try {
		own = await vault.read(note);
	} catch {
		// Gone since the command was given: nothing is written in it.
	}
	const paths = vault.listNotes().map((n) => n.path);
	// Every name that is in the note is taken out of it once, the longest first, so that a shorter one within
	// it is not taken for a mention. (Not looked for name by name: an index of people names a thousand.)
	const ownLower = small(own);
	const written = new Map<string, NonNullable<ReturnType<typeof mentionName>>>();
	for (const path of paths) {
		const m = mentionName(basenameOf(path));
		if (m && ownLower.includes(small(m.name))) written.set(m.name, m);
	}
	const prose = new Prose(own);
	const saidHere = new Set<string>();
	for (const m of Array.from(written.values()).sort((x, y) => y.name.length - x.name.length)) if (prose.take(m).length > 0) saidHere.add(m.name);
	for (const c of candidates) {
		if (!saidHere.has(mentionName(basenameOf(c.path))?.name ?? "") || !nameOf(c.path) || saysItByFolder(c.path, note)) continue;
		entry(c.path).mentionedHere = true;
	}
	const mine = nameOf(note);
	if (mine) {
		const wanted = small(mine.name);
		const longer = longerNames(paths, mine);
		for (const c of candidates) {
			let text: string;
			try {
				text = await vault.read(c.path);
			} catch {
				continue; // vanished meanwhile
			}
			// Each note is masked only when it contains the name at all.
			if (!small(text).includes(wanted) || saysItByFolder(note, c.path)) continue;
			if (mentionsIn(text, mine, longer).length > 0) entry(c.path).mentionsThis = true;
		}
	}

	// (2) Meaning. Every note that may be listed is ranked, the already-linked and the turned-down
	// ones too: they are part of a family like any other.
	const vectors = opts.noteVectors;
	const vec = vectors?.get(note);
	let family: RelatedProposal["family"] = null;
	if (vectors && vec) {
		const near: { path: string; score: number }[] = [];
		for (const [path, other] of vectors) if (allowed.has(path)) near.push({ path, score: cosine(vec, other) });
		near.sort((x, y) => y.score - x.score || x.path.localeCompare(y.path));
		// How many others are within the lead of each, from a window that moves down the sorted list.
		let lo = 0;
		let hi = 0;
		const crowded: number[] = [];
		for (let i = 0; i < near.length; i++) {
			const at = near[i];
			if (at.score < minSimilarity) break;
			while (near[lo].score - at.score >= RELATED_LEAD) lo++;
			if (hi < i) hi = i;
			while (hi + 1 < near.length && at.score - near[hi + 1].score < RELATED_LEAD) hi++;
			// Everything from lo to hi is within the lead of this note, itself included.
			if (hi - lo < MAX_RELATED) entry(at.path).score = at.score;
			else crowded.push(at.score);
		}
		// Close, but one of a crowd: said under the list, so "close by meaning" is not silently missing.
		if (crowded.length) family = { count: crowded.length, low: crowded[crowded.length - 1], high: crowded[0] };
	}

	// (3) Shared links: who else links to the notes this one links to.
	const sharing = new Map<string, number>();
	for (const target of linksTo) {
		if (excluded(target)) continue;
		for (const b of new Set(vault.getMetadata(target).backlinks)) {
			if (b === note || b === target || !allowed.has(b)) continue;
			sharing.set(b, (sharing.get(b) ?? 0) + 1);
		}
	}
	for (const [path, count] of sharing) if (count >= MIN_SHARED_LINKS) entry(path).shared = count;

	const strength = (r: RelatedNote) => Number(r.mentionsThis) + Number(r.mentionedHere);
	const ranked = Array.from(found.values())
		.map((r) => ({ ...r, linksTo: linksTo.has(r.path), linkedFrom: linkedFrom.has(r.path) }))
		// By name first (both ways before one way), then the closest by meaning, then the most shared links.
		.sort((x, y) => strength(y) - strength(x) || (y.score ?? 0) - (x.score ?? 0) || y.shared - x.shared || x.path.localeCompare(y.path));
	const refused = (other: string) => opts.dismissed?.has(relatedKey(note, other)) ?? false;
	const fresh = ranked.filter((r) => !r.linksTo && !r.linkedFrom);
	const open = fresh.filter((r) => !refused(r.path));
	const linkedOnly = open.length === 0;
	// Nothing new: the notes it is linked with already, so the answer is not an empty list where there are related notes.
	const pool = linkedOnly ? ranked.filter((r) => (r.linksTo || r.linkedFrom) && !refused(r.path)) : open;
	return {
		note,
		related: pool.slice(0, MAX_RELATED),
		linkedOnly: linkedOnly && pool.length > 0,
		more: Math.max(0, pool.length - MAX_RELATED),
		semantic: !vectors ? "off" : vec ? "used" : "unindexed",
		family,
		withheld: fresh.length - open.length,
	};
}

/** Why a note is listed, in plain words, strongest reason first. */
export function relatedReasons(r: RelatedNote): string[] {
	const out: string[] = [];
	if (r.mentionsThis) out.push("mentions this note by name");
	if (r.mentionedHere) out.push("this note mentions it");
	if (r.score !== undefined) out.push(`close by meaning (${Math.round(r.score * 100)}%)`);
	if (r.shared > 0) out.push(`shares ${plural(r.shared, "link")}`);
	return out;
}

/** The notes of the list the button can add: all of them, except those the open note links to already. */
export function addableRelated(p: RelatedProposal): string[] {
	return p.related.filter((r) => !r.linksTo).map((r) => r.path);
}

/** What the button under the list says; "" when there is nothing to add. */
export function addRelatedLabel(p: RelatedProposal): string {
	const n = addableRelated(p).length;
	return n === 0 ? "" : n === 1 ? "Add this one to Related" : `Add these ${n} to Related`;
}

/** The list as the assistant's reply: one line per note with its reasons, then what was not used or left out. */
export function renderRelated(p: RelatedProposal): string {
	const head = `**Related notes for ${link(p.note)}** — worked out from your vault, without the model.`;
	const out: string[] = [];
	const addable = addableRelated(p).length;
	const line = (r: RelatedNote) => {
		const linked = r.linksTo && r.linkedFrom ? "; linked both ways already" : r.linksTo ? "; this note links to it already" : r.linkedFrom ? "; it links to this note already" : "";
		return `- ${link(r.path)} — ${relatedReasons(r).join("; ")}${linked}`;
	};
	if (p.related.length === 0) {
		out.push(`${head} Nothing has been changed.`, "");
		out.push(`Nothing close to it was found: no other note writes its name or is named in it, none shares ${MIN_SHARED_LINKS} or more links with it${p.semantic === "used" ? ", and none stands out by meaning" : ""}.`);
	} else if (p.linkedOnly) {
		out.push(`${head} Nothing has been changed.`, "", "Nothing new was found. The closest notes are ones it already links to or that link to it:", "");
		out.push(...p.related.map(line));
		if (addable > 0) out.push("", `The button below adds the ${addable === 1 ? "one" : addable} it does not link to yet under its Related section, as a diff you approve.`);
	} else {
		out.push(`${head} Nothing has been changed; the button below adds ${addable === 1 ? "it" : "them"} under the note's Related section, as a diff you approve.`, "");
		out.push(...p.related.map(line));
	}
	if (p.more > 0) out.push("", `*${plural(p.more, "more note")} had a reason too; these are the ${MAX_RELATED} with the strongest.*`);
	if (p.semantic === "off") out.push("", "*Closeness by meaning was not used: semantic search is off or its index is not ready. Names and shared links were.*");
	else if (p.semantic === "unindexed") out.push("", "*Closeness by meaning was not used: this note is not in the semantic index yet. Names and shared links were.*");
	if (p.family) {
		const [low, high] = [Math.round(p.family.low * 100), Math.round(p.family.high * 100)];
		const one = p.family.count === 1;
		out.push(
			"",
			`*By meaning, ${plural(p.family.count, "note")} ${one ? "is" : "are"} close to it (${low === high ? `${high}%` : `${low}–${high}%`}) without standing out: ${one ? "it" : "each"} has ${MAX_RELATED} or more others about equally close. That is what notes made from one template look like (lectures from one slide deck, person notes): a family rather than relatives, so closeness by meaning is not given as a reason for ${one ? "it" : "them"}.*`,
		);
	}
	if (p.withheld > 0) out.push("", `*Left out ${plural(p.withheld, "note")} you turned down before; \`/garden-restore\` brings ${p.withheld === 1 ? "it" : "them"} back.*`);
	return out.join("\n");
}

function sentenceList(items: string[]): string {
	return items.length <= 1 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

/**
 * The edit for "Add these N to Related": one diff of `note` with a link to each of `others` as a
 * list item under its related section (`addRelatedLinks`: an existing Related, See also, … heading,
 * otherwise a new "## Related" at the end). Worked out from the notes as they are now: a note that
 * is gone, linked meanwhile or listed there already is skipped and named. Each link is its own
 * finding, so a rejected diff is remembered for every note it held.
 */
export async function planRelatedLinks(vault: VaultAccess, note: string, others: string[]): Promise<GardenPlan> {
	const skipped: string[] = [];
	if (!vault.exists(note)) return { changes: [], skipped: [`${link(note)}: the note is gone`] };
	const before = await vault.read(note);
	const linked = new Set(linkedNotes(vault, note));
	let text = before;
	const added: string[] = [];
	const findings: Finding[] = [];
	for (const other of others) {
		if (!vault.exists(other)) {
			skipped.push(`${link(other)}: the note is gone`);
			continue;
		}
		if (unlinkable(other)) {
			// Named without brackets: a link to such a note is exactly what does not work.
			skipped.push(`\`${noMd(other)}\`: its name contains a character a link cannot carry (# ^ [ ] |)`);
			continue;
		}
		if (linked.has(other)) {
			skipped.push(`${link(other)}: ${link(note)} links to it already`);
			continue;
		}
		const next = addRelatedLinks(text, [link(other)]);
		if (next === null) {
			skipped.push(`${link(note)}: the note ends inside a code block, so there is no safe place for the links`);
			break;
		}
		if (next === text) {
			skipped.push(`${link(other)}: it is listed there already`);
			continue;
		}
		text = next;
		added.push(link(other));
		findings.push({ key: relatedKey(note, other), label: `${link(other)} as related to ${link(note)}`, section: "related", note, related: other });
	}
	const changes: PlannedChange[] = added.length ? [{ tool: "edit_note", path: note, before, after: text, summary: `${note}: added ${sentenceList(added)} under its related links`, findings }] : [];
	return { changes, skipped };
}
