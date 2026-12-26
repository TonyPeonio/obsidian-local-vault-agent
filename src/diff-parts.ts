import type { DiffPiece } from "./diff";
import type { TakenParts } from "./types";

/**
 * Taking some parts of a change and leaving the others out. Pure: what the diff dialog shows and
 * asks is in approval-modal.ts, what is written in the tools. The one rule here is that the result
 * is made of the pieces the dialog showed, letter for letter: no line is worked out anew.
 */

/** Which parts of one change are taken; all of them at first. */
export class PartChoice {
	/** The parts of the change, by their number. */
	readonly parts: DiffPiece[];
	private left = new Set<number>();

	private constructor(private pieces: DiffPiece[]) {
		this.parts = pieces.filter((p) => p.part !== undefined);
	}

	/** Null when there is nothing to choose: one part is taken or refused as a whole. Also when the pieces are not exactly the two texts, for then a choice of them would be something else than what is shown. */
	static of(pieces: DiffPiece[], before: string, after: string): PartChoice | null {
		const choice = new PartChoice(pieces);
		if (choice.parts.length < 2) return null;
		return pieces.map((p) => p.before).join("") === before && pieces.map((p) => p.after).join("") === after ? choice : null;
	}

	get count(): number {
		return this.parts.length;
	}

	get taken(): number {
		return this.parts.length - this.left.size;
	}

	take(part: number, on: boolean): void {
		if (on) this.left.delete(part);
		else this.left.add(part);
	}

	/** The note with the ticked parts only. */
	text(): string {
		return this.pieces.map((p) => (p.part !== undefined && this.left.has(p.part) ? p.before : p.after)).join("");
	}

	/** How many lines the ticked parts add and take out. */
	lines(): { added: number; removed: number } {
		const taken = this.parts.filter((_, i) => !this.left.has(i));
		return { added: taken.reduce((n, p) => n + p.added, 0), removed: taken.reduce((n, p) => n + p.removed, 0) };
	}

	result(): TakenParts {
		return { text: this.text(), count: this.count, leftOut: this.parts.filter((_, i) => this.left.has(i)).map(({ before, after }) => ({ before, after })) };
	}
}

/** So many of the parts left out are quoted to the model, and so much of each: enough to know them again. */
const QUOTED = 5;
const QUOTED_CHARS = 120;

function quoted(text: string): string {
	const words = text.replace(/\s+/g, " ").trim();
	if (!words) return "an empty line";
	return `"${words.length > QUOTED_CHARS ? `${words.slice(0, QUOTED_CHARS)}…` : words}"`;
}

/**
 * What the model is told in place of a tool's usual result when the user left parts out. The usual
 * one ("3 replacements applied") would not be true, and the model would tell the user so.
 */
export function partlyWritten(path: string, taken: TakenParts): string {
	const { count, leftOut } = taken;
	const one = leftOut.length === 1;
	const rows = leftOut.slice(0, QUOTED).map(({ before, after }) => (!before ? `- not added: ${quoted(after)}` : !after ? `- not taken out: ${quoted(before)}` : `- still ${quoted(before)}, not ${quoted(after)}`));
	if (leftOut.length > QUOTED) rows.push(`- and ${leftOut.length - QUOTED} more`);
	return `Changed ${path}, but not all of it: in the approval dialog the user left out ${leftOut.length} of the ${count} parts of this change. The other ${count - leftOut.length === 1 ? "one is" : `${count - leftOut.length} are`} written. Do not make the part${one ? "" : "s"} left out again, or a variant of ${one ? "it" : "them"}, and do not say ${one ? "it was" : "they were"} made. Left out:\n${rows.join("\n")}`;
}
