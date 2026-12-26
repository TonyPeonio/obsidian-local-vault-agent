import { diffLines } from "diff";

export interface DiffLine {
	type: "add" | "remove" | "same";
	text: string;
	/** The part of the change this line belongs to (see `DiffPiece`); none for a line that stays. */
	part?: number;
}

/**
 * Both texts are cut at the same places into pieces, to the letter: all `before` one after the
 * other are the old text, all `after` the new one. Neighbouring changed lines are one piece, a part
 * of the change, and between two parts there is always at least one line that stays.
 */
export interface DiffPiece {
	before: string;
	after: string;
	/** Which part of the change it is, counted from 0; none where nothing changes. */
	part?: number;
	added: number;
	removed: number;
}

export interface DiffSummary {
	lines: DiffLine[];
	added: number;
	removed: number;
	pieces: DiffPiece[];
	/** How many of the pieces are parts of the change. */
	parts: number;
	/** Of the lines that were asked for (`always`), by their number in the new text, the one shown for it. */
	asked: Map<number, DiffLine>;
}

/** After this many milliseconds a diff that is as short as can be is given up: a clean-up can change every line of a long table, and nothing else works meanwhile. */
const DIFF_MS = 500;

/** Between two lines that stay, a shortest diff is looked for up to this many changed lines. */
const GAP_LINES = 100;

type Changed = { value: string; added: boolean; removed: boolean };

/** The places of the lines that are in both texts once, and of these as many as come in the same order in both. */
function anchors(a: string[], b: string[]): [number, number][] {
	const places = (lines: string[]) => {
		const at = new Map<string, number>();
		lines.forEach((line, i) => at.set(line, at.has(line) ? -1 : i));
		return at;
	};
	const inB = places(b);
	const pairs: [number, number][] = [];
	for (const [line, i] of places(a)) {
		const j = inB.get(line) ?? -1;
		if (i >= 0 && j >= 0) pairs.push([i, j]);
	}
	// The longest run of them that goes forward in both: for each length the run that ends earliest, and for each pair the one before it.
	const ends: number[] = [];
	const back: number[] = [];
	pairs.forEach(([, j], k) => {
		let [low, high] = [0, ends.length];
		while (low < high) {
			const mid = (low + high) >> 1;
			if (pairs[ends[mid]][1] < j) low = mid + 1;
			else high = mid;
		}
		back[k] = low > 0 ? ends[low - 1] : -1;
		ends[low] = k;
	});
	const run: [number, number][] = [];
	for (let k = ends.length ? ends[ends.length - 1] : -1; k >= 0; k = back[k]) run.push(pairs[k]);
	return run.reverse();
}

/**
 * In place of a shortest diff that takes too long: the lines that are there once stay where they are,
 * and what is between two of them is compared by itself. As true as a shorter diff, only longer now
 * and then. A hundred small changes all over a long note stay a hundred small changes.
 */
function roughDiff(before: string, after: string): Changed[] {
	const [a, b] = [before, after].map((text) => text.match(/[^\n]*\n|[^\n]+$/g) ?? []);
	const out: Changed[] = [];
	let [i, j] = [0, 0];
	for (const [x, y] of [...anchors(a, b), [a.length, b.length]]) {
		const gap = [a.slice(i, x), b.slice(j, y)];
		out.push(...(diffLines(gap[0].join(""), gap[1].join(""), { maxEditLength: GAP_LINES }) ?? betweenEnds(gap[0], gap[1])));
		if (x < a.length) out.push({ value: a[x], added: false, removed: false });
		[i, j] = [x + 1, y + 1];
	}
	return out;
}

/** What stays at the beginning and at the end, and all between as taken out and put in. */
function betweenEnds(a: string[], b: string[]): Changed[] {
	let from = 0;
	while (from < a.length && from < b.length && a[from] === b[from]) from++;
	let same = 0;
	while (same < a.length - from && same < b.length - from && a[a.length - 1 - same] === b[b.length - 1 - same]) same++;
	const part = (lines: string[], added: boolean, removed: boolean) => ({ value: lines.join(""), added, removed });
	return [part(a.slice(0, from), false, false), part(a.slice(from, a.length - same), false, true), part(b.slice(from, b.length - same), true, false), part(a.slice(a.length - same), false, false)];
}

/**
 * Line diff with unchanged context collapsed to `context` lines around each change. After `ms` it is content with one that is
 * not the shortest. `always`: lines of the new text, by their number, that are shown although nothing changes there.
 */
