/**
 * "What does this note say about the budget?": whether a message names the note that is open. That
 * note is then attached to the message like one picked with `@`, and no other note is searched for
 * the answer. Pure: which note is open, the vault says.
 */

/** A noun after it makes "file" or "page" half of another word: "this file format", "this page number". */
const NO_COMPOUND = "(?![-\\w])(?!\\s+(?:formats?|types?|systems?|names?|sizes?|numbers?|managers?|extensions?|taking)\\b)";
const KIND = "(?:whole|entire|open|current|daily|weekly|meeting|lecture|project)";
const OPEN_NOTE = `\\b(?:this\\s+(?:${KIND}\\s+){0,2}|the\\s+(?:open|current)\\s+|my\\s+(?:open|current)\\s+)(?:note|page|file)${NO_COMPOUND}|\\bthe\\s+(?:note|page|file)\\s+(?:that\\s+is\\s+|that's\\s+|which\\s+is\\s+|i\\s+have\\s+)open\\b`;

export function namesOpenNote(text: string): boolean {
	return new RegExp(OPEN_NOTE, "i").test(text);
}

const OPEN_FILE = `\\b(?:this\\s+(?:whole\\s+|entire\\s+|open\\s+|current\\s+){0,2}|the\\s+(?:open|current)\\s+)(?:pdf|paper|document|file|article|report|book|thesis|manuscript|handout|presentation|slides|slide\\s+deck)${NO_COMPOUND}|\\bthese\\s+slides\\b|\\bthe\\s+(?:pdf|paper|document|file)\\s+(?:that\\s+is\\s+|that's\\s+|which\\s+is\\s+|i\\s+have\\s+)open\\b`;

/** "What is this paper's main result?": whether a message names the PDF or text file that is open in place of a note. */
export function namesOpenFile(text: string): boolean {
	return new RegExp(OPEN_FILE, "i").test(text);
}

/**
 * The question with every note it names called "the note". What a note is called says nothing about the
 * kind of question ("What is in [[All my recipes]]?"), and "this" points at the note, not back into the chat.
 */
export function withoutNoteNames(question: string): string {
	return question
		.replace(/(!?)\[\[[^\]\n]{1,1000}\]\]/g, (link, embed: string) => (embed ? link : "the note"))
		.replace(new RegExp(OPEN_NOTE, "gi"), "the note");
}
