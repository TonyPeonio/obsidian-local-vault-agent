/**
 * Obsidian for the tests in this folder: what `import … from "obsidian"` gives the plugin there
 * (see vitest.config.mts). The screen parts come from the stand-in the DOM check uses
 * (scripts/dom-check/obsidian-shim.ts); added here are the setting controls, the plugin's life
 * cycle, files, menus and the network. Everything is in memory: no window opens and nothing is
 * written or sent. `app.ts` puts a vault and a scripted model server behind it.
 */
import { ItemView as ShimItemView, Modal as ShimModal, Setting as ShimSetting, postProcessors } from "../../scripts/dom-check/obsidian-shim";

export { Keymap, MarkdownRenderer, WorkspaceLeaf, normalizePath, setIcon } from "../../scripts/dom-check/obsidian-shim";

/* eslint-disable */

// happy-dom does no layout, so nothing has an `offsetParent`: shown is what is in the page and not hidden.
const E = Element.prototype as any;
E.isShown = HTMLElement.prototype.isShown = function (this: HTMLElement) {
	for (let el: HTMLElement | null = this; el; el = el.parentElement) if (el.style?.display === "none") return false;
	return this.isConnected;
};
E.instanceOf = function (type: any) {
	return this instanceof type;
};
(globalThis as any).createFragment = () => document.createDocumentFragment();

export const apiVersion = "1.10.0";
/** The path of a link without its heading or block. */
export const getLinkpath = (link: string): string => link.split("#")[0];
export const Platform = { isMobile: false, isDesktopApp: true, isWin: true, isMacOS: false, isLinux: false, isAndroidApp: false, isIosApp: false };
export const versions = { api: "1.10.0" };
export function requireApiVersion(v: string): boolean {
	const [a, b] = [versions.api, v].map((x) => x.split(".").map(Number));
	for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
	return true;
}

/** The date functions the plugin uses, for the format Daily Notes has by default. */
export const moment = Object.assign(
	() => ({
		format: (f: string) => {
			const d = new Date();
			const pad = (n: number) => String(n).padStart(2, "0");
			return f.replace("YYYY", String(d.getFullYear())).replace("MM", pad(d.getMonth() + 1)).replace("DD", pad(d.getDate()));
		},
	}),
	{ locale: () => "en" },
);

/** Where `requestUrl` goes: the scripted server of the running test. Without one every request fails, as with no network. */
export const net: { handle: ((req: { url: string; method: string; body?: string; headers?: Record<string, string> }) => Promise<{ status: number; text: string }>) | null } = { handle: null };
export async function requestUrl(req: { url: string; method?: string; body?: string; headers?: Record<string, string> }): Promise<{ status: number; text: string; json: unknown }> {
	if (!net.handle) throw new Error("net::ERR_CONNECTION_REFUSED");
	const res = await net.handle({ ...req, method: req.method ?? "GET" });
	return {
		...res,
		get json() {
			return JSON.parse(res.text);
		},
	};
}
/** Obsidian's PDF reader: a test that needs one puts it here. */
export const pdf: { js: unknown } = { js: null };
export async function loadPdfJs(): Promise<unknown> {
	if (!pdf.js) throw new Error("no pdf.js in this test");
	return pdf.js;
}

/** Every notice, as text and as the element it shows; `Notice.shown` is emptied by `startPlugin`. */
export class Notice {
	static shown: Notice[] = [];
	readonly text: string;
	readonly el: HTMLElement;
	hidden = false;
	constructor(
		message: string | DocumentFragment,
		public duration?: number,
	) {
		this.el = document.createElement("div");
		this.el.append(message);
		this.text = this.el.textContent ?? "";
		Notice.shown.push(this);
	}
	hide(): void {
		this.hidden = true;
	}
}

type KeyHandler = { modifiers: string[]; key: string; run: (e: KeyboardEvent) => unknown };

