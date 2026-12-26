import type { VaultAccess } from "./types";

/**
 * The notes that the links and embeds of `note` lead to, each once and `note` itself left out. The one
 * place where that is worked out: of two notes with one name Obsidian takes the one nearer to the note
 * with the link, so a link can only be followed together with the note it stands in.
 */
export function linkedNotes(vault: Pick<VaultAccess, "getMetadata" | "linkTarget">, note: string): string[] {
	const out = new Set<string>();
	for (const link of vault.getMetadata(note).links) {
		const to = vault.linkTarget(link, note);
		if (to && to !== note && /\.md$/i.test(to)) out.add(to);
	}
	return Array.from(out);
}
