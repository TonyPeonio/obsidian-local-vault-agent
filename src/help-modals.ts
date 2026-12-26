import { App, Modal, Notice, Setting } from "obsidian";
import { t } from "./i18n";
import { issueUrl, withChatSection, withDescription } from "./report";
import type { FoundServer } from "./find-servers";
import { OLLAMA_DOWNLOAD_URL, RECOMMENDED, downloadSize, formatProgress, setupComplete, setupPlan, type MachineTier, type SetupFix, type SetupStep } from "./setup";

/**
 * "Report a problem": the issue body is built from what the user writes plus redacted diagnostics,
 * shown in full and editable. Nothing leaves the machine until the user clicks Copy or Open on
 * GitHub, which only opens a browser tab with the text filled in.
 */
export class ReportModal extends Modal {
	private description = "";
	private includeChat = false;
	private edited = false;
	private warnedDetached = false;
	private preview!: HTMLTextAreaElement;

	constructor(
		app: App,
		private build: (description: string, includeChat: boolean) => string,
		/** The issue title for a description, redacted by the caller: the title is not shown in the dialog, so nothing raw may reach it. */
		private title: (description: string) => string,
		initialDescription = "",
	) {
		super(app);
		this.description = initialDescription;
	}

	onOpen(): void {
		const { contentEl, titleEl, modalEl } = this;
		modalEl.addClass("lva-options-modal", "lva-report-modal");
		titleEl.setText(t("report.title"));
		contentEl.createEl("p", { cls: "lva-modal-help", text: t("report.help") });
		const what = contentEl.createEl("textarea", { cls: "lva-report-what", attr: { rows: "4", placeholder: t("report.what.placeholder"), "aria-label": t("report.what") } });
		what.value = this.description;
		what.addEventListener("input", () => {
			this.description = what.value;
			this.refresh();
		});
		new Setting(contentEl).setName(t("report.chat")).addToggle((tg) =>
			tg.setValue(false).onChange((v) => {
				this.includeChat = v;
				this.toggleChat();
			}),
		);
		this.preview = contentEl.createEl("textarea", { cls: "lva-report-preview", attr: { rows: "14", "aria-label": t("report.title"), spellcheck: "false" } });
		this.preview.addEventListener("input", () => (this.edited = true));
		this.refresh();
		new Setting(contentEl)
			.addButton((b) => b.setButtonText(t("report.copy")).onClick(() => void this.copy()))
			.addButton((b) =>
				b
					.setButtonText(t("report.open"))
					.setCta()
					.onClick(() => void this.openIssue()),
			);
		window.setTimeout(() => what.focus(), 0);
	}

	/**
	 * Rebuilds the preview from the description. Once the user has edited the preview by hand it is
	 * never rebuilt (that would bring back what they deleted): only its "What happened" text follows
	 * the description box.
	 */
	private refresh(): void {
		if (!this.edited) {
			this.preview.value = this.build(this.description, this.includeChat);
			return;
		}
		const next = withDescription(this.preview.value, this.build(this.description, false));
		if (next !== null) this.preview.value = next;
		else if (!this.warnedDetached) {
			this.warnedDetached = true;
			new Notice("The report below was edited and no longer has a “What happened” section, so it does not follow this box any more. Add your description to the report itself.", 10000);
		}
	}

	/** Adds or removes the last chat. A hand-edited preview keeps its edits: only the chat section changes. */
	private toggleChat(): void {
		if (!this.edited) {
			this.refresh();
			return;
		}
		const next = withChatSection(this.preview.value, this.build(this.description, false), this.build(this.description, true), this.includeChat);
		if (next !== null) this.preview.value = next;
		else new Notice("The chat section of the report was edited; remove it from the report by hand.", 10000);
	}

	private async copy(): Promise<void> {
		await navigator.clipboard.writeText(this.preview.value);
		new Notice(t("report.copied"));
	}

