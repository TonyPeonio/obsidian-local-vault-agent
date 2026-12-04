import type { GardenReport } from "./gardener";

/**
 * The checks of /garden that can be turned off, each on by default. A vault can have orphans or
 * links to notes that were never written on purpose; a report that lists them every time never
 * says "clean", and the findings that matter get lost among them.
 *
 * A check that is off is left out of everything: its findings are not listed, not counted, get no
 * button and are not recorded in what /garden learned (garden-memory). Nothing is deleted by
 * turning one off, and every report names what it did not check, so nothing is hidden silently.
 *
 * The broken links are two checks. A link whose note or file is somewhere else now ("moved") can be
 * repaired with one click; a link to something that is nowhere in the vault ("ghost") is often
 * meant: a note still to be written.
 */
export type GardenCheck = "moved" | "ghost" | "inboxes" | "mentions" | "duplicates" | "orphans" | "stubs";

/** Every check, in the order the report's sections come in. */
export const GARDEN_CHECKS: GardenCheck[] = ["moved", "ghost", "inboxes", "mentions", "duplicates", "orphans", "stubs"];

export type GardenChecks = Record<GardenCheck, boolean>;

export function allChecksOn(): GardenChecks {
	return { moved: true, ghost: true, inboxes: true, mentions: true, duplicates: true, orphans: true, stubs: true };
}

/**
 * The stored choice, read forgivingly: only an explicit `false` turns a check off. Settings saved
 * before the checks existed, a check added in a later version and a damaged value all mean "on".
 */
export function normalizeChecks(raw: unknown): GardenChecks {
	const out = allChecksOn();
	if (!raw || typeof raw !== "object") return out;
	for (const c of GARDEN_CHECKS) if ((raw as Partial<Record<GardenCheck, unknown>>)[c] === false) out[c] = false;
	return out;
}

/** The checks that are off, in report order. */
export function checksOff(checks: GardenChecks): GardenCheck[] {
	return GARDEN_CHECKS.filter((c) => !checks[c]);
}

/** Which of the two broken-link checks a link belongs to: with a suggested new home (a learned one too) it moved. */
export function brokenCheck(b: { suggestion?: string }): "moved" | "ghost" {
	return b.suggestion ? "moved" : "ghost";
}

/**
 * The report without the findings of the checks that are off. A new object; `r` is left as it is.
 * Asked before the lists are cut to length, so a finding that is not wanted does not take the
 * place of one that is.
 */
export function applyChecks(r: GardenReport, checks: GardenChecks): GardenReport {
	return {
		...r,
		broken: checks.moved && checks.ghost ? r.broken : r.broken.filter((b) => checks[brokenCheck(b)]),
		inboxes: checks.inboxes ? r.inboxes : [],
		mentions: checks.mentions ? r.mentions : [],
		duplicates: checks.duplicates ? r.duplicates : [],
		orphans: checks.orphans ? r.orphans : [],
		stubs: checks.stubs ? r.stubs : [],
	};
}

/** The checks that have a finding among those the chat lists (`cap` per section), for the "Don't check these" buttons. */
export function checksWithFindings(r: GardenReport, cap: number): GardenCheck[] {
	const broken = new Set(r.broken.slice(0, cap).map(brokenCheck));
	const has: Record<GardenCheck, boolean> = {
		moved: broken.has("moved"),
		ghost: broken.has("ghost"),
		inboxes: r.inboxes.length > 0,
		mentions: r.mentions.length > 0,
		duplicates: r.duplicates.length > 0,
		orphans: r.orphans.length > 0,
		stubs: r.stubs.length > 0,
	};
	return GARDEN_CHECKS.filter((c) => has[c]);
}

