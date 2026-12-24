import { App, Modal, setIcon } from "obsidian";
import { t } from "./i18n";
import { matchPastChats, type PastChat } from "./past-chats";

export interface PastChatsActions {
	list(): Promise<PastChat[]>;
	/** Shows it in the chat panel; false when it could not be (the user has been told why). */
	open(id: string): Promise<boolean>;
	delete(ids: string[]): Promise<void>;
	/** The chat on screen, which may be one of the list. */
	current(): string;
}

function when(ms: number): string {
	const d = new Date(ms);
	const pad = (n: number) => String(n).padStart(2, "0");
	return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** The chats left with "New chat", newest first: a click goes on with one. */
export class PastChatsModal extends Modal {
	private chats: PastChat[] = [];
	private filter = "";
	private rows!: HTMLElement;

	constructor(
		app: App,
		private actions: PastChatsActions,
	) {
		super(app);
	}

	onOpen(): void {
		this.modalEl.addClass("lva-history-modal");
		this.titleEl.setText(t("past.title"));
		void this.load();
	}

	private async load(): Promise<void> {
		const { contentEl } = this;
		try {
			this.chats = await this.actions.list();
		} catch (err) {
			contentEl.empty();
			contentEl.createEl("p", { cls: "lva-modal-help", text: t("past.failed", { error: err instanceof Error ? err.message : String(err) }) });
			return;
		}
		contentEl.empty();
		contentEl.createEl("p", { cls: "lva-modal-help", text: t(this.chats.length > 0 ? "past.help" : "past.none") });
		if (this.chats.length === 0) return;
		const search = contentEl.createEl("input", { cls: "lva-past-filter", type: "search", value: this.filter, attr: { placeholder: t("past.filter"), "aria-label": t("past.filter") } });
		search.addEventListener("input", () => {
			this.filter = search.value;
			this.render();
		});
		this.rows = contentEl.createDiv();
		this.render();
		const others = this.chats.filter((c) => c.id !== this.actions.current());
		if (others.length > 0) this.deleteButton(contentEl.createDiv({ cls: "lva-past-foot" }), t("past.deleteAll"), t("past.deleteAll"), t("past.deleteAll.sure", { n: others.length }), others.map((c) => c.id));
		search.focus();
	}

	private render(): void {
		this.rows.empty();
		const shown = matchPastChats(this.chats, this.filter);
		if (shown.length === 0) this.rows.createEl("p", { cls: "lva-modal-help", text: t("past.noMatch") });
		for (const c of shown) {
			const here = c.id === this.actions.current();
			const row = this.rows.createDiv({ cls: "lva-history-row lva-past-row" });
			const open = row.createEl("button", { cls: "lva-past-open" });
			open.createDiv({ cls: "lva-past-title", text: c.title });
			const about = [when(c.time), c.asked === 1 ? t("past.asked.one") : t("past.asked", { n: c.asked })];
			if (here) about.push(t("past.here"));
			open.createDiv({ cls: "lva-past-about", text: about.join(" · ") });
			open.addEventListener("click", () => {
				void this.actions.open(c.id).then((ok) => {
					if (ok) this.close();
				});
			});
			// The chat on screen would come back with the next "New chat".
			if (!here) this.deleteButton(row, "", t("past.delete"), t("past.delete.sure"), [c.id]);
		}
	}

	/** Deleting cannot be undone, so the button asks once more before it does. */
	private deleteButton(parent: HTMLElement, text: string, label: string, sure: string, ids: string[]): void {
		const btn = parent.createEl("button", { cls: "lva-past-delete", text, attr: { "aria-label": label } });
		if (!text) setIcon(btn, "trash-2");
		let asked = false;
		btn.addEventListener("click", () => {
			if (!asked) {
				asked = true;
				btn.setText(sure);
				btn.setAttribute("aria-label", sure);
				btn.addClass("mod-warning");
				return;
			}
			btn.disabled = true;
			// A file that could not be deleted is still in the list that is read again.
			void this.actions.delete(ids).catch(() => undefined).then(() => this.load());
		});
	}

	onClose(): void {
		this.contentEl.empty();
	}
}
