/**
 * Shared types for the agent, the Ollama client and the tool layer.
 * This file deliberately has no Obsidian imports so the core stays unit-testable.
 */

export type Role = "system" | "user" | "assistant" | "tool";

export interface ToolCall {
	id?: string;
	function: {
		name: string;
		arguments: Record<string, unknown>;
	};
}

export interface ChatMessage {
	role: Role;
	content: string;
	/** Reasoning tokens from "thinking" models (Qwen3, DeepSeek-R1, ...). */
	thinking?: string;
	tool_calls?: ToolCall[];
	/** For role === "tool": the name of the tool that produced this result. */
	tool_name?: string;
	/** For role === "tool": the id of the call it answers (OpenAI-compatible servers need it). */
	tool_call_id?: string;
	/** For role === "user": the date, open note and daily note when the message was sent; appended to the content for the model, not shown in the chat. */
	context?: string;
	/** For role === "user": the setting *Excluded folders* when the message was sent, one entry to a line (see excluded-since.ts); not sent to the model. */
	excluded?: string;
	/** For role === "user": what of it the person said themselves, when a prompt of theirs put selected text of a note in. Not sent to the model. */
	typed?: string;
	/**
	 * The notes whose text is in the message, as far as the plugin knows them: those a prompt or a button of its own took text from
	 * (role "user"), those a call was about ("tool"), those it wrote a report or a quiz from itself ("assistant"; the ones it names
	 * count as well). Not sent to the model (see excluded-since.ts).
	 */
	from?: string[];
	/** For role === "user": a message the agent sent itself to keep the model going ("Yes, continue"); it does not start a new turn. */
	nudge?: boolean;
	/** For role === "tool": the agent's repeated-call cache key for this result (not sent to the model). */
	cacheKey?: string;
	/** Base64 images sent with the message (vision models only; never saved with the chat). */
	images?: string[];
	/** For role === "tool": false when the call failed, was refused or skipped. Written by the chat view so a restored chat draws the card as it was; not sent to the model. */
	ok?: boolean;
	/** For role === "tool": ids in the change history of the writes the call made (the Undo buttons of a restored chat); not sent to the model. */
	changes?: number[];
	/**
	 * For role === "assistant": the passages the plugin found itself (its search before the model's
	 * first reply, or `/find`), as the cards the chat shows. Kept so a restored chat draws them
	 * again; not sent to the model (the model has the search result as a tool message, or nothing).
	 */
	found?: FoundBlock;
	/** For role === "assistant": answered from the passages found alone (see quick.ts); the chat offers to look further. Not sent. */
	quick?: boolean;
	/** For role === "assistant": what `/said` found in the lecture transcripts, as the cards the chat shows. Saved and drawn again, never sent. */
	said?: SaidBlock;
	/**
	 * A message the chat shows that is no part of the conversation with the model: a `/find` and
	 * what it found. Saved with the chat and drawn again, never sent.
	 */
	aside?: boolean;
	/**
	 * What the plugin said about itself, and the line that asked for it: `/help`, and the answer to
	 * a mistyped command. Part of the conversation and sent to the model like any other message,
	 * but no turn of it: the question that follows is still the first one (see `Agent.run`). Not
	 * sent as a field.
	 */
	about?: boolean;
}

/** How passages were found: by meaning and words together (the embedding index), or by their words alone. */
export type FoundKind = "meaning" | "words";

/** One passage as the chat shows it: a card that opens the note at its heading. */
export interface FoundCard {
	path: string;
	/** The heading the passage sits directly under ("" before the first heading): where a click goes. */
	heading: string;
	/** The heading with the headings above it, when that says more; what the card shows. */
	crumb?: string;
	/** A short excerpt around the question's words. */
	snippet: string;
}

/** The "Found in your notes" block of one search. */
export interface FoundBlock {
	kind: FoundKind;
	cards: FoundCard[];
}

