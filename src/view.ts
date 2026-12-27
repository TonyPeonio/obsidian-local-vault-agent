import { chatModelOptions } from "./model-picker";
import { sameModel } from "./ollama";
import { ItemView, MarkdownRenderer, Notice, WorkspaceLeaf, normalizePath, setIcon } from "obsidian";
import type LocalVaultAgentPlugin from "./main";
import { GROUNDING_PREFIX, QUESTION_CONTINUE_TEXT, QUESTION_FOLLOW_THROUGH_TEXT, askedFolders, asksAboutOpenFile, asksAboutOpenNote, isAgentLine, newConversation, type Conversation } from "./agent";
import { unattendedWrites } from "./approval";
import { recordOutcomes, restoredCards, type ToolOutcome } from "./chat-restore";
import type { Lease } from "./busy";
import { MAX_IMAGES_PER_MESSAGE, attachmentName, checkImage, withImages, type ReadImage } from "./composer-images";
import { ComposerSuggest } from "./composer-suggest";
import { changesSince, lastQuestion, questionText } from "./edit-question";
import type { EditOutcome, EditProgress } from "./edit-run";
import type { SelectionEdit } from "./edit-selection";
import { commandAllowedOn } from "./excluded";
import { AS_INSTALLED, excludedSince } from "./excluded-since";
import { ownPrompts, parseOwnPrompt, promptsReply, slashItems, type FilledPrompt, type OwnPrompt } from "./own-prompts";
import { checkLabel, parseCheckRequest, type GardenCheck } from "./garden-checks";
import type { GardenFix, GardenReport } from "./gardener";
import { addLinksLabel, type OrphanHome, type OrphanProposal } from "./orphan-homes";
import { addRelatedLabel, addableRelated, type RelatedProposal } from "./related";
import { folderMentions, folderNames, withoutFolders } from "./folder-scope";
import { droppedLinks } from "./dropped-link";
import { mentionItems } from "./mention-items";
import { hasReadableText } from "./readable";
import { HELP_TEXT, attachMentions, correctedCommand, hasAttachedNotes, namesInVault, parseSlash, unknownSlash, unknownSlashReply, unusedWords, unusedWordsReply, wordsAfter, type UnknownSlash } from "./mentions";
import { MessageQueue, queuePreview, restoredDraft, typedOf, withDraft, type QueuedMessage } from "./message-queue";
import { conversationToMarkdown } from "./transcript";
import { wholeChat } from "./earlier";
import { localDate } from "./note-lines";
import { QuizSession, isNonAnswer, parseQuizRequest, questionMarkdown, renderReview, resultMarkdown, reviewNotePath, selectQuizNotes } from "./quiz";
import { VoiceRecorder } from "./voice";
import { t, type I18nKey } from "./i18n";
import { log } from "./log";
import { SAMPLE_QUESTIONS } from "./sample";
import { ScrollFollow } from "./scroll-follow";
import { downloadText } from "./model-download";
import { isModelMissing, isSetupProblem, memoryProblem } from "./setup";
import { SLOW_NUM_CTX, describeChange } from "./slow-machine";
import { StreamRenderer, nextRenderDelay } from "./stream-blocks";
import { describeCall, describePassage, describeResult, iconFor } from "./tool-cards";
import { copyAsWritten, copyBlockAsWritten, drawnApart } from "./drawn-page";
import { withoutModelText } from "./report";
import { ApprovalModal } from "./approval-modal";
import { newRisks } from "./note-risks";
import { forDrawing } from "./safe-markdown";
import { linkNoteTimestamps, modelTurn, playAt, turnNotes, type Timestamp } from "./timestamps";
import { TurnProgress, formatDuration, formatTokens, phaseText, shouldNotify, summaryText } from "./turn-progress";
import { stillApplied } from "./undo";
import type { ChangeRecord, ChatMessage, FoundBlock, FoundCard, SaidBlock, ToolCall, UsageInfo } from "./types";
import { FIND_LIMIT, cardTarget, findWords, foundBlock, foundLinks, readFound, restoredFound } from "./found";
import { SAID_ASK, SAID_LIMIT, readSaid, restoredSaid, saidBlock, saidLecture, saidLinks, saidWords } from "./said";
import { canPlayRecording, canSearchLectures, formatTimestamp } from "./lecture-companion";

export const VIEW_TYPE = "local-vault-agent-view";

const SUGGESTIONS: I18nKey[] = ["view.chip.written", "view.chip.compile", "view.chip.cleanup", "view.chip.reformat"];

/** The message behind "Summarize “Note”": the note as a link, so it is attached and there is no doubt which one is meant. */
function summarizeRequest(path: string, name: string): string {
	return `Summarize [[${path.replace(/\.md$/i, "")}|${name}]] with the key points as bullets.`;
}

/**
 * The commands whose answer is a message of the conversation that takes work to make (or, for
 * `/help`, is simply long): picked from the `/` list while a reply is being written, they wait in
 * the queue for it (see `runSlash`).
 */
const ANSWERS_IN_CHAT = new Set(["help", "check", "related", "garden", "prompts"]);

/** Homes for orphans as the plugin hands them over: the proposal, and the optional question to the model about those without one. */
export interface OrphanOffer {
	proposal: OrphanProposal | null;
	ask: { label: string; prompt: string } | null;
}

/** A message as it was asked, without its place in the queue. */
type Asked = Omit<QueuedMessage, "id">;

export class AgentView extends ItemView {
	private conversation: Conversation = newConversation();
	private messagesEl!: HTMLElement;
	private inputEl!: HTMLTextAreaElement;
	private sendBtn!: HTMLButtonElement;
	private statusEl!: HTMLElement;
	private modelSelect!: HTMLSelectElement;
	/** The bar above the message box that says changes are being written without a diff, with "Turn off". */
	private approveAllEl!: HTMLElement;
	private approveAllText!: HTMLElement;
	private approveAllShown: "chat" | "setting" | null = null;
	/** The question being edited, and what stood in the message box before; null when none is. */
	private editing: { message: ChatMessage; draft: string } | null = null;
	/** The message the model is answering; null when it answers none. */
	private asking: { item: QueuedMessage; inChat: () => ChatMessage | undefined; made: ChangeRecord[] } | null = null;
	/** The panel is gone: what still ends of its last turn no longer says what is typed in the message box. */
	private closed = false;
	private editBar!: HTMLElement;
	private editText!: HTMLElement;
	/** The bar that names a scheduled job while it runs, with "Stop". */
	private jobBarEl!: HTMLElement;
	private jobBarText!: HTMLElement;
	private jobStopBtn!: HTMLButtonElement;
	private unsubscribeBusy: (() => void) | null = null;
	/** The right to use the model while a chat turn or a quiz step of this view runs; Stop aborts through it. */
	private lease: Lease | null = null;
	/** Turns (by their list of reported changes) that already show the partial-undo offer. */
	private partialOffered = new WeakSet<ChangeRecord[]>();
	private running = false;
	/** True while a mechanical /garden fix is being applied (its diffs are open). */
	private gardening = false;
	/** Messages sent while the model was busy; they go out, in order, when it is free. */
	private queue = new MessageQueue();
	private queueEl!: HTMLElement;
	/** What `/find` showed while a turn was running: it joins the saved chat when the turn is over, so the turn's own messages stay together. */
	private asides: ChatMessage[] = [];
	/** Vault paths of pictures pasted or dropped into the message box, sent with the next message. */
	private pendingImages: string[] = [];
	private pendingEl!: HTMLElement;
	private unsubscribeStatus: (() => void) | null = null;
	private unsubscribeGists: (() => void) | null = null;
	private unsubscribeSetup: (() => void) | null = null;
	private usage: UsageInfo | null = null;
	/** Size of the prompt before any conversation (system prompt and tools), learned from the first call of a chat: the guess for "Reading about N tokens…" in a new chat. */
	private prefixTokens: number | null = null;
	private suggest: ComposerSuggest | null = null;
	/** The quiz in progress: while set, the composer's messages are answers, graded instead of sent to the agent. */
	private quiz: QuizSession | null = null;
	private quizSources = new Map<string, string>();
	/** What was excluded when the running quiz was made of them. */
	private quizExcluded = "";
	private quizBusy = false;
	private micBtn: HTMLButtonElement | null = null;
	/** How each tool call of this session ended, written onto the saved chat so a restored one is drawn as it was. */
	private outcomes = new WeakMap<ToolCall, ToolOutcome>();
	private recorder = new VoiceRecorder();
	/** Not visible: what a screen reader is told once, such as a reply that has finished streaming. */
	private announcerEl!: HTMLElement;
	/** Whether new text pulls the list to the bottom: only while the reader is there. */
	private follow = new ScrollFollow();
	private jumpBtn!: HTMLButtonElement;
	private resized: ResizeObserver | null = null;
	/** The saved chat being read and drawn when the panel opens; whatever adds to the conversation waits for it (`whenRestored`). */
	private restored: Promise<void> | null = null;

	constructor(
		leaf: WorkspaceLeaf,
		private plugin: LocalVaultAgentPlugin,
	) {
		super(leaf);
	}

	getViewType(): string {
		return VIEW_TYPE;
	}
	getDisplayText(): string {
		return t("view.title");
	}
	getIcon(): string {
		return "bot";
	}

	async onOpen(): Promise<void> {
		this.closed = false;
		const root = this.contentEl;
		root.empty();
		root.addClass("lva-root");

		// Header
		const header = root.createDiv({ cls: "lva-header" });
		this.modelSelect = header.createEl("select", { cls: "dropdown lva-model-select", attr: { "aria-label": t("view.modelSelect") } });
		this.modelSelect.addEventListener("change", () => {
			this.plugin.settings.model = this.modelSelect.value;
			void this.plugin.saveSettings();
			// As the settings tab does: whether read_image is offered depends on the chat model when no vision model is set.
			void this.plugin.refreshVision();
		});
		void this.populateModels();
		const newChat = header.createEl("button", { cls: "clickable-icon lva-icon-btn", attr: { "aria-label": t("view.newChat") } });
		setIcon(newChat, "plus");
		newChat.addEventListener("click", () => this.resetConversation());
		const pastChats = header.createEl("button", { cls: "clickable-icon lva-icon-btn", attr: { "aria-label": t("view.pastChats") } });
		setIcon(pastChats, "history");
		pastChats.addEventListener("click", () => void this.plugin.showPastChats(this));
		const copyChat = header.createEl("button", { cls: "clickable-icon lva-icon-btn", attr: { "aria-label": t("view.copyChat") } });
		setIcon(copyChat, "clipboard-copy");
		copyChat.addEventListener("click", () => {
			const md = conversationToMarkdown(wholeChat(this.conversation));
			if (!md.trim()) {
				new Notice("Nothing to copy yet.");
				return;
			}
			void navigator.clipboard.writeText(md);
			new Notice("Conversation copied as markdown.");
		});
		const refresh = header.createEl("button", { cls: "clickable-icon lva-icon-btn", attr: { "aria-label": t("view.refreshModels") } });
		setIcon(refresh, "refresh-cw");
		refresh.addEventListener("click", () => void this.populateModels(true));

		// Messages
		// A live region: screen readers announce new messages as they arrive. A reply that is being
		// written is kept out of it (it changes several times a second) and read once when it is finished.
		this.messagesEl = root.createDiv({ cls: "lva-messages", attr: { role: "log", "aria-live": "polite", "aria-label": t("view.messages") } });
		this.messagesEl.addEventListener("copy", (e) => copyAsWritten(e, this.messagesEl));
		this.messagesEl.addEventListener("click", copyBlockAsWritten);
		this.announcerEl = root.createDiv({ cls: "lva-sr-only", attr: { role: "status", "aria-live": "polite" } });
		// Scrolled up to read: new text stays below, and this button goes to it.
		this.messagesEl.addEventListener(
			"scroll",
			() => {
				this.follow.onScroll(this.messagesEl);
				this.syncJump();
			},
			{ passive: true },
		);
		// The list gets shorter when a bar, the queue or a taller message box appears under it: a reader
		// who was at the end stays at the end.
		this.resized?.disconnect();
		this.resized = new ResizeObserver(() => {
			if (this.follow.pinned) this.messagesEl.scrollTop = this.messagesEl.scrollHeight;
		});
		this.resized.observe(this.messagesEl);
		// The wheel, a key or a finger says "up" before the list has moved; taken at its word, so that
		// text arriving in the same instant does not pull the list back down first.
		const up = () => {
			this.follow.scrollingUp(this.messagesEl);
			this.syncJump();
		};
		this.messagesEl.addEventListener("wheel", (e) => e.deltaY < 0 && up(), { passive: true });
		this.messagesEl.addEventListener("keydown", (e) => ["PageUp", "ArrowUp", "Home"].includes(e.key) && up());
		let touchY: number | null = null;
		this.messagesEl.addEventListener("touchstart", (e) => void (touchY = e.touches[0]?.clientY ?? null), { passive: true });
		this.messagesEl.addEventListener(
			"touchmove",
			(e) => {
				const y = e.touches[0]?.clientY;
				// The finger moves down to bring earlier text into view.
				if (touchY !== null && y !== undefined && y > touchY + 4) up();
			},
			{ passive: true },
		);
		this.jumpBtn = root.createDiv({ cls: "lva-jump-row" }).createEl("button", { cls: "lva-jump" });
		setIcon(this.jumpBtn.createSpan({ cls: "lva-jump-icon" }), "arrow-down");
		this.jumpBtn.createSpan({ text: t("view.jump") });
		this.jumpBtn.addEventListener("click", () => {
			this.scrollToBottom(true);
			this.inputEl.focus();
		});
		this.jumpBtn.hide();
		this.renderWelcome();
		this.beginRestore();

		// "Approve all" is never silent: while changes are written without a diff, this bar says so.
		this.approveAllEl = root.createDiv({ cls: "lva-approve-all", attr: { role: "status" } });
		setIcon(this.approveAllEl.createSpan({ cls: "lva-approve-all-icon" }), "alert-triangle");
		this.approveAllText = this.approveAllEl.createSpan({ cls: "lva-approve-all-text" });
		const approveOff = this.approveAllEl.createEl("button", { cls: "lva-chip", text: t("view.approveAll.off") });
		approveOff.addEventListener("click", () => this.turnOffApproveAll());
		this.approveAllEl.hide();

		// A scheduled job has the model: the chat says so (a message sent now waits in the queue) and can stop it.
		this.jobBarEl = root.createDiv({ cls: "lva-job-bar", attr: { role: "status" } });
		setIcon(this.jobBarEl.createSpan({ cls: "lva-job-bar-icon" }), "clock");
		this.jobBarText = this.jobBarEl.createSpan({ cls: "lva-job-bar-text" });
		this.jobStopBtn = this.jobBarEl.createEl("button", { cls: "lva-chip", text: t("job.stop") });
		this.jobStopBtn.addEventListener("click", () => this.plugin.stopJob());
		// Messages sent while the model is busy wait here, visibly, until it is free.
		this.queueEl = root.createDiv({ cls: "lva-queue", attr: { role: "status" } });
		this.queueEl.hide();
		this.unsubscribeBusy = this.plugin.busy.onChange(() => {
			this.syncJobBar();
			// (Drawn only: with two panels open, each would write its own box over the unsent text of the other.)
			this.drawQueue();
			this.scheduleDrain();
		});
		this.syncJobBar();

		// The last question is being edited: says what sending it does, with a way out.
		this.editBar = root.createDiv({ cls: "lva-job-bar", attr: { role: "status" } });
		setIcon(this.editBar.createSpan({ cls: "lva-job-bar-icon" }), "pencil");
		this.editText = this.editBar.createSpan({ cls: "lva-job-bar-text" });
		this.editBar.createEl("button", { cls: "lva-chip", text: t("view.edit.cancel") }).addEventListener("click", () => {
			this.cancelEdit();
			this.inputEl.focus();
		});
		this.editBar.hide();

		// Pictures pasted or dropped into the message box wait here until the message is sent.
		this.pendingEl = root.createDiv({ cls: "lva-pending" });
		this.pendingEl.hide();

		// Composer
		const composer = root.createDiv({ cls: "lva-composer" });
		this.inputEl = composer.createEl("textarea", {
			cls: "lva-input",
			attr: { placeholder: t("view.input.placeholder"), rows: "2", "aria-label": t("view.input.label") },
		});
		// Registered before the Enter-to-send handler so picking a suggestion wins.
		this.suggest = new ComposerSuggest(this.inputEl, composer, [
			{
				char: "@",
				items: (q) => mentionItems(q, this.plugin.vault.listNotes(), () => this.plugin.vault.listAttachments()),
				pick: (item, replace) => replace(`[[${item.key}]] `),
			},
			{
				char: "/",
				items: (q) => slashItems(q, this.ownPrompts()),
				pick: (item, replace) => {
					// One of the user's own goes into the box: words may follow, and Enter sends it.
					if (item.key.startsWith("own:")) return replace(`${item.title} `);
					replace("");
					void this.runSlash(item.key);
				},
			},
		]);
		this.inputEl.addEventListener("keydown", (e) => {
			if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
				e.preventDefault();
				void this.submit();
			} else if (e.key === "Escape" && this.editing) {
				e.preventDefault();
				this.cancelEdit();
			} else if (e.key === "ArrowUp" && !this.inputEl.value && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
				// As in a terminal: the last question again, to correct it.
				this.beginEdit();
				if (this.editing) e.preventDefault();
			}
		});
		this.inputEl.addEventListener("input", () => this.autoGrow());
		// A picture from the clipboard is saved as an attachment and read with the vision model.
		this.inputEl.addEventListener("paste", (e) => {
			const data = e.clipboardData;
			const files = Array.from(data?.files ?? []).filter((f) => f.type.startsWith("image/"));
			// Text copied from an office document comes with a picture of itself: the text is what is pasted.
			if (files.length === 0 || data?.getData("text/plain")) return;
			e.preventDefault();
			void this.addImages(files);
		});
		composer.addEventListener("dragover", (e) => {
			if (!e.dataTransfer?.types.includes("Files")) return;
			e.preventDefault();
			composer.addClass("lva-drop");
		});
		composer.addEventListener("dragleave", () => composer.removeClass("lva-drop"));
		composer.addEventListener("drop", (e) => {
			composer.removeClass("lva-drop");
			const files = Array.from(e.dataTransfer?.files ?? []);
			if (files.length === 0) {
				const links = droppedLinks(e.dataTransfer?.getData("text/plain") ?? "", this.app.vault.getName(), this.plugin.vault);
				// Any other text is dropped as the browser does it.
				if (links === null) return;
				e.preventDefault();
				e.stopPropagation();
				this.insertLinks(links);
				return;
			}
			e.preventDefault();
			e.stopPropagation();
			void this.addImages(files);
		});
		this.inputEl.addEventListener("focus", () => {
			this.updateMic();
			this.syncApproveAll();
			// About to write a message: have the model loaded and its prompt read by the time it is sent.
			this.plugin.warmModel();
		});
		// Something else is looked at, another window perhaps, and Obsidian may be closed from there.
		this.inputEl.addEventListener("blur", () => void this.plugin.draft.flush());
		// Voice input goes through Lecture Companion's whisper server; without it there is no button.
		this.micBtn = composer.createEl("button", { cls: "clickable-icon lva-mic", attr: { "aria-label": t("view.mic") } });
		setIcon(this.micBtn, "mic");
		this.micBtn.addEventListener("click", () => void this.toggleMic());
		this.updateMic();
		this.sendBtn = composer.createEl("button", { cls: "mod-cta lva-send" });
		this.setSendState(false);
		this.sendBtn.addEventListener("click", () => {
			if (this.running) this.stop();
			else void this.submit();
		});