/** A dialog. `Modal.opened` lists those on screen, the newest last. */
export class Modal extends ShimModal {
	static opened: Modal[] = [];
	keys: KeyHandler[] = [];
	constructor(app: unknown) {
		super(app);
		this.scope = { register: (modifiers: string[], key: string, run: (e: KeyboardEvent) => unknown) => void this.keys.push({ modifiers, key, run }) } as any;
	}
	open(): void {
		Modal.opened.push(this);
		super.open();
		// As Obsidian's own does it, after onOpen.
		(this as any).modalEl.querySelector("a[href], button, input, select, textarea, [tabindex]")?.focus();
	}
	close(): void {
		if (!Modal.opened.includes(this)) return;
		Modal.opened = Modal.opened.filter((m) => m !== this);
		super.close();
	}
	/** Presses a key while the dialog is open, as Obsidian's scope hands it on. */
	press(key: string, ...modifiers: string[]): void {
		// ("Held": the key was down already.)
		const e = new KeyboardEvent("keydown", { key, cancelable: true, repeat: modifiers.includes("Held") });
		modifiers = modifiers.filter((m) => m !== "Held");
		for (const k of this.keys) if (k.key === key && k.modifiers.join() === modifiers.join()) k.run(e);
	}
}

/** A settings row with every control the plugin uses; each control is a real element a test can find and change. */
export class Setting extends ShimSetting {
	setHeading(): this {
		this.settingEl.classList.add("setting-item-heading");
		return this;
	}
	private input(tag: "input" | "textarea", type: string, fill: (c: any) => unknown): this {
		const inputEl = (this.controlEl as any).createEl(tag) as HTMLInputElement;
		if (tag === "input") inputEl.type = type;
		const c = {
			inputEl,
			setValue: (v: string) => ((inputEl.value = v), c),
			setPlaceholder: (v: string) => ((inputEl.placeholder = v), c),
			onChange: (fn: (v: string) => unknown) => (inputEl.addEventListener("input", () => void fn(inputEl.value)), c),
		};
		fill(c);
		return this;
	}
	addText(fill: (c: any) => unknown): this {
		return this.input("input", "text", fill);
	}
	addTextArea(fill: (c: any) => unknown): this {
		return this.input("textarea", "", fill);
	}
	addToggle(fill: (c: any) => unknown): this {
		const box = (this.controlEl as any).createEl("input", { cls: "checkbox-container" }) as HTMLInputElement;
		box.type = "checkbox";
		const c = {
			toggleEl: box,
			setValue: (v: boolean) => ((box.checked = v), c),
			onChange: (fn: (v: boolean) => unknown) => (box.addEventListener("change", () => void fn(box.checked)), c),
		};
		fill(c);
		return this;
	}
	addSlider(fill: (c: any) => unknown): this {
		const sliderEl = (this.controlEl as any).createEl("input") as HTMLInputElement;
		sliderEl.type = "range";
		const c = {
			sliderEl,
			setLimits: (min: number, max: number, step: number) => (Object.assign(sliderEl, { min: String(min), max: String(max), step: String(step) }), c),
			setValue: (v: number) => ((sliderEl.value = String(v)), c),
			onChange: (fn: (v: number) => unknown) => (sliderEl.addEventListener("change", () => void fn(Number(sliderEl.value))), c),
			setDynamicTooltip: () => c,
		};
		fill(c);
		return this;
	}
	addButton(fill: (b: any) => unknown): this {
		return super.addButton((b: any) => {
			b.setDisabled = (on: boolean) => ((b.buttonEl.disabled = on), b);
			b.setWarning = () => (b.buttonEl.classList.add("mod-warning"), b);
			b.setTooltip = (text: string) => (b.buttonEl.setAttribute("aria-label", text), b);
			fill(b);
		});
	}
	addDropdown(fill: (d: any) => unknown): this {
		return super.addDropdown((d: any) => {
			d.addOption = (value: string, text: string) => (d.selectEl.createEl("option", { value, text }), d);
			fill(d);
		});
	}
}

export class PluginSettingTab {
	containerEl = document.createElement("div");
	/** How often the plugin asked Obsidian 1.13+ to draw its rows again. */
	updates = 0;
	constructor(
		public app: any,
		public plugin: any,
	) {}
	update(): void {
		this.updates++;
	}
	refreshDomState(): void {}
	/** The page is left or the settings are closed. */
	hide(): void {}
}

