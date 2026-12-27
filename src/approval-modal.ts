import { App, Modal } from "obsidian";
import { SEPARATE_ACTION_MS, approvalKey, approvalStep, separateAction, strayClick, writes, type ApprovalAction, type ApprovalStage, type ApproveAllScope } from "./approval";
import { computeDiff, type DiffLine } from "./diff";
import { PartChoice } from "./diff-parts";
import { t } from "./i18n";
import { newRisks, riskText, type Risk } from "./note-risks";
import type { ApprovalDecision, ApprovalRequest } from "./types";
import { pointerPresses, stillTyping } from "./typing";

/** More than these are only counted: the box must not push the diff out of sight. */
const RISKS_SHOWN = 5;

/** So much of a part's first line is in the name of its box. */
const PART_NAME_CHARS = 80;

/** When a pointer last closed one of these dialogs (ms), and how often it had been pressed by then: the next one can open under it at once. */
let closedByClick = { at: 0, presses: 0 };

const sameRisk = (a: Risk, b: Risk) => a.kind === b.kind && a.key === b.key;

/**
 * Shows a line diff of a proposed change and resolves with the user's decision.
 *
 * "Approve all" (when offered) takes two separate actions: the button, or Ctrl/Cmd+Shift+A, only
 * opens a question in the dialog; the grant is the answer to it. No single key grants it.
 *
 * A change with several parts has a box at each, all ticked, when whoever asks can write some of them
 * without the others (`onParts`). What is approved is what is ticked, also with "Approve all", and
 * the button says how much that is.
 */
export class ApprovalModal extends Modal {
	private decision: ApprovalDecision = "reject";
	private resolve!: (d: ApprovalDecision) => void;
	readonly result: Promise<ApprovalDecision>;
	private stage: ApprovalStage = "choose";
	private buttonsEl!: HTMLElement;
	private hintEl!: HTMLElement;
	private approveBtn: HTMLButtonElement | null = null;
	/** The buttons that let something be written, or ask about it: none of them can be used while nothing is ticked. */
	private writingBtns: HTMLButtonElement[] = [];
	/** When the buttons were last swapped for the other stage's, or moved on the screen (ms), or null while the dialog still shows the ones it opened with. */
	private swappedAt: number | null = null;
	/** Which parts are ticked; null when the change can only be taken as a whole. */
	private choice: PartChoice | null = null;
	/** What the note would be with what is ticked now. */
	private text = "";
	/** Nothing is ticked, so the note would stay as it is. */
	private nothing = false;
	private partEls: { box: HTMLElement; tick: HTMLInputElement }[] = [];
	private allTick: HTMLInputElement | null = null;
	private metaEl!: HTMLElement;
	private statsEl!: HTMLElement;
	private diffEl!: HTMLElement;
	private risksEl: HTMLElement | null = null;
	private risksShown = "";
	/** What the whole change would bring in, with the rows of the diff it stands in. */
	private allRisks: { risk: Risk; line: number }[] = [];
	private riskRows = new Map<number, HTMLElement>();
	private tornEl!: HTMLElement;
	/** It opened in the middle of a sentence: the next key is meant for that, not for a change nobody has read. */
	private interrupts = false;
	private openedAt = 0;
	/** How often a pointer had been pressed when it opened. */
	private openedAfter = 0;

	/**
	 * @param all What "approve all" covers here: the rest of the chat ("chat"), the rest of a batch
	 * of changes ("batch"), or not offered ("none", for a single change such as an undo).
	 */
	constructor(
		app: App,
		private req: ApprovalRequest,
		private all: ApproveAllScope = "none",
	) {
		super(app);
		this.result = new Promise<ApprovalDecision>((res) => (this.resolve = res));
	}

	open(): void {
		super.open();
		// Obsidian gives the focus to the first thing in a dialog that can take it, here a box to untick.
		this.focusFirst();
	}

