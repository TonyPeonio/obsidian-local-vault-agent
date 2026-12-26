import { OllamaError } from "./ollama";

/**
 * The vectors of one note's texts, from a server that may refuse some of them: a text longer than
 * it takes at once, more texts than it takes in one request, a text its model fails on. One such
 * note must not cost all the others their place in the index, and a server that is not at work must
 * not be taken for a note at fault. Pure: no Obsidian imports.
 */

/** The server is at work and still refuses what this note says: the note is at fault, not the server. */
export class RefusedNote extends Error {}

/** A text no embedding model has anything against. A server that has no vector for it either is not at work. */
const PLAIN = "note";

/**
 * A refused text is cut in half as long as this many characters are left. One cut is enough for
 * English: a section has about 2,200 characters at most, some 550 tokens, and some servers take 512
 * at once. A text in Chinese or a table of numbers can have a token for each character. A text
 * shorter than this is not refused for its length.
 */
const SHORTEST = 200;

/** The server answered, and said no. Without a status nothing answered, and then no text is to blame. */
function refused(err: unknown): err is OllamaError {
	return err instanceof OllamaError && err.status !== undefined;
}

/** The first half of a text, not cut through a character of two units (a server may refuse half of one as well). */
function firstHalf(text: string): string {
	return text.slice(0, Math.ceil(text.length / 2)).replace(/[\uD800-\uDBFF]$/, "");
}

/**
 * One vector for each text, asked for in parcels of `batchSize`. A parcel that is refused is asked
 * for again one text at a time, and a text that is refused alone by its beginning: its vector then
 * stands for that much of it, and its words are still found to the end. Throws `RefusedNote` when
 * even that is refused while the server embeds other texts, and the server's own error when it does
 * not. Ends early, with what there is, as soon as `gone` says the note is.
 */
export async function embedNote(embed: (inputs: string[]) => Promise<number[][]>, inputs: string[], batchSize: number, gone: () => boolean): Promise<number[][]> {
	const elseThrow = async (err: unknown) => {
		try {
			await embed([PLAIN]);
		} catch {
			throw err;
		}
	};
	const alone = async (input: string): Promise<number[]> => {
		let reason = "";
		for (let text = input; ; text = firstHalf(text)) {
			try {
				return (await embed([text]))[0];
			} catch (err) {
				if (!refused(err)) throw err;
				// (What it says of the whole text, not of a part.)
				reason ||= err.message;
				if (text.length >= 2 * SHORTEST && !gone()) continue;
				await elseThrow(err);
				throw new RefusedNote(reason);
			}
		}
	};
	const out: number[][] = [];
	for (let i = 0; i < inputs.length && !gone(); i += batchSize) {
		const parcel = inputs.slice(i, i + batchSize);
		try {
			out.push(...(await embed(parcel)));
		} catch (err) {
			if (!refused(err)) throw err;
			await elseThrow(err);
			for (const input of parcel) if (!gone()) out.push(await alone(input));
		}
	}
	return out;
}
