import { describe, expect, it } from "vitest";
import { MessageQueue, queuePreview, restoredDraft, takenFrom, withDraft } from "../src/message-queue";

describe("MessageQueue", () => {
	it("sends in the order the messages were queued", () => {
		const q = new MessageQueue();
		q.add("first");
		q.add("second", false);
		q.add("third", true, ["Attachments/pic.png"]);
		expect(q.size).toBe(3);
		expect(q.next()).toMatchObject({ text: "first", attach: true, images: [] });
		expect(q.next()).toMatchObject({ text: "second", attach: false });
		expect(q.next()).toMatchObject({ text: "third", images: ["Attachments/pic.png"] });
		expect(q.next()).toBeNull();
		expect(q.size).toBe(0);
	});

	it("keeps the order when a message that could not be sent is put back", () => {
		const q = new MessageQueue();
		q.add("first");
		q.add("second");
		const item = q.next()!;
		q.putBack(item);
		expect(q.list.map((m) => m.text)).toEqual(["first", "second"]);
	});

	it("takes one message out by its id and leaves the rest", () => {
		const q = new MessageQueue();
		q.add("a");
		const b = q.add("b");
		q.add("c");
		expect(q.remove(b.id)?.text).toBe("b");
		expect(q.remove(b.id)).toBeNull();
		expect(q.list.map((m) => m.text)).toEqual(["a", "c"]);
	});

	it("gives every message its own id, also after the queue was emptied", () => {
		const q = new MessageQueue();
		const a = q.add("a");
		q.clear();
		const b = q.add("b");
		expect(b.id).not.toBe(a.id);
	});

	it("hands everything back on clear, in order, and is empty afterwards", () => {
		const q = new MessageQueue();
		q.add("a");
		q.add("b");
		expect(q.clear().map((m) => m.text)).toEqual(["a", "b"]);
		expect(q.size).toBe(0);
		expect(q.clear()).toEqual([]);
	});
});

describe("restoredDraft and queuePreview", () => {
	it("puts returned messages before what was being typed, one per paragraph", () => {
		const q = new MessageQueue();
		q.add("Summarise [[Plan]]");
		q.add("  and list the open questions  ");
		expect(restoredDraft(q.clear(), " then ")).toBe("Summarise [[Plan]]\n\nand list the open questions\n\nthen");
	});

	it("leaves the message box as it is when nothing was queued", () => {
		expect(restoredDraft([], "half a sentence")).toBe("half a sentence");
		expect(restoredDraft([], "")).toBe("");
	});

	it("knows what of a message put back into the box is not the person's own, and which notes that is from", () => {
		const returned = [{ text: "Explain The zebra ate my hat. simply", typed: 'Explain "the selected text" simply', from: ["Private/Diary.md"] }];
		expect(takenFrom("Explain The zebra ate my hat. simply", returned)).toEqual({ typed: 'Explain "the selected text" simply', from: ["Private/Diary.md"] });
		// Changed in the box, on the line of the note's text; and all of it deleted.
		expect(takenFrom("Explain The zebra ate my hat. in short", returned).from).toEqual(["Private/Diary.md"]);
		expect(takenFrom("What is for lunch?", returned)).toEqual({});
		expect(takenFrom("What is for lunch?", [])).toEqual({});
		const lines = [{ text: 'Shorten:\n"""\nfirst line of it\nsecond line of it\n"""', typed: 'Shorten:\n"""\n "the selected text" \n"""', from: ["A.md"] }, { text: "One of the plugin's own", from: ["B.md"] }];
		expect(takenFrom('Shorten this:\n"""\nfirst line of it\n"""\n\nOne of the plugin\'s own', lines)).toEqual({ typed: 'Shorten this:\n"""\n"""\n\nOne of the plugin\'s own', from: ["A.md", "B.md"] });
	});

	it("shows a queued message on one line, cut when long", () => {
		expect(queuePreview("two\nlines\n\n  here")).toBe("two lines here");
		const long = queuePreview("word ".repeat(100), 40);
		expect(long.length).toBeLessThanOrEqual(40);
		expect(long.endsWith("…")).toBe(true);
	});

	it("puts what a command adds before a message that is being typed, and loses neither", () => {
		expect(withDraft("About [[Plan]]: ", "what is still open?")).toBe("About [[Plan]]: what is still open?");
		expect(withDraft('About this selected text:\n"""\nGT2 belts\n"""\n\n', "are these the right ones?")).toBe('About this selected text:\n"""\nGT2 belts\n"""\n\nare these the right ones?');
		// Nothing typed: the new text alone. Nothing to add, or added already: the draft alone.
		expect(withDraft("About [[Plan]]: ", "")).toBe("About [[Plan]]: ");
		expect(withDraft("About [[Plan]]: ", " \n")).toBe("About [[Plan]]: ");
		expect(withDraft("", "half a sentence")).toBe("half a sentence");
		expect(withDraft("About [[Plan]]: ", "About [[Plan]]: what is still open?")).toBe("About [[Plan]]: what is still open?");
	});
});