		// No role="status": the line is rewritten every second during a turn, and a live region would
		// read each tick aloud ahead of the reply (the messages log is the live region).
		this.statusEl = root.createDiv({ cls: "lva-status" });
		// First open of the chat: the setup checklist, once.
		if (!this.plugin.settings.setupShown) {
			this.plugin.settings.setupShown = true;
			void this.plugin.saveSettings();
			this.plugin.openSetup();
		}
		this.unsubscribeStatus = this.plugin.onIndexStatus(() => this.updateStatus());
		this.unsubscribeGists = this.plugin.onGistStatus(() => this.updateStatus());
		// During a turn the line is written anew every second as it is; many times a second would leave no time to read how the turn goes.
		this.unsubscribeSetup = this.plugin.setupRun.onChange(() => !this.running && !this.quizBusy && this.updateStatus());
		this.updateStatus();
	}

	async onClose(): Promise<void> {
		this.stop();
		// Stopped before the agent took the question in, it is in no chat.
		if (this.asking && !this.asking.inChat()) this.backToBox([this.asking.item]);
		// What is kept is what was typed last in any panel: what stands in this one would be lost when that was another.
		const left = this.typedText();
		const [other] = this.others();
		if (!this.closed && left.trim() && other) {
			other.notTyped.push(...this.notTyped);
			other.backToBox([{ id: 0, text: left, attach: true, images: [] }]);
		} else if (left.trim()) this.keepDraft();
		this.closed = true;
		void this.plugin.draft.flush();
		// A model list still on its way must not fill a picker that is gone.
		this.modelListRequest++;
		this.recorder.cancel();
		this.unsubscribeStatus?.();
		this.unsubscribeStatus = null;
		this.unsubscribeGists?.();
		this.unsubscribeGists = null;
		this.unsubscribeSetup?.();
		this.unsubscribeSetup = null;
		this.unsubscribeBusy?.();
		this.unsubscribeBusy = null;
		this.resized?.disconnect();
		this.resized = null;
	}

	/** Puts links where the cursor is in the message box, apart from the words around them. */
	private insertLinks(links: string): void {
		const { value, selectionStart: from, selectionEnd: to } = this.inputEl;
		this.inputEl.setRangeText(`${/\S$/.test(value.slice(0, from)) ? " " : ""}${links}${/^\s/.test(value.slice(to)) ? "" : " "}`, from, to, "end");
		this.autoGrow();
		this.inputEl.focus();
	}

	/**
	 * Put text into the composer and focus it (used by commands). With `keepDraft`, what is being
	 * typed there stays, after the new text (`withDraft`): for what is started from outside the
	 * chat, such as an entry of a right-click menu, where a half-typed question would be lost with
	 * no way back.
	 */
	prefill(text: string, keepDraft = false): void {
		this.cancelEdit();
		this.inputEl.value = keepDraft ? withDraft(text, this.inputEl.value) : text;
		this.autoGrow();
		this.inputEl.focus();
	}

	/**
	 * Send a message programmatically (used by commands). `attachMentioned` is off for prompts that
	 * only list notes. What the user is typing in the message box is left alone. With `edit` the
	 * message is an edit of selected text whose place is known (see `runEdit`).
	 */
	async send(text: string, attachMentioned = true, more: Pick<Asked, "edit" | "typed" | "excluded"> = {}): Promise<void> {
		await this.accept(text.trim(), attachMentioned, [], false, more);
	}

	/**
	 * Resolves when the chat saved by the last session has been read and drawn (at once when there
	 * was none, or the panel has long been open). A panel opened by a command is handed to that
	 * command while the file is still being read: a message sent then started a turn in an empty
	 * conversation, the saved one was never drawn, and the end of the turn wrote over it.
	 */
	async whenRestored(): Promise<void> {
		await this.restored;
	}

	/** Starts reading the saved chat; called once, when the panel opens. */
	private beginRestore(): void {
		// A chat that cannot be read is no reason to keep every later message waiting.
		const chat = this.restoreChat().catch((err: unknown) => log.warn(`The saved chat could not be drawn: ${err instanceof Error ? err.message : String(err)}`));
		this.restored = Promise.all([chat, this.restoreDraft()]).then(() => undefined);
	}

	/** What was typed and not sent when the panel was closed, or Obsidian, stands in the message box again. */
	private async restoreDraft(): Promise<void> {
		const draft = await this.plugin.draft.load();
		// (One panel has it, and not each that is opened: joined when Obsidian quits, it would be there twice.)
		if (!draft || this.others().some((other) => other.unsent().includes(draft))) return;
		// (Someone may have begun to type while the file was read.)
		this.inputEl.value = this.inputEl.value.trim() ? restoredDraft([{ text: draft }], this.inputEl.value) : draft;
		this.autoGrow();
	}

	private modelListRequest = 0;

	/** Another model was chosen or installed outside this panel (the setup checklist, the settings): the picker shows it. */
	refreshModels(): void {
		void this.populateModels();
	}

	/**
	 * Fills the model picker: the models the agent can use, each with its size and whether it is in
	 * memory now (one request for the list, one for what is loaded). Called when the panel opens, by
	 * the refresh button, after each reply, when the chosen model has just been loaded, and when
	 * something outside the panel changed it (`refreshModels`).
	 */
	private async populateModels(notify = false): Promise<void> {
		const request = ++this.modelListRequest;
		const client = this.plugin.client;
		let models: Awaited<ReturnType<typeof client.listModels>> | null = null;
		let running: Awaited<ReturnType<typeof client.ps>> = [];
		let error = "";
		try {
			// What is loaded is a nicety: a server without /api/ps still gets its list.
			[models, running] = await Promise.all([client.listModels(), client.ps().catch(() => [])]);
		} catch (err) {
			error = (err as Error).message ?? String(err);
		}
		// A newer refresh is on its way, or the panel was closed meanwhile.
		if (request !== this.modelListRequest) return;
		// Read now, not before the requests: the user may have picked another model while they ran.
		const current = this.plugin.settings.model;
		this.modelSelect.empty();
		if (!models) {
			this.modelSelect.createEl("option", { value: current, text: current });
			this.modelSelect.value = current;
			if (notify) new Notice(t(client.provider === "ollama" ? "notice.models.unreachable.ollama" : "notice.models.unreachable.server", { error }));
			return;
		}
		const options = chatModelOptions(models, running, current);
		for (const o of options) {
			const el = this.modelSelect.createEl("option", { value: o.value, text: o.label });
			if (o.current) el.selected = true;
		}
		if (notify) {
			const n = options.filter((o) => o.usable).length;
			new Notice(t(n === 1 ? "notice.models.found.one" : "notice.models.found", { n }));
		}
	}

	/** Whether the empty chat shows questions made from the vault; false while Obsidian has not read it yet, or there is too little in it. */
	private startersShown = false;

	/** Obsidian has read the vault: an empty chat that had no questions about it yet gets them. */
	refreshWelcome(): void {
		const el = this.messagesEl?.querySelector(".lva-welcome");
		if (!el || this.startersShown || this.plugin.starterQuestions().length === 0) return;
		el.remove();
		this.renderWelcome();
	}

	private renderWelcome(): void {
		const el = this.messagesEl.createDiv({ cls: "lva-welcome" });
		el.createEl("p", { text: t("view.welcome") });
		el.createEl("p", { cls: "lva-welcome-hint", text: t("view.welcome.hint") });
		el.createDiv({ cls: "lva-welcome-group", text: t("view.welcome.ask") });
		const list = el.createDiv({ cls: "lva-suggestions" });
		const starters = this.plugin.starterQuestions();
		this.startersShown = starters.length > 0;
		for (const s of starters) {
			const text = s.kind === "topic" ? t("view.starter.topic", { name: s.name }) : s.kind === "recent" ? t("view.starter.recent", { name: s.name }) : t("view.starter.tasks");
			// "Summarize" names the note by its path: two notes may share a name, and the linked one is attached.
			const message = s.kind === "recent" ? summarizeRequest(s.path, s.name) : text;
			// These two are answered by the whole assistant, never from a few passages: whoever clicks one on a slow computer knows it before.
			const slow = s.kind !== "topic" && this.plugin.startsSlowly();
			const box = slow ? list.createDiv({ cls: "lva-starter-slow" }) : list;
			const chip = box.createEl("button", { cls: "lva-chip lva-starter", text });
			if (slow) box.createDiv({ cls: "lva-welcome-hint", text: t("slow.starter") });
			chip.addEventListener("click", () => {
				if (!this.running) void this.send(message);
			});
		}
		// With questions about the vault itself, the two templates that ask are left out: those are what they stand for.
		for (const key of starters.length > 0 ? SUGGESTIONS.slice(1, 2) : SUGGESTIONS) {
			const s = t(key);
			const chip = list.createEl("button", { cls: "lva-chip", text: s });
			chip.addEventListener("click", () => this.prefill(s.endsWith("…?") || s.endsWith("…") ? s.replace(/…\??$/, "") : s, true));
		}
		el.createDiv({ cls: "lva-welcome-group", text: t("view.welcome.noModel") });
		const free = el.createDiv({ cls: "lva-suggestions" });
		free.createEl("button", { cls: "lva-chip", text: t("view.chip.garden") }).addEventListener("click", () => void this.runSlash("garden"));
		free.createEl("button", { cls: "lva-chip", text: t("view.chip.find") }).addEventListener("click", () => void this.runSlash("find"));
		const start = el.createDiv({ cls: "lva-suggestions lva-start" });
		const sample = start.createEl("button", { cls: "lva-chip mod-cta", text: t("view.welcome.sample") });
		sample.addEventListener("click", () => void this.plugin.trySample());
		const setup = start.createEl("button", { cls: "lva-chip", text: t("view.welcome.setup") });
		setup.addEventListener("click", () => this.plugin.openSetup());
	}

	/** Re-renders the saved conversation (if any) when the panel opens. */
	private async restoreChat(): Promise<void> {
		const messages = await this.plugin.loadChat();
		const earlier = this.plugin.lastChatEarlier ?? [];
		if (!messages || messages.length + earlier.length === 0 || this.conversation.messages.length > 0) return;
		this.conversation = { id: this.plugin.lastChatId ?? newConversation().id, messages, earlier, approveAll: false };
		this.usage = this.plugin.lastChatUsage;
		this.messagesEl.querySelector(".lva-welcome")?.remove();
		await this.renderHistory(wholeChat(this.conversation), t("view.restored"), earlier.length);
		this.updateStatus();
		this.scrollToBottom(true);
	}

	/** Saves the conversation, with how each tool call ended, so it can be drawn again after a restart. */
	private saveChat(): void {
		recordOutcomes(this.conversation.messages, this.outcomes);
		// The list for what is cut later is made now: the file is written in a moment, and the next message may have moved something there by then.
		this.plugin.saveChat(this.conversation.messages, this.conversation.id, this.usage, (this.conversation.earlier ??= []));
	}

	/** Draws a saved chat; the model no longer gets the first `unread` of its messages. */
	private async renderHistory(messages: ChatMessage[], note = t("view.restored"), unread = 0): Promise<void> {
		const chat = this.conversation;
		for (let i = 0; i < messages.length; i++) {
			// Another chat took its place while this one was being drawn.
			if (this.conversation !== chat) return;
			if (unread > 0 && i === unread) this.unreadLine();
			const m = messages[i];
			if (m.role === "user") {
				if (isAgentLine(m.content)) {
					this.messagesEl.createDiv({ cls: "lva-msg lva-note", text: "(auto-continued)" });
				} else {
					this.userBubble(m.content.split("\n\n(The user attached")[0]);
				}
			} else if (m.role === "assistant") {
				const root = this.messagesEl.createDiv({ cls: "lva-msg lva-assistant" });
				// The passages the plugin found itself, as the cards they were (without "That's enough": nothing is running).
				const found = restoredFound(m, (path) => this.plugin.vault.exists(path));
				if (m.aside && m.said !== undefined) {
					// A `/said`: its cards again, the time playing only when the recording still can; as for `/find`, one line when every note is gone.
					const said = restoredSaid(m, (path) => this.plugin.vault.exists(path));
					await this.drawSaid(root, !said && readSaid(m.said) !== null ? t("said.allGone") : m.content, said);
					continue;
				}
				if (m.aside) {
					// A `/find`: the cards are the reply; the line saved with them is for the copied conversation.
					// It names every note that was found, as links. When no card is left (each note deleted,
					// renamed or excluded since) that line is not drawn in their place: a click on one of its
					// links would create the missing note, and it names the notes of a folder excluded since.
					const allGone = !found && readFound(m.found) !== null;
					await this.drawFind(root, allGone ? t("find.allGone") : m.content, found);
					// An edit of the selected text can still be taken back.
					for (const id of Array.isArray(m.changes) ? m.changes : []) this.offerUndo(root, this.plugin.undo.byId(id));
					continue;
				}
				if (m.content.trim()) {
					const bubble = root.createDiv({ cls: "lva-bubble lva-markdown" });
					await this.renderMarkdown(m.content, bubble);
					// Only a reply of the model, as during the session: one the plugin wrote itself (a quiz step, `/help`, `/garden`) never had playable times.
					if (modelTurn(messages, i)) this.playableTimestamps([bubble], this.turnNotes(messages, i));
					const question = questionBefore(messages, i);
					addAnswerActions(this, root, m.content, question ? questionText(question) : "");
					if (m.quick) addLookFurther(this, root, question);
				}
				// Each card as it ended: failed calls red, a call the turn never finished marked as stopped,
				// and the Undo button of every write that is still in the change history.
				for (const restored of restoredCards(messages, i)) {
					const card = createToolCard(root, restored.call, restored.state === "ok" ? "lva-tool-ok" : restored.state === "error" ? "lva-tool-error" : "lva-tool-unfinished");
					if (restored.result === null) card.querySelector(".lva-tool-args")?.setText(t("view.tool.stopped"));
					else fillToolResult(card, restored.call, restored.result, restored.state === "ok");
					for (const id of restored.changes) {
						const change = this.plugin.undo.byId(id);
						// The id alone is not proof: a history file that was reset numbers its changes from 1 again.
						if (change && change.chat === this.conversation.id) addUndoButton(this.plugin, card, change);
					}
				}
				if (found) renderFound(this, root, found);
			}
		}
		if (this.conversation !== chat) return;
		this.messagesEl.createDiv({ cls: "lva-msg lva-note", text: note });
		this.offerEdit();
	}

	/** A thin line that says from where on the model reads the chat: why it may not know what stands above. */
	private unreadLine(): HTMLElement {
		// Not announced: it is put between messages that were read long ago.
		return this.messagesEl.createDiv({ cls: "lva-msg lva-note lva-unread", text: t("view.unread"), attr: { "aria-live": "off" } });
	}

	/** Puts that line above the first question the model still gets, after a turn that cut the conversation. */
	private markUnread(): void {
		if (!this.conversation.earlier?.length) return;
		// From the end, by what they say: a question that never reached the agent is on screen and in no list.
		const drawn = Array.from(this.messagesEl.querySelectorAll<HTMLElement>(".lva-user"));
		let first = drawn.length;
		for (const m of [...this.conversation.messages].reverse()) {
			if (m.role !== "user" || m.nudge || isAgentLine(m.content)) continue;
			let i = first - 1;
			while (i >= 0 && drawn[i].querySelector(".lva-bubble")?.textContent?.trim() !== questionText(m)) i--;
			if (i >= 0) first = i;
		}
		if (first === drawn.length) return;
		const line = this.messagesEl.querySelector(".lva-unread") ?? this.unreadLine();
		if (line.nextElementSibling !== drawn[first]) this.messagesEl.insertBefore(line, drawn[first]);
	}

	private resetConversation(): void {
		this.leaveConversation(newConversation(), null);
		this.renderWelcome();
		this.inputEl.focus();
	}

	/** Puts the chat on screen away into the list of past chats, and an empty panel in its place, for `next`. */
	private leaveConversation(next: Conversation, usage: UsageInfo | null): void {
		this.cancelEdit();
		this.stop();
		this.quiz = null;
		this.quizSources.clear();
		this.flushAsides();
		recordOutcomes(this.conversation.messages, this.outcomes);
		this.plugin.leaveChat(this.conversation.messages, this.chatId, this.usage, this.conversation.earlier);
		this.conversation = next;
		this.syncApproveAll();
		this.usage = usage;
		this.messagesEl.empty();
		this.follow.jump();
		this.syncJump();
	}

	/** The id of the chat on screen. */
	get chatId(): string {
		const id = this.conversation.id ?? newConversation().id;
		this.conversation.id = id;
		return id;
	}

	/** Shows a past chat in place of the one on screen, which joins the list. False when it cannot be shown now. */
	async openPastChat(id: string): Promise<boolean> {
		if (this.restored) await this.restored;
		if (id === this.conversation.id) return true;
		const chat = await this.plugin.openPastChat(id);
		if (!chat) {
			new Notice(t("past.gone"));
			return false;
		}
		// Asked last, right before the change: a reply may have begun while the file was read.
		if (this.running || this.gardening || this.quizBusy) {
			new Notice(t("past.busy"));
			return false;
		}
		this.leaveConversation({ id: chat.id, messages: chat.messages, earlier: chat.earlier, approveAll: false }, chat.usage ?? null);
		this.plugin.takeUpChat(chat);
		// A message sent while it is being drawn waits for it, as after a restart.
		const date = new Date(chat.time ?? Date.now()).toLocaleDateString();
		this.restored = this.renderHistory(wholeChat(chat), t("view.past.restored", { date }), chat.earlier?.length).catch((err: unknown) => log.warn(`The past chat could not be drawn: ${err instanceof Error ? err.message : String(err)}`));
		await this.restored;
		this.updateStatus();
		this.scrollToBottom(true);
		this.inputEl.focus();
		return true;
	}

	/** Called whenever the message box has another text. (Its size follows from that in CSS, `field-sizing: content`.) */
	private autoGrow(): void {
		this.keepDraft();
	}

	/**
	 * What was typed and not sent is remembered, for when the panel is opened again: the messages
	 * that wait for the running turn, then what the box holds. While a question is being corrected
	 * the box holds that; what was typed there before is kept as well, and a question nothing was
	 * changed in is not, because it is in the chat.
	 */
	private keepDraft(): void {
		if (this.closed) return;
		this.plugin.draft.typed(this.unsent());
	}

	/** What waits in this panel, and what is being typed. */
	private unsent(): string {
		return restoredDraft(this.queue.list, this.typedText());
	}

	/** The other chat panels. (One that Obsidian is just opening has no message box yet.) */
	private others(): AgentView[] {
		return this.app.workspace.getLeavesOfType(VIEW_TYPE).flatMap(({ view }) => (view instanceof AgentView && view !== this && !view.closed && view.inputEl ? [view] : []));
	}

	private typedText(): string {
		const { editing } = this;
		const box = this.inputEl.value;
		return editing ? restoredDraft([{ text: editing.draft }], box === questionText(editing.message) ? "" : box) : box;
	}

	/**
	 * Obsidian is about to quit, or the plugin to be switched off (`closing`): a question that is still being answered would be
	 * gone, or stand there without an answer. It is in the message box after the restart, and not in the chat. But when it has
	 * changed notes already, it stays in the chat with these changes: asked again, it would make them twice.
	 * Returned is what has to be in the message box then: this question, what waits, and what is being typed.
	 */
	keepAsked(closing: boolean): string {
		// The panel is closed next, which puts what waits into the message box: that is in the file already.
		this.closed = closing;
		const waiting = [...this.queue.list];
		if (this.asking) {
			const { item, inChat, made } = this.asking;
			const again = stillApplied(made).length === 0;
			if (again) waiting.unshift(item);
			const question = inChat();
			if (again && question) this.plugin.saveChatBefore(question, () => this.saveChat());
			else this.saveChat();
		}
		return restoredDraft(waiting, this.typedText());
	}

	private setSendState(running: boolean): void {
		this.running = running;
		this.sendBtn.empty();
		setIcon(this.sendBtn, running ? "square" : "send-horizontal");
		this.sendBtn.setAttribute("aria-label", running ? t("view.stop") : t("view.send"));
		this.sendBtn.toggleClass("lva-stop", running);
	}

	/**
	 * Stops this view's running turn or quiz step. The lease is kept until that code has unwound, so
	 * it can tell it was stopped. Messages waiting in the queue are not sent either: they go back
	 * into the message box.
	 */
	private stop(): void {
		this.returnQueue();
		this.lease?.stop();
	}

	/** Whether a message has to wait: this chat is busy, or (for anything that needs the model) something else has it. */
	private mustWait(text: string, images = 0, edit = false): boolean {
		if (edit) return this.running || this.gardening || this.quizBusy || this.plugin.busy.busy;
		// `/find` and `/said` ask no model and change nothing a running turn uses: they are answered at once, whatever else is going on.
		const command = parseSlash(text)?.id;
		if (command === "find" || command === "said") return false;
		if (this.running || this.gardening || this.quizBusy) return true;
		if (!this.plugin.busy.busy) return false;
		// Commands, a mistyped command, ending a quiz and turning a check of /garden off or on need no model: they run while a scheduled job has it.
		// With a picture such a sentence is for the model, as `deliver` has it; the two must agree, or it would jump the queue only to be put back.
		return !parseSlash(text) && !this.mistypedCommand(text) && !(this.quiz !== null && QUIZ_END.test(text)) && !(this.quiz === null && images === 0 && parseCheckRequest(text) !== null);
	}

	/**
	 * A single line that begins like a command and names none ("/gardn"): the plugin answers it
	 * itself. Null for anything that is a message for the model, a path or the name of a folder or
	 * note of this vault with more words after it among them. During a quiz the message is an answer
	 * unless a command is near: "/hlep" is a slip, "/etc" may be what was asked for.
	 */
	private mistypedCommand(text: string): UnknownSlash | null {
		const unknown = unknownSlash(text, (word) => namesInVault(word, this.plugin.vault.listNotes()));
		return unknown && this.quiz !== null && unknown.nearest.length === 0 ? null : unknown;
	}

	/**
	 * What a question about "this note" or "this paper" means: the note that is open, or the PDF or text file
	 * that is open in place of one. Null when the question means one and there is none, undefined when it means neither.
	 */
	private openFor(question: string): string | null | undefined {
		const ofNote = asksAboutOpenNote(question);
		const ofFile = asksAboutOpenFile(question);
		if (!ofNote && !ofFile) return undefined;
		const note = this.plugin.vault.getActiveNotePath();
		const file = note || !ofFile ? null : this.plugin.vault.getActiveFilePath();
		if (file && hasReadableText(file)) return file;
		return ofNote ? note : undefined;
	}

	/** What is excluded now, as a message carries it (`ChatMessage.excluded`). */
	private excluded(): string {
		return this.plugin.settings.excludedFolders.join("\n");
	}

	/** Takes a message: sends it now, or queues it (visibly) while the model is busy. `excluded` is for a text that was made earlier. */
	private async accept(text: string, attach: boolean, images: string[] = [], thorough = false, { edit, typed, excluded = this.excluded() }: Pick<Asked, "edit" | "typed" | "excluded"> = {}): Promise<void> {
		if (!text) return;
		// (With a picture, "this page" is what the picture shows.)
		const openNote = attach && !edit && images.length === 0 ? this.openFor(typed ?? text) : undefined;
		// After the saved chat is in place: a message that overtook it lost that chat (see `whenRestored`).
		if (this.restored) await this.restored;
		if (attach && !edit && this.noSuchFolder(typed ?? text)) {
			this.backToBox([{ id: 0, text, attach, images, typed }]);
			return;
		}
		if (this.mustWait(text, images.length, edit !== undefined)) {
			this.queue.add(text, attach, images, thorough, { openNote, edit, typed, excluded });
			this.renderQueue();
			return;
		}
		await this.deliver({ text, attach, images, thorough, openNote, edit, typed, excluded });
	}

	/** Says that a folder named in a message is not there; the message is not sent then. (A command and an answer to a quiz question are no question to the notes; `/find` says it itself.) */
	private noSuchFolder(text: string): boolean {
		const missing = this.quiz === null && !parseSlash(text) ? askedFolders(text, this.plugin.vault).missing : [];
		if (missing.length === 0) return false;
		this.messagesEl.querySelector(".lva-welcome")?.remove();
		this.messagesEl.createDiv({ cls: "lva-msg lva-note", text: t("view.folder.none", { folder: folderNames(missing) }) });
		this.scrollToBottom(true);
		return true;
	}

	/** The question a reply of this chat answers. */
	questionOf(reply: ChatMessage): ChatMessage | undefined {
		const messages = wholeChat(this.conversation);
		return questionBefore(messages, messages.indexOf(reply));
	}

	/** "Look further" under a quick answer: the question again, for the whole assistant. */
	lookFurther(question: ChatMessage): void {
		void this.accept(t("view.quick.furtherAsk", { question: questionText(question) }), false, [], true, { excluded: question.excluded ?? AS_INSTALLED });
	}

	/**
	 * Pictures pasted or dropped into the message box: each is saved where Obsidian keeps
	 * attachments (a new file, never over an existing one) and waits above the box for the message.
	 */
	private async addImages(files: File[]): Promise<void> {
		if (!this.plugin.visionAvailable) {
			new Notice(t("notice.image.noVision"), 8000);
			return;
		}
		for (const file of files) {
			if (this.pendingImages.length >= MAX_IMAGES_PER_MESSAGE) {
				new Notice(t("notice.image.tooMany", { n: MAX_IMAGES_PER_MESSAGE }), 8000);
				break;
			}
			const check = checkImage(file);
			if (!check.ok) {
				new Notice(t(`notice.image.${check.reason}`, { name: file.name || t("notice.image.unnamed") }), 8000);
				continue;
			}
			try {
				this.pendingImages.push(await this.plugin.saveAttachment(attachmentName(file, check.extension, new Date()), await file.arrayBuffer()));
			} catch (err) {
				new Notice(t("notice.image.saveFailed", { error: (err as Error).message ?? String(err) }), 8000);
			}
		}
		this.renderPending();
		this.inputEl.focus();
	}

	/** Draws the pictures waiting for the next message, each with a button that leaves it out (the file stays in the vault). */
	private renderPending(): void {
		this.pendingEl.empty();
		this.pendingEl.toggle(this.pendingImages.length > 0);
		for (const path of this.pendingImages) {
			const name = path.slice(path.lastIndexOf("/") + 1);
			const chip = this.pendingEl.createDiv({ cls: "lva-pending-image" });
			const src = this.plugin.attachmentPreview(path);
			if (src) chip.createEl("img", { attr: { src, alt: "" } });
			chip.createSpan({ cls: "lva-pending-name", text: name });
			const remove = chip.createEl("button", { cls: "clickable-icon lva-icon-btn", attr: { "aria-label": t("view.image.remove", { name }) } });
			setIcon(remove, "x");
			remove.addEventListener("click", () => {
				this.pendingImages = this.pendingImages.filter((p) => p !== path);
				this.renderPending();
			});
		}
	}

	/** Draws the waiting messages above the message box, each with a button that takes it back. */
	/** Called whenever other messages wait than before. */
	private renderQueue(): void {
		this.keepDraft();
		this.drawQueue();
	}

	private drawQueue(): void {
		this.queueEl.empty();
		this.queueEl.toggle(this.queue.size > 0);
		if (this.queue.size === 0) return;
		const holder = this.plugin.busy.holder;
		this.queueEl.createDiv({ cls: "lva-queue-hint", text: holder?.owner === "job" ? t("view.queue.hint.job", { job: holder.label }) : t("view.queue.hint") });
		for (const item of this.queue.list) {
			const row = this.queueEl.createDiv({ cls: "lva-queued" });
			setIcon(row.createSpan({ cls: "lva-queued-icon" }), "clock");
			row.createSpan({ cls: "lva-queued-text", text: queuePreview(item.text) + (item.images.length ? ` · ${t("view.queue.images", { n: item.images.length })}` : "") });
			const back = row.createEl("button", { cls: "clickable-icon lva-icon-btn", attr: { "aria-label": t("view.queue.takeBack") } });
			setIcon(back, "undo-2");
			back.addEventListener("click", () => {
				const taken = this.queue.remove(item.id);
				if (taken) this.backToBox([taken]);
				this.renderQueue();
			});
		}
	}

	/** Messages of one's own prompts that are in the message box again: what a prompt took from a note is none of the person's own words there either. */
	private notTyped: { text: string; typed: string }[] = [];

	/** Puts messages that will not be sent back into the message box, before what is being typed there, with their pictures. */
	private backToBox(messages: QueuedMessage[]): void {
		if (messages.length === 0) return;
		this.notTyped.push(...messages.flatMap(({ text, typed }) => (typed === undefined ? [] : [{ text, typed }])));
		// (Esc would take them away with the question that is being corrected.)
		this.leaveEdit();
		this.inputEl.value = restoredDraft(messages, this.inputEl.value);
		this.autoGrow();
		const images = messages.flatMap((m) => m.images);
		if (images.length === 0) return;
		this.pendingImages = [...images, ...this.pendingImages];
		this.renderPending();
	}

	/** Empties the queue into the message box (Stop, or a turn that failed): nothing waiting is sent, nothing typed is lost. */
	private returnQueue(): boolean {
		const waiting = this.queue.clear();
		if (waiting.length === 0) return false;
		this.backToBox(waiting);
		this.renderQueue();
		return true;
	}

	/** Sends the next waiting message once the code that just finished has unwound. */
	private scheduleDrain(): void {
		if (this.queue.size === 0) return;
		window.setTimeout(() => this.drain(), 0);
	}

	private drain(): void {
		if (this.queue.size === 0 || this.mustWait(this.queue.list[0].text, this.queue.list[0].images.length, this.queue.list[0].edit !== undefined)) return;
		const item = this.queue.next();
		this.renderQueue();
		// A command ends without a turn ending, so the one after it is looked at from here.
		if (item) void this.deliver(item).finally(() => this.scheduleDrain());
	}

	/**
	 * A turn or quiz step of this chat has ended. After a stop or a failure the waiting messages are
	 * handed back (the next one would likely fail the same way, or is no longer wanted); otherwise
	 * the next one is sent.
	 */
	private turnEnded(stopped: boolean, failed: boolean): void {
		if (stopped) this.returnQueue();
		else if (failed) {
			if (this.returnQueue()) new Notice(t("notice.queue.returned"), 8000);
		} else this.scheduleDrain();
	}

	/** Says why a message cannot be sent right now. */
	private noticeBusy(): void {
		const holder = this.plugin.busy.holder;
		new Notice(holder?.owner === "job" ? t("notice.jobRunning", { job: holder.label }) : t("notice.wait"));
	}

	/** Shows the running scheduled job, if any, with its Stop button ("Stopping…" once it was pressed). */
	private syncJobBar(): void {
		const holder = this.plugin.busy.holder;
		const job = holder?.owner === "job" ? holder : null;
		this.jobBarEl.toggle(job !== null);
		if (!job) return;
		this.jobBarText.setText(t(job.stopped ? "job.stopping" : "job.running", { job: job.label }));
		this.jobStopBtn.disabled = job.stopped;
	}

	/** Shows or hides the "written without a diff" bar to match this chat's approve-all and the global setting. */
	private syncApproveAll(): void {
		const why = unattendedWrites(this.conversation.approveAll, this.plugin.settings.autoApproveEdits);
		if (why === this.approveAllShown) return;
		this.approveAllShown = why;
		if (why) this.approveAllText.setText(t(why === "chat" ? "view.approveAll.chat" : "view.approveAll.setting"));
		this.approveAllEl.toggle(why !== null);
	}

	/** One click: diffs are shown again, from the next change on (also of a turn that is running). */
	private turnOffApproveAll(): void {
		this.conversation.approveAll = false;
		if (this.plugin.settings.autoApproveEdits) {
			this.plugin.settings.autoApproveEdits = false;
			void this.plugin.saveSettings();
		}
		this.syncApproveAll();
		this.messagesEl.createDiv({ cls: "lva-msg lva-note", text: t("view.approveAll.offNote") });
		this.scrollToBottom();
	}

	private updateStatus(extra?: string): void {
		this.syncApproveAll();
		const s = this.plugin.index.status();
		const parts: string[] = [];
		if (extra) parts.push(extra);
		const { download } = this.plugin.setupRun;
		if (download) parts.push(downloadText(download));
		if (!s.enabled) parts.push(t("view.status.keyword"));
		else if (s.building) parts.push(t("view.status.indexing", { done: s.indexedFiles, pending: s.pending }));
		else if (s.lastError) parts.push(t("view.status.indexError", { error: s.lastError }));
		else parts.push(t("view.status.index", { notes: s.indexedFiles, chunks: s.totalChunks }));
		const g = this.plugin.gists.status();
		if (g.enabled) {
			if (g.lastError) parts.push(`Gists: ${g.lastError}`);
			else if (g.building || g.pending > 0) parts.push(`Gists ${g.done}/${g.total}…`);
			else parts.push(`Gists ${g.done}/${g.total}`);
		}
		let warn = false;
		if (this.usage) {
			const used = this.usage.promptTokens + this.usage.completionTokens;
			const pct = Math.round((used / this.usage.numCtx) * 100);
			warn = pct >= 85;
			parts.push(t("view.status.context", { used: formatTokens(used), total: formatTokens(this.usage.numCtx), pct }));
		}
		this.statusEl.setText(parts.join(" · "));
		this.statusEl.toggleClass("lva-ctx-warn", warn);
	}

	/**
	 * Follows what was just added to the conversation, when the reader is at the bottom. When they
	 * have scrolled up, the list stays where it is and the "jump to latest" button is shown. `force`
	 * goes to the bottom regardless (the user's own message, or the button).
	 */
	private scrollToBottom(force = false): void {
		if (force) this.follow.jump();
		if (this.follow.contentAdded()) this.messagesEl.scrollTop = this.messagesEl.scrollHeight;
		this.syncJump();
	}

	private syncJump(): void {
		this.jumpBtn.toggle(this.follow.showJump);
		this.jumpBtn.toggleClass("lva-jump-new", this.follow.hasUnseen);
		this.jumpBtn.setAttribute("aria-label", t(this.follow.hasUnseen ? "view.jump.new" : "view.jump"));
	}

	/** Runs a `/command` from the composer. */
	async runSlash(id: string): Promise<void> {
		this.suggest?.close();
		if (this.restored) await this.restored;
		// Picked from the list while a reply is being written, a command whose answer joins the
		// conversation waits for the reply like the same command typed and sent: its messages must not
		// land inside the turn's. (Run at once, /check and /related read the whole vault and then
		// threw the result away, because the chat was busy; nothing was shown and nothing waited.)
		if (ANSWERS_IN_CHAT.has(id) && (this.running || this.gardening || this.quizBusy)) {
			this.queue.add(`/${id}`, false);
			this.renderQueue();
			return;
		}
		switch (id) {
			case "find":
				// Picked from the list: the words are still to come. Sent with words, it is `runFind`.
				this.prefill("/find ", true);
				break;
			case "said":
				this.prefill("/said ", true);
				break;
			case "reformat":
				await this.plugin.reformatCurrentNote(this);
				break;
			case "summarize":
				await this.plugin.summarizeCurrentNote(this);
				break;
			case "edit":
				await this.plugin.editSelection(this);
				break;
			case "daily":
				await this.plugin.processDailyNotes(this);
				break;
			case "check":
				await this.plugin.checkNote(this);
				break;
			case "garden":
				await this.plugin.suggestImprovements(this);
				break;
			case "garden-forget":
				await this.appendExchange("/garden-forget", await this.plugin.forgetGardenLearning());
				break;
			case "garden-restore":
				await this.appendExchange("/garden-restore", await this.plugin.restoreGardenSuggestions());
				break;
			case "garden-checks":
				await this.appendExchange("/garden-checks", this.plugin.describeGardenChecks());
				break;
			case "undo":
				await this.plugin.undoLast();
				break;
			case "quiz":
				await this.plugin.startQuiz(this);
				break;
			case "concepts":
				await this.plugin.suggestConceptLinks();
				break;
			case "related":
				await this.plugin.relatedNotes(this);
				break;
			case "history":
				this.plugin.showHistory();
				break;
			case "review":
				await this.plugin.reviewPending();
				break;
			case "undo-all":
				await this.plugin.undoLastTurn();
				break;
			case "new":
				this.resetConversation();
				break;
			case "prompts":
				await this.showOwnPrompts();
				break;
			case "chats":
				await this.plugin.showPastChats(this);
				break;
			case "gists":
				new Notice("Regenerating gists in the background…");
				void this.plugin.gists.syncAll(true);
				break;
			case "index":
				if (!this.plugin.usesIndex) {
					new Notice(t("notice.index.off"));
					break;
				}
				new Notice("Rebuilding the semantic index…");
				void this.plugin.index.syncAll(true);
				break;
			case "help":
				await this.appendExchange("/help", HELP_TEXT, true);
				break;
			default:
				new Notice(`Unknown command /${id}. Type / to see the list.`);
		}
	}

	/**
	 * Answers a mistyped command ("/gardn") in the chat without the model: that it is no command,
	 * the nearest one or two as buttons that run them, and "/help" for the list. When words follow
	 * the word it may have been a message after all: one more button sends it without the slash,
	 * with the pictures that came with it if they still wait at the message box.
	 */
	private async answerMistyped(text: string, unknown: UnknownSlash, images: string[] = []): Promise<void> {
		const root = await this.appendExchange(text, unknownSlashReply(unknown), true);
		if (unknown.nearest.length === 0 && !unknown.more) return;
		const row = root.createDiv({ cls: "lva-fixes" });
		for (const command of unknown.nearest) {
			const btn = row.createEl("button", { cls: "lva-chip", text: command.name });
			btn.setAttribute("aria-label", command.description);
			btn.addEventListener("click", () => {
				btn.disabled = true;
				// Like the command typed and sent: it waits while a reply is being written. A command
				// that uses the words after it gets the ones that were typed ("/fnd gantry" is "/find gantry").
				void this.send(correctedCommand(command, text), false);
			});
		}
		if (unknown.more) this.addSendAsMessage(row, text, images);
		this.scrollToBottom();
	}

	/**
	 * The button "Send it as a message" under a line that began with a slash and was not sent: it
	 * sends the line to the agent without the slash, with the pictures that came with it if they
	 * still wait at the message box.
	 */
	private addSendAsMessage(row: HTMLElement, text: string, images: string[]): void {
		const btn = row.createEl("button", { cls: "lva-chip", text: "Send it as a message" });
		btn.setAttribute("aria-label", "Sends it to the agent without the slash at the start.");
		btn.addEventListener("click", () => {
			btn.disabled = true;
			const mine = images.filter((p) => this.pendingImages.includes(p));
			if (mine.length) {
				this.pendingImages = this.pendingImages.filter((p) => !mine.includes(p));
				this.renderPending();
			}
			// Like the message typed and sent: it waits while the model is busy.
			void this.accept(text.trim().slice(1).trim(), true, mine);
		});
	}

	/**
	 * Words typed after a command that takes none ("/check my essay for typos"): the command has
	 * run on the open note, and the words went nowhere. The chat says so under it, with the button
	 * that sends the line as a message. Shown only; it is no part of the conversation.
	 */
	private async sayUnusedWords(text: string, unused: NonNullable<ReturnType<typeof unusedWords>>, images: string[]): Promise<void> {
		const root = this.messagesEl.createDiv({ cls: "lva-msg lva-assistant" });
		await this.renderMarkdown(unusedWordsReply(unused), root.createDiv({ cls: "lva-bubble lva-markdown" }));
		this.addSendAsMessage(root.createDiv({ cls: "lva-fixes" }), text, images);
		this.scrollToBottom();
	}

	/**
	 * Adds a user line and an assistant reply that the plugin itself produced (no model call) to the
	 * chat and its history. `about` marks what the plugin says about itself (`/help`, the answer to
	 * a mistyped command): the model reads it with the next message like the rest, but the question
	 * that follows is still the first of the conversation (`ChatMessage.about`).
	 */
	private async appendExchange(userText: string, markdown: string, about = false): Promise<HTMLElement> {
		if (this.restored) await this.restored;
		this.messagesEl.querySelector(".lva-welcome")?.remove();
		this.userBubble(userText);
		const root = this.messagesEl.createDiv({ cls: "lva-msg lva-assistant" });
		await this.renderMarkdown(markdown, root.createDiv({ cls: "lva-bubble lva-markdown" }));
		// History must start with a user message, hence the pair.
		const mark = about ? { about } : {};
		this.conversation.messages.push({ role: "user", content: userText, excluded: this.excluded(), ...mark }, { role: "assistant", content: markdown, ...mark });
		this.saveChat();
		this.scrollToBottom(true);
		return root;
	}

	/**
	 * `/find <words>`: the passages of the notes that match, as cards, and nothing else. The plugin
	 * searches itself: no model is loaded or asked, so it answers at once, also while a turn or a
	 * scheduled job has the model (then not even the embedding model is asked, and the passages are
	 * found by their words). What it shows is the user's to read: it is saved with the chat and
	 * drawn again, and never sent to the model.
	 */
	private async runFind(text: string): Promise<void> {
		const typed = findWords(text) ?? "";
		// "/find price in [[Clients/B/]]"
		const { folders, missing } = folderMentions(typed, this.plugin.vault);
		const words = withoutFolders(typed);
		let found: FoundBlock | null = null;
		let reply = t("find.usage");
		if (missing.length > 0) reply = t("find.noFolder", { folder: folderNames(missing) });
		else if (words) {
			try {
				// Only what is a close match: by meaning there is always a nearest passage, and six cards
				// about something else are not "found" (the line below says that nothing matches).
				const res = await this.plugin.findPassages(words, { limit: FIND_LIMIT, wordsOnly: this.plugin.busy.busy, closeOnly: true, ...(folders.length ? { paths: folders.map((f) => `${f}/`) } : {}) });
				found = foundBlock(res.passages, words, res.kind);
			} catch (err) {
				new Notice(t("find.failed", { error: (err as Error).message ?? String(err) }), 8000);
				return;
			}
			const place = folders.length ? folderNames(folders) : t("find.everywhere");
			reply = found ? t("find.found", { place, words, kind: t(found.kind === "words" ? "found.kind.words" : "found.kind.meaning"), links: foundLinks(found) }) : t("find.none", { place, words });
		}
		const user: ChatMessage = { role: "user", content: typed ? `/find ${typed}` : "/find", aside: true };
		const answer: ChatMessage = { role: "assistant", content: reply, aside: true };
		if (found) answer.found = found;
		await this.showFind(user.content, reply, found);
		this.keepAside([user, answer]);
	}

	/** Draws a `/find` and its reply at the end of the chat. */
	private async showFind(userText: string, reply: string, found: FoundBlock | null): Promise<void> {
		this.messagesEl.querySelector(".lva-welcome")?.remove();
		this.userBubble(userText);
		await this.drawFind(this.messagesEl.createDiv({ cls: "lva-msg lva-assistant" }), reply, found);
		this.scrollToBottom(true);
	}

	/** The reply to a `/find`: its cards, or the one line that says nothing was found (or, in a chat drawn again, that what was found is gone). */
	private async drawFind(root: HTMLElement, reply: string, found: FoundBlock | null): Promise<void> {
		if (found) renderFound(this, root, found);
		else if (reply.trim()) await this.renderMarkdown(reply, root.createDiv({ cls: "lva-bubble lva-markdown" }));
	}

	/**
	 * `/said <words>`: where the words were said in the recorded lectures, as cards, found by
	 * Lecture Companion's own search of its transcripts. No model is asked. Without Lecture
	 * Companion, or with one too old to search, one sentence says so. Saved with the chat like a
	 * `/find`, and never sent to the model.
	 */
	private async runSaid(text: string): Promise<void> {
		const words = saidWords(text) ?? "";
		let said: SaidBlock | null = null;
		let reply = t("said.usage");
		if (words) {
			const lc = this.plugin.lectureCompanion();
			if (!lc) reply = t("said.noLc");
			else if (!canSearchLectures(lc)) reply = t("said.oldLc");
			else {
				try {
					// A note the user may not read (excluded) or that is gone is no card: Lecture Companion answers from its own records.
					said = saidBlock(await lc.search(words, { limit: SAID_ASK }), words, (path) => this.plugin.vault.exists(path), SAID_LIMIT, SAID_ASK);
					reply = said ? t("said.found", { words, links: saidLinks(said) }) : t("said.none", { words });
				} catch (err) {
					reply = t("said.failed", { error: err instanceof Error ? err.message : String(err) });
				}
			}
		}
		const user: ChatMessage = { role: "user", content: words ? `/said ${words}` : "/said", aside: true };
		const answer: ChatMessage = { role: "assistant", content: reply, aside: true };
		if (said) answer.said = said;
		this.messagesEl.querySelector(".lva-welcome")?.remove();
		this.userBubble(user.content);
		await this.drawSaid(this.messagesEl.createDiv({ cls: "lva-msg lva-assistant" }), reply, said);
		this.scrollToBottom(true);
		this.keepAside([user, answer]);
	}

	/** The reply to a `/said`: its cards, or its one line. */
	private async drawSaid(root: HTMLElement, reply: string, said: SaidBlock | null): Promise<void> {
		if (said) renderSaid(this, root, said);
		else if (reply.trim()) await this.renderMarkdown(reply, root.createDiv({ cls: "lva-bubble lva-markdown" }));
	}

	/** Whether the time on a `/said` card plays the recording of that lecture now (as a chat timestamp would). */
	canPlay(path: string): boolean {
		return canPlayRecording(this.plugin.lectureCompanion(), path);
	}

	/**
	 * A click on a time that plays (a chat timestamp, or the time on a `/said` card): Lecture
	 * Companion plays the recording from there, or a short notice says it could not. It is read
	 * again here: it may have been turned off, reloaded or updated since the time was drawn.
	 */
	async playRecording(path: string, seconds: number): Promise<void> {
		await playAt(this.plugin.lectureCompanion(), path, seconds, () => new Notice(t("notice.play.failed")));
	}

	/**
	 * Puts messages that are only shown (a `/find` and its reply) into the saved chat. While a turn
	 * runs they wait: the agent is adding its own messages, and a tool call must stay next to its
	 * result. They follow when the turn is over (`flushAsides`).
	 */
	private keepAside(messages: ChatMessage[]): void {
		if (this.running) {
			this.asides.push(...messages);
			return;
		}
		this.conversation.messages.push(...messages);
		this.saveChat();
	}

	/** What `/find` showed during the turn that just ended joins the conversation; the caller saves it. Returns whether there was any. */
	private flushAsides(): boolean {
		if (this.asides.length === 0) return false;
		this.conversation.messages.push(...this.asides);
		this.asides = [];
		return true;
	}

	/** The same after a quiz step, which saves the chat only when it has an answer to keep. */
	private endAsides(): void {
		if (this.flushAsides()) this.saveChat();
	}

	/** A click on a found passage: the note, at the heading the passage is under. */
	openFound(card: FoundCard, newLeaf = false): void {
		// A link to a note that is not there makes Obsidian create it: a note deleted, renamed or
		// excluded since the search must not come into being by a click.
		if (!this.plugin.vault.exists(card.path)) {
			new Notice(t("found.gone"));
			return;
		}
		void this.app.workspace.openLinkText(cardTarget(card), "", newLeaf);
	}

	/**
	 * Shows the gardener's report as an assistant message with one button per section. The report
	 * joins the conversation, so "repoint the first three broken links" typed by hand works too.
	 * Nothing is written to the vault until a button is used, and then each change is a diff.
	 * Returns whether the report was shown: not while the chat is busy, and then the caller must
	 * not record it as seen.
	 *
	 * `scoped` is for the check of one note or folder: `user` is the line the chat shows as what was
	 * asked, and `homes` the proposal for a note that is an orphan, which `markdown` then already
	 * holds, so its buttons follow the report's own.
	 */
	async showGardenReport(
		markdown: string,
		fixes: GardenFix[],
		report: GardenReport,
		legacyNote: boolean,
		dismissable: GardenCheck[] = [],
		scoped?: { user: string; homes?: OrphanOffer },
	): Promise<boolean> {
		if (this.running || this.gardening) {
			new Notice(t("notice.wait"));
			return false;
		}
		const excluded = this.excluded();
		const root = await this.appendExchange(scoped?.user ?? "/garden", markdown);
		if (!fixes.length && !legacyNote && !dismissable.length && !scoped?.homes) return true;
		const row = root.createDiv({ cls: "lva-fixes" });
		for (const fix of fixes) {
			const btn = row.createEl("button", { cls: "lva-chip", text: fix.label });
			if (fix.prompt) btn.setAttribute("aria-label", "Asks the model for a proposal; this one takes a while on a slow machine.");
			else if (fix.action === "orphans") btn.setAttribute("aria-label", "Worked out from your vault, without the model. Shows a proposal; nothing is changed until you add the links.");
			btn.addEventListener("click", () => {
				if (this.running || this.gardening) return;
				btn.disabled = true;
				// A proposal the plugin works out itself: it changes nothing, so it is not yet acting on
				// the section. The links it proposes are counted by the diffs that are approved.
				if (fix.action === "orphans") {
					void this.runOrphanProposal(fix, report);
					return;
				}
				// Using one of the buttons that hand over (to the model, to "Process my daily notes") is
				// acting on its section; the mechanical fixes are counted by the diffs that are approved.
				void this.plugin.gardenButtonUsed(fix.action);
				// The findings are in the prompt already; attaching every note they name would
				// hand the model tens of thousands of characters it then reads a second time.
				if (fix.prompt) void this.send(fix.prompt, false, { excluded });
				else if (fix.action === "inboxes") void this.plugin.processDailyNotes(this);
				else void this.runGardenAction(fix, report);
			});
		}
		if (legacyNote) {
			const btn = row.createEl("button", { cls: "lva-chip", text: "Delete the old Vault Suggestions note" });
			btn.setAttribute("aria-label", "Earlier versions wrote this checklist note; its open checkboxes show up in task queries. Moves it to the trash.");
			btn.addEventListener("click", () => {
				btn.disabled = true;
				void this.plugin.deleteLegacySuggestions().then((done) => new Notice(done ? "Vault Suggestions moved to the trash." : "Vault Suggestions is already gone."));
			});
		}
		if (scoped?.homes) this.addOrphanButtons(root, scoped.homes);
		// A second, quieter row: one button per kind of finding listed above, for the kinds the user
		// has on purpose and does not want to hear about. It turns that check off and says how to undo it.
		if (dismissable.length) {
			const quiet = root.createDiv({ cls: "lva-fixes lva-garden-checks" });
			quiet.createSpan({ cls: "lva-garden-checks-label", text: "Don't check these again:" });
			for (const check of dismissable) {
				const btn = quiet.createEl("button", { cls: "lva-chip", text: checkLabel(check) });
				btn.setAttribute("aria-label", `Leaves ${checkLabel(check)} out of later reports. Nothing is deleted, and it can be turned back on.`);
				btn.addEventListener("click", () => {
					if (this.running || this.gardening) return;
					btn.disabled = true;
					void this.plugin.setGardenChecks([check], false).then((reply) => this.appendExchange(`Don't check ${checkLabel(check)}`, reply));
				});
			}
		}
		this.scrollToBottom();
		return true;
	}

	/** The number the changes of what a button does now are recorded under: /undo-all then takes back exactly these. */
	private nextTurn(): number {
		return this.plugin.undo.nextTurn(this.conversation.id, this.conversation.messages.length);
	}

	/** A mechanical fix: the plugin plans the edits, shows each as a diff and reports. No model call. */
	private async runGardenAction(fix: GardenFix, report: GardenReport): Promise<void> {
		this.gardening = true;
		try {
			const result = await this.plugin.applyGardenAction(fix.action, report, this.nextTurn(), this.conversation.id);
			if (result) await this.appendExchange(fix.label, result);
		} catch (err) {
			new Notice((err as Error).message ?? String(err), 8000);
		} finally {
			this.gardening = false;
			this.scheduleDrain();
		}
	}

	/**
	 * "Suggest links for orphans": the plugin's own proposal as a reply, at once and without the
	 * model, with a button that adds the links (each home note a diff). When some orphans have no
	 * home, a second, quieter button asks the model about those only, with the candidates in the prompt.
	 */
	private async runOrphanProposal(fix: GardenFix, report: GardenReport): Promise<void> {
		this.gardening = true;
		try {
			const out = await this.plugin.proposeOrphanLinks(report);
			const root = await this.appendExchange(fix.label, out.markdown);
			this.addOrphanButtons(root, out);
			this.scrollToBottom();
		} catch (err) {
			new Notice((err as Error).message ?? String(err), 8000);
		} finally {
			this.gardening = false;
			this.scheduleDrain();
		}
	}

	/** The buttons under a proposal of homes for orphans: the one that adds the links, and the quieter question to the model about those without a home. */
	private addOrphanButtons(root: HTMLElement, out: OrphanOffer): void {
		const homes = out.proposal?.homes ?? [];
		const label = out.proposal ? addLinksLabel(out.proposal) : "";
		if (label) {
			const btn = root.createDiv({ cls: "lva-fixes" }).createEl("button", { cls: "lva-chip", text: label });
			btn.setAttribute("aria-label", "Adds the links listed above. Each note that gets one is shown as a diff first; /undo-all takes them back.");
			btn.addEventListener("click", () => {
				if (this.running || this.gardening) return;
				btn.disabled = true;
				void this.runOrphanLinks(label, homes);
			});
		}
		const ask = out.ask;
		if (ask) {
			const excluded = this.excluded();
			const btn = root.createDiv({ cls: "lva-fixes lva-garden-checks" }).createEl("button", { cls: "lva-chip", text: ask.label });
			btn.setAttribute("aria-label", "Asks the model to choose among the candidates worked out here; it is told not to search or read. Takes a while on a slow machine.");
			btn.addEventListener("click", () => {
				if (this.running || this.gardening) return;
				btn.disabled = true;
				// This one hands over to the model, which is acting on the section.
				void this.plugin.gardenButtonUsed("orphans");
				void this.send(ask.prompt, false, { excluded });
			});
		}
	}

	/** "Add these N links": planned from the proposal that was shown, so nothing is added that was not listed. No model call. */
	private async runOrphanLinks(label: string, homes: OrphanHome[]): Promise<void> {
		this.gardening = true;
		try {
			await this.appendExchange(label, await this.plugin.applyOrphanLinks(homes, this.nextTurn(), this.conversation.id));
		} catch (err) {
			new Notice((err as Error).message ?? String(err), 8000);
		} finally {
			this.gardening = false;
			this.scheduleDrain();
		}
	}

	/**
	 * "/related": the plugin's own list of notes close to the open one as a reply, at once and without
	 * the model, with a button that adds them under the note's Related section (one diff). Returns
	 * whether it was shown: not while the chat is busy.
	 */
	async showRelated(markdown: string, proposal: RelatedProposal): Promise<boolean> {
		if (this.running || this.gardening) {
			new Notice(t("notice.wait"));
			return false;
		}
		const root = await this.appendExchange("/related", markdown);
		const fixes = root.createDiv({ cls: "lva-fixes" });
		const keep = () => fixes.createEl("button", { cls: "lva-chip", text: t("related.keep") }).addEventListener("click", () => void this.plugin.openNear());
		const label = addRelatedLabel(proposal);
		if (!label) {
			keep();
			this.scrollToBottom();
			return true;
		}
		const others = addableRelated(proposal);
		const btn = fixes.createEl("button", { cls: "lva-chip", text: label });
		keep();
		btn.setAttribute("aria-label", "Adds links to the notes listed above under the note's Related section. The change is shown as a diff first; /undo-all takes it back.");
		btn.addEventListener("click", () => {
			if (this.running || this.gardening) return;
			btn.disabled = true;
			void this.runRelatedLinks(label, proposal.note, others);
		});
		this.scrollToBottom();
		return true;
	}

	/** "Add these N to Related": planned from the list that was shown, so nothing is added that was not listed. No model call. */
	private async runRelatedLinks(label: string, note: string, others: string[]): Promise<void> {
		this.gardening = true;
		try {
			await this.appendExchange(label, await this.plugin.applyRelatedLinks(note, others, this.nextTurn(), this.conversation.id));
		} catch (err) {
			new Notice((err as Error).message ?? String(err), 8000);
		} finally {
			this.gardening = false;
			this.scheduleDrain();
		}
	}

	private ownPrompts(): OwnPrompt[] {
		return ownPrompts(this.plugin.vault.listNotes(), this.plugin.settings.promptsFolder ?? "");
	}

	/** `/prompts`: the user's own prompts, and how to write one. No model is asked. */
	private async showOwnPrompts(): Promise<void> {
		const prompts = this.ownPrompts();
		const root = await this.appendExchange("/prompts", promptsReply(prompts, this.plugin.settings.promptsFolder ?? ""), true);
		if (prompts.length > 0) return;
		const btn = root.createDiv({ cls: "lva-fixes" }).createEl("button", { cls: "lva-chip mod-cta", text: t("prompt.examples") });
		btn.addEventListener("click", () => {
			btn.disabled = true;
			void this.plugin.makeExamplePrompts().then(() => this.runSlash("prompts"));
		});
		this.scrollToBottom();
	}

	/** A prompt is being read from its note: a second Enter does not send it twice. */
	private filling = false;

	/**
	 * What is sent for one of the user's prompts: its text, filled in; null when it cannot be sent
	 * yet, which a notice has said (the message box is left as it is).
	 */
	private async fillOwn(prompt: OwnPrompt, input: string): Promise<FilledPrompt | null> {
		if (this.filling) return null;
		if (this.quiz) {
			new Notice(t("prompt.quiz"));
			return null;
		}
		this.filling = true;
		try {
			const filled = await this.plugin.fillOwnPrompt(prompt, input);
			if ("text" in filled) return filled;
			this.plugin.sayMissing(prompt, filled.missing);
		} catch (err) {
			new Notice(err instanceof Error ? err.message : String(err));
		} finally {
			this.filling = false;
		}
		return null;
	}

	/** The message box was submitted: the message is sent, or queued while the model is busy. Either way the box is free for the next one. */
	private async submit(): Promise<void> {
		const images = this.pendingImages;
		// A picture alone is a question too.
		const typed = this.inputEl.value.trim() || (images.length ? t(images.length === 1 ? "view.image.question" : "view.image.question.many") : "");
		if (!typed) return;
		// (No prompt has the name of a command of the plugin.)
		const own = typed.startsWith("/") && !parseSlash(typed) ? parseOwnPrompt(typed, this.ownPrompts()) : null;
		// Only a prompt has to be read first: every other message and command is sent in the same moment as ever.
		const message: FilledPrompt | null = own ? await this.fillOwn(own.prompt, own.input) : { text: typed, typed: typedOf(typed, this.notTyped) };
		if (!message) return;
		const { text, edit } = message;
		// Before anything is changed: the message stays in the box, and a question that is being edited stays in the chat.
		if (!edit && this.noSuchFolder(message.typed ?? text)) return;
		this.notTyped = [];
		const editing = this.editing;
		// What was being typed before the question was edited is there again.
		this.inputEl.value = this.endEdit() ?? "";
		this.autoGrow();
		// A prompt that changes the selected text is no question, and pictures stay for the next one.
		if (edit) {
			await this.accept(text, true, [], false, { edit });
			return;
		}
		// A command typed instead is a command: the question stays.
		if (editing && !parseSlash(text)) this.takeBack(editing.message);
		if (images.length) {
			this.pendingImages = [];
			this.renderPending();
		}
		await this.accept(text, true, images, false, { typed: message.typed });
	}

	/** Sends one message now: a command, a quiz answer, a quiz request, or a turn of the agent. */
	private async deliver(item: Asked): Promise<void> {
		const { text, attach, images } = item;
		if (item.excluded !== undefined && excludedSince(item.excluded, this.excluded())) {
			// With those behind it, as after a stop: in the box they stand in their order.
			this.backToBox([{ id: 0, ...item }, ...this.queue.clear()]);
			this.renderQueue();
			this.messagesEl.createDiv({ cls: "lva-msg lva-note", text: t("view.excluded.since") });
			this.scrollToBottom(true);
			return;
		}
		/** Back to the front of the queue: something took the model between the check and now. */
		const requeue = () => {
			this.queue.putBack({ id: 0, ...item });
			this.renderQueue();
		};
		if (item.edit) {
			void this.plugin.checkOllamaOnce();
			const lease = this.plugin.busy.acquire("chat");
			if (!lease) requeue();
			else if (!(await this.runEdit(item.edit, lease))) await this.deliver({ ...item, edit: undefined });
			return;
		}
		// Only a turn of the agent takes pictures; for anything else they stay with the message box.
		const keepImages = () => {
			if (images.length === 0) return;
			this.pendingImages = [...images, ...this.pendingImages];
			this.renderPending();
		};
		const slash = parseSlash(text);
		if (slash) {
			keepImages();
			if (slash.id === "find") await this.runFind(text);
			else if (slash.id === "said") await this.runSaid(text);
			// "/quiz biology since monday": the quiz on that, as "Quiz me on biology since monday" starts
			// it. Before, the dialog opened empty and the words were dropped without a word. "/quiz"
			// alone still opens the dialog. (`startQuiz` says so itself when the model is taken.)
			else if (slash.id === "quiz" && wordsAfter(text)) await this.startQuiz(`Quiz me on ${wordsAfter(text)}`, this.plugin.settings.quizQuestions);
			else {
				await this.runSlash(slash.id);
				// "/check my essay for typos": the check ran on the open note, and the words went nowhere.
				// Before 0.12.0 neither word was a command and the line reached the model: say so, and offer to send it.
				const unused = unusedWords(text);
				if (unused) await this.sayUnusedWords(text, unused, images);
			}
			return;
		}
		// "/gardn": a command that does not exist. Sent on, it would cost a whole turn of the model,
		// which cannot run commands; the plugin says so itself and names the nearest ones.
		const mistyped = this.mistypedCommand(text);
		if (mistyped) {
			keepImages();
			await this.answerMistyped(text, mistyped, images);
			return;
		}
		// "I don't care about orphans", "check stubs again": a check of /garden turned off or on. The
		// plugin does that itself and answers in one line; no model is asked or loaded for it. Not during
		// a quiz, where the message is an answer, and not with a picture, which is a question about it.
		const checks = this.quiz === null && images.length === 0 ? parseCheckRequest(text) : null;
		if (checks) {
			await this.appendExchange(text, await this.plugin.setGardenChecks(checks.checks, checks.on));
			return;
		}
		// A panel restored with the workspace was never "opened": the first message is when a missing server is reported.
		void this.plugin.checkOllamaOnce();
		// Everything below calls the model, one job at a time: a scheduled job may be running.
		// (Ending a quiz needs no model.)
		if (this.plugin.busy.busy && !(this.quiz && QUIZ_END.test(text))) {
			requeue();
			return;
		}
		if (this.quiz) {
			keepImages();
			await this.answerQuiz(text);
			return;
		}
		if (parseQuizRequest(text, new Date())) {
			keepImages();
			await this.startQuiz(text, this.plugin.settings.quizQuestions);
			return;
		}
		const lease = this.plugin.busy.acquire("chat");
		if (!lease) {
			requeue();
			return;
		}
		this.lease = lease;
		/** The changes the agent reports for this message. Not looked up by turn number: the agent
		 * numbers the turn after compacting the history, so the view cannot know that number. */
		const made: ChangeRecord[] = [];
		/** The reply being drawn; null between the model's steps. In an object so the code after the turn can reach it. */
		const live: { turn: TurnRenderer | null } = { turn: null };
		/** Every reply of this turn, for the timestamps that play once the turn is over. */
		const replies: TurnRenderer[] = [];
		/** "That's enough" on the passages found before the model's reply: there while the turn runs. */
		const shown: { enough: HTMLElement | null } = { enough: null };
		const started = Date.now();
		let calls = 0;
		let failed = false;
		/** No model call was made in this chat yet: the first one tells how large the fixed part of the prompt is. */
		const firstCall = this.usage === null;
		const tp = new TurnProgress(started, {
			contextTokens: this.usage ? this.usage.promptTokens + this.usage.completionTokens : this.prefixTokens,
			messageChars: text.length,
		});
		/** The attached picture the vision model is reading, before the agent's turn starts. */
		let reading: { n: number; total: number } | null = null;
		/** Writes what the turn is doing into the status line. */
		const draw = () => {
			const now = Date.now();
			const parts = [reading ? t("view.phase.image", reading) : phaseText(tp.phase(now))];
			if (calls > 0) parts.push(t("view.status.calls", { calls }));
			parts.push(t("view.status.secs", { secs: Math.round((now - started) / 1000) }));
			this.updateStatus(parts.join(" · "));
		};
		let askingLoaded = false;
		/** Whether the chat model is in memory, so a wait of a minute says "Loading the model…" instead of nothing; asked again while it loads. */
		const askLoaded = () => {
			if (askingLoaded || this.plugin.client.provider !== "ollama") return;
			askingLoaded = true;
			this.plugin.client
				.ps()
				.then((running) => {
					tp.setLoaded(running.some((r) => sameModel(r.name, this.plugin.settings.model)));
					// Shown at once, not at the next tick of the clock.
					draw();
				})
				// A server that cannot say: the line says "Reading the prompt…".
				.catch(() => undefined)
				.finally(() => {
					askingLoaded = false;
				});
		};
		const progress = () => {
			if (tp.phase(Date.now()).kind === "loading" && !reading) askLoaded();
			draw();
		};
		/** What the model is streaming right now, so the status line changes when it does and not on every piece. */
		let streaming: "thinking" | "content" | null = null;
		const piece = (kind: "thinking" | "content", chars: number) => {
			tp.delta(Date.now(), kind, chars);
			if (streaming === kind) return;
			streaming = kind;
			progress();
		};
		let ticker: number | null = null;
		/** The chat the message belongs to, once the turn has begun. */
		let asked: Conversation | null = null;
		/** What was in it before the message. */
		let before = new Set<ChatMessage>();

		// From here to the `finally` that gives the gate back, everything is inside the try: a
		// lease that leaked would leave the chat refusing messages until Obsidian is restarted.
		try {
			this.messagesEl.querySelector(".lva-welcome")?.remove();
			this.setSendState(true);
			const chat = (asked = this.conversation);
			before = new Set(asked.messages);
			const inChat = () => chat.messages.find((m) => m.role === "user" && !m.aside && !before.has(m));
			this.asking = { item: { id: 0, ...item }, inChat, made };
			ticker = window.setInterval(progress, 1000);
			const user = this.userBubble(text);
			const excluded = this.excluded();
			const noted = attach ? await attachMentions(text, this.plugin.vault, this.plugin.settings.maxToolResultChars * 2, item.openNote, { text: (path, enough) => this.plugin.readAttachmentText(path, enough), seesPages: this.plugin.visionAvailable }) : { message: text, attached: [], unread: [] };
			const attached = noted.attached;
			let message = noted.message;
			if (images.length) {
				const strip = user.createDiv({ cls: "lva-attached-images" });
				for (const path of images) {
					const src = this.plugin.attachmentPreview(path);
					if (src) strip.createEl("img", { attr: { src, alt: path } });
					else strip.createSpan({ cls: "lva-attached", text: path });
				}
			}
			if (attached.length) {
				user.createDiv({ cls: "lva-attached", text: `Attached: ${attached.map((p) => p.replace(/\.md$/i, "")).join(", ")}` });
			} else if (item.openNote !== undefined && noted.unread.length === 0 && this.conversation.messages.every((m) => m.aside || m.about)) {
				// Later in a chat "this note" may be one it was about.
				user.createDiv({ cls: "lva-attached", text: t("view.openNote.none") });
			}
			if (noted.unread.length) user.createDiv({ cls: "lva-attached", text: t("view.attached.noText", { files: noted.unread.join(", ") }) });
			const only = askedFolders(item.typed ?? text, this.plugin.vault).folders;
			if (only.length) user.createDiv({ cls: "lva-attached", text: t("view.folder.only", { folder: folderNames(only) }) });
			// The reader's own message: always shown, wherever they had scrolled to.
			this.scrollToBottom(true);
			if (images.length) {
				// Read as the agent's read_image tool reads a picture (and cached the same way), so the
				// model starts with what is in it instead of having to ask.
				const read: ReadImage[] = [];
				for (const path of images) {
					reading = { n: read.length + 1, total: images.length };
					progress();
					try {
						read.push({ path, text: await this.plugin.vision.describe(path, { signal: lease.signal }) });
					} catch (err) {
						if (lease.stopped) break;
						read.push({ path, error: (err as Error).message ?? String(err) });
					}
					if (lease.stopped) break;
				}
				reading = null;
				if (lease.stopped) {
					// Stopped before the agent saw the message: it goes back into the message box, pictures included.
					user.remove();
					this.backToBox([{ id: 0, ...item }]);
					return;
				}
				message = withImages(message, read, this.plugin.settings.maxToolResultChars);
			}
			// The notes and pictures attached to the message are read by the model too.
			tp.added(message.length - text.length);
			askLoaded();
			await this.plugin.agent.run(
				this.conversation,
				message,
				{
					onStatus: () => progress(),
					onReading: (tokens, seconds) => {
						tp.reading(tokens, seconds);
						progress();
					},
					onLookFurther: () => {
						this.messagesEl.createDiv({ cls: "lva-msg lva-note", text: t(attached.length ? "view.quick.missed.attached" : "view.quick.missed") });
						this.scrollToBottom();
					},
					onAssistantStart: () => {
						// The one before never came when the request is made again (the server failed, or refused `think`).
						live.turn?.abandon();
						live.turn = new TurnRenderer(this, this.messagesEl, this.plugin);
						replies.push(live.turn);
						tp.stepStart();
						streaming = null;
						progress();
						this.scrollToBottom();
					},
					onThinkingDelta: (d) => {
						piece("thinking", d.length);
						live.turn?.appendThinking(d);
					},
					// The renderer says when it has drawn something (contentAdded): the text is not on screen yet here.
					onAssistantDelta: (d) => {
						piece("content", d.length);
						live.turn?.appendContent(d);
					},
					onAssistantDone: (m) => {
						tp.stepDone(Date.now());
						void live.turn?.finish(m);
					},
					onToolStart: (call) => {
						live.turn?.toolStart(call);
						this.scrollToBottom();
					},
					onToolDone: (call, result, ok) => {
						calls++;
						this.outcomes.set(call, { ...this.outcomes.get(call), ok });
						// Only the tool's name goes into the log: results and errors can quote notes.
						if (!ok) log.warn(`Tool ${call.function.name} returned an error`);
						tp.added(result.length);
						live.turn?.toolDone(call, result, ok);
						this.scrollToBottom();
					},
					// The plugin's own search found passages: shown now, while the model has yet to read
					// its prompt. "That's enough" is the Stop button by another name; the cards stay.
					onFound: (block) => {
						shown.enough = live.turn?.showFound(block, () => this.stop()) ?? null;
						this.scrollToBottom();
					},
					onChange: (change, call) => {
						made.push(change);
						// The first write after "Approve all" was granted: show the bar at once.
						this.syncApproveAll();
						const seen = this.outcomes.get(call);
						this.outcomes.set(call, { ok: seen?.ok ?? true, changes: [...(seen?.changes ?? []), change.id] });
						live.turn?.attachUndo(call, change);
					},
					onUsage: (u) => {
						tp.usage(u);
						if (u.quick) return progress();
						if (firstCall && this.usage === null) this.prefixTokens = Math.max(0, u.promptTokens - Math.ceil(message.length / 3.2));
						this.usage = u;
						progress();
					},
					onAutoContinue: (nudge) => {
						this.messagesEl.createDiv({
							cls: "lva-msg lva-note",
							text: nudge.startsWith(GROUNDING_PREFIX) ? t("view.groundingNudge") : nudge === QUESTION_CONTINUE_TEXT || nudge === QUESTION_FOLLOW_THROUGH_TEXT ? t("view.questionContinued") : t("view.autoContinued"),
						});
						this.scrollToBottom();
					},
				},
				lease.signal,
				{ thorough: item.thorough, typed: item.typed, excluded },
			);
			if (lease.stopped && !inChat()) {
				user.remove();
				this.backToBox([{ id: 0, ...item }]);
				return;
			}
			if (!lease.stopped && (await this.plugin.countAnswer())) this.showSurvey();
		} catch (err) {
			if (!lease.stopped) {
				failed = true;
				// What it changed in the notes stays: asked again, it would change them twice.
				const last = this.editable()?.message;
				this.showError(err, stillApplied(made).length === 0 ? { item, question: last && !before.has(last) ? last : null } : null);
			}
			this.offerPartialUndo(made);
		} finally {
			// First of all: the lease still says whether it was stopped after it is released.
			lease.release();
			this.lease = null;
			this.asking = null;
			if (ticker !== null) window.clearInterval(ticker);
			// "New chat" stopped it: what is on screen by now is another chat, which this says nothing about.
			const left = asked !== null && asked !== this.conversation;
			// Nothing is left to stop.
			shown.enough?.remove();
			// What was being drawn when the turn was stopped or failed is left as it is, not as if it were still coming.
			live.turn?.abandon();
			if (lease.stopped) {
				this.offerPartialUndo(made);
				if (!left) this.messagesEl.createDiv({ cls: "lva-msg lva-note", text: t("view.stopped") });
			}
			// How it went: the wait for the first words, the speed, the size of the prompt.
			const summary = tp.summary(Date.now());
			const stats = summaryText(summary);
			// Not announced: a screen reader has just been given the reply itself.
			if (stats && !left) this.messagesEl.createDiv({ cls: "lva-stats", text: stats, attr: { "aria-live": "off" } });
			// Numbers only in the log, never what was asked or answered.
			log.info(`Turn ${lease.stopped ? "stopped" : failed ? "failed" : "finished"}: ${calls} tool calls, ${summary.steps} model calls${stats ? `, ${stats}` : ` in ${formatDuration(summary.totalMs)}`}`);
			if (!lease.stopped) this.notifyIfAway(summary.totalMs, failed);
			this.setSendState(false);
			if (!left) this.markUnread();
			// The notes the turn names, taken now: before a `/find` or `/said` answered meanwhile joins the chat
			// after it, and before a queued message starts the next turn, which may shorten the chat from the front.
			const notes = replies.length > 0 ? this.turnNotes(this.conversation.messages, this.conversation.messages.length - 1) : [];
			this.flushAsides();
			this.saveChat();
			this.offerEdit();
			// Once, when every reply of the turn is drawn: not while it streams.
			if (replies.length > 0) void Promise.all(replies.map((r) => r.drawn())).then((bubbles) => this.playableTimestamps(bubbles, notes));
			void this.plugin.checkPlacementOnce();
			// The picker says which model is loaded; after a reply that is the one just used.
			void this.populateModels();
			this.updateStatus();
			this.scrollToBottom();
			this.turnEnded(lease.stopped, failed);
		}
	}

	/** Why the model gave no answer, with the buttons that help. `again`: what to ask once more when a smaller window may help; without it the button only sets that window. */
	private showError(err: unknown, again: { item: Asked; question: ChatMessage | null } | null = null): void {
		const message = (err as Error).message ?? String(err);
		// The bubble says all of it; the log and the report go to others.
		const reported = withoutModelText(message);
		log.error(`Chat turn failed: ${reported}`);
		const errEl = this.messagesEl.createDiv({ cls: "lva-msg lva-error", attr: { role: "alert" } });
		// The model that is missing is on its way: "try pulling it" would name another one, the one set until it is there.
		const download = isModelMissing(message) ? this.plugin.setupRun.coming : null;
		const coming = download?.role === "chat" ? download : null;
		errEl.createDiv({ cls: "lva-bubble", text: coming ? t("view.stillDownloading", { model: coming.model, pct: coming.progress }) : message });
		// The plugin sets the window of a model that Ollama loads, and of no other server's.
		const { provider, model, numCtx } = this.plugin.settings;
		const memory = provider === "ollama" ? memoryProblem(message) : null;
		const small = numCtx <= SLOW_NUM_CTX;
		if (memory) errEl.createDiv({ cls: "lva-welcome-hint", text: `${t(`memory.${memory}`, { model, n: numCtx })} ${t(small ? "memory.advice.small" : "memory.advice")}` });
		const row = errEl.createDiv({ cls: "lva-fixes" });
		if (memory && !small) {
			const btn = row.createEl("button", { cls: "lva-chip mod-cta", text: t(again ? "memory.askAgain" : "memory.smaller") });
			btn.addEventListener("click", () => void this.useSmallerWindow(btn, again?.item ?? null, again?.question ?? null));
		}
		// No server, or no such model: that is mended in the checklist, not by a bug report.
		if (isSetupProblem(message) || (memory && small)) row.createEl("button", { cls: "lva-chip mod-cta", text: t("view.welcome.setup") }).addEventListener("click", () => this.plugin.openSetup());
		if (!coming) row.createEl("button", { cls: "lva-chip", text: t("view.report") }).addEventListener("click", () => this.plugin.reportProblem(reported));
	}

	/**
	 * An edit of the selected text: one short request, the diff, and a line in the chat about what
	 * became of it. The chat shows and saves both; the model never reads them, for they are no part of
	 * the conversation. False when nothing was asked, because so much text needs the whole assistant.
	 */
	private async runEdit(edit: SelectionEdit, lease: Lease): Promise<boolean> {
		this.lease = lease;
		const chat = this.conversation;
		const started = Date.now();
		const progress = new TurnProgress(started);
		const draw = () => this.updateStatus(`${phaseText(progress.phase(Date.now()))} · ${t("view.status.secs", { secs: Math.round((Date.now() - started) / 1000) })}`);
		const name = edit.path.slice(edit.path.lastIndexOf("/") + 1).replace(/\.md$/i, "");
		const asked = t("edit.asked", { text: queuePreview(edit.text, 60), note: name, instruction: edit.instruction });
		let bubble: HTMLElement | null = null;
		let ticker: number | null = null;
		let outcome: EditOutcome | { kind: "failed" } = { kind: "failed" };
		let error: unknown = null;
		// Everything is inside the try, as in `deliver`: a lease that leaked would lock the chat.
		try {
			this.setSendState(true);
			this.messagesEl.querySelector(".lva-welcome")?.remove();
			bubble = this.userBubble(asked);
			this.scrollToBottom(true);
			ticker = window.setInterval(draw, 1000);
			draw();
			if (this.plugin.client.provider === "ollama") {
				// A minute of loading is said to be one. When the server cannot tell, the line says "Reading…".
				void this.plugin.client.ps().then(
					(running) => progress.setLoaded(running.some((r) => sameModel(r.name, this.plugin.settings.model))),
					() => undefined,
				);
			}
			const follow: EditProgress = {
				onAsked: (tokens) => {
					progress.stepStart();
					progress.reading(tokens, null);
					draw();
				},
				onDelta: (kind, chars) => progress.delta(Date.now(), kind, chars),
				// Now, and not once the diff is answered: it is the diff that waits for them.
				onAnswered: () => {
					progress.stepDone(Date.now());
					draw();
					this.notifyIfAway(Date.now() - started, false);
				},
			};
			outcome = await this.plugin.editPassage(edit, lease.signal, follow, this.chatId, this.nextTurn());
		} catch (err) {
			error = err;
			if (!lease.stopped) this.notifyIfAway(Date.now() - started, true);
		} finally {
			lease.release();
			this.lease = null;
			if (ticker !== null) window.clearInterval(ticker);
			this.setSendState(false);
		}
		// (Numbers only, as for a turn.)
		log.info(`Edit of the selected text: ${lease.stopped ? "stopped" : outcome.kind}, ${formatDuration(Date.now() - started)}`);
		// "New chat" stopped it: what is on screen by now is another chat, which this says nothing about.
		const left = chat !== this.conversation;
		if (outcome.kind === "tooLong" && !this.quiz && !left) {
			bubble?.remove();
			this.messagesEl.createDiv({ cls: "lva-msg lva-note", text: t("edit.long") });
			return false;
		}
		if (!left) await this.showEdit(asked, edit, name, lease.stopped && outcome.kind === "failed" ? { kind: "stopped" } : outcome, error);
		this.updateStatus();
		this.turnEnded(lease.stopped, outcome.kind === "failed");
		return true;
	}

	/** Draws what became of an edit under the line that asked for it, and keeps both with the chat. */
	private async showEdit(asked: string, edit: SelectionEdit, name: string, outcome: EditOutcome | { kind: "failed" }, error: unknown): Promise<void> {
		const link = `[[${edit.path.replace(/\.md$/i, "")}|${name.replace(/[[\]|]/g, " ")}]]`;
		let reply: string;
		if (outcome.kind === "stopped") reply = t("view.stopped");
		else if (outcome.kind === "gone") reply = t("edit.gone");
		else if (outcome.kind === "tooLong") reply = t("edit.long.quiz");
		else if (outcome.kind === "moved") reply = `${t("edit.moved", { note: name })}\n\n${outcome.text.trim()}`;
		else if (outcome.kind === "unwritten") reply = `${t("edit.unwritten", { note: name, error: outcome.error })}\n\n${outcome.text.trim()}`;
		else reply = t(`edit.${outcome.kind}`, { link });
		const answer: ChatMessage = { role: "assistant", content: reply, aside: true };
		const change = outcome.kind === "written" ? this.plugin.undo.latest() : undefined;
		if (change) answer.changes = [change.id];
		// Before the drawing, which takes a moment: a message sent meanwhile comes after it.
		this.conversation.messages.push({ role: "user", content: asked, aside: true }, answer);
		this.flushAsides();
		this.saveChat();
		if (outcome.kind === "failed") this.showError(error);
		else {
			const root = this.messagesEl.createDiv({ cls: "lva-msg lva-assistant" });
			await this.drawFind(root, reply, null);
			this.offerUndo(root, change);
			if (outcome.kind === "moved" || outcome.kind === "unwritten") addAnswerActions(this, root, outcome.text, "");
		}
		this.scrollToBottom();
	}

	/** The button that takes a change back, under the line that tells of it. */
	private offerUndo(root: HTMLElement, change: ChangeRecord | undefined): void {
		// (The number alone is not proof: a history file that was reset begins again with 1.)
		if (change && change.chat === this.conversation.id) undoButton(this.plugin, root.createDiv({ cls: "lva-fixes" }), change, "lva-chip");
	}

	/**
	 * The button under a message that failed for want of memory: the set-up for a slow machine, whose
	 * smallest window is what helps here, and `item` sent again in the place of the question that failed.
	 */
	private async useSmallerWindow(btn: HTMLButtonElement, item: Asked | null, question: ChatMessage | null): Promise<void> {
		if (this.running || this.gardening || this.quizBusy || this.plugin.busy.busy) return this.noticeBusy();
		btn.disabled = true;
		await this.plugin.setUpForSlowMachine();
		if (item && question) {
			this.cancelEdit();
			this.takeBack(question);
		}
		const changes = this.plugin.settings.slowMachine.map(describeChange).join("; ");
		if (changes) this.messagesEl.createDiv({ cls: "lva-msg lva-note", text: t("memory.changed", { changes }) });
		// (Not `accept`: "this note" is still the one that was open when it was asked.)
		if (item) await this.deliver(item);
	}

	/**
	 * A long turn that ends while the user is in another application: a notice that waits for them
	 * (it stays until Obsidian has the focus again, and a few seconds more).
	 */
	private notifyIfAway(totalMs: number, failed: boolean): void {
		const win = this.containerEl.win;
		if (!shouldNotify(totalMs, win.document.hasFocus())) return;
		const notice = new Notice(t(failed ? "notice.turnFailed" : "notice.turnDone", { time: formatDuration(totalMs) }), 0);
		const back = () => {
			win.removeEventListener("focus", back);
			win.setTimeout(() => notice.hide(), 8000);
		};
		win.addEventListener("focus", back);
	}

	/** Shows/hides the mic: it needs Lecture Companion's transcription. */
	private updateMic(): void {
		if (!this.micBtn) return;
		this.micBtn.toggle(this.plugin.lectureCompanion() !== null);
	}

	private async toggleMic(): Promise<void> {
		const btn = this.micBtn;
		if (!btn) return;
		const lc = this.plugin.lectureCompanion();
		if (!lc) {
			new Notice("Voice input uses Lecture Companion's transcription; install and enable Lecture Companion to dictate.", 8000);
			this.updateMic();
			return;
		}
		if (!this.recorder.recording) {
			try {
				await this.recorder.start();
			} catch (err) {
				new Notice(`Cannot use the microphone: ${(err as Error).message}`, 8000);
				return;
			}
			btn.addClass("lva-mic-on");
			btn.setAttribute("aria-label", t("view.mic.stop"));
			return;
		}
		btn.removeClass("lva-mic-on");
		btn.addClass("lva-mic-busy");
		btn.disabled = true;
		btn.setAttribute("aria-label", t("view.mic.busy"));
		try {
			const wav = await this.recorder.stop();
			const text = (await lc.transcribe(wav)).trim();
			if (text) {
				const cur = this.inputEl.value;
				this.inputEl.value = cur && !/\s$/.test(cur) ? `${cur} ${text}` : cur + text;
				this.autoGrow();
				this.inputEl.focus();
			} else new Notice("Heard nothing to transcribe.");
		} catch (err) {
			new Notice(`Transcription failed: ${(err as Error).message}`, 8000);
		} finally {
			btn.removeClass("lva-mic-busy");
			btn.disabled = false;
			btn.setAttribute("aria-label", t("view.mic"));
		}
	}

	/**
	 * After a turn that failed or was stopped: the changes it had already made are complete (each was
	 * one approved diff), but the task is half done, so offer to take them all back.
	 */
	private offerPartialUndo(made: ChangeRecord[]): void {
		const changes = stillApplied(made);
		// A failed turn that was also stopped gets here twice.
		if (changes.length === 0 || this.partialOffered.has(made)) return;
		this.partialOffered.add(made);
		const note = this.messagesEl.createDiv({ cls: "lva-msg lva-note" });
		note.createSpan({ text: `${t("view.partial", { n: changes.length })} ` });
		const btn = note.createEl("button", { cls: "lva-chip", text: t("view.partial.undo") });
		btn.addEventListener("click", () => {
			btn.disabled = true;
			void (async () => {
				// Exactly this turn's writes, minus any undone from a tool card since: asking the
				// history for the turn would also return those undos and put the edits back.
				const pending = stillApplied(made);
				let done = 0;
				for (const change of pending) {
					if (change.undone) continue;
					if (!(await this.plugin.revert(change))) break;
					done++;
				}
				if (pending.length > 1) new Notice(`Undid ${done} of ${pending.length} changes.`);
			})();
		});
	}

	/** The three sample questions as buttons, after "Try it on sample notes". */
	showSampleQuestions(): void {
		this.messagesEl.querySelector(".lva-welcome")?.remove();
		const root = this.messagesEl.createDiv({ cls: "lva-msg lva-assistant" });
		root.createDiv({ cls: "lva-bubble", text: "The sample notes are ready. Ask one of these; the answer cites the notes and links the paragraph:" });
		const row = root.createDiv({ cls: "lva-fixes" });
		for (const q of SAMPLE_QUESTIONS) {
			const chip = row.createEl("button", { cls: "lva-chip", text: q });
			chip.addEventListener("click", () => {
				if (this.running) return;
				void this.send(q);
			});
		}
		this.scrollToBottom();
	}

	/** The one-question survey, shown once after a few answers. Its buttons only open a GitHub page. */
	private showSurvey(): void {
		const card = this.messagesEl.createDiv({ cls: "lva-msg lva-note lva-survey", attr: { role: "group", "aria-label": t("survey.question") } });
		card.createDiv({ text: t("survey.question") });
		const row = card.createDiv({ cls: "lva-fixes" });
		const answer = (label: string | null, problem = false) => {
			card.empty();
			card.createDiv({ text: label ? t("survey.thanks") : "" });
			if (problem) this.plugin.reportProblem();
			void this.plugin.finishSurvey(problem ? null : label);
		};
		row.createEl("button", { cls: "lva-chip", text: t("survey.great") }).addEventListener("click", () => answer(t("survey.great")));
		row.createEl("button", { cls: "lva-chip", text: t("survey.problems") }).addEventListener("click", () => answer(t("survey.problems"), true));
		row.createEl("button", { cls: "lva-chip", text: t("survey.notUseful") }).addEventListener("click", () => answer(t("survey.notUseful")));
		row.createEl("button", { cls: "lva-chip", text: t("survey.dismiss") }).addEventListener("click", () => answer(null));
		this.scrollToBottom();
	}

	/** Draws what the user wrote. The question before it is no longer the last, so it can no longer be edited. */
	private userBubble(text: string): HTMLElement {
		// (A command can have sent something meanwhile.)
		this.leaveEdit();
		this.messagesEl.querySelector(".lva-edit")?.remove();
		const el = this.messagesEl.createDiv({ cls: "lva-msg lva-user" });
		el.createDiv({ cls: "lva-bubble", text });
		return el;
	}

	/** The last question on screen, when it is also the one of the conversation that can be edited. */
	private editable(): { message: ChatMessage; el: HTMLElement } | null {
		const message = this.conversation.messages[lastQuestion(this.conversation.messages)];
		const drawn = this.messagesEl.querySelectorAll<HTMLElement>(".lva-user");
		const el = drawn[drawn.length - 1];
		return message && el && el.querySelector(".lva-bubble")?.textContent?.trim() === questionText(message) ? { message, el } : null;
	}

	/** Puts the pencil under the last question, once its turn is over. */
	private offerEdit(): void {
		const last = this.editable();
		if (!last || last.el.querySelector(".lva-edit")) return;
		const btn = last.el.createEl("button", { cls: "clickable-icon lva-icon-btn lva-edit", attr: { "aria-label": t("view.edit") } });
		setIcon(btn, "pencil");
		btn.addEventListener("click", () => this.beginEdit());
	}

	/** The last question goes into the message box. Nothing of the chat changes before it is sent again. */
	private beginEdit(): void {
		if (this.editing || this.running || this.gardening || this.quizBusy || this.quiz) return;
		const last = this.editable();
		if (!last) return;
		this.editing = { message: last.message, draft: this.inputEl.value };
		if (last.message.typed !== undefined) this.notTyped.push({ text: questionText(last.message), typed: last.message.typed });
		this.inputEl.value = questionText(last.message);
		const made = this.changesOf(last.message).length;
		this.editText.setText(made > 0 ? `${t("view.edit.on")} ${t(made === 1 ? "view.edit.change" : "view.edit.changes", { n: made })}` : t("view.edit.on"));
		this.editBar.show();
		this.autoGrow();
		this.inputEl.focus();
	}

	/** The changes a question made to notes, without those taken back since. */
	private changesOf(question: ChatMessage): ChangeRecord[] {
		const messages = this.conversation.messages;
		return changesSince(messages, messages.indexOf(question)).flatMap((id) => {
			const change = this.plugin.undo.byId(id);
			return change && !change.undone && change.chat === this.conversation.id ? [change] : [];
		});
	}

	/** Ends the editing; returns what was being typed before it, or null when nothing was being edited. */
	private endEdit(): string | null {
		if (!this.editing) return null;
		const { draft } = this.editing;
		this.editing = null;
		this.editBar.hide();
		return draft;
	}

	/** Ends the editing when something else needs the message box. All that was typed stays in it. */
	private leaveEdit(): void {
		if (!this.editing) return;
		const typed = this.typedText();
		this.endEdit();
		this.inputEl.value = typed;
		this.autoGrow();
	}

	private cancelEdit(): void {
		const draft = this.endEdit();
		if (draft === null) return;
		this.inputEl.value = draft;
		this.autoGrow();
	}

	/** Takes the last question and all that followed it out of the chat, to be asked in its new form. */
	private takeBack(message: ChatMessage): void {
		const last = this.editable();
		if (last?.message !== message) return;
		const at = this.conversation.messages.indexOf(message);
		// What it changed stays, and /undo-all still takes it back, together with what the new form of it changes: the line above the box said so.
		const made = this.changesOf(message)[0];
		if (made) this.conversation.again = { at: this.conversation.messages.slice(0, at).filter((m) => !m.aside).length, turn: made.turn };
		this.conversation.messages.splice(at);
		while (last.el.nextSibling) last.el.nextSibling.remove();
		last.el.remove();
	}

	private addUser(text: string): void {
		this.messagesEl.querySelector(".lva-welcome")?.remove();
		this.userBubble(text);
		this.scrollToBottom(true);
	}

	private async addAssistant(markdown: string): Promise<void> {
		this.messagesEl.querySelector(".lva-welcome")?.remove();
		const root = this.messagesEl.createDiv({ cls: "lva-msg lva-assistant" });
		await this.renderMarkdown(markdown, root.createDiv({ cls: "lva-bubble lva-markdown" }));
		this.scrollToBottom();
	}

	/** A step of a quiz. Its questions, answers and verdicts are from the notes it was made of, however long ago that was. */
	private remember(userText: string, markdown: string): void {
		this.conversation.messages.push({ role: "user", content: userText, excluded: this.quizExcluded }, { role: "assistant", content: markdown });
		this.saveChat();
	}

	/**
	 * Starts a quiz from "Quiz me on <topic> since <date>": picks the notes (Lecture Companion's
	 * lectures of that course when it is installed, else notes named after the topic, else a search),
	 * has the model write questions from them, and asks the first.
	 */
	async startQuiz(text: string, count: number): Promise<void> {
		if (this.running || this.gardening || this.quizBusy) {
			new Notice(t("notice.wait"));
			return;
		}
		const lease = this.plugin.busy.acquire("quiz");
		if (!lease) {
			this.noticeBusy();
			return;
		}
		this.lease = lease;
		this.quizBusy = true;
		const started = Date.now();
		let failed = false;
		try {
			const req = parseQuizRequest(text, new Date()) ?? { topic: text };
			this.quizExcluded = this.excluded();
			this.addUser(text);
			this.setSendState(true);
			this.updateStatus("Writing quiz questions…");
			// Without the lectures whose notes are in an excluded folder: the quiz reads its notes through the vault, which refuses those.
			const lc = this.plugin.lecturesForAgent();
			// "Everything since Monday" is not what was missed in the last quiz.
			const reviews = `${normalizePath(this.plugin.settings.quizReviewFolder)}/`;
			let paths = selectQuizNotes(this.plugin.vault.listNotes().filter((n) => req.topic || !n.path.startsWith(reviews)), req, lc?.lectures() ?? []);
			if (paths.length === 0 && req.topic) {
				const hits = await this.plugin.hybridSearch(req.topic, 10);
				if (lease.stopped) return;
				const since = req.since ?? "0000-00-00";
				paths = hits.map((h) => h.path).filter((p) => {
					const n = this.plugin.vault.listNotes().find((x) => x.path === p);
					const date = /(\d{4}-\d{2}-\d{2})/.exec(p)?.[1] ?? (n ? localDate(new Date(n.mtime)) : "");
					return date >= since;
				});
			}
			if (paths.length === 0) {
				const md = `I found no notes${req.topic ? ` on ${req.topic}` : ""}${req.since ? ` since ${req.since}` : ""} to quiz you on. Try a course or folder name, or an earlier date.`;
				await this.addAssistant(md);
				this.remember(text, md);
				return;
			}
			this.quizSources.clear();
			for (const p of paths) this.quizSources.set(p, await this.plugin.vault.read(p));
			if (lease.stopped) return;
			const questions = await this.plugin.quiz.questions(req.topic, Array.from(this.quizSources, ([path, content]) => ({ path, content })), count, lease.signal);
			// Stopped while the model was writing: whatever came back is not a quiz.
			if (lease.stopped) return;
			if (questions.length === 0) {
				const md = "The model did not write any questions I could check against your notes. Try again, or a narrower topic.";
				await this.addAssistant(md);
				this.remember(text, md);
				return;
			}
			this.quiz = new QuizSession(req.topic, questions, req.since);
			const from = paths.map((p) => `[[${p.replace(/\.md$/i, "")}]]`);
			const md = [
				`Quiz on ${req.topic || "your notes"}${req.since ? ` since ${req.since}` : ""}: ${questions.length} questions from ${paths.length} note${paths.length === 1 ? "" : "s"} (${from.slice(0, 6).join(", ")}${from.length > 6 ? ", …" : ""}). Answer in your own words; type *skip* to pass or *stop* to end. Written in ${Math.round((Date.now() - started) / 1000)} s.`,
				"",
				questionMarkdown(this.quiz),
			].join("\n");
			await this.addAssistant(md);
			this.remember(text, md);
		} catch (err) {
			if (!lease.stopped) {
				failed = true;
				const message = (err as Error).message ?? String(err);
				this.messagesEl.createDiv({ cls: "lva-msg lva-error" }).createDiv({ cls: "lva-bubble", text: message });
			}
		} finally {
			lease.release();
			this.lease = null;
			this.quizBusy = false;
			if (lease.stopped) {
				this.messagesEl.createDiv({ cls: "lva-msg lva-note", text: t("view.stopped") });
				this.scrollToBottom();
			} else this.notifyIfAway(Date.now() - started, failed);
			this.setSendState(false);
			this.endAsides();
			this.updateStatus();
			this.turnEnded(lease.stopped, failed);
		}
	}

	/** Grades one answer against its source, shows the verdict with the citation, then the next question or the end. */
	private async answerQuiz(text: string): Promise<void> {
		const quiz = this.quiz;
		const q = quiz?.current();
		if (!quiz || !q) return;
		// The note a question is from is sent with the answer to it.
		const excluded = !commandAllowedOn(q.source, this.plugin.settings.excludedFolders);
		if (excluded || QUIZ_END.test(text.trim())) {
			this.addUser(text);
			await this.finishQuiz(text, excluded ? t("view.quiz.excluded") : "");
			return;
		}
		const lease = this.plugin.busy.acquire("quiz");
		if (!lease) {
			// Not graded and not shown yet: back into the message box, to send again.
			this.noticeBusy();
			this.inputEl.value = text;
			this.autoGrow();
			return;
		}
		this.lease = lease;
		this.quizBusy = true;
		let graded = false;
		let failed = false;
		try {
			this.addUser(text);
			this.setSendState(true);
			this.updateStatus("Grading…");
			const source = this.quizSources.get(q.source) ?? "";
			const grade = isNonAnswer(text) ? { verdict: "wrong" as const, feedback: "Skipped." } : await this.plugin.quiz.grade(q, text, source.slice(0, 6000), lease.signal);
			// Stopped while grading: nothing is recorded, the question stays the current one.
			if (lease.stopped) return;
			graded = true;
			const result = quiz.record(text, grade.verdict, grade.feedback);
			const md = resultMarkdown(result);
			if (quiz.done()) {
				await this.finishQuiz(text, md);
				return;
			}
			const next = `${md}\n\n${questionMarkdown(quiz)}`;
			await this.addAssistant(next);
			this.remember(text, next);
		} catch (err) {
			if (!lease.stopped) {
				failed = true;
				new Notice(`Grading failed: ${(err as Error).message}`, 8000);
			}
		} finally {
			lease.release();
			this.lease = null;
			this.quizBusy = false;
			if (lease.stopped && !graded) {
				this.messagesEl.createDiv({ cls: "lva-msg lva-note", text: t("view.quiz.stoppedGrading") });
				this.scrollToBottom();
			}
			this.setSendState(false);
			this.endAsides();
			this.updateStatus();
			this.turnEnded(lease.stopped, failed);
		}
	}

	/** The score, and the missed questions written (after a diff) to the topic's review note. */
	private async finishQuiz(userText: string, lastResult: string): Promise<void> {
		const quiz = this.quiz;
		this.quiz = null;
		if (!quiz) return;
		const missed = quiz.missed();
		const lines = [lastResult, lastResult ? "" : "", `**Quiz over: ${quiz.score()}.**`].filter((l, i) => l || i > 0);
		if (missed.length) {
			const wanted = reviewNotePath(this.plugin.settings.quizReviewFolder, quiz.topic);
			// On most systems "optics" and "Optics" are one file: the note that is there is added to.
			const path = this.plugin.vault.exists(wanted) ? wanted : (this.plugin.vault.listNotes().find((n) => n.path.toLowerCase() === wanted.toLowerCase())?.path ?? wanted);
			const existing = this.plugin.vault.exists(path) ? await this.plugin.vault.read(path) : null;
			const after = renderReview(existing, quiz.topic, localDate(new Date()), missed);
			const written = await this.plugin.writeWithApproval(
				{ tool: existing === null ? "create_note" : "append_to_note", path, before: existing ?? "", after, summary: `Add ${missed.length} missed question${missed.length === 1 ? "" : "s"} to ${path}` },
				this.chatId,
				this.nextTurn(),
			);
			lines.push(written ? `The ${missed.length} question${missed.length === 1 ? "" : "s"} to review ${missed.length === 1 ? "is" : "are"} in [[${path.replace(/\.md$/i, "")}]].` : "The review note was not written.");
		} else if (quiz.results.length) lines.push("Nothing to review.");
		const md = lines.join("\n").trim();
		await this.addAssistant(md);
		this.remember(userText, md);
	}

	/** Says `text` to screen readers once, without showing it. */
	announce(text: string): void {
		this.announcerEl.setText(text);
	}

	/** Called after something was added to the conversation: follows it when the reader is at the end. */
	contentAdded(): void {
		this.scrollToBottom();
	}

	/** The notes the turn around `messages[index]` names that the user may still read (see timestamps.ts). */
	private turnNotes(messages: ChatMessage[], index: number): string[] {
		return turnNotes(messages, index, (link) => this.plugin.vault.resolve(link));
	}

	/**
	 * Makes the timestamps in these reply bubbles play the recording, when exactly one of `notes`
	 * (the notes their turn names) is a lecture note Lecture Companion has a recording of (see
	 * timestamps.ts). Without a Lecture Companion that can play, nothing changes.
	 */
	private playableTimestamps(bubbles: HTMLElement[], notes: string[]): void {
		linkNoteTimestamps(bubbles, notes, this.plugin.lectureCompanion(), (ts, path) => this.timestampButton(ts, path));
	}

	/** A timestamp as a button that plays `path` at that time, as the time on a `/said` card does; a short notice when it cannot. */
	private timestampButton(ts: Timestamp, path: string): HTMLElement {
		const note = path.replace(/^.*\//, "").replace(/\.md$/i, "");
		const btn = createEl("button", { cls: "lva-timestamp", text: ts.text, attr: { "aria-label": t("view.timestamp.play", { note, time: ts.label }) } });
		playsOnClick(this, btn, path, ts.seconds);
		return btn;
	}

	async renderMarkdown(markdown: string, el: HTMLElement): Promise<void> {
		el.empty();
		// Everything the chat draws goes through here, a reply still streaming and a chat saved by an
		// earlier version included: none of it may load a remote image or frame, or be run by another
		// plugin (see safe-markdown.ts).
		await this.drawPage(forDrawing(markdown), el);
		el.querySelectorAll<HTMLAnchorElement>("a.internal-link").forEach((a) => {
			a.addEventListener("click", (e) => {
				e.preventDefault();
				const href = a.getAttribute("data-href") ?? a.getAttribute("href") ?? "";
				void this.app.workspace.openLinkText(href, "", e.ctrlKey || e.metaKey);
			});
		});
	}

	/** The page Obsidian makes of a text, looked at once more (see drawn-page.ts). `renderMarkdown` is what to call: here nothing is taken out of the text before. */
	private drawPage(text: string, el: HTMLElement): Promise<void> {
		return drawnApart(text, el, (toDraw) => MarkdownRenderer.render(this.app, toDraw, el, this.plugin.vault.getActiveNotePath() ?? "", this));
	}

	/** An answer as a new note, with the question it answers. */
	saveAnswer(question: string, answer: string): Promise<void> {
		return this.plugin.saveAnswer(question, answer, this.chatId, this.nextTurn());
	}

	/**
	 * Puts `text` at the cursor (over the selection) of the note the user was last in; the chat has the focus when this is clicked.
	 * One click, for the user has read the answer. But in the chat a block for another plugin was shown as text, and in an open
	 * note it runs at once: what does something by itself there is shown as a diff first.
	 */
	async insertAtCursor(text: string): Promise<void> {
		const view = this.plugin.activeEditorView();
		if (!view) {
			new Notice(t("notice.insert.noNote"));
			return;
		}
		const { editor, file } = view;
		const note = file?.basename ?? "";
		const before = editor.getValue();
		const after = before.slice(0, editor.posToOffset(editor.getCursor("from"))) + text + before.slice(editor.posToOffset(editor.getCursor("to")));
		if (newRisks(before, after).length > 0) {
			const modal = new ApprovalModal(this.app, { tool: "edit_note", path: file?.path ?? note, before, after, summary: t("insert.summary", { note }) });
			modal.open();
			if ((await modal.result) === "reject") return;
			if (view.file !== file || editor.getValue() !== before) {
				new Notice(t("notice.changedMeanwhile", { note }), 8000);
				return;
			}
		}
		editor.replaceSelection(text);
		// Named, because the note is not the panel the user is looking at.
		new Notice(t("notice.insert.done", { note }));
	}
}

