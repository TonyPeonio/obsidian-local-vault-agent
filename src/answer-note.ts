/**
 * An answer of the chat as a note of its own: what the note is called and what is in it. Pure: no
 * Obsidian imports; where new notes go is Obsidian's setting, which the caller asks for.
 */

const NAME_CHARS = 80;

/** A file name made from the question: links as the name of their note, and nothing a file name or a link cannot have. */
export function answerNoteName(question: string, date: string): string {
	let name = question
		.replace(/\[\[(?:[^\]|]{0,500}\|)?([^\]]{1,500})\]\]/g, (_, shown: string) => shown.slice(shown.lastIndexOf("/") + 1))
		.replace(/[\\/:*?"<>|#^[\]]/g, " ")
		.replace(/\s+/g, " ")
		.trim();
	if (name.length > NAME_CHARS) {
		const cut = name.slice(0, NAME_CHARS + 1);
		// At a word, unless the question is one endless word (or a language without spaces).
		name = cut.lastIndexOf(" ") > NAME_CHARS / 2 ? cut.slice(0, cut.lastIndexOf(" ")) : cut.slice(0, NAME_CHARS);
	}
	// A leading dot hides the file, Windows drops one at the end.
	name = name.replace(/^[.\s]+|[.,;\s]+$/g, "");
	return name || `Answer ${date}`;
}

/** The question as a quote, then the answer as it stands in the chat, with its links. */
export function answerNoteText(question: string, answer: string): string {
	const quote = question
		.trim()
		.split("\n")
		.map((line) => `> ${line}`.trimEnd())
		.join("\n");
	return `${question.trim() ? `${quote}\n\n` : ""}${answer.trim()}\n`;
}

/** A path in `folder` that is still free: "Name.md", then "Name 2.md" and so on. */
export function freePath(folder: string, name: string, taken: (path: string) => boolean): string {
	const base = `${folder.replace(/^\/+|\/+$/g, "")}/${name}`.replace(/^\//, "");
	for (let i = 1; ; i++) {
		const path = `${base}${i > 1 ? ` ${i}` : ""}.md`;
		if (!taken(path)) return path;
	}
}