	onOpen(): void {
		const { contentEl, titleEl, modalEl } = this;
		this.interrupts = stillTyping();
		this.openedAt = Date.now();
		this.openedAfter = pointerPresses();
		modalEl.addClass("lva-approval-modal");
		titleEl.setText(this.req.summary);
		// Why this dialog is here although nothing asked for a change (see UNASKED_WRITE_CAUTION).
		if (this.req.caution) contentEl.createDiv({ cls: "lva-approval-caution", text: this.req.caution, attr: { role: "alert" } });

		this.text = this.req.after;
		const risks = this.risksOf(this.text);
		// (Counted once along the text, for they are in its order.)
		let line = 0;
		let counted = 0;
		for (const risk of risks) {
			for (let at = this.text.indexOf("\n", counted); at >= 0 && at < risk.at; at = this.text.indexOf("\n", counted)) {
				line++;
				counted = at + 1;
			}
			this.allRisks.push({ risk, line });
		}
		// A line that does not change can be one of them: an example, when the marks around it are taken away.
		const diff = computeDiff(this.req.before, this.req.after, undefined, undefined, new Set(this.allRisks.map((r) => r.line)));
		if (this.req.onParts) this.choice = PartChoice.of(diff.pieces, this.req.before, this.req.after);

		this.metaEl = contentEl.createDiv({ cls: "lva-approval-meta" });
		this.metaEl.createSpan({ text: this.req.path, cls: "lva-approval-path" });
		this.statsEl = this.metaEl.createSpan({ cls: "lva-approval-stats" });
		this.showRisks();
		if (this.choice) this.drawAllTick(this.choice);

		// The diff is focusable and labelled, so it can be scrolled with the keyboard and is announced as a region.
		this.diffEl = contentEl.createEl("pre", { cls: "lva-diff", attr: { tabindex: "0", role: "region" } });
		this.showStats(diff);
		let part: number | undefined;
		let into = this.diffEl;
		for (const line of diff.lines) {
			if (this.choice && line.part !== part) {
				part = line.part;
				into = part === undefined ? this.diffEl : this.drawPart(this.choice, part);
			}
			const row = this.drawLine(into, line);
			for (const [n, l] of diff.asked) if (l === line) this.riskRows.set(n, row);
		}
		for (const row of this.riskRows.values()) row.addClass("lva-diff-risk");

		this.tornEl = contentEl.createDiv({ cls: "lva-approval-caution", attr: { role: "alert" } });
		this.tornEl.hide();
		this.buttonsEl = contentEl.createDiv({ cls: "lva-approval-buttons" });
		this.hintEl = contentEl.createDiv({ cls: "lva-approval-hint" });
		this.renderStage();

		this.scope.register([], "Enter", (e) => {
			// A key held down goes on in the dialog of the next change, which nobody has read.
			if (e.repeat) {
				e.preventDefault();
				return false;
			}
			// A button the user tabbed to keeps its own Enter behaviour.
			const focused = activeDocument.activeElement;
			if (focused && focused.instanceOf(HTMLButtonElement) && focused !== this.approveBtn) return true;
			e.preventDefault();
			// With a warning Enter alone is not enough: whoever approves goes to the button first.
			if (this.needsButton && focused !== this.approveBtn) return false;
			const action = approvalKey(this.stage, { key: "Enter" }, this.all);
			if (action) this.act(action);
			return false;
		});
		// The chord only asks: it opens the question below the diff, with the focus on "Back".
		this.scope.register(["Mod", "Shift"], "a", (e) => {
			e.preventDefault();
			const action = approvalKey(this.stage, { key: "a", mod: true, shift: true }, this.all);
			if (action) this.act(action);
			return false;
		});
	}

	private get needsButton(): boolean {
		return this.interrupts || this.risksShown !== "";
	}

	/** The button that approves has the focus. With a warning, or in the middle of a sentence, the diff has it: the first Enter or Space must not be an answer to what was not read. */
	private focusFirst(): void {
		if (this.needsButton) this.diffEl.focus();
		else this.approveBtn?.focus();
	}

	private risksOf(text: string): Risk[] {
		return this.req.tool === "move_note" ? [] : newRisks(this.req.before, text);
	}

	private drawLine(into: HTMLElement, line: DiffLine): HTMLElement {
		const row = into.createDiv({ cls: `lva-diff-line lva-diff-${line.type}` });
		row.createSpan({ cls: "lva-diff-gutter", text: line.type === "add" ? "+" : line.type === "remove" ? "−" : " ", attr: { "aria-label": line.type === "add" ? "added" : line.type === "remove" ? "removed" : "unchanged" } });
		row.createSpan({ cls: "lva-diff-text", text: line.text });
		return row;
	}

	/** The frame of one part, with its box; its lines are drawn into it. */
	private drawPart(choice: PartChoice, part: number): HTMLElement {
		const { before, after, added, removed } = choice.parts[part];
		const count = choice.count;
		const n = part + 1;
		const text = (after.trim() || before.trim()).split("\n")[0].slice(0, PART_NAME_CHARS);
		const box = this.diffEl.createDiv({ cls: "lva-diff-part" });
		const head = box.createEl("label", { cls: "lva-diff-part-head" });
		// Who goes from box to box without seeing the lines hears what each one is about.
		const tick = head.createEl("input", { attr: { type: "checkbox", "aria-label": t("approve.part.label", { n, count, added, removed, text }) } });
		tick.checked = true;
		head.createSpan({ text: t("approve.part", { n, count }) });
		tick.addEventListener("change", () => {
			this.setPart(choice, part, tick.checked);
			this.partsChanged(choice);
		});
		this.partEls[part] = { box, tick };
		return box;
	}