/** One paragraph of a lecture transcript that `/said` found: a card that opens the note, and its time. */
export interface SaidCard {
	path: string;
	course: string;
	/** As Lecture Companion gives it (YYYY-MM-DD). */
	date: string;
	/** Seconds from the start of the recording. */
	start: number;
	/** The paragraph, around the words looked for. */
	text: string;
}

/** What one `/said` shows: the cards, and how many more Lecture Companion found than are shown. */
export interface SaidBlock {
	cards: SaidCard[];
	more: number;
	/** Lecture Companion stopped at the number of hits asked for: there may be more than `more`. */
	atLeast?: boolean;
}

/**
 * The one argument of a tool call whose arguments were not valid JSON (cut off at the length
 * limit, or malformed): the start of what the model sent. The agent answers such a call with
 * "your JSON was invalid", where an empty object made every tool say "missing required argument".
 */
export const INVALID_ARGUMENTS = "__invalid_json";

/** JSON-schema subset that Ollama accepts for tool parameters. */
export interface JsonSchema {
	type: "object";
	properties: Record<
		string,
		{
			type: "string" | "number" | "integer" | "boolean" | "array";
			description: string;
			enum?: string[];
			items?: { type: string; properties?: Record<string, { type: string; description: string }>; required?: string[] };
		}
	>;
	required?: string[];
}

export interface OllamaToolSpec {
	type: "function";
	function: {
		name: string;
		description: string;
		parameters: JsonSchema;
	};
}

export interface NoteInfo {
	/** Vault-relative path including the `.md` extension. */
	path: string;
	/** File name without extension. */
	basename: string;
	/** Parent folder path, "" for the vault root. */
	folder: string;
	mtime: number;
	ctime: number;
	size: number;
}

/** A non-markdown file in the vault (recording, image, PDF, …). */
export interface FileInfo extends NoteInfo {
	/** Lower-case extension without the dot, e.g. "webm". */
	extension: string;
}

export interface NoteMetadata {
	tags: string[];
	links: string[];
	backlinks: string[];
	headings: string[];
	frontmatter: Record<string, unknown>;
}

/**
 * Everything the tools need from the vault. The Obsidian implementation lives in
 * `obsidian-vault.ts`; tests use an in-memory fake.
 */
export interface VaultAccess {
	listNotes(): NoteInfo[];
	/** Resolve a user/model-supplied path or note name to an existing note path, or null. */
	resolve(pathOrName: string): string | null;
	exists(path: string): boolean;
	read(path: string): Promise<string>;
	create(path: string, content: string): Promise<void>;
	modify(path: string, content: string): Promise<void>;
	/** Non-markdown files (attachments), excluding excluded folders. */
	listAttachments(): FileInfo[];
	/** Resolve a path or file name to an existing file of any type, or null. As lenient as a link: a bare name finds the file in any folder. */
	resolveFile(path: string): string | null;
	/**
	 * The file of any type that stands at exactly this path (small and capital letters are the same), or
	 * null. To ask whether a place is taken: `resolve` and `resolveFile` would find a file of that name elsewhere.
	 */
	fileAt(path: string): string | null;
	/** The folder at this path (small and capital letters are the same) as the vault writes it, also when nothing is in it, or null. */
	folderAt(path: string): string | null;
	/** The file that a link in the note `source` leads to in Obsidian, for the link's words between "[[" and "|" or "]]"; or null. */
	linkTarget(link: string, source: string): string | null;
	/** Whether a link in `source` leads into an excluded folder. Only for not calling it broken: say nothing of it. */
	leadsToHidden(link: string, source: string): boolean;
	/** How many links and embeds in `source` lead to the file `target`, as Obsidian counts them. */
	linkCount(source: string, target: string): number;
	/** Whether a note in an excluded folder links to this file. Which one is not said. */
	linkedFromHidden(path: string): boolean;
	/** Whether no other file, the ones in `without` aside, has this one's name: a link by name alone then leads to it from everywhere. */
	hasOwnName(path: string, without: ReadonlySet<string>): boolean;
	/** Move a note or attachment to the trash (never a permanent delete). */
	trash(path: string): Promise<void>;
	readBinary(path: string): Promise<ArrayBuffer>;
	createBinary(path: string, data: ArrayBuffer): Promise<void>;
	/** Move or rename a note or attachment; links pointing at it are updated. */
	rename(path: string, newPath: string): Promise<void>;
	getMetadata(path: string): NoteMetadata;
	getActiveNotePath(): string | null;
	/** The file that is open, of any kind (a PDF, a picture, a note), unless it is excluded. What writes asks for the note above. */
	getActiveFilePath(): string | null;
	getSelection(): string | null;
}

