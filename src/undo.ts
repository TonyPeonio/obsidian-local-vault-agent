import { applyPatch, structuredPatch } from "diff";
import type { ApprovalRequest, ChangeRecord, VaultAccess } from "./types";

/** Records kept in the change history (oldest are dropped first). */
export const MAX_HISTORY = 300;
/** ...and the characters they may hold, the texts before and after the changes together: the file is read at the start and written whole after every change. */
export const MAX_HISTORY_CHARS = 20_000_000;

/**
 * Every approved write is recorded here with the content it replaced, so the user can take a
 * change back after the fact. The plugin saves it to `history.json` in its folder, so the change
 * history and its Undo buttons survive a restart. Undone changes stay in the list, marked.
 * Pure: Obsidian-free, tested against the fake vault.
 */
export class UndoStack {
	private changes: ChangeRecord[] = [];
	private nextId = 1;
	private listeners = new Set<() => void>();
	/** The last number given out in each chat (see `nextTurn`): what it was given for may still be about to change its first note. */
	private given = new Map<string | undefined, number>();

	constructor(
		private max = MAX_HISTORY,
		private maxChars = MAX_HISTORY_CHARS,
	) {}

	/**
	 * The number for the changes of a message, or of anything else that is taken back as one: larger
	 * than every number of the chat so far. The length of the conversation alone is not: it falls when
	 * the conversation is cut to fit the model's window, and a number that came twice made "undo every
	 * change from the last message" take back an older message's as well.
	 */
	nextTurn(chat: string | undefined, atLeast = 0): number {
		let turn = Math.max(atLeast, (this.given.get(chat) ?? -1) + 1);
		for (const c of this.changes) if (c.chat === chat && c.turn >= turn) turn = c.turn + 1;
		this.given.set(chat, turn);
		return turn;
	}

	push(change: Omit<ChangeRecord, "id">): ChangeRecord {
		const record: ChangeRecord = { ...change, id: this.nextId++ };
		this.changes.push(record);
		this.dropOldest();
		this.emit();
		return record;
	}

	/** Lets go of the oldest changes, each as a whole, while there are too many or they are too large; never of the newest, however large it is. */
	private dropOldest(): void {
		let from = this.changes.length - 1;
		const size = (at: number) => this.changes[at].before.length + this.changes[at].after.length;
		for (let left = this.maxChars; from >= 0; from--) {
			left -= size(from);
			if (this.changes.length - from > this.max || (left < 0 && from < this.changes.length - 1)) break;
		}
		if (from >= 0) this.changes.splice(0, from + 1);
	}

	/** Replaces the history with saved records (from `toJSON`). */
	load(records: unknown): void {
		if (!Array.isArray(records)) {
			this.nextId = this.nextFree();
			return;
		}
		this.changes = records.filter((r): r is ChangeRecord => {
			const c = r as Partial<ChangeRecord> | null;
			return !!c && typeof c.id === "number" && typeof c.path === "string" && typeof c.before === "string" && typeof c.after === "string";
		});
		this.dropOldest();
		this.nextId = this.nextFree();
		this.emit();
	}

	/** The history for saving: attachment bytes are left out (too large for JSON). */
	toJSON(): ChangeRecord[] {
		return this.changes.map((c) => (c.binary ? { ...c, binary: undefined } : c));
	}

	markUndone(id: number, time = Date.now()): void {
		const c = this.byId(id);
		if (!c || c.undone) return;
		c.undone = time;
		this.emit();
	}

	/**
	 * A note has another name or folder now: what was changed in it is taken back there. (A move says itself from where
	 * to where, and what was deleted comes back to its own place.)
	 */
	renamed(from: string, to: string): void {
		const there = this.changes.filter((c) => c.path === from && c.tool !== "move_note" && c.tool !== "delete_file");
		for (const c of there) c.path = to;
		if (there.length > 0) this.emit();
	}

	get size(): number {
		return this.changes.length;
	}

