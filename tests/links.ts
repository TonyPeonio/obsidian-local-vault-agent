/**
 * Which links a note has and where they lead, by the rules of Obsidian 1.16.2 (written down after
 * reading how it does it, and checked against it). Both stand-ins for the vault use this: `FakeVault`
 * in fakes.ts and the app in ui/app.ts. A stand-in that is kinder than Obsidian hides mistakes, so do
 * not make a test pass by loosening a rule here.
 */

const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);
const folderOf = (path: string) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");

/** All files by their name with its ending, in small letters. */
export type Names = Map<string, string[]>;

export function byName(paths: Iterable<string>): Names {
	const out: Names = new Map();
	for (const p of paths) {
		const name = nameOf(p).toLowerCase();
		const list = out.get(name);
		if (list) list.push(p);
		else out.set(name, [p]);
	}
	return out;
}

/**
 * The file a link in `source` leads to, or null. By name alone it finds a file wherever it lies; of
 * several the one with exactly that path, then one in the folder of the note with the link (or below
 * it), then the one with the shortest path.
 */
export function linkedFile(names: Names, link: string, source = ""): string | null {
	const target = link.split("#")[0];
	if (target === "") return source || null;
	let path = target.toLowerCase();
	let found = nameOf(path).includes(".") ? names.get(nameOf(path)) : undefined;
	if (!found) {
		path += ".md";
		found = names.get(nameOf(path));
	}
	if (!found) return null;
	if (nameOf(path) === path && found.length === 1) return found[0];
	const exactly = () => found.find((f) => f.toLowerCase() === path) ?? null;
	let folder = folderOf(source).toLowerCase();
	if (/^\.\.?\//.test(path)) {
		if (path.startsWith("./../")) path = path.slice(2);
		if (path.startsWith("./")) path = path.slice(2);
		for (; path.startsWith("../"); path = path.slice(3)) folder = folderOf(folder);
		if (folder) path = `${folder}/${path}`;
		if (exactly()) return exactly();
	}
	path = path.replace(/^\//, "");
	if (exactly()) return exactly();
	if (target.startsWith("/")) return null;
	const rank = (f: string) => (f.toLowerCase().startsWith(folder) ? 0 : 1);
	return found.filter((f) => f.toLowerCase().endsWith(path)).sort((a, b) => rank(a) - rank(b) || a.length - b.length)[0] ?? null;
}

export interface FoundLink {
	/** What it leads to, with a heading, without the words shown for it. */
	link: string;
	embed: boolean;
	/** It is the value of a property. */
	property: boolean;
}

/** The links of a note: "[[…]]" and "[words](…)", not those in code, and in the properties only where one is the whole value. */
export function linksIn(text: string): FoundLink[] {
	const out: FoundLink[] = [];
	const front = /^---\n([\s\S]*?)\n---(?=\n|$)/.exec(text);
	const add = (body: string, property: boolean) => {
		for (const m of body.matchAll(/(!?)(?:\[\[([^\]|]+?)(?:\\?\|[^\]]*)?\]\]|\[[^\]]*\]\((?:<([^<>\n]+)>|([^\s()]+(?:\([^\s()]*\)[^\s()]*)*))(?:\s+(?:"[^"]*"|'[^']*'))?\))/g)) {
			let link = m[2] ?? m[3] ?? m[4];
			if (m[2] === undefined) {
				if (/^[a-z][a-z0-9+.-]*:/i.test(link)) continue;
				try {
					link = decodeURI(link);
				} catch {
					// a "%" that is only a percent sign
				}
			}
			if (link.trim()) out.push({ link: link.replace(/[\u00a0\u202f]/g, " ").trim().normalize("NFC"), embed: m[1] === "!", property });
		}
	};
	for (const line of front?.[1].split("\n") ?? []) {
		// One value in quotes, or a list of them.
		for (const m of line.matchAll(/(?:^|[:,[]|- )\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^']|'')*)')\s*(?=$|[,\]])/g)) {
			const value = m[1] !== undefined ? m[1].replace(/\\(.)/g, "$1") : m[2].replace(/''/g, "'");
			if (/^(?:\[\[.*\]\]|\[.*\))$/.test(value)) add(value, true);
		}
	}
	const body = text.slice(front?.[0].length ?? 0).replace(/^( {0,3})(```|~~~)[^\n]*\n[\s\S]*?(?:\n {0,3}\2[^\n]*|$(?![\s\S]))/gm, "").replace(/(`+)(?!`)[^\n]*?[^`]\1(?!`)/g, "");
	add(body, false);
	return out;
}
