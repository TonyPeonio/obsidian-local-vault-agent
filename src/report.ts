import { formatLogLine, type LogEntry } from "./log";

/**
 * "Report a problem": a GitHub issue body the user reads and edits before anything leaves the
 * machine. What goes in: versions, platform, model names, settings that are not secret, index
 * stats and the recent log. What never goes in: keys and tokens, URL query strings, the user's
 * home and vault paths, and note contents or chat text (unless the user ticks "include the last
 * chat"). Pure: every function here is tested.
 */

export const REPO = "TonyPeonio/obsidian-local-vault-agent";
/** Above this many characters of URL the issue is opened with a short body and the report goes to the clipboard. */
export const MAX_URL_CHARS = 7000;

/** Setting keys that are secrets or personal text, never included. */
const SECRET_KEYS = /key|token|secret|password|auth|bearer/i;
/** Folder, note and heading names count as personal: they are vault-relative, so no path redaction catches them, and the excluded list is where people put what is private. */
const PERSONAL_KEYS = new Set(["extraSystemPrompt", "jobRuns", "excludedFolders", "conceptFolders", "conventionsNote", "promptsFolder", "dailyTopicsFolder", "dailyInboxHeading", "quizReviewFolder", "digestFolder"]);

export interface ReportPaths {
	/** Absolute path of the vault folder, replaced by `<vault>`. */
	vault?: string;
	/** The user's home folder, replaced by `~`. */
	home?: string;
}