export interface SearchHit {
	path: string;
	score: number;
	snippet: string;
	heading?: string;
}

/** One indexed section of a note, returned verbatim by passage search. */
export interface Passage {
	path: string;
	/** The heading the passage sits directly under. */
	heading: string;
	/** The heading with the headings above it ("2026-09-10 › Summary"); what is shown to the model. */
	crumb?: string;
	text: string;
	/** Cosine similarity between the question and the passage. */
	score: number;
	/** How many of the question's words the passage contains, when word matching ran and found it. */
	words?: { matched: number; terms: number };
	/** "words" when the passage was found by its words alone (no embedding was asked for): `score` is then the share of the question's words it has, not a cosine. */
	by?: "words";
}

export interface UsageInfo {
	promptTokens: number;
	completionTokens: number;
	numCtx: number;
	/** Milliseconds Ollama spent reading the prompt (small when the prefix cache was hit). */
	promptEvalMs?: number;
	/** Milliseconds Ollama spent generating. */
	evalMs?: number;
	/** Milliseconds spent loading the model, when it was not resident. */
	loadMs?: number;
	/** The short request of a quick answer: its size says nothing about how full the conversation is. */
	quick?: boolean;
}

export interface ApprovalRequest {
	/** Set when the dialog is shown although changes are being approved automatically: why this one is not. */
	caution?: string;
	tool: string;
	path: string;
	/** Existing content ("" for a new note). */
	before: string;
	/** Proposed content. */
	after: string;
	summary: string;
	/**
	 * Set by who can write some parts of the change without the others: only then does the dialog let
	 * the user leave parts out. When they did, it is called before the decision is given, and what was
	 * approved is `taken.text`, not `after`. (A function, so that it still reaches the one who asked
	 * when the request was copied on its way to the dialog.)
	 */
	onParts?: (taken: TakenParts) => void;
}

/** What the user approved of a change after leaving some of its parts out. */
export interface TakenParts {
	/** The note with only the parts that were left ticked: this is written, and nothing else. */
	text: string;
	/** How many parts the change had. */
	count: number;
	/** The parts that were left out: what stays in the note, and what does not come into it. */
	leftOut: { before: string; after: string }[];
}

export type ApprovalDecision = "approve" | "reject" | "approve-all";

/** An approved write, with what it replaced, so it can be undone. */
export interface ChangeRecord {
	id: number;
	tool: string;
	path: string;
	before: string;
	after: string;
	/** Contents of a deleted attachment (absent when it was too large to keep). */
	binary?: ArrayBuffer;
	time: number;
	/** Which changes of the chat are taken back together: those of one message, or of one button (see `UndoStack.nextTurn`). */
	turn: number;
	/** The chat the change was made in ("scheduled" for queued jobs, "plugin" for mechanical fixes). */
	chat?: string;
	/** When the change was undone (ms), if it was. */
	undone?: number;
	/** For what undoing left behind: the change it took back. */
	undoes?: number;
	/** One line for the history list, e.g. "Add 2 block ids for citations". */
	summary?: string;
	/**
	 * Broken links this change repointed through a /garden button while its learning was on: the
	 * link's old target and the path it was pointed at. Undoing the change takes back what the
	 * approval taught about the folder rename behind them. Saved with the history, so that also
	 * holds after a restart.
	 */
	repoints?: { from: string; to: string }[];
}

