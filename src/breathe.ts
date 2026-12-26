/** Work that goes on for longer than this makes typing and a turning spinner stick. */
const MOST_AT_ONCE_MS = 30;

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
		// In a hidden window every pause takes a second, and there is nothing to draw in it. (The window whose timer it is.)
		if (!window.document?.hidden) await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
		last = performance.now();
	};
}
