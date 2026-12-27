/**
 * "What does this note say about the budget?": whether a message names the note that is open. That
 * note is then attached to the message like one picked with `@`, and no other note is searched for
 * the answer. Pure: which note is open, the vault says.
 */

/** A noun after it makes "file" or "page" half of another word: "this file format", "this page number". */
const NO_COMPOUND =
	"(?![-\\w])(?!\\s+(?:formats?|types?|systems?|names?|sizes?|numbers?|managers?|extensions?|taking|layouts?|speeds?|builders?|servers?|uploads?|downloads?|transfers?|sharing|breaks?|paths?|permissions?|explorers?)\\b)";
const KIND = "(?:whole|entire|open|current|daily|weekly|meeting|lecture|project)";
const OPEN_NOTE = `\\b(?:this\\s+(?:${KIND}\\s+){0,2}(?:note|page|file)|(?:the|my)\\s+(?:open|current)\\s+note)${NO_COMPOUND}|\\bthe\\s+(?:note|page|file)\\s+(?:that\\s+is\\s+|that's\\s+|which\\s+is\\s+|i\\s+have\\s+)open\\b`;

/** "The current file" is the open note, and as often one of a program: "Which vim command reloads the current file?" */
const CURRENT_FILE = `\\b(?:the|my)\\s+(?:open|current)\\s+(?:page|file)${NO_COMPOUND}`;
const OF_A_PROGRAM =
	/\b(?:commands?|short-?cuts?|hot-?keys?|key-?bindings?|keys?(?!\s+(?:points?|messages?|ideas?|takeaways?|findings?|facts?|terms?|figures?|dates?|people|topics?|questions?|decisions?|results?|concepts?))|buttons?|vim|emacs|neovim|editors?|vs\s?code|git|bash|shell|terminals?|python|java\s?script|functions?|api|scripts?|browsers?|programs?|apps?|plugins?|obsidian)\b/i;
/** "How do I close the current page?": what is done to a file, and not "Save a summary of the current file". */
const DONE_BY_A_PROGRAM = new RegExp(`\\b(?:(?:re-?)?(?:load|open|run|start)(?:s|ing)?|clos(?:e|es|ing)|sav(?:e|es|ing)|print(?:s|ing)?|refresh(?:es|ing)?)\\s+${CURRENT_FILE}`, "i");

export function namesOpenNote(text: string): boolean {
	if (new RegExp(OPEN_NOTE, "i").test(text)) return true;
	return new RegExp(CURRENT_FILE, "i").test(text) && !DONE_BY_A_PROGRAM.test(text) && !OF_A_PROGRAM.test(text.replace(new RegExp(CURRENT_FILE, "gi"), ""));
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
		.replace(new RegExp(namesOpenNote(question) ? `${OPEN_NOTE}|${CURRENT_FILE}` : OPEN_NOTE, "gi"), "the note");
}
