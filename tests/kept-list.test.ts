import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { KeptFile } from "../src/kept-list";

/** The change history and the changes waiting for a review, when their file cannot be read (what a user sees of it: ui/saved-files.test.ts). */

const PATH = "plugin/history.json";
const COPY = "plugin/history-unreadable.json";

class Disk {
	readonly files = new Map<string, string>();
	/** Another program holds the files: so many attempts to read one fail. */
	held = 0;
	full = false;
	exists = async (p: string) => this.files.has(p);
	read = async (p: string) => {
		if (this.held > 0) {
			this.held--;
			throw new Error("EBUSY");
		}
		return this.files.get(p)!;
	};
	write = async (p: string, data: string) => {
		if (this.full) throw new Error("ENOSPC");
		this.files.set(p, data);
	};
	remove = async (p: string) => void this.files.delete(p);
}
const over = (text: string) => {
	const disk = new Disk();
	disk.files.set(PATH, text);
	const said: string[] = [];
	return { disk, said, list: new KeptFile(disk, PATH, (copy) => said.push(copy)) };
};
async function read(list: KeptFile): Promise<unknown> {
	const got = list.read();
	await vi.runAllTimersAsync();
	return got;
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe("a list that another program holds at the start", () => {
	it("is read as soon as it is let go, and nothing is copied", async () => {
		const { disk, said, list } = over("[1,2]");
		disk.held = 4;
		expect(await read(list)).toEqual([1, 2]);
		await list.write([1, 2, 3]);
		expect([said, [...disk.files]]).toEqual([[], [[PATH, "[1,2,3]"]]]);
	});

	it("and is not let go for long: it is copied before the first change is written, not lost", async () => {
		const { disk, said, list } = over("[1,2]");
		disk.held = 7;
		expect(await read(list)).toBeNull();
		expect(said).toEqual([]);
		// Still held: nothing is written over it.
		await list.write([3]);
		expect(disk.files.get(PATH)).toBe("[1,2]");
		await list.write([3, 4]);
		expect([said, [...disk.files]]).toEqual([[COPY], [[PATH, "[3,4]"], [COPY, "[1,2]"]]]);
		await list.write([3, 4, 5]);
		expect([said, disk.files.size]).toEqual([[COPY], 2]);
	});
});

describe("a list that is broken", () => {
	it("is not written over while it cannot be copied", async () => {
		const { disk, said, list } = over('[{"id":');
		disk.full = true;
		expect(await read(list)).toBeNull();
		await list.write([1]);
		expect([said, [...disk.files]]).toEqual([[], [[PATH, '[{"id":']]]);
		disk.full = false;
		await list.write([1]);
		expect([said, [...disk.files]]).toEqual([[COPY], [[PATH, "[1]"], [COPY, '[{"id":']]]);
	});

	it("and was put right by a sync since the start: that one is copied too before it is written over", async () => {
		const { disk, said, list } = over('[{"id":');
		await read(list);
		disk.files.set(PATH, '[{"id":1}]');
		await list.write([2]);
		expect(said).toEqual([COPY, "plugin/history-unreadable-2.json"]);
		expect([...disk.files.values()]).toEqual(["[2]", '[{"id":', '[{"id":1}]']);
	});

	it("and is no longer needed: it is copied before it is removed", async () => {
		const { disk, said, list } = over('[{"id":');
		disk.full = true;
		await read(list);
		await list.remove();
		expect([...disk.files]).toEqual([[PATH, '[{"id":']]);
		disk.full = false;
		await list.remove();
		expect([said, [...disk.files]]).toEqual([[COPY], [[COPY, '[{"id":']]]);
	});

	it("is what the caller says is none", async () => {
		const { disk } = over('{"messages":[]}');
		const said: string[] = [];
		const file = (valid: (data: unknown) => boolean) => read(new KeptFile(disk, PATH, (copy) => said.push(copy), valid));
		expect([await file((d) => typeof d === "object"), said]).toEqual([{ messages: [] }, []]);
		expect([await file(() => false), said]).toEqual([null, [COPY]]);
	});
});
