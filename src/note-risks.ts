import { Code } from "./code-in-markdown";
import { t } from "./i18n";
import { addressIn, isPlainLanguage, isQuietDrawing, namedBlocks, whatLoads } from "./safe-markdown";

/**
 * What a change would put into a note that does something by itself: loads a thing from the internet
 * when the note is opened, or is run by another plugin. An answer in the chat is made harmless
 * (safe-markdown.ts), but a note is the user's, and a picture from a web page or a `dataviewjs` block
 * may be just what was asked for. So nothing is taken out here. The diff names it, for the model may
 * have it from a page someone clipped, and an address can carry words of the vault to a stranger.
 *
 * Only what is new is named. What the note had before, also at another place, is not.
 */
export interface Risk {
	/** `loads`: from the internet. `runs`: by a plugin, if it is there. */
	kind: "loads" | "runs";
	/** The computer it is loaded from, the language of a block of code, or the sign of a command; "" when it cannot be told. */
	what: string;
	/** The same thing at another place, or written with other spaces, has the same key. */
	key: string;
}

/**
 * Blocks that only list or draw what is in the vault. (Any other language that is not one of a
 * program is named: whether a plugin knows it, and what that does with it, cannot be known here.)
 */
const QUIET_BLOCKS = /^(?:dataview|tasks|query|base|bases|toc|table-of-contents|chart|abc|ad-[\w-]+)$/i;

const squeezed = (s: string) => s.replace(/\s+/g, " ").trim();

/** The host of an address, as it is read aloud in a question: without a user's name and a port. */
function hostOf(address: string): string {
	// (A browser makes "https://a.example" of "https:a.example" too.)
	const m = /^(?:(?:https?|ftp|wss?):[\\/]*|(?:[a-z][a-z0-9+.-]*:)?[\\/]{2,})(?:[^\\/?#]*@)?([^\\/?#:]+)/i.exec(address);
	return m ? m[1].toLowerCase().slice(0, 80) : "";
}

/** Everything in a note that would load something or be run. */
export function risksIn(text: string): Risk[] {
	const out: Risk[] = [];
	for (const address of whatLoads(text)) out.push({ kind: "loads", what: hostOf(address), key: address });
	if (/```|~~~|`[\s>]*\$=/.test(text)) {
		const code = new Code(text);
		for (const { line, info } of namedBlocks(code)) {
			const language = /^\{?\.?([^\s{}:,(=[]+)/.exec(info)?.[1] ?? info;
			if (isPlainLanguage(info) || QUIET_BLOCKS.test(language)) continue;
			const words = code.blockText(line).split("\n").slice(1).join("\n");
			if (/^mermaid$/i.test(language)) {
				// Obsidian draws it itself. It matters only when a picture can be in it, and not for where a click leads.
				const drawn = words.replace(/^[\s>]*(?:click|links?)\b.*$/gim, "");
				const address = isQuietDrawing(drawn) ? "" : addressIn(drawn);
				if (address) out.push({ kind: "loads", what: hostOf(address), key: address });
				continue;
			}
			out.push({ kind: "runs", what: language.slice(0, 40), key: `${language}\n${squeezed(words.replace(/^[\s>]+/gm, ""))}` });
		}
		for (const [s, e] of code.allInline()) {
			const words = squeezed(text.slice(s, e).replace(/^`+|`+$/g, ""));
			if (words.startsWith("$=")) out.push({ kind: "runs", what: "$=", key: words });
		}
	}
	// Templater runs these when a note is made, in a block of code as well.
	for (let at = text.indexOf("<%"); at >= 0; ) {
		const end = text.indexOf("%>", at);
		if (end < 0) break;
		out.push({ kind: "runs", what: "<%", key: squeezed(text.slice(at, end)) });
		at = text.indexOf("<%", end);
	}
	return out;
}

/** What of it `after` has and `before` has not, each thing once. */
export function newRisks(before: string, after: string): Risk[] {
	const now = risksIn(after);
	if (now.length === 0) return [];
	const there = new Map<string, number>();
	const id = (r: Risk) => `${r.kind} ${r.key}`;
	for (const r of risksIn(before)) there.set(id(r), (there.get(id(r)) ?? 0) + 1);
	const out = new Map<string, Risk>();
	for (const r of now) {
		const left = there.get(id(r)) ?? 0;
		if (left > 0) there.set(id(r), left - 1);
		else out.set(`${r.kind} ${r.what}`, out.get(`${r.kind} ${r.what}`) ?? r);
	}
	return Array.from(out.values());
}

/** What one of them is, in words. */
export function riskText(risk: Risk): string {
	if (risk.kind === "loads") return risk.what ? t("approve.risk.loads", { host: risk.what }) : t("approve.risk.loadsSomewhere");
	if (risk.what === "<%") return t("approve.risk.templater");
	if (risk.what === "$=") return t("approve.risk.inline");
	return t(/^(?:dataviewjs|js-engine|jsx?:|tsx?:)/i.test(risk.what) ? "approve.risk.script" : "approve.risk.block", { language: risk.what });
}

/** Whether a change may be written without its diff where the user approved all of them: not one that brings something of this kind. */
export function mayPassUnseen(req: { tool: string; before: string; after: string }): boolean {
	return req.tool === "move_note" || newRisks(req.before, req.after).length === 0;
}

/** Shown over such a diff, which the user did not expect. */
export const RISKY_WRITE_CAUTION = "Changes are written without asking here. This one is shown because of what it would put into the note.";
