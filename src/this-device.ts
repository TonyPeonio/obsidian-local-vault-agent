/**
 * What is kept for this device alone. The settings are in the vault's folder, and a sync carries
 * them to every device: what a computer has memory for, a phone may not. So whether the search index
 * is used stays on the device, and so does what was said about its hardware. Pure: no Obsidian imports.
 */

/** Obsidian's own keeping of a value for this vault on this device. It is in the documented API since 1.8.7; where it is not there, a choice lasts until Obsidian is closed. */
interface DeviceStorage {
	loadLocalStorage?(key: string): unknown;
	saveLocalStorage?(key: string, value: unknown): void;
}

const KEY = "local-vault-agent-search-index";

/** The choice made on this device; without one a computer uses the index and a phone or tablet does not. */
export function indexUsedHere(app: DeviceStorage, mobile: boolean): boolean {
	const kept = app.loadLocalStorage?.(KEY);
	return kept === "on" || (kept !== "off" && !mobile);
}

export function keepIndexUsedHere(app: DeviceStorage, used: boolean): void {
	// (Words: "false" may be taken for "forget it".)
	app.saveLocalStorage?.(KEY, used ? "on" : "off");
}

/** True the first time it is asked about something that is to be said once on this device. */
export function toldOnce(app: DeviceStorage, what: string): boolean {
	const key = `local-vault-agent-told-${what}`;
	if (app.loadLocalStorage?.(key)) return false;
	app.saveLocalStorage?.(key, "yes");
	return true;
}