/** How a check is named in a sentence, and the short name to say in the chat to turn it off or on. */
const NAMES: Record<GardenCheck, { label: string; say: string }> = {
	moved: { label: "moved links", say: "moved links" },
	ghost: { label: "links to notes that do not exist", say: "ghost links" },
	inboxes: { label: "daily inboxes", say: "inboxes" },
	mentions: { label: "unlinked mentions", say: "mentions" },
	duplicates: { label: "duplicates", say: "duplicates" },
	orphans: { label: "orphans", say: "orphans" },
	stubs: { label: "stubs", say: "stubs" },
};

export function checkLabel(check: GardenCheck): string {
	return NAMES[check].label;
}

/** The names of several checks; the two kinds of broken link together are "broken links". */
function names(checks: GardenCheck[], kind: "label" | "say"): string[] {
	const both = checks.includes("moved") && checks.includes("ghost");
	const out: string[] = [];
	for (const c of GARDEN_CHECKS) {
		if (!checks.includes(c)) continue;
		if (both && c === "ghost") continue;
		out.push(both && c === "moved" ? "broken links" : NAMES[c][kind]);
	}
	return out;
}

function sentenceList(items: string[], last = "and"): string {
	return items.length <= 1 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} ${last} ${items[items.length - 1]}`;
}

/** The checks that are on, as the clean report names them ("no broken links, orphans or stubs"); "" when none is on. */
export function checkedList(checks: GardenChecks): string {
	const broken = checks.moved && checks.ghost ? "broken links" : checks.moved ? "moved links" : checks.ghost ? "links to notes that do not exist" : null;
	const items = [broken, checks.orphans ? "orphans" : null, checks.mentions ? "unlinked mentions" : null, checks.stubs ? "stubs" : null, checks.inboxes ? "full inboxes" : null, checks.duplicates ? "duplicates" : null];
	return sentenceList(
		items.filter((x): x is string => x !== null),
		"or",
	);
}

/**
 * The same for the check of one note ("no broken links, not an orphan and not a stub"); "" when
 * none of the checks that apply to a single note is on. No note is asked about its inbox here, and
 * a daily note is never an orphan or a stub to /garden, so those are not named for one. `exact`:
 * without the semantic index only exact copies are found.
 */
export function checkedNoteList(checks: GardenChecks, opts: { daily?: boolean; exact?: boolean } = {}): string {
	const broken = checks.moved && checks.ghost ? "no broken links" : checks.moved ? "no moved links" : checks.ghost ? "no links to notes that do not exist" : null;
	const items = [
		broken,
		checks.mentions ? "no unlinked mentions" : null,
		checks.orphans && !opts.daily ? "not an orphan" : null,
		checks.stubs && !opts.daily ? "not a stub" : null,
		checks.duplicates ? `not ${opts.exact ? "an exact" : "a"} copy of another note` : null,
	];
	return sentenceList(items.filter((x): x is string => x !== null));
}

/**
 * The line every report carries while a check is off: what was not looked at, and how to bring it
 * back. Longer under a clean report, where it is the only thing left to read; "" when all are on.
 */
export function notCheckedLine(off: GardenCheck[], clean: boolean): string {
	if (off.length === 0) return "";
	const what = `Not checked, as you asked: ${names(off, "label").join(", ")}.`;
	const say = `"check ${names(off, "say")[0]} again"`;
	const one = off.length === 1 || (off.length === 2 && off.includes("moved") && off.includes("ghost"));
	return clean ? `${what} Say ${say} or see Settings → Agent to turn ${one ? "it" : "one"} back on.` : `${what} Say ${say} to turn ${one ? "it" : "one"} back on.`;
}

/** What a message in the chat asks for: these checks off, or on again. */
export interface CheckRequest {
	on: boolean;
	checks: GardenCheck[];
}

/** What each check is called in a message. Matched against a whole item of the list, never inside a sentence. */
const SYNONYMS: [RegExp, GardenCheck[]][] = [
	[/^broken links?$/, ["moved", "ghost"]],
	[/^(?:moved links?|(?:broken )?links? that (?:have )?moved|links? to moved (?:notes?|files?))$/, ["moved"]],
	[
		/^(?:(?:ghost|dead|unresolved|missing|dangling) links?|(?:ghost|missing) notes?|links? to (?:notes?|files?) that (?:do not|don't|dont) exist|links? to (?:missing|nonexistent|non-existent) (?:notes?|files?)|links? to nowhere)$/,
		["ghost"],
	],
	// The plural only: "check my inbox again" and "check my daily inbox again" are about the user's own notes, and that is for the model.
	[/^(?:daily |full |daily note )?inboxes$/, ["inboxes"]],
	[/^(?:unlinked )?mentions?$/, ["mentions"]],
	// Few names on purpose: "ignore short notes" or "don't list similar notes" is an everyday instruction to the model.
	[/^(?:duplicates?(?: notes?)?|copies)$/, ["duplicates"]],
	[/^(?:(?:orphans?|orphaned)(?: notes?)?|unlinked notes?)$/, ["orphans"]],
	[/^(?:stubs?(?: notes?)?|empty notes?)$/, ["stubs"]],
];

function checksNamed(item: string): GardenCheck[] | null {
	const name = item
		.trim()
		.replace(/^(?:about |for )?(?:all )?(?:the |my |any |those |these )?/, "")
		.trim();
	for (const [pattern, checks] of SYNONYMS) if (pattern.test(name)) return checks;
	return null;
}

/** The checks a list like "orphans, stubs or ghost links" names; null as soon as one item is not a check. */
function checksListed(list: string): GardenCheck[] | null {
	// The whole of it first: "links to notes that don't exist" is one name, whatever words it holds.
	const whole = checksNamed(list);
	if (whole) return whole;
	const found = new Set<GardenCheck>();
	for (const item of list.split(/\s*,\s*(?:(?:and|or|nor)\s+)?|\s+(?:and|or|nor)\s+|\s*&\s*/)) {
		const checks = checksNamed(item);
		if (!checks) return null;
		for (const c of checks) found.add(c);
	}
	return found.size ? GARDEN_CHECKS.filter((c) => found.has(c)) : null;
}

const NOT = "(?:do not|don't|dont)";
const CHECKING = "(?:checking(?: for)?|reporting|showing(?: me)?|listing|flagging|looking for)";
const CHECK = "(?:check(?: for)?|report|show(?: me)?|list|flag|look for)";

/** "I don't care about …", "stop checking …", "ignore …", "don't show …": the rest of the message is the list. */
const TURN_OFF: RegExp[] = [
	new RegExp(`^i (?:${NOT}|no longer) care (?:about|for) (.+)$`),
	new RegExp(`^i ${NOT} (?:want|need) (?:to (?:see|hear about|know about|be told about)|you to ${CHECK}) (.+)$`),
	new RegExp(`^(?:stop|quit) (?:${CHECKING}|telling me about|caring about) (.+)$`),
	/^ignore (.+)$/,
	new RegExp(`^(?:${NOT}|never) (?:${CHECK}|tell me about) (.+)$`),
];

/** "check … again", "I care about … again", "show … again", "stop ignoring …". */
const TURN_ON: RegExp[] = [
	new RegExp(`^${CHECK} (.+) again$`),
	/^i (?:do )?care about (.+?)(?: again| after all| now)?$/,
	new RegExp(`^(?:start|resume) ${CHECKING} (.+?)(?: again)?$`),
	/^stop ignoring (.+)$/,
	new RegExp(`^${NOT} ignore (.+)$`),
];

/** Words after the list that change nothing about what is asked. A bare "in the report" is not among them: that can be a note the agent is writing. */
const TAIL = /(?:,? (?:please|thanks|thank you)|,? (?:in|from) (?:the |my )?(?:\/?garden(?: report)?|vault suggestions|vault report)|,? (?:anymore|any more|any longer|from now on|ever again|at all|either))$/;

/**
 * Reads a chat message as "leave these checks out" or "check these again", or returns null, and
 * then the message goes to the model as any other. It is deliberately strict: the whole message
 * has to be such a statement, a phrase from the short lists above followed by names of checks and
 * nothing else. A question that only contains "orphan" or "ignore" ("why do I have so many orphan
 * notes?", "ignore the previous answer") is a question for the model; taking one of those for a
 * setting would change the reports and leave the question unanswered.
 */
export function parseCheckRequest(text: string): CheckRequest | null {
	if (text.length > 200 || text.includes("\n")) return null;
	let s = text
		.trim()
		.toLowerCase()
		.replace(/[’‘`]/g, "'")
		.replace(/["“”*]/g, "")
		.replace(/\s+/g, " ")
		.trim();
	s = s.replace(/^(?:ok(?:ay)?|please|and|also)[, ]+/, "");
	// Only a request may end in a question mark ("can you stop checking stubs?"); "ignore orphans?" asks something.
	const asked = /^(?:can|could|would|will) you (?:please )?/.exec(s);
	if (asked) s = s.slice(asked[0].length).replace(/\?+$/, "");
	s = s.replace(/[.!]+$/, "").trim();
	for (let before = ""; before !== s; ) {
		before = s;
		s = s.replace(TAIL, "").trim();
	}
	if (!s || s.includes("?")) return null;
	for (const pattern of TURN_ON) {
		const m = pattern.exec(s);
		const checks = m ? checksListed(m[1]) : null;
		if (checks) return { on: true, checks };
	}
	for (const pattern of TURN_OFF) {
		const m = pattern.exec(s);
		// "don't show duplicates again" turns them off: "again" is about being shown.
		const checks = m ? checksListed(m[1].replace(/ again$/, "")) : null;
		if (checks) return { on: false, checks };
	}
	return null;
}

/** `checks` with `which` turned on or off. A new object, and whether anything changed. */
export function withChecks(checks: GardenChecks, which: GardenCheck[], on: boolean): { checks: GardenChecks; changed: boolean } {
	const next = { ...checks };
	let changed = false;
	for (const c of which) {
		if (next[c] === on) continue;
		next[c] = on;
		changed = true;
	}
	return { checks: next, changed };
}

/** The one line the chat answers with: what is off or on now, and how to take it back. */
export function checkChangeReply(which: GardenCheck[], on: boolean, changed: boolean): string {
	const what = sentenceList(names(which, "label"));
	const say = sentenceList(names(which, "say"));
	const them = names(which, "label").length === 1 && !(which.includes("moved") && which.includes("ghost")) ? "it" : "them";
	if (on) {
		const head = changed ? `Okay. \`/garden\` checks ${what} again` : `\`/garden\` already checks ${what}`;
		return `${head}; run it for a report. Say "I don't care about ${say}" or use Settings → Agent to leave ${them} out.`;
	}
	const head = changed ? `Okay. \`/garden\` leaves out ${what} from now on, and each report says so` : `\`/garden\` already leaves out ${what}`;
	return `${head}. Nothing it learned was removed. Say "check ${say} again" or use Settings → Agent to turn ${them} back on.`;
}

/** What "/garden-checks" answers: every check with a few words on what it finds, and whether it is on. */
export function describeChecks(checks: GardenChecks): string {
	const about: Record<GardenCheck, string> = {
		moved: "Moved links: a broken link whose note or file is somewhere else now",
		ghost: 'Links to notes that do not exist ("ghost links"): a broken link with no note or file to point it at',
		inboxes: "Daily inboxes: capture sections of daily notes that filled up",
		mentions: "Unlinked mentions: a note's name written in another note without a link",
		duplicates: "Duplicates: the same text in two notes",
		orphans: "Orphans: notes with no links in or out",
		stubs: "Stubs: notes with almost no content",
	};
	return [
		"**What `/garden` checks**",
		"",
		...GARDEN_CHECKS.map((c) => `- ${about[c]} — ${checks[c] ? "on" : "**off**"}`),
		"",
		'Say "I don\'t care about orphans" to leave a check out and "check orphans again" to bring it back, or use the toggles under Settings → Agent.',
	].join("\n");
}
