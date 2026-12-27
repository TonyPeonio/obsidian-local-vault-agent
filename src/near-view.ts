import { ItemView, Keymap, Notice, setIcon, type HoverPopover, type WorkspaceLeaf } from "obsidian";
import { headingTarget } from "./citations";
import { t } from "./i18n";
import type LocalVaultAgentPlugin from "./main";
import type { NearList, NearRow } from "./near";
import { describePassage } from "./tool-cards";

export const NEAR_VIEW_TYPE = "local-vault-agent-related";

/** After another note is opened: long enough to click through notes without working out each list. */
const OPENED_MS = 250;
/** After the open note changed: a pause in typing, not every key. */
const EDITED_MS = 2000;
/** A list that takes longer than this says that it is being made (the first one reads every note once). */
const SLOW_MS = 400;

type Meaning = ReturnType<LocalVaultAgentPlugin["meaningSearch"]>;
/** Which line stands under a list by words. The notes that are read by and by change the count in it, and not the line. */
const lineOf = (state: Meaning): string => (typeof state === "string" ? state : "leftOut" in state ? "leftOut" : "building");

/** The notes closest to the open one, in the sidebar, kept up with whatever note is open. */
export class NearView extends ItemView {
	navigation = false;
	/** Where Obsidian keeps the page preview of a row. */
	hoverPopover: HoverPopover | null = null;
	/** The note the panel shows a list for; null for none. */
	private shownFor: string | null = null;
	/** What is on screen, to leave it alone (and the scroll position, and the focus) while it stays the same. */
	private drawn = "";
	/** Which line stands under the list on screen (`lineOf`), or under the one that is being made for it; null when the list has none. */
	private line: string | null = null;
	/** The list on screen may be out of date. */
	private stale = true;
	private timer: number | null = null;
	/** Counts the lists asked for: one that arrives after a later one was asked for is dropped. */
	private asked = 0;

	constructor(
		leaf: WorkspaceLeaf,
		private plugin: LocalVaultAgentPlugin,
	) {
		super(leaf);
	}

	getViewType(): string {
		return NEAR_VIEW_TYPE;
	}
	getDisplayText(): string {
		return t("near.title");
	}
	getIcon(): string {
		return "orbit";
	}

	async onOpen(): Promise<void> {
		this.contentEl.empty();
		this.contentEl.addClass("lva-near");
		const { workspace, metadataCache, vault } = this.app;
		const look = () => this.look();
		this.registerEvent(workspace.on("file-open", look));
		// A panel in a folded sidebar or behind another tab does nothing; these say when it may be seen again.
		this.registerEvent(workspace.on("active-leaf-change", look));
		this.registerEvent(workspace.on("layout-change", look));
		this.registerEvent(workspace.on("resize", look));
		this.registerEvent(metadataCache.on("changed", (file) => file.path === this.shownFor && this.outdated(EDITED_MS)));
		this.registerEvent(vault.on("delete", () => this.outdated(OPENED_MS)));
		this.registerEvent(vault.on("rename", () => this.outdated(OPENED_MS)));
		this.register(
			this.plugin.onIndexStatus((s) => {
				const line = this.line === null ? null : lineOf(this.plugin.meaningSearch());
				// All is read. Or it stopped before that, or goes on again: then the line under the list is no longer true.
				if ((s.building || s.pending > 0) && line === this.line) return;
				// Once for each other line: a list may take longer to make than it is to the next report.
				this.line = line;
				this.outdated(OPENED_MS);
			}),
		);
		this.look();
	}

	async onClose(): Promise<void> {
		if (this.timer !== null) window.clearTimeout(this.timer);
		this.timer = null;
		this.asked++;
	}

	onResize(): void {
		this.look();
	}

	private outdated(ms: number): void {
		this.stale = true;
		this.look(ms);
	}

	/** Makes the list when the panel can be seen and what it shows is not the open note's, or is out of date. */
	private look(ms = OPENED_MS): void {
		if (!this.containerEl.isShown()) return;
		if (!this.stale && (this.plugin.activeNote()?.path ?? null) === this.shownFor) return;
		if (this.timer !== null) window.clearTimeout(this.timer);
		this.timer = window.setTimeout(() => {
			this.timer = null;
			void this.refresh();
		}, ms);
	}

