import { STOP, hasSigns, queryTerms, signsOf, tokenize, wholeWords } from "./search";
import type { Passage } from "./types";

/**
 * The word-matching half of passage search. Embeddings find passages that mean the same as the
 * question; they are weak on exactly the things notes are full of: names, identifiers, numbers,
 * code, a rare term. This index scores every chunk by BM25 over its words, and `fuseKeyed` merges
 * that ranking with the embedding ranking. Pure (no Obsidian, no model), so it is unit-tested and
 * scored by `npm run bench:retrieval`.
 */

/** Words whose one form no rule makes from the other. What French writes "matrice" and "indice" is the same word. */
const IRREGULAR: Record<string, string> = {
	children: "child", men: "man", women: "woman", mice: "mouse", feet: "foot", teeth: "tooth", geese: "goose",
	knives: "knife", wolves: "wolf", shelves: "shelf", halves: "half", loaves: "loaf", thieves: "thief", calves: "calf",
	indices: "index", indice: "index", matrices: "matrix", matrice: "matrix", vertices: "vertex", vertice: "vertex", appendices: "appendix", appendice: "appendix",
	helices: "helix", helice: "helix", vortices: "vortex", codices: "codex", cortices: "cortex",
	criteria: "criterion", phenomena: "phenomenon", quizzes: "quiz", axis: "axe", theses: "thesis",
	// ("Carrie" and "Eddie" are names, see NOT_IN_Y.)
	carries: "carry", eddies: "eddy",
};
const list = (words: string) => new Set(words.split(" "));
/** Words in "s" that are no plural, but may have one in "es". */
const SINGULAR = list("lens canvas alias bias atlas gas chaos iris news series species always perhaps whereas status virus bus campus bonus focus census corpus octopus genius radius chorus circus plus minus surplus cactus apparatus sinus nexus walrus thesis platypus hippopotamus abacus crocus citrus fetus uterus consensus caucus hiatus prospectus eucalyptus lotus syllabus terminus stimulus nucleus");
/** Small words in "s" that would become another word: French "mais" (but) and "mai" (May). Apart from the others: "danse" (dance) is not "dans" (in). */
const SMALL = list("thus mais mois fois puis jamais depuis dans sans sous vers tous nous vous etwas");
/** Names in "ie" that are not the word in "y": "Julie" is not "July". */
const NOT_IN_Y = list("marie julie carrie eddie rosie");

/**
 * The form a word is indexed and looked for by. The singular and the plural have the same one, and
 * nothing else is promised of it: it need not be a word ("cache" and "caches" are "cach"), so
 * nobody is to be shown it (see `wordForms`). Endings only one of the two could have are not guessed at:
 * "-ches" is the plural of "-ch" and of "-che" ("branches", "caches", French "fiches"), so both
 * lose the "e", and no list of words is needed for that in any language. Only plurals, without the damage a full
 * stemmer does to names and code.
 */
export function stem(token: string): string {
	// Of "chess-robots" and "user_ids" the last word is in the plural.
	const joint = Math.max(token.lastIndexOf("-"), token.lastIndexOf("_"), token.lastIndexOf("#"));
	if (joint >= 0) {
		const last = token.slice(joint + 1);
		return token.slice(0, joint + 1) + (/^(?:id|in|on|up|by)s$/.test(last) ? last.slice(0, -1) : stem(last));
	}
	if (Object.hasOwn(IRREGULAR, token)) return IRREGULAR[token];
	if (token.length <= 3 || /[^a-zß-ÿœ]/.test(token) || SINGULAR.has(token) || SMALL.has(token)) return token;
	// "analysis" and "analyses" (and "analyse"), "hypothesis", "crisis", "synopsis".
	if (/(?:[yop]s|cris|oas|phas|enes|.thes)is$/.test(token)) return `${token.slice(0, -2)}e`;
	const one = token.endsWith("s") && !token.endsWith("ss") ? token.slice(0, -1) : token;
	// "bodies" and "body", "movies" and "movie".
	if (/^..+ie$/.test(one)) return NOT_IN_Y.has(one) ? one : `${one.slice(0, -2)}y`;
	const short = one.slice(0, -1);
	if (one.endsWith("e") && short.length > 2 && (/(?:ss|x|zz|tz|sh|ch|o)$/.test(short) || SINGULAR.has(short))) return short;
	return one;
}

