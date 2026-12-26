import { applyChecks, type GardenChecks } from "./garden-checks";
import type { BrokenLink, GardenAction, GardenReport, GardenSection } from "./gardener";

/**
 * What /garden has learned from how you deal with its suggestions, kept in the plugin folder
 * (`garden-memory.json`) and never sent anywhere. Three kinds of evidence:
 *
 * - **Fixes you approve or turn down.** A fix whose diff you reject (the Reject button; closing
 *   the dialog says nothing) is not suggested again until you tell it to forget. An approved
 *   repoint teaches the folder rename behind it. A home turned down for an orphan is not proposed
 *   for that orphan again; the next-best one is. A note turned down as related to another
 *   ("/related") is not listed for that note again.
 * - **Fixes you make yourself between two runs.** The next run compares with the previous report:
 *   a broken link `[[Old/x]]` that now points at `New/x` teaches `Old → New`.
 * - **What you act on.** Sections you act on come first; a broken link, unlinked mention or
 *   duplicate you have seen in three reports without acting on moves behind the others of its
 *   section, so new findings come first (broken links with a new home still before those without).
 *   Orphans, stubs and inboxes are not counted.
 *
 * A learned rename only ever proposes a target: every change is still a diff you approve.
 */

export interface LearnedRename {
	/** Folder (vault path, no trailing slash) that links still name. */
	from: string;
	/** Folder those notes live in now. */
	to: string;
	/** How many fixes showed it. */
	evidence: number;
	/** Last seen, YYYY-MM-DD. */
	at: string;
}

export interface Dismissal {
	key: string;
	/** Readable form, for the chat. */
	label: string;
	at: string;
	/** For a turned-down mention link: the note whose name was mentioned. */
	target?: string;
	/**
	 * The rejected diff held several suggestions. Which of them the user objected to is not known,
	 * so such a dismissal never counts towards leaving a name out everywhere.
	 */
	grouped?: true;
}

/** After this many turned-down links to the same note's name, mentions of that name are no longer suggested anywhere. */
export const TARGET_DISMISS_AFTER = 2;

/**
 * A broken link, mention or duplicate listed in this many reports without being acted on goes behind
 * the others of its list. Among broken links that is within the links that have a new home and
 * within those that have none: the first group is always listed first.
 */
export const SEEN_BEFORE_LAST = 3;

/** What a report says when findings were moved back for that reason. */
export const MOVED_BACK = `Broken links, mentions and duplicates listed in ${SEEN_BEFORE_LAST} reports without being acted on come after the others in their list (broken links with a new home stay ahead of those without).`;

export const mentionTargetKey = (target: string): string => `mentions-target|${target}`;

/** A broken link of the previous report, with the notes of that name the note linked to already. */
export interface LastBroken {
	path: string;
	target: string;
	/**
	 * Notes with the name the broken link asks for that this note linked to when the report was made.
	 * Such a link is not a repair when the broken one disappears later.
	 */
	had?: string[];
}

export interface GardenMemory {
	version: 1;
	dismissed: Dismissal[];
	renames: LearnedRename[];
	sections: Partial<Record<GardenSection, { shown: number; acted: number }>>;
	/** Finding key → how many reports listed it. */
	seen: Record<string, number>;
	/** The findings of the previous report, to see what was fixed by hand before the next one. */
	/** `props`: links in the note's properties counted as well, which they did not before 0.17.1. */
	last?: { broken: LastBroken[]; mentions: { path: string; target: string; props?: true }[] };
}

export function emptyMemory(): GardenMemory {
	return { version: 1, dismissed: [], renames: [], sections: {}, seen: {} };
}

