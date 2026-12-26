import { Prose, unlinkable } from "./gardener";
import { propertiesLength } from "./note-lines";
import type { NoteInfo } from "./types";

/**
 * "Suggest concept links for this note": which existing concept or topic notes a note (a lecture,
 * say) talks about, proposed as one diff: the first plain mention of each becomes a wikilink, notes
 * it is close to by meaning but never names go under "## Related concepts", and optionally the
 * concepts are recorded as `parent` or `child` link properties, the shape Branching Table of
 * Contents reads, so the same concept collects lectures from every course under it.
 * Pure: no Obsidian, no model.
 */

export type ConceptProperty = "none" | "parent" | "child";

export interface ConceptSuggestion {
	path: string;
	/** "mentioned": the note names it in its prose; "related": close by meaning only. */
	kind: "mentioned" | "related";
	/** Offset and text of the first plain mention (kind "mentioned"). */
	mention?: { at: number; text: string };
	/** Similarity for "related" ones. */
	score?: number;
}

/** Folders whose notes count as concept notes unless the user says otherwise. */
export const DEFAULT_CONCEPT_FOLDERS = ["Concepts", "Topics"];

/** Whether a note is a concept/topic note: in a concept folder, tagged #concept/#topic, or `type: concept|topic`. */
export function isConceptNote(n: NoteInfo, folders: string[], meta?: { tags?: string[]; frontmatter?: Record<string, unknown> }): boolean {
	const lower = n.path.toLowerCase();
	if (folders.some((f) => {
		const p = f.trim().replace(/^\/+|\/+$/g, "").toLowerCase();
		return p && (lower.startsWith(p + "/") || lower.includes("/" + p + "/"));
	})) return true;
	if (meta?.tags?.some((t) => /^#?(concept|topic)s?$/i.test(t))) return true;
	const type = meta?.frontmatter?.type ?? meta?.frontmatter?.category;
	return typeof type === "string" && /^(concept|topic)s?$/i.test(type.trim());
}

/** Names a concept note goes by: its file name and its `aliases`, 4+ characters, no dates. */
export function conceptNames(n: NoteInfo, aliases: unknown): string[] {
	const out = [n.basename];
	if (Array.isArray(aliases)) for (const a of aliases) if (typeof a === "string") out.push(a);
	if (typeof aliases === "string") out.push(...aliases.split(","));
	return Array.from(new Set(out.map((s) => s.trim()))).filter((s) => s.length >= 4 && !/^\d{4}-\d{2}-\d{2}/.test(s));
}

/** Link targets the note already has (lower case, without .md and subpaths; both the full path and the name). */
function existingLinks(content: string): Set<string> {
	const out = new Set<string>();
	for (const m of content.matchAll(/\[\[([^\]|#]+)/g)) {
		const t = m[1].trim().replace(/\.md$/i, "").toLowerCase();
		out.add(t);
		out.add(t.split("/").pop() ?? t);
	}
	for (const m of content.matchAll(/^[^\S\r\n]*(?:parent|child|children|up|related)\s*:.*$/gim)) for (const l of m[0].matchAll(/\[\[([^\]|#]+)/g)) out.add(l[1].trim().toLowerCase());
	return out;
}

/**
 * Concept notes the note mentions (longest names first, so "Gradient Descent" wins over "Gradient"),
 * then up to `maxRelated` notes `related` ranks close by meaning that it neither mentions nor links.
 */
export function suggestConcepts(
	current: { path: string; content: string },
	concepts: { note: NoteInfo; names: string[] }[],
	related: { path: string; score: number }[] = [],
	maxRelated = 5,
): ConceptSuggestion[] {
	const prose = new Prose(current.content);
	const linked = existingLinks(current.content);
	const out: ConceptSuggestion[] = [];
	const candidates = concepts
		.flatMap((c) => c.names.map((name) => ({ c, name })))
		.sort((a, b) => b.name.length - a.name.length);
	for (const { c, name } of candidates) {
		const target = c.note.path.replace(/\.md$/i, "").toLowerCase();
		// Taken out also when it gets no link: "Descent" is not mentioned by "Gradient Descent". (None can lead to a note "C#".)
		const at = prose.take({ name, exact: false })[0];
		if (at === undefined || c.note.path === current.path || unlinkable(c.note.path) || out.some((o) => o.path === c.note.path) || linked.has(target) || linked.has(c.note.basename.toLowerCase())) continue;
		out.push({ path: c.note.path, kind: "mentioned", mention: { at, text: current.content.slice(at, at + name.length) } });
	}
	const conceptPaths = new Set(concepts.map((c) => c.note.path));
	for (const r of [...related].sort((a, b) => b.score - a.score)) {
		if (out.filter((o) => o.kind === "related").length >= maxRelated) break;
		if (r.path === current.path || !conceptPaths.has(r.path) || unlinkable(r.path) || out.some((o) => o.path === r.path)) continue;
		const target = r.path.replace(/\.md$/i, "").toLowerCase();
		if (linked.has(target) || linked.has(target.split("/").pop() ?? target)) continue;
		out.push({ path: r.path, kind: "related", score: r.score });
	}
	return out;
}

function noMd(p: string): string {
	return p.replace(/\.md$/i, "");
}

/** Wikilink to a note: [[Path]] when the words are its path, else [[Path|words]]. */
function linkFor(path: string, text?: string): string {
	const target = noMd(path);
	return !text || text === target ? `[[${target}]]` : `[[${target}|${text}]]`;
}

/**
 * The items of a YAML value that stands on the line of its key, each as it is written: "[a, 'b, c']", or one
 * value alone. Null for what is not that simple, a list in a list above all.
 */
function inlineItems(value: string): string[] | null {
	if (/^(?:""|''|~|null)$/i.test(value)) return [];
	if (!value.startsWith("[")) return /^[|>&*!{]/.test(value) ? null : [value];
	// "[[A]], [[B]]" is no list to YAML, but people write it, and Obsidian shows the links.
	const bare = /^\[\[[^[\]\n]*\]\](?:[\s,]*\[\[[^[\]\n]*\]\])*$/.test(value);
	const inner = bare ? value : value.endsWith("]") ? value.slice(1, -1) : null;
	const items = Array.from((inner ?? "").matchAll(/"(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|\[\[[^[\]\n]*\]\]|[^,\s](?:[^,]*[^,\s])?/g), (m) => m[0]);
	return inner === null || items.some((i) => !/^(?:"[^]*"|'[^]*'|\[\[[^[\]]*\]\]|[^[\]{}]*)$/.test(i)) ? null : items;
}

/**
 * Sets a frontmatter property to a list of wikilinks (a YAML block list of quoted links, which Obsidian
 * shows as a link property). What it already has stays as it is written: its links, and what is no link.
 * Adds a frontmatter block when the note has none.
 */
export function setLinkProperty(content: string, key: string, links: string[]): string {
	const nl = content.includes("\r\n") ? "\r\n" : "\n";
	const lines = content.split(/\r?\n/);
	if (!links.length) return content;
	const quote = (l: string) => `"${l.replace(/"/g, '\\"')}"`;
	if (propertiesLength(content) === 0) return ["---", `${key}:`, ...links.map((l) => `  - ${quote(l)}`), "---", ...lines].join(nl);
	const end = lines.findIndex((l, i) => i > 0 && /^---[ \t]*$/.test(l));
	const keyRe = new RegExp(`^${key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*:(.*)$`);
	const at = lines.findIndex((l, i) => i > 0 && i < end && keyRe.test(l));
	/** The items there are: whole lines, of which some may belong to the one above. */
	let items: string[] = [];
	/** What stands behind the key or its value: "parent: # the course". */
	let remark = "";
	let stop = at + 1;
	if (at > 0) {
		// The lines below the key that are its value: those set in, and items at the margin ("- a").
		// (A remark at the margin may stand between them, or belong to what comes next.)
		for (let i = stop; i < end && /^(?:\s|-(?:\s|$)|#|$)/.test(lines[i]); i++) if (lines[i].trim() && !lines[i].startsWith("#")) stop = i + 1;
		const below = lines.slice(at + 1, stop);
		const written = keyRe.exec(lines[at])![1].trim();
		// (One right behind the key is a remark to its end, whatever signs it has: "parent: # the course's notes".)
		remark = written.startsWith("#") ? written : (/\s(#[^"'\]]*)$/.exec(written)?.[1] ?? "");
		const inline = written.slice(0, written.length - remark.length).trim();
		if (inline && remark && below.length) return content;
		const value = [inline, ...below.map((l) => l.trim())].join(" ").trim();
		if (inline) {
			const alone = inlineItems(value);
			if (alone === null) return content;
			items = alone.map((i) => `  - ${i}`);
		} else if (!value || /^\s*-(?:\s|$)/.test(below.find((l) => l.trim() && !l.trim().startsWith("#")) ?? "-")) items = below;
		// Neither a list nor a value: properties within this one. There is no place for a link.
		else return content;
	}
	// A link without quotes is a list in a list to YAML, and an item without words (from a template) is none.
	items = items.map((l) => l.replace(/^(\s*-\s+)(\[\[[^\]"]*\]\])\s*$/, (_, mark: string, link: string) => mark + quote(link))).filter((l, i) => !/^\s*-\s*$/.test(l) || /^\s+[^\s-]/.test(items[i + 1] ?? ""));
	const target = (l: string) => l.replace(/^\[\[|\]\]$/g, "").replace(/[|#].*$/, "").replace(/\\"/g, '"').replace(/''/g, "'").trim().toLowerCase();
	const there = new Set(items.flatMap((l) => Array.from(l.matchAll(/\[\[[^\]]{1,1000}\]\]/g), (m) => target(m[0]))));
	const mark = /^\s*-\s+/.exec(items.find((l) => /^\s*-\s/.test(l)) ?? "")?.[0] ?? "  - ";
	for (const l of links) {
		if (there.has(target(l))) continue;
		there.add(target(l));
		items.push(mark + quote(l));
	}
	lines.splice(at > 0 ? at : end, at > 0 ? stop - at : 0, `${key}:${remark && " "}${remark}`, ...items);
	return lines.join(nl);
}

/** Adds links under a "## Related concepts" heading (created at the end when missing), skipping ones already there. */
export function addRelatedSection(content: string, paths: string[], heading = "Related concepts"): string {
	if (!paths.length) return content;
	const nl = content.includes("\r\n") ? "\r\n" : "\n";
	const lines = content.split(/\r?\n/);
	const at = lines.findIndex((l) => new RegExp(`^#{1,6}\\s+${heading}\\s*$`, "i").test(l));
	const items = paths.map((p) => `- ${linkFor(p)}`);
	if (at < 0) return `${content.trimEnd()}${nl}${nl}## ${heading}${nl}${nl}${items.join(nl)}${nl}`;
	let end = at + 1;
	while (end < lines.length && !/^#{1,6}\s/.test(lines[end])) end++;
	let insert = end;
	while (insert > at + 1 && !lines[insert - 1].trim()) insert--;
	const have = lines.slice(at, end).join("\n").toLowerCase();
	const fresh = items.filter((i) => !have.includes(i.toLowerCase()));
	lines.splice(insert, 0, ...fresh);
	return lines.join(nl);
}

/** The note with the chosen suggestions applied: mentions linked in place, related ones listed, and the property set. */
export function applyConceptLinks(content: string, chosen: ConceptSuggestion[], property: ConceptProperty): string {
	let out = content;
	const mentions = chosen.filter((c) => c.kind === "mentioned" && c.mention).sort((a, b) => b.mention!.at - a.mention!.at);
	for (const c of mentions) {
		const { at, text } = c.mention!;
		if (out.slice(at, at + text.length) !== text) continue;
		out = out.slice(0, at) + linkFor(c.path, text) + out.slice(at + text.length);
	}
	out = addRelatedSection(out, chosen.filter((c) => c.kind === "related").map((c) => c.path));
	if (property !== "none" && chosen.length) out = setLinkProperty(out, property, chosen.map((c) => `[[${noMd(c.path)}]]`));
	return out;
}