	/** The box over the diff that ticks or unticks all parts, for who wants one of many. */
	private drawAllTick(choice: PartChoice): void {
		const row = this.contentEl.createDiv({ cls: "lva-approval-parts" });
		const head = row.createEl("label", { cls: "lva-diff-part-head" });
		const all = head.createEl("input", { attr: { type: "checkbox" } });
		all.checked = true;
		head.createSpan({ text: t("approve.parts", { count: choice.count }) });
		row.createSpan({ text: t("approve.parts.hint") });
		all.addEventListener("change", () => {
			for (const part of choice.parts.keys()) this.setPart(choice, part, all.checked);
			this.partsChanged(choice);
		});
		this.allTick = all;
	}

	private setPart(choice: PartChoice, part: number, on: boolean): void {
		choice.take(part, on);
		const { box, tick } = this.partEls[part];
		tick.checked = on;
		box.toggleClass("lva-left-out", !on);
	}

	/** After a box was ticked or unticked: the numbers, the warning and the buttons are about what is ticked now. */
	private partsChanged(choice: PartChoice): void {
		this.text = choice.text();
		this.nothing = this.text === this.req.before;
		if (this.allTick) {
			this.allTick.checked = choice.taken === choice.count;
			this.allTick.indeterminate = choice.taken > 0 && choice.taken < choice.count;
		}
		this.showStats(choice.lines());
		// The buttons move up or down with the warning: a double-click on a box must not end on one of them.
		const moved = this.showRisks();
		if (this.showTorn(choice) || moved) this.swappedAt = Date.now();
		this.showTaken();
	}

	/** Says when a text would be lost, or stand there twice, because only one half of its move is ticked. Returns whether that has changed. */
	private showTorn(choice: PartChoice): boolean {
		const torn = this.nothing ? null : choice.torn();
		const text = torn ? t(torn.lost ? "approve.parts.lost" : "approve.parts.twice", { from: torn.from + 1, to: torn.to + 1 }) : "";
		if (text === this.tornEl.textContent) return false;
		this.tornEl.setText(text);
		this.tornEl.toggle(text !== "");
		return true;
	}

	private showStats({ added, removed }: { added: number; removed: number }): void {
		const stats = `+${added} −${removed}`;
		this.statsEl.setText(stats);
		this.diffEl.setAttribute("aria-label", `${t("approve.diff")}: ${this.req.path}, ${stats}`);
	}

	/** The buttons and the line under them say what an approval would write now. */
	private showTaken(): void {
		if (!this.choice) return;
		const { taken, count } = this.choice;
		const some = taken < count && !this.nothing;
		this.approveBtn?.setText(some ? t("approve.some", { taken, count }) : t("approve.approve"));
		for (const button of this.writingBtns) button.disabled = this.nothing;
		if (this.nothing) this.hintEl.setText(t("approve.none"));
		else if (this.stage === "choose") this.showHint();
		else this.hintEl.setText(some ? t("approve.confirm.some", { taken, count }) : "");
	}

	private showHint(): void {
		this.hintEl.setText(t(this.needsButton ? "approve.hint.risky" : this.all === "none" ? "approve.hint" : "approve.hint.all"));
	}

	/**
	 * Names what the change would put into the note that does something by itself. In a long diff nobody
	 * finds it alone. Only what is ticked counts. Returns whether what it says has changed.
	 */
	private showRisks(): boolean {
		const risks = this.text === this.req.after ? this.allRisks.map((r) => r.risk) : this.risksOf(this.text);
		const rows = risks.slice(0, RISKS_SHOWN).map(riskText);
		if (risks.length > RISKS_SHOWN) rows.push(t("approve.risks.more", { count: risks.length - RISKS_SHOWN }));
		if (rows.join("\n") === this.risksShown) return false;
		this.risksShown = rows.join("\n");
		this.risksEl?.remove();
		this.risksEl = null;
		if (rows.length === 0) return true;
		// Made anew, not only filled anew, so that a screen reader says it again.
		const box = this.contentEl.createDiv({ cls: "lva-approval-caution lva-approval-risks", attr: { role: "alert" } });
		this.contentEl.insertBefore(box, this.metaEl);
		box.createDiv({ text: t("approve.risks") });
		const list = box.createEl("ul");
		for (const [i, row] of rows.entries()) {
			const item = list.createEl("li");
			const risk = i < RISKS_SHOWN ? risks[i] : null;
			const line = risk ? this.allRisks.find((r) => sameRisk(r.risk, risk))?.line : undefined;
			if (line === undefined) item.setText(row);
			else item.createEl("button", { cls: "lva-risk-go", text: row, attr: { title: t("approve.risks.show") } }).addEventListener("click", () => this.riskRows.get(line)?.scrollIntoView({ block: "center" }));
		}
		if (risks.some((r) => r.kind === "loads")) box.createDiv({ text: t("approve.risks.address") });
		this.risksEl = box;
		return true;
	}

