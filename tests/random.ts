/**
 * Made-up inputs for the property tests: the same ones on every run (the numbers come from a seed),
 * so a failure can be repeated. `each` names the seed of the input that failed; put it into
 * `only` of that call to run just that one while looking for the cause.
 */

export class Random {
	private state: number;
	constructor(seed: number) {
		this.state = (seed * 2654435761) >>> 0 || 1;
	}
	/** A whole number from 0 up to, not including, `n`. */
	below(n: number): number {
		// mulberry32
		let x = (this.state = (this.state + 0x6d2b79f5) >>> 0);
		x = Math.imul(x ^ (x >>> 15), x | 1);
		x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
		return ((x ^ (x >>> 14)) >>> 0) % n;
	}
	chance(oneIn: number): boolean {
		return this.below(oneIn) === 0;
	}
	pick<T>(from: readonly T[]): T {
		return from[this.below(from.length)];
	}
	many<T>(min: number, max: number, make: () => T): T[] {
		return Array.from({ length: min + this.below(max - min + 1) }, make);
	}
}

/** (Kept here, because a test can put a clock of its own in its place.) */
const later = setImmediate;

/** Runs `check` on `runs` made-up inputs; the error says which seed failed. */
export async function each(runs: number, check: (r: Random) => unknown, only?: number): Promise<void> {
	for (let seed = only ?? 1; seed <= (only ?? runs); seed++) {
		try {
			await check(new Random(seed));
			// Vitest asks a test file now and then how far it is, and takes a minute without an answer for an error.
			if (seed % 100 === 0) await new Promise((done) => later(done));
		} catch (err) {
			const e = err as Error;
			e.message = `seed ${seed}: ${e.message}`;
			throw e;
		}
	}
}

const WORDS = ["alpha", "motor", "the", "Größe", "日本語", "naïve", "gantry", "3.5", "e.g.", "a", "https://example.org/x?y=1", "[[Note|alias]]", "`code`", "$x$", "#tag", "**bold**", "🙂", "don't", "50%", "end."];

export function sentence(r: Random): string {
	return r.many(1, 14, () => r.pick(WORDS)).join(" ");
}

/** Markdown of every kind a note or an answer has, in odd orders. */
export function markdown(r: Random, blocks = 8): string {
	const block = (): string => {
		switch (r.below(12)) {
			case 0:
				return `${"#".repeat(1 + r.below(6))} ${sentence(r)}`;
			case 1:
				return r.many(1, 5, () => `${r.pick(["- ", "* ", "1. ", "- [ ] ", "  - "])}${sentence(r)}`).join("\n");
			case 2:
				return `${r.pick(["```", "~~~", "````"])}js\nconst a = 1;\n\n# no heading\n${r.pick(["```", "~~~", "````"])}`;
			case 3:
				return `| a | b |\n| --- | :-: |\n${r.many(1, 6, () => `| ${r.pick(WORDS).replace("|", "/")} | ${r.below(99)} |`).join("\n")}`;
			case 4:
				return `> ${sentence(r)}\n> ${sentence(r)}`;
			case 5:
				return `$$\nx = ${r.below(9)}\n\ny\n$$`;
			case 6:
				return "---";
			case 7:
				return `${sentence(r)} ^id${r.below(99)}`;
			default:
				return r.many(1, 4, () => sentence(r)).join(r.pick(["\n", ". ", "  \n"]));
		}
	};
	return r.many(0, blocks, block).join(r.pick(["\n\n", "\n", "\n\n\n"])) + r.pick(["", "\n"]);
}

/** A few lines of a text changed, added or taken out. */
export function edited(r: Random, text: string): string {
	const lines = text.split("\n");
	for (let i = 0; i <= r.below(4); i++) {
		const at = r.below(lines.length + 1);
		if (r.chance(3)) lines.splice(at, 1);
		else if (r.chance(2)) lines.splice(at, 0, sentence(r));
		else if (at < lines.length) lines[at] = sentence(r);
	}
	return lines.join("\n");
}

/** Markdown and HTML torn to pieces and thrown together around a picture at `url`: what a reader of code marks, quotes and tags must not lose its way in. */
/** An address on the host of `url`, or something that only looks like one, in a spelling nobody would think of. */
export function spelled(r: Random, url: string): string {
	const pieces = ["/", "/", "\\", "\\", "https:", "http:", "HTTPS:", "&sol;", "&#47;", "&bsol;", "&#x5c;", "&Tab;", "&#9;", "\t", "&#1;", "https&colon;", "h&#116;tps:", "ht\ttp:", "file:", "%2f", ".", "?", "#", "a", "app:"];
	return r.many(1, 5, () => r.pick(pieces)).join("") + url.replace(/^https?:\/\//, "");
}

export function tangled(r: Random, address: string): string {
	const url = r.chance(3) ? spelled(r, address) : address;
	const pieces = ["![", "]", "[", "(", ")", "](", "][", url, "`", "`", "``", "```", "```js", "~~~", "\n", "\n", "\n\n", "\n\n", "> ", "- ", "1. ", "2. ", "   ", "    ", "\t", " ", "<div>", "</div>", "<pre>", "</pre>", "<!--", "-->", `<img src="${url}">`, `<img src='${url}' `, "<img ", 'alt="', "src=", ">", "/>", "\\", '"', "'", "$", "$$", "%%", "|", "\n|-|-|\n", `\n\n[r]: ${url}\n`, "[r]", "![r]", `![a](${url})`, `![a](${url} "t")`, "![a][r]", "![[n]]", "&#58;", "---", "# ", "<https://a.example/c>", "[x](", "===", "*", "_", "word", "!", '<a title="', "<b>", `<video poster=${url}>`, `<iframe src=${url}>`, "</iframe>", `<div style="background:url(${url})">`, "<script>", "</script>", "\\`", "\\[", "\\]", "<", "= ", "- - -", "* "];
	return `${r.many(3, 16, () => r.pick(pieces)).join("")}![a](${url})`;
}