export interface ToolContext {
	vault: VaultAccess;
	/** The folders the user limited this question to; the searches look nowhere else (see folder-scope.ts). */
	folders?: string[];
	/** `folders`: only in these (the agent passes the ones the question is limited to). */
	search: (query: string, limit: number, folders?: string[]) => Promise<SearchHit[]>;
	/** Chunk-level semantic search; undefined when no embedding index is available. */
	searchPassages?: (query: string, limit: number, folders?: string[]) => Promise<Passage[]>;
	/** The words of a question that no note contains, as the vault is now (notes not indexed yet are read for it); search_passages names them. */
	absentWords?: (query: string) => string[] | Promise<string[]>;
	/** A best passage score under this means "nothing close": search_passages then says so (depends on the embedding model; undefined = never). */
	weakMatchBelow?: number;
	/** Ask the user to approve a mutation. Resolves to the decision. */
	approve: (req: ApprovalRequest) => Promise<ApprovalDecision>;
	maxResultChars: number;
	/** The vault's configuration folder (Obsidian's `Vault.configDir`); never written to. */
	configDir?: string;
	signal?: AbortSignal;
	/** Called by mutating tools after a successful write so the change can be undone. */
	recordChange?(change: Pick<ChangeRecord, "tool" | "path" | "before" | "after" | "binary">): void;
	/** Notes fully read in this turn (path → content stamp), so a repeat read is short-circuited. */
	readLog?: Map<string, string>;
	/** Extracts text from an attachment (PDF, plain text); absent when unsupported. */
	readAttachmentText?: (path: string) => Promise<string>;
	/** Lecture Companion's structured lectures and transcripts; absent when it is not installed. */
	lectures?: LectureSource;
	/** Describes an image (or a PDF page) with the local vision model; absent when there is none. */
	describeImage?: (path: string, opts: { page?: number; question?: string }) => Promise<string>;
}

/** One lecture or meeting recorded by Lecture Companion. */
export interface LectureInfo {
	path: string;
	course: string;
	date: string;
	kind: "lecture" | "meeting";
	/** One-sentence summary, when Lecture Companion has written one. */
	sentence: string | null;
}

/** One transcript paragraph: `start` seconds into the recording. */
export interface TranscriptParagraph {
	start: number;
	text: string;
}

/** What the lecture tools need from Lecture Companion (its public API, version 1). */
export interface LectureSource {
	courses(): string[];
	lectures(course?: string): LectureInfo[];
	transcript(path: string): Promise<TranscriptParagraph[]>;
}

export interface ToolDefinition {
	name: string;
	description: string;
	parameters: JsonSchema;
	/** True when the tool writes to the vault and therefore needs approval. */
	mutates: boolean;
	execute(args: Record<string, unknown>, ctx: ToolContext): Promise<string>;
}

export interface AgentCallbacks {
	onAssistantStart?(): void;
	onAssistantDelta?(content: string): void;
	onThinkingDelta?(thinking: string): void;
	onAssistantDone?(message: ChatMessage): void;
	onToolStart?(call: ToolCall): void;
	onToolDone?(call: ToolCall, result: string, ok: boolean): void;
	/** The agent's own search before the model's first reply found these passages; called before the model is asked. */
	onFound?(block: FoundBlock): void;
	onStatus?(text: string): void;
	/** A request the server has to read from its beginning was sent: about how many tokens, and how many seconds that takes here (null when the speed is not known). */
	onReading?(tokens: number, seconds: number | null): void;
	/** The passages found did not answer the question; the model is asked again, with everything. */
	onLookFurther?(): void;
	/** The agent answered the model's "shall I proceed?" for the user; `text` is the injected user turn. */
	onAutoContinue?(text: string): void;
	/** A write was approved and applied during `call`; `change` is its undo record. */
	onChange?(change: ChangeRecord, call: ToolCall): void;
	/** Token counts of the latest model call, for a context meter. */
	onUsage?(usage: UsageInfo): void;
}
