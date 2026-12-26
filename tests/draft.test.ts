import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Draft } from "../src/draft";

/** What is typed and not sent is kept in a small file, without a write at every key. */

const PATH = "plugin/draft.txt";

class Disk {
	readonly files = new Map<string, string>();
	readonly done: string[] = [];
	broken = false;
	exists = async (p: string) => this.files.has(p);
	read = async (p: string) => (this.broken ? Promise.reject(new Error("EBUSY")) : this.files.get(p)!);
	write = async (p: string, data: string) => {
		if (this.broken) throw new Error("EBUSY");
		// A longer text takes longer: two writes at once would end in the wrong order.
		await new Promise((r) => window.setTimeout(r, data.length));
		this.files.set(p, data);
		this.done.push(data);
	};
	remove = async (p: string) => {
		if (!this.files.delete(p)) throw new Error("ENOENT");
		this.done.push("removed");
	};
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe("a file that is held when Obsidian starts", () => {
	it("for a moment is read a moment later", async () => {
		const disk = new Disk();
		disk.files.set(PATH, "my long unsent text");
		disk.broken = true;
		const text = new Draft(disk, PATH).load();
		await vi.advanceTimersByTimeAsync(300);
		disk.broken = false;
		await vi.advanceTimersByTimeAsync(300);
		expect(await text).toBe("my long unsent text");
	});

	it("for long is neither deleted nor written over: what is typed now comes after it", async () => {
		const disk = new Disk();
		disk.files.set(PATH, "my long unsent text");
		disk.broken = true;
		const draft = new Draft(disk, PATH);
		const text = draft.load();
		await vi.advanceTimersByTimeAsync(2000);
		expect(await text).toBe("");
		disk.broken = false;
		const typed = async (words: string) => {
			draft.typed(words);
			const done = draft.flush();
			await vi.advanceTimersByTimeAsync(200);
			await done;
			return disk.files.get(PATH);
		};
		expect(await typed("")).toBe("my long unsent text");
		expect(await typed("and more")).toBe("my long unsent text\n\nand more");
		expect(await typed("")).toBe("my long unsent text");
		expect(await typed("other")).toBe("my long unsent text\n\nother");
	});
});

describe("the text that was not sent yet", () => {
	it("is written every few seconds while someone types, not at every key, and the last of it soon after", async () => {
		const disk = new Disk();
		const draft = new Draft(disk, PATH);
		const text = "What did the third chapter say about the gantry and its motors, and which of them did I order?";
		for (let i = 1; i <= text.length; i++) {
			draft.typed(text.slice(0, i));
			await vi.advanceTimersByTimeAsync(100);
		}
		expect(disk.done.length).toBeGreaterThan(1);
		expect(disk.done.length).toBeLessThan(5);
		await vi.advanceTimersByTimeAsync(4000);
		expect(disk.files.get(PATH)).toBe(text);
		// Nothing more is written while nothing changes.
		const writes = disk.done.length;
		draft.typed(text);
		await draft.flush();
		await vi.advanceTimersByTimeAsync(60_000);
		expect(disk.done).toHaveLength(writes);
	});

	it("is on the disk at once when Obsidian closes, the newest text last", async () => {
		const disk = new Disk();
		const draft = new Draft(disk, PATH);
		draft.typed("a much longer text that takes a while to write");
		const first = draft.flush();
		draft.typed("short");
		const last = draft.flush();
		await vi.advanceTimersByTimeAsync(200);
		await Promise.all([first, last]);
		expect(disk.files.get(PATH)).toBe("short");
		expect(vi.getTimerCount()).toBe(0);
	});

	it("leaves no file behind when it was sent, and makes none for an empty box", async () => {
		const disk = new Disk();
		const draft = new Draft(disk, PATH);
		draft.typed("Hello");
		draft.typed("");
		await vi.advanceTimersByTimeAsync(5000);
		expect(disk.done).toEqual([]);
		draft.typed("Hello");
		await vi.advanceTimersByTimeAsync(5000);
		draft.typed("");
		await vi.advanceTimersByTimeAsync(5000);
		expect([disk.files.size, disk.done]).toEqual([0, ["Hello", "removed"]]);
	});

	it("is read from the file once; after that what was typed since is newer", async () => {
		const disk = new Disk();
		disk.files.set(PATH, "from yesterday");
		const draft = new Draft(disk, PATH);
		expect(await draft.load()).toBe("from yesterday");
		draft.typed("from today");
		expect(await draft.load()).toBe("from today");
		draft.typed("");
		expect(await draft.load()).toBe("");
	});

	it("is not lost to a first key pressed while the file is still being read", async () => {
		const disk = new Disk();
		disk.files.set(PATH, "from yesterday");
		const draft = new Draft(disk, PATH);
		const loading = draft.load();
		draft.typed("H");
		expect(await loading).toBe("from yesterday");
		expect(await draft.load()).toBe("H");
	});

	it("is written at the next chance when the disk refused it", async () => {
		const disk = new Disk();
		const draft = new Draft(disk, PATH);
		disk.broken = true;
		expect(await draft.load()).toBe("");
		draft.typed("Hello");
		await draft.flush();
		disk.broken = false;
		expect(await draft.load()).toBe("Hello");
		const again = draft.flush();
		await vi.advanceTimersByTimeAsync(100);
		await again;
		expect(disk.files.get(PATH)).toBe("Hello");
	});
});
