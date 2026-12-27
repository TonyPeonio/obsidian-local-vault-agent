import { FileSystemAdapter, MarkdownView, Notice, Platform, Plugin, TFile, WorkspaceLeaf, apiVersion, getLinkpath, loadPdfJs, moment, normalizePath, requestUrl, type Editor } from "obsidian";
import { Agent, type AgentConfig } from "./agent";
import { ApprovalModal } from "./approval-modal";
import { BusyGate } from "./busy";
import { ActivityReporter, LectureCompanionHold, waitForLectureCompanion } from "./shared-gate";
import { CHAT_CAP, GARDEN_SECTIONS, LEGACY_SUGGESTIONS_NOTE, capReport, gardenFixes, gardenVault, planGardenAction, renderGardenChat, renderPlanResult, stillStays, type GardenAction, type GardenPlan, type GardenReport, type GardenSection, type PlannedChange } from "./gardener";
import { orphanModelPrompt, planOrphanLinks, proposeOrphanHomes, renderOrphanProposal, type OrphanHome, type OrphanProposal } from "./orphan-homes";
import { NEAR_ROWS, linkAlias, linkedWith, nearList, nearSkip, type NearList } from "./near";
import { NEAR_VIEW_TYPE, NearView } from "./near-view";
import { planRelatedLinks, proposeRelated, renderRelated, type RelatedProposal } from "./related";
import {
	cloneMemory,
	describeMemory,
	dropBaseline,
	emptyMemory,
	forgetDismissal,
	forgetMessage,
	learnAndApply,
	learnFromRefusal,
	mentionKey,
	mentionTargetKey,
	orphanHomeKey,
	parseMemory,
	pruneExcluded,
	recordButton,
	recordDecision,
	restoreMessage,
	unlearnRename,
	type GardenMemory,
} from "./garden-memory";
import { applyChecks, checkChangeReply, checksOff, checksWithFindings, describeChecks, normalizeChecks, withChecks, type GardenCheck } from "./garden-checks";
import { folderPath, inScope, scopedReport, type GardenScope } from "./garden-scope";
import { dailyNoteTest } from "./gardener";
import { isNotePath, registerMenus } from "./menus";
import type { OrphanOffer } from "./view";
import { GistCache, type GistData, type GistStatus } from "./gists";
import { indexUsedHere, keepIndexUsedHere, toldOnce } from "./this-device";
import { SemanticIndex, weakMatchThreshold, type IndexData, type IndexManifest, type IndexStatus, type StoredFile } from "./index";
import { isOutside } from "./excluded";
import { ObsidianVault, excludedMessage, findEditorView, vaultFile } from "./obsidian-vault";
import { OllamaClient, placementWarning, runsOnProcessor, sameModel, type ModelInfo } from "./ollama";
import { effectiveContext } from "./openai";
import { InstructionModal, ProcessDailyModal } from "./prompt-modals";
import { applyConceptLinks, conceptNames, isConceptNote, suggestConcepts } from "./concepts";
import { ConceptModal, HistoryModal, QuizModal } from "./feature-modals";
import { runEdit, type EditOutcome, type EditProgress } from "./edit-run";
import { findMentions } from "./mentions";
import { selectedText, type SelectionEdit } from "./edit-selection";
import { DEFAULT_PROMPTS_FOLDER, examplePrompts, fillPrompt, ownPrompts, promptPieces, promptUses, replacesSelection, unknownResult, type FilledPrompt, type Missing, type OwnPrompt } from "./own-prompts";
import { queuePreview } from "./message-queue";
import { PastChats, chatFile, savedChat, type SavedChat } from "./past-chats";
import { PastChatsModal } from "./past-chats-modal";
import { Draft } from "./draft";
import { keyPressed, pointerPressed } from "./typing";
import { KeptFile, copyAside } from "./kept-list";
import { answerNoteName, answerNoteText, freePath } from "./answer-note";
import { cosine } from "./index";
import { LECTURE_TOOLS, allowedLectures, lectureCompanionApi, type LectureCompanionApi, type LocalVaultAgentApi } from "./lecture-companion";
import { QuizEngine, sourceBudget } from "./quiz";
import { localDate } from "./note-lines";
import { RISKY_WRITE_CAUTION, mayPassUnseen } from "./note-risks";
import { JOB_NAMES, OverlayVault, PendingQueue, afterRun, dailyNotes, dailyNotesBefore, digestPath, digestPrompt, dueJobs, ensureSources, movedNowhere, movesTo, planPending, recentNotes, renderDigest, reviewOrder, type PendingChange, type JobId, type JobOutcome, type JobRetry } from "./scheduler";
import { ImageReader, readImage, type VisionData } from "./vision";
import { ReportModal, SetupModal } from "./help-modals";
import { setLocale, t } from "./i18n";
import { SetupRun } from "./model-download";
import { log } from "./log";
import { buildReport, chatTranscript, reportTitle, surveyUrl, withoutModelText, type ReportInfo } from "./report";
import { SAMPLE_FOLDER, sampleNotes } from "./sample";
import { findServers, type FoundServer } from "./find-servers";
import { describeMachine, guessMachine, isThisComputer, littleMemory, readRenderer, type MachineGuess } from "./hardware";
import { ASSUMED_SLOW_READING, ASSUMED_SMALL_CARD_READING, firstReadingTakesMinutes, learnReadSpeed } from "./quick";
import { bestInstalled, checksServerAtStartup, evaluateSetup, isEmbedding, serverProblem, type MachineTier } from "./setup";
import { starters, type Starter } from "./starters";
import { editSelectionPrompt, processDailyNotesPrompt, reformatPrompt, summarizePrompt } from "./prompts";
import { frontmatterText, keywordSearch } from "./search";
import { DEFAULT_SETTINGS, SAMPLING, commandAllowedOn, folderList, isExcluded, migrateSettings, type LocalVaultAgentSettings } from "./settings";
import { appliedLines, applySlowBundle, putBackLines, putBackSlowBundle } from "./slow-machine";
import { describeVault, refreshDescription } from "./describe-vault";
import { folderLinksAsText, inFolders } from "./folder-scope";
import { isTextFile } from "./readable";
import { isReply, quietPage } from "./drawn-page";
import { showsFile } from "./safe-markdown";
import { LocalVaultAgentSettingTab } from "./settings-tab";
import { ALL_TOOLS } from "./tools";
import type { ApprovalRequest, ChangeRecord, ChatMessage, LectureSource, NoteInfo, SearchHit, TakenParts, UsageInfo } from "./types";
import { FIND_LIMIT, findLimit, foundKind, pathFilter, type FoundPassages } from "./found";
import { weakMatch } from "./retrieval";
import { WordIndex } from "./word-index";
import { RevertError, UndoStack, describeChange, planRevert } from "./undo";
import { AgentView, VIEW_TYPE } from "./view";

/** How often focusing the chat box may warm the model up again (under the default time Ollama keeps a model loaded). */
const WARM_EVERY_MS = 4 * 60_000;

/** The notes a change was made to: for a moved one its two places. */
const placesOf = (change: ChangeRecord): string[] => (change.tool === "move_note" ? [change.before, change.after] : [change.path]);

export default class LocalVaultAgentPlugin extends Plugin {
	settings: LocalVaultAgentSettings = { ...DEFAULT_SETTINGS };
	client!: OllamaClient;
	vault!: ObsidianVault;
	index!: SemanticIndex;
	/** This device leaves the search index to the others (see this-device.ts). */
	private indexNotHere = false;
	/** Passage search by words for a vault without an embedding index; reads nothing until it is first asked (see `findPassages`). */
	words!: WordIndex;
	gists!: GistCache;
	agent!: Agent;
	/** One model job at a time: chat turns, quiz steps and scheduled jobs take this gate, and whoever holds it can be stopped. */
	readonly busy = new BusyGate();
	/** True while a chat turn, a quiz step or a scheduled job is running; background gist generation pauses. */
	get agentBusy(): boolean {
		return this.busy.busy;
	}
	/** Every approved write, newest last; saved to history.json, so it survives "New chat" and restarts. */
	readonly undo = new UndoStack();
	/** Changes scheduled jobs produced, waiting for the user's approval (pending.json). */
	readonly pending = new PendingQueue();
	vision!: ImageReader;
	quiz!: QuizEngine;
	/** True when a vision model can read images (read_image is offered to the model). */
	visionAvailable = false;
	/** This plugin's public API (see the README): other plugins open the chat about a note and share the Ollama settings. */
	api!: LocalVaultAgentApi;
	private statusBar: HTMLElement | null = null;
	/** Last time the user typed or clicked in Obsidian (ms), to know they are present. */
	private lastActivity = Date.now();
	private jobRunning = false;
	/** A due scheduled job is waiting for Lecture Companion to finish a recording or a request (see `jobsMayBegin`). */
	private jobWaiting = false;
	/** Aborted on unload: a job waiting for Lecture Companion then does not start. */
	private unloadAbort = new AbortController();
	/** Background gists pause while Lecture Companion records or runs a request (10 minutes at most). */
	private lcHold = new LectureCompanionHold(() => this.lectureCompanion());
	private unloaded = false;
	/** Scheduled runs that failed and wait to be tried again (in memory: after a restart they are simply due). */
	private jobRetries: Partial<Record<JobId, JobRetry>> = {};
	private pendingNotified = 0;
	private statusListeners = new Set<(s: IndexStatus) => void>();
	private gistListeners = new Set<(s: GistStatus) => void>();

	async onload(): Promise<void> {
		setLocale((moment as unknown as { locale(): string }).locale());
		const read = await this.loadSettings();
		// (Switched off again while the file was tried for a second.)
		if (this.unloaded) return;
		if (read) await this.start();
		else void this.startWhenSettingsCanBeRead();
	}

	/** How long after one attempt to read a settings file that another program holds the next one is made. */
	settingsRetryMs = 3000;
	private started = false;

	/**
	 * Without its settings the plugin does not know which folders are private, which server the user chose,
	 * or whether jobs may run: it does nothing at all until they can be read, and then starts as if it had
	 * been switched on at that moment.
	 */
	private async startWhenSettingsCanBeRead(): Promise<void> {
		const notice = new Notice(t("notice.settingsHeld", { file: this.settingsPath }), 0);
		let read = false;
		while (!read && !this.unloaded) {
			await new Promise((r) => window.setTimeout(r, this.settingsRetryMs));
			read = !this.unloaded && (await this.loadSettings());
		}
		notice.hide();
		if (!this.unloaded) await this.start();
	}

