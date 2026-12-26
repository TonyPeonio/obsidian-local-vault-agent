/**
 * What this computer can run, worked out from what a page may ask without any native module: the
 * name of the graphics card WebGL draws with, and the size of the memory. The setup checklist uses
 * it to recommend a model that fits, so nobody with a laptop is sent a 6.6 GB download made for a
 * desktop card. Pure: the plugin reads the two values, this file interprets them.
 *
 * A guess, and shown as one: the checklist names the card it saw and the choice can be changed. A
 * laptop with two graphics chips may draw Obsidian with the small one, and then the small one is seen.
 */

export type MachineTier = "24" | "12" | "8" | "cpu";

export type GpuKind = "discrete" | "apple" | "integrated" | "none" | "unknown";

export interface Gpu {
	kind: GpuKind;
	/** The card's name as people know it ("NVIDIA GeForce RTX 5070"); "" when it could not be told. */
	name: string;
	/** Its own memory in GB, when the name says enough. Where a card was sold in two sizes, the smaller. */
	vramGb: number | null;
}

export interface MachineInput {
	/** WebGL's UNMASKED_RENDERER string, or null when the page could not ask. */
	renderer: string | null;
	/** Total memory in GB, or null when unknown. */
	ramGb: number | null;
}

export interface MachineGuess {
	gpu: Gpu;
	ramGb: number | null;
	tier: MachineTier;
	/** False when nothing useful was seen, so the tier is only the safe default. */
	known: boolean;
}

/**
 * Memory of common cards in GB, as [desktop, laptop]. Longer names stand before the shorter names
 * they contain. A card sold with two sizes has the smaller: a model that is too small still
 * answers, one that is too large crawls.
 */
const NVIDIA: [RegExp, number, number][] = [
	[/RTX 5090/, 32, 24],
	[/RTX 5080/, 16, 16],
	[/RTX 5070 Ti/, 16, 12],
	[/RTX 5070/, 12, 8],
	[/RTX 5060/, 8, 8],
	[/RTX 5050/, 8, 8],
	[/RTX 4090/, 24, 16],
	[/RTX 4080/, 16, 12],
	[/RTX 4070 Ti SUPER/i, 16, 16],
	[/RTX 4070/, 12, 8],
	[/RTX 4060/, 8, 8],
	[/RTX 4050/, 6, 6],
	[/RTX 3090/, 24, 24],
	[/RTX 3080 Ti/, 12, 16],
	[/RTX 3080/, 10, 8],
	[/RTX 3070/, 8, 8],
	[/RTX 3060 Ti/, 8, 8],
	[/RTX 3060/, 12, 6],
	[/RTX 3050/, 6, 4],
	[/RTX 2080 Ti/, 11, 11],
	[/RTX 20[78]0/, 8, 8],
	[/RTX 2060/, 6, 6],
	[/RTX 2050/, 4, 4],
	[/GTX 1080 Ti/, 11, 11],
	[/GTX 10[78]0/, 8, 8],
	[/GTX 16[56]0/, 4, 4],
	[/GTX 1060/, 3, 3],
];
const AMD: [RegExp, number][] = [
	[/RX 7900 XTX/, 24],
	[/RX 7900 XT/, 20],
	[/RX 7900 GRE/, 16],
	[/RX 7800 XT/, 16],
	[/RX 7700 XT/, 12],
	[/RX 7600/, 8],
	[/RX 9070/, 16],
	[/RX 9060/, 8],
	[/RX 6[89][05]0/, 16],
	[/RX 67[05]0 XT/, 12],
	[/RX 6700/, 10],
	[/RX 66[05]0/, 8],
	[/RX 6[45]00/, 4],
];
const INTEL: [RegExp, number][] = [
	[/B580/, 12],
	[/B570/, 10],
	[/A7[57]0/, 8],
	[/A[35]\d0/, 4],
];

/**
 * The card's name out of a renderer string. Chromium wraps it: "ANGLE (NVIDIA, NVIDIA GeForce RTX
 * 5070 (0x00002F04) Direct3D11 vs_5_0 ps_5_0, D3D11)", "ANGLE (Apple, ANGLE Metal Renderer: Apple
 * M2 Pro, Unspecified Version)", "ANGLE (NVIDIA Corporation, NVIDIA GeForce RTX 3060/PCIe/SSE2, OpenGL 4.5.0)".
 */
export function gpuName(renderer: string): string {
	const inside = /^ANGLE \((.*)\)$/.exec(renderer.trim())?.[1];
	// The vendor comes first and the driver last; the name in between may itself hold commas and brackets.
	const middle = inside ? inside.replace(/^[^,]*,\s*/, "").replace(/,[^,]*$/, "") : renderer.trim();
	return middle
		.replace(/^ANGLE Metal Renderer:\s*/, "")
		.replace(/^Mesa\s+/, "")
		.replace(/\s*\(0x[0-9a-f]+\)/gi, "")
		.replace(/\s*Direct3D.*$/i, "")
		.replace(/\/PCIe.*$/i, "")
		.replace(/\((?:R|TM)\)/gi, "")
		// Linux drivers add their own details in brackets: "(radeonsi, navi21, LLVM 15.0.7, DRM 3.49)", "(KBL GT2)".
		.replace(/\s*\([^)]*(?:radeonsi|LLVM|RADV|navi|GT\d)[^)]*\).*$/i, "")
		.replace(/\s{2,}/g, " ")
		.trim();
}