	/** The buttons for the stage the dialog is in: the three choices, or the question about approving everything. */
	private renderStage(): void {
		const buttons = this.buttonsEl;
		buttons.empty();
		this.approveBtn = null;
		this.writingBtns = [];
		buttons.toggleClass("lva-approval-confirming", this.stage === "confirm-all");
		if (this.stage === "choose") {
			const reject = buttons.createEl("button", { text: t("approve.reject") });
			reject.addEventListener("click", (e) => this.act("reject", e));
			if (this.all !== "none") {
				const approveAll = buttons.createEl("button", { text: t(this.all === "chat" ? "approve.all" : "approve.allBatch"), cls: "lva-approve-all-btn" });
				approveAll.addEventListener("click", (e) => this.act("ask-all", e));
				this.writingBtns.push(approveAll);
			}
			const approve = buttons.createEl("button", { text: t("approve.approve"), cls: "mod-cta" });
			approve.addEventListener("click", (e) => this.act("approve", e));
			this.approveBtn = approve;
			this.writingBtns.push(approve);
			this.focusFirst();
			this.showHint();
			this.showTaken();
			return;
		}
		buttons.createDiv({ cls: "lva-approval-confirm", text: t(this.all === "chat" ? "approve.confirm.chat" : "approve.confirm.batch"), attr: { role: "alert" } });
		const back = buttons.createEl("button", { text: t("approve.confirm.back") });
		back.addEventListener("click", () => this.act("back"));
		const yes = buttons.createEl("button", { text: t("approve.confirm.yes"), cls: "mod-warning lva-approve-all-yes" });
		yes.addEventListener("click", (e) => this.act("confirm-all", e));
		// Greyed for the moment in which a click on it would not count anyway (see `separateAction`).
		yes.disabled = true;
		window.setTimeout(() => {
			if (!yes.isConnected) return;
			yes.disabled = this.nothing;
			this.writingBtns.push(yes);
		}, SEPARATE_ACTION_MS);
		// Focus on the way back, so a second Enter never grants it.
		back.focus();
		this.hintEl.setText("");
		this.showTaken();
	}

	private act(action: ApprovalAction, click?: MouseEvent): void {
		if (click && strayClick(click.detail, Date.now() - closedByClick.at, this.openedAfter - closedByClick.presses)) return;
		// Nor does the second click on what opened the dialog.
		if (click && click.detail > 1 && writes(action) && strayClick(click.detail, Date.now() - this.openedAt)) return;
		// With nothing ticked there is nothing to approve, and "all further changes" is not what an empty choice says.
		if (this.nothing && action !== "reject" && action !== "back") return;
		// The second click of a double-click, landing on a button that has only just appeared there, approves nothing.
		if (writes(action) && !separateAction(this.swappedAt, Date.now())) return;
		const next = approvalStep(this.stage, action, this.all);
		if (next.decision) {
			if (click && click.detail > 0) closedByClick = { at: Date.now(), presses: pointerPresses() };
			this.finish(next.decision);
			return;
		}
		if (next.stage !== this.stage) {
			this.stage = next.stage;
			this.swappedAt = Date.now();
			this.renderStage();
		}
	}

	/**
	 * True until one of the dialog's own choices was made. A dialog closed any other way (Esc, the
	 * X, a click outside) still resolves "reject", because nothing may be written; but the user
	 * said nothing about the change, and whoever learns from rejections asks here first.
	 */
	closedWithoutChoice = true;

	private finish(decision: ApprovalDecision): void {
		this.decision = decision;
		if (decision !== "reject" && this.choice && this.text !== this.req.after) this.req.onParts?.(this.choice.result());
		this.closedWithoutChoice = false;
		this.close();
	}

	onClose(): void {
		this.contentEl.empty();
		this.resolve(this.decision);
	}
}
