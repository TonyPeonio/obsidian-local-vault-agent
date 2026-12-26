/** Work that goes on for longer than this makes typing and a turning spinner stick. */
const MOST_AT_ONCE_MS = 30;

/**
 * Lets Obsidian's windows draw and take what is typed. All of them have one thread: a chat in a window of its
 * own stands still with the main window's work, also while that window is minimised. In a hidden window a
 * timer waits for a second, so there it is a message, which comes at once. (The window whose timer it is.)
 */
export function pause(): Promise<void> {
	return new Promise((resolve) => {
		if (!window.document?.hidden) return void window.setTimeout(resolve, 0);
		const { port1, port2 } = new MessageChannel();
		port1.onmessage = () => {
			port1.close();
			resolve();
		};
		port2.postMessage(null);
	});
}

/**
 * For work that goes through many notes on the thread that also draws the window. What this returns is awaited
 * after each piece of the work, and lets the window draw and take what is typed whenever the work since the
 * last pause took too long. By time and not by number, because notes differ in length and computers in speed.
 *
 * What the work reads can change in a pause: a note may be edited, moved or deleted.
 */
export function breather(): () => Promise<void> {
	let last = performance.now();
	return async () => {
		if (performance.now() - last < MOST_AT_ONCE_MS) return;
		await pause();
		last = performance.now();
	};
}