/** What ends a quiz when typed as an answer; needs no model call. */
const QUIZ_END = /^(stop|quit|end( the)? quiz|cancel|done)[.!]*$/i;

/** Renders one assistant turn: thinking, streaming content, tool cards, actions. */
class TurnRenderer {
	private root: HTMLElement;
	private thinkingEl: HTMLDetailsElement | null = null;
	private thinkingBody: HTMLElement | null = null;
	private contentEl: HTMLElement;
	private content = "";
	private thinking = "";
	private renderTimer: number | null = null;
	private thinkingTimer: number | null = null;
	private toolCards = new Map<ToolCall, HTMLDetailsElement>();
	/** Draws the reply block by block while it arrives, so finished paragraphs are not drawn again. */
	private stream: StreamRenderer<Node>;
	/** Renders run one after another; this is the last one. */
	private work: Promise<void> = Promise.resolve();
	private rendering = false;
	/** Text arrived while a render was running. */
	private dirty = false;
	private lastRenderMs = 0;
	/** The reply is finished or was stopped: nothing more is drawn from the stream. */
	private closed = false;

	constructor(
		private view: AgentView,
		parent: HTMLElement,
		private plugin: LocalVaultAgentPlugin,
	) {
		this.root = parent.createDiv({ cls: "lva-msg lva-assistant" });
		// Not announced while it is being written; the finished reply is read once (see finish).
		this.contentEl = this.root.createDiv({ cls: "lva-bubble lva-markdown lva-streaming", attr: { "aria-live": "off" } });
		const contentEl = this.contentEl;
		this.stream = new StreamRenderer<Node>({
			render: async (markdown) => {
				// Rendered off screen and moved in afterwards, so the bubble never shows a half-built block.
				const holder = createDiv();
				await view.renderMarkdown(markdown, holder);
				// Obsidian puts a line break between the blocks of one render. Blocks rendered one by one
				// have none between them, so it is dropped: otherwise the finished reply would differ from
				// what is on screen at the second node, and everything after the first block would be
				// drawn again (taking a selection with it).
				return Array.from(holder.childNodes).filter((n) => n.nodeType !== Node.TEXT_NODE || (n.textContent ?? "").trim() !== "");
			},
			append: (nodes) => contentEl.append(...nodes),
			remove: (nodes) => {
				for (const n of nodes) n.parentNode?.removeChild(n);
			},
			same: (a, b) => a.isEqualNode(b),
		});
	}