/** The words a word is put together from with "-", "_" or "#": "chess-robot" has a note about robots too. None for a date or a number. */
function partsOf(token: string): string[] {
	const parts = token.split(/[-_#]+/);
	return parts.length > 1 && /\p{L}/u.test(token) ? parts.filter((p) => p.length > 1) : [];
}

/** The index terms of a text: lower-cased words and numbers in the form `stem` gives them, and beside a word with a hyphen the words it is made of. */
export function lexTokens(text: string): string[] {
	return tokenize(text).flatMap((t) => [t, ...partsOf(t)]).map(stem);
}

/** The words of a text by the form the index has them in, each as it is first written there (in small letters). */
export function wordForms(text: string): Map<string, string> {
	const out = new Map<string, string>();
	for (const t of tokenize(text)) for (const w of [t, ...partsOf(t)]) if (!out.has(stem(w))) out.set(stem(w), w);
	return out;
}

/** The terms a question is searched by: stop words dropped, in the form `stem` gives them, each once. */
export function lexQueryTerms(query: string): string[] {
	return Array.from(new Set(queryTerms(query).map(stem)));
}

/**
 * Whether a text with these words (`lexTokens`) has a word of a question, in the form
 * `lexQueryTerms` yields it: "chess-robot" also when it writes "chess robot".
 */
export function hasTerm(words: Set<string>, term: string): boolean {
	if (words.has(term)) return true;
	const parts = allParts(term);
	return parts !== null && parts.every((p) => words.has(p));
}

/** The words that together say the same as one made of them, small ones too: "in" and "law" of "in-law". Null when they do not: "mail" is less than "e-mail". */
function allParts(term: string): string[] | null {
	const parts = partsOf(term);
	return parts.length > 1 && parts.length === term.split(/[-_#]+/).length ? parts.map(stem) : null;
}

/**
 * Words that say nothing about a subject, in the form `lexQueryTerms` yields them: what is left of
 * "What can you do?" or "Hello, how are you?" once the stop words are gone. Any vault has a section
 * with "can" and "you" in it; that section does not make the message a question about the notes.
 */
const FILLER = new Set([
	"can", "could", "would", "should", "will", "shall", "may", "might", "must", "you", "your", "we", "our", "they", "them", "their",
	"he", "she", "his", "her", "there", "here", "today", "now", "hello", "hi", "hey", "thank", "thanks", "please", "tell", "show",
	"give", "help", "know", "think", "want", "need", "get", "make", "go", "doing", "done", "been", "being", "am", "im", "if", "so",
	"but", "just", "very", "well", "ok", "okay", "good", "fine", "yes", "no", "don", "doesn", "isn", "ll", "re", "ve",
].map(stem));

/** More words a question can have that are not what it is about: that no note has "explain" or "when" says nothing about the notes. */
const ASKS = new Set([
	"when", "where", "whose", "whom", "why", "than", "then", "these", "those", "some", "such", "each", "every", "other", "more", "most", "much", "many",
	"into", "over", "after", "before", "between", "because", "while", "only", "also", "again", "ever", "already", "still", "both", "either", "same",
	"anything", "something", "everything", "nothing", "anyone", "someone", "everyone", "anywhere", "somewhere",
	"explain", "describe", "summarize", "summarise", "compare", "mention", "mentioned", "remind", "list", "find", "look", "search", "write", "wrote", "said",
].map(stem));

/**
 * The terms of a question that carry meaning: `lexQueryTerms` without the filler words, and without
 * the stop words it falls back to when a message has nothing else ("What do I have?"). Empty for
 * small talk; a passage that has "every word" of such a message has said nothing by it.
 */
export function meaningfulTerms(query: string): string[] {
	return lexQueryTerms(query).filter((t) => !TELLS_NOTHING.has(t));
}

/**
 * More small words, which a question and a note may both have by chance. Apart from the others because only
 * `tellingTerms` asks for them: what is measured (the words called absent, the weak matches) goes by the lists above.
 */
const CHANCE = new Set([
	"got", "gotten", "getting", "say", "saying", "let", "put", "take", "taken", "took", "keep", "kept", "use", "used", "using", "like", "see", "seen",
	"come", "came", "went", "gone", "going", "made", "making", "having", "needed", "wanted", "asked", "tried", "happen", "happened",
	"one", "two", "first", "last", "next", "new", "old", "own", "another", "else", "few", "less", "least", "several", "lot", "way", "thing",
	"never", "always", "often", "sometimes", "usually", "yet", "soon", "later", "earlier", "ago", "since", "until", "during",
	"within", "without", "through", "around", "across", "along", "among", "against", "per", "via", "etc", "too", "quite", "rather", "really", "actually",
	"maybe", "perhaps", "probably", "sure", "able", "even", "though", "although", "however", "nor", "off", "out", "up", "down", "under", "above", "below",
	"him", "its", "itself", "myself", "yourself", "himself", "herself", "ourselves", "themselves", "us", "anybody", "somebody", "nobody", "everybody",
	"didn", "wasn", "weren", "couldn", "wouldn", "shouldn", "hasn", "haven", "hadn", "aren", "cannot",
].map(stem));
/** The same in Chinese and Japanese, where a word is a pair of signs: "什么" (what), and what such a sign makes with its neighbour. */
const CHANCE_SIGNS = /[什么麼怎哪谁誰们們这這的是]|^(?:时候|時候|多少|几个|幾個|没有|沒有|有没|有沒|可以|关于|關於|一个|一個|一些|一下|为何|為何|如何|那个|那個|那些|那里|那裡|还有|還有|知道|告诉|告訴|何が|何を|何で|何時|何処|私の|私は|です|ます|でし|まし|ませ|した|して|する|いる|ある|ない|どこ|いつ|なに|だれ|どれ|どの|どう|これ|それ|あれ|この|その|から|まで|ので|こと|もの|には|では|とは|すか|たか|るか)$/u;

/**
 * The words of a question that tell what it is about, and are no coincidence in a note: `meaningfulTerms` without more
 * of the small ones. For a passage of a note the index lacks, which has nothing but its words to speak for it.
 */
export function tellingTerms(query: string): string[] {
	return meaningfulTerms(query).filter((t) => !ASKS.has(t) && !CHANCE.has(t) && !(hasSigns(t) && CHANCE_SIGNS.test(t)));
}

/** How many letters of a word decide whether the notes have it (see `LexicalIndex.absentWords`). */
const ABSENT_PREFIX = 4;

/** Arabic and Hebrew put "the", "and" and "in" before a word without a space: "البطارية" is in no note that says "بطارية". */
const NO_KNOWN_BEGINNING = /[\p{Script=Arabic}\p{Script=Hebrew}]/u;

/**
 * The beginnings an index term has when a note contains this word of a question, or null for a
 * word that is never called absent: a short one, a number, an identifier, a word whose index
 * form is under four letters, and one of a language in which a word does not begin where its
 * letters do (`NO_KNOWN_BEGINNING`). The index holds plural-stemmed terms, so the word is looked for by
 * its own beginning and by its stem's: "bodies" is indexed as "body", and "logs" as "log", which
 * four letters cannot tell from nothing (before this, "logs" was called absent from a vault full
 * of logs).
 */
function absenceKeys(word: string): string[] | null {
	if (word.length < ABSENT_PREFIX || !/^\p{L}+$/u.test(word) || hasSigns(word) || NO_KNOWN_BEGINNING.test(word)) return null;
	const s = stem(word);
	if (s.length < ABSENT_PREFIX) return null;
	const forms = [word, s];
	// "copy" is "copied" and "copies" elsewhere, and "copied" is "copy".
	for (const f of [word, s]) if (/[^aeiou]y$/.test(f)) forms.push(`${f.slice(0, -1)}i`);
	if (/[^aeiou]ied$/.test(word)) forms.push(`${word.slice(0, -3)}y`);
	return Array.from(new Set(forms.map((f) => f.slice(0, ABSENT_PREFIX))));
}

/**
 * Of `words` (as `LexicalIndex.absentWords` returned them), those that `text` does not contain
 * either, by the same rule. For the notes the index has not read in their current version.
 */
export function absentFrom(words: string[], text: string): string[] {
	if (words.length === 0) return words;
	const starts = new Set<string>();
	for (const t of lexTokens(text)) starts.add(t.slice(0, ABSENT_PREFIX));
	return words.filter((w) => {
		const keys = absenceKeys(w);
		return keys !== null && !keys.some((k) => starts.has(k));
	});
}

export interface LexHit {
	path: string;
	/** Index of the chunk within its note, in the order the chunker produced them. */
	idx: number;
	score: number;
	/** How many of the query's terms the chunk contains. */
	matched: number;
	terms: number;
}

interface LexDoc {
	path: string;
	idx: number;
	len: number;
}

const K1 = 1.2;
const B = 0.75;
/** A term in the note title or heading counts this many times: a section called "Dijkstra" is about Dijkstra. */
const HEADING_WEIGHT = 3;
/** A term's count within one chunk is stored up to this (BM25 is flat long before it). */
const TF_BASE = 32;

/** How many of a note's words its closest notes are looked for by: the ones that say most about it. */
const NEAR_TERMS = 30;
/** Two notes are close by words from this many telling words both have: one is a coincidence. */
const NEAR_SHARED = 2;
/** How many of the words both have are given as the reason. */
const NEAR_REASONS = 4;
/** A note's advantage for having many sections, any of which may have a word, taken back in part. */
const NEAR_LENGTH = 0.2;
/**
 * Words that stand in the same notes say one thing between them, however many they are: "next step",
 * "related project" and "author" of notes made from one template, or the two words of a name. From
 * this overlap of their notes on, each after the first counts for only this share of its weight.
 */
const NEAR_SAME_NOTES = 0.7;
const NEAR_REPEATED = 0.2;
/** Never more words than this are looked up, whatever they turn out to be worth. */
const NEAR_LOOKUPS = 100;
/** A list up to this long is counted through to see how many of its chunks are still there. */
const COUNTED = 5000;

export interface NearHit {
	path: string;
	/** The chunk that has the most of the shared words. */
	idx: number;
	score: number;
	/** The words both have, the weightiest first, in the form `stem` gives them. */
	shared: string[];
}

/** The words that say nothing about a subject, in the form the index has them ("does" is "doe" there). */
const TELLS_NOTHING = new Set([...STOP, ...FILLER].map(stem));

/** The words of a text that say something about its subject, in the form `stem` gives them. Whole ones only: what takes signs one by one does so itself. */
export function tellingWords(text: string): string[] {
	return wholeWords(text).flatMap((t) => [t, ...partsOf(t)]).map(stem).filter((t) => !TELLS_NOTHING.has(t));
}

/** Of a language without spaces: a sign alone, one behind a number ("3月"), and two Hiragana, which are endings and small words. They say as little about a subject as a number does. */
const smallSigns = (term: string) => hasSigns(term) && (signsOf(term).length < 2 || /^\p{Script=Hiragana}+$/u.test(term));

/** Nothing but one such sign: "猫". */
const oneSign = (term: string) => hasSigns(term) && signsOf(term)[0] === term;

/** How many words these are. Two signs are about one, however many pairs they make: "锂电" and "电池" are the one word "锂电池". */
function wordsAmong(terms: string[]): number {
	const signs = new Set(terms.flatMap(signsOf));
	return terms.filter((t) => !hasSigns(t)).length + Math.floor(signs.size / 2);
}

/** The share of the notes in either that are in both. */
function overlap(a: Map<string, number>, b: Map<string, number>): number {
	const [few, many] = a.size < b.size ? [a, b] : [b, a];
	if (few.size < many.size * NEAR_SAME_NOTES) return 0;
	let both = 0;
	for (const k of few.keys()) if (many.has(k)) both++;
	return both / (few.size + many.size - both);
}

export class LexicalIndex {
	/** term → one number per chunk that has it: `docId * TF_BASE + tf` (tf capped), half the memory of a pair. */
	private postings = new Map<string, number[]>();
	private docs: (LexDoc | null)[] = [];
	private byPath = new Map<string, number[]>();
	/**
	 * path → the words a note has outside its chunks: its name, its properties and
	 * its headings (`setFile`'s `rest`). They are not searched or scored; they are there so that
	 * `absentWords` and `hasWord` are about the whole note and not only the text that was chunked.
	 */
	private outside = new Map<string, string[]>();
	/** word → how many notes have it outside their chunks. */
	private outsideWords = new Map<string, number>();
	/** The same by the beginning of the word. */
	private outsideStarts = new Map<string, number>();
	private live = 0;
	private dead = 0;
	private totalLen = 0;

	get size(): number {
		return this.live;
	}

	clear(): void {
		this.postings.clear();
		this.docs = [];
		this.byPath.clear();
		this.outside.clear();
		this.outsideWords.clear();
		this.outsideStarts.clear();
		this.live = 0;
		this.dead = 0;
		this.totalLen = 0;
	}

	has(path: string): boolean {
		return this.byPath.has(path);
	}

	/**
	 * Replace a note's chunks. `title` is the note's name; it and each chunk's heading weigh more than body text.
	 * `rest` is the text of the note that is in no chunk (its properties, a heading with nothing
	 * under it): its words, and the name's, count as present for `absentWords` and `hasWord`, and for nothing else.
	 */
	setFile(path: string, chunks: { heading: string; text: string }[], title = "", rest = ""): void {
		this.remove(path);
		const outside = Array.from(new Set(lexTokens(`${title}\n${rest}`)));
		if (outside.length) this.outside.set(path, outside);
		this.countOutside(outside, 1);
		if (chunks.length === 0) return;
		const ids: number[] = [];
		chunks.forEach((chunk, idx) => {
			const tf = new Map<string, number>();
			let len = 0;
			for (const t of lexTokens(chunk.text)) {
				tf.set(t, (tf.get(t) ?? 0) + 1);
				len++;
			}
			for (const t of lexTokens(`${title} ${chunk.heading}`)) tf.set(t, (tf.get(t) ?? 0) + HEADING_WEIGHT);
			const id = this.docs.length;
			this.docs.push({ path, idx, len: Math.max(1, len) });
			ids.push(id);
			this.totalLen += Math.max(1, len);
			this.live++;
			for (const [term, n] of tf) {
				let list = this.postings.get(term);
				if (!list) this.postings.set(term, (list = []));
				list.push(id * TF_BASE + Math.min(n, TF_BASE - 1));
			}
		});
		this.byPath.set(path, ids);
	}

	private countOutside(words: string[], by: 1 | -1): void {
		const count = (map: Map<string, number>, key: string) => {
			const n = (map.get(key) ?? 0) + by;
			if (n > 0) map.set(key, n);
			else map.delete(key);
		};
		for (const w of words) {
			count(this.outsideWords, w);
			if (w.length >= ABSENT_PREFIX) count(this.outsideStarts, w.slice(0, ABSENT_PREFIX));
		}
	}

	remove(path: string): void {
		this.countOutside(this.outside.get(path) ?? [], -1);
		this.outside.delete(path);
		const ids = this.byPath.get(path);
		if (!ids) return;
		for (const id of ids) {
			const d = this.docs[id];
			if (!d) continue;
			this.totalLen -= d.len;
			this.docs[id] = null;
			this.live--;
			this.dead++;
		}
		this.byPath.delete(path);
		// Removed chunks stay in the posting lists until they outnumber the live ones; then one pass drops them.
		if (this.dead > 1000 && this.dead > this.live) this.compact();
	}

	rename(oldPath: string, newPath: string): void {
		const outside = this.outside.get(oldPath);
		if (outside) {
			this.outside.delete(oldPath);
			this.outside.set(newPath, outside);
		}
		const ids = this.byPath.get(oldPath);
		if (!ids) return;
		this.byPath.delete(oldPath);
		this.byPath.set(newPath, ids);
		for (const id of ids) {
			const d = this.docs[id];
			if (d) d.path = newPath;
		}
	}

	private compact(): void {
		const remap = new Int32Array(this.docs.length).fill(-1);
		const docs: LexDoc[] = [];
		this.docs.forEach((d, id) => {
			if (!d) return;
			remap[id] = docs.length;
			docs.push(d);
		});
		for (const [term, list] of this.postings) {
			const next: number[] = [];
			for (const packed of list) {
				const id = remap[Math.floor(packed / TF_BASE)];
				if (id >= 0) next.push(id * TF_BASE + (packed % TF_BASE));
			}
			if (next.length) this.postings.set(term, next);
			else this.postings.delete(term);
		}
		this.docs = docs;
		this.byPath.clear();
		docs.forEach((d, id) => {
			const ids = this.byPath.get(d.path);
			if (ids) ids.push(id);
			else this.byPath.set(d.path, [id]);
		});
		this.dead = 0;
	}

	/**
	 * The question's words that no note contains, in any form: no indexed word even starts with
	 * the same four letters. "What did I decide about the wheels?" in a vault that never mentions
	 * wheels is answered with passages about everything else in the question, and a small model
	 * reads those as the answer; told that "wheels" appears nowhere, it can say so. Deliberately
	 * cautious: words of four letters or more only (see `absenceKeys`), and "decide" counts as
	 * present when the notes say "decided" or "decision". A word that a note has only in its name,
	 * its properties or a heading with nothing under it is present too (`setFile`'s `rest`): "which
	 * notes are paused?" was told that no note contains "paused" in a vault that keeps
	 * `status: paused` in its properties. True of the notes in this index only: the caller answers
	 * for the notes it has not read yet (`SemanticIndex.absentWords`).
	 */
	absentWords(query: string): string[] {
		if (this.live === 0) return [];
		const words = Array.from(new Set(queryTerms(query))).filter((w) => !TELLS_NOTHING.has(stem(w)) && !ASKS.has(stem(w)) && absenceKeys(w) !== null);
		if (words.length === 0) return [];
		const wanted = new Set(words.flatMap((w) => absenceKeys(w) ?? []));
		const found = new Set<string>();
		for (const start of wanted) if (this.outsideStarts.has(start)) found.add(start);
		if (found.size < wanted.size) {
			for (const [term, list] of this.postings) {
				const start = term.slice(0, ABSENT_PREFIX);
				if (!wanted.has(start) || found.has(start)) continue;
				// A chunk that was removed or replaced stays in the lists until they are compacted: only
				// a live one has the word. Without this a word edited out of its last note, or gone with
				// a deleted note, went on counting as present until the next start.
				if (!list.some((packed) => this.docs[Math.floor(packed / TF_BASE)])) continue;
				if (found.add(start).size === wanted.size) break;
			}
		}
		return words.filter((w) => !(absenceKeys(w) ?? []).some((k) => found.has(k)));
	}

	/**
	 * Whether a note has this word of a question (as `meaningfulTerms` yields it): in its text, its name, its
	 * properties or a heading, and exactly this one, where `absentWords` is content with the same beginning.
	 */
	hasWord(term: string): boolean {
		if (this.outsideWords.has(term)) return true;
		const live = (packed: number) => !!this.docs[Math.floor(packed / TF_BASE)];
		if (this.listOf(term)?.some(live)) return true;
		if (oneSign(term)) return Array.from(this.outsideWords.keys()).some((w) => w.includes(term));
		// "chess-robot" where a section writes "chess robot".
		const [first, ...rest] = (allParts(term) ?? []).map((p) => new Set((this.listOf(p) ?? []).filter(live).map((packed) => Math.floor(packed / TF_BASE))));
		return !!first && Array.from(first).some((id) => rest.every((r) => r.has(id)));
	}

	/**
	 * The question's telling words (`tellingTerms`) that no note has (`hasWord`). For a passage that is let in
	 * by such a word, where a mistake costs one passage more: so names, numbers and short words count, and those
	 * of any language. That the notes lack a word is only said of `absentWords`.
	 */
	lacking(query: string): string[] {
		return tellingTerms(query).filter((t) => !this.hasWord(t));
	}

	/** The chunks that have a word, as `postings` holds them. A sign alone ("猫") stands there within pairs ("黒猫"), and each of them has it. */
	private listOf(term: string): number[] | undefined {
		if (!oneSign(term)) return this.postings.get(term);
		const most = new Map<number, number>();
		for (const [other, list] of this.postings) {
			if (!other.includes(term)) continue;
			for (const packed of list) {
				const id = Math.floor(packed / TF_BASE);
				most.set(id, Math.max(most.get(id) ?? 0, packed % TF_BASE));
			}
		}
		return Array.from(most, ([id, tf]) => id * TF_BASE + tf);
	}

	/** In how many chunks a word is: those that were removed and not yet dropped from its list do not count. Counted, or in a very long list estimated. */
	private liveIn(list: number[]): number {
		if (this.dead === 0) return list.length;
		if (list.length > COUNTED) return Math.round((list.length * this.live) / (this.live + this.dead));
		let n = 0;
		for (const packed of list) if (this.docs[Math.floor(packed / TF_BASE)]) n++;
		return n;
	}

	/**
	 * The notes that have the most telling words in common with a note, best first. `words` are the
	 * note's own (`lexTokens`), each with how often it is used. A word tells more the rarer it is in
	 * the vault, so the words every note has count for nothing in any language, not only in the one
	 * whose stop words are known. The weights and the two limits are reasoned, not measured.
	 */
	near(path: string, words: Map<string, number>, limit: number, skip?: (path: string) => boolean): NearHit[] {
		if (this.live === 0) return [];
		const own = new Set(this.byPath.get(path) ?? []);
		const telling: { term: string; weight: number; list: number[] }[] = [];
		for (const [term, n] of words) {
			if (TELLS_NOTHING.has(term) || /^\d{1,3}$/.test(term) || smallSigns(term)) continue;
			const list = this.postings.get(term);
			const df = list ? this.liveIn(list) : 0;
			if (!list || df === 0) continue;
			const weight = (1 + Math.log(n)) * Math.log(1 + (this.live - df + 0.5) / (df + 0.5));
			telling.push({ term, weight, list });
		}
		telling.sort((x, y) => y.weight - x.weight || (x.term < y.term ? -1 : 1));
		const avgLen = this.totalLen / this.live;
		const notes = new Map<string, { terms: { term: string; score: number }[]; chunks: Map<number, number> }>();
		/** The notes each word so far stands in, one entry for words that stand in the same ones. */
		const seen: Map<string, number>[] = [];
		for (const { term, weight, list } of telling.slice(0, NEAR_LOOKUPS)) {
			if (seen.length >= NEAR_TERMS) break;
			/** The best use of the word in each note: a note does not come closer by repeating it in every section. */
			const best = new Map<string, number>();
			for (const packed of list) {
				const id = Math.floor(packed / TF_BASE);
				const doc = this.docs[id];
				if (!doc || own.has(id)) continue;
				const tf = packed % TF_BASE;
				const s = (weight * tf * (K1 + 1)) / (tf + K1 * (1 - B + (B * doc.len) / avgLen));
				let note = notes.get(doc.path);
				if (!note) notes.set(doc.path, (note = { terms: [], chunks: new Map() }));
				note.chunks.set(id, (note.chunks.get(id) ?? 0) + s);
				if (s > (best.get(doc.path) ?? 0)) best.set(doc.path, s);
			}
			// A word no other note has is no way to another note, and does not use up one of the places.
			if (best.size === 0) continue;
			const repeated = seen.some((other) => overlap(best, other) >= NEAR_SAME_NOTES);
			if (!repeated) seen.push(best);
			for (const [other, score] of best) notes.get(other)?.terms.push({ term, score: repeated ? score * NEAR_REPEATED : score });
		}
		const hits: NearHit[] = [];
		for (const [other, note] of notes) {
			// "E-mail" and the "mail" in it are one word in common.
			const within = new Set(note.terms.flatMap((w) => partsOf(w.term).map(stem)));
			if (within.size > 0) note.terms = note.terms.filter((w) => !within.has(w.term));
			if (note.terms.length < NEAR_SHARED || wordsAmong(note.terms.map((w) => w.term)) < NEAR_SHARED) continue;
			const sections = this.byPath.get(other)?.length ?? 1;
			let id = -1;
			let most = 0;
			for (const [chunk, score] of note.chunks) if (score > most) [id, most] = [chunk, score];
			note.terms.sort((x, y) => y.score - x.score);
			hits.push({
				path: other,
				idx: this.docs[id]?.idx ?? 0,
				score: note.terms.reduce((sum, w) => sum + w.score, 0) / (1 + NEAR_LENGTH * Math.log(sections)),
				shared: note.terms.slice(0, NEAR_REASONS).map((w) => w.term),
			});
		}
		hits.sort((x, y) => y.score - x.score || x.path.localeCompare(y.path));
		const out: NearHit[] = [];
		for (const h of hits) {
			if (out.length >= limit) break;
			if (!skip?.(h.path)) out.push(h);
		}
		return out;
	}

	/**
	 * The chunks that best match the query's words, best first. `textOf` (the chunk's text) lets a
	 * chunk that contains the whole question as a phrase rank above one that only has its words.
	 * `extraTerms` are searched as given, on top of the question's own words (the ISO dates a
	 * question names in words, for one). A note for which `skip` says true takes no place in the
	 * result (a note that is still in the index and no longer in view, see `SemanticIndex.inView`).
	 * `among` are the indexes whose notes say how rare a word is: with the same ones, the scores of several
	 * indexes can be compared.
	 */
	search(query: string, limit: number, textOf?: (path: string, idx: number) => string | undefined, extraTerms: string[] = [], skip?: (path: string) => boolean, among: LexicalIndex[] = [this]): LexHit[] {
		/** The words made of several, by the ones that say the same apart: a note that has all of those has the word. */
		const joined = new Map<string, string[]>();
		const named = lexQueryTerms(query).flatMap((t) => {
			const parts = partsOf(t).filter((p) => !STOP.has(p)).map(stem);
			// One that no note writes this way ("ESP32-C6") is looked for by its parts as well. When they are less than it
			// ("mail" for "e-mail", "law" for "in-laws"), it stays one of the words, or a note about the law would have "every word".
			const written = among.some((lex) => lex.liveIn(lex.postings.get(t) ?? []) > 0);
			if (!written && parts.length > 0 && parts.length === t.split(/[-_#]+/).length) return parts;
			joined.set(t, allParts(t) ?? []);
			return written ? [t] : [t, ...parts];
		});
		const terms = Array.from(new Set([...named, ...extraTerms.map((t) => t.toLowerCase())]));
		if (terms.length === 0 || this.live === 0) return [];
		const live = among.reduce((n, lex) => n + lex.live, 0);
		const avgLen = among.reduce((n, lex) => n + lex.totalLen, 0) / live;
		const acc = new Map<number, { score: number; matched: number }>();
		const add = (id: number, score: number) => {
			const a = acc.get(id);
			if (a) {
				a.score += score;
				a.matched++;
			} else acc.set(id, { score, matched: 1 });
		};
		/** What each chunk that has a term gets for it. */
		const scores = (term: string): Map<number, number> => {
			const out = new Map<number, number>();
			const list = this.listOf(term);
			if (!list) return out;
			const df = among.reduce((n, lex) => n + lex.liveIn((lex === this ? list : lex.listOf(term)) ?? []), 0);
			if (df === 0) return out;
			const idf = Math.log(1 + (live - df + 0.5) / (df + 0.5));
			for (const packed of list) {
				const id = Math.floor(packed / TF_BASE);
				const doc = this.docs[id];
				if (!doc) continue;
				const tf = packed % TF_BASE;
				out.set(id, (idf * tf * (K1 + 1)) / (tf + K1 * (1 - B + (B * doc.len) / avgLen)));
			}
			return out;
		};
		for (const term of terms) {
			const found = scores(term);
			const parts = joined.get(term) ?? [];
			if (parts.length > 0) {
				// A note that writes the word as it was asked for has its parts as well, and so comes before those that only have the parts.
				const [first, ...rest] = parts.map(scores);
				for (const [id, score] of first) {
					if (!rest.every((r) => r.has(id))) continue;
					found.set(id, rest.reduce((sum, r) => sum + (r.get(id) ?? 0), (found.get(id) ?? 0) + score));
				}
			}
			for (const [id, score] of found) add(id, score);
		}
		// A chunk with every term beats one that repeats a single term.
		const hits: LexHit[] = [];
		for (const [id, a] of acc) {
			const doc = this.docs[id] as LexDoc;
			hits.push({ path: doc.path, idx: doc.idx, score: a.score * (0.5 + (0.5 * a.matched) / terms.length), matched: a.matched, terms: terms.length });
		}
		hits.sort((x, y) => y.score - x.score);
		const most = Math.max(limit, 50);
		let top: LexHit[];
		if (!skip) top = hits.slice(0, most);
		else {
			// Asked only about the best hits, in order, until the result is full: not about every note.
			top = [];
			for (const h of hits) {
				if (top.length >= most) break;
				if (!skip(h.path)) top.push(h);
			}
		}
		const phrase = query.trim().toLowerCase().replace(/\s+/g, " ");
		// Three signs are as much of a phrase as six letters.
		if (textOf && phrase.length > (hasSigns(phrase) ? 2 : 5) && terms.length > 1) {
			for (const h of top) {
				const text = textOf(h.path, h.idx);
				if (text && text.toLowerCase().replace(/\s+/g, " ").includes(phrase)) h.score *= 2;
			}
			top.sort((x, y) => y.score - x.score);
		}
		return top.slice(0, limit);
	}
}

/**
 * Reciprocal rank fusion of ranked lists whose entries are identified by `key`. The first list
 * that contains an entry supplies the item that is returned. `weights` scales each list's say
 * (default 1 each).
 */
export function fuseKeyed<T>(lists: { key: string; item: T }[][], limit: number, k = 60, weights: number[] = []): { item: T; fused: number; ranks: (number | undefined)[] }[] {
	const fused = new Map<string, { item: T; fused: number; ranks: (number | undefined)[] }>();
	lists.forEach((list, li) => {
		list.forEach((entry, rank) => {
			let f = fused.get(entry.key);
			if (!f) fused.set(entry.key, (f = { item: entry.item, fused: 0, ranks: lists.map(() => undefined) }));
			if (f.ranks[li] !== undefined) return; // the same passage twice in one list counts once
			f.fused += (weights[li] ?? 1) / (k + rank + 1);
			f.ranks[li] = rank;
		});
	});
	return Array.from(fused.values())
		.sort((a, b) => b.fused - a.fused)
		.slice(0, limit);
}

const MONTH_NAMES = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

function iso(d: Date): string {
	const p = (n: number) => String(n).padStart(2, "0");
	return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function addDays(d: Date, n: number): Date {
	return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
}

function monthIndex(word: string): number {
	const w = word.toLowerCase().replace(/\.$/, "");
	if (w.length < 3) return -1;
	return MONTH_NAMES.findIndex((m) => m === w || (w.length <= 4 && m.startsWith(w)));
}

/** A day and month with no year: the latest such date that is not more than two months ahead of today. */
function nearest(month: number, day: number, now: Date, year?: number): string | undefined {
	if (day < 1 || day > 31 || month < 0 || month > 11) return undefined;
	let y = year ?? now.getFullYear();
	if (year === undefined && new Date(y, month, day).getTime() > addDays(now, 60).getTime()) y--;
	const d = new Date(y, month, day);
	return d.getMonth() === month ? iso(d) : undefined; // 31 February is not a date
}

/**
 * The calendar days a question names, as `YYYY-MM-DD`: "September 10", "Sept 10th, 2026",
 * "10 September", "9/10", "yesterday", "last Tuesday", "this week", "the last 5 days". Notes are
 * dated by ISO day in file names and headings, and neither an embedding nor a word match
 * connects "September 10" to `2026-09-10` on its own. At most 14 days; today is `now`'s local date.
 */
export function dateTerms(query: string, now: Date): string[] {
	return daysIn(query.toLowerCase(), now, () => undefined);
}

/** A day as Chinese, Japanese and Korean write it: "2026年9月23日", "9月23日". */
const DAY_IN_SIGNS = /(?:\d{2,4} ?[年년] ?)?\d{1,2} ?[月월] ?\d{1,2} ?[日号號일]/g;

/** What a date has beside its month, as a word of a question: "23", "23rd", "2026", "23日". */
export const NUMBER_IN_DATE = /^\d+(?:st|nd|rd|th|[年日号號년일])?$/;

/**
 * A question without the days it names, in small letters. "September 23" is looked for as `2026-09-23`: that a
 * price list has a 23 in it says nothing. A day that is written as the notes write it stays.
 */
export function withoutDays(query: string, now: Date): string {
	const q = query.toLowerCase();
	const left = q.split("");
	const blank = (m: RegExpMatchArray) => left.fill(" ", m.index, (m.index ?? 0) + m[0].length);
	daysIn(q, now, blank);
	for (const m of q.matchAll(DAY_IN_SIGNS)) blank(m);
	return left.join("");
}

/** `dateTerms` of a question in small letters. `said` is told of each place where a day is named in another way than the notes do. */
function daysIn(q: string, now: Date, said: (m: RegExpMatchArray) => void): string[] {
	const out = new Set<string>();
	const add = (s: string | undefined, m?: RegExpMatchArray) => {
		if (!s) return;
		if (m) said(m);
		if (out.size < 14) out.add(s);
	};
	/** Told of the words for days that need no reckoning, and whether there are any. */
	const names = (words: RegExp, text = q): boolean => {
		const found = Array.from(text.matchAll(words));
		found.forEach(said);
		return found.length > 0;
	};
	for (const m of q.matchAll(/\b(\d{4})-(\d{2})-(\d{2})\b/g)) add(m[0]);
	// "september 10", "sept. 10th, 2026"
	for (const m of q.matchAll(/\b([a-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?\b/g)) {
		const mi = monthIndex(m[1]);
		if (mi >= 0) add(nearest(mi, Number(m[2]), now, m[3] ? Number(m[3]) : undefined), m);
	}
	// "10 september", "10th of september 2026"
	for (const m of q.matchAll(/\b(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?([a-z]{3,9})\.?(?:,?\s+(\d{4}))?\b/g)) {
		const mi = monthIndex(m[2]);
		if (mi >= 0) add(nearest(mi, Number(m[1]), now, m[3] ? Number(m[3]) : undefined), m);
	}
	// "9/10", "9/10/2026", "9/10/26": month first unless the first number cannot be a month.
	for (const m of q.matchAll(/(?:^|[^\d/])(\d{1,2})\/(\d{1,2})(?:\/(\d{2}|\d{4}))?(?![\d/])/g)) {
		let a = Number(m[1]);
		let b = Number(m[2]);
		if (a > 12 && b <= 12) [a, b] = [b, a];
		const year = m[3] ? (m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3])) : undefined;
		add(nearest(a - 1, b, now, year), m);
	}
	const blanks = (s: string) => " ".repeat(s.length);
	if (names(/\btoday\b|\btonight\b|\bthis (morning|afternoon|evening)\b/g)) add(iso(now));
	if (names(/\byesterday\b|\blast night\b/g, q.replace(/\bday before yesterday\b/g, blanks))) add(iso(addDays(now, -1)));
	if (names(/\btomorrow\b/g, q.replace(/\bday after tomorrow\b/g, blanks))) add(iso(addDays(now, 1)));
	if (names(/\bday before yesterday\b/g)) add(iso(addDays(now, -2)));
	if (names(/\bday after tomorrow\b/g)) add(iso(addDays(now, 2)));
	for (const m of q.matchAll(/\b(last|this|on|past|next)?\s*(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/g)) {
		const want = WEEKDAYS.indexOf(m[2]);
		let back = (now.getDay() - want + 7) % 7;
		if (m[1] === "last" && back === 0) back = 7;
		// The one to come: from Tuesday on, "next Monday" is in six days.
		if (m[1] === "next") back -= 7;
		add(iso(addDays(now, -back)), m);
	}
	const monday = addDays(now, -((now.getDay() + 6) % 7));
	if (names(/\bthis week\b/g)) for (let d = monday; d.getTime() <= now.getTime(); d = addDays(d, 1)) add(iso(d));
	if (names(/\blast week\b/g)) for (let i = 7; i >= 1; i--) add(iso(addDays(monday, -i)));
	if (names(/\bnext week\b/g)) for (let i = 7; i <= 13; i++) add(iso(addDays(monday, i)));
	const span = /\b(?:last|past|previous)\s+(\d{1,2}|two|three|four|five|six|seven)\s+days\b/.exec(q);
	if (span) {
		said(span);
		const words: Record<string, number> = { two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7 };
		const n = Math.min(14, words[span[1]] ?? Number(span[1]));
		for (let i = 0; i < n; i++) add(iso(addDays(now, -i)));
	}
	return Array.from(out);
}

/**
 * Whether passages ranked by meaning are no close match for the question: the best of them scores
 * under `below` (the measured threshold of the embedding model, see `weakMatchThreshold`) and none
 * has every word of the question. A search by meaning always returns its nearest passages, however
 * far they are; this is the one test of "the vault has nothing on this" (the model is told so,
 * the chat shows no cards for them, `/find` says nothing matches). Never true for passages found
 * by their words, whose score is no cosine, and never without a threshold: an embedding model the
 * threshold was not measured on scores on another scale, and nothing is claimed about it. A passage found
 * by its words among others ranked by meaning (a note the index lacks) says nothing of how close those are.
 *
 * `query` is the question the passages were found for. A passage with every word of it vouches for
 * the match only when the question has a word that carries meaning (`meaningfulTerms`): the words
 * left of "What can you do?" are "can" and "you", and a section with both is no match for anything.
 * Without `query` the words count as before.
 */
export function weakMatch(passages: Passage[], below: number | undefined, query?: string): boolean {
	const ranked = passages.filter((p) => p.by !== "words");
	if (below === undefined || ranked.length === 0) return false;
	const wordsCount = query === undefined || meaningfulTerms(query).length > 0;
	if (wordsCount && passages.some((p) => p.words && p.words.matched === p.words.terms)) return false;
	return Math.max(...ranked.map((p) => p.score)) < below;
}

/**
 * Passage search by words alone, for when there is no embedding to ask (no embedding model, an
 * index that is switched off or not built yet, a server that does not answer) or none may be
 * asked (the model is busy). The chunks of `lex` that best match the question's words and the
 * days it names, best first, at most `perNote` from one note, with their text from `chunkOf`.
 * A passage's `score` is the share of the question's words it has (0 to 1), not a cosine, and
 * `by` says so. Needs no model. `among`: see `LexicalIndex.search`.
 */
export function wordPassages(
	lex: LexicalIndex,
	query: string,
	limit: number,
	perNote: number,
	chunkOf: (path: string, idx: number) => { heading: string; crumb?: string; text: string } | undefined,
	opts: { skip?: (path: string) => boolean; now?: Date; among?: LexicalIndex[] } = {},
): Passage[] {
	if (limit <= 0) return [];
	const dates = dateTerms(query, opts.now ?? new Date());
	// More than asked for, so that a note with many matching sections does not use up the result.
	const hits = lex.search(query, Math.max(limit * 4, 24), (path, idx) => chunkOf(path, idx)?.text, dates, opts.skip, opts.among);
	const taken = new Map<string, number>();
	const out: Passage[] = [];
	for (const h of hits) {
		if (out.length >= limit) break;
		const n = taken.get(h.path) ?? 0;
		if (n >= perNote) continue;
		const chunk = chunkOf(h.path, h.idx);
		if (!chunk) continue;
		taken.set(h.path, n + 1);
		out.push({ path: h.path, heading: chunk.heading, crumb: chunk.crumb, text: chunk.text, score: h.terms > 0 ? h.matched / h.terms : 0, words: { matched: h.matched, terms: h.terms }, by: "words" });
	}
	return out;
}