export function computeDiff(before: string, after: string, context = 3, ms = DIFF_MS, always: ReadonlySet<number> = new Set()): DiffSummary {
	const parts = diffLines(before, after, { timeout: ms }) ?? roughDiff(before, after);
	const all: DiffLine[] = [];
	const pieces: DiffPiece[] = [];
	const asked = new Map<number, DiffLine>();
	/** Notes a line of the new text when it is one of those. */
	const place = (line: DiffLine) => {
		if (always.has(now)) asked.set(now, line);
		now++;
		all.push(line);
	};
	let now = 0;
	let changes = 0;
	let added = 0;
	let removed = 0;
	for (const part of parts) {
		const lines = part.value.replace(/\n$/, "").split("\n");
		if (part.value === "") continue;
		let piece = pieces[pieces.length - 1];
		if (!part.added && !part.removed) {
			if (!piece || piece.part !== undefined) pieces.push((piece = { before: "", after: "", added: 0, removed: 0 }));
			piece.before += part.value;
			piece.after += part.value;
			for (const text of lines) place({ type: "same", text });
			continue;
		}
		if (piece?.part === undefined) pieces.push((piece = { before: "", after: "", part: changes++, added: 0, removed: 0 }));
		for (const text of lines) {
			if (part.added) place({ type: "add", text, part: piece.part });
			else all.push({ type: "remove", text, part: piece.part });
		}
		if (part.added) {
			piece.after += part.value;
			piece.added += lines.length;
			added += lines.length;
		} else {
			piece.before += part.value;
			piece.removed += lines.length;
			removed += lines.length;
		}
	}

	// Collapse long runs of unchanged lines.
	const keep = new Array<boolean>(all.length).fill(false);
	const shown = new Set(asked.values());
	all.forEach((l, i) => {
		if (shown.has(l)) for (let j = Math.max(0, i - 1); j <= Math.min(all.length - 1, i + 1); j++) keep[j] = true;
		if (l.type !== "same") {
			for (let j = Math.max(0, i - context); j <= Math.min(all.length - 1, i + context); j++) {
				keep[j] = true;
			}
		}
	});
	const lines: DiffLine[] = [];
	let skipping = 0;
	all.forEach((l, i) => {
		if (keep[i]) {
			if (skipping > 0) {
				lines.push({ type: "same", text: `… ${skipping} unchanged line${skipping === 1 ? "" : "s"} …` });
				skipping = 0;
			}
			lines.push(l);
		} else {
			skipping++;
		}
	});
	if (skipping > 0) {
		lines.push({ type: "same", text: `… ${skipping} unchanged line${skipping === 1 ? "" : "s"} …` });
	}
	return { lines, added, removed, pieces, parts: changes, asked };
}

/**
 * Replace `oldText` in `content`. Returns the new content, or an error string explaining
 * why the edit is ambiguous or impossible. Tries an exact match first, then a
 * whitespace-tolerant match so small indentation differences from the model don't fail.
 */
export function applyTextEdit(
	content: string,
	oldText: string,
	newText: string,
	replaceAll = false,
): { ok: true; content: string; count: number } | { ok: false; error: string } {
	if (!oldText) return { ok: false, error: "old_text must not be empty" };

	let count = countOccurrences(content, oldText);
	let needle = oldText;
	if (count === 0) {
		const relaxed = findRelaxed(content, oldText);
		if (relaxed) {
			needle = relaxed;
			count = countOccurrences(content, needle);
		}
	}
	if (count === 0) {
		return {
			ok: false,
			error:
				"old_text was not found in the note. Read the note again and copy the exact text you want to replace.",
		};
	}
	if (count > 1 && !replaceAll) {
		return {
			ok: false,
			error: `old_text occurs ${count} times. Include more surrounding context so it is unique, or set replace_all to true.`,
		};
	}
	const out = replaceAll ? content.split(needle).join(newText) : content.replace(needle, () => newText);
	return { ok: true, content: out, count: replaceAll ? count : 1 };
}

function countOccurrences(haystack: string, needle: string): number {
	let count = 0;
	let idx = 0;
	while ((idx = haystack.indexOf(needle, idx)) >= 0) {
		count++;
		idx += needle.length;
	}
	return count;
}

/** Find a region of `content` equal to `oldText` modulo trailing whitespace per line. */
function findRelaxed(content: string, oldText: string): string | null {
	const wanted = oldText.split("\n").map((l) => l.trimEnd());
	const lines = content.split("\n");
	for (let i = 0; i + wanted.length <= lines.length; i++) {
		let match = true;
		for (let j = 0; j < wanted.length; j++) {
			if (lines[i + j].trimEnd() !== wanted[j]) {
				match = false;
				break;
			}
		}
		if (match) return lines.slice(i, i + wanted.length).join("\n");
	}
	return null;
}