	appendThinking(delta: string): void {
		this.thinking += delta;
		if (!this.plugin.settings.showThinking) return;
		if (!this.thinkingEl) {
			this.thinkingEl = this.root.createEl("details", { cls: "lva-thinking", attr: { "aria-live": "off" } });
			this.thinkingEl.open = true;
			this.thinkingEl.createEl("summary", { text: "Thinking…" });
			this.thinkingBody = this.thinkingEl.createDiv({ cls: "lva-thinking-body" });
			this.root.insertBefore(this.thinkingEl, this.contentEl);
		}
		// Like the reply: drawn a few times a second, not once per token (each draw lays the list out again).
		if (this.thinkingTimer !== null) return;
		this.thinkingTimer = window.setTimeout(() => this.drawThinking(), 120);
	}

	/** Shows the thinking that has arrived. */
	private drawThinking(): void {
		if (this.thinkingTimer !== null) {
			window.clearTimeout(this.thinkingTimer);
			this.thinkingTimer = null;
		}
		if (!this.thinkingBody) return;
		this.thinkingBody.setText(this.thinking);
		this.view.contentAdded();
	}

	appendContent(delta: string): void {
		this.content += delta;
		this.schedule();
	}

	/** Draws what has arrived, soon: not more often than every 120 ms, and less often when drawing is slow. */
	private schedule(): void {
		if (this.closed) return;
		if (this.rendering) {
			this.dirty = true;
			return;
		}
		if (this.renderTimer !== null) return;
		this.renderTimer = window.setTimeout(() => {
			this.renderTimer = null;
			void this.renderNow();
		}, nextRenderDelay(this.lastRenderMs));
	}

