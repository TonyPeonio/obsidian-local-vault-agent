/**
 * Makes the README's pictures (docs/images/) from the plugin's own code, without Obsidian and
 * without a model:
 *
 *   npm run make-vault     (once: the generated example vault in test-vault-large/)
 *   npm run pictures       (about a minute)
 *
 * docs/images/store/ gets those of the page in Obsidian's store, in the size it asks for (docs/store-listing.md).
 *
 * demo.gif needs ffmpeg on the PATH; without it the stills are made and the recording is skipped.
 * What is on the pictures, and what was recorded, is said in pictures.ts.
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import esbuild from "esbuild";
import { connect, findBrowser } from "./run.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../..");
const work = join(root, ".e2e", "pictures");
const images = join(root, "docs", "images");

/** Obsidian's default dark theme, as far as the plugin's stylesheet uses it. */
const THEME = `
:root {
	--background-primary: #1e1e1e; --background-secondary: #262626; --background-modifier-border: #363636;
	--background-modifier-hover: rgba(255,255,255,.067); --background-modifier-error: #fb464c;
	--interactive-normal: #363636; --interactive-accent: #7c4dea; --text-on-accent: #fff; --text-accent: #a68af9;
	--text-normal: #dadada; --text-muted: #b3b3b3; --text-faint: #7d7d7d; --text-warning: #e9973f; --text-success: #44cf6e;
	--color-green: #44cf6e; --color-green-rgb: 68, 207, 110; --color-red: #fb464c; --color-red-rgb: 251, 70, 76;
	--font-ui-small: 13px; --font-ui-smaller: 12px; --font-smaller: 13px; --radius-s: 4px; --radius-m: 8px; --shadow-s: 0 1px 4px rgba(0,0,0,.4);
	--size-4-1: 4px; --size-4-2: 8px; --size-4-4: 16px; --p-spacing: 1rem;
}
* { box-sizing: border-box; }
body { margin: 0; font: 14px/1.45 Inter, "Segoe UI", system-ui, sans-serif; color: var(--text-normal); background: var(--background-primary); -webkit-font-smoothing: antialiased; }
#gallery { padding: 0; }
.cell-title { display: none; }
.panel { width: 480px; height: 600px; background: var(--background-primary); }
.panel.tall { height: 720px; }
.view-content { height: 100%; }
button, select { font: inherit; font-size: 13px; color: var(--text-normal); border: 0; border-radius: 5px; background: var(--interactive-normal); padding: 5px 12px; box-shadow: 0 1px 2px rgba(0,0,0,.35); }
button.mod-cta { background: var(--interactive-accent); color: var(--text-on-accent); }
button:focus, textarea:focus { outline: none; }
.clickable-icon { background: transparent; box-shadow: none; padding: 5px 7px; color: var(--text-muted); }
.svg-icon { display: inline-flex; vertical-align: middle; }
textarea { font: inherit; font-size: 14px; color: var(--text-normal); background: #262626; border: 1px solid var(--background-modifier-border); border-radius: 5px; padding: 6px 8px; }
textarea::placeholder { color: var(--text-faint); }
a { color: var(--text-accent); text-decoration: none; }
code { background: #2e2e2e; padding: 1px 4px; border-radius: 4px; font-size: 12px; }
h1, h2, h3 { font-size: 15px; margin: 12px 0 6px; }
ul { margin: 4px 0 8px; padding-left: 20px; }
pre { font-family: "Cascadia Mono", Consolas, ui-monospace, monospace; }
.lva-dialog-panel { width: 640px; height: auto; } .lva-dialog-panel.wide { width: 800px; }
.lva-dialog-panel .lva-approval-modal { width: 100%; }
.modal { padding: 18px 20px; } .modal-title { font-size: 19px; font-weight: 600; margin-bottom: 10px; }
.setting-item { display: flex; align-items: center; gap: 16px; padding: 8px 0; } .setting-item-info { flex: 1; }
.setting-item-description { color: var(--text-muted); font-size: 12px; } .setting-item-control { display: flex; gap: 8px; }
::-webkit-scrollbar { width: 0; }
.poster { position: fixed; inset: 0; width: 1200px; height: 800px; z-index: 9; display: flex; align-items: center; gap: 48px; padding: 0 48px; overflow: hidden; background: linear-gradient(135deg, #2b2340, #17151d 65%); }
.poster-words { flex: 1; min-width: 0; }
.poster-name { font-size: 18px; color: var(--text-accent); }
.poster-title { font-size: 46px; line-height: 1.12; font-weight: 700; margin: 14px 0 18px; color: #fff; }
.poster-text { font-size: 22px; line-height: 1.45; color: var(--text-muted); }
.poster-scene .modal { width: 640px; } .poster-scene .lva-dialog-panel { width: 640px; }
.poster-scene { flex: none; max-height: 760px; overflow: hidden; border-radius: 10px; border: 1px solid var(--background-modifier-border); box-shadow: 0 18px 50px rgba(0,0,0,.55); background: var(--background-primary); }
`;

