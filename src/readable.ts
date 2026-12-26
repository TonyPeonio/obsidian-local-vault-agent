/** Which files beside the notes have a text that can be read: a PDF, page by page, and the kinds of text file. */

const TEXT = new Set(["txt", "csv", "json", "html", "htm", "xml", "yaml", "yml", "log", "tsv", "org", "tex", "srt", "vtt"]);

export function isTextFile(extension: string): boolean {
	return TEXT.has(extension.toLowerCase());
}

/** Whether a path or a link names such a file, by its ending. */
export function hasReadableText(path: string): boolean {
	const ending = /\.([a-z]{2,5})$/i.exec(path.trim())?.[1] ?? "";
	return ending.toLowerCase() === "pdf" || isTextFile(ending);
}

/** The heading of a page of a PDF with nothing under it: a scanned page has no text. */
export const EMPTY_PAGE = /^--- Page \d+ ---\n(?=\s*(?:--- |$))/m;

/** Whether the text of a file is nothing but the headings of its pages. */
export function hasNoText(text: string): boolean {
	return text.replace(/^--- Page \d+ ---$/gm, "").trim() === "";
}