	private async renderNow(): Promise<void> {
		this.rendering = true;
		this.dirty = false;
		const started = performance.now();
		const text = this.content;
		await this.enqueue(async () => {
			if (!this.closed) await this.stream.update(text);
		});
		this.lastRenderMs = performance.now() - started;
		this.rendering = false;
		if (this.closed) return;
		this.view.contentAdded();
		if (this.dirty) this.schedule();
	}

	/** Runs `job` after every render started before it: two renders at once would each place their own nodes. */
	private enqueue(job: () => Promise<void>): Promise<void> {
		this.work = this.work.then(job).catch((err) => log.warn(`Drawing the reply failed: ${(err as Error).message ?? String(err)}`));
		return this.work;
	}

	/** Nothing more is drawn from the stream; a render that is under way still completes. */
	private close(): void {
		this.closed = true;
		if (this.renderTimer !== null) {
			window.clearTimeout(this.renderTimer);
			this.renderTimer = null;
		}
	}

	async finish(message: ChatMessage): Promise<void> {
		this.close();
		this.drawThinking();
		if (this.thinkingEl) {
			this.thinkingEl.open = false;
			this.thinkingEl.querySelector("summary")!.setText("Thinking (click to show)");
		}
		this.content = message.content;
		this.contentEl.removeClass("lva-streaming");
		if (this.content.trim()) {
			// The whole reply, rendered once more as one text; what is on screen and already matches stays (and keeps a selection).
			const text = this.content;
			await this.enqueue(() => this.stream.finish(text));
			const question = this.view.questionOf(message);
			addAnswerActions(this.view, this.root, this.content, question ? questionText(question) : "");
			if (message.quick) addLookFurther(this.view, this.root, question);
			// innerText, not textContent: one block per line, as it is read on screen.
			this.view.announce(this.contentEl.innerText);
		} else {
			// A pure tool-call turn: nothing to show in the bubble.
			this.contentEl.remove();
		}
		this.view.contentAdded();
	}