	/** Oldest first. */
	list(): readonly ChangeRecord[] {
		return this.changes;
	}

	byId(id: number): ChangeRecord | undefined {
		return this.changes.find((c) => c.id === id);
	}

	/** The most recent change that has not been undone. */
	latest(): ChangeRecord | undefined {
		for (let i = this.changes.length - 1; i >= 0; i--) if (!this.changes[i].undone) return this.changes[i];
		return undefined;
	}

	/**
	 * Changes made in one agent turn (of one chat, when given) and not undone, most recent first (the order to revert them in).
	 * What was taken back from its card already is not among them: only when nothing else is left are the undos themselves.
	 */
	forTurn(turn: number, chat?: string): ChangeRecord[] {
		const all = this.changes.filter((c) => c.turn === turn && !c.undone && (chat === undefined || c.chat === chat)).reverse();
		const made = all.filter((c) => !this.takesBack(c));
		return made.length > 0 ? made : all;
	}

	/** Whether this is an undo, and not a change that was made or, by the undo of an undo, made again. */
	private takesBack(change: ChangeRecord): boolean {
		let takes = false;
		for (let c: ChangeRecord | undefined = change; c; ) {
			// (Before 0.18.0 an undo did not say of what it was one.)
			if (c.undoes === undefined) return c.tool === "undo" ? !takes : takes;
			takes = !takes;
			const of: number = c.undoes;
			c = of < c.id ? this.byId(of) : undefined;
		}
		return takes;
	}

	/** Nothing is known of earlier changes: the numbers go on above any that an old chat still names, or a button in it would take back a new change. */
	private nextFree(): number {
		return this.changes.length > 0 ? this.changes.reduce((m, c) => Math.max(m, c.id), 0) + 1 : Date.now();
	}

	remove(id: number): void {
		const before = this.changes.length;
		this.changes = this.changes.filter((c) => c.id !== id);
		if (this.changes.length !== before) this.emit();
	}

	onChange(listener: () => void): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	private emit(): void {
		for (const l of this.listeners) l();
	}
}

/** Why a change cannot be undone: nothing left to undo, or the note changed since in a way that overlaps it. */
export class RevertError extends Error {
	constructor(
		message: string,
		readonly kind: "nothing" | "conflict",
	) {
		super(message);
		this.name = "RevertError";
	}
}

/**
 * Takes a change (`before` -> `after`) back out of `current`, the note as it is now. When the note
 * is still exactly `after` that is `before`; when it was edited since, the change is reversed as a
 * patch with exact context, so later edits elsewhere in the note are kept. Null when the later
 * edits overlap the change (a conflict).
 */
export function reverseOnto(current: string, before: string, after: string): string | null {
	return carryOnto(current, after, before);
}

/**
 * The change `from` → `to` carried over onto `current`: `to` when `current` is still `from`, else
 * the change applied as a patch with exact context (null when `current` changed where the change is).
 */
export function carryOnto(current: string, from: string, to: string): string | null {
	if (current === from) return to;
	const patch = structuredPatch("note", "note", from, to, "", "", { context: 2 });
	const out = applyPatch(current, patch, { fuzzFactor: 0 });
	return out === false ? null : out;
}

export interface RevertPlan extends ApprovalRequest {
	apply(): Promise<void>;
}

export function describeChange(change: ChangeRecord): string {
	switch (change.tool) {
		case "create_note":
			return `created ${change.path}`;
		case "delete_file":
			return `deleted ${change.path}`;
		case "move_note":
			return `moved ${change.before} to ${change.after}`;
		case "append_to_note":
			return `appended to ${change.path}`;
		case "add_block_ids":
			return `added block ids to ${change.path}`;
		case "undo":
			return `undid a change to ${change.path}`;
		case "replace_note":
			return `rewrote ${change.path}`;
		default:
			return `edited ${change.path}`;
	}
}

