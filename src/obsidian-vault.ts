import { App, MarkdownView, TFile, TFolder, getAllTags, normalizePath, type TAbstractFile, type WorkspaceLeaf } from "obsidian";
import { pickEditorTarget, selectionIsInActiveNote, type EditorCandidate } from "./editor-target";
import { isExcluded, isOutside, refusedByExclusion } from "./excluded";
import type { FileInfo, NoteInfo, NoteMetadata, VaultAccess } from "./types";

/** What every refused operation on an excluded path says; it does not confirm that the path exists. */
export function excludedMessage(path: string): string {
	return `"${path}" is inside a folder that is excluded in the plugin's settings: the agent does not read, list, create or change anything there.`;
}

/** The file of the vault at exactly this path, or null. The one place that asks Obsidian for a file by its path: Obsidian also gives those that are not in the vault (`isOutside`). */
export function vaultFile(app: App, path: string): TFile | null {
	const file = app.vault.getFileByPath(normalizePath(path));
	return file && !isOutside(file.path) ? file : null;
}

/**
 * `VaultAccess` backed by the live Obsidian app.
 *
 * The excluded folders are a boundary, enforced here and not only where notes are listed: a path
 * inside one cannot be read, written, created, moved into or out of, or trashed, is reported as not
 * existing, has no metadata, is never named as a backlink, and is not "the open note" even while
 * the user has it open. Tools above this layer cannot forget the rule, because no call gets through.
 * Obsidian's own configuration folder is closed in the same way, and so is everything outside the vault.
 */
export class ObsidianVault implements VaultAccess {
	constructor(
		private app: App,
		private excluded: (path: string) => boolean,
	) {}

	private isExcluded = (path: string): boolean => isOutside(path) || this.excluded(path);

	private guard(path: string): void {
		const normalized = normalizePath(path);
		if (isOutside(normalized)) throw new Error(`"${path}" is not in this vault.`);
		if (refusedByExclusion(normalized, this.isExcluded)) throw new Error(excludedMessage(path));
		// The steps up are taken by the disk, past every comparison above.
		if (normalized.split("/").some((s) => s.trim() === "..")) throw new Error(`"${path}" may not contain "..".`);
		const configDir = this.app.vault.configDir;
		if (configDir && isExcluded(normalized, [configDir])) throw new Error(`The ${configDir} folder is off limits.`);
	}

	listNotes(): NoteInfo[] {
		return this.app.vault
			.getMarkdownFiles()
			.filter((f) => !this.isExcluded(f.path))
			.map((f) => ({
				path: f.path,
				basename: f.basename,
				folder: f.parent?.path === "/" ? "" : (f.parent?.path ?? ""),
				mtime: f.stat.mtime,
				ctime: f.stat.ctime,
				size: f.stat.size,
			}));
	}

	private fileFor(path: string): TFile | null {
		const normalized = normalizePath(path);
		return vaultFile(this.app, normalized) ?? (/\.md$/i.test(normalized) ? null : vaultFile(this.app, normalized + ".md"));
	}

	resolve(pathOrName: string): string | null {
		const cleaned = pathOrName.trim().replace(/\\/g, "/").replace(/^\[\[|\]\]$/g, "").replace(/^\/+/, "");
		if (!cleaned) return null;
		const direct = this.fileFor(cleaned);
		if (direct) return this.isExcluded(direct.path) ? null : direct.path;
		// Fall back to Obsidian's own link resolution (handles bare note names and aliases).
		const linkpath = cleaned.replace(/\.md$/i, "");
		const dest = this.app.metadataCache.getFirstLinkpathDest(linkpath, "");
		if (dest && dest.extension === "md" && !this.isExcluded(dest.path)) return dest.path;
		// Last resort: case-insensitive match on the basename.
		const lower = linkpath.toLowerCase();
		return this.visible(this.app.vault.getMarkdownFiles(), (f) => f.basename.toLowerCase() === lower || f.path.toLowerCase() === lower + ".md");
	}

	/** The path of the first file that fits and is not excluded: one that is does not hide another of its name. */
	private visible(files: TFile[], fits: (file: TFile) => boolean): string | null {
		return files.find((f) => fits(f) && !this.isExcluded(f.path))?.path ?? null;
	}

	exists(path: string): boolean {
		const file = this.fileFor(path);
		return file !== null && !this.isExcluded(file.path);
	}

	async read(path: string): Promise<string> {
		this.guard(path);
		const file = this.fileFor(path);
		if (!file) throw new Error(`Note not found: ${path}`);
		return this.app.vault.cachedRead(file);
	}

	async create(path: string, content: string): Promise<void> {
		this.guard(path);
		const normalized = normalizePath(path);
		await this.ensureFolder(normalized);
		await this.app.vault.create(normalized, content);
	}