	/** The reply's bubble, once everything started on it has been drawn. */
	drawn(): Promise<HTMLElement> {
		return this.work.then(() => this.contentEl);
	}

	toolStart(call: ToolCall): void {
		this.toolCards.set(call, createToolCard(this.root, call, "lva-tool-running"));
	}

	/** The passages the plugin found before the model's reply, under the card of that search. Returns the "That's enough" button. */
	showFound(block: FoundBlock, onEnough: () => void): HTMLElement | null {
		return renderFound(this.view, this.root, block, onEnough);
	}

	/**
	 * This reply will not be finished (the turn was stopped or failed): show the text that had arrived
	 * without the "still writing" cursor, and mark tool calls that never answered as stopped instead of
	 * running. Changes nothing of a finished reply.
	 */
	abandon(): void {
		this.drawThinking();
		if (this.contentEl.hasClass("lva-streaming")) {
			this.contentEl.removeClass("lva-streaming");
			const text = this.content;
			this.close();
			if (text.trim()) void this.enqueue(() => this.stream.finish(text));
			else this.contentEl.remove();
		}
		for (const card of this.toolCards.values()) {
			if (!card.hasClass("lva-tool-running")) continue;
			card.removeClass("lva-tool-running");
			card.addClass("lva-tool-unfinished");
			card.querySelector(".lva-tool-args")?.setText(t("view.tool.stopped"));
		}
		if (!this.root.firstChild) this.root.remove();
	}

