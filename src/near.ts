import { CARD_SNIPPET_CHARS, readablePassage } from "./found";
import { LEGACY_SUGGESTIONS_NOTE, dailyNoteTest } from "./gardener";
import type { NearNote } from "./index";
import { unlinkable } from "./orphan-homes";
import { snippetNear } from "./search";
import type { FoundKind, VaultAccess } from "./types";

/**
 * "Related notes" in the sidebar: the notes closest to the open one, beside it while the user
 * writes. By meaning when the embedding index holds the vault, otherwise by the telling words two
 * notes share, which needs no model at all. Unlike "/related" (related.ts), which proposes links
 * and so names a note only when it stands out, this is a list to look through: the closest are
 * shown in order, with how close they are, and the user judges. Pure: no Obsidian imports.
 */

/** How many notes the panel lists. */
export const NEAR_ROWS = 10;

export interface NearRow {
	path: string;
	/** The heading the closest passage is under; "" for none. */
	heading: string;
	crumb: string;
	snippet: string;
	/** How close by meaning, in percent; null for a list made by words, which has no such scale. */
	percent: number | null;
	/** By words: the telling words both notes have. */
	shared: string[];
	/** One of the two links to the other already. */
	linked: boolean;
}

export interface NearList {
	/** The note the list is for. */
	note: string;
	kind: FoundKind;
	rows: NearRow[];
}

/** What the panel does not list: daily notes, the conventions note, the user's prompts, and a note no link can point to. */
export function nearSkip(opts: { dailyFolder?: string; conventions?: string | null; promptsFolder?: string }): (path: string) => boolean {
	const isDaily = dailyNoteTest(opts.dailyFolder);
	const prompts = (opts.promptsFolder ?? "").trim().replace(/^\/+|\/+$/g, "");
	return (path) => isDaily(path) || path === opts.conventions || path === LEGACY_SUGGESTIONS_NOTE || (prompts !== "" && path.startsWith(`${prompts}/`)) || unlinkable(path);
}

/** The notes this one links to and the ones that link to it. */
export function linkedWith(vault: Pick<VaultAccess, "getMetadata" | "resolve">, note: string): Set<string> {
	const meta = vault.getMetadata(note);
	const out = new Set(meta.backlinks);
	for (const raw of meta.links) {
		const target = (raw.split("#")[0] ?? "").split("|")[0]?.trim() ?? "";
		const to = target ? vault.resolve(target) : null;
		if (to) out.add(to);
	}
	out.delete(note);
	return out;
}

export function nearList(note: string, kind: FoundKind, found: NearNote[], linked: ReadonlySet<string>): NearList {
	return {
		note,
		kind,
		rows: found.map((n) => ({
			path: n.path,
			heading: n.heading,
			crumb: n.crumb,
			// The part of the passage with the shared words; by meaning there are none, and it begins at its start.
			snippet: snippetNear(readablePassage(n.text), n.shared ?? [], CARD_SNIPPET_CHARS),
			percent: kind === "meaning" ? Math.round(n.score * 100) : null,
			shared: n.shared ?? [],
			linked: linked.has(n.path),
		})),
	};
}

/**
 * What a link made over a selection shows: the selected words, when they can stand in a link and
 * are not the note's name anyway. Null when the text is to stay as it is, with the link after it.
 */
export function linkAlias(selection: string, name: string): { alias?: string } | null {
	const text = selection.trim();
	if (!text) return {};
	if (text !== selection || /[\n\r|[\]]/.test(text)) return null;
	return text === name ? {} : { alias: text };
}