/**
 * Works out what undoing `change` means for the vault as it is *now*, as an approval request
 * (current content → restored content) plus the action that performs it. Throws when there is
 * nothing to undo any more.
 */
export async function planRevert(change: ChangeRecord, vault: VaultAccess): Promise<RevertPlan> {
	const { path } = change;
	const isNote = /\.md$/i.test(path);
	switch (change.tool) {
		case "create_note": {
			if (!vault.exists(path)) throw new RevertError(`${path} no longer exists; nothing to undo.`, "nothing");
			const current = await vault.read(path);
			// Deleting a note that was written to since would lose that writing.
			if (change.after && current !== change.after) throw new RevertError(`${path} was edited after the agent created it; deleting it would lose those edits. Delete it by hand if you want it gone.`, "conflict");
			return {
				tool: "undo",
				path,
				before: current,
				after: "",
				summary: `Undo: delete ${path} (the agent created it)`,
				apply: async () => {
					// The dialog may have been open for long.
					if ((await vault.read(path)) !== current) throw new RevertError(`${path} was changed meanwhile; deleting it would lose that. Undo it again to see the note as it is now.`, "conflict");
					await vault.trash(path);
				},
			};
		}
		case "move_note": {
			const from = change.after;
			const to = change.before;
			const now = vault.fileAt(from);
			if (!now) throw new RevertError(`${from} is no longer there; nothing to undo.`, "nothing");
			const there = vault.fileAt(to);
			// Only the letters' case was changed: it is the same file.
			if (there && there !== now) throw new RevertError(`${to} already exists; cannot move back.`, "conflict");
			return {
				tool: "undo",
				path: from,
				before: from,
				after: to,
				summary: `Undo: move ${from} back to ${to}`,
				apply: () => vault.rename(now, to),
			};
		}
		case "delete_file": {
			if (vault.fileAt(path)) throw new RevertError(`${path} already exists; nothing to undo.`, "nothing");
			if (isNote) {
				return {
					tool: "undo",
					path,
					before: "",
					after: change.before,
					summary: `Undo: restore ${path}`,
					apply: () => vault.create(path, change.before),
				};
			}
			const data = change.binary;
			if (!data) throw new RevertError(`${path} was too large to keep a copy of; restore it from the trash by hand.`, "nothing");
			return {
				tool: "undo",
				path,
				before: "",
				after: `(restore attachment, ${data.byteLength} bytes)`,
				summary: `Undo: restore ${path}`,
				apply: () => vault.createBinary(path, data),
			};
		}
		default: {
			if (!vault.exists(path)) {
				return {
					tool: "undo",
					path,
					before: "",
					after: change.before,
					summary: `Undo: restore ${path}`,
					apply: () => vault.create(path, change.before),
				};
			}
			const current = await vault.read(path);
			if (current === change.before) throw new RevertError(`${path} is already as it was before this change.`, "nothing");
			const restored = reverseOnto(current, change.before, change.after);
			if (restored === null) throw new RevertError(`${path} changed since in a way that overlaps this change, so it cannot be undone automatically. Compare the note with the change in the history and fix it by hand.`, "conflict");
			return {
				tool: "undo",
				path,
				before: current,
				after: restored,
				summary: current === change.after ? `Undo: ${describeChange(change)}` : `Undo: ${describeChange(change)} (later edits kept)`,
				apply: async () => {
					// The note must not have changed while the diff was open.
					if ((await vault.read(path)) !== current) throw new RevertError(`${path} changed while the undo was waiting for approval; try again.`, "conflict");
					await vault.modify(path, restored);
				},
			};
		}
	}
}

/**
 * Of the changes one agent run reported, those still applied, most recent first (the order to revert
 * them in). The records are the ones `UndoStack.push` returned, so `undone` is current; an undo's own
 * record is never among them, unlike `forTurn`, which returns it as the turn's newest change.
 */
export function stillApplied(made: readonly ChangeRecord[]): ChangeRecord[] {
	return made.filter((c) => !c.undone).reverse();
}
