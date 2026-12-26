// Minimal stand-in for the `obsidian` module so core modules that import types from it
// can be loaded under vitest. Only what the tested code touches is defined.
export class Plugin {}
export const Platform = { isMobile: false };
export class ItemView {}
export class Modal {
	/** Every dialog opened, so a test can see that one was and answer it. */
	static opened: Modal[] = [];
	open(): void {
		Modal.opened.push(this);
	}
}
export class PluginSettingTab {}
export class Setting {}
export class Notice {
	/** The text of every notice shown, so a test can see what the user was told. */
	static shown: string[] = [];
	/** The text of every notice the code took off the screen again with `hide()`. */
	static hidden: string[] = [];
	private text: string | null;
	constructor(message?: unknown) {
		this.text = typeof message === "string" ? message : null;
		if (typeof message === "string") Notice.shown.push(message);
	}
	hide(): void {
		if (this.text !== null) Notice.hidden.push(this.text);
	}
}
export class TFile {}
export class TFolder {}
/**
 * A menu that keeps what was put into it, so a test can read the titles and click an entry.
 * `Menu.submenus = false` stands in for an Obsidian whose menu items have no `setSubmenu`.
 */
export class MenuItem {
	title = "";
	icon = "";
	submenu: Menu | null = null;
	private handler: (() => unknown) | null = null;
	setSubmenu?: () => Menu = () => (this.submenu = new Menu());
	constructor() {
		if (!Menu.submenus) delete this.setSubmenu;
	}
	setTitle(title: string): this {
		this.title = title;
		return this;
	}
	setIcon(icon: string): this {
		this.icon = icon;
		return this;
	}
	onClick(handler: () => unknown): this {
		this.handler = handler;
		return this;
	}
	click(): void {
		this.handler?.();
	}
}
export class Menu {
	static submenus = true;
	items: MenuItem[] = [];
	addItem(fill: (item: MenuItem) => unknown): this {
		const item = new MenuItem();
		this.items.push(item);
		fill(item);
		return this;
	}
}
export class MarkdownView {}
export class WorkspaceLeaf {}
export const MarkdownRenderer = { render: async () => {} };
export function setIcon(): void {}
export function normalizePath(p: string): string {
	return p.replace(/\\/g, "/").replace(/\/{2,}/g, "/").replace(/^\/+|\/+$/g, "");
}
export function getAllTags(): string[] {
	return [];
}
export function debounce<T extends (...a: never[]) => void>(fn: T): T {
	return fn;
}
export async function requestUrl(): Promise<never> {
	throw new Error("requestUrl is not available in tests");
}