/** Reads a stored memory, dropping anything malformed instead of failing. */
export function parseMemory(raw: unknown): GardenMemory {
	const m = emptyMemory();
	if (!raw || typeof raw !== "object") return m;
	const r = raw as Partial<GardenMemory>;
	const str = (v: unknown): v is string => typeof v === "string" && v.length > 0;
	if (Array.isArray(r.dismissed))
		m.dismissed = r.dismissed
			// `broken|…` is how an unreleased build keyed a turned-down repoint: it hid the broken link itself, which nothing does any more.
			.filter((d) => d && str(d.key) && !d.key.startsWith("broken|"))
			.map((d) => ({ key: d.key, label: str(d.label) ? d.label : d.key, at: str(d.at) ? d.at : "", ...(str(d.target) ? { target: d.target } : {}), ...(d.grouped === true ? { grouped: true as const } : {}) }));
	if (Array.isArray(r.renames))
		m.renames = r.renames
			.filter((x) => x && str(x.from) && str(x.to) && x.from !== x.to)
			.map((x) => ({ from: x.from, to: x.to, evidence: Number.isFinite(x.evidence) && x.evidence > 0 ? Math.floor(x.evidence) : 1, at: str(x.at) ? x.at : "" }));
	if (r.sections && typeof r.sections === "object") {
		for (const [k, v] of Object.entries(r.sections)) {
			if (v && Number.isFinite(v.shown) && Number.isFinite(v.acted)) m.sections[k as GardenSection] = { shown: Math.max(0, v.shown), acted: Math.max(0, v.acted) };
		}
	}
	if (r.seen && typeof r.seen === "object") for (const [k, v] of Object.entries(r.seen)) if (Number.isFinite(v) && v > 0) m.seen[k] = v;
	if (r.last && Array.isArray(r.last.broken) && Array.isArray(r.last.mentions)) {
		const pair = (x: unknown): x is { path: string; target: string } => !!x && str((x as { path: unknown }).path) && str((x as { target: unknown }).target);
		m.last = {
			broken: (r.last.broken as unknown[]).filter(pair).map((x) => {
				const had = (x as { had?: unknown }).had;
				return { path: x.path, target: x.target, ...(Array.isArray(had) ? { had: had.filter(str) } : {}) };
			}),
			mentions: (r.last.mentions as unknown[]).filter(pair).map((x) => ({ path: x.path, target: x.target, ...((x as { props?: unknown }).props === true ? { props: true as const } : {}) })),
		};
	}
	return m;
}

/** A copy that shares nothing with `mem`: a report is worked out on one, and it is kept only when the report was shown. */
export function cloneMemory(mem: GardenMemory): GardenMemory {
	return parseMemory(JSON.parse(JSON.stringify(mem)));
}

export const brokenKey = (b: { path: string; target: string }): string => `broken|${b.path}|${b.target}`;
/** One proposed new home for one broken link. Turning it down withholds that proposal; the link stays listed as broken. */
export const repointKey = (b: { path: string; target: string }, to: string): string => `repoint|${b.path}|${b.target}|${to}`;
export const mentionKey = (m: { path: string; target: string }): string => `mentions|${m.path}|${m.target}`;
export const copyKey = (d: { a: string; b: string }): string => `duplicates|${d.a}|${d.b}`;
/** One proposed home for one orphan. Turning it down withholds that home; the orphan stays an orphan and the next-best home is proposed. */
export const orphanHomeKey = (orphan: string, home: string): string => `orphan-home|${orphan}|${home}`;
/** One note proposed as related to another ("/related"). Turning it down leaves that note out of the list for that note; the others are still proposed. */
export const relatedKey = (note: string, other: string): string => `related|${note}|${other}`;

