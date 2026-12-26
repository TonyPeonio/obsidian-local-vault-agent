// The core uses `window.setTimeout` (Obsidian's popout-safe timers); under Node there is no window.
(globalThis as unknown as { window?: unknown }).window ??= globalThis;

/** The pages the plugin has opened in the browser. None is really opened: without this, a test would ask the website for it. */
export const openedPages: string[] = [];
(globalThis as unknown as { window: { open: unknown } }).window.open = (url: unknown) => {
	openedPages.push(String(url));
	return null;
};