	/** Adds an "Undo" button to the tool card whose write produced `change`. */
	attachUndo(call: ToolCall, change: ChangeRecord): void {
		const card = this.toolCards.get(call);
		if (card) addUndoButton(this.plugin, card, change);
	}

	toolDone(call: ToolCall, result: string, ok: boolean): void {
		const card = this.toolCards.get(call);
		if (!card) return;
		card.removeClass("lva-tool-running");
		card.addClass(ok ? "lva-tool-ok" : "lva-tool-error");
		fillToolResult(card, call, result, ok);
	}
}

/** The user's question that the message at `at` answers, with the notes and pictures attached to it. */
function questionBefore(messages: ChatMessage[], at: number): ChatMessage | undefined {
	return messages.slice(0, Math.max(0, at)).reverse().find((m) => m.role === "user" && !m.nudge && !m.aside);
}

/** Under a quick answer: what it was made from (the notes attached to the question, or the passages found for it), and the way to the whole assistant. */
function addLookFurther(view: AgentView, root: HTMLElement, question: ChatMessage | undefined): void {
	const el = root.createDiv({ cls: "lva-quick" });
	el.createSpan({ text: t(question && hasAttachedNotes(question.content) ? "view.quick.note.attached" : "view.quick.note") });
	if (!question) return;
	const btn = el.createEl("button", { cls: "lva-found-enough", text: t("view.quick.further"), attr: { "aria-label": t("view.quick.further.hint") } });
	btn.addEventListener("click", () => {
		// Once is enough: the second answer stands below.
		btn.disabled = true;
		view.lookFurther(question);
	});
}

