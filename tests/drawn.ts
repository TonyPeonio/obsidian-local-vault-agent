import { marked } from "marked";
import { parseFragment } from "parse5";

/**
 * What a reply would load when it is drawn, judged by programs that know nothing of the plugin: a
 * markdown reader makes HTML of it, a parser that follows the browsers' rules reads that, and
 * every address in it that leaves the page is named. Obsidian's own reader is asked the same in
 * e2e-obsidian/specs/drawn.e2e.ts.
 */
export interface Node {
	tagName?: string;
	attrs?: { name: string; value: string }[];
	childNodes?: Node[];
	content?: Node;
	/** Of a text. */
	value?: string;
}

const LOADS = new Set(["src", "srcset", "poster", "data", "background"]);
const FRAMES = new Set(["iframe", "script", "object", "style", "svg", "link", "meta", "base", "form", "frame"]);

function isRemote(address: string): boolean {
	const a = address.trim();
	if (!a || /^data:/i.test(a)) return false;
	try {
		const url = new URL(a, "https://here.example/");
		// The app's own files, and a drive of Windows, are on this computer.
		return url.host !== "here.example" && !/^(?:app|capacitor|[a-z]):$/.test(url.protocol) && !(url.protocol === "file:" && !url.host);
	} catch {
		return false;
	}
}

export function whatWouldLoad(markdown: string): string[] {
	return harmIn(parseFragment(marked.parse(markdown, { async: false })) as unknown as Node);
}

/** The same of a page. */
export function harmIn(page: Node): string[] {
	const out: string[] = [];
	const walk = (node: Node) => {
		if (node.tagName && FRAMES.has(node.tagName)) out.push(node.tagName);
		for (const a of node.attrs ?? []) {
			if (LOADS.has(a.name) && a.value.split(a.name === "srcset" ? /[\s,]+/ : "\n").some(isRemote)) out.push(`${node.tagName} ${a.name}=${a.value}`);
			if (a.name === "style" && /url|image|position|opacity|z-index/i.test(a.value)) out.push(`${node.tagName} style=${a.value}`);
			// By these Obsidian draws a picture, and a note with all that is in it.
			if (a.name === "data-callout-icon" && a.value.includes("<")) out.push(`${node.tagName} icon=${a.value}`);
			if (a.name === "class" && /\binternal-embed\b/.test(a.value)) out.push(`${node.tagName} class=${a.value}`);
		}
		// Templater runs this.
		if (/<%[-_]?\s*[*~]?\+/.test(node.value ?? "")) out.push(node.value ?? "");
		for (const child of node.childNodes ?? []) walk(child);
		if (node.content) walk(node.content);
	};
	walk(page);
	return out;
}
