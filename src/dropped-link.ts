import type { VaultAccess } from "./types";

/**
 * A note dragged from Obsidian's file explorer onto the message box arrives as an address
 * ("obsidian://open?vault=Notes&file=Projects%2FPlan"), which says nothing to a reader or to the model.
 * It becomes the link that `@` would have put in. Pure: the view reads the drop.
 */

/** Addresses taken from one drop at most. */
const MOST = 20;

/** The links for what was dropped, or null when it is anything else than files of this vault: then the drop is not ours to change. */
export function droppedLinks(text: string, vaultName: string, vault: Pick<VaultAccess, "fileAt">): string | null {
	const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
	if (lines.length === 0 || lines.length > MOST) return null;
	const links: string[] = [];
	for (const line of lines) {
		const path = /^obsidian:\/\/open\/?\?/i.test(line) ? fileOf(line, vaultName) : null;
		// Without its ending when it is a note. A file that is excluded is as good as not there.
		const file = path ? (vault.fileAt(`${path}.md`) ?? vault.fileAt(path)) : null;
		// (A link cannot hold these.)
		if (!file || /[[\]|#^]/.test(file)) return null;
		links.push(`[[${file.replace(/\.md$/i, "")}]]`);
	}
	return links.join(" ");
}

function fileOf(address: string, vaultName: string): string | null {
	try {
		const query = new URL(address).searchParams;
		return query.get("vault") === vaultName ? query.get("file") : null;
	} catch {
		return null;
	}
}