	async readBinary(path: string): Promise<ArrayBuffer> {
		this.guard(path);
		const file = vaultFile(this.app, path);
		if (!file) throw new Error(`File not found: ${path}`);
		return this.app.vault.readBinary(file);
	}

	async createBinary(path: string, data: ArrayBuffer): Promise<void> {
		this.guard(path);
		const normalized = normalizePath(path);
		await this.ensureFolder(normalized);
		await this.app.vault.createBinary(normalized, data);
	}

	async rename(path: string, newPath: string): Promise<void> {
		this.guard(path);
		this.guard(newPath);
		const file = this.fileFor(path);
		if (!file) throw new Error(`File not found: ${path}`);
		const target = normalizePath(newPath);
		await this.ensureFolder(target);
		// FileManager.renameFile rewrites links in other notes; Vault.rename would not.
		await this.app.fileManager.renameFile(file, target);
	}

	/** Creates each missing ancestor folder of `normalizedPath` in turn. */
	private async ensureFolder(normalizedPath: string): Promise<void> {
		const folder = normalizedPath.includes("/") ? normalizedPath.slice(0, normalizedPath.lastIndexOf("/")) : "";
		if (!folder || this.app.vault.getFolderByPath(folder)) return;
		let current = "";
		for (const part of folder.split("/")) {
			current = current ? `${current}/${part}` : part;
			if (!this.app.vault.getFolderByPath(current)) await this.app.vault.createFolder(current);
		}
	}

	async modify(path: string, content: string): Promise<void> {
		this.guard(path);
		const file = this.fileFor(path);
		if (!file) throw new Error(`Note not found: ${path}`);
		// `process` serialises against other writers; the content was approved as a whole,
		// so we replace rather than transform.
		await this.app.vault.process(file, () => content);
	}

	listAttachments(): FileInfo[] {
		return this.app.vault
			.getFiles()
			.filter((f) => f.extension.toLowerCase() !== "md" && !this.isExcluded(f.path))
			.map((f) => ({
				path: f.path,
				basename: f.basename,
				extension: f.extension.toLowerCase(),
				folder: f.parent?.path === "/" ? "" : (f.parent?.path ?? ""),
				mtime: f.stat.mtime,
				ctime: f.stat.ctime,
				size: f.stat.size,
			}));
	}

	resolveFile(path: string): string | null {
		const cleaned = path.trim().replace(/\\/g, "/").replace(/^!?\[\[|\]\]$/g, "").replace(/^\/+/, "");
		if (!cleaned) return null;
		const file = vaultFile(this.app, cleaned);
		if (file) return this.isExcluded(file.path) ? null : file.path;
		// Attachments are usually embedded by bare name; let Obsidian resolve that too.
		const dest = this.app.metadataCache.getFirstLinkpathDest(cleaned, "");
		if (dest && !this.isExcluded(dest.path)) return dest.path;
		const name = cleaned.toLowerCase();
		return this.visible(this.app.vault.getFiles(), (f) => f.path.toLowerCase() === name || f.name.toLowerCase() === name);
	}

	fileAt(path: string): string | null {
		const file = vaultFile(this.app, path) ?? this.inAnyCase(path).find((f) => f instanceof TFile);
		return file && !this.isExcluded(file.path) ? file.path : null;
	}

	folderAt(path: string): string | null {
		const folder = this.app.vault.getFolderByPath(normalizePath(path)) ?? this.inAnyCase(path).find((f) => f instanceof TFolder);
		return folder && !this.isExcluded(folder.path) ? folder.path : null;
	}

	/** What stands at this path when small and capital letters are the same: step by step, because it is asked for hundreds of links in a row and a list of all files takes long to make in a large vault. */
	private inAnyCase(path: string): TAbstractFile[] {
		let at: TAbstractFile[] = [this.app.vault.getRoot()];
		for (const step of normalizePath(path).split("/")) {
			const lower = step.toLowerCase();
			at = at.flatMap((f) => (f instanceof TFolder ? f.children.filter((c) => c.name.length === step.length && c.name.toLowerCase() === lower) : []));
		}
		return at;
	}

	private destination(link: string, source: string): TFile | null {
		const target = link.split("#")[0].trim();
		return target ? this.app.metadataCache.getFirstLinkpathDest(target, source) : null;
	}

	linkTarget(link: string, source: string): string | null {
		const file = this.destination(link, source);
		return file && !this.isExcluded(file.path) ? file.path : null;
	}

	leadsToHidden(link: string, source: string): boolean {
		const file = this.destination(link, source);
		return file !== null && this.isExcluded(file.path);
	}

	linkCount(source: string, target: string): number {
		return this.app.metadataCache.resolvedLinks[source]?.[target] ?? 0;
	}