	private async start(): Promise<void> {
		this.started = true;
		log.info(`Local Vault Agent ${this.manifest.version} loaded (Obsidian ${apiVersion}, ${this.settings.provider})`);

		this.client = new OllamaClient(
			() => (this.settings.provider === "openai" ? this.settings.openaiUrl : this.settings.ollamaUrl),
			// Streaming chat uses the client's own `fetch`; every other request goes through `requestUrl`.
			undefined,
			async (url, body) => {
				// CORS-free fallback through Obsidian's request layer (no streaming).
				const res = await requestUrl({
					url,
					method: "POST",
					body: body || undefined,
					contentType: "application/json",
					throw: false,
				});
				return { status: res.status, text: res.text };
			},
			async (url, method, body, headers) => {
				const res = await requestUrl({ url, method, body, headers, contentType: body ? "application/json" : undefined, throw: false });
				return { status: res.status, text: res.text };
			},
			// The key belongs to the OpenAI-compatible server only: an Ollama server never gets it.
			() => ({ kind: this.settings.provider, apiKey: this.settings.provider === "openai" ? this.settings.openaiKey : undefined }),
		);
		this.vault = new ObsidianVault(this.app, (p) => isExcluded(p, this.settings.excludedFolders));

		this.indexNotHere = !indexUsedHere(this.app, Platform.isMobile);
		const pluginDir = this.manifest.dir ?? `${this.app.vault.configDir}/plugins/${this.manifest.id}`;
		const indexPath = `${pluginDir}/index.json`;
		const shardDir = `${pluginDir}/index-shards`;
		this.index = new SemanticIndex(
			this.client,
			this.vault,
			{
				load: async () => {
					if (!(await this.app.vault.adapter.exists(indexPath))) return null;
					return JSON.parse(await this.readPatiently(indexPath)) as IndexData | IndexManifest;
				},
				save: async (data) => {
					await this.app.vault.adapter.write(indexPath, JSON.stringify(data));
				},
				// The index lives in index-shards/NN.json plus the manifest in index.json: an edited note
				// rewrites one shard, and no single file has to hold every vector of a large vault.
				loadShard: async (i) => {
					const p = `${shardDir}/${String(i).padStart(2, "0")}.json`;
					if (!(await this.app.vault.adapter.exists(p))) return null;
					return JSON.parse(await this.readPatiently(p)) as Record<string, StoredFile>;
				},
				saveShard: async (i, files) => {
					if (!(await this.app.vault.adapter.exists(shardDir))) await this.app.vault.adapter.mkdir(shardDir);
					await this.app.vault.adapter.write(`${shardDir}/${String(i).padStart(2, "0")}.json`, JSON.stringify(files));
				},
				saveManifest: async (m) => {
					await this.app.vault.adapter.write(indexPath, JSON.stringify(m));
				},
			},
			{
				getModel: () => this.settings.embeddingModel,
				// (Unloaded in the middle of its start-up, the plugin would go on with an hour of work.)
				isEnabled: () => !this.unloaded && this.usesIndex,
				shouldIndex: (p) => p.endsWith(".md") && !isExcluded(p, this.settings.excludedFolders),
				onStatus: (s) => this.statusListeners.forEach((l) => l(s)),
			},
		);

		this.words = new WordIndex(this.vault, {
			shouldIndex: (p) => p.endsWith(".md") && !isExcluded(p, this.settings.excludedFolders),
			cannotBeRead: (note) => this.index.couldNotRead(note),
			canBeRead: (path) => this.index.readAgain(path),
			before: () => this.index.tryHeld(),
		});

		this.chatPath = `${pluginDir}/chat.json`;
		this.pastChats = new PastChats(this.app.vault.adapter, `${pluginDir}/chats`, () => this.settings.pastChats);
		this.draft = new Draft(this.app.vault.adapter, `${pluginDir}/draft.txt`);
		const gistPath = `${pluginDir}/gists.json`;
		this.gists = new GistCache(
			this.client,
			this.vault,
			{
				load: async () => {
					if (!(await this.app.vault.adapter.exists(gistPath))) return null;
					return JSON.parse(await this.app.vault.adapter.read(gistPath)) as GistData;
				},
				save: async (data) => {
					await this.app.vault.adapter.write(gistPath, JSON.stringify(data));
				},
			},
			{
				getModel: () => this.settings.model,
				isEnabled: () => !this.unloaded && this.settings.gists,
				shouldIndex: (p) => p.endsWith(".md") && !isExcluded(p, this.settings.excludedFolders),
				isBusy: () => this.agentBusy || this.lcHold.holds(),
				keepAlive: this.settings.keepAlive,
				onStatus: (s) => this.gistListeners.forEach((l) => l(s)),
			},
		);

		const kept = (name: string, said: "notice.historyUnreadable" | "notice.pendingUnreadable" | "notice.chatUnreadable" | "notice.gardenUnreadable", valid?: (data: unknown) => boolean) => new KeptFile(this.app.vault.adapter, `${pluginDir}/${name}`, (file) => void new Notice(t(said, { file }), 0), valid);
		const historyFile = kept("history.json", "notice.historyUnreadable");
		const pendingFile = kept("pending.json", "notice.pendingUnreadable");
		this.chatFile = kept("chat.json", "notice.chatUnreadable", (data) => savedChat(data) !== null);
		this.gardenFile = kept("garden-memory.json", "notice.gardenUnreadable", (data) => typeof data === "object" && data !== null && !Array.isArray(data));
		const visionPath = `${pluginDir}/image-cache.json`;
		const readJson = async (path: string): Promise<unknown> => {
			try {
				if (!(await this.app.vault.adapter.exists(path))) return null;
				return JSON.parse(await this.app.vault.adapter.read(path)) as unknown;
			} catch {
				return null;
			}
		};
		this.undo.load(await historyFile.read());
		this.pending.load(await pendingFile.read());
		this.gardenMemory = parseMemory(await this.gardenFile.read());
		let historyTimer: number | null = null;
		const saveHistory = () => {
			if (historyTimer !== null) window.clearTimeout(historyTimer);
			historyTimer = null;
			return historyFile.write(this.undo.toJSON());
		};
		/** What waits a moment before it is written, written now. */
		const writeWaiting = () => Promise.all([this.draft.flush(), this.writeChatNow?.(), historyTimer === null ? null : saveHistory()]);
		const keepAsked = (closing: boolean) => {
			const unsent = this.app.workspace.getLeavesOfType(VIEW_TYPE).flatMap((leaf) => (leaf.view instanceof AgentView ? [leaf.view.keepAsked(closing)] : []));
			// (Two panels can hold the same text. One that has none may not have read the file yet.)
			const texts = Array.from(new Set(unsent)).filter((text) => text.trim());
			if (texts.length > 0) this.draft.typed(texts.join("\n\n"));
		};
		// Quitting closes no panel, and what waits a moment before it is written would wait in vain.
		this.registerEvent(
			this.app.workspace.on("quit", (tasks) => {
				keepAsked(false);
				tasks.addPromise(writeWaiting());
			}),
		);
		this.register(
			this.undo.onChange(() => {
				if (historyTimer !== null) window.clearTimeout(historyTimer);
				historyTimer = window.setTimeout(() => void saveHistory(), 1000);
			}),
		);
		this.register(
			this.pending.onChange(() => {
				void pendingFile.write(this.pending.toJSON());
				this.updateStatusBar();
			}),
		);

		this.vision = new ImageReader({
			client: this.client,
			getVisionModel: () => this.settings.visionModel,
			getChatModel: () => this.settings.model,
			keepAlive: () => this.settings.keepAlive,
			chatNumCtx: () => this.numCtx(),
			readBinary: (path) => this.vault.readBinary(path),
			renderPdfPage: (path, page) => this.renderPdfPage(path, page),
			load: async () => (await readJson(visionPath)) as VisionData | null,
			save: async (data) => {
				await this.app.vault.adapter.write(visionPath, JSON.stringify(data));
			},
		});
		this.quiz = new QuizEngine(this.client, async () => {
			// Asked once per server and model (the client remembers), not with every question.
			const serverCtx = await this.client.loadedContext(this.settings.model);
			return { model: this.settings.model, numCtx: effectiveContext(this.settings.numCtx, serverCtx), keepAlive: this.settings.keepAlive, serverCtx };
		});

		this.agent = new Agent({
			client: this.client,
			vault: this.vault,
			tools: ALL_TOOLS,
			search: (q, limit, folders) => this.hybridSearch(q, limit, folders),
			// By meaning and words with the embedding index, by words alone without it (see `findPassages`).
			searchPassages: async (q, limit, folders) => (await this.findPassages(q, { limit, paths: folders?.map((f) => `${f}/`) })).passages,
			weakMatchBelow: () => weakMatchThreshold(this.settings.embeddingModel),
			absentWords: (q) => this.index.absentWords(q),
			approve: (req) => {
				const modal = new ApprovalModal(this.app, req, "chat");
				modal.open();
				return modal.result;
			},
			getConfig: () => this.agentConfig(),
			configDir: this.app.vault.configDir,
			undo: this.undo,
			gist: (path) => (this.settings.gists ? this.gists.get(path) : undefined),
			scope: () => this.settings.excludedFolders.join("\n"),
			readAttachmentText: (path) => this.readAttachmentText(path),
			extraTools: () => this.extraTools(),
			lectures: () => this.lecturesForAgent() ?? undefined,
			describeImage: () => (this.visionAvailable ? (path, opts) => this.vision.describe(path, opts) : undefined),
			readSpeed: () => this.readSpeed(),
			onReadSpeed: (tokensPerSecond) => this.learnReadSpeed(tokensPerSecond),
			dailyNote: async () => {
				await this.loadDailyNoteSettings();
				return this.dailyNoteForAgent();
			},
			readConventions: () => this.readConventions(),
		});

		this.registerView(VIEW_TYPE, (leaf) => new AgentView(leaf, this));
		// Switched off, or replaced by a new version, which reads these files at once: what ends after that is written nowhere.
		// This has to stand behind registerView. Obsidian takes back what was registered last first, so it runs while the panels are still open.
		this.register(() => {
			keepAsked(true);
			void writeWaiting();
			this.chatPath = "";
		});
		// Before Obsidian and every other plugin does something with the page of a reply.
		this.registerMarkdownPostProcessor((el, ctx) => {
			if (!isReply(el)) return;
			quietPage(el, (link) => {
				const file = this.app.metadataCache.getFirstLinkpathDest(getLinkpath(link), ctx.sourcePath);
				return !!file && !showsFile(file.path);
			});
		}, Number.MIN_SAFE_INTEGER);
		this.registerView(NEAR_VIEW_TYPE, (leaf) => new NearView(leaf, this));
		this.registerHoverLinkSource(NEAR_VIEW_TYPE, { display: `Local Vault Agent: ${t("near.title")}`, defaultMod: true });
		this.addRibbonIcon("bot", t("ribbon.open"), () => void this.activateView());
		this.addSettingTab(new LocalVaultAgentSettingTab(this.app, this));

		this.addCommand({
			id: "open-chat",
			name: t("cmd.openChat"),
			callback: () => void this.activateView(),
		});
		this.addCommand({
			id: "ask-about-selection",
			name: t("cmd.askSelection"),
			editorCallback: (editor, ctx) => void this.askAboutSelection(editor.getSelection(), ctx.file?.path),
		});
		this.addCommand({
			id: "reformat-current-note",
			name: t("cmd.reformat"),
			checkCallback: (checking) => {
				if (!this.activeNote()) return false;
				if (!checking) void this.reformatCurrentNote();
				return true;
			},
		});
		this.addCommand({
			id: "summarize-current-note",
			name: t("cmd.summarize"),
			checkCallback: (checking) => {
				if (!this.activeNote()) return false;
				if (!checking) void this.summarizeCurrentNote();
				return true;
			},
		});
		this.addCommand({
			id: "edit-selection",
			name: t("cmd.editSelection"),
			editorCheckCallback: (checking, editor) => {
				if (!editor.getSelection().trim()) return false;
				if (!checking) void this.editSelection();
				return true;
			},
		});
		this.addCommand({
			id: "process-daily-notes",
			name: t("cmd.daily"),
			callback: () => void this.processDailyNotes(),
		});
		this.addCommand({
			id: "draft-conventions",
			name: t("cmd.conventions"),
			callback: () => void this.updateConventions(),
		});
		this.addCommand({
			id: "suggest-improvements",
			name: t("cmd.garden"),
			callback: () => void this.suggestImprovements(),
		});
		this.addCommand({
			id: "forget-garden-learning",
			name: t("cmd.gardenForget"),
			callback: () => void this.forgetGardenLearningNotice(),
		});
		this.addCommand({
			id: "check-current-note",
			name: t("cmd.check"),
			checkCallback: (checking) => {
				if (!this.activeNote()) return false;
				if (!checking) void this.checkNote();
				return true;
			},
		});
		this.addCommand({
			id: "undo-last-change",
			name: t("cmd.undoLast"),
			checkCallback: (checking) => {
				if (!this.undo.latest()) return false;
				if (!checking) void this.undoLast();
				return true;
			},
		});
		this.addCommand({
			id: "undo-last-message",
			name: t("cmd.undoTurn"),
			checkCallback: (checking) => {
				if (!this.undo.latest()) return false;
				if (!checking) void this.undoLastTurn();
				return true;
			},
		});
		this.addCommand({
			id: "report-problem",
			name: t("cmd.report"),
			callback: () => this.reportProblem(),
		});
		this.addCommand({
			id: "setup-checklist",
			name: t("cmd.setup"),
			callback: () => this.openSetup(),
		});
		this.addCommand({
			id: "try-sample",
			name: t("cmd.sample"),
			callback: () => void this.trySample(),
		});
		this.addCommand({
			id: "change-history",
			name: t("cmd.history"),
			callback: () => this.showHistory(),
		});
		this.addCommand({
			id: "past-chats",
			name: t("cmd.pastChats"),
			callback: () => void this.showPastChats(),
		});
		this.addCommand({
			id: "quiz-me",
			name: t("cmd.quiz"),
			callback: () => void this.startQuiz(),
		});
		this.addCommand({
			id: "suggest-concept-links",
			name: t("cmd.concepts"),
			checkCallback: (checking) => {
				if (!this.activeNote()) return false;
				if (!checking) void this.suggestConceptLinks();
				return true;
			},
		});
		this.addCommand({
			id: "related-notes",
			name: t("cmd.related"),
			checkCallback: (checking) => {
				if (!this.activeNote()) return false;
				if (!checking) void this.relatedNotes();
				return true;
			},
		});
		this.addCommand({
			id: "related-notes-panel",
			name: t("cmd.near"),
			callback: () => void this.openNear(),
		});
		this.addCommand({
			id: "review-scheduled-changes",
			name: t("cmd.review"),
			checkCallback: (checking) => {
				if (this.pending.size === 0) return false;
				if (!checking) void this.reviewPending();
				return true;
			},
		});
		this.addCommand({
			id: "run-nightly-job",
			name: t("cmd.runNightly"),
			callback: () => void this.runJob("daily", true),
		});
		this.addCommand({
			id: "run-digest-job",
			name: t("cmd.runDigest"),
			callback: () => void this.runJob("digest", true),
		});
		this.addCommand({
			id: "stop-scheduled-job",
			name: t("cmd.stopJob"),
			checkCallback: (checking) => {
				if (this.busy.holder?.owner !== "job") return false;
				if (!checking) this.stopJob();
				return true;
			},
		});
		this.addCommand({
			id: "rebuild-gists",
			name: t("cmd.gists"),
			callback: async () => {
				new Notice("Regenerating gists for every note in the background…");
				await this.gists.syncAll(true);
				const s = this.gists.status();
				new Notice(s.lastError ? `Gist error: ${s.lastError}` : `Gists ready for ${s.done} notes.`);
			},
		});
		this.addCommand({
			id: "rebuild-index",
			name: t("cmd.index"),
			callback: async () => {
				if (!this.usesIndex) return void new Notice(t("notice.index.off"));
				new Notice("Rebuilding the semantic index…");
				await this.index.syncAll(true);
				const s = this.index.status();
				new Notice(s.lastError ? `Index error: ${s.lastError}` : `Indexed ${s.indexedFiles} notes.${s.leftOut ? ` ${t("index.leftOut", { n: s.leftOut.length })}` : ""}`);
			},
		});

		// The right-click menus of a note, a folder and a selection (menus.ts). One submenu on desktop;
		// on a phone the entries go into the menu itself, where a submenu is not known to open.
		registerMenus(
			this,
			this.manifest.name,
			{
				ask: (path) => void this.askAboutNote(path),
				check: (path) => void this.checkNote(null, path),
				summarize: (path) => void this.summarizeNote(path),
				checkFolder: (path) => void this.checkFolder(path),
				askSelection: (selection, path) => void this.askAboutSelection(selection, path),
				editSelection: (selection, path, editor) => void this.editSelection(null, { selection, path, editor }),
			},
			!Platform.isMobile,
		);

		// Keep the index in step with the vault. Debounce per path so a burst of edits to one
		// note embeds once, while edits to different notes are all picked up. Ten seconds rather
		// than two: a note being typed in pauses every few seconds, and each pause woke the GPU.
		const timers = new Map<string, number>();
		const changed = (file: TFile) => {
			// At once, not after the pause: until the note is indexed again, the index must know that
			// its text of it is out of date (a search then reads the note before saying a word is in no note).
			this.index.touch(file.path);
			const existing = timers.get(file.path);
			if (existing !== undefined) window.clearTimeout(existing);
			timers.set(
				file.path,
				window.setTimeout(() => {
					timers.delete(file.path);
					this.index.enqueue(file.path);
					this.gists.enqueue(file.path);
				}, 10000),
			);
		};
		this.register(() => timers.forEach((t) => window.clearTimeout(t)));
		this.registerEvent(this.app.vault.on("modify", (f) => f instanceof TFile && f.extension === "md" && changed(f)));
		this.registerEvent(
			this.app.vault.on("delete", (f) => {
				if (!(f instanceof TFile)) return;
				this.index.remove(f.path);
				this.gists.remove(f.path);
				this.promptsMayHaveChanged();
			}),
		);
		this.registerEvent(
			this.app.vault.on("rename", (f, old) => {
				if (!(f instanceof TFile)) return;
				this.undo.renamed(old, f.path);
				this.index.rename(old, f.path);
				this.gists.rename(old, f.path);
				this.promptsMayHaveChanged();
			}),
		);

		// A panel that opens with Obsidian is drawn before the links and tasks are known: its first
		// questions are made from them as soon as they are. Cheap afterwards: it only looks at an empty chat.
		this.registerEvent(
			this.app.metadataCache.on("resolved", () => {
				for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE)) if (leaf.view instanceof AgentView) leaf.view.refreshWelcome();
			}),
		);

		this.app.workspace.onLayoutReady(async () => {
			if (this.unloaded) return;
			// Registered here, not above: while the vault loads Obsidian fires "create" for every existing
			// file, which queued the whole vault again on each launch. Notes added while Obsidian was
			// closed are found by syncAll below.
			this.registerEvent(this.app.vault.on("create", (f) => f instanceof TFile && f.extension === "md" && changed(f)));
			this.registerEvent(this.app.vault.on("create", (f) => f instanceof TFile && this.promptsMayHaveChanged()));
			this.register(() => this.promptTimer !== null && window.clearTimeout(this.promptTimer));
			this.syncPromptCommands();
			await this.loadDailyNoteSettings();
			if (this.unloaded) return;
			// No notice at start-up: the server is checked aloud when the chat is opened or a command is run.
			// With a scheduled job switched on it is looked at now, for the log only.
			if (checksServerAtStartup(this.settings)) void this.checkOllamaOnce(true);
			// Not when it is not used: it can be hundreds of megabytes (switched on later, it is read then).
			if (this.usesIndex) await this.index.load();
			await this.gists.load();
			if (this.unloaded) return;
			// Embeddings first (fast, small model), then gists (chat model), so they never run together.
			void (async () => {
				if (this.usesIndex) await this.index.syncAll();
				if (this.settings.gists) await this.gists.syncAll();
			})();
			void this.refreshVision();
			this.updateStatusBar();
			void this.tick();
		});

		// What this plugin does with the model, for Lecture Companion's background work (shared gate).
		const activity = new ActivityReporter(this.busy);
		this.register(() => activity.dispose());
		this.api = {
			version: 1,
			openChatAbout: (path) => this.openChatAbout(path),
			// `provider` was added in 0.8.0. `url` and `model` stay Ollama's: callers from before 0.8.0 copy them into
			// their Ollama settings without looking at `provider`, so another server's model is not handed out (empty is skipped).
			ollama: () => ({ url: this.settings.ollamaUrl, model: this.settings.provider === "ollama" ? this.settings.model : "", provider: this.settings.provider }),
			// Added in 0.12.0, so optional for callers: passages of the notes for a query, without the chat model.
			searchPassages: (query, opts) => this.searchPassagesForPlugins(query, opts),
			// Added in 0.13.0, optional for callers: whether a chat turn or a scheduled job has the model.
			activity: () => activity.activity(),
			onActivity: (cb) => activity.onActivity(cb),
		};

		// Scheduled jobs: checked every minute while Obsidian is open; the user's presence is a key or click.
		this.statusBar = this.addStatusBarItem();
		this.statusBar.addClass("lva-pending-badge");
		this.registerDomEvent(this.statusBar, "click", () => {
			if (this.busy.holder?.owner === "job") this.offerStopJob();
			else void this.reviewPending();
		});
		// The badge also shows a job while it runs.
		this.register(this.busy.onChange(() => this.updateStatusBar()));
		const seen = () => {
			const away = Date.now() - this.lastActivity > 5 * 60_000;
			this.lastActivity = Date.now();
			if (away) this.notifyPending();
		};
		this.registerDomEvent(activeDocument, "keydown", seen);
		this.registerDomEvent(activeDocument, "pointerdown", seen);
		// (On the window, as Obsidian's own: the command palette takes the Enter that chooses a command, and nothing further in sees it.)
		const watched = new WeakSet<Window>();
		const watch = (win: Window | null) => {
			if (!win || watched.has(win)) return;
			watched.add(win);
			this.registerDomEvent(win, "keydown", keyPressed, { capture: true });
			this.registerDomEvent(win, "pointerdown", pointerPressed, { capture: true });
		};
		watch(activeWindow);
		this.app.workspace.onLayoutReady(() => {
			if (!this.unloaded) this.app.workspace.iterateAllLeaves((leaf) => watch(leaf.view.containerEl.ownerDocument.defaultView));
		});
		this.registerEvent(this.app.workspace.on("window-open", (_, win) => watch(win)));
		this.registerInterval(window.setInterval(() => void this.tick(), 60_000));
	}

	onunload(): void {
		// A scheduled job must not keep the model busy for a plugin that was switched off. It is
		// stopped without being recorded as run, so it is due again the next time the plugin loads.
		this.unloaded = true;
		this.unloadAbort.abort();
		if (!this.started) return;
		this.busy.stop("job");
		// Loaded again, the plugin would know nothing of a download that still ran, and begin a second one.
		this.setupRun.cancel();
		this.index.cancel();
		void this.index.flush();
		this.gists.cancel();
		void this.gists.flush();
	}

	private chatPath = "";
	private chatFile!: KeptFile;
	/** Writes the chat that waits to be written; null when none does. */
	private writeChatNow: (() => Promise<void>) | null = null;
	private chatSaveTimer: number | null = null;

	/** The last conversation, so a chat survives closing the panel or restarting Obsidian. */
	async loadChat(): Promise<ChatMessage[] | null> {
		try {
			const chat = this.chatPath ? savedChat(await this.chatFile.read()) : null;
			if (!chat) return null;
			if (chat.id) this.lastChatId = chat.id;
			this.lastChatUsage = chat.usage ?? null;
			this.lastChatEarlier = chat.earlier ?? [];
			// Saved before 0.16.0 without a time: the file has one.
			this.chatTime = chat.time ?? (await this.app.vault.adapter.stat(this.chatPath))?.mtime ?? Date.now();
			return chat.messages;
		} catch {
			return null;
		}
	}

	/** What is typed in the message box and not sent yet. */
	draft!: Draft;
	/** The id of the chat restored from chat.json, so its changes stay grouped in the history. */
	lastChatId: string | null = null;
	/** The context use of the chat restored from chat.json, for the status line. */
	lastChatUsage: UsageInfo | null = null;
	/** What the model no longer gets of the chat restored from chat.json. */
	lastChatEarlier: ChatMessage[] = [];
	/** When the current chat was last added to. */
	private chatTime = 0;
	/** Writes and removals of chat.json, one after the other: a chat being left must not take the file of the next one with it. */
	private chatWrites: Promise<void> = Promise.resolve();
	private pastChats!: PastChats;

	private writeChat(chat: SavedChat): Promise<void> {
		const data = chatFile(chat);
		this.chatWrites = this.chatWrites.then(() => this.chatFile.writeText(data));
		return this.chatWrites;
	}

	/** `earlier` is what the model no longer gets of it. Both lists are read when the file is written, a moment later. */
	saveChat(messages: ChatMessage[], id?: string, usage?: UsageInfo | null, earlier?: ChatMessage[]): void {
		if (!this.chatPath) return;
		this.chatTime = Date.now();
		this.forgetChatSave();
		this.writeChatNow = () => {
			this.forgetChatSave();
			const end = this.unanswered ? messages.indexOf(this.unanswered) : -1;
			return this.writeChat({ id: id ?? "", messages: end < 0 ? messages : messages.slice(0, end), earlier, usage, time: this.chatTime });
		};
		this.chatSaveTimer = window.setTimeout(() => void this.writeChatNow?.(), 500);
	}

	/** A question that goes into the message box instead: from it on the chat is not written any more. */
	private unanswered: ChatMessage | null = null;
	saveChatBefore(question: ChatMessage, save: () => void): void {
		this.unanswered = question;
		save();
	}

	private forgetChatSave(): void {
		if (this.chatSaveTimer !== null) window.clearTimeout(this.chatSaveTimer);
		this.chatSaveTimer = null;
		this.writeChatNow = null;
	}

	/** The chat on screen is left for a new one or a past one: it goes into the list of past chats. */
	leaveChat(messages: ChatMessage[], id: string, usage: UsageInfo | null, earlier?: ChatMessage[]): void {
		if (!this.chatPath) return;
		// What was about to be saved is being put away; saved later, it would be back after a restart.
		this.forgetChatSave();
		const kept = this.pastChats.keep({ id, messages, earlier, usage }, this.chatTime || Date.now());
		// Its failure is told below, when its turn comes.
		kept.catch(() => undefined);
		this.chatWrites = this.chatWrites.then(async () => {
			try {
				await kept;
			} catch (err) {
				const error = err instanceof Error ? err.message : String(err);
				log.warn(`The chat could not be kept: ${error}`);
				new Notice(t("past.notKept", { error }), 10000);
				return;
			}
			await this.chatFile.remove();
		});
	}

	/** Reads a past chat. */
	openPastChat(id: string): Promise<SavedChat | null> {
		return this.pastChats.open(id);
	}

	/** A past chat is the current one now, as old as it was: opening it is not adding to it. */
	takeUpChat(chat: SavedChat): void {
		this.chatTime = chat.time ?? Date.now();
		void this.writeChat({ ...chat, time: this.chatTime });
	}

	/** The notes of the prompts folder, each a command. */
	ownPrompts(): OwnPrompt[] {
		return ownPrompts(this.vault.listNotes(), this.settings.promptsFolder);
	}

	/** Ids of the Obsidian commands made from the prompts folder, each with the title it was given. */
	private promptCommands = new Map<string, string>();
	private promptTimer: number | null = null;

	/** A note came, went or was renamed, or the settings were saved: the commands follow, once for many at a time. */
	private promptsMayHaveChanged(): void {
		if (this.promptTimer !== null) window.clearTimeout(this.promptTimer);
		this.promptTimer = window.setTimeout(() => {
			this.promptTimer = null;
			this.syncPromptCommands();
		}, 500);
	}

	/** Every prompt is an Obsidian command too, so that it can have a hotkey; one whose note is gone is taken away. */
	private syncPromptCommands(): void {
		const wanted = new Map(this.ownPrompts().map((p) => [p.id, p.title]));
		for (const [id, title] of Array.from(this.promptCommands)) {
			if (wanted.get(id) === title) continue;
			this.removeCommand(`prompt-${id}`);
			this.promptCommands.delete(id);
		}
		for (const [id, title] of wanted) {
			if (this.promptCommands.has(id)) continue;
			this.addCommand({ id: `prompt-${id}`, name: t("cmd.prompt", { title }), callback: () => void this.runOwnPrompt(id) });
			this.promptCommands.set(id, title);
		}
	}

	/** A prompt run from the command palette or by its hotkey. One that needs words waits for them in the message box. */
	private async runOwnPrompt(id: string): Promise<void> {
		const prompt = this.ownPrompts().find((p) => p.id === id);
		if (!prompt) return;
		// Before the panel takes the focus: which note was worked in is known now.
		const filled = await this.fillOwnPrompt(prompt, "");
		if ("text" in filled) await (await this.activateView())?.send(filled.text, true, filled);
		else if (filled.missing === "input") (await this.activateView())?.prefill(`/${id} `, true);
		else this.sayMissing(prompt, filled.missing);
	}

	/**
	 * The message a prompt makes of the selection, the open note and the words after it; with `edit`
	 * when its answer is to take the place of the selection. "told": a notice has said why there is none.
	 */
	async fillOwnPrompt(prompt: OwnPrompt, input: string): Promise<FilledPrompt | { missing: Missing | "told" }> {
		const content = await this.vault.read(prompt.path);
		const editor = this.activeEditorView();
		const note = this.activeNote()?.path ?? null;
		const replaces = replacesSelection(content);
		const unknown = unknownResult(content);
		if (unknown !== null) new Notice(t("prompt.result.unknown", { title: prompt.title, value: unknown }), 8000);
		if (replaces && editor && this.readingView(editor)) return { missing: "told" };
		const selection = editor?.editor.getSelection() ?? "";
		const filled = fillPrompt(content, { input, selection, note });
		if ("missing" in filled) return filled;
		// The rule of every command: text or a name out of an excluded folder is not sent.
		const uses = promptUses(content);
		if ((replaces || uses.has("selection")) && editor?.file && this.stopsOnExcluded(editor.file.path)) return { missing: "told" };
		if (uses.has("note") && note && this.stopsOnExcluded(note)) return { missing: "told" };
		if (!replaces || !editor?.file) return editor?.file && filled.typed !== undefined ? { ...filled, from: [editor.file.path] } : filled;
		const pieces = promptPieces(content, { input, note });
		const place = selectedText(editor.editor, editor.file.path);
		return {
			// (What the whole assistant is asked, when one short request is not enough.)
			text: editSelectionPrompt(editor.file.path, selection, `follows this instruction: ${pieces.join("(the selected passage)")}`),
			...(place && !this.namesNote(pieces.join("\n")) ? { edit: { ...place, instruction: input ? `${prompt.title}: ${queuePreview(input, 80)}` : prompt.title, prompt: pieces } } : {}),
		};
	}

	sayMissing(prompt: OwnPrompt, missing: Missing | "told"): void {
		if (missing !== "told") new Notice(t(`prompt.missing.${missing}`, { title: prompt.title, id: prompt.id }), 6000);
	}

	/** The button "Make four examples": notes in the prompts folder, none of them written over. */
	async makeExamplePrompts(): Promise<void> {
		const folder = normalizePath(this.settings.promptsFolder.trim() || DEFAULT_PROMPTS_FOLDER);
		if (this.stopsOnExcluded(`${folder}/`)) return;
		if (this.settings.promptsFolder !== folder) {
			this.settings.promptsFolder = folder;
			await this.saveSettings();
		}
		const n = await this.createStarterNotes(examplePrompts(folder), "Example prompt");
		new Notice(n ? t("prompt.examples.made", { n, folder }) : t("prompt.examples.there", { folder }));
		this.syncPromptCommands();
	}

	/** The list of past chats, over the chat panel. */
	async showPastChats(view?: AgentView): Promise<void> {
		const target = view ?? (await this.activateView());
		if (!target) return;
		new PastChatsModal(this.app, {
			list: () => this.pastChats.list(),
			open: (id) => target.openPastChat(id),
			delete: (ids) => this.pastChats.delete(ids),
			current: () => target.chatId,
		}).open();
	}

	private dailyFormat = "YYYY-MM-DD";
	private dailyFolder = "";

	/** Reads the core Daily Notes plugin's folder/format so "today's note" means what the user's does. */
	private async loadDailyNoteSettings(): Promise<void> {
		try {
			const p = `${this.app.vault.configDir}/daily-notes.json`;
			if (!(await this.app.vault.adapter.exists(p))) return;
			const cfg = JSON.parse(await this.app.vault.adapter.read(p)) as { folder?: string; format?: string };
			if (typeof cfg.format === "string" && cfg.format.trim()) this.dailyFormat = cfg.format.trim();
			if (typeof cfg.folder === "string") this.dailyFolder = cfg.folder.replace(/^\/+|\/+$/g, "");
		} catch {
			// keep defaults
		}
	}

	dailyNote(): { path: string; exists: boolean } | null {
		try {
			const now = (moment as unknown as () => { format(f: string): string })();
			const name = now.format(this.dailyFormat);
			const path = normalizePath(`${this.dailyFolder ? this.dailyFolder + "/" : ""}${name}.md`);
			return { path, exists: vaultFile(this.app, path) !== null };
		} catch {
			return null;
		}
	}

	/** Today's daily note as every message names it to the model: not named when the daily notes are in an excluded folder. */
	dailyNoteForAgent(): { path: string; exists: boolean } | null {
		const daily = this.dailyNote();
		return daily && commandAllowedOn(daily.path, this.settings.excludedFolders) ? daily : null;
	}

	/**
	 * The one rule for a command run on a note: when the note is in an excluded folder the command
	 * does nothing (no text and no name of it goes to the model, and it is not edited) and a notice
	 * says why. True when the command has to stop.
	 */
	private stopsOnExcluded(path: string): boolean {
		if (commandAllowedOn(path, this.settings.excludedFolders)) return false;
		new Notice(t(isOutside(path) ? "notice.outsideNote" : "notice.excludedNote"), 8000);
		return true;
	}

	/** Whether a folder given as the daily notes folder is an excluded folder or inside one. The vault root ("") never is. */
	private dailyFolderExcluded(folder: string): boolean {
		const f = folder.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
		return f !== "" && !commandAllowedOn(`${f}/`, this.settings.excludedFolders);
	}

	/** Puts the selected text into the message box as a quotation to ask about (command "Ask about the selected text"). */
	async askAboutSelection(selection: string, path: string | undefined): Promise<void> {
		if (selection && path !== undefined && this.stopsOnExcluded(path)) return;
		const view = await this.activateView();
		// Before what is being typed there, not in its place: the right-click menu is one click from outside the chat.
		view?.prefill(selection ? `About this selected text${path ? ` from "${path}"` : ""}:\n"""\n${selection}\n"""\n\n` : "", true);
	}

	private ollamaChecked = false;

	/**
	 * One Notice per session when the server or a chosen model is not available, with the fix.
	 * Called when the user opens the chat, runs an agent command or sends a message, never just
	 * because Obsidian started. `quiet` (start-up, when a scheduled job is switched on) writes to
	 * the log only and does not use up the session's one notice.
	 */
	async checkOllamaOnce(quiet = false): Promise<void> {
		// (While the missing model is being downloaded, "open the checklist to download it" would be wrong.)
		if (this.ollamaChecked || this.setupRun.download) return;
		if (!quiet) this.ollamaChecked = true;
		let models: ModelInfo[] | null = null;
		let serverError: string | undefined;
		try {
			models = await this.client.listModels();
		} catch (err) {
			serverError = (err as Error).message ?? String(err);
		}
		const s = this.settings;
		const problem = serverProblem({ provider: s.provider, baseUrl: this.client.baseUrl, models, serverError, chatModel: s.model, embeddingModel: s.embeddingModel, semanticSearch: this.usesIndex });
		if (!problem) return;
		if (models) log.warn(problem.log);
		else log.error(problem.log);
		if (!quiet) this.notifyError(problem.message, { setup: true });
	}

	private placementChecked = false;
	private cardTold = false;

	/**
	 * One Notice per session, after a turn, when the chat model is only partly on the GPU: the usual
	 * reason the agent feels slow, and one the user cannot see from inside Obsidian. A model that runs
	 * without a graphics card is said once per installation: nothing about that can be put right, and
	 * whoever has pressed "Set up for a slow machine" knows it. One that leaves the computer's card
	 * idle is said once on every computer.
	 */
	async checkPlacementOnce(): Promise<void> {
		if (this.placementChecked) return;
		try {
			const s = this.settings;
			const running = await this.client.ps();
			if (runsOnProcessor(running, s.model)) {
				const card = !Platform.isMobile && isThisComputer(this.client.baseUrl) ? this.machine().gpu : null;
				// A card that lies idle is something else than none: there is something to mend, and only on this computer.
				if (card?.kind === "discrete") {
					if (!this.cardTold && toldOnce(this.app, "idle-card")) new Notice(t("placement.unused", { model: s.model, card: card.name }), 15000);
					this.cardTold = true;
					return;
				}
				if (s.processorNoticeShown || s.slowMachine.length > 0) return;
				s.processorNoticeShown = true;
				new Notice(t("placement.processor", { model: s.model }), 15000);
				await this.saveSettings();
				return;
			}
			if (!placementWarning(running, s.model)) return;
			// Asked for only now: most of the time there is nothing to say.
			const file = (await this.client.listModels()).find((m) => sameModel(m.name, s.model));
			const warning = placementWarning(running, s.model, file?.size);
			if (!warning || this.placementChecked) return;
			this.placementChecked = true;
			new Notice(`Local Vault Agent: ${warning}`, 15000);
		} catch {
			// Ollama unreachable or an older server without /api/ps: nothing to say.
		}
	}

	/**
	 * Text of a PDF (via Obsidian's bundled pdf.js) or a text-like attachment. A PDF is read until there are more
	 * than `enough` characters: of a book, only the pages that are used.
	 */
	async readAttachmentText(path: string, enough = Infinity): Promise<string> {
		// The read_file tool only passes paths the vault resolved, which are never excluded; asked again here so no later caller can forget.
		if (!commandAllowedOn(normalizePath(path), this.settings.excludedFolders)) throw new Error(excludedMessage(path));
		const file = vaultFile(this.app, path);
		if (!file) throw new Error(`File not found: ${path}`);
		const ext = file.extension.toLowerCase();
		if (ext === "pdf") {
			const pdfjs = (await loadPdfJs()) as {
				getDocument(src: { data: ArrayBuffer }): { promise: Promise<{ numPages: number; getPage(n: number): Promise<{ getTextContent(): Promise<{ items: { str?: string }[] }> }> }> };
			};
			const data = await this.app.vault.readBinary(file);
			const doc = await pdfjs.getDocument({ data }).promise;
			const pages: string[] = [];
			let length = 0;
			for (let i = 1; i <= doc.numPages && length <= enough; i++) {
				const page = await doc.getPage(i);
				const content = await page.getTextContent();
				const text = content.items.map((it) => it.str ?? "").join(" ").replace(/\s+/g, " ").trim();
				pages.push(`--- Page ${i} ---\n${text}`);
				length += pages[pages.length - 1].length + (i > 1 ? 2 : 0);
			}
			return pages.join("\n\n");
		}
		if (isTextFile(ext)) {
			return this.app.vault.read(file);
		}
		throw new Error(`Cannot extract text from .${ext} files.`);
	}

	activeNote(): TFile | null {
		const file = this.app.workspace.getActiveFile();
		return file && file.extension === "md" ? file : null;
	}

	/** Sends the reformat prompt for the open note (command and /reformat). */
	async reformatCurrentNote(view?: AgentView | null): Promise<void> {
		const file = this.activeNote();
		if (!file) {
			new Notice("Open a markdown note first.");
			return;
		}
		if (this.stopsOnExcluded(file.path)) return;
		const content = await this.app.vault.cachedRead(file);
		const target = view ?? (await this.activateView());
		await target?.send(reformatPrompt(file.path, content));
	}

	/** The markdown editor the user means, even when the chat panel has the focus: the one they were last in. */
	activeEditorView(): MarkdownView | null {
		return findEditorView(this.app);
	}

	/**
	 * Saves a file pasted or dropped into the chat where Obsidian puts attachments (Settings → Files
	 * and links, relative to the open note when the setting says so), under a name that is free.
	 * Never replaces a file: Obsidian picks the free name, and creating a file that exists fails.
	 * Returns the vault path.
	 */
	async saveAttachment(name: string, data: ArrayBuffer): Promise<string> {
		const source = this.app.workspace.getActiveFile()?.path ?? "";
		let path = normalizePath(await this.app.fileManager.getAvailablePathForAttachment(name, source));
		// With attachments kept beside the note and a note of an excluded folder open, that place is
		// inside the excluded folder: the picture would be written there and its path named to the
		// model. It was pasted into the chat, not into that note, so it goes where an attachment
		// goes when no note is open. (An attachment folder that is itself excluded is kept: it is
		// where the user has every attachment put.)
		if (source && !commandAllowedOn(path, this.settings.excludedFolders)) path = normalizePath(await this.app.fileManager.getAvailablePathForAttachment(name, ""));
		const folder = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
		if (folder && !this.app.vault.getFolderByPath(folder)) await this.app.vault.createFolder(folder);
		const file = await this.app.vault.createBinary(path, data);
		return file.path;
	}

	/** A URL the chat can show a vault image from (a thumbnail of an attached picture), or null when the file is gone. */
	attachmentPreview(path: string): string | null {
		const file = vaultFile(this.app, path);
		return file ? this.app.vault.getResourcePath(file) : null;
	}

	/**
	 * Asks for an instruction and has the model rewrite the selected text (command and /edit).
	 * `from` is the selection and its note when they are known already: the editor's right-click
	 * menu acts on the editor that was clicked in.
	 */
	async editSelection(view?: AgentView | null, from?: { selection: string; path: string | undefined; editor?: Editor }): Promise<void> {
		const editorView = from ? null : this.activeEditorView();
		const editor = from ? from.editor : editorView?.editor;
		const selection = from ? from.selection : (editor?.getSelection() ?? "");
		const file = from ? (from.path === undefined ? null : { path: from.path }) : editorView?.file;
		if (file && isNotePath(file.path) && editorView && this.readingView(editorView)) return;
		// Only a note is edited this way: the model's edit goes to a markdown file, and an editor that
		// is not a note's (a card on a canvas) has none.
		if (!file || !isNotePath(file.path) || !selection.trim()) {
			new Notice("Select some text in a note first.");
			return;
		}
		if (this.stopsOnExcluded(file.path)) return;
		// Where it stands is known now: while the instruction is typed and the model writes, the note may change.
		const place = editor ? selectedText(editor, file.path, selection) : null;
		const modal = new InstructionModal(this.app, selection);
		modal.open();
		const instruction = await modal.result;
		if (!instruction) return;
		const target = view ?? (await this.activateView());
		await target?.send(editSelectionPrompt(file.path, selection, instruction), true, place && !this.namesNote(instruction) ? { edit: { ...place, instruction } } : {});
	}

	/** Whether an instruction names a note that is there ("in the style of [[Style guide]]"). That note has to be read for it, which the short request of an edit does not do. */
	private namesNote(instruction: string): boolean {
		return findMentions(instruction, this.vault).length > 0;
	}

	/** In reading view the editor behind the page still has what was selected in it before, which is not what is seen. True when a notice said so. */
	private readingView(view: MarkdownView): boolean {
		if (view.getMode() !== "preview") return false;
		new Notice(t("edit.reading"), 8000);
		return true;
	}

	/** One edit of the selected text, for the chat that shows it: one short request, then the diff (see edit-run.ts). The caller holds the gate. */
	async editPassage(edit: SelectionEdit, signal: AbortSignal, on: EditProgress, chat: string, turn: number): Promise<EditOutcome> {
		await this.agent.makeWay();
		return runEdit(
			{
				client: this.client,
				getConfig: () => this.agentConfig(),
				readConventions: () => this.readConventions(),
				readNote: async (path) => {
					if (!this.vault.exists(path)) return null;
					await this.saveTyped(path);
					return this.vault.read(path);
				},
				write: (path, before, after) => this.writeWithApproval({ tool: "edit_note", path, before, after, summary: t("edit.summary", { path }) }, chat, turn),
			},
			edit,
			signal,
			on,
		);
	}

	/** Has Obsidian save what was typed into an open note a moment ago, which it does by itself only after a pause: the file would not have it yet. */
	private async saveTyped(path: string): Promise<void> {
		for (const { view } of this.app.workspace.getLeavesOfType("markdown")) if (view instanceof MarkdownView && view.file?.path === path) await view.save();
	}

	/** Asks for options and runs the daily-notes distillation (command and /daily). */
	async processDailyNotes(view?: AgentView | null): Promise<void> {
		const s = this.settings;
		const modal = new ProcessDailyModal(this.app, {
			folder: this.dailyFolder,
			heading: s.dailyInboxHeading,
			destination: s.dailyTopicsFolder,
			move: s.dailyMoveItems,
		});
		modal.open();
		const opts = await modal.result;
		if (!opts) return;
		// The rule of every command (`stopsOnExcluded`): aimed at an excluded folder it does nothing,
		// so the folder's name is not sent to the model, and a notice says why. Asked of the folder
		// the dialog was confirmed with, which the user may have changed there.
		if (this.dailyFolderExcluded(opts.folder)) {
			new Notice(t("notice.excludedDaily"), 8000);
			return;
		}
		s.dailyInboxHeading = opts.heading;
		s.dailyTopicsFolder = opts.destination;
		s.dailyMoveItems = opts.move;
		await this.saveSettings();
		const target = view ?? (await this.activateView());
		await target?.send(processDailyNotesPrompt(opts));
	}

	/**
	 * The vault gardener: analyses the vault without a model and reports in the chat, with a
	 * button per section. Nothing is written to the vault here.
	 */
	async suggestImprovements(view?: AgentView | null): Promise<void> {
		const target = view ?? (await this.activateView());
		if (!target) return;
		const hasIndex = this.settings.semanticSearch && this.index.ready;
		const conventions = this.settings.conventionsNote.trim() ? this.vault.resolve(this.settings.conventionsNote) : null;
		const learning = this.settings.gardenLearning;
		// The checks the user left on. What one that is off would find is taken out below, before the
		// lists are cut and before anything is recorded, and the report names what it did not check.
		const checks = normalizeChecks(this.settings.gardenChecks);
		const off = checksOff(checks);
		let report = await gardenVault(this.vault, {
			dailyFolder: this.dailyFolder,
			inboxHeading: this.settings.dailyInboxHeading,
			// The conventions note is read on every message; it needs no links to be in use.
			exclude: (p) => isExcluded(p, this.settings.excludedFolders) || p === conventions,
			noteVectors: hasIndex ? this.index.noteVectors() : undefined,
			// The lists are cut after what was turned down, or is not checked, is left out (`capReport` below).
			uncapped: true,
		});
		// What earlier runs taught: fixes made by hand since the last report, suggestions turned down,
		// folder renames. The report says what it applied; the learning never changes a note by itself.
		let order: GardenSection[] | undefined;
		let learned: string[] | undefined;
		// Worked out on a copy: the view may refuse the report (it is busy), and a report nobody saw
		// must not count as shown, nor use up what there was to say about the fixes since the last one.
		const before = this.gardenMemory;
		let draft: GardenMemory | null = null;
		if (learning) {
			draft = cloneMemory(before);
			// The excluded folders are a boundary here too: nothing learned about them is applied or named.
			pruneExcluded(draft, (p) => isExcluded(p, this.settings.excludedFolders));
			const out = learnAndApply(draft, report, this.vault, localDate(new Date()), CHAT_CAP, GARDEN_SECTIONS, capReport, off.length ? checks : undefined);
			({ report, order } = out);
			learned = out.said;
		} else {
			report = capReport(applyChecks(report, checks));
			// A report made with learning off is not what the next one with learning compares itself to.
			await this.dropGardenBaseline();
		}
		const shown = await target.showGardenReport(
			renderGardenChat(report, { hasIndex, order, learned, off }),
			gardenFixes(report),
			report,
			vaultFile(this.app, LEGACY_SUGGESTIONS_NOTE) !== null,
			// A link that moved has its own button, which repairs it; the offer is for what only the user can settle.
			checksWithFindings(report, CHAT_CAP).filter((c) => c !== "moved"),
		);
		// Not when the memory was replaced meanwhile ("/garden-forget"): what was forgotten stays forgotten.
		if (shown && draft && this.gardenMemory === before) {
			this.gardenMemory = draft;
			await this.saveGardenMemory();
		}
	}

	/**
	 * "Check this note" (/check, the command, the right-click menu): the checks of /garden for one
	 * note, in the chat, without the model. `path` is the note that was right-clicked; without it
	 * the open note is meant.
	 */
	async checkNote(view?: AgentView | null, path?: string): Promise<void> {
		const note = path ?? this.activeNote()?.path;
		if (note === undefined) {
			new Notice(t("notice.check.noNote"), 8000);
			return;
		}
		if (!/\.md$/i.test(note)) {
			new Notice(t("notice.check.notNote"), 8000);
			return;
		}
		if (this.stopsOnExcluded(note)) return;
		await this.checkScope({ kind: "note", path: note, daily: dailyNoteTest(this.dailyFolder)(note) }, view);
	}

	/** "Check this folder" (the right-click menu): the report of /garden for the notes of one folder, at any depth. */
	async checkFolder(path: string, view?: AgentView | null): Promise<void> {
		// The rule of every command: aimed at an excluded folder it does nothing, and a notice says why.
		if (this.dailyFolderExcluded(path)) {
			new Notice(t("notice.excludedFolder"), 8000);
			return;
		}
		await this.checkScope({ kind: "folder", path: folderPath(path) }, view);
	}

	/**
	 * The report of /garden restricted to one note or folder (garden-scope.ts): the same analysis of
	 * the whole vault, the same checks, excluded folders and memory of what was turned down, the same
	 * rendering, buttons and diffs. Unlike /garden it is not recorded as a report that was shown: the
	 * counts of what was seen and the report the next /garden compares itself with stay as they are.
	 * What is approved or rejected from its buttons is learned from like any other fix.
	 */
	private async checkScope(scope: GardenScope, view?: AgentView | null): Promise<void> {
		const hasIndex = this.settings.semanticSearch && this.index.ready;
		const conventions = this.settings.conventionsNote.trim() ? this.vault.resolve(this.settings.conventionsNote) : null;
		// The same boundary as the report: excluded folders, and the conventions note.
		const exclude = (p: string) => isExcluded(p, this.settings.excludedFolders) || p === conventions;
		const notes = this.vault.listNotes().filter((n) => !exclude(n.path) && n.path !== LEGACY_SUGGESTIONS_NOTE && inScope(scope, n.path)).length;
		if (notes === 0) {
			new Notice(t(scope.kind === "note" ? "notice.check.leftOut" : "notice.check.emptyFolder"), 8000);
			return;
		}
		const target = view ?? (await this.activateView());
		if (!target) return;
		const checks = normalizeChecks(this.settings.gardenChecks);
		const raw = await gardenVault(this.vault, {
			dailyFolder: this.dailyFolder,
			inboxHeading: this.settings.dailyInboxHeading,
			exclude,
			noteVectors: hasIndex ? this.index.noteVectors() : undefined,
			// Cut after the scope, the memory and the checks were applied (`scopedReport`).
			uncapped: true,
		});
		// On a copy without what was learned about folders that are excluded now; nothing is written to it.
		let memory: GardenMemory | null = null;
		if (this.settings.gardenLearning) {
			memory = cloneMemory(this.gardenMemory);
			pruneExcluded(memory, (p) => isExcluded(p, this.settings.excludedFolders));
		}
		const { report, said } = scopedReport(raw, scope, { notes, checks, memory, exists: (p) => this.vault.fileAt(p) !== null, cap: CHAT_CAP, cut: capReport });
		let markdown = renderGardenChat(report, { hasIndex, learned: said, off: checksOff(checks), scope });
		let fixes = gardenFixes(report);
		// One note that is an orphan: where it belongs is said at once, in place of the button that would say it.
		let homes: OrphanOffer | undefined;
		if (scope.kind === "note" && report.orphans.length > 0) {
			const proposed = await this.proposeOrphanLinks(report);
			homes = proposed;
			markdown += `\n\n${proposed.markdown}`;
			fixes = fixes.filter((f) => f.action !== "orphans");
		}
		await target.showGardenReport(markdown, fixes, report, false, checksWithFindings(report, CHAT_CAP).filter((c) => c !== "moved"), {
			user: scope.kind === "note" ? `Check this note: [[${scope.path.replace(/\.md$/i, "")}]]` : `Check this folder: ${scope.path || "/"}`,
			homes,
		});
	}

	/**
	 * Turns checks of /garden off or on (a sentence in the chat, a button under the report) and
	 * returns the line the chat answers with. No model is involved, and what /garden learned stays.
	 */
	async setGardenChecks(which: GardenCheck[], on: boolean): Promise<string> {
		const { checks, changed } = withChecks(normalizeChecks(this.settings.gardenChecks), which, on);
		if (changed) {
			this.settings.gardenChecks = checks;
			await this.saveSettings();
		}
		return checkChangeReply(which, on, changed);
	}

	/** "/garden-checks": which checks are on and which are off. */
	describeGardenChecks(): string {
		return describeChecks(normalizeChecks(this.settings.gardenChecks));
	}

	/** What /garden has learned (garden-memory.json in the plugin folder; never sent anywhere). */
	gardenMemory: GardenMemory = emptyMemory();
	private gardenFile: KeptFile | null = null;

	private async saveGardenMemory(): Promise<void> {
		await this.gardenFile?.write(this.gardenMemory);
	}

	/**
	 * "/garden-forget": forgets everything /garden learned and says what that was (`plain` for a
	 * notice). What it had learned about folders that are excluded now goes unnamed: the answer
	 * joins the chat, which the model reads.
	 */
	async forgetGardenLearning(plain = false): Promise<string> {
		pruneExcluded(this.gardenMemory, (p) => isExcluded(p, this.settings.excludedFolders));
		const was = describeMemory(this.gardenMemory);
		// A new object, so a report that is being worked out right now does not bring the old one back.
		this.gardenMemory = emptyMemory();
		await this.saveGardenMemory();
		return forgetMessage(was, plain);
	}

	/** The same from the command palette and the settings button: a notice that lists what was forgotten. */
	async forgetGardenLearningNotice(): Promise<void> {
		new Notice(await this.forgetGardenLearning(true), 12000);
	}

	/** "/garden-restore": the suggestions that were turned down come back; learned renames and the order stay. */
	async restoreGardenSuggestions(): Promise<string> {
		const count = forgetDismissal(this.gardenMemory);
		if (count > 0) await this.saveGardenMemory();
		return restoreMessage(count);
	}

	/** Learning was turned off, or a report was made without it: the next report with learning has no previous one to compare with. */
	async dropGardenBaseline(): Promise<void> {
		if (dropBaseline(this.gardenMemory)) await this.saveGardenMemory();
	}

	/** A report button that hands over to the model or to "Process my daily notes" was used: its section counts as acted on. */
	async gardenButtonUsed(action: GardenAction): Promise<void> {
		if (!this.settings.gardenLearning || !recordButton(this.gardenMemory, action)) return;
		await this.saveGardenMemory();
	}

	/**
	 * Carries out one of the gardener's mechanical fixes (repoint moved links, link mentions, remove
	 * identical copies) without the model: the edits are worked out from the notes as they are now,
	 * each is shown as a diff and recorded for undo under `turn`, exactly like an agent edit. Returns
	 * the report for the chat, or null when the action is not one that is planned from the report
	 * alone (the links for orphans are planned from the proposal shown first: `applyOrphanLinks`).
	 */
	async applyGardenAction(action: GardenAction, report: GardenReport, turn: number, chat?: string): Promise<string | null> {
		const plan = await planGardenAction(this.vault, action, report);
		if (!plan) return null;
		return this.applyGardenPlan(plan, turn, chat);
	}

	/**
	 * "Suggest links for orphans": where each orphan the report lists belongs, worked out from the
	 * vault (orphan-homes.ts). No model is asked and nothing is changed; the chat shows the proposal
	 * with a button that adds the links. `ask` is the optional question to the model about the
	 * orphans nothing placed, with the candidates worked out here.
	 */
	async proposeOrphanLinks(report: GardenReport): Promise<{ markdown: string; proposal: OrphanProposal | null; ask: { label: string; prompt: string; from: string[] } | null }> {
		// The check may have been turned off since the report was shown; a check that is off proposes nothing.
		if (!normalizeChecks(this.settings.gardenChecks).orphans) {
			return { markdown: 'Orphans are not checked any more, so there is nothing to propose. Say "check orphans again" to turn the check back on.', proposal: null, ask: null };
		}
		const hasIndex = this.settings.semanticSearch && this.index.ready;
		const conventions = this.settings.conventionsNote.trim() ? this.vault.resolve(this.settings.conventionsNote) : null;
		// A home the user turned down is not proposed again, while what they do with suggestions is learned from.
		const dismissed = this.settings.gardenLearning ? new Set(this.gardenMemory.dismissed.map((d) => d.key)) : null;
		const proposal = await proposeOrphanHomes(this.vault, report.orphans.slice(0, CHAT_CAP), {
			dailyFolder: this.dailyFolder,
			// The same boundary as the report: excluded folders, and the conventions note.
			exclude: (p) => isExcluded(p, this.settings.excludedFolders) || p === conventions,
			noteVectors: hasIndex ? this.index.noteVectors() : undefined,
			// ...and neither is the same edit turned down under "Link mentions": it would come back as the identical diff.
			refused: dismissed ? (orphan, home) => dismissed.has(orphanHomeKey(orphan, home)) || dismissed.has(mentionKey({ path: home, target: orphan })) : undefined,
			// A name no longer linked anywhere it is written is no evidence; a hub or a note close by meaning still is a home.
			noMention: dismissed ? (orphan) => dismissed.has(mentionTargetKey(orphan)) : undefined,
		});
		return { markdown: renderOrphanProposal(proposal), proposal, ask: await orphanModelPrompt(this.vault, proposal) };
	}

	/** "Add these N links" under that proposal: one diff per home note, approved, recorded for undo and learned from like the other mechanical fixes. */
	async applyOrphanLinks(homes: OrphanHome[], turn: number, chat?: string): Promise<string> {
		// Read again here: a mention may have been turned down under "Link mentions" since the proposal was shown.
		const dismissed = this.settings.gardenLearning ? new Set(this.gardenMemory.dismissed.map((d) => d.key)) : null;
		const noMention = dismissed ? (orphan: string, home: string) => dismissed.has(mentionKey({ path: home, target: orphan })) || dismissed.has(mentionTargetKey(orphan)) : undefined;
		return this.applyGardenPlan(await planOrphanLinks(this.vault, homes, { noMention }), turn, chat);
	}

	/**
	 * "/related" and "Related notes for this note": up to five notes close to the open one, each with
	 * its reason, as a reply in the chat with a button that adds them under the note's Related
	 * section. Worked out from the vault (related.ts); no model is asked and nothing is changed here.
	 */
	async relatedNotes(view?: AgentView | null): Promise<void> {
		const file = this.activeNote();
		if (!file) {
			new Notice("Open a note first.");
			return;
		}
		if (this.stopsOnExcluded(file.path)) return;
		const target = view ?? (await this.activateView());
		if (!target) return;
		const out = await this.proposeRelatedNotes(file.path);
		await target.showRelated(out.markdown, out.proposal);
	}

	/** The panel with the notes closest to the open one, in the right sidebar. */
	async openNear(): Promise<void> {
		const { workspace } = this.app;
		let leaf: WorkspaceLeaf | null = workspace.getLeavesOfType(NEAR_VIEW_TYPE)[0] ?? null;
		if (!leaf) {
			leaf = workspace.getRightLeaf(false);
			// Not made active: the user goes on writing in the note.
			await leaf?.setViewState({ type: NEAR_VIEW_TYPE, active: false });
		}
		if (leaf) await workspace.revealLeaf(leaf);
	}

	/**
	 * The notes closest to a note, for that panel; null for a note in an excluded folder. By meaning
	 * once the index holds the vault and this note, until then by the words the notes share. No
	 * model is asked: the vectors are the ones the index has.
	 */
	async nearNotes(path: string): Promise<NearList | null> {
		if (isExcluded(path, this.settings.excludedFolders)) return null;
		const skip = nearSkip({
			dailyFolder: this.dailyFolder,
			conventions: this.settings.conventionsNote.trim() ? this.vault.resolve(this.settings.conventionsNote) : null,
			promptsFolder: this.settings.promptsFolder,
		});
		const linked = linkedWith(this.vault, path);
		const byMeaning = this.settings.semanticSearch && this.index.whole ? await this.index.nearNotes(path, NEAR_ROWS, skip) : null;
		if (byMeaning) return nearList(path, "meaning", byMeaning, linked);
		return nearList(path, "words", (await this.words.near(path, NEAR_ROWS, skip)) ?? [], linked);
	}

	/** Whether notes can be compared by meaning: yes, not set up, how far the first reading is, that it stopped, or how many notes are left out when they are too many. */
	meaningSearch(): "on" | "off" | "stopped" | { done: number; total: number } | { leftOut: number } {
		const s = this.index.status();
		if (!this.usesIndex) return "off";
		// Made with another model than the one set now, and that one is not at work.
		if (this.index.outdated && !s.building) return "off";
		const leftOut = s.leftOut?.length ?? 0;
		// Nothing is being read, and nothing will be before one of them changes.
		if (!s.building && s.pending === 0 && leftOut > 0 && this.index.lacksTooMany) return { leftOut };
		if (s.indexedFiles === 0 && !s.building) return "off";
		if (this.index.whole) return "on";
		if (!s.building && s.pending > 0) return "stopped";
		return { done: s.indexedFiles, total: s.indexedFiles + s.pending + leftOut };
	}

	/** A link to a note as the user's settings write one (wikilink or markdown, short or full path); "" when the note is gone. */
	linkTo(path: string, source: string, alias?: string): string {
		const file = vaultFile(this.app, path);
		return file ? this.app.fileManager.generateMarkdownLink(file, source, "", alias) : "";
	}

	/** Puts a link to a note at the cursor of the note the user was last in. Selected words become the link's text, or stay with the link after them. */
	insertLinkTo(path: string): void {
		const view = this.activeEditorView();
		if (!view?.file) {
			new Notice(t("notice.insert.noNote"));
			return;
		}
		// Nothing shows where the cursor is there.
		if (view.getMode() === "preview") {
			new Notice(t("notice.near.reading"));
			return;
		}
		const name = path.replace(/^.*\//, "").replace(/\.md$/i, "");
		const { editor } = view;
		const over = linkAlias(editor.getSelection(), name);
		const link = this.linkTo(path, view.file.path, over?.alias);
		if (!link) {
			new Notice(t("found.gone"));
			return;
		}
		if (over) editor.replaceSelection(link);
		else editor.replaceRange(` ${link}`, editor.getCursor("to"));
		new Notice(t("notice.insert.done", { note: view.file.basename }));
	}

	/** The list for one note and how the chat shows it. Reads the vault and what was turned down; writes nothing. */
	async proposeRelatedNotes(path: string): Promise<{ markdown: string; proposal: RelatedProposal }> {
		const hasIndex = this.settings.semanticSearch && this.index.ready;
		const conventions = this.settings.conventionsNote.trim() ? this.vault.resolve(this.settings.conventionsNote) : null;
		const proposal = await proposeRelated(this.vault, path, {
			dailyFolder: this.dailyFolder,
			// The same boundary as the report: excluded folders, and the conventions note.
			exclude: (p) => isExcluded(p, this.settings.excludedFolders) || p === conventions,
			noteVectors: hasIndex ? this.index.noteVectors() : undefined,
			// A note the user turned down for this one is not listed again, while what they do with suggestions is learned from.
			dismissed: this.settings.gardenLearning ? new Set(this.gardenMemory.dismissed.map((d) => d.key)) : undefined,
		});
		return { markdown: renderRelated(proposal), proposal };
	}

	/** "Add these N to Related" under that list: one diff of the note, approved, recorded for undo and learned from like the other fixes without the model. */
	async applyRelatedLinks(note: string, others: string[], turn: number, chat?: string): Promise<string> {
		return this.applyGardenPlan(await planRelatedLinks(this.vault, note, others), turn, chat);
	}

	/** Shows each planned change as a diff, applies the approved ones, records them for undo under `turn`, and learns from what was approved or rejected. */
	private async applyGardenPlan(plan: GardenPlan, turn: number, chat?: string): Promise<string> {
		const applied: PlannedChange[] = [];
		let approveAll = this.settings.autoApproveEdits;
		let stopped = false;
		const learning = this.settings.gardenLearning;
		const today = localDate(new Date());
		const notes: string[] = [];
		let closed = false;
		const left: string[] = [];
		const name = (path: string) => `[[${path.replace(/\.md$/i, "")}]]`;
		for (const change of plan.changes) {
			// A copy is removed after the links to it were moved; where one of those was not, it is still linked to.
			if (left.length > 0 && change.tool === "delete_file") {
				left.push(`${name(change.path)}: kept, because a note that links to it may not have been changed`);
				continue;
			}
			if (!approveAll || !mayPassUnseen(change)) {
				const modal = new ApprovalModal(this.app, { tool: change.tool, path: change.path, before: change.before, after: change.after, summary: change.summary, ...(approveAll ? { caution: RISKY_WRITE_CAUTION } : {}) }, "batch");
				modal.open();
				const decision = await modal.result;
				if (decision === "reject") {
					stopped = true;
					// Only the Reject button is a verdict on the suggestion: that is not suggested again, and
					// the chat says so. Esc, the X and a click outside leave the dialog, which is also how
					// a batch is put off until later; nothing is learned from that.
					closed = modal.closedWithoutChoice;
					if (learning) notes.push(...learnFromRefusal(this.gardenMemory, change, closed, today));
					break;
				}
				if (decision === "approve-all") approveAll = true;
			}
			if (!(await this.stillAsShown(change.path, change.before))) {
				left.push(`${name(change.path)}: changed while its diff was open`);
				continue;
			}
			if (change.stays && !(await stillStays(this.vault, change.stays))) {
				left.push(`${name(change.path)}: kept, because ${name(change.stays.path)} was changed or removed meanwhile`);
				continue;
			}
			if (change.tool === "delete_file") await this.vault.trash(change.path);
			else await this.vault.modify(change.path, change.after);
			// Kept on the undo record only when the approval is learned from: only that can be taken back.
			const repoints = learning ? (change.findings ?? []).flatMap((f) => (f.from && f.to ? [{ from: f.from, to: f.to }] : [])) : [];
			this.undo.push({ tool: change.tool, path: change.path, before: change.before, after: change.after, time: Date.now(), turn, chat, summary: change.summary, ...(repoints.length ? { repoints } : {}) });
			applied.push(change);
			// Recorded only once the change is really in the vault.
			if (learning) recordDecision(this.gardenMemory, change, "approve", today);
		}
		if (learning) await this.saveGardenMemory();
		const result = renderPlanResult(applied, { ...plan, skipped: [...plan.skipped, ...left] }, stopped, closed);
		return notes.length ? `${result}\n\n${notes.join("\n\n")}` : result;
	}

	/** Moves the checklist note older versions wrote to the trash (its open checkboxes show up in task queries). */
	async deleteLegacySuggestions(): Promise<boolean> {
		const file = vaultFile(this.app, LEGACY_SUGGESTIONS_NOTE);
		if (!file) return false;
		await this.app.fileManager.trashFile(file);
		return true;
	}

	/** Sends the summarize prompt for the open note (command and /summarize). */
	async summarizeCurrentNote(view?: AgentView | null): Promise<void> {
		const file = this.activeNote();
		if (!file) {
			new Notice("Open a markdown note first.");
			return;
		}
		await this.summarizeNote(file.path, view);
	}

	/** The same for a note named by its path (the right-click menu): the note that was clicked, not the open one. */
	async summarizeNote(path: string, view?: AgentView | null): Promise<void> {
		if (this.stopsOnExcluded(path)) return;
		const target = view ?? (await this.activateView());
		await target?.send(summarizePrompt(path));
	}

	/** "Ask about this note" in the right-click menu: the chat with the note attached, as the public API's openChatAbout does it. */
	async askAboutNote(path: string): Promise<void> {
		if (this.stopsOnExcluded(path)) return;
		await this.openChatAbout(path);
	}

	async undoLast(): Promise<void> {
		const latest = this.undo.latest();
		if (!latest) {
			new Notice("Nothing to undo.");
			return;
		}
		await this.revert(latest);
	}

	async undoLastTurn(): Promise<void> {
		const latest = this.undo.latest();
		if (!latest) {
			new Notice("Nothing to undo.");
			return;
		}
		await this.revertTurn(latest.turn, latest.chat);
	}

	/**
	 * Undo one recorded change. The restore is shown as a diff (current → restored) and only
	 * applied when approved, exactly like the change itself was. A note edited since is restored
	 * only where the change was, keeping the later edits; when they overlap it, the undo is refused.
	 * The undo is itself recorded, so it can be undone in turn.
	 */
	async revert(change: ChangeRecord): Promise<boolean> {
		// Its folder may have been excluded since: what was in it is not shown then, and it would look like a note that is gone.
		if (placesOf(change).some((path) => this.stopsOnExcluded(path))) return false;
		let plan;
		try {
			plan = await planRevert(change, this.vault);
		} catch (err) {
			new Notice((err as Error).message, 8000);
			if (err instanceof RevertError && err.kind === "nothing") this.undo.markUndone(change.id);
			return false;
		}
		const modal = new ApprovalModal(this.app, plan);
		modal.open();
		const decision = await modal.result;
		if (decision === "reject") return false;
		try {
			await plan.apply();
		} catch (err) {
			// The tool only: the log goes into problem reports, and the name of a note is the user's own.
			log.error(`Undo of ${change.tool} failed`);
			const said = (err as Error).message;
			const names = change.tool === "move_note" ? [change.path, change.before, change.after] : [change.path];
			const nameless = names.filter(Boolean).sort((a, b) => b.length - a.length).reduce((m, n) => m.split(n).join("the note"), said);
			this.notifyError(`Undo failed: ${said}`, { report: `Undo of ${change.tool} failed: ${nameless}` });
			return false;
		}
		this.undo.markUndone(change.id);
		// A repoint that is taken back was the wrong fix: it no longer counts for the folder rename it
		// taught, or the next report would propose that folder for every other link "from your earlier
		// fixes". Whatever the setting is now; the record the undo leaves carries no repoints, so
		// undoing the undo changes nothing here.
		if (change.repoints?.length) {
			let unlearned = false;
			for (const r of change.repoints) unlearned = unlearnRename(this.gardenMemory, r.from, r.to) || unlearned;
			if (unlearned) await this.saveGardenMemory();
		}
		const base = { time: Date.now(), turn: change.turn, chat: change.chat, summary: plan.summary, undoes: change.id };
		if (change.tool === "create_note") this.undo.push({ ...base, tool: "delete_file", path: change.path, before: plan.before, after: "" });
		else if (change.tool === "delete_file") {
			if (/\.md$/i.test(change.path)) this.undo.push({ ...base, tool: "create_note", path: change.path, before: "", after: change.before });
		} else if (change.tool === "move_note") this.undo.push({ ...base, tool: "move_note", path: change.before, before: change.after, after: change.before });
		else this.undo.push({ ...base, tool: "undo", path: change.path, before: plan.before, after: plan.after });
		log.info(`Undone: ${change.tool}`);
		new Notice(`Undone: ${describeChange(change)}.`);
		return true;
	}

	/** Undo every change of one agent turn, newest first, stopping at the first rejection. */
	async revertTurn(turn: number, chat?: string): Promise<void> {
		const all = this.undo.forTurn(turn, chat);
		// What lies in a folder excluded since stays, and does not keep the others from being undone.
		const changes = all.filter((c) => placesOf(c).every((path) => commandAllowedOn(path, this.settings.excludedFolders)));
		if (changes.length < all.length) new Notice(t("notice.excludedNote"), 8000);
		else if (changes.length === 0) {
			new Notice("Nothing to undo.");
			return;
		}
		let done = 0;
		for (const change of changes) {
			if (!(await this.revert(change))) break;
			done++;
		}
		if (changes.length > 1) new Notice(`Undid ${done} of ${changes.length} changes.`);
	}

	/** Records an error in the log the problem report shows. */
	logError(message: string): void {
		log.error(message);
	}

	/** A notice for something that went wrong, with a "Report" link (and "Setup checklist" when that is the likely fix). `report`: what the report begins with, when the message names a note. */
	notifyError(message: string, opts: { setup?: boolean; report?: string } = {}): void {
		const frag = createFragment();
		frag.createSpan({ text: `${message} ` });
		if (opts.setup) {
			const setup = frag.createEl("a", { text: t("cmd.setup"), href: "#" });
			setup.addEventListener("click", (e) => {
				e.preventDefault();
				this.openSetup();
			});
			frag.createSpan({ text: " · " });
		}
		const report = frag.createEl("a", { text: t("view.report"), href: "#" });
		report.addEventListener("click", (e) => {
			e.preventDefault();
			this.reportProblem(opts.report ?? withoutModelText(message));
		});
		new Notice(frag, 15000);
	}

	/** Absolute vault folder and home folder, so the report can replace them by <vault> and ~. */
	private reportPaths(): { vault?: string; home?: string } {
		const adapter = this.app.vault.adapter;
		const vault = adapter instanceof FileSystemAdapter ? adapter.getBasePath() : undefined;
		// The real home folder on desktop (the vault may be on another drive, and the name may hold a space,
		// which the report's general C:\Users\name pattern stops at); guessed from the vault path otherwise.
		let home: string | undefined;
		if (Platform.isDesktopApp) {
			// The environment holds the home folder on every desktop platform; no Node module is needed
			// (there is no Node on mobile, where this stays undefined and the guess below is used).
			const env = (window as unknown as { process?: { env?: Record<string, string | undefined> } }).process?.env;
			home = env?.USERPROFILE || env?.HOME || undefined;
		}
		home ??= vault ? /^(?:[A-Za-z]:[\\/]Users[\\/][^\\/]+|\/(?:Users|home)\/[^/]+)/.exec(vault)?.[0] : undefined;
		return { vault, home };
	}

	/** Everything the report needs that is not secret, collected live (the model list only when the server answers). */
	private async reportInfo(): Promise<ReportInfo> {
		const s = this.settings;
		let serverVersion: string | null = null;
		let installed: string[] | null = null;
		try {
			serverVersion = await this.client.version();
			installed = (await this.client.listModels()).map((m) => m.name);
		} catch (err) {
			log.warn(`Report: server not reachable (${(err as Error).message})`);
		}
		const idx = this.index.status();
		const plugins = (this.app as unknown as { plugins?: { enabledPlugins?: Set<string> } }).plugins?.enabledPlugins;
		return {
			pluginVersion: this.manifest.version,
			obsidianVersion: apiVersion,
			platform: Platform.isWin ? "Windows" : Platform.isMacOS ? "macOS" : Platform.isLinux ? "Linux" : Platform.isAndroidApp ? "Android" : Platform.isIosApp ? "iOS" : "unknown",
			mobile: Platform.isMobile,
			provider: s.provider === "ollama" ? "Ollama" : "OpenAI-compatible",
			serverVersion,
			chatModel: s.model,
			embeddingModel: s.embeddingModel,
			visionModel: s.visionModel,
			installedModels: installed,
			notes: this.vault.listNotes().length,
			index: !s.semanticSearch ? "semantic search off" : !this.usesIndex ? "not used on this device" : idx.building ? `building (${idx.indexedFiles} done, ${idx.pending} pending)` : idx.lastError ? `error: ${idx.lastError}` : `${idx.indexedFiles} notes, ${idx.totalChunks} chunks${idx.leftOut ? `, ${idx.leftOut.length} left out` : ""}`,
			otherPlugins: plugins ? Array.from(plugins).filter((id) => id !== this.manifest.id).sort() : [],
			settings: { ...s } as unknown as Record<string, unknown>,
			log: log.tail(50),
		};
	}

	/** Opens the "Report a problem" dialog; `description` pre-fills what happened (e.g. the error message). */
	reportProblem(description = ""): void {
		void (async () => {
			const info = await this.reportInfo();
			const paths = this.reportPaths();
			const chat = (await this.loadChat()) ?? [];
			new ReportModal(this.app, (desc, includeChat) => buildReport(info, desc, { paths, chat: includeChat ? chatTranscript(chat) : undefined }), (desc) => reportTitle(desc, log.lastError()?.message, paths), description).open();
		})();
	}

	private machineSeen: MachineGuess | null = null;

	/** What this computer can run: the graphics card WebGL names and the size of the memory. Looked up once, when first needed. */
	private machine(): MachineGuess {
		if (this.machineSeen) return this.machineSeen;
		// Electron's own count, in KB (absent on phones); no Node module is needed.
		const memory = (window as unknown as { process?: { getSystemMemoryInfo?(): { total?: number } } }).process?.getSystemMemoryInfo?.().total;
		this.machineSeen = guessMachine({ renderer: readRenderer(createEl("canvas")), ramGb: memory ? memory / 1024 / 1024 : null });
		log.info(`Machine: ${describeMachine(this.machineSeen) || "not recognised"} (tier ${this.machineSeen.tier})`);
		return this.machineSeen;
	}

	/** Which computer runs the model: the settings may be synced to another one, which reads at another speed. */
	private whereModelRuns(): string {
		const url = this.client.baseUrl;
		return !Platform.isMobile && isThisComputer(url) ? `${url} ${describeMachine(this.machine())}`.trim() : url;
	}

	/** Tokens a second the chat model reads: measured, or assumed for a computer known to have no graphics card of its own, or a small one. Undefined when nothing is known. */
	private readSpeed(): number | undefined {
		const known = this.settings.readSpeed;
		if (known && sameModel(known.model, this.settings.model) && known.where === this.whereModelRuns()) return known.tokensPerSecond;
		if (Platform.isMobile || !isThisComputer(this.client.baseUrl)) return undefined;
		const machine = this.machine();
		if (!machine.known || machine.tier !== "cpu") return undefined;
		return machine.gpu.kind === "integrated" || machine.gpu.kind === "none" ? ASSUMED_SLOW_READING : ASSUMED_SMALL_CARD_READING;
	}

	/** Whether what the whole assistant answers takes several minutes here until its first word, the first time. */
	startsSlowly(): boolean {
		return firstReadingTakesMinutes(this.readSpeed());
	}

	private learnReadSpeed(tokensPerSecond: number): void {
		const known = this.settings.readSpeed;
		const now = learnReadSpeed(known, { model: this.settings.model, where: this.whereModelRuns(), tokensPerSecond });
		if (now === known) return;
		this.settings.readSpeed = now;
		log.info(`The chat model reads about ${Math.round(now.tokensPerSecond)} tokens a second here`);
		void this.saveSettings();
	}

	/** The model pickers of the open chats are filled again: which model is chosen, the server, or what it has is not what it was. */
	modelsChanged(): void {
		for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE)) if (leaf.view instanceof AgentView) leaf.view.refreshModels();
	}

	/** The downloads the setup checklist begins. They belong to the plugin, so they are still there when the checklist is opened again. */
	readonly setupRun = new SetupRun({
		server: () => `${this.settings.provider} ${this.client.baseUrl}`,
		pull: async (model, onProgress, signal) => {
			log.info(`Pulling ${model}`);
			await this.client.pull(model, onProgress, signal);
			log.info(`Pulled ${model}`);
		},
		use: async (model, role) => {
			if (role === "chat") this.settings.model = model;
			else this.settings.embeddingModel = model;
			await this.saveSettings();
			void this.refreshVision();
			if (role === "chat") this.modelsChanged();
			if (role === "embed" && this.usesIndex) await this.beginIndex();
		},
		buildIndex: () => this.beginIndex(),
		tell: (text) => this.tellAboutSetup(text),
	});

	/** Begins the index for the setup checklist, which looks again as soon as this is over. */
	private async beginIndex(): Promise<void> {
		// What is saved is read first, when that failed at the start: until then the index does not say that it is being built.
		await this.index.load();
		// Not waited for: it can take an hour, the checklist shows how far it is, and a model can be downloaded meanwhile.
		void this.index.syncAll();
	}

	/** The setup checklist: server, models, index, each with a fix. */
	openSetup(): void {
		// (Its link stands in notices that come while it is open.)
		if (this.setupRun.listed) return;
		const local = !Platform.isMobile && isThisComputer(this.client.baseUrl);
		const machine = local ? this.machine() : null;
		// On a phone "localhost" is the phone, which runs no model: the address it has from the start names no computer.
		const elsewhere = Platform.isMobile && isThisComputer(this.client.baseUrl) ? t("setup.machine.none") : t("setup.machine.remote", { url: this.client.baseUrl });
		let lastError = "";
		new SetupModal(this.app, {
			// Another computer runs the model: nothing is known about it, so the choice that fits most.
			initialTier: machine?.tier ?? "8",
			machineNote: !machine ? elsewhere : machine.known ? t("setup.machine", { machine: describeMachine(machine) }) : t("setup.machine.unknown"),
			evaluate: async (tier: MachineTier) => {
				let models: ModelInfo[] | null = null;
				let serverError: string | undefined;
				let found: FoundServer[] = [];
				try {
					models = await this.client.listModels();
					// The server was started while the checklist was open: the chat behind it has no list yet.
					if (lastError) this.modelsChanged();
					lastError = "";
				} catch (err) {
					serverError = (err as Error).message;
					// The open checklist asks every few seconds: the same answer is written down once.
					if (serverError !== lastError) log.warn(`Setup: ${serverError}`);
					lastError = serverError;
					// Someone who has LM Studio or Jan running needs no Ollama. (A phone runs no server.)
					if (!Platform.isMobile) found = await findServers(async (url) => requestUrl({ url, throw: false }), this.client.baseUrl);
				}
				return evaluateSetup({ provider: this.settings.provider, models, serverError, chatModel: this.settings.model, embeddingModel: this.settings.embeddingModel, semanticSearch: this.usesIndex, notHere: this.indexNotHere && this.settings.semanticSearch, index: { ...this.index.status(), outdated: this.index.outdated }, notes: this.vault.listNotes().length, tier, found, mobile: Platform.isMobile, remote: !isThisComputer(this.client.baseUrl), slow: this.settings, littleMemoryGb: machine && tier === "cpu" && this.settings.provider === "ollama" ? littleMemory(machine) : null });
			},
			slowMachine: (apply) => (apply ? this.setUpForSlowMachine() : this.putBackSlowMachine()),
			// For the machine that is picked: it may be another one than was seen. A speed that was measured counts for more.
			slowStart: (tier) => tier === "cpu" && firstReadingTakesMinutes(this.readSpeed() ?? ASSUMED_SLOW_READING),
			useServer: (server) => this.useServer(server),
			checkVault: () => void this.suggestImprovements(),
			findPassage: () => void this.activateView().then((view) => view?.runSlash("find")),
			run: this.setupRun,
			openSettings: () => {
				const setting = (this.app as unknown as { setting?: { open(): void; openTabById(id: string): void } }).setting;
				setting?.open();
				setting?.openTabById(this.manifest.id);
			},
			trySample: () => this.trySample(),
		}).open();
	}

	/** How a download ended, for whoever closed the checklist and may be away for hours: the notice stays until it is clicked. */
	private tellAboutSetup(text: string): void {
		const frag = createFragment();
		frag.createSpan({ text: `${text} ` });
		const setup = frag.createEl("a", { text: t("cmd.setup"), href: "#" });
		setup.addEventListener("click", (e) => {
			e.preventDefault();
			this.openSetup();
		});
		new Notice(frag, 0);
	}

	/**
	 * Switches to a model server found on this computer, pressed in the setup checklist: its address,
	 * and the best of its models when the chosen ones are not there. The other provider's address is
	 * left as it was, so switching back in settings is one choice.
	 */
	async useServer(server: FoundServer): Promise<void> {
		const s = this.settings;
		s.provider = server.provider;
		if (server.provider === "ollama") s.ollamaUrl = server.url;
		else s.openaiUrl = server.url;
		let models: ModelInfo[] = [];
		try {
			models = await this.client.listModels();
		} catch {
			models = server.models.map((name) => ({ name, size: 0 }));
		}
		let usable = models.some((m) => sameModel(m.name, s.model));
		if (!usable) {
			const best = bestInstalled(models, this.machine().tier);
			if (best) s.model = best.name;
			usable = best !== null;
		}
		const embed = models.some((m) => sameModel(m.name, s.embeddingModel)) ? null : models.find(isEmbedding);
		if (embed) s.embeddingModel = embed.name;
		await this.saveSettings();
		log.info(`Now using ${server.name} at ${server.url} with ${usable ? s.model : "no model yet"}`);
		new Notice(usable ? t("notice.server.used", { name: server.name, model: s.model }) : t("notice.server.usedNoModel", { name: server.name }), 8000);
		void this.refreshVision();
		this.modelsChanged();
		if (embed && this.usesIndex) await this.beginIndex();
	}

	/** Questions for the empty chat, made from this vault's own names (see `starters`). Empty while Obsidian is still reading the vault. */
	starterQuestions(): Starter[] {
		const notes = this.vault.listNotes();
		const known = new Set(notes.map((n) => n.path));
		const linkedFrom = new Map<string, number>();
		const { resolvedLinks } = this.app.metadataCache;
		for (const from of Object.keys(resolvedLinks)) {
			// A link in an excluded folder does not count: what is in there is not to show anywhere.
			if (!known.has(from)) continue;
			for (const to of Object.keys(resolvedLinks[from])) if (to !== from && known.has(to)) linkedFrom.set(to, (linkedFrom.get(to) ?? 0) + 1);
		}
		const isDaily = dailyNoteTest(this.dailyFolder);
		const conventions = this.settings.conventionsNote.trim() ? this.vault.resolve(this.settings.conventionsNote) : null;
		const skip = (p: string) => isDaily(p) || p === conventions || p.startsWith(`${SAMPLE_FOLDER}/`);
		const openTasks = notes.some((n) => !n.path.startsWith(`${SAMPLE_FOLDER}/`) && (this.app.metadataCache.getCache(n.path)?.listItems?.some((i) => i.task === " ") ?? false));
		return starters({ notes, linkedFrom, openTasks, skip });
	}

	/**
	 * "Set up for a slow machine", pressed in the speed test's result or in the setup checklist: a
	 * smaller context window, a short vault outline and three passages from the first search, each
	 * only where the setting is larger. Returns what this press changed, one line each (old value →
	 * new value); the old values are saved with the settings. Never called by the plugin itself.
	 */
	async setUpForSlowMachine(): Promise<string[]> {
		const changed = applySlowBundle(this.settings);
		if (changed.length > 0) await this.saveSettings();
		const lines = appliedLines(changed, this.settings);
		log.info(lines.join(" "));
		return lines;
	}

	/** "Put it back": every setting still at what the set-up made it gets its old value; one changed by hand since is left alone. */
	async putBackSlowMachine(): Promise<string[]> {
		const had = this.settings.slowMachine.length > 0;
		const result = putBackSlowBundle(this.settings);
		if (had) await this.saveSettings();
		const lines = putBackLines(result);
		log.info(lines.join(" "));
		return lines;
	}

	/**
	 * Creates the sample notes (once) and opens the chat with three questions to try. The notes are
	 * the user's own request, so they are written without a diff, and recorded in the change history.
	 */
	async trySample(): Promise<void> {
		const created = await this.createStarterNotes(sampleNotes(SAMPLE_FOLDER), "Sample note");
		new Notice(created ? t("notice.sampleCreated", { n: created, folder: SAMPLE_FOLDER }) : t("notice.sampleExists", { folder: SAMPLE_FOLDER }));
		log.info(`Sample notes: ${created} created`);
		const view = await this.activateView();
		view?.showSampleQuestions();
	}

	/** Writes the notes that are not there yet, for a button that says so; each is in the change history. Returns how many. */
	private async createStarterNotes(notes: { path: string; content: string }[], what: string): Promise<number> {
		let created = 0;
		const turn = this.undo.nextTurn("plugin");
		for (const n of notes) {
			if (this.vault.exists(n.path)) continue;
			const folder = n.path.slice(0, n.path.lastIndexOf("/"));
			if (!this.app.vault.getFolderByPath(folder)) await this.app.vault.createFolder(folder);
			await this.vault.create(n.path, n.content);
			this.undo.push({ tool: "create_note", path: n.path, before: "", after: n.content, time: Date.now(), turn, chat: "plugin", summary: `${what} ${n.path}` });
			this.index.enqueue(n.path);
			created++;
		}
		return created;
	}

	/** Called after each answered message: shows the one-question survey once, after the fifth answer. */
	async countAnswer(): Promise<boolean> {
		if (this.settings.survey !== "ask") return false;
		this.settings.answeredTurns++;
		// Marked as asked when it is shown (and before the save, so two chats finishing together show one card):
		// an ignored card is not followed by another after every later answer.
		const ask = this.settings.answeredTurns >= 5;
		if (ask) this.settings.survey = "done";
		await this.saveSettings();
		return ask;
	}

	/** The survey was answered or dismissed: never asked again. `answer` opens a prefilled issue. */
	async finishSurvey(answer: string | null): Promise<void> {
		this.settings.survey = "done";
		await this.saveSettings();
		if (answer) window.open(surveyUrl(answer, this.manifest.version));
	}

	/** Lecture Companion's API (version 1), or null when it is not installed or enabled. */
	lectureCompanion(): LectureCompanionApi | null {
		return lectureCompanionApi(this.app);
	}

	/**
	 * Lecture Companion's lectures as the agent's tools and the quiz get them: without the lectures
	 * whose notes are in an excluded folder (see `allowedLectures`). Null when it is not installed.
	 */
	lecturesForAgent(): LectureSource | null {
		const lc = this.lectureCompanion();
		return lc ? allowedLectures(lc, (path) => commandAllowedOn(normalizePath(path), this.settings.excludedFolders)) : null;
	}

	/** Tools that depend on other plugins and models: Lecture Companion's lectures, the vision model. */
	extraTools() {
		return [...(this.lectureCompanion() ? LECTURE_TOOLS : []), ...(this.visionAvailable ? [readImage] : [])];
	}

	/** Re-checks whether a vision model is available (after settings change and on load). */
	async refreshVision(): Promise<void> {
		this.vision.reset();
		this.visionAvailable = (await this.vision.model()) !== null;
	}

	/** Copies Lecture Companion's Ollama URL and model into these settings. */
	async useLectureCompanionOllama(): Promise<boolean> {
		const lc = this.lectureCompanion();
		if (!lc) return false;
		const { url, model } = lc.ollama();
		if (url) this.settings.ollamaUrl = url;
		if (model) this.settings.model = model;
		await this.saveSettings();
		return true;
	}

	/** The public API's openChatAbout: the chat with the note attached and a prompt to ask about it. */
	async openChatAbout(path: string): Promise<void> {
		const resolved = this.vault.resolve(path);
		if (!resolved) {
			new Notice(`Local Vault Agent: no note ${path}.`);
			return;
		}
		const view = await this.activateView();
		// A question half typed in the message box stays, after the note's name.
		view?.prefill(`About [[${resolved.replace(/\.md$/i, "")}]]: `, true);
	}

	/**
	 * Whether a note is still what its diff showed. One that changed meanwhile (a sync, another window)
	 * is left as it is now and a notice says so: writing what was approved would take that change away.
	 */
	private async stillAsShown(path: string, before: string): Promise<boolean> {
		if (this.vault.exists(path) && (await this.vault.read(path)) === before) return true;
		new Notice(t("notice.changedMeanwhile", { note: path }), 8000);
		return false;
	}

	/**
	 * Shows the diff, writes on approval, records the change. Returns whether it was written. The user
	 * can leave parts of it out only when the request has `onParts`: who asks then knows that not all
	 * of it was written, and does not say so.
	 */
	async writeWithApproval(req: ApprovalRequest, chat = "plugin", turn = this.undo.nextTurn(chat)): Promise<boolean> {
		const unattended = this.settings.autoApproveEdits;
		const answer: { taken?: TakenParts } = {};
		if (!unattended || !mayPassUnseen(req)) {
			const onParts = req.onParts && ((taken: TakenParts) => req.onParts?.((answer.taken = taken)));
			const modal = new ApprovalModal(this.app, { ...req, onParts, ...(unattended ? { caution: RISKY_WRITE_CAUTION } : {}) });
			modal.open();
			if ((await modal.result) === "reject") return false;
		}
		const { taken } = answer;
		const after = taken ? taken.text : req.after;
		const summary = taken ? t("history.inPart", { summary: req.summary, taken: taken.count - taken.leftOut.length, count: taken.count }) : req.summary;
		const existed = this.vault.exists(req.path);
		// Deleted or moved while the diff was open: written now, it would be there a second time, or again.
		if (!existed && req.tool !== "create_note") {
			new Notice(t("notice.changedMeanwhile", { note: req.path }), 8000);
			return false;
		}
		if (existed) {
			if (!(await this.stillAsShown(req.path, req.before))) return false;
			await this.vault.modify(req.path, after);
		} else {
			const folder = req.path.includes("/") ? req.path.slice(0, req.path.lastIndexOf("/")) : "";
			if (folder && !this.app.vault.getFolderByPath(folder)) await this.app.vault.createFolder(folder);
			await this.vault.create(req.path, after);
		}
		this.undo.push({ tool: existed ? req.tool : "create_note", path: req.path, before: existed ? req.before : "", after, time: Date.now(), turn, chat, summary });
		return true;
	}

	/** Writes an answer of the chat into a new note, where Obsidian puts new notes, after its diff was approved; then opens it. */
	async saveAnswer(question: string, answer: string, chat: string, turn: number): Promise<void> {
		// "Look further in my notes: …" is the button's wording, not the question's.
		const asked = folderLinksAsText(question.replace(t("view.quick.furtherAsk", { question: "" }), ""));
		const name = answerNoteName(asked, new Date().toLocaleDateString("sv"));
		const folder = this.app.fileManager.getNewFileParent(this.app.workspace.getActiveFile()?.path ?? "", `${name}.md`).path;
		const path = freePath(folder, name, (p) => this.vault.exists(p));
		try {
			if (!(await this.writeWithApproval({ tool: "create_note", path, before: "", after: answerNoteText(asked, answer), summary: t("saveNote.summary", { path }) }, chat, turn))) return;
		} catch (err) {
			new Notice(t("saveNote.failed", { error: err instanceof Error ? err.message : String(err) }), 8000);
			return;
		}
		await this.app.workspace.openLinkText(path, "", "tab");
	}

	showHistory(): void {
		new HistoryModal(
			this.app,
			() => this.undo.list(),
			(c) => this.revert(c),
			(path) => void this.app.workspace.openLinkText(path, "", false),
			(l) => this.undo.onChange(l),
		).open();
	}

	/** "Quiz me": asks for the topic and starts the quiz in the chat. */
	async startQuiz(view?: AgentView | null): Promise<void> {
		const lc = this.lecturesForAgent();
		const modal = new QuizModal(this.app, lc?.courses() ?? [], this.settings.quizQuestions);
		modal.open();
		const opts = await modal.result;
		if (!opts) return;
		const target = view ?? (await this.activateView());
		const text = `Quiz me${opts.topic ? ` on ${opts.topic}` : ""}${opts.since ? ` since ${opts.since}` : ""}`;
		await target?.startQuiz(text, opts.count);
	}

	/** "Suggest concept links for this note": concept notes it mentions or is close to, as one diff. */
	async suggestConceptLinks(): Promise<void> {
		const file = this.activeNote();
		if (!file) {
			new Notice("Open a note first.");
			return;
		}
		if (this.stopsOnExcluded(file.path)) return;
		const content = await this.app.vault.read(file);
		const folders = this.settings.conceptFolders;
		const concepts = this.vault
			.listNotes()
			.map((n) => ({ n, meta: this.vault.getMetadata(n.path) }))
			.filter(({ n, meta }) => isConceptNote(n, folders, meta))
			.map(({ n, meta }) => ({ note: n, names: conceptNames(n, meta.frontmatter.aliases) }));
		// (The open note among them: its own name must not be taken for a mention of a shorter one.)
		const others = concepts.filter((c) => c.note.path !== file.path).length;
		if (others === 0) {
			new Notice(`No concept notes found. Put them in ${folders.join(" or ") || "a concept folder"} (Settings → Concept folders), or tag them #concept.`, 10000);
			return;
		}
		let related: { path: string; score: number }[] = [];
		if (this.settings.semanticSearch && this.index.ready) {
			const vectors = this.index.noteVectors();
			const mine = vectors.get(file.path);
			if (mine) {
				const conceptPaths = new Set(concepts.map((c) => c.note.path));
				related = Array.from(vectors)
					.filter(([p]) => conceptPaths.has(p))
					.map(([p, v]) => ({ path: p, score: cosine(mine, v) }))
					.filter((r) => r.score >= 0.6);
			}
		}
		const suggestions = suggestConcepts({ path: file.path, content }, concepts, related);
		if (suggestions.length === 0) {
			new Notice(`${file.basename} mentions none of your ${others} concept notes that it does not already link.`, 8000);
			return;
		}
		const modal = new ConceptModal(this.app, file.path, suggestions);
		modal.open();
		const picked = await modal.result;
		if (!picked) return;
		const current = await this.app.vault.read(file);
		const after = applyConceptLinks(current, picked.chosen, picked.property);
		if (after === current) {
			new Notice("Nothing to change.");
			return;
		}
		const n = picked.chosen.length;
		let inPart = false;
		const ok = await this.writeWithApproval({ tool: "edit_note", path: file.path, before: current, after, summary: `Link ${n} concept${n === 1 ? "" : "s"} in ${file.basename}`, onParts: () => (inPart = true) });
		if (ok) new Notice(inPart ? t("notice.concepts.inPart") : `Linked ${n} concept${n === 1 ? "" : "s"}.`);
	}

	/** Runs due scheduled jobs (at most one at a time) and reminds a present user of waiting changes. */
	private async tick(): Promise<void> {
		// A phone that got the settings by a sync leaves the jobs to the computer they were set on, as it does the index.
		const mayRun = !(this.indexNotHere && Platform.isMobile);
		// A job that comes due while a chat turn or a quiz step runs waits for the next check (a minute later).
		if (mayRun && !this.jobRunning && !this.jobWaiting && !this.busy.busy) {
			const due = dueJobs(new Date(), this.settings, this.settings.jobRuns, this.jobRetries);
			for (const job of due) {
				// Nor while Lecture Companion records or runs something the user asked for (10 minutes at most).
				if (!(await this.jobsMayBegin())) return;
				// Run by hand in the meantime: not due any more.
				if (!dueJobs(new Date(), this.settings, this.settings.jobRuns, this.jobRetries).includes(job)) continue;
				await this.runJob(job, false);
			}
		}
		this.notifyPending();
	}

	/**
	 * Waits while Lecture Companion records or runs a request the user started, at most 10 minutes;
	 * at once when it is not installed or too old to say. False when the plugin was unloaded meanwhile.
	 */
	private async jobsMayBegin(): Promise<boolean> {
		this.jobWaiting = true;
		try {
			const end = await waitForLectureCompanion(() => this.lectureCompanion(), {
				timers: { setTimeout: (fn, ms) => window.setTimeout(fn, ms), clearTimeout: (id) => window.clearTimeout(id as number) },
				signal: this.unloadAbort.signal,
			});
			return end !== "cancelled" && !this.unloaded;
		} finally {
			this.jobWaiting = false;
		}
	}

	/**
	 * Runs one scheduled job against an overlay of the vault: whatever it would write is queued for
	 * review, nothing is written. `manual` when the user ran it from the command palette.
	 */
	async runJob(job: JobId, manual: boolean): Promise<void> {
		if (this.jobRunning) {
			if (manual) new Notice("A scheduled job is already running.");
			return;
		}
		// The rule of every command: aimed at an excluded folder the job does nothing (no model call,
		// the folder is not named to the model) and says so. Nothing was tried, so nothing failed: a
		// scheduled run counts as this time's run and is not retried through the night; a run by hand
		// leaves the schedule as it was.
		// Asked here of the folder as the plugin last read it, before anything is announced, and again
		// inside the job, which reads the Daily Notes plugin's folder afresh (`runDailyJob`).
		if (job === "daily" && this.dailyFolderExcluded(this.dailyFolder)) {
			// That folder may be an old one: the plugin reads the Daily Notes plugin's folder at start-up,
			// with a chat message and inside the job, and this return keeps the job from reading it. A
			// user who answered the notice by pointing Daily Notes at another folder was told "excluded"
			// again every night until the next chat message or restart. So it is read afresh before the
			// job is given up; when it is no longer excluded the job starts as usual.
			await this.loadDailyNoteSettings();
			if (this.dailyFolderExcluded(this.dailyFolder)) return this.skipExcludedDaily(manual);
			return this.runJob(job, manual);
		}
		// The model does one thing at a time: never a job on top of a chat turn, nor the other way round.
		const lease = this.busy.acquire("job", JOB_NAMES[job]);
		if (!lease) {
			if (manual) new Notice(t("notice.wait"));
			return;
		}
		this.jobRunning = true;
		if (manual) new Notice(`${JOB_NAMES[job]}: running in the background; the changes will wait for your review.`);
		let outcome: JobOutcome = "failed";
		let error = "";
		try {
			const changes = job === "daily" ? await this.runDailyJob(lease.signal) : await this.runDigestJob(lease.signal);
			// A run that was stopped is half a run: nothing of it is queued.
			if (lease.stopped) outcome = "stopped";
			else if (changes === null) outcome = "skipped";
			else {
				outcome = "done";
				const added = this.pending.add(job, changes);
				if (added.length) {
					this.pendingNotified = 0;
					this.notifyPending(manual);
				} else if (manual) new Notice(`${JOB_NAMES[job]}: nothing to change.`);
			}
		} catch (err) {
			if (lease.stopped) outcome = "stopped";
			else error = (err as Error).message ?? String(err);
		} finally {
			lease.release();
			this.jobRunning = false;
		}
		if (outcome === "skipped") return this.skipExcludedDaily(manual);
		await this.settleJob(job, manual, outcome, error);
	}

	/**
	 * The nightly job found the daily notes folder excluded and did nothing. Run by hand: a notice,
	 * and the schedule is left as it was. Scheduled: a notice that stays until it is clicked (such
	 * runs happen when nobody is looking), and the run is recorded, so it is not due again at the
	 * next check a minute later nor retried like a failure.
	 */
	private async skipExcludedDaily(manual: boolean): Promise<void> {
		if (manual) {
			new Notice(t("notice.excludedDaily"), 8000);
			return;
		}
		// The notice stays until clicked and the job is due again every night: with Obsidian left open
		// for a week there were seven of the same on the screen. The one from the night before goes
		// when the next is shown.
		this.excludedDailyNotice?.hide();
		this.excludedDailyNotice = new Notice(t("job.excludedDaily", { job: JOB_NAMES.daily }), 0);
		await this.settleJob("daily", false, "skipped", "");
	}

	/** The notice of the last scheduled run that was skipped because the daily notes folder is excluded (see `skipExcludedDaily`). */
	private excludedDailyNotice: Notice | null = null;

	/** Stops the scheduled job that is running, if one is. Returns whether there was one. */
	stopJob(): boolean {
		return this.busy.stop("job");
	}

	/** A notice naming the running job with a Stop button (the status-bar badge was clicked). */
	private offerStopJob(): void {
		const holder = this.busy.holder;
		if (holder?.owner !== "job") return;
		const frag = createFragment();
		frag.createSpan({ text: `${t(holder.stopped ? "job.stopping" : "job.running", { job: holder.label })} ` });
		if (!holder.stopped) {
			const btn = frag.createEl("button", { text: t("job.stop") });
			btn.addEventListener("click", () => {
				btn.disabled = true;
				this.stopJob();
			});
		}
		new Notice(frag, 10000);
	}

	/**
	 * After a run: records it as the job's last run, or leaves it due and sets when to try again.
	 * The run is recorded here, when it is over, never when it starts, so a failed run is retried
	 * (after 5, 15 and 60 minutes) instead of being skipped until the next scheduled time.
	 */
	private async settleJob(job: JobId, manual: boolean, outcome: JobOutcome, error: string): Promise<void> {
		// Stopped because the plugin is being unloaded: nothing to tell, nothing to record.
		if (this.unloaded) return;
		const name = JOB_NAMES[job];
		if (outcome === "stopped") new Notice(t("job.stopped", { job: name }), 8000);
		if (outcome === "failed") log.error(`${name} failed: ${error}`);
		if (manual && outcome === "failed") {
			// Run by hand: the user sees the error and decides; the schedule is left as it was.
			this.notifyError(t("job.failed", { job: name, error }));
			return;
		}
		const earlier = manual ? undefined : this.jobRetries[job];
		const plan = afterRun(outcome, Date.now(), earlier);
		if (plan.retry) this.jobRetries[job] = plan.retry;
		else delete this.jobRetries[job];
		if (plan.record) {
			this.settings.jobRuns[job] = Date.now();
			await this.saveSettings();
		}
		if (outcome !== "failed") return;
		// One notice for the first failure and one when it is given up; the retries in between only go to the log.
		if (plan.gaveUp) this.notifyError(t("job.failedGaveUp", { job: name, error, n: (earlier?.failures ?? 0) + 1 }));
		else if (plan.retry?.failures === 1) this.notifyError(t("job.failedRetry", { job: name, error, minutes: Math.round((plan.retry.retryAt - Date.now()) / 60_000) }));
	}

	/** The nightly job's changes, or null when the daily notes folder is excluded: then nothing was sent to the model. */
	private async runDailyJob(signal?: AbortSignal) {
		await this.loadDailyNoteSettings();
		// The Daily Notes plugin's folder may have changed since `runJob` looked.
		if (this.dailyFolderExcluded(this.dailyFolder)) return null;
		const since = localDate(new Date(Date.now() - 2 * 86_400_000));
		const overlay = new OverlayVault(this.vault, dailyNotesBefore(this.dailyFolder, since));
		const isDaily = dailyNotes(this.dailyFolder, this.settings.dailyTopicsFolder);
		const waiting = this.pending.list().filter((p) => p.job === "daily" && commandAllowedOn(p.path, this.settings.excludedFolders));
		await overlay.startFrom(waiting, isDaily);
		const agent = new Agent({
			client: this.client,
			vault: overlay,
			tools: ALL_TOOLS.filter((t) => t.name !== "move_note" && t.name !== "delete_file"),
			search: (q, limit) => this.hybridSearch(q, limit),
			approve: async () => "approve",
			getConfig: () => ({ ...this.agentConfig(), autoApprove: true, autoContinue: true, citations: "off" }),
			configDir: this.app.vault.configDir,
			readConventions: async () => {
				const path = this.vault.resolve(this.settings.conventionsNote);
				return path ? this.vault.read(path) : null;
			},
		});
		const s = this.settings;
		const prompt = processDailyNotesPrompt({ folder: this.dailyFolder, heading: s.dailyInboxHeading, destination: s.dailyTopicsFolder, move: s.dailyMoveItems, since });
		await agent.run({ id: "scheduled", messages: [], approveAll: true }, prompt, {}, signal);
		if (signal?.aborted) return [];
		const kept = await overlay.proposals(isDaily, (id) => this.pending.fate(id));
		// A new change to a topic note takes the place of the waiting one. When the run could not see that one, its items are not in the new one.
		for (const path of overlay.unfit) if (kept.some((c) => c.path === path)) this.pending.dropMovesTo(path, isDaily);
		return ensureSources(kept, isDaily);
	}

	private async runDigestJob(signal?: AbortSignal) {
		const now = new Date();
		const weekOf = localDate(now);
		const path = digestPath(this.settings.digestFolder, weekOf);
		const notes = recentNotes(this.vault.listNotes(), now, 7).filter((n) => !n.path.startsWith(this.settings.digestFolder.replace(/\/+$/, "") + "/"));
		if (notes.length === 0) return [];
		const texts: { path: string; text: string }[] = [];
		// The window the server really has (an OpenAI-compatible one is asked once), not only the setting.
		const serverCtx = await this.client.loadedContext(this.settings.model);
		const numCtx = effectiveContext(this.settings.numCtx, serverCtx);
		let budget = sourceBudget(serverCtx);
		for (const n of notes.slice(0, 40)) {
			if (budget <= 500) break;
			let text: string;
			try {
				text = (await this.vault.read(n.path)).slice(0, Math.min(4000, budget));
			} catch (err) {
				// Deleted by a sync since the list was made: one note less, not a week without its digest.
				if (this.vault.exists(n.path)) throw err;
				continue;
			}
			budget -= text.length;
			texts.push({ path: n.path, text });
		}
		if (texts.length === 0) return [];
		const res = await this.client.chat({
			model: this.settings.model,
			messages: [{ role: "user", content: digestPrompt(weekOf, texts) }],
			think: false,
			options: { num_ctx: numCtx, temperature: 0.4 },
			keep_alive: this.settings.keepAlive,
			signal,
		});
		const content = renderDigest(weekOf, res.message.content, notes);
		if (this.vault.exists(path)) return [{ path, tool: "edit_note" as const, before: await this.vault.read(path), after: content }];
		return [{ path, tool: "create_note" as const, before: "", after: content }];
	}

	/** A notice (once per batch, when the user is at the keyboard) and the status-bar badge for waiting changes. */
	private notifyPending(force = false): void {
		this.updateStatusBar();
		const n = this.pending.size;
		if (n === 0) return;
		const present = Date.now() - this.lastActivity < 2 * 60_000;
		if (!force && (!present || this.pendingNotified === n)) return;
		this.pendingNotified = n;
		const frag = createFragment();
		frag.createSpan({ text: `Local Vault Agent: ${n} change${n === 1 ? "" : "s"} from scheduled jobs wait for your review. ` });
		const btn = frag.createEl("button", { text: "Review now" });
		btn.addEventListener("click", () => void this.reviewPending());
		new Notice(frag, 15000);
	}

	private updateStatusBar(): void {
		if (!this.statusBar) return;
		const n = this.pending.size;
		const holder = this.busy.holder;
		const running = holder?.owner === "job" ? holder.label : null;
		this.statusBar.setText(running ? `🤖 ${t("job.statusBar")}` : n ? `🤖 ${n} to review` : "");
		this.statusBar.toggle(running !== null || n > 0);
		this.statusBar.setAttribute("aria-label", running ? t("job.statusBar.label", { job: running }) : n ? `${n} change${n === 1 ? "" : "s"} from scheduled jobs: click to review` : "");
	}

	/** Walks the queued changes as diffs: approve writes, reject drops, a change that no longer fits is dropped with a notice. */
	async reviewPending(): Promise<void> {
		if (this.pending.size === 0) {
			new Notice("No scheduled changes waiting.");
			return;
		}
		let approveAll = false;
		let applied = 0;
		const isDaily = dailyNotes(this.dailyFolder, this.settings.dailyTopicsFolder);
		/** One number for all of this review: taken back together, a daily note gets its items back with the topic note that loses them. */
		const turn = Date.now();
		const stays = (path: string, to: string) => new Notice(`${path} stays as it is: what was to move to ${to} did not get there.`, 8000);
		/** Whether a change is one that items of daily notes can have moved to: not a digest, and no daily note itself. */
		const takesItems = (item: PendingChange) => item.job === "daily" && !isDaily(item.path);
		/** Takes a change out of the queue for good, and with it those of the daily notes whose items it held. */
		const drop = (item: PendingChange) => {
			this.pending.remove(item.id);
			if (takesItems(item)) for (const d of this.pending.dropMovesTo(item.path, isDaily)) stays(d.path, item.path);
		};
		/** Notes whose change waits on after this review; the daily notes that belong to them wait too. */
		const later: string[] = [];
		const waitsOn = (item: PendingChange) => {
			if (takesItems(item)) later.push(item.path);
		};
		for (const d of await movedNowhere(this.pending.list(), this.vault, isDaily)) {
			this.pending.remove(d.id);
			stays(d.path, "another note");
		}
		for (const item of reviewOrder(this.pending.list(), isDaily)) {
			// A job that ended while a diff was open can have put a newer change in its place.
			const waits = () => this.pending.fate(item.id) === "waiting";
			if (!waits()) {
				waitsOn(item);
				continue;
			}
			const to = item.job === "daily" && isDaily(item.path) ? later.find((path) => movesTo(item, path)) : undefined;
			if (to) {
				stays(item.path, to);
				continue;
			}
			const plan = await planPending(item, this.vault);
			if (!plan.ok) {
				new Notice(`Skipped: ${plan.reason}`, 8000);
				if (plan.there) this.pending.remove(item.id, true);
				else drop(item);
				continue;
			}
			if (!approveAll || !mayPassUnseen({ tool: item.tool, before: plan.before, after: plan.after })) {
				const modal = new ApprovalModal(this.app, { tool: item.tool, path: item.path, before: plan.before, after: plan.after, summary: `${item.summary} (${new Date(item.time).toLocaleString()})`, ...(approveAll ? { caution: RISKY_WRITE_CAUTION } : {}) }, "batch");
				modal.open();
				const decision = await modal.result;
				if (decision === "reject") {
					drop(item);
					continue;
				}
				if (decision === "approve-all") approveAll = true;
				if (!waits()) {
					new Notice(`${item.path}: a job that has just ended adds to this change, so nothing was written yet. Review it again.`, 8000);
					waitsOn(item);
					continue;
				}
			}
			// It stays in the list: the next review works it out again from the note as it is then.
			if (item.tool === "edit_note" && !(await this.stillAsShown(item.path, plan.before))) {
				waitsOn(item);
				continue;
			}
			try {
				if (item.tool === "create_note") {
					const folder = item.path.includes("/") ? item.path.slice(0, item.path.lastIndexOf("/")) : "";
					if (folder && !this.app.vault.getFolderByPath(folder)) await this.app.vault.createFolder(folder);
					await this.vault.create(item.path, plan.after);
				} else await this.vault.modify(item.path, plan.after);
				this.undo.push({ tool: item.tool, path: item.path, before: plan.before, after: plan.after, time: Date.now(), turn, chat: "scheduled", summary: item.summary });
				applied++;
			} catch (err) {
				// Approved but not written (the file is locked, the disk is full): it keeps waiting, or the work would be lost.
				new Notice(`Could not write ${item.path}: ${(err as Error).message}`, 8000);
				waitsOn(item);
				continue;
			}
			this.pending.remove(item.id, true);
		}
		if (applied) new Notice(`Applied ${applied} scheduled change${applied === 1 ? "" : "s"}.`);
	}

	/** One page of a PDF as a PNG, for the vision model (scanned pages have no text layer). */
	private async renderPdfPage(path: string, pageNumber: number): Promise<ArrayBuffer> {
		// As in readAttachmentText: the tool's paths are already the vault's, and the rule is asked again here.
		if (!commandAllowedOn(normalizePath(path), this.settings.excludedFolders)) throw new Error(excludedMessage(path));
		const file = vaultFile(this.app, path);
		if (!file) throw new Error(`File not found: ${path}`);
		const pdfjs = (await loadPdfJs()) as {
			getDocument(src: { data: ArrayBuffer }): {
				promise: Promise<{
					numPages: number;
					getPage(n: number): Promise<{
						getViewport(o: { scale: number }): { width: number; height: number };
						render(o: { canvasContext: CanvasRenderingContext2D; viewport: unknown }): { promise: Promise<void> };
					}>;
				}>;
			};
		};
		const doc = await pdfjs.getDocument({ data: await this.app.vault.readBinary(file) }).promise;
		if (pageNumber > doc.numPages) throw new Error(`${path} has ${doc.numPages} pages.`);
		const page = await doc.getPage(pageNumber);
		const viewport = page.getViewport({ scale: 2 });
		const canvas = createEl("canvas");
		canvas.width = Math.ceil(viewport.width);
		canvas.height = Math.ceil(viewport.height);
		const ctx = canvas.getContext("2d");
		if (!ctx) throw new Error("Cannot render the PDF page here.");
		await page.render({ canvasContext: ctx, viewport }).promise;
		const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, "image/png"));
		if (!blob) throw new Error("Cannot render the PDF page here.");
		return blob.arrayBuffer();
	}

	/** Subscribe to gist generation status. Returns an unsubscribe function. */
	onGistStatus(listener: (s: GistStatus) => void): () => void {
		this.gistListeners.add(listener);
		return () => this.gistListeners.delete(listener);
	}

	/** Subscribe to index status changes. Returns an unsubscribe function. */
	onIndexStatus(listener: (s: IndexStatus) => void): () => void {
		this.statusListeners.add(listener);
		return () => this.statusListeners.delete(listener);
	}

	/**
	 * The context size to work within: the setting, or the window an OpenAI-compatible server said
	 * it has the chat model loaded with when that is smaller. Read from what the client last
	 * learned (it asks once per server and model, and again when the model is warmed), so this
	 * sends nothing.
	 */
	numCtx(): number {
		return effectiveContext(this.settings.numCtx, this.client.knownContext(this.settings.model));
	}

	private async readConventions(): Promise<string | null> {
		const path = this.vault.resolve(this.settings.conventionsNote);
		return path ? this.vault.read(path) : null;
	}

	agentConfig(): AgentConfig {
		const s = this.settings;
		return {
			model: s.model,
			numCtx: effectiveContext(s.numCtx, this.client.knownContext(s.model)),
			temperature: s.temperature,
			sampling: SAMPLING,
			think: s.thinking === "auto" ? undefined : s.thinking === "on",
			keepAlive: s.keepAlive,
			maxIterations: s.maxIterations,
			maxToolResultChars: s.maxToolResultChars,
			// Read at every write, not once per message: "Turn off" in the chat takes effect for the very next change of a running turn.
			get autoApprove() {
				return s.autoApproveEdits;
			},
			autoContinue: s.autoContinue,
			preSearch: s.preSearch,
			preSearchPassages: s.preSearchPassages,
			quickAnswers: s.quickAnswers,
			outlineSize: s.outlineSize,
			extraSystemPrompt: s.extraSystemPrompt,
			citations: s.citations,
			answerLanguage: s.answerLanguage,
		};
	}

	/** The conventions note as the vault itself suggests it (see describe-vault.ts). */
	draftConventions(path: string): string {
		return describeVault(this.vault, { excluded: this.settings.excludedFolders.filter((f, i, all) => all.findIndex((x) => x.toLowerCase() === f.toLowerCase()) === i), today: localDate(new Date()), conventionsPath: path });
	}

	/** Creates the conventions note from the vault, or rewrites its counted part; shown as a diff first. */
	async updateConventions(): Promise<void> {
		const name = this.settings.conventionsNote.trim() || DEFAULT_SETTINGS.conventionsNote;
		const path = this.vault.resolve(name) ?? normalizePath(/\.md$/i.test(name) ? name : `${name}.md`);
		const before = this.vault.exists(path) ? await this.vault.read(path) : null;
		const after = refreshDescription(before, this.draftConventions(path));
		if (before !== null && after === before) {
			new Notice(t("notice.conventions.same"));
			return;
		}
		const ok = await this.writeWithApproval({ tool: before === null ? "create_note" : "edit_note", path, before: before ?? "", after, summary: before === null ? `Create ${path} from this vault` : `Update the vault description in ${path}`, ...(before === null ? {} : { onParts: () => undefined }) });
		if (ok) await this.app.workspace.openLinkText(path, "", true);
	}

	private lastWarm = 0;

	/**
	 * Called when the user focuses the chat box. At most once per `WARM_EVERY_MS`, never while a
	 * turn or a scheduled job runs, and quietly: if Ollama is not there, the first message says so.
	 */
	warmModel(): void {
		if (this.agentBusy || this.jobRunning) return;
		const now = Date.now();
		if (now - this.lastWarm < WARM_EVERY_MS) return;
		this.lastWarm = now;
		if (!this.settings.warmUp) {
			// Not reading the prompt ahead, but still asking an OpenAI-compatible server how large a window
			// it has the model loaded with now (one small request; nothing is sent to Ollama).
			void this.client.loadedContext(this.settings.model, true);
			return;
		}
		// The warm-up asks the server for its window itself, before it writes the prompt.
		void this.agent.warm().catch(() => {
			// Not reachable, or the model is missing: try again at the next focus.
			this.lastWarm = 0;
		});
	}

	/**
	 * The passages of the notes that match a query, found by the plugin itself: no chat model is
	 * loaded or asked. With the embedding index holding the vault they are ranked by meaning and
	 * words together, which asks the embedding model for one vector. Without it (no embedding model,
	 * semantic search off, a server that does not answer), while it is still being built or rebuilt
	 * (it then holds a part of the vault, and a search of that part would miss the rest without
	 * saying so), and when `wordsOnly` says the embedding model must not be asked either, they are
	 * ranked by their words alone, over the whole vault; `kind` says which it was. The few notes an
	 * index that holds the vault still lacks are among them then like any other, and beside those ranked
	 * by meaning when their words speak for them (see `SemanticIndex.vouchedFor`). Notes in excluded
	 * folders are never searched: both ways ask the test the index asks. `paths` narrows the search
	 * to those notes or folders.
	 *
	 * `closeOnly` is for a search whose passages are shown as the answer (`/find`, another plugin):
	 * a search by meaning returns its nearest passages however far they are, so passages that are no
	 * close match (`weakMatch`) are not returned; the words decide then, and nothing is found when
	 * no note has them. The agent's own search leaves it off: the model is given the passages with
	 * the remark that none is close.
	 */
	async findPassages(query: string, opts: { limit?: number; paths?: string[]; wordsOnly?: boolean; closeOnly?: boolean } = {}): Promise<FoundPassages> {
		const q = query.trim();
		if (!q) return { passages: [], kind: "words" };
		const limit = findLimit(opts.limit);
		const only = pathFilter(opts.paths);
		const within = only ? { only } : {};
		const whole = this.index.whole;
		// Once the embedding index holds the vault, what was read for the words alone is let go.
		if (whole && this.words.size > 0) this.words.clear();
		if (whole && !opts.wordsOnly) {
			try {
				const passages = await this.index.searchPassages(q, limit, 3, undefined, within);
				const far = opts.closeOnly === true && weakMatch(passages, weakMatchThreshold(this.settings.embeddingModel), q);
				if (passages.length && !far) return { passages, kind: foundKind(passages) };
			} catch {
				// The embedding model is not answering: by words.
			}
		}
		// The sections the embedding index already holds are searched where they are; a vault without
		// that index, or with one that does not hold it yet, is read once for its words and kept in
		// step from then on.
		const passages = whole ? await this.index.searchWords(q, limit, 3, within) : await this.words.search(q, limit, 3, within);
		return { passages, kind: "words" };
	}

	/**
	 * The public API's `searchPassages`: what `/find` finds, for another plugin. Never asks the chat
	 * model. While a chat turn or a scheduled job has it, the embedding model is not asked either
	 * (on a small machine that request would wait for the answer being written, or push the chat
	 * model out of memory), so the passages are then found by their words. `score` is between 0 and
	 * 1, higher is better, and the two kinds of search score differently: found by meaning and
	 * words it is the passage's similarity to the query by meaning alone (a cosine), while the
	 * order also counts the words, so the scores need not fall down the list; found by words, or in a
	 * note the index lacks, it is the share of the query's words the passage has.
	 */
	async searchPassagesForPlugins(query: string, opts?: { paths?: string[]; limit?: number }): Promise<{ path: string; heading: string; text: string; score: number }[]> {
		if (typeof query !== "string") return [];
		const found = await this.findPassages(query, { paths: opts?.paths, limit: findLimit(opts?.limit, FIND_LIMIT), wordsOnly: this.busy.busy, closeOnly: true });
		return found.passages.map((p) => ({ path: p.path, heading: p.heading, text: p.text, score: p.score }));
	}

	/** The notes that match a query best, in the whole vault or in these folders. */
	async hybridSearch(query: string, limit: number, folders?: string[]): Promise<SearchHit[]> {
		const only = folders ? inFolders(folders) : undefined;
		// With an index: the notes whose best passage matches best, by meaning and by words together
		// (on the retrieval benchmark the right note came first for 93% of questions; fusing the
		// ranks of an embedding search and a keyword scan, as before 0.9.0, managed 58%).
		// Only once the index holds the vault: while it is being built it holds a part, and the notes
		// of that part would be returned as if the rest had nothing (see `SemanticIndex.whole`).
		if (this.index.whole) {
			try {
				const hits = await this.index.searchNotes(query, limit, undefined, only ? { only } : {});
				if (hits.length) return hits;
			} catch {
				// The embedding model is not answering: fall through to the keyword scan.
			}
		}
		// Bodies come from the index's memory when the note is indexed and unchanged: at tens of
		// thousands of notes, reading every file from disk for each search is what made it slow.
		const all = this.vault.listNotes();
		const notes = only ? all.filter((n) => only(n.path)) : all;
		// (Below 2,000 notes the files are read as before, frontmatter included, which is what the accuracy benchmark measures.)
		// The index holds no frontmatter, so above that the properties come from Obsidian's metadata cache (also in memory).
		const textOf = (n: NoteInfo): string | undefined => {
			const body = this.index.textFor(n.path, n.mtime, n.size);
			if (body === undefined) return undefined; // not indexed, or changed since: read the file
			const head = frontmatterText(this.app.metadataCache.getCache(n.path)?.frontmatter);
			return head ? `${head}\n${body}` : body;
		};
		// No index (switched off, still building, or the embedding model is missing): a keyword scan.
		return keywordSearch(this.vault, query, limit, notes, notes.length > 2000 ? textOf : undefined);
	}

	async activateView(): Promise<AgentView | null> {
		// The user is opening the chat or running an agent command: now is when a missing server matters.
		// (Not on the very first open: the setup checklist opens then and shows the same, with the fixes.)
		if (this.settings.setupShown) void this.checkOllamaOnce();
		const { workspace } = this.app;
		let leaf: WorkspaceLeaf | null = workspace.getLeavesOfType(VIEW_TYPE)[0] ?? null;
		if (!leaf) {
			leaf = workspace.getRightLeaf(false);
			if (!leaf) return null;
			await leaf.setViewState({ type: VIEW_TYPE, active: true });
		}
		await workspace.revealLeaf(leaf);
		if (!(leaf.view instanceof AgentView)) return null;
		// A panel opened just now is still reading the saved chat: whatever the caller sends or shows
		// next must come after it, not race it (the saved conversation was lost, or drawn twice).
		await leaf.view.whenRestored();
		return leaf.view;
	}

	/** False when there is a settings file that another program holds: the settings are not known then. */
	async loadSettings(): Promise<boolean> {
		// null when there is no file yet, undefined when there is one that is not JSON or cannot be read.
		let data = (await this.loadData()) as Partial<LocalVaultAgentSettings> | null | undefined;
		if (data === undefined) {
			const again = await this.readSettingsAgain();
			if (again === "held") return false;
			data = again;
		}
		this.settings = migrateSettings(data ?? null);
		if (data === undefined) await this.keepUnreadableSettings();
		this.sayUnreadableFolders(data);
		return true;
	}

	private get settingsPath(): string {
		return `${this.manifest.dir ?? `${this.app.vault.configDir}/plugins/${this.manifest.id}`}/data.json`;
	}

	/**
	 * Obsidian says no more than "undefined" of a file it could not read, also when a sync or a virus scanner
	 * held it for a moment. Taken for no settings, no folder of the user's would be excluded, and the next
	 * save would write the defaults over all they had set. Undefined when it is really no JSON, "held" when it
	 * is there and still cannot be read.
	 */
	private async readSettingsAgain(): Promise<Partial<LocalVaultAgentSettings> | undefined | "held"> {
		const { adapter } = this.app.vault;
		let held = false;
		for (let i = 0; i < 5; i++) {
			if (i > 0) await new Promise((r) => window.setTimeout(r, 200));
			let text: string;
			try {
				text = await adapter.read(this.settingsPath);
			} catch {
				held = await adapter.exists(this.settingsPath).catch(() => true);
				continue;
			}
			held = false;
			try {
				const data: unknown = JSON.parse(text);
				if (data && typeof data === "object" && !Array.isArray(data)) return data;
			} catch {
				// half written: asked again
			}
		}
		return held ? "held" : undefined;
	}

	/** The settings file cannot be read, so the defaults count, and the next change would be written over it: a copy is kept, and the user is told, for the excluded folders are the first ones again. */
	private async keepUnreadableSettings(): Promise<void> {
		let copy: string;
		try {
			({ copy } = await copyAside(this.app.vault.adapter, this.settingsPath));
		} catch {
			return; // no file after all: nothing is lost
		}
		new Notice(t("notice.settingsUnreadable", { file: copy, folders: this.settings.excludedFolders.join(", ") }), 0);
	}

	private sayUnreadableFolders(data: Partial<LocalVaultAgentSettings> | null | undefined): void {
		if (data?.excludedFolders !== undefined && folderList(data.excludedFolders) === null) new Notice(t("notice.excludedUnreadable", { folders: this.settings.excludedFolders.join(", ") }), 0);
	}

	/**
	 * The settings file was replaced while Obsidian runs, by a sync with another computer: what it
	 * says counts from now on, above all the excluded folders. Without this the old settings went
	 * on here, and the next save wrote them over the new ones on every computer. Obsidian calls it.
	 */
	async onExternalSettingsChange(): Promise<void> {
		// (Still waiting for them: they are read when it starts.)
		if (!this.started) return;
		// Replaced once more while the last ones are being read: these are read after them.
		const last = this.saveAfterReading === null ? null : this.replaced;
		this.replaced = last ? last.then(() => this.takeReplacedSettings()) : this.takeReplacedSettings();
		await this.replaced;
	}

	private replaced: Promise<void> | null = null;

	private async takeReplacedSettings(): Promise<void> {
		const s = this.settings;
		const asked = { ...s };
		// Until they are read nothing is saved, for that would write the old settings over the new ones, here and everywhere.
		this.saveAfterReading = false;
		let data = (await this.loadData().catch(() => undefined)) as Partial<LocalVaultAgentSettings> | null | undefined;
		// Obsidian tells of the file once. When the sync still has hold of it, it is read as soon as it lets go.
		if (data === undefined) {
			let again = await this.readSettingsAgain();
			while (again === "held" && !this.unloaded) {
				await new Promise((r) => window.setTimeout(r, this.settingsRetryMs));
				again = await this.readSettingsAgain();
			}
			data = again === "held" ? undefined : again;
		}
		const save = this.saveAfterReading;
		this.saveAfterReading = null;
		if (this.unloaded) return;
		// Half written, or gone: the settings in use stay.
		if (!data || typeof data !== "object") {
			if (save) await this.saveSettings();
			return;
		}
		const before = { ...s };
		// Into the same object: the settings page and others hold on to it. What was changed here while the file was held counts.
		const mine = (Object.keys(before) as (keyof LocalVaultAgentSettings)[]).filter((k) => JSON.stringify(before[k]) !== JSON.stringify(asked[k]));
		Object.assign(s, migrateSettings(data), Object.fromEntries(mine.map((k) => [k, before[k]])));
		// When a job last ran is no choice, and the other computer may not have heard of the run here: it would be done again at once.
		const newer = (Object.keys(before.jobRuns) as JobId[]).filter((job) => (before.jobRuns[job] ?? 0) > (s.jobRuns[job] ?? 0));
		for (const job of newer) s.jobRuns = { ...s.jobRuns, [job]: before.jobRuns[job] };
		this.sayUnreadableFolders(data);
		log.info("The settings were changed outside Obsidian and read again");
		this.promptsMayHaveChanged();
		if (s.provider !== before.provider || s.ollamaUrl !== before.ollamaUrl || s.openaiUrl !== before.openaiUrl || s.model !== before.model || s.visionModel !== before.visionModel) {
			void this.refreshVision();
			this.modelsChanged();
		}
		const scope = s.excludedFolders.join("\n") !== before.excludedFolders.join("\n");
		if (scope) this.index.scopeChanged();
		if (!this.usesIndex || !before.semanticSearch) void this.indexSwitched();
		else if (this.index.outdated) void this.embeddingModelChanged();
		else if (scope) void this.index.syncAll();
		if (!s.gists) this.gists.cancel();
		else if (scope || !before.gists) void this.gists.syncAll();
		// Last: a write that fails must not keep the rest from being done. Runs of a job that are newer here belong into the file as well.
		if (save || mine.length) await this.saveData(s).catch((e) => log.error(`The settings could not be saved after a sync had replaced them: ${(e as Error).message}`));
	}

	/** Whether the notes are searched by meaning on this device: switched on, and the index is used here. */
	get usesIndex(): boolean {
		return this.settings.semanticSearch && !this.indexNotHere;
	}

	/** The choice for this device alone; it is not in the settings file, which a sync carries to the others. */
	get indexHere(): boolean {
		return !this.indexNotHere;
	}

	async setIndexHere(used: boolean): Promise<void> {
		this.indexNotHere = !used;
		keepIndexUsedHere(this.app, used);
		await this.indexSwitched();
	}

	/** Semantic search, or the index on this device, was switched on or off. What is saved is read first; then only what changed since is embedded, in the background. */
	async indexSwitched(): Promise<void> {
		if (!this.usesIndex) return this.index.cancel();
		await this.index.load();
		if (this.index.outdated) void this.embeddingModelChanged();
		else void this.index.syncAll();
	}

	/** One of the index's files. Another program (a sync, a virus scanner) may hold it for a moment, and must not cost the notes in it their place. */
	private async readPatiently(path: string): Promise<string> {
		for (let i = 1; ; i++) {
			try {
				return await this.app.vault.adapter.read(path);
			} catch (err) {
				if (i === 5) throw err;
				await new Promise((r) => window.setTimeout(r, 200));
			}
		}
	}

	/**
	 * Another embedding model was set: the vault is embedded again with it, once the server is known
	 * to have it. A misspelt name must not empty a good index; until there is a model that fits the
	 * index, searches go by words.
	 */
	async embeddingModelChanged(): Promise<void> {
		if (!this.usesIndex) return;
		if (!this.index.outdated) {
			// The name was changed and changed back while notes were read: that stopped at the first note that saw the other one.
			if (this.index.status().pending > 0) await this.index.syncAll();
			return;
		}
		const model = this.settings.embeddingModel;
		let models: ModelInfo[];
		try {
			models = await this.client.listModels();
		} catch {
			return; // no server: the next start, or "Update", does it
		}
		if (model !== this.settings.embeddingModel) return;
		if (models.some((m) => sameModel(m.name, model))) await this.index.syncAll();
		else new Notice(t("notice.embedMissing", { model }), 10000);
	}

	/** While a settings file that was replaced cannot be read yet: whether something is to be saved after it. Else null. */
	private saveAfterReading: boolean | null = null;

	async saveSettings(): Promise<void> {
		this.promptsMayHaveChanged();
		if (this.saveAfterReading !== null) {
			this.saveAfterReading = true;
			return;
		}
		await this.saveData(this.settings);
	}
}
