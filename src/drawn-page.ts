import { COMMAND, formulaAsWords, isLocal, isQuietDrawing, isQuietStyle, PLAIN_LANGUAGES, quietStyle, REACHES, REMOVED, showsFile } from "./safe-markdown";

/**
 * The second look at what the chat draws. safe-markdown.ts reads a reply as text and takes out what
 * would load something or be run, and it has to read it as Obsidian does. Should there be a way of
 * writing such a thing that it does not know, it shows here: Obsidian has made a page of the reply,
 * and nothing in that page has been loaded or given to another plugin yet, because this is
 * registered as the first of all post-processors. Here is nothing to be read in two ways.
 *
 * Neither of the two is there for the other's sake. A change to one must not count on the other.
 */

/** What the chat draws into. Every other page of Obsidian is left alone. */
const replies = new WeakSet<Node>();

export function isReply(el: HTMLElement): boolean {
	for (let n: Node | null = el; n; n = n.parentNode) if (replies.has(n)) return true;
	return false;
}

/** What was looked at since Obsidian was last asked to draw into it. */
const lookedAt = new WeakSet<Node>();

/** From now on what Obsidian draws into `el` is looked at. */
export function markReply(el: HTMLElement): void {
	replies.add(el);
	lookedAt.delete(el);
}

/**
 * The one thing that cannot be taken out of a finished page: up to Chrome 142 (Obsidian 1.12.7 and before) the picture
 * before a video is asked for while the element is being made (measured in e2e-obsidian/specs/drawn.e2e.ts). So its name
 * is made another one before Obsidian reads the text. How the text is to be read does not matter: the attribute has to
 * be written with this word and a "=" after it, between which only blanks and the ">" of a quote can stand.
 */
function withoutStills(text: string): string {
	return /<video/i.test(text) ? text.replace(/(^|[^\w-])(poster)(?=[\s>]*=)/gi, "$1$2\u200b") : text;
}

/**
 * Lets `draw` make the page of `text` in `el` while that stands in no window, and puts it back when the page was looked at.
 * A picture is only loaded when the program that is running has ended, but a frame at once where it stands in a window.
 */
export async function drawnApart(text: string, el: HTMLElement, draw: (text: string) => Promise<void>): Promise<void> {
	markReply(el);
	const place = el.ownerDocument.createComment("");
	el.replaceWith(place);
	try {
		const drawn = draw(withoutStills(text));
		// Obsidian draws and has it looked at in one go, and only what comes later (a picture, a drawing) has to be waited for.
		// So nobody sees that it was away. An Obsidian that takes a break in between is waited for here.
		if (!lookedAt.has(el)) await drawn;
		place.replaceWith(el);
		await drawn;
	} finally {
		place.replaceWith(el);
	}
}

/** Attributes from which a browser loads something, for a picture also when it stands in no page. */
const LOADS = ["src", "srcset", "poster", "data", "background", "xlink:href"];

/**
 * An element goes. Its addresses go first: a browser has already put a picture on the list of what to
 * load when it is made, and looks at its address again when the program that is running now has ended.
 */
function silence(el: Element): void {
	for (const e of [el, ...Array.from(el.querySelectorAll("*"))]) {
		for (const name of LOADS) e.removeAttribute(name);
		if (!/^(?:a|area)$/i.test(e.tagName)) e.removeAttribute("href");
	}
}

/** Obsidian shows this when the mouse is over a link, and what stands in it says nothing else. */
function showAddress(a: Element, address: string): void {
	a.setAttribute("aria-label", address);
	a.setAttribute("data-tooltip-position", "top");
	a.removeAttribute("title");
	for (const el of Array.from(a.querySelectorAll("[aria-label], [title]"))) for (const name of ["aria-label", "title"]) el.removeAttribute(name);
}

/** Text of a reply without the signs that the two looks put into it: a formula for a spreadsheet does not work with one in front. */
export function asWritten(text: string): string {
	return text.replace(/<\u200b/g, "<").replace(/\u200b(?=\s*\$?=)/g, "");
}

/**
 * Something of the chat is copied. What is pasted into a note is made of the page, and only a "code" becomes
 * code there: without this, `__name__` came out as "\_\_name\_\_". `chat`: the element with all messages.
 */
export function copyAsWritten(e: ClipboardEvent, chat: HTMLElement): void {
	const selection = chat.ownerDocument.getSelection();
	if (!e.clipboardData || e.defaultPrevented || !selection || selection.isCollapsed || selection.rangeCount === 0) return;
	const range = selection.getRangeAt(0);
	const words = selection.toString();
	let part: Node = range.cloneContents();
	let inCode = false;
	// With what it stands in: an item without its list is none.
	for (let n: Node | null = range.commonAncestorContainer; n && n !== chat && !replies.has(n); n = n.parentNode) {
		if (n.nodeType !== Node.ELEMENT_NODE) continue;
		if ((n as Element).classList.contains("lva-bubble")) break;
		inCode ||= n.nodeName === "SAMP" || n.nodeName === "CODE";
		const outer = n.cloneNode(false);
		outer.appendChild(part);
		part = outer;
	}
	const box = createDiv();
	box.appendChild(part);
	const code = box.querySelectorAll("samp");
	if (code.length === 0 && !words.includes("\u200b")) return;
	e.preventDefault();
	e.clipboardData.setData("text/plain", asWritten(words));
	// A part of one command is wanted as it is.
	if (inCode) return;
	for (const samp of Array.from(code)) samp.replaceWith(createEl("code", { text: samp.textContent ?? "" }));
	for (const button of Array.from(box.querySelectorAll("button"))) button.remove();
	e.clipboardData.setData("text/html", asWritten(box.innerHTML.replace(/&lt;\u200b/g, "&lt;")));
}

