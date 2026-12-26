import { t } from "./i18n";

/** A note the index could not take in as it is now, and why. */
export interface LeftOut {
	path: string;
	reason: string;
}

/** Names in one line of the settings page. */
const NAMED = 10;

/** An error in few words: of a file that cannot be read the system also gives the whole path, which the note's name already says. */
export function shortReason(message: string): string {
	return message.replace(/,\s+\w+\s+'[^']*'\s*$/, "").replace(/\s+/g, " ").trim().slice(0, 200);
}

/** What the settings page says about the notes that are left out; empty when there are none. `wordsOnly`: they are so many that searches do without the index. */
export function leftOutText(notes: LeftOut[], wordsOnly: boolean): string {
	if (notes.length === 0) return "";
	const named = notes.slice(0, NAMED).map((n) => `${n.path} (${n.reason})`).join(", ");
	const list = notes.length > NAMED ? t("set.index.leftOut.more", { notes: named, n: notes.length - NAMED }) : named;
	return [t("set.index.leftOut", { notes: list }), wordsOnly ? t("set.index.leftOut.many") : ""].filter(Boolean).join(" ");
}