export function parseGpu(renderer: string | null): Gpu {
	if (!renderer?.trim()) return { kind: "unknown", name: "", vramGb: null };
	// Drawn by the processor: no usable card, or its driver is switched off.
	if (/SwiftShader|llvmpipe|softpipe|Basic Render/i.test(renderer)) return { kind: "none", name: "", vramGb: null };
	const name = gpuName(renderer);
	if (/\bApple M\d/i.test(name)) return { kind: "apple", name, vramGb: null };
	const laptop = /laptop|mobile|max-q/i.test(name);
	const nvidia = NVIDIA.find(([re]) => re.test(name));
	if (nvidia) return { kind: "discrete", name, vramGb: laptop ? nvidia[2] : nvidia[1] };
	// "RX 6800M" and "RX 7600S" are laptop cards with less memory than the desktop card of the number.
	const amdLaptop = /RX \d{4}(?:M|S)\b/i.test(name);
	const amd = AMD.find(([re]) => re.test(name));
	if (amd) return { kind: "discrete", name, vramGb: amdLaptop ? Math.min(amd[1], 8) : amd[1] };
	if (/\bArc\b/i.test(name)) {
		const intel = INTEL.find(([re]) => re.test(name));
		if (intel) return { kind: "discrete", name, vramGb: intel[1] };
		// "Intel Arc Graphics" and "Intel Arc 140V" are the chips built into laptop processors.
		return { kind: "integrated", name, vramGb: null };
	}
	if (/\b(?:Intel|UHD|Iris|HD Graphics)\b/i.test(name)) return { kind: "integrated", name, vramGb: null };
	// "AMD Radeon Graphics", "AMD Radeon 780M", "Radeon Vega 8": part of the processor, sharing its memory.
	if (/Radeon(?: \d{3}M| Vega| Graphics|$)/i.test(name)) return { kind: "integrated", name, vramGb: null };
	// A card nobody listed here (a workstation card, a newer one): named, but nothing is assumed about it.
	return { kind: "unknown", name, vramGb: null };
}

/**
 * The tier for a machine. Unknown means "8": its model passed as many checks of the benchmark as
 * the one for 12 GB (189 of 190 each, medians of 0.9.0), is half the download and runs on more
 * machines. On an Apple chip the graphics share the memory and a model can use about two thirds of
 * it; which size fits which Mac follows from that and was not measured.
 */
export function tierFor(gpu: Gpu, ramGb: number | null): MachineTier {
	if (gpu.kind === "apple") {
		if (ramGb === null) return "8";
		return ramGb >= 47 ? "24" : ramGb >= 23 ? "12" : ramGb >= 15 ? "8" : "cpu";
	}
	if (gpu.kind === "integrated" || gpu.kind === "none") return "cpu";
	if (gpu.vramGb === null) return "8";
	return gpu.vramGb >= 24 ? "24" : gpu.vramGb >= 12 ? "12" : gpu.vramGb >= 8 ? "8" : "cpu";
}

export function guessMachine(input: MachineInput): MachineGuess {
	const gpu = parseGpu(input.renderer);
	return { gpu, ramGb: input.ramGb, tier: tierFor(gpu, input.ramGb), known: gpu.kind === "none" || gpu.name !== "" };
}

/** Below this much memory, in GB, the default window may be too large where the model shares the memory with everything else. A rule of thumb, not measured. */
const ENOUGH_MEMORY_GB = 12;

/** The memory in GB of a computer without a graphics card of its own that has little of it; null for every other, and when it is not known. */
export function littleMemory(m: MachineGuess): number | null {
	const shared = m.gpu.kind === "integrated" || m.gpu.kind === "none" || m.gpu.kind === "apple";
	return shared && m.ramGb !== null && m.ramGb < ENOUGH_MEMORY_GB ? m.ramGb : null;
}

/** "NVIDIA GeForce RTX 5070, 12 GB" or "Apple M2 Pro, 16 GB of memory"; "" when nothing was seen. */
export function describeMachine(m: MachineGuess): string {
	if (!m.known) return "";
	if (m.gpu.kind === "none") return "no graphics card in use";
	if (m.gpu.kind === "discrete" && m.gpu.vramGb !== null) return `${m.gpu.name}, ${m.gpu.vramGb} GB`;
	if (m.gpu.kind === "apple" && m.ramGb !== null) return `${m.gpu.name}, ${Math.round(m.ramGb)} GB of memory`;
	return m.gpu.name;
}

/** Whether a server address is this computer, so that this computer's hardware is the one that counts. */
export function isThisComputer(url: string): boolean {
	const host = /^[a-z]+:\/\/(\[[^\]]+\]|[^/:?#]+)/i.exec(url.trim())?.[1]?.toLowerCase();
	return host === "localhost" || host === "[::1]" || host === "0.0.0.0" || (host !== undefined && /^127(?:\.\d+){3}$/.test(host));
}

/** As much of a WebGL context as `readRenderer` uses. */
interface GlLike {
	getExtension(name: string): { UNMASKED_RENDERER_WEBGL?: number; loseContext?(): void } | null;
	getParameter(id: number): unknown;
}

/** Asks a canvas for the name of the graphics card, and gives the context back at once. Null when it cannot be told. */
export function readRenderer(canvas: { getContext(kind: string, opts?: unknown): unknown }): string | null {
	try {
		const gl = canvas.getContext("webgl", { powerPreference: "high-performance" }) as GlLike | null;
		if (!gl) return null;
		const id = gl.getExtension("WEBGL_debug_renderer_info")?.UNMASKED_RENDERER_WEBGL;
		const name = id === undefined ? null : gl.getParameter(id);
		// Browsers keep only a few contexts alive; one left open could take the place of a canvas in the user's notes.
		gl.getExtension("WEBGL_lose_context")?.loseContext?.();
		return typeof name === "string" && name ? name : null;
	} catch {
		return null;
	}
}