	async refresh(): Promise<void> {
		const mine = ++this.asked;
		const note = this.plugin.activeNote()?.path ?? null;
		this.stale = false;
		this.shownFor = note;
		if (note === null) {
			this.say(t("near.noNote"));
			return;
		}
		const slow = window.setTimeout(() => {
			if (mine === this.asked) this.say(t("near.reading"));
		}, SLOW_MS);
		try {
			const list = await this.plugin.nearNotes(note);
			if (mine !== this.asked) return;
			if (list) this.draw(list);
			else this.say(t("near.excluded"));
		} catch (err) {
			if (mine === this.asked) this.say(t("near.failed", { error: err instanceof Error ? err.message : String(err) }));
		} finally {
			window.clearTimeout(slow);
		}
	}

	/** One line instead of a list. */
	private say(text: string): void {
		this.line = null;
		if (this.drawn === text) return;
		this.drawn = text;
		this.contentEl.empty();
		this.contentEl.createEl("p", { cls: "lva-near-line", text });
	}

	private draw(list: NearList): void {
		const state = this.plugin.meaningSearch();
		this.line = list.kind === "words" ? lineOf(state) : null;
		const drawn = JSON.stringify([list, state]);
		if (drawn === this.drawn) return;
		this.drawn = drawn;
		const root = this.contentEl;
		const scrolled = root.scrollTop;
		const before = root.dataset.note;
		root.empty();
		root.dataset.note = list.note;
		const head = root.createDiv({ cls: "lva-near-head" });
		head.createSpan({ text: t("near.head", { note: describePassage({ path: list.note, heading: "" }).note }) });
		head.createSpan({ cls: "lva-found-kind", text: t(list.kind === "meaning" ? "near.byMeaning" : "near.byWords") });
		if (list.rows.length === 0) root.createEl("p", { cls: "lva-near-line", text: t("near.none") });
		const rows = root.createDiv({ cls: "lva-found-cards" });
		for (const row of list.rows) this.drawRow(rows, row, list.note);
		if (list.kind === "words") this.drawHint(root, state);
		// The same note's list, a little different: the reader stays where they were in it.
		root.scrollTop = before === list.note ? scrolled : 0;
	}

	private drawRow(parent: HTMLElement, row: NearRow, note: string): void {
		const { note: name, where } = describePassage(row);
		const target = headingTarget(row.path, row.heading);
		const el = parent.createDiv({ cls: "lva-near-row" });
		const open = el.createEl("button", { cls: "lva-found-card", attr: { draggable: "true" } });
		const top = open.createDiv({ cls: "lva-found-card-top" });
		top.createSpan({ cls: "lva-found-note", text: name });
		// Under its only heading a note is often called what the note is called.
		if (where && where !== name) top.createSpan({ cls: "lva-found-heading", text: where });
		if (row.linked) top.createSpan({ cls: "lva-near-linked", text: t("near.linked") });
		if (row.percent !== null) top.createSpan({ cls: "lva-near-percent", text: `${row.percent}%`, attr: { "aria-label": t("near.percent", { n: row.percent }) } });
		if (row.snippet) open.createDiv({ cls: "lva-found-snippet", text: row.snippet });
		if (row.shared.length > 0) open.createDiv({ cls: "lva-near-shared", text: t("near.shares", { words: row.shared.join(", ") }) });
		open.addEventListener("click", (e) => {
			// A link to a note that is not there makes Obsidian create it.
			if (!this.plugin.vault.exists(row.path)) new Notice(t("found.gone"));
			else void this.app.workspace.openLinkText(target, note, Keymap.isModEvent(e));
		});
		open.addEventListener("mouseover", (event) => this.app.workspace.trigger("hover-link", { event, source: NEAR_VIEW_TYPE, hoverParent: this, targetEl: open, linktext: target, sourcePath: note }));
		// Dropped into a note, it is a link to this one.
		open.addEventListener("dragstart", (e) => e.dataTransfer?.setData("text/plain", this.plugin.linkTo(row.path, note)));
		if (row.linked) return;
		const label = t("near.insert", { note: name });
		const insert = el.createEl("button", { cls: "clickable-icon lva-near-insert", attr: { "aria-label": label } });
		setIcon(insert, "link");
		insert.addEventListener("click", () => this.plugin.insertLinkTo(row.path));
	}

	/** Under a list made by words: what search by meaning would add, or how far it is. */
	private drawHint(root: HTMLElement, state: Meaning): void {
		if (state === "on") return;
		const hint = root.createDiv({ cls: "lva-near-hint" });
		if (state !== "off") {
			hint.createSpan({ text: state === "stopped" ? t("near.stopped") : "leftOut" in state ? t("near.leftOut", { n: state.leftOut }) : t("near.building", { done: state.done, total: state.total }) });
			return;
		}
		hint.createSpan({ text: t("near.off") });
		hint.createEl("button", { cls: "lva-chip", text: t("near.off.button") }).addEventListener("click", () => this.plugin.openSetup());
	}
}