/** Obsidian's button to copy a code block was pressed. It keeps the text from when the page was made, signs and all; what is put in the clipboard after it counts. */
export function copyBlockAsWritten(e: MouseEvent): void {
	const button = (e.target as Element | null)?.closest(".copy-code-button");
	const words = button?.parentElement?.querySelector("code")?.textContent ?? "";
	if (asWritten(words) !== words) window.setTimeout(() => void navigator.clipboard.writeText(asWritten(words).replace(/\n$/, "")), 50);
}

/** Attributes whose address is loaded or sent something, some of them without a click. */
const ADDRESSES = /^(?:src|srcset|poster|background|data|action|formaction|ping|href|xlink:href)$/i;

/**
 * Makes the page of a reply harmless. `isNote`: whether an embed shows a note, with all that is in
 * it. Gives back what there was to do: nothing, when the first look has seen everything.
 */
export function quietPage(root: HTMLElement, isNote: (link: string) => boolean): string[] {
	lookedAt.add(root);
	const found: string[] = [];
	const link = (el: Element, href: string, cls: string, words: string) => {
		found.push(`${el.tagName.toLowerCase()} ${href}`);
		const a = createEl("a", { cls, text: words, attr: { href } });
		if (cls === "internal-link") a.setAttribute("data-href", href);
		else showAddress(a, href);
		silence(el);
		el.replaceWith(a);
	};
	for (const el of Array.from(root.querySelectorAll<HTMLElement>("*"))) {
		// (Gone with what it stood in.)
		if (!root.contains(el)) continue;
		const tag = el.tagName.toLowerCase();
		if (REMOVED.has(tag) || tag === "embed") {
			found.push(tag);
			silence(el);
			el.replaceWith(createEl("em", { text: `(${tag} removed)` }));
			continue;
		}
		const embed = el.classList.contains("internal-embed") ? (el.getAttribute("src") ?? "") : null;
		if (embed !== null && (!showsFile(embed) || isNote(embed))) {
			link(el, embed, "internal-link", el.getAttribute("alt") || embed);
			continue;
		}
		const media = Array.from(el.attributes).find((a) => /^(?:src|srcset|poster)$/i.test(a.name) && !(a.name === "srcset" ? a.value.split(/[\s,]+/) : [a.value]).every(isLocal));
		if (media) {
			const address = media.value.split(/[\s,]+/).find((u) => !isLocal(u)) ?? media.value;
			// Nothing but a page of the internet becomes something to click.
			link(el, /^https?:/i.test(address) ? address : "", "external-link", el.getAttribute("alt") || "image");
			continue;
		}
		for (const { name, value } of Array.from(el.attributes)) {
			const clicked = name === "href" && (tag === "a" || tag === "area");
			if (name === "style" && !isQuietStyle(value)) {
				found.push(`${tag} style`);
				const kept = /^style="(.*)"$/.exec(quietStyle(value))?.[1];
				if (kept) el.setAttribute(name, kept);
				else el.removeAttribute(name);
			} else if (/^on/i.test(name) || REACHES.test(name) || (/icon/i.test(name) && value.includes("<")) || (ADDRESSES.test(name) && !clicked && !isLocal(value))) {
				found.push(`${tag} ${name}`);
				el.removeAttribute(name);
			}
			// Where a link leads is seen before it is clicked, whatever its words say.
			else if (clicked && (!isLocal(value) || /^\s*[a-z][a-z0-9+.-]*:/i.test(value))) {
				showAddress(el, value);
			}
		}
	}
	// What is read as code or as a formula is judged when nothing in it changes any more: a link that took
	// the place of an embed brought words of its own.
	for (const el of Array.from(root.querySelectorAll<HTMLElement>("*"))) {
		if (!root.contains(el)) continue;
		const tag = el.tagName.toLowerCase();
		for (const cls of Array.from(el.classList)) {
			const language = /^language-(.*)/i.exec(cls)?.[1];
			if (language === undefined || PLAIN_LANGUAGES.has(language.toLowerCase()) || (language === "mermaid" && isQuietDrawing(el.textContent ?? ""))) continue;
			found.push(cls);
			el.classList.remove(cls);
		}
		if (el.classList.contains("math")) {
			const words = formulaAsWords(el.textContent ?? "");
			if (words !== el.textContent) {
				found.push("formula");
				el.textContent = words;
			}
		}
		// Plugins search for code in a line to put something in its place: Dataview for what starts with "=" (in
		// blocks too), others for "VIEW[…]" or "button-…". So it is not code to them, and looks the same. A block stays one,
		// for Obsidian gives those its colours and the button to copy: a sign without width keeps the "=" from being the first.
		if (tag === "code") {
			const words = el.textContent ?? "";
			const query = /^[\s\u200b]*\$?=/.test(words);
			const parted = words.trim().startsWith("\u200b");
			if (query && !parted) found.push("code");
			if (el.parentElement?.tagName === "PRE") {
				if (query && !parted) el.prepend("\u200b");
				continue;
			}
			el.replaceWith(createEl("samp", { text: words.replace(/^\s*\u200b/, "") }));
		}
	}
	const texts = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT);
	for (let n = texts.nextNode(); n; n = texts.nextNode()) {
		const words = (n.nodeValue ?? "").replace(COMMAND, "<\u200b");
		if (words === n.nodeValue) continue;
		found.push("command");
		n.nodeValue = words;
	}
	return found;
}