const noMd = (p: string) => p.replace(/\.md$/i, "");
const dirOf = (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");
const baseOf = (p: string) => p.slice(p.lastIndexOf("/") + 1);

/**
 * Learns `Old → New` from one fix: a link to `Old/<name>` that now points at `New/<name>`.
 * Nothing is learned when the names differ or the folder is the same, nor from a move out of or
 * into the vault root: a rename is kept as two folder names, and the root has none (a stored one
 * would be dropped when the memory is read back, after the chat had announced it). Returns true
 * when learned.
 */
export function learnRename(mem: GardenMemory, fromTarget: string, toPath: string, today: string): boolean {
	const from = noMd(fromTarget);
	const to = noMd(toPath);
	const a = dirOf(from);
	const b = dirOf(to);
	if (!a || !b || a === b || baseOf(from).toLowerCase() !== baseOf(to).toLowerCase()) return false;
	const existing = mem.renames.find((r) => r.from === a && r.to === b);
	if (existing) {
		existing.evidence++;
		existing.at = today;
	} else {
		mem.renames.push({ from: a, to: b, evidence: 1, at: today });
	}
	return true;
}

/**
 * Takes back the evidence of one approved repoint that was undone afterwards: the fix was the
 * wrong one, so it must not go on proposing that folder for other links. A rename with no support
 * left is dropped. No dismissal is added: undoing is not the Reject button, and the link may still
 * belong there. Returns true when a rename lost evidence.
 */
export function unlearnRename(mem: GardenMemory, fromTarget: string, toPath: string): boolean {
	const a = dirOf(noMd(fromTarget));
	const b = dirOf(noMd(toPath));
	const rn = mem.renames.find((r) => r.from === a && r.to === b);
	if (!rn) return false;
	if (--rn.evidence <= 0) mem.renames = mem.renames.filter((r) => r !== rn);
	return true;
}

/**
 * Compares the previous report with this one: a broken link that is gone because the note now
 * links to a note of the same name elsewhere was repointed by hand, which teaches the rename.
 * `current` is the vault as it is now, before anything is cut or left out, so a finding that only
 * fell off the end of a list is not taken for a fixed one. `linksNow(path)` gives a note's links
 * now: the target as written and the file it resolves to.
 *
 * Only a link that was not in the note at the previous report counts (deleting a dead link next to
 * a link to another course's note of the same name repairs nothing). A rename is learned only from
 * a link written with its folder (`[[New/x]]`): a bare `[[x]]` says nothing about which folder was
 * meant when several notes share the name; and not when the new links name two folders.
 *
 * `skip` leaves a kind of finding out of it: its check is turned off (garden-checks), and a check
 * that is off teaches nothing. `current` is then still the whole vault, so a link that is only no
 * longer reported is not taken for one that was fixed.
 */
export function learnFromVault(
	mem: GardenMemory,
	current: GardenReport,
	linksNow: (path: string) => { raw: string; to: string }[],
	today: string,
	skip: { broken?: boolean; mentions?: boolean } = {},
): { fixed: number; renames: string[] } {
	let fixed = 0;
	const renames: string[] = [];
	const last = mem.last;
	if (!last) return { fixed, renames };
	const stillBroken = new Set(current.broken.map(brokenKey));
	for (const b of skip.broken ? [] : last.broken) {
		if (stillBroken.has(brokenKey(b))) continue;
		const name = baseOf(noMd(b.target)).toLowerCase();
		const had = new Set(b.had ?? []);
		const now = linksNow(b.path).filter((l) => baseOf(noMd(l.to)).toLowerCase() === name && !had.has(l.to));
		if (now.length === 0) continue;
		fixed++;
		acted(mem, "broken");
		const explicit = now.filter((l) => l.raw.includes("/"));
		if (explicit.length === 0 || new Set(explicit.map((l) => dirOf(noMd(l.to)))).size !== 1) continue;
		const to = explicit[0].to;
		const known = mem.renames.some((r) => r.from === dirOf(noMd(b.target)) && r.to === dirOf(noMd(to)));
		if (learnRename(mem, b.target, to, today) && !known) renames.push(`links to \`${dirOf(noMd(b.target))}/…\` now belong in \`${dirOf(noMd(to))}/…\``);
	}
	const stillMentioned = new Set(current.mentions.map(mentionKey));
	for (const m of skip.mentions ? [] : last.mentions) {
		// One that an older version listed can have had its link in the properties all along.
		if (!m.props || stillMentioned.has(mentionKey(m))) continue;
		if (linksNow(m.path).some((l) => l.to === m.target)) {
			fixed++;
			acted(mem, "mentions");
		}
	}
	return { fixed, renames };
}

/** What `learnAndApply` needs from the vault. */
export interface LinkSource {
	getMetadata(path: string): { links: string[] };
	fileAt(path: string): string | null;
	linkTarget(link: string, source: string): string | null;
}

/**
 * A note's links as written and where each goes in Obsidian. Asked of the plugin's vault, so a note or a target in an excluded folder
 * is not there: nothing is learned from one.
 */
export function linksOf(vault: LinkSource, path: string): { raw: string; to: string }[] {
	const out: { raw: string; to: string }[] = [];
	for (const link of vault.getMetadata(path).links) {
		const raw = (link.split("#")[0] ?? "").split("|")[0]?.trim() ?? "";
		if (!raw) continue;
		const to = vault.linkTarget(raw, path);
		if (to) out.push({ raw, to });
	}
	return out;
}

/**
 * The whole learning step for one /garden run: learn from fixes made by hand since the last
 * report, apply what is known to the fresh report, and record the result as shown. Returns the
 * report to show, the section order, and what to say about it in the chat (nothing is hidden silently).
 *
 * `raw` should be the report before its lists are cut to length and `cut` the cutting: a finding
 * you turned down then does not take the place of one you have not seen.
 *
 * `checks` are the checks the user left on (all of them when omitted). The findings of one that is
 * off are taken out after the memory was applied (a broken link is "moved" once it has a new home,
 * a learned one too) and before the cut. They are not shown, not counted as seen, and nothing is
 * learned from them; what the memory already holds about them stays, for when the check is on again.
 */
export function learnAndApply(
	mem: GardenMemory,
	raw: GardenReport,
	vault: LinkSource,
	today: string,
	cap: number,
	baseOrder: GardenSection[],
	cut: (r: GardenReport) => GardenReport = (r) => r,
	checks?: GardenChecks,
): { report: GardenReport; order: GardenSection[]; said: string[] } {
	const said: string[] = [];
	const links = (p: string) => linksOf(vault, p);
	// A link fixed by hand now points at a note of the same name elsewhere, which is what makes it a
	// moved link: such fixes are learned from while that check is on.
	const since = learnFromVault(mem, raw, links, today, checks ? { broken: !checks.moved, mentions: !checks.mentions } : {});
	if (since.fixed > 0) said.push(`Since the last report you fixed ${since.fixed} of its findings yourself.`);
	for (const r of since.renames) said.push(`Learned from your fixes: ${r}.`);
	const { report, visible, whole, said: applied } = applyLearned(mem, raw, (p) => vault.fileAt(p) !== null, cap, cut, checks);
	said.push(...applied);
	const order = sectionOrder(mem, baseOrder);
	// The order is something the memory applied too, so the report says it. Only when it can be seen:
	// among the sections that have findings, and in a list that holds both kinds of finding.
	const filled = (list: GardenSection[]) => list.filter((s) => report[s].length > 0);
	if (filled(order).some((s, i) => s !== filled(baseOrder)[i])) said.push("The sections are in the order of how often you act on their findings.");
	const movedBack = <T>(list: T[], key: (x: T) => string): boolean => {
		const old = list.filter((x) => (mem.seen[key(x)] ?? 0) >= SEEN_BEFORE_LAST).length;
		return old > 0 && old < list.length;
	};
	// Asked of the uncut lists, and before this report is counted: that is what was sorted. The broken
	// links are asked per group, since a link with a new home is listed before one without whatever
	// its count (`applyMemory`): a link seen three times that still leads the list was not moved.
	const withHome = visible.broken.filter((b) => b.suggestion);
	const without = visible.broken.filter((b) => !b.suggestion);
	if (movedBack(withHome, brokenKey) || movedBack(without, brokenKey) || movedBack(visible.mentions, mentionKey) || movedBack(visible.duplicates, copyKey)) said.push(MOVED_BACK);
	// The counts are pruned against the uncut report: a finding that fell behind the cut still exists.
	// So does one whose check is off: its count is kept for when the check is on again.
	const existing = checks ? { ...whole, mentions: checks.mentions ? whole.mentions : raw.mentions, duplicates: checks.duplicates ? whole.duplicates : raw.duplicates } : whole;
	noteShown(mem, report, cap, links, existing);
	return { report, order, said };
}

/**
 * What the memory does to a fresh report, and what to say about it. Nothing is recorded and `mem`
 * is left as it is: `learnAndApply` does the recording for a /garden report, and the check of one
 * note or folder (garden-scope.ts) applies what was learned without counting as a report.
 *
 * `report` is what to show, `visible` the same before `cut`, and `whole` the report with the
 * memory applied but before the checks that are off were taken out.
 */
export function applyLearned(
	mem: GardenMemory,
	raw: GardenReport,
	exists: (path: string) => boolean,
	cap: number,
	cut: (r: GardenReport) => GardenReport = (r) => r,
	checks?: GardenChecks,
): { report: GardenReport; visible: GardenReport; whole: GardenReport; said: string[] } {
	const said: string[] = [];
	// The broken links all go through the memory, whatever is checked: which of the two checks one
	// belongs to is only known once it has, or has been refused, a new home.
	const wanted = checks ? { ...applyChecks(raw, checks), broken: raw.broken } : raw;
	const applied = applyMemory(wanted, mem, exists);
	const visible = checks ? applyChecks(applied.report, checks) : applied.report;
	const report = cut(visible);
	// Counted among the findings the chat lists, so the sentence is about what can be seen.
	const learned = report.broken.slice(0, cap).filter((b) => b.learned).length;
	if (learned > 0) said.push(`${learned} broken link${learned === 1 ? " has" : "s have"} a new home suggested from your earlier fixes.`);
	const { hidden } = applied;
	// A link whose new home was turned down has none, so it is listed only with that check on.
	const withheld = checks && !checks.ghost ? 0 : applied.withheld;
	if (hidden > 0) said.push(`Left out ${hidden} suggestion${hidden === 1 ? "" : "s"} you turned down before; \`/garden-restore\` brings ${hidden === 1 ? "it" : "them"} back.`);
	if (withheld > 0) said.push(`${withheld} broken link${withheld === 1 ? " is" : "s are"} listed without the new home you turned down for ${withheld === 1 ? "it" : "them"}; \`/garden-restore\` brings ${withheld === 1 ? "it" : "them"} back.`);
	return { report, visible, whole: applied.report, said };
}

function acted(mem: GardenMemory, section: GardenSection): void {
	const s = (mem.sections[section] ??= { shown: 0, acted: 0 });
	s.acted++;
}

/**
 * The section a button belongs to when using it is the whole of acting on it: the three that hand
 * over to the model or to "Process my daily notes". The mechanical fixes are counted per approved
 * diff instead (`recordDecision`), so they return null here.
 *
 * For the orphans that is "Ask the model about the N without a home" only. "Suggest links for
 * orphans" shows a proposal and changes nothing, so the chat does not record it; the links it
 * proposes are counted per approved diff like the other mechanical fixes.
 */
export function sectionOfButton(action: GardenAction): GardenSection | null {
	switch (action) {
		case "inboxes":
			return "inboxes";
		case "orphans":
			return "orphans";
		case "review-similar":
			return "duplicates";
		default:
			return null;
	}
}

/** Records that a section's button was used. Returns false for a button that is counted by its diffs. */
export function recordButton(mem: GardenMemory, action: GardenAction): boolean {
	const section = sectionOfButton(action);
	if (!section) return false;
	acted(mem, section);
	return true;
}

/**
 * Applies what was learned to a fresh report: suggestions you turned down are left out, a broken
 * link without a known new home gets one from a learned rename when that note exists, and within
 * the broken links, mentions and duplicates those you have already seen in three reports go last
 * (orphans, stubs and inboxes are not counted; a broken link with a new home stays before one
 * without, so a seen link goes last within its own group). `exists` checks a vault path.
 *
 * A broken link is never left out: turning down a repoint says the proposed note is the wrong one,
 * not that the link works. It stays listed, without that proposal (`withheld`). Nothing is cut to
 * length here, so what is left out makes room for the next finding.
 */
export function applyMemory(r: GardenReport, mem: GardenMemory, exists: (path: string) => boolean): { report: GardenReport; hidden: number; withheld: number; learned: number } {
	const dismissed = new Set(mem.dismissed.map((d) => d.key));
	let hidden = 0;
	const keep = <T>(list: T[], key: (x: T) => string): T[] =>
		list.filter((x) => {
			const out = dismissed.has(key(x));
			if (out) hidden++;
			return !out;
		});
	let learned = 0;
	let withheld = 0;
	const renames = [...mem.renames].sort((x, y) => y.evidence - x.evidence || y.from.length - x.from.length);
	const broken: BrokenLink[] = r.broken.map((b) => {
		let refused = false;
		if (b.suggestion) {
			if (!dismissed.has(repointKey(b, b.suggestion))) return b;
			refused = true;
		}
		const target = noMd(b.target);
		let placed: BrokenLink | null = null;
		for (const rn of renames) {
			if (!target.startsWith(`${rn.from}/`)) continue;
			const moved = `${rn.to}${target.slice(rn.from.length)}`;
			const found = exists(`${moved}.md`) ? `${moved}.md` : exists(moved) ? moved : null;
			if (!found) continue;
			if (dismissed.has(repointKey(b, found))) {
				refused = true;
				continue;
			}
			placed = { path: b.path, target: b.target, suggestion: found, learned: true };
			break;
		}
		if (placed) {
			learned++;
			return placed;
		}
		if (refused) withheld++;
		return { path: b.path, target: b.target };
	});
	const bySeen = <T>(list: T[], key: (x: T) => string): T[] =>
		list
				.map((x, i) => ({ x, i, s: (mem.seen[key(x)] ?? 0) >= SEEN_BEFORE_LAST ? 1 : 0 }))
			.sort((p, q) => p.s - q.s || p.i - q.i)
			.map((p) => p.x);
	const mentions = keep(r.mentions, mentionKey).filter((m) => {
		const out = dismissed.has(mentionTargetKey(m.target));
		if (out) hidden++;
		return !out;
	});
	const report: GardenReport = {
		...r,
		broken: bySeen(broken, brokenKey).sort((x, y) => Number(!x.suggestion) - Number(!y.suggestion)),
		mentions: bySeen(mentions, mentionKey),
		duplicates: bySeen(keep(r.duplicates, copyKey), copyKey),
	};
	return { report, hidden, withheld, learned };
}

/** Sections in the order to show them: the ones you act on most first; unknown ones keep their place. */
export function sectionOrder(mem: GardenMemory, base: GardenSection[]): GardenSection[] {
	const score = (s: GardenSection) => {
		const v = mem.sections[s];
		return v && v.shown >= 2 ? (v.acted + 1) / (v.shown + 2) : 0.5;
	};
	return base
		.map((s, i) => ({ s, i, score: score(s) }))
		.sort((a, b) => b.score - a.score || a.i - b.i)
		.map((x) => x.s);
}

/**
 * Records that a report was shown: the listed findings (`cap` per section) count as seen, and it
 * becomes "last". `linksNow` (a note's links) is kept per broken link where the note already links
 * to a note of that name, so the next run can tell a repair from a link that was always there.
 *
 * `all` is the report before its lists were cut to length. The counts are kept for every finding in
 * it: one that was listed three times goes to the end of its list and may fall behind the cut, and
 * forgetting its count there would bring it back to the top in the report after.
 */
export function noteShown(mem: GardenMemory, r: GardenReport, cap: number, linksNow?: (path: string) => { raw: string; to: string }[], all: GardenReport = r): void {
	const listed: [GardenSection, string[]][] = [
		["broken", r.broken.slice(0, cap).map(brokenKey)],
		["mentions", r.mentions.slice(0, cap).map(mentionKey)],
		["duplicates", r.duplicates.slice(0, cap).map(copyKey)],
		["orphans", r.orphans.slice(0, cap)],
		["stubs", r.stubs.slice(0, cap).map((s) => s.path)],
		["inboxes", r.inboxes.slice(0, cap).map((i) => i.path)],
	];
	for (const [section, keys] of listed) {
		if (keys.length === 0) continue;
		const s = (mem.sections[section] ??= { shown: 0, acted: 0 });
		s.shown++;
		for (const k of keys) if (section === "broken" || section === "mentions" || section === "duplicates") mem.seen[k] = (mem.seen[k] ?? 0) + 1;
	}
	mem.last = {
		broken: r.broken.map((b) => {
			const name = baseOf(noMd(b.target)).toLowerCase();
			const had = (linksNow?.(b.path) ?? []).filter((l) => baseOf(noMd(l.to)).toLowerCase() === name).map((l) => l.to);
			return { path: b.path, target: b.target, ...(had.length ? { had } : {}) };
		}),
		mentions: r.mentions.map((m) => ({ path: m.path, target: m.target, props: true as const })),
	};
	// Keep the counts of findings that still exist; a fixed one need not be remembered.
	const live = new Set([...all.broken.map(brokenKey), ...all.mentions.map(mentionKey), ...all.duplicates.map(copyKey)]);
	for (const k of Object.keys(mem.seen)) if (!live.has(k)) delete mem.seen[k];
}

/** One suggestion inside a proposed change, so that what is done with the change can be learned from. */
export interface Finding {
	key: string;
	label: string;
	/** "related" for a link of "/related": it belongs to no section of the report, so approving it counts for none. */
	section: GardenSection | "related";
	/** The note the suggestion is about (the one the diff changes; for a copy, the copy). */
	note: string;
	/** Repoints: the link's old target and the path it now points at. */
	from?: string;
	to?: string;
	/** Mention links: the note whose name is linked. */
	target?: string;
	/**
	 * Links for orphans: the orphan the note is proposed as the home of. Not `target`: a turned-down
	 * home says that note is the wrong place, nothing about the orphan's name, so it must not count
	 * towards leaving mentions of that name out everywhere.
	 */
	orphan?: string;
	/** Related notes: the note proposed as related to `note`. Not `target`, for the same reason. */
	related?: string;
}

/**
 * Records what you did with one proposed change.
 *
 * - `"reject"` (the Reject button): its suggestions are not made again. For a repoint that is the
 *   proposed new home, not the broken link. When the diff held one suggestion, the rejection also
 *   counts against the rename it came from, and once links to the same note's name were turned
 *   down in TARGET_DISMISS_AFTER notes, mentions of that name are not suggested anywhere. A diff
 *   with several suggestions does neither: which of them was wrong is not known.
 * - `"closed"` (Esc, the X, a click outside the dialog): nothing is learned. The dialog was left,
 *   which is also how a batch is stopped for now; it is not a verdict on the suggestion.
 * - `"approve"`: the section counts as acted on, repoints teach the rename behind them, and the
 *   findings leave the previous report, so the next run does not take them for fixes made by hand.
 *
 * Returns how many suggestions are now left out and the names left out everywhere.
 */
export function recordDecision(mem: GardenMemory, change: { findings?: Finding[]; tool?: string }, decision: "approve" | "reject" | "closed", today: string): { dismissed: number; targetsDismissed: string[] } {
	const targetsDismissed: string[] = [];
	const findings = change.findings ?? [];
	if (decision === "closed") return { dismissed: 0, targetsDismissed };
	const single = findings.length === 1;
	let dismissed = 0;
	for (const f of findings) {
		if (decision === "reject") {
			const before = mem.dismissed.find((d) => d.key === f.key);
			if (!before) {
				mem.dismissed.push({ key: f.key, label: f.label, at: today, ...(f.target ? { target: f.target } : {}), ...(single ? {} : { grouped: true as const }) });
				dismissed++;
			} else if (single) {
				// Turned down on its own now: it counts in full.
				delete before.grouped;
			}
			if (!single) continue;
			// A turned-down repoint counts against the rename it came from; a rename with no support left is dropped.
			if (f.from && f.to) {
				const rn = mem.renames.find((r) => r.from === dirOf(noMd(f.from ?? "")) && r.to === dirOf(noMd(f.to ?? "")));
				if (rn && !before && --rn.evidence <= 0) mem.renames = mem.renames.filter((r) => r !== rn);
			}
			if (f.section === "mentions" && f.target) {
				const all = mentionTargetKey(f.target);
				const turnedDown = mem.dismissed.filter((d) => d.target === f.target && d.key !== all && !d.grouped).length;
				if (turnedDown >= TARGET_DISMISS_AFTER && !mem.dismissed.some((d) => d.key === all)) {
					mem.dismissed.push({ key: all, label: `every mention of [[${noMd(f.target)}]]`, at: today, target: f.target });
					targetsDismissed.push(f.target);
				}
			}
			continue;
		}
		// A link of "/related" is no finding of the report: no section is acted on by approving it.
		if (f.section === "related") continue;
		// A copy is acted on when it is removed. The diffs before that only repoint the links to it,
		// and carry the same finding so that rejecting one of them can be learned from.
		if (!(f.section === "duplicates" && change.tool === "edit_note")) acted(mem, f.section);
		if (f.from && f.to) learnRename(mem, f.from, f.to, today);
		if (mem.last) {
			if (f.section === "broken") mem.last.broken = mem.last.broken.filter((b) => !(b.path === f.note && b.target === f.from));
			if (f.section === "mentions") mem.last.mentions = mem.last.mentions.filter((m) => !(m.path === f.note && m.target === f.target));
		}
	}
	return { dismissed, targetsDismissed };
}

/**
 * A diff of a report button was not approved: records it and returns what the chat says about it.
 * `closed` is a dialog left without a choice, from which nothing is learned (and the chat says
 * that too, so the user knows the suggestion comes back and how to turn it down for good).
 */
export function learnFromRefusal(mem: GardenMemory, change: { path: string; findings?: Finding[] }, closed: boolean, today: string): string[] {
	const findings = change.findings ?? [];
	if (findings.length === 0) return [];
	const note = `[[${noMd(change.path)}]]`;
	if (closed) {
		recordDecision(mem, change, "closed", today);
		return [`You closed the change to ${note} without choosing, so nothing was learned from it and it will be suggested again. The Reject button turns a suggestion down for good.`];
	}
	const { dismissed, targetsDismissed } = recordDecision(mem, change, "reject", today);
	const out: string[] = [];
	const n = findings.length;
	const what = findings[0]?.section === "broken" ? (n === 1 ? "that new home for the link in" : `those ${n} new homes for the links in`) : n === 1 ? "the change to" : `the ${n} changes to`;
	// For a copy the diff may be a note that links to it: the suggestion turned down is removing the copy, so that is named.
	const copies = findings[0]?.section === "duplicates" ? `removing ${findings.map((f) => `[[${noMd(f.note)}]]`).join(", ")} as ${n === 1 ? "a copy" : "copies"}` : null;
	// For an orphan the suggestion turned down is this note as its home; another home may still be proposed.
	const homes = findings[0]?.section === "orphans" ? `${note} as the home of ${findings.map((f) => `[[${noMd(f.orphan ?? f.note)}]]`).join(", ")}` : null;
	// For "/related" it is those notes as related to this one; other notes are still proposed for it.
	const related = findings[0]?.section === "related" ? `${findings.map((f) => `[[${noMd(f.related ?? f.note)}]]`).join(", ")} as related to ${note}` : null;
	if (dismissed > 0) out.push(`I will not suggest ${copies ?? homes ?? related ?? `${what} ${note}`} again; \`/garden-restore\` brings back what you turned down.`);
	for (const target of targetsDismissed) out.push(`You have turned down links to [[${noMd(target)}]] in ${TARGET_DISMISS_AFTER} notes, so mentions of it are no longer suggested anywhere.`);
	return out;
}

/** Forgets everything learned: turned-down suggestions, learned renames, counts and the last report. */
export function forgetAll(mem: GardenMemory): void {
	delete mem.last;
	Object.assign(mem, emptyMemory());
}

/**
 * Takes back one dismissal, or all of them when `key` is omitted; learned renames and the counts
 * stay. Returns how many were taken back.
 */
export function forgetDismissal(mem: GardenMemory, key?: string): number {
	const before = mem.dismissed.length;
	mem.dismissed = key ? mem.dismissed.filter((d) => d.key !== key) : [];
	return before - mem.dismissed.length;
}

/** Forgets the previous report, so the next one has nothing to compare with (learning was turned off meanwhile). Returns whether there was one. */
export function dropBaseline(mem: GardenMemory): boolean {
	if (!mem.last) return false;
	delete mem.last;
	return true;
}

/**
 * Drops what was learned about notes in folders that are excluded now. The excluded folders are a
 * boundary for everything the plugin does: what the memory holds about them is neither applied nor
 * named in the chat (which the model reads), so it is not kept either. `excluded` is asked about
 * every path a learned thing names. Returns how many entries went.
 */
export function pruneExcluded(mem: GardenMemory, excluded: (path: string) => boolean): number {
	// A key is its kind followed by the paths it is about.
	const keyExcluded = (key: string) => key.split("|").slice(1).some((p) => p.length > 0 && excluded(p));
	let dropped = 0;
	const filter = <T>(list: T[], out: (x: T) => boolean): T[] => {
		const kept = list.filter((x) => !out(x));
		dropped += list.length - kept.length;
		return kept;
	};
	mem.dismissed = filter(mem.dismissed, (d) => keyExcluded(d.key) || (d.target !== undefined && excluded(d.target)));
	mem.renames = filter(mem.renames, (r) => excluded(r.from) || excluded(r.to));
	for (const k of Object.keys(mem.seen)) {
		if (!keyExcluded(k)) continue;
		delete mem.seen[k];
		dropped++;
	}
	if (mem.last) {
		mem.last.broken = filter(mem.last.broken, (b) => excluded(b.path) || excluded(b.target)).map((b) => (b.had ? { ...b, had: b.had.filter((p) => !excluded(p)) } : b));
		mem.last.mentions = filter(mem.last.mentions, (m) => excluded(m.path) || excluded(m.target));
	}
	return dropped;
}

/** One line per thing learned, for the chat. Empty when nothing was learned. */
export function describeMemory(mem: GardenMemory): string[] {
	const out: string[] = [];
	for (const r of mem.renames) out.push(`Links to \`${r.from}/…\` belong in \`${r.to}/…\` (seen in ${r.evidence} fix${r.evidence === 1 ? "" : "es"}).`);
	const everywhere = mem.dismissed.filter((d) => d.key.startsWith("mentions-target|"));
	for (const d of everywhere) out.push(`Not suggesting links for ${d.label}.`);
	const single = mem.dismissed.length - everywhere.length;
	if (single > 0) out.push(`${single} suggestion${single === 1 ? "" : "s"} you turned down ${single === 1 ? "is" : "are"} left out of reports.`);
	// What was acted on, or an order that has already left the default (`sectionOrder`, `applyMemory`).
	// A choice counts before it moves anything: it is used from the section's second report on, so
	// forgetting it changes a later report and "nothing was learned" would be false.
	const ordered = Object.values(mem.sections).some((s) => s !== undefined && (s.acted > 0 || s.shown >= 2)) || Object.values(mem.seen).some((n) => n >= SEEN_BEFORE_LAST);
	if (ordered) out.push("The order of the report's sections and findings, from what you acted on and what you left alone.");
	return out;
}

/**
 * What "/garden-forget" answers, from what `describeMemory` said before the memory was cleared.
 * `plain` is for a notice, which shows the text as it is: no backticks, and the list on its own lines.
 */
export function forgetMessage(was: string[], plain = false): string {
	const text =
		was.length === 0
			? "There was nothing to forget: `/garden` has not learned anything from your choices yet."
			: ["Forgotten. The next `/garden` report starts fresh. This is what it had learned:", ...(plain ? [] : [""]), ...was.map((l) => `- ${l}`)].join("\n");
	return plain ? text.replace(/`/g, "") : text;
}

/** What "/garden-restore" answers: `count` turned-down suggestions were taken back. */
export function restoreMessage(count: number): string {
	if (count === 0) return "There is nothing to bring back: no suggestion of `/garden` is being left out.";
	return `${count} turned-down suggestion${count === 1 ? " is" : "s are"} back in the next \`/garden\` report. The folder renames it learned are kept.`;
}