/** Copy and "Insert at cursor" under an answer. */
function addAnswerActions(view: AgentView, root: HTMLElement, content: string, question: string): void {
	const actions = root.createDiv({ cls: "lva-actions" });
	const copy = actions.createEl("button", { cls: "clickable-icon lva-icon-btn", attr: { "aria-label": t("view.copy") } });
	setIcon(copy, "copy");
	copy.addEventListener("click", () => {
		void navigator.clipboard.writeText(content);
		new Notice("Copied.");
	});
	const insert = actions.createEl("button", { cls: "clickable-icon lva-icon-btn", attr: { "aria-label": t("view.insert") } });
	setIcon(insert, "file-input");
	insert.addEventListener("click", () => void view.insertAtCursor(content));
	const save = actions.createEl("button", { cls: "clickable-icon lva-icon-btn", attr: { "aria-label": t("view.saveNote") } });
	setIcon(save, "file-plus");
	save.addEventListener("click", () => {
		// One dialog at a time: a double click must not ask twice.
		save.disabled = true;
		void view.saveAnswer(question, content).finally(() => (save.disabled = false));
	});
}

/**
 * The "Found in your notes" block: a line that says how the passages were found, then one card per
 * passage (the note's name, the heading, two lines of the passage). A card is a button: a click
 * opens the note at that heading. With `onEnough` the block also has the quiet "That's enough"
 * button of a turn that is still running; it is returned so the turn can take it away.
 */
function renderFound(view: AgentView, parent: HTMLElement, block: FoundBlock, onEnough?: () => void): HTMLElement | null {
	const el = parent.createDiv({ cls: "lva-found", attr: { role: "group", "aria-label": t("found.title") } });
	const head = el.createDiv({ cls: "lva-found-head" });
	setToolIcon(head.createSpan({ cls: "lva-found-icon" }), "search_passages");
	head.createSpan({ cls: "lva-found-title", text: t("found.title") });
	const words = block.kind === "words";
	head.createSpan({ cls: "lva-found-kind", text: t(words ? "found.kind.words" : "found.kind.meaning"), attr: { "aria-label": t(words ? "found.kind.words.hint" : "found.kind.meaning.hint") } });
	let enough: HTMLButtonElement | null = null;
	if (onEnough) {
		const btn = head.createEl("button", { cls: "lva-found-enough", text: t("found.enough"), attr: { "aria-label": t("found.enough.hint") } });
		btn.addEventListener("click", () => {
			btn.disabled = true;
			onEnough();
		});
		enough = btn;
	}
	const list = el.createDiv({ cls: "lva-found-cards" });
	for (const card of block.cards) {
		const { note, where } = describePassage(card);
		// No label of its own: what the button holds (note, heading, passage) is what a screen reader reads.
		const btn = list.createEl("button", { cls: "lva-found-card" });
		const top = btn.createDiv({ cls: "lva-found-card-top" });
		top.createSpan({ cls: "lva-found-note", text: note });
		if (where) top.createSpan({ cls: "lva-found-heading", text: where });
		btn.createDiv({ cls: "lva-found-snippet", text: card.snippet });
		btn.addEventListener("click", (e) => view.openFound(card, e.ctrlKey || e.metaKey));
	}
	return enough;
}

/**
 * The "Said in your lectures" block of a `/said`: one card per transcript paragraph (course, date,
 * the paragraph), which opens the lecture note, and beside it the time. The time is a button that
 * plays the recording from there when Lecture Companion can, and plain text when it cannot. Under
 * the cards, how many more were found.
 */
function renderSaid(view: AgentView, parent: HTMLElement, block: SaidBlock): void {
	const el = parent.createDiv({ cls: "lva-found lva-said", attr: { role: "group", "aria-label": t("said.title") } });
	const head = el.createDiv({ cls: "lva-found-head" });
	setToolIcon(head.createSpan({ cls: "lva-found-icon" }), "lecture_transcript");
	head.createSpan({ cls: "lva-found-title", text: t("said.title") });
	const list = el.createDiv({ cls: "lva-found-cards" });
	for (const card of block.cards) {
		const item = list.createDiv({ cls: "lva-said-card" });
		const btn = item.createEl("button", { cls: "lva-found-card lva-said-open" });
		const top = btn.createDiv({ cls: "lva-found-card-top" });
		top.createSpan({ cls: "lva-found-note", text: card.course || card.path.replace(/^.*\//, "").replace(/\.md$/i, "") });
		if (card.date) top.createSpan({ cls: "lva-found-heading", text: card.date });
		btn.createDiv({ cls: "lva-found-snippet", text: card.text });
		btn.addEventListener("click", (e) => view.openFound({ path: card.path, heading: "", snippet: card.text }, e.ctrlKey || e.metaKey));
		const time = formatTimestamp(card.start);
		// As a timestamp in a chat answer: a button only when Lecture Companion can play this lecture's recording.
		// Its label names the lecture, as a chat timestamp's does: the button is beside the card, not in it, and eight of them may be from as many lectures.
		if (view.canPlay(card.path)) playsOnClick(view, item.createEl("button", { cls: "lva-said-time lva-said-play", text: time, attr: { "aria-label": t("view.timestamp.play", { note: saidLecture(card), time }) } }), card.path, card.start);
		else item.createSpan({ cls: "lva-said-time", text: time });
	}
	// When Lecture Companion stopped at the number asked for, the count is only a lower bound, and the line says so.
	const more = block.atLeast ? (block.more > 0 ? t("said.more.atLeast", { n: block.more }) : t("said.more.maybe")) : block.more === 1 ? t("said.more.one") : block.more > 0 ? t("said.more", { n: block.more }) : "";
	if (more) el.createDiv({ cls: "lva-said-more", text: more });
}

/**
 * What a click on a time that plays does, the same for a timestamp in a chat answer and the time
 * on a `/said` card: the recording from there, or a short notice that it could not be played. The
 * click goes no further (not to a link or card around it).
 */
function playsOnClick(view: AgentView, btn: HTMLElement, path: string, seconds: number): void {
	btn.addEventListener("click", (e) => {
		e.preventDefault();
		e.stopPropagation();
		void view.playRecording(path, seconds);
	});
}

/** A collapsed card for one tool call: icon, sentence, room for the result summary, and the raw arguments inside. */
function createToolCard(parent: HTMLElement, call: ToolCall, stateClass: string): HTMLDetailsElement {
	const card = parent.createEl("details", { cls: `lva-tool ${stateClass}` });
	const summary = card.createEl("summary");
	const icon = summary.createSpan({ cls: "lva-tool-icon" });
	setToolIcon(icon, call.function.name);
	summary.createSpan({ cls: "lva-tool-name", text: describeCall(call) });
	summary.createSpan({ cls: "lva-tool-args", text: "" });
	const body = card.createDiv({ cls: "lva-tool-body" });
	body.createEl("pre", { cls: "lva-tool-pre", text: JSON.stringify(call.function.arguments, null, 2) });
	return card;
}

/** The result on a card: a few words in the summary line, the first 3000 characters inside. */
function fillToolResult(card: HTMLElement, call: ToolCall, result: string, ok: boolean): void {
	card.querySelector(".lva-tool-args")?.setText(ok ? describeResult(call, result) : t("view.tool.failed"));
	card.querySelector(".lva-tool-body")?.createEl("pre", {
		cls: "lva-tool-pre lva-tool-result",
		text: result.length > 3000 ? result.slice(0, 3000) + "\n…" : result,
	});
}

/** An "Undo" button on the card of the call that made `change`; already "Undone" when it was taken back. */
function addUndoButton(plugin: LocalVaultAgentPlugin, card: HTMLElement, change: ChangeRecord): void {
	const summary = card.querySelector("summary");
	if (summary) undoButton(plugin, summary, change, "lva-undo-btn");
}

function undoButton(plugin: LocalVaultAgentPlugin, parent: HTMLElement, change: ChangeRecord, cls: string): void {
	const btn = parent.createEl("button", { cls, text: t("view.undo"), attr: { "aria-label": `${t("view.undo")}: ${change.path}` } });
	const markUndone = () => {
		btn.disabled = true;
		btn.setText(t("view.undone"));
	};
	if (change.undone) markUndone();
	btn.addEventListener("click", (e) => {
		e.preventDefault();
		e.stopPropagation();
		void plugin.revert(change).then((done) => {
			if (done) markUndone();
		});
	});
}

/** Draws a tool's icon; when this Obsidian is older than the icon, the one every version has. */
function setToolIcon(el: HTMLElement, tool: string): void {
	const { icon, fallback } = iconFor(tool);
	setIcon(el, icon);
	if (!el.firstChild) setIcon(el, fallback);
}