/** What an event registration or an interval leaves behind, undone when its owner is unloaded or closed. */
class Component {
	private cleanups: (() => void)[] = [];
	register(fn: () => void): void {
		this.cleanups.push(fn);
	}
	registerEvent(ref: { off?: () => void } | undefined): void {
		if (ref?.off) this.cleanups.push(ref.off);
	}
	registerDomEvent(el: EventTarget, type: string, fn: (e: any) => void, options?: boolean | AddEventListenerOptions): void {
		el.addEventListener(type, fn, options);
		this.cleanups.push(() => el.removeEventListener(type, fn, options));
	}
	registerInterval(id: number): number {
		this.cleanups.push(() => window.clearInterval(id));
		return id;
	}
	cleanUp(): void {
		for (const fn of this.cleanups.splice(0).reverse()) fn();
	}
}

export interface FakeCommand {
	id: string;
	name: string;
	callback?: () => unknown;
	checkCallback?: (checking: boolean) => boolean | void;
	editorCallback?: (editor: any, ctx: any) => unknown;
	editorCheckCallback?: (checking: boolean, editor: any, ctx: any) => boolean | void;
	hotkeys?: unknown;
}

/** The plugin's base class: keeps what the plugin registers, so a test can look at it and use it. */
export class Plugin extends Component {
	commands = new Map<string, FakeCommand>();
	views = new Map<string, (leaf: any) => ItemView>();
	hoverSources: string[] = [];
	ribbon: { icon: string; title: string; click: () => unknown }[] = [];
	settingTabs: PluginSettingTab[] = [];
	statusBars: HTMLElement[] = [];
	/** data.json, as text: what was saved and nothing that only shares an object with it. */
	data: string | null = null;
	constructor(
		public app: any,
		public manifest: any,
	) {
		super();
	}
	addCommand(c: FakeCommand): FakeCommand {
		if (this.commands.has(c.id)) throw new Error(`the command ${c.id} is there twice`);
		this.commands.set(c.id, c);
		return c;
	}
	removeCommand(id: string): void {
		this.commands.delete(id);
	}
	registerView(type: string, make: (leaf: any) => ItemView): void {
		this.views.set(type, make);
		this.app.workspace.views.set(type, make);
		// The panels are closed when the plugin is unloaded, in the order of what it registered (the last first).
		this.register(() => this.app.closeViews(type));
	}
	registerMarkdownPostProcessor(run: (el: HTMLElement, ctx: any) => unknown, order = 0): void {
		const p = { run, order };
		postProcessors.push(p);
		this.register(() => postProcessors.splice(postProcessors.indexOf(p), 1));
	}
	registerHoverLinkSource(id: string): void {
		this.hoverSources.push(id);
	}
	addRibbonIcon(icon: string, title: string, click: () => unknown): HTMLElement {
		this.ribbon.push({ icon, title, click });
		return document.createElement("div");
	}
	addSettingTab(tab: PluginSettingTab): void {
		this.settingTabs.push(tab);
	}
	addStatusBarItem(): HTMLElement {
		const el = document.createElement("div");
		this.statusBars.push(el);
		return el;
	}
	/** As Obsidian does it: null without a file, undefined (and a line in the console) for one that is not JSON. */
	async loadData(): Promise<unknown> {
		if (this.data === null) return null;
		try {
			return JSON.parse(this.data);
		} catch {
			return undefined;
		}
	}
	async saveData(data: unknown): Promise<void> {
		this.data = JSON.stringify(data);
	}
	onunload(): void {}
	/** What Obsidian does when the plugin is switched off: what was registered last is undone first, and `onunload` comes at the end. */
	unload(): void {
		this.cleanUp();
		this.onunload();
	}
}

export class ItemView extends ShimItemView {
	private readonly component = new Component();
	registerEvent(ref?: any): void {
		this.component.registerEvent(ref);
	}
	register(fn?: any): void {
		this.component.register(fn);
	}
	cleanUp(): void {
		this.component.cleanUp();
	}
}