function escapeRegExp(s: string): string {
	return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * A server's error message without what the model was writing: the arguments of a tool call that
 * could not be read are the note's path and its text. Ollama puts them into `raw='…', err=…` and
 * llama.cpp behind "Failed to parse …:". The browser's own "Unexpected token" quotes the text too.
 */
export function withoutModelText(message: string): string {
	return message
		.replace(/raw='[^]*?(?:', err=|$)/, (m) => `raw=<left out>${m.endsWith("', err=") ? ", err=" : ""}`)
		.replace(/(\bfailed to parse [^\n:]*:)[^]*/i, "$1 <left out>")
		.replace(/(Unexpected token (?:'[^']*'|[^\s,]*),) [^\n]*? is not valid JSON/g, "$1 <left out> is not valid JSON");
}

/**
 * A line of the log without the names of notes: "Note not found: Health/Diagnosis.md" names one by its
 * place in the vault, which no folder of the computer stands before. From the sign or the quote before it
 * to its ending, for a name may have spaces; what is lost of the message with it is no harm.
 */
export function withoutNoteNames(message: string): string {
	return message.replace(/(^|[:"'`([]\s*)(?![\s*"'`])((?:[^:"'`*\n]|['`](?=\p{L})){0,1000}?)(\.(?:md|canvas|base|pdf|docx|txt|png|jpe?g|gif|webp|svg))(?![\p{L}\p{N}])/gu, "$1*$3");
}

/**
 * Text with secrets and personal paths taken out: the vault path → `<vault>` and the name of a note
 * after it → `*`, the home folder → `~`, any other user folder under /Users, /home or C:\Users →
 * `~`, query strings and credentials in URLs, bearer tokens and API-key-looking strings, and e-mail
 * addresses. The folders come first: one of them may hold an e-mail address (Google Drive's does).
 *
 * `typed`: the user wrote this text. A sentence that goes on after the vault's path is then theirs
 * and stays; in the log it is taken for the rest of a file's name, which may have spaces and stops.
 */
export function redact(text: string, paths: ReportPaths = {}, typed = false): string {
	// Line by line: a message that was cut has no end to its quote, and the rest of the report follows it.
	let out = text.replace(/raw='[^\n]*?(?:', err=|$)/gm, withoutModelText);
	/** The pattern of a folder's path, or null for one so short that it is everywhere. */
	const folder = (from: string | undefined): string | null => {
		if (!from || from.length < 3) return null;
		// Any run of either slash between the segments, so a JSON-escaped path (doubled backslashes) is caught too.
		// The empty first segment of a POSIX path is kept: it is what puts the leading separator in the pattern.
		return from.replace(/[\\/]+$/, "").split(/[\\/]+/).map(escapeRegExp).join("[\\\\/]+");
	};
	const vault = folder(paths.vault);
	const home = folder(paths.home);
	if (vault) {
		// What a system error says about a file: "EBUSY: resource busy or locked, open 'C:\…\Health\Diagnosis.md'".
		// The name goes too, as far as the closing quote (an apostrophe in the name does not close it), or
		// else to the end of the file name. A hidden folder (.obsidian) says nothing about the notes,
		// but .trash holds notes under their own names.
		const inside = "[\\\\/]+(?![\\\\/]|\\.(?!trash[\\\\/]))";
		const name = typed ? "(?:(?![.;,:!?]\\s)[^\n]){0,150}?" : "[^\n]*?";
		out = out
			.replace(new RegExp(`'${vault}${inside}(?:(?:[^\n']|'(?!\\W[^'\n]*\\s'\\w))*?(\\.\\w{1,8})'|[^\n]*?'(?!\\w))`, "gi"), (_m, ext?: string) => `'<vault>/*${ext ?? ""}'`)
			.replace(new RegExp(`(["\`])${vault}${inside}[^\n]*?(\\.\\w{1,8})?\\1`, "gi"), (_m, quote: string, ext?: string) => `${quote}<vault>/*${ext ?? ""}${quote}`)
			.replace(new RegExp(`${vault}${inside}(?!\\s)(?:${name}(\\.(?:md|canvas|base|pdf|txt|json|docx|png|jpe?g|gif|webp|svg))\\b|[^\\s"'\`)]*)`, "gi"), (_m, ext?: string) => `<vault>/*${ext ?? ""}`)
			.replace(new RegExp(vault, "gi"), "<vault>");
	}
	if (home) out = out.replace(new RegExp(home, "gi"), "~");
	out = out.replace(/\b[A-Za-z]:[\\/]+Users[\\/]+[^\\/\s"'`]+/gi, "~").replace(/\/(?:Users|home)\/[^/\s"'`]+/g, "~");
	// URLs: keep scheme, host, port and path; drop user:pass@, query and fragment.
	out = out.replace(/\b([a-z][a-z0-9+.-]{0,30}:\/\/)(?:[^\s/@]+@)?([^\s/?#]+)([^\s?#]*)(?:\?[^\s#]*)?(?:#\S*)?/gi, "$1$2$3");
	out = out.replace(/\b(Bearer|Token)\s+[A-Za-z0-9._~+/=-]{8,}/gi, "$1 <redacted>");
	out = out.replace(/\b(sk|pk|rk|ghp|gho|ghs|github_pat|hf|xox[abp])[-_][A-Za-z0-9_-]{10,}\b/g, "<redacted-key>");
	out = out.replace(/\b[A-Za-z0-9._%+-]{1,100}@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, "<email>");
	return out;
}

/** Settings safe to show: secrets dropped, personal free text reduced to whether it is set, URLs redacted. */
export function safeSettings(settings: Record<string, unknown>, paths: ReportPaths = {}): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	for (const [k, v] of Object.entries(settings)) {
		if (SECRET_KEYS.test(k)) {
			out[k] = typeof v === "string" && v ? "(set, not shown)" : "(empty)";
			continue;
		}
		if (PERSONAL_KEYS.has(k)) {
			out[k] = typeof v === "string" ? (v.trim() ? `(${v.length} characters, not shown)` : "(empty)") : Array.isArray(v) ? `(${v.length} entries, not shown)` : "(not shown)";
			continue;
		}
		out[k] = typeof v === "string" ? redact(v, paths) : Array.isArray(v) ? (v as unknown[]).map((x) => (typeof x === "string" ? redact(x, paths) : x)) : v;
	}
	return out;
}

export interface ReportInfo {
	pluginVersion: string;
	obsidianVersion: string;
	/** "Windows", "macOS 14", "Android", … */
	platform: string;
	mobile: boolean;
	provider: string;
	serverVersion: string | null;
	chatModel: string;
	embeddingModel: string;
	visionModel: string;
	/** Installed models on the server, or null when it could not be reached. */
	installedModels: string[] | null;
	notes: number;
	index: string;
	otherPlugins: string[];
	settings: Record<string, unknown>;
	log: LogEntry[];
}

/** The last chat as plain text (user and assistant turns, tool calls by name and result size). */
export function chatTranscript(messages: { role: string; content: string; tool_name?: string; tool_calls?: { function: { name: string } }[] }[], max = 6000): string {
	const lines: string[] = [];
	for (const m of messages) {
		if (m.role === "user") lines.push(`**User:** ${m.content.split("\n\n(The user attached")[0]}`);
		else if (m.role === "assistant") {
			if (m.content.trim()) lines.push(`**Assistant:** ${m.content}`);
			for (const c of m.tool_calls ?? []) lines.push(`- tool call: ${c.function.name}`);
		} else if (m.role === "tool") lines.push(`- ${m.tool_name ?? "tool"} result: ${m.content.length} characters${/^Error|^Not executed/.test(m.content) ? ` — ${m.content.slice(0, 200)}` : ""}`);
	}
	const text = lines.join("\n");
	return text.length > max ? `…${text.slice(-max)}` : text;
}

const CHAT_SUMMARY = "<details><summary>Last chat (included by the user)</summary>";
const WHAT_HEAD = "### What happened\n\n";
const WHAT_END = "\n\n### Environment";

/**
 * A hand-edited report with its "What happened" text replaced by the one in `fresh` (a new build
 * from the description box), so typing there does not undo the user's edits elsewhere. Null when
 * the edited text no longer has that section.
 */
export function withDescription(edited: string, fresh: string): string | null {
	const span = (s: string): [number, number] | null => {
		const head = s.indexOf(WHAT_HEAD);
		const end = head < 0 ? -1 : s.indexOf(WHAT_END, head + WHAT_HEAD.length);
		return end < 0 ? null : [head + WHAT_HEAD.length, end];
	};
	const e = span(edited);
	const f = span(fresh);
	if (!e || !f) return null;
	return edited.slice(0, e[0]) + fresh.slice(f[0], f[1]) + edited.slice(e[1]);
}

/**
 * A hand-edited report with the last-chat section added or taken out, leaving the rest as the user
 * left it. `without` and `withChat` are fresh builds; the section is what the second adds at the
 * end. Null when the section to take out cannot be found whole.
 */
export function withChatSection(edited: string, without: string, withChat: string, include: boolean): string | null {
	const section = withChat.startsWith(without) ? withChat.slice(without.length) : "";
	const exact = section ? edited.lastIndexOf(section) : -1;
	if (include) return exact >= 0 || !section ? edited : edited.trimEnd() + section;
	if (exact >= 0) return edited.slice(0, exact) + edited.slice(exact + section.length);
	// The user edited the chat itself: cut from its heading to the end of the block.
	const start = edited.lastIndexOf(CHAT_SUMMARY);
	if (start < 0) return edited;
	const close = edited.lastIndexOf("</details>");
	if (close < start) return null;
	return edited.slice(0, start).trimEnd() + edited.slice(close + "</details>".length);
}

/** The issue body: what the user wrote, then the environment, settings and log, all redacted. */
export function buildReport(info: ReportInfo, description: string, opts: { paths?: ReportPaths; chat?: string } = {}): string {
	const p = opts.paths ?? {};
	const settings = safeSettings(info.settings, p);
	const body = [
		"### What happened",
		"",
		redact(description, p, true).trim() || "<!-- What did you do, what did you expect, what happened instead? -->",
		"",
		"### Environment",
		"",
		`- Local Vault Agent ${info.pluginVersion}, Obsidian ${info.obsidianVersion}, ${info.platform}${info.mobile ? " (mobile)" : ""}`,
		`- Provider: ${info.provider}${info.serverVersion ? ` ${info.serverVersion}` : " (not reachable)"}`,
		`- Chat model: ${info.chatModel} · embedding: ${info.embeddingModel} · vision: ${info.visionModel || "(chat model if it can see)"}`,
		`- Installed models: ${info.installedModels ? info.installedModels.join(", ") || "(none)" : "(server not reachable)"}`,
		`- Vault: ${info.notes} notes · index: ${withoutNoteNames(redact(info.index, p))}`,
		`- Other enabled plugins: ${info.otherPlugins.length ? info.otherPlugins.join(", ") : "(none)"}`,
		"",
		"<details><summary>Settings (keys and personal text left out)</summary>",
		"",
		"```json",
		JSON.stringify(settings, null, 1),
		"```",
		"</details>",
		"",
		"<details><summary>Recent log</summary>",
		"",
		"```",
		info.log.length ? info.log.map((e) => formatLogLine({ ...e, message: withoutNoteNames(redact(withoutModelText(e.message), p)) })).join("\n") : "(empty)",
		"```",
		"</details>",
	];
	if (opts.chat?.trim()) body.push("", CHAT_SUMMARY, "", opts.chat.trim(), "", "</details>");
	return redact(body.join("\n"), p);
}

/**
 * A short issue title from the description (or the last error). Redacted like the body, and before
 * the cut, so a URL is never cut in the middle of its credentials.
 */
export function reportTitle(description: string, lastError?: string, paths: ReportPaths = {}): string {
	const first = redact(description, paths, true).trim().split("\n")[0]?.trim() || withoutNoteNames(redact(withoutModelText(lastError ?? ""), paths)).trim() || "Problem report";
	return first.length > 80 ? first.slice(0, 77) + "…" : first;
}

/** Drops unpaired UTF-16 surrogates (left by a cut through an emoji), which make encodeURIComponent throw. */
function wellFormed(s: string): string {
	return s.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]|[\uD800-\uDFFF]/g, (m) => (m.length === 2 ? m : ""));
}

/**
 * The URL that opens a new issue with the title and body filled in. When it would be too long for
 * a browser to carry, the body becomes a request to paste the report (which the caller copies to
 * the clipboard), and `copyFirst` is true.
 */
export function issueUrl(title: string, body: string, repo = REPO): { url: string; copyFirst: boolean } {
	const base = `https://github.com/${repo}/issues/new`;
	title = wellFormed(title);
	const full = `${base}?title=${encodeURIComponent(title)}&body=${encodeURIComponent(wellFormed(body))}`;
	if (full.length <= MAX_URL_CHARS) return { url: full, copyFirst: false };
	const short = "<!-- The report was copied to your clipboard: paste it here (Ctrl/Cmd+V), then review it before submitting. -->\n\n";
	return { url: `${base}?title=${encodeURIComponent(title)}&body=${encodeURIComponent(short)}`, copyFirst: true };
}

/**
 * The address for the one-question survey: a new issue with the answer filled in. (Until 0.17.1 it led to the repository's
 * discussions, which were switched off, so whoever answered saw "404".)
 */
export function surveyUrl(answer: string, version: string, repo = REPO): string {
	const title = `Feedback: ${answer}`;
	const body = `How is Local Vault Agent working for me? **${answer}**\n\n(Version ${version}.) <!-- Anything to add: what you use it for, what is missing, what went wrong. -->`;
	return `https://github.com/${repo}/issues/new?title=${encodeURIComponent(title)}&body=${encodeURIComponent(body)}`;
}