/** The example vault as { notes: path → text, others: path → size }. */
function readVault() {
	const dir = join(root, "test-vault-large");
	if (!existsSync(dir)) throw new Error("test-vault-large/ is missing: run npm run make-vault first");
	const notes = {};
	const others = {};
	const walk = (d) => {
		for (const e of readdirSync(d, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
			const full = join(d, e.name);
			if (e.isDirectory()) {
				if (!e.name.startsWith(".")) walk(full);
				continue;
			}
			const path = relative(dir, full).replace(/\\/g, "/");
			if (path.endsWith(".md")) notes[path] = readFileSync(full, "utf8").replace(/\r\n/g, "\n");
			else others[path] = statSync(full).size;
		}
	};
	walk(dir);
	// Files the vault's notes embed are not generated; the benchmark registers them from this list too.
	for (const a of JSON.parse(readFileSync(join(root, "scripts", "large-facts.json"), "utf8")).attachments ?? []) others[a.path] ??= a.size;
	return { notes, others };
}

/** The recorded answer of the demo. */
function readRecorded() {
	const run = JSON.parse(readFileSync(join(root, "bench", "0.9.0-fin3-1.json"), "utf8"));
	const s = run.scenarios.find((x) => x.id === "qa-decision");
	return { question: "What did I decide about the chess robot's power supply, and when?", answer: s.answer, promptMs: s.promptMs, evalMs: s.evalMs, loadMs: s.loadMs, promptTokens: s.prompt, completionTokens: s.completionTokens, numCtx: run.numCtx, model: run.model };
}

async function build() {
	const result = await esbuild.build({ entryPoints: [join(here, "pictures.ts")], bundle: true, format: "iife", platform: "browser", target: "es2022", write: false, logLevel: "warning", alias: { obsidian: join(here, "obsidian-shim.ts") } });
	const safe = (text) => text.replace(/<\/script/gi, "<\\/script");
	const data = safe(`window.__vault=${JSON.stringify(readVault())};window.__recorded=${JSON.stringify(readRecorded())};`);
	const css = readFileSync(join(root, "styles.css"), "utf8");
	const file = join(work, "index.html");
	writeFileSync(file, `<!doctype html><html><head><meta charset="utf-8"><title>Local Vault Agent: pictures</title><style>${THEME}</style><style>${css}</style></head><body class="theme-dark"><div id="gallery"></div><script>${data}</script><script>${safe(result.outputFiles[0].text)}</script></body></html>`);
	return file;
}

/** How many seconds a GIF runs: each of its pictures says for how many hundredths it stands. */
function lengthOf(gif) {
	let hundredths = 0;
	for (let i = gif.indexOf("\x21\xf9\x04", 0, "latin1"); i >= 0; i = gif.indexOf("\x21\xf9\x04", i + 8, "latin1")) {
		if (gif[i + 7] === 0) hundredths += gif.readUInt16LE(i + 4);
	}
	return hundredths / 100;
}

async function main() {
	const browser = findBrowser();
	if (!browser) throw new Error("no Chrome or Edge found (set CHROME_PATH)");
	rmSync(work, { recursive: true, force: true });
	mkdirSync(work, { recursive: true });
	mkdirSync(join(images, "store"), { recursive: true });
	const page = await build();
	const port = 10300 + Math.floor(Math.random() * 400);
	const child = spawn(browser, ["--headless=new", `--remote-debugging-port=${port}`, `--user-data-dir=${join(work, "profile")}`, "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--disable-gpu", "--disable-renderer-backgrounding", "--force-color-profile=srgb", pathToFileURL(page).href], { stdio: "ignore" });
	try {
		let target = null;
		for (let i = 0; i < 100 && !target; i++) {
			await new Promise((r) => setTimeout(r, 200));
			try {
				target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((t) => t.type === "page" && t.url.startsWith("file:")) ?? null;
			} catch {
				// not up yet
			}
		}
		if (!target) throw new Error("the browser did not open the page");
		const cdp = await connect(target.webSocketDebuggerUrl);
		await cdp.send("Runtime.enable");
		await cdp.send("Page.enable");
		await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true });
		const evaluate = async (expression) => {
			const out = await cdp.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
			if (out.exceptionDetails) throw new Error(out.exceptionDetails.exception?.description ?? out.exceptionDetails.text);
			return out.result.value;
		};
		for (let i = 0; i < 100 && !(await evaluate("typeof window.__scene === 'function'")); i++) await new Promise((r) => setTimeout(r, 100));
		const size = (width, height) => cdp.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile: false });

		await size(900, 1100);
		for (const name of ["setup", "garden", "diff"]) {
			const clip = await evaluate(`window.__scene(${JSON.stringify(name)})`);
			const shot = await cdp.send("Page.captureScreenshot", { format: "png", clip: { ...clip, scale: 1 } });
			const file = join(images, `${name}.png`);
			writeFileSync(file, Buffer.from(shot.data, "base64"));
			console.log(`${relative(root, file)}: ${Math.round(clip.width)} x ${Math.round(clip.height)}, ${Math.round(statSync(file).size / 1024)} KB`);
		}

		await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1200, height: 800, deviceScaleFactor: 1, mobile: false });
		for (const [i, name] of ["answer", "diff", "garden", "setup"].entries()) {
			await evaluate(`window.__poster(${JSON.stringify(name)})`);
			const shot = await cdp.send("Page.captureScreenshot", { format: "png", clip: { x: 0, y: 0, width: 1200, height: 800, scale: 1 } });
			const file = join(images, "store", `${i + 1}-${name}.png`);
			writeFileSync(file, Buffer.from(shot.data, "base64"));
			console.log(`${relative(root, file)}: 1200 x 800, ${Math.round(statSync(file).size / 1024)} KB`);
		}

		if (spawnSync("ffmpeg", ["-version"], { stdio: "ignore" }).status !== 0) {
			console.log("demo.gif skipped: ffmpeg is not on the PATH");
			return;
		}
		// Every frame the page draws, with the time it was drawn at, so the recording runs at the speed of the page.
		let frames = [];
		/** When the browser last sent one in the size of its window and not of the page (a PNG has its width and height there). ffmpeg would begin anew at it, and drop all before. */
		let otherSize = 0;
		cdp.on("Page.screencastFrame", (f) => {
			void cdp.send("Page.screencastFrameAck", { sessionId: f.sessionId });
			const png = Buffer.from(f.data, "base64");
			if (png.readUInt32BE(16) !== 480 || png.readUInt32BE(20) !== 600) {
				otherSize ||= f.metadata.timestamp;
				return;
			}
			const file = join(work, `f${String(frames.length).padStart(5, "0")}.png`);
			writeFileSync(file, png);
			frames.push({ file, at: f.metadata.timestamp });
		});
		let end = 0;
		for (let attempt = 1; ; attempt++) {
			frames = [];
			otherSize = 0;
			await size(480, 600);
			await evaluate("window.__scene('demo')");
			await cdp.send("Page.startScreencast", { format: "png", everyNthFrame: 1, maxWidth: 960, maxHeight: 1200 });
			await evaluate("window.__demo()");
			end = Date.now() / 1000;
			await cdp.send("Page.stopScreencast");
			// Its window can change its size at any time, and from then on no frame fits. (In the last four seconds nothing moves.)
			if (!otherSize || otherSize > end - 4) break;
			if (attempt === 3) throw new Error("the browser changed the size of its window in each of three recordings");
		}
		const list = frames.map((f, i) => `file '${f.file.replace(/\\/g, "/")}'\nduration ${Math.max(0.001, (frames[i + 1]?.at ?? end) - f.at).toFixed(4)}`).join("\n");
		writeFileSync(join(work, "frames.txt"), `${list}\nfile '${frames[frames.length - 1].file.replace(/\\/g, "/")}'\n`);
		const gif = join(images, "demo.gif");
		const made = spawnSync("ffmpeg", ["-y", "-v", "error", "-threads", "2", "-f", "concat", "-safe", "0", "-i", join(work, "frames.txt"), "-vf", "fps=20,scale=720:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=96:stats_mode=diff[p];[b][p]paletteuse=dither=none:diff_mode=rectangle", "-loop", "0", gif], { encoding: "utf8" });
		if (made.status !== 0) throw new Error(`ffmpeg: ${made.stderr}`);
		const seconds = lengthOf(readFileSync(gif));
		if (Math.abs(seconds - (end - frames[0].at)) > 6) throw new Error(`demo.gif has ${seconds.toFixed(1)} s of the ${(end - frames[0].at).toFixed(1)} s that were recorded`);
		console.log(`${relative(root, gif)}: ${frames.length} frames, ${seconds.toFixed(1)} s, ${Math.round(statSync(gif).size / 1024)} KB`);
		if (cdp.thrown.length) throw new Error(cdp.thrown.join("; "));
		cdp.close();
	} finally {
		child.kill();
	}
}

main().then(
	() => process.exit(0),
	(err) => {
		console.error(`Pictures failed: ${err?.message ?? err}`);
		process.exit(1);
	},
);