export class TAbstractFile {
	path = "";
	name = "";
}
export class TFolder extends TAbstractFile {
	constructor(path: string) {
		super();
		this.path = path;
		this.name = path.split("/").pop() ?? "";
	}
	/** The vault of the test (`FakeApp`) fills this in. */
	children: TAbstractFile[] = [];
}
export class TFile extends TAbstractFile {
	basename = "";
	extension = "";
	parent: TFolder | null = null;
	stat = { mtime: 0, ctime: 0, size: 0 };
}
export class FileSystemAdapter {
	getBasePath(): string {
		return "C:\\Users\\tester\\Secret Vault";
	}
}

/** A markdown editor over a note of the vault; positions are `{ line, ch }`, as Obsidian's are. */
export class FakeEditor {
	private from = 0;
	private to = 0;
	constructor(
		private readText: () => string,
		private writeText: (text: string) => void,
	) {}
	/** Selects the first place `text` stands at; with "" the cursor goes to the end. */
	select(text: string): void {
		const at = text ? this.readText().indexOf(text) : this.readText().length;
		if (at < 0) throw new Error(`"${text}" is not in the note`);
		this.from = at;
		this.to = at + text.length;
	}
	/** Selects what stands at a place: one of two equal lines. */
	selectAt(from: number, length: number): void {
		this.from = from;
		this.to = from + length;
	}
	getSelection(): string {
		return this.readText().slice(this.from, this.to);
	}
	getValue(): string {
		return this.readText();
	}
	posToOffset(at: { line: number; ch: number }): number {
		return this.readText().split("\n").slice(0, at.line).reduce((n, l) => n + l.length + 1, 0) + at.ch;
	}
	replaceSelection(text: string): void {
		const all = this.readText();
		this.writeText(all.slice(0, this.from) + text + all.slice(this.to));
		this.from = this.to = this.from + text.length;
	}
	getCursor(which: "from" | "to" = "to"): { line: number; ch: number } {
		const before = this.readText().slice(0, which === "from" ? this.from : this.to).split("\n");
		return { line: before.length - 1, ch: before[before.length - 1].length };
	}
	replaceRange(text: string, at: { line: number; ch: number }): void {
		const all = this.readText();
		const offset = all.split("\n").slice(0, at.line).reduce((n, l) => n + l.length + 1, 0) + at.ch;
		this.writeText(all.slice(0, offset) + text + all.slice(offset));
	}
}
export class MarkdownView {
	mode: "source" | "preview" = "source";
	/** The whole text with what was typed a moment ago, which Obsidian has not put into the file yet. */
	typed: string | null = null;
	constructor(
		public file: TFile | null,
		public editor: FakeEditor,
		private write: (text: string) => void = () => undefined,
	) {}
	async save(): Promise<void> {
		const text = this.typed;
		this.typed = null;
		if (text !== null) this.write(text);
	}
	getMode(): string {
		return this.mode;
	}
}

/** A menu that keeps what was put into it. */
export class MenuItem {
	title = "";
	submenu: Menu | null = null;
	private run: () => unknown = () => undefined;
	setTitle(title: string): this {
		this.title = title;
		return this;
	}
	setIcon(): this {
		return this;
	}
	onClick(run: () => unknown): this {
		this.run = run;
		return this;
	}
	setSubmenu(): Menu {
		return (this.submenu = new Menu());
	}
	click(): void {
		this.run();
	}
}
export class Menu {
	items: MenuItem[] = [];
	addItem(fill: (item: MenuItem) => unknown): this {
		const item = new MenuItem();
		this.items.push(item);
		fill(item);
		return this;
	}
}

export function getAllTags(cache: { tags?: { tag: string }[]; frontmatter?: Record<string, unknown> }): string[] {
	const own = cache.frontmatter?.tags;
	return [...(cache.tags ?? []).map((t) => t.tag), ...(Array.isArray(own) ? own.map((t) => `#${t}`) : [])];
}
export function debounce<T extends (...a: never[]) => void>(fn: T): T {
	return fn;
}