	private async openIssue(): Promise<void> {
		const body = this.preview.value;
		const { url, copyFirst } = issueUrl(this.title(this.description), body);
		if (copyFirst) {
			await navigator.clipboard.writeText(body);
			new Notice(t("report.tooLong"), 10000);
		}
		window.open(url);
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

export interface SetupActions {
	evaluate(tier: MachineTier): Promise<SetupStep[]>;
	pull(model: string, onProgress: (fraction: number | null, status: string, bytes?: { done: number; total: number }) => void, signal: AbortSignal): Promise<void>;
	use(model: string, role: "chat" | "embed"): Promise<void>;
	buildIndex(): Promise<void>;
	openSettings(): void;
	trySample(): Promise<void>;
	/** "Set up for a slow machine" (true) or "Put it back" (false); resolves to what it changed, one line each. */
	slowMachine(apply: boolean): Promise<string[]>;
	/** Whether the first answers on such a machine take minutes, which is said once everything is there. */
	slowStart(tier: MachineTier): boolean;
	initialTier: MachineTier;
	/** One line under "Which model fits your machine?": what was seen, or that another computer runs the model. */
	machineNote: string;
	/** Switches to another model server found on this computer. */
	useServer(server: FoundServer): Promise<void>;
	/** Two things that need no model, for whoever has none yet. */
	checkVault(): void;
	findPassage(): void;
}

/** How often the open checklist looks again by itself while the server is missing or the index is being built. */
const RECHECK_MS = 2500;

function fixLabel(fix: SetupFix): string {
	switch (fix.kind) {
		case "pull": {
			const size = downloadSize([fix.model]);
			return size ? t("setup.pull.size", { model: fix.model, size }) : t("setup.pull", { model: fix.model });
		}
		case "use":
			return t("setup.useModel", { model: fix.model });
		case "index":
			return t("setup.buildIndex");
		case "server":
			return t("setup.useServer", { name: fix.server.name });
		case "getOllama":
			return t("setup.getOllama");
		case "slow":
			return t("setup.slow");
		case "slowBack":
			return t("setup.slowBack");
		case "settings":
			return t("setup.openSettings");
	}
}

/** The setup checklist: live status of each step with its fix, one button for all of them, and the model recommendation. */
export class SetupModal extends Modal {
	private tier: MachineTier;
	private listEl!: HTMLElement;
	private busy = false;
	/** What the last press of "Set up for a slow machine" or "Put it back" changed, one line each. */
	private slowResult: string[] = [];
	private closed = false;
	private timer = 0;
	/** Every evaluation has a number: an answer that comes after a newer question is dropped. */
	private asked = 0;
	/** What the list shows, so that looking again draws it only when something changed (a redraw takes the focus and is read aloud). */
	private drawn = "";

	constructor(
		app: App,
		private actions: SetupActions,
	) {
		super(app);
		this.tier = actions.initialTier;
	}

	onOpen(): void {
		const { contentEl, titleEl, modalEl } = this;
		modalEl.addClass("lva-options-modal", "lva-setup-modal");
		titleEl.setText(t("setup.title"));
		contentEl.createEl("p", { cls: "lva-modal-help", text: t("setup.help") });
		new Setting(contentEl)
			.setName(t("setup.recommend"))
			.setDesc(this.actions.machineNote)
			.addDropdown((d) =>
				d
					.addOptions({
						"24": `${t("setup.rec.24")} → ${RECOMMENDED["24"]}`,
						"12": `${t("setup.rec.12")} → ${RECOMMENDED["12"]}`,
						"8": `${t("setup.rec.8")} → ${RECOMMENDED["8"]}`,
						cpu: `${t("setup.rec.cpu")} → ${RECOMMENDED.cpu}`,
					})
					.setValue(this.tier)
					.onChange((v) => {
						this.tier = v as MachineTier;
						void this.render();
					}),
			);
		this.listEl = contentEl.createDiv({ cls: "lva-setup-list", attr: { role: "list", "aria-live": "polite" } });
		new Setting(contentEl)
			.addButton((b) => b.setButtonText(t("setup.recheck")).onClick(() => void this.render()))
			.addButton((b) => b.setButtonText(t("setup.sample")).onClick(() => void this.actions.trySample().then(() => this.close())));
		void this.render();
	}

	/** Asks again and draws the list. `quiet` is the look the open dialog takes by itself: nothing moves unless something changed. */
	private async render(quiet = false): Promise<void> {
		window.clearTimeout(this.timer);
		const asked = ++this.asked;
		if (!quiet) {
			this.listEl.empty();
			this.listEl.createDiv({ cls: "lva-setup-checking", text: t("setup.checking") });
		}
		const steps = await this.actions.evaluate(this.tier);
		if (this.closed || this.busy || asked !== this.asked) return;
		const waiting = steps[0]?.state === "missing" || steps.some((s) => s.id === "index" && s.state === "warn" && !s.fix);
		if (waiting) this.timer = window.setTimeout(() => void this.render(true), RECHECK_MS);
		const now = JSON.stringify(steps);
		if (quiet && now === this.drawn) return;
		this.drawn = now;
		this.draw(steps);
	}

	private draw(steps: SetupStep[]): void {
		this.listEl.empty();
		const plan = setupPlan(steps);
		if (plan.length > 0) {
			const size = downloadSize(plan.flatMap((f) => (f.kind === "pull" ? [f.model] : [])));
			const all = this.listEl.createDiv({ cls: "lva-setup-all" });
			const btn = all.createEl("button", { cls: "mod-cta", text: size ? t("setup.all.size", { size }) : t("setup.all") });
			const progress = all.createDiv({ cls: "lva-setup-detail" });
			btn.addEventListener("click", () => void this.runFixes(plan, btn, progress));
		}
		const names: Record<SetupStep["id"], string> = { server: t("setup.server"), chat: t("setup.chat"), embed: t("setup.embed"), index: t("setup.index"), speed: t("setup.speed"), memory: t("setup.memory") };
		for (const step of steps) {
			const row = this.listEl.createDiv({ cls: `lva-setup-step lva-setup-${step.state}`, attr: { role: "listitem" } });
			const icon = step.state === "ok" ? "✓" : step.state === "warn" ? "!" : step.state === "unknown" ? "…" : "✗";
			row.createSpan({ cls: "lva-setup-icon", text: icon, attr: { "aria-hidden": "true" } });
			const text = row.createDiv({ cls: "lva-setup-text" });
			text.createDiv({ cls: "lva-setup-name", text: names[step.id] });
			const detail = text.createDiv({ cls: "lva-setup-detail", text: step.detail });
			row.setAttribute("aria-label", `${names[step.id]}: ${step.state}. ${step.detail}`);
			if (!step.fix) continue;
			const buttons = row.createDiv({ cls: "lva-setup-buttons" });
			for (const fix of step.alt ? [step.fix, step.alt] : [step.fix]) {
				// One prominent button at a time: with "Set everything up" above, the steps' own are the quiet ones.
				const btn = buttons.createEl("button", { text: fixLabel(fix), cls: step.state === "missing" && fix === step.fix && plan.length === 0 ? "mod-cta" : "" });
				btn.addEventListener("click", () => void this.runFixes([fix], btn, detail));
			}
		}
		if (steps[0]?.state === "missing") {
			const meanwhile = this.listEl.createDiv({ cls: "lva-setup-meanwhile" });
			meanwhile.createDiv({ cls: "lva-setup-detail", text: t("setup.noModel") });
			const row = meanwhile.createDiv({ cls: "lva-setup-buttons" });
			const leave = (then: () => void) => () => {
				this.close();
				then();
			};
			row.createEl("button", { text: t("setup.noModel.garden") }).addEventListener("click", leave(() => this.actions.checkVault()));
			row.createEl("button", { text: t("setup.noModel.find") }).addEventListener("click", leave(() => this.actions.findPassage()));
		}
		if (setupComplete(steps)) {
			this.listEl.createDiv({ cls: "lva-setup-done", text: t("setup.done") });
			if (this.actions.slowStart(this.tier)) this.listEl.createDiv({ cls: "lva-setup-detail", text: t("slow.ready") });
		}
		if (this.slowResult.length > 0) {
			const result = this.listEl.createDiv({ cls: "lva-setup-slow-result" });
			for (const line of this.slowResult) result.createDiv({ cls: "lva-setup-detail", text: line });
		}
	}

	/** Runs one fix, or all of them in order; `detail` is where their progress is written. The first that fails ends it. */
	private async runFixes(fixes: SetupFix[], btn: HTMLButtonElement, detail: HTMLElement): Promise<void> {
		if (this.busy) return;
		this.busy = true;
		window.clearTimeout(this.timer);
		// The others would do nothing while this one runs.
		for (const b of Array.from(this.listEl.querySelectorAll("button"))) b.disabled = true;
		try {
			for (const fix of fixes) {
				if (!(await this.runFix(fix, btn, detail))) return;
			}
		} catch (err) {
			new Notice((err as Error).message, 10000);
		} finally {
			this.busy = false;
		}
		if (!this.closed) await this.render();
	}

	/** Runs one fix. False when the dialog has been left for another place. */
	private async runFix(fix: SetupFix, btn: HTMLButtonElement, detail: HTMLElement): Promise<boolean> {
		switch (fix.kind) {
			case "pull": {
				const download = new AbortController();
				const cancel = btn.parentElement?.createEl("button", { text: t("setup.cancel") });
				cancel?.addEventListener("click", () => download.abort());
				try {
					await this.actions.pull(fix.model, (f, status, bytes) => detail.setText(t("setup.pulling", { model: fix.model, pct: formatProgress(f, status, bytes) })), download.signal);
				} catch (err) {
					if (!download.signal.aborted) throw err;
					throw new Error(t("setup.cancelled"));
				} finally {
					cancel?.remove();
				}
				// The role comes from the step that offered the download, never from the model's name (bge-m3 has no "embed" in it).
				await this.actions.use(fix.model, fix.role);
				// The download goes on when the dialog is closed; whoever closed it is told when it is there.
				if (this.closed && fix.role === "chat") new Notice(t("setup.ready", { model: fix.model }), 10000);
				return true;
			}
			case "use":
				await this.actions.use(fix.model, fix.role);
				return true;
			case "index":
				await this.actions.buildIndex();
				return true;
			case "server":
				await this.actions.useServer(fix.server);
				return true;
			case "getOllama":
				window.open(OLLAMA_DOWNLOAD_URL);
				return true;
			case "slow":
			case "slowBack":
				// What it changed, old value → new value: shown under the list when it is drawn again.
				this.slowResult = await this.actions.slowMachine(fix.kind === "slow");
				return true;
			case "settings":
				this.actions.openSettings();
				this.close();
				return false;
		}
	}

	onClose(): void {
		this.closed = true;
		window.clearTimeout(this.timer);
		this.contentEl.empty();
	}
}