	linkedFromHidden(path: string): boolean {
		const links = this.app.metadataCache.resolvedLinks;
		return Object.keys(links).some((source) => links[source][path] > 0 && this.isExcluded(source));
	}

	hasOwnName(path: string, without: ReadonlySet<string>): boolean {
		const name = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
		return this.app.vault.getFiles().every((f) => f.name.toLowerCase() !== name || f.path === path || without.has(f.path));
	}

	async trash(path: string): Promise<void> {
		this.guard(path);
		const file = this.fileFor(path);
		if (!file) throw new Error(`File not found: ${path}`);
		// Honours the user's "Deleted files" preference (system trash / .trash / permanent).
		await this.app.fileManager.trashFile(file);
	}

	getMetadata(path: string): NoteMetadata {
		const file = this.fileFor(path);
		const empty: NoteMetadata = { tags: [], links: [], backlinks: [], headings: [], frontmatter: {} };
		if (!file || this.isExcluded(file.path)) return empty;
		const cache = this.app.metadataCache.getFileCache(file);
		if (!cache) return empty;
		const tags = Array.from(new Set(getAllTags(cache) ?? []));
		const links = Array.from(
			// Obsidian counts the links in the properties too (`up: "[[Plan]]"`): for the graph, the backlinks and `resolvedLinks`.
			new Set([...(cache.links ?? []), ...(cache.embeds ?? []), ...(cache.frontmatterLinks ?? [])].map((l) => l.link)),
		);
		const headings = (cache.headings ?? []).map((h) => `${"#".repeat(h.level)} ${h.heading}`);
		const backlinks = this.backlinksOf(file.path);
		const frontmatter: Record<string, unknown> = {};
		if (cache.frontmatter) {
			for (const [k, v] of Object.entries(cache.frontmatter)) {
				if (k !== "position") frontmatter[k] = v;
			}
		}
		return { tags, links, backlinks, headings, frontmatter };
	}

	private backlinkMap: Map<string, string[]> | null = null;
	private backlinkMapAt = 0;

	/**
	 * Notes linking to `path`, from a reverse map of Obsidian's resolved links that is rebuilt at most
	 * once a second. Scanning every note's links for each note asked about made anything that looks
	 * at the whole vault (the outline in the system prompt, the gardener) quadratic: seconds at 2,000
	 * notes, minutes at 50,000.
	 */
	private backlinksOf(path: string): string[] {
		const now = Date.now();
		if (!this.backlinkMap || now - this.backlinkMapAt > 1000) {
			const map = new Map<string, string[]>();
			const resolved = this.app.metadataCache.resolvedLinks;
			for (const source of Object.keys(resolved)) {
				// A note in an excluded folder is not named anywhere, not even as "links here".
				if (this.isExcluded(source)) continue;
				for (const target of Object.keys(resolved[source])) {
					// "[[#Heading]]" is a link within the note.
					if (target === source) continue;
					const list = map.get(target);
					if (list) list.push(source);
					else map.set(target, [source]);
				}
			}
			this.backlinkMap = map;
			this.backlinkMapAt = now;
		}
		return this.backlinkMap.get(path)?.slice() ?? [];
	}

	getActiveNotePath(): string | null {
		const file = this.app.workspace.getActiveFile();
		return file && file.extension === "md" && !this.isExcluded(file.path) ? file.path : null;
	}

	getActiveFilePath(): string | null {
		const file = this.app.workspace.getActiveFile();
		return file && !this.isExcluded(file.path) ? file.path : null;
	}

	getSelection(): string | null {
		// Asked for while the user is typing in the chat, so the focused view is the chat, not the note.
		const view = findEditorView(this.app);
		// It is reported together with the active note, so it has to be a selection in that note.
		if (!view || !selectionIsInActiveNote(view.file?.path ?? null, this.getActiveNotePath())) return null;
		// Text selected in an excluded note stays there.
		if (view.file && this.isExcluded(view.file.path)) return null;
		const sel = view.editor?.getSelection();
		return sel && sel.length > 0 ? sel : null;
	}
}

/**
 * The markdown editor the user means when they act from the chat panel: the focused one, else the
 * one they were last in, else one showing the active note (see `pickEditorTarget`).
 */
export function findEditorView(app: App): MarkdownView | null {
	const ws = app.workspace;
	const candidate = (leaf: WorkspaceLeaf | null): EditorCandidate<MarkdownView> | null => (leaf && leaf.view instanceof MarkdownView ? { view: leaf.view, path: leaf.view.file?.path ?? null } : null);
	const active = ws.getActiveFile();
	return pickEditorTarget({
		focused: ws.getActiveViewOfType(MarkdownView),
		recent: candidate(ws.getMostRecentLeaf()),
		open: ws.getLeavesOfType("markdown").map(candidate).filter((c): c is EditorCandidate<MarkdownView> => c !== null),
		activePath: active ? active.path : null,
	});
}
