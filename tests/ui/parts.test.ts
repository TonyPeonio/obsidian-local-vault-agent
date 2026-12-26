import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ApprovalModal } from "../../src/approval-modal";
import { SEPARATE_ACTION_MS } from "../../src/approval";
import { UNASKED_WRITE_CAUTION } from "../../src/agent";
import { t } from "../../src/i18n";
import type { ApprovalRequest, TakenParts } from "../../src/types";
import { stopwatch } from "../spent";
import { settle, startPlugin, stopPlugin, until } from "./app";
import { Modal, Notice } from "./obsidian";

/** Leaving parts of a change out: the boxes in the diff, and that what is written, undone and told to the model is what was ticked. */

const BEFORE = "# Plan\n\nfirst\n\nsecond\n\nthird\n";
const AFTER = "# Plan\n\nFIRST\n\nSECOND\nand more\n\nTHIRD\n";
const parts = (el: HTMLElement) => Array.from(el.querySelectorAll<HTMLInputElement>(".lva-diff input[type=checkbox]"));
const allBox = (el: HTMLElement) => el.querySelector<HTMLInputElement>(".lva-approval-parts input")!;
const buttons = (el: HTMLElement) => Array.from(el.querySelectorAll("button"), (b) => b.textContent);
const cta = (el: HTMLElement) => el.querySelector<HTMLButtonElement>("button.mod-cta")!;
const hint = (el: HTMLElement) => el.querySelector(".lva-approval-hint")!.textContent;
const risks = (el: HTMLElement) => Array.from(el.querySelectorAll(".lva-approval-risks li"), (l) => l.textContent);

describe("the boxes in the diff dialog", () => {
	beforeEach(() => {
		document.body.replaceChildren();
		Modal.opened = [];
		Notice.shown = [];
	});

	function open(over: Partial<ApprovalRequest> = {}, all: "none" | "chat" = "none") {
		const taken: TakenParts[] = [];
		const m = new ApprovalModal({} as never, { tool: "replace_note", path: "Plan.md", before: BEFORE, after: AFTER, summary: "Rewrite Plan.md", onParts: (p) => taken.push(p), ...over }, all);
		m.open();
		const modal = m as unknown as Modal;
		return { m, modal, el: modal.modalEl, taken };
	}

	it("there are none where a change is taken as a whole, and nothing else is different there", () => {
		const whole = open({ onParts: undefined }).el;
		const one = open({ after: BEFORE.replace("first", "1st") }).el;
		const created = open({ tool: "create_note", before: "", after: "a\n\nb\n" }).el;
		for (const el of [whole, one, created]) {
			expect(el.querySelectorAll("input, label, .lva-diff-part, .lva-approval-parts")).toHaveLength(0);
			expect(buttons(el)).toEqual([t("approve.reject"), t("approve.approve")]);
			expect(Array.from(el.querySelector(".lva-diff")!.children).every((row) => row.classList.contains("lva-diff-line"))).toBe(true);
		}
		// The lines themselves are the same ones with boxes and without.
		const lines = (el: HTMLElement) => Array.from(el.querySelectorAll(".lva-diff-line"), (l) => `${l.className} ${l.textContent}`);
		expect(lines(open().el)).toEqual(lines(whole));
	});

	it("each part has one, ticked, that says which it is and what it is about", async () => {
		const { m, el, taken } = open();
		expect(parts(el).map((b) => b.checked)).toEqual([true, true, true]);
		expect(Array.from(el.querySelectorAll(".lva-diff .lva-diff-part-head"), (l) => l.textContent)).toEqual([t("approve.part", { n: 1, count: 3 }), t("approve.part", { n: 2, count: 3 }), t("approve.part", { n: 3, count: 3 })]);
		expect(parts(el)[1].getAttribute("aria-label")).toBe(t("approve.part.label", { n: 2, count: 3, added: 2, removed: 1, text: "SECOND" }));
		expect(el.querySelector(".lva-approval-parts")!.textContent).toContain(t("approve.parts", { count: 3 }));
		expect(document.activeElement).toBe(cta(el));
		// Nothing unticked: the button and what comes of it are what they always were.
		expect(buttons(el)).toEqual([t("approve.reject"), t("approve.approve")]);
		cta(el).click();
		expect([await m.result, taken]).toEqual(["approve", []]);
	});

	it("unticking one says how much is left, and Enter on the box approves that and nothing more", async () => {
		const { m, modal, el, taken } = open();
		parts(el)[1].click();
		expect(cta(el).textContent).toBe(t("approve.some", { taken: 2, count: 3 }));
		expect(el.querySelector(".lva-approval-stats")!.textContent).toBe("+2 −2");
		expect(el.querySelector(".lva-diff")!.getAttribute("aria-label")).toContain("+2 −2");
		expect(Array.from(el.querySelectorAll(".lva-diff-part"), (p) => p.classList.contains("lva-left-out"))).toEqual([false, true, false]);
		expect([allBox(el).checked, allBox(el).indeterminate]).toEqual([false, true]);
		parts(el)[1].focus();
		modal.press("Enter");
		expect(await m.result).toBe("approve");
		expect(taken).toEqual([{ text: "# Plan\n\nFIRST\n\nsecond\n\nTHIRD\n", count: 3, leftOut: [{ before: "second\n", after: "SECOND\nand more\n" }] }]);
	});

	it("ticked again, it is the whole change again", async () => {
		const { m, el, taken } = open();
		parts(el)[0].click();
		parts(el)[0].click();
		expect([cta(el).textContent, el.querySelector(".lva-approval-stats")!.textContent, allBox(el).checked, allBox(el).indeterminate]).toEqual([t("approve.approve"), "+4 −3", true, false]);
		cta(el).click();
		expect([await m.result, taken]).toEqual(["approve", []]);
	});

	it("with nothing ticked there is nothing to approve, by no button and no key; Reject and Esc are as ever", async () => {
		const { m, modal, el, taken } = open({}, "chat");
		allBox(el).click();
		expect(parts(el).map((b) => b.checked)).toEqual([false, false, false]);
		expect([cta(el).textContent, hint(el)]).toEqual([t("approve.approve"), t("approve.none")]);
		expect(Array.from(el.querySelectorAll("button"), (b) => b.disabled)).toEqual([false, true, true]);
		modal.press("Enter");
		modal.press("a", "Mod", "Shift");
		cta(el).disabled = false;
		cta(el).click();
		expect(Modal.opened).toHaveLength(1);
		expect(el.textContent).not.toContain(t("approve.confirm.chat"));
		// One of them again: that one can be approved.
		parts(el)[2].click();
		expect([cta(el).textContent, cta(el).disabled, hint(el)]).toEqual([t("approve.some", { taken: 1, count: 3 }), false, t("approve.hint.all")]);
		allBox(el).click();
		allBox(el).click();
		Array.from(el.querySelectorAll("button")).find((b) => b.textContent === t("approve.reject"))!.click();
		expect([await m.result, m.closedWithoutChoice, taken]).toEqual(["reject", false, []]);
		const left = open();
		parts(left.el)[0].click();
		left.m.close();
		expect([await left.m.result, left.m.closedWithoutChoice, left.taken]).toEqual(["reject", true, []]);
	});

	it("'Approve all' still asks first, and of this change writes only what is ticked", async () => {
		const { m, modal, el, taken } = open({}, "chat");
		parts(el)[0].click();
		modal.press("a", "Mod", "Shift");
		expect(el.textContent).toContain(t("approve.confirm.chat"));
		expect(hint(el)).toBe(t("approve.confirm.some", { taken: 2, count: 3 }));
		const yes = el.querySelector<HTMLButtonElement>(".lva-approve-all-yes")!;
		parts(el)[1].click();
		expect([hint(el), yes.disabled]).toEqual([t("approve.confirm.some", { taken: 1, count: 3 }), true]);
		parts(el)[2].click();
		await settle(SEPARATE_ACTION_MS + 20);
		// All of them were unticked while it asked.
		expect(yes.disabled).toBe(true);
		yes.disabled = false;
		yes.click();
		expect(Modal.opened).toHaveLength(1);
		parts(el)[2].click();
		expect(yes.disabled).toBe(false);
		yes.click();
		expect(await m.result).toBe("approve-all");
		expect(taken.map((p) => p.text)).toEqual(["# Plan\n\nfirst\n\nsecond\n\nTHIRD\n"]);
	});

	it("the warning is about what is ticked, and a double-click that makes it go does not end on Approve", async () => {
		const picture = "![a](https://evil.example/x.png)";
		const { m, el, taken } = open({ after: AFTER.replace("THIRD", picture) });
		expect(risks(el)).toEqual([t("approve.risk.loads", { host: "evil.example", address: "https://evil.example/x.png" })]);
		// Another part has nothing to do with it.
		parts(el)[0].click();
		expect(risks(el)).toHaveLength(1);
		parts(el)[2].click();
		expect(el.querySelector(".lva-approval-risks")).toBeNull();
		cta(el).click();
		expect(Modal.opened).toHaveLength(1);
		parts(el)[2].click();
		expect(risks(el)).toHaveLength(1);
		expect(el.querySelector(".lva-approval-risks")!.nextElementSibling!.className).toBe("lva-approval-meta");
		parts(el)[2].click();
		await settle(SEPARATE_ACTION_MS + 20);
		cta(el).click();
		expect(await m.result).toBe("approve");
		expect(taken[0].text).toBe("# Plan\n\nfirst\n\nSECOND\nand more\n\nthird\n");
	});

	it("it also names what only leaving a part out would bring in", () => {
		const before = "```\none\n![a](https://evil.example/x.png)\ntwo\n```\n";
		const { el } = open({ before, after: "one\nwords\ntwo\n" });
		expect(risks(el)).toEqual([]);
		// The picture stays, but is no longer in a block of code.
		parts(el)[1].click();
		expect(risks(el)).toEqual([t("approve.risk.loads", { host: "evil.example", address: "https://evil.example/x.png" })]);
	});

	it("half a move is said to be one: the text would be gone, or stand there twice", () => {
		const text = "A paragraph that is moved to the end.";
		const { el } = open({ before: `# Plan\n\n${text}\n\nfirst\n\nsecond\n`, after: `# Plan\n\nfirst\n\nsecond\n\n${text}\n` });
		expect(parts(el)).toHaveLength(2);
		const said = () => Array.from(el.querySelectorAll<HTMLElement>(".lva-approval-caution"), (c) => (c.style.display === "none" ? "" : c.textContent)).join("");
		expect(said()).toBe("");
		parts(el)[1].click();
		expect(said()).toBe(t("approve.parts.lost", { from: 1, to: 2 }));
		parts(el)[1].click();
		parts(el)[0].click();
		expect(said()).toBe(t("approve.parts.twice", { from: 1, to: 2 }));
		parts(el)[0].click();
		expect(said()).toBe("");
	});

	it("a long diff with many parts opens, and answers to a box, without a wait", () => {
		const lines = Array.from({ length: 4000 }, (_, i) => (i % 2 ? "" : `Line ${i} of the note, with some words in it.`));
		const after = lines.map((l, i) => (i % 8 === 2 ? `${l} And more.` : l)).join("\n");
		const { el } = open({ before: lines.join("\n"), after });
		const boxes = parts(el);
		expect(boxes).toHaveLength(500);
		const spent = stopwatch();
		for (let i = 0; i < 100; i++) boxes[i].click();
		allBox(el).click();
		allBox(el).click();
		expect(boxes.filter((b) => b.checked)).toHaveLength(0);
		allBox(el).click();
		boxes[499].click();
		expect(spent()).toBeLessThan(3000);
		expect(cta(el).textContent).toBe(t("approve.some", { taken: 499, count: 500 }));
	});
});

describe("leaving a part out, from the chat to the note and back", () => {
	afterEach(stopPlugin);
	const NOTE = "Ideas/Plan.md";
	const rewrite = { tool: "replace_note", args: { path: NOTE, content: AFTER } };
	const SOME = "# Plan\n\nFIRST\n\nsecond\n\nTHIRD\n";
	const toldNext = (p: { server: { chats: { messages: { role: string; content: string }[] }[] } }, request: number) => p.server.chats[request].messages.filter((m) => m.role === "tool").at(-1)!.content;

	it("the note, the undo and what the model is told are what was ticked", async () => {
		const p = await startPlugin({ notes: { [NOTE]: BEFORE } });
		p.server.replies = [rewrite, { content: "I changed two of them." }];
		await p.ask("Tidy the plan");
		const { modalEl } = await p.dialogWith(NOTE);
		parts(modalEl)[1].click();
		expect(p.app.text(NOTE)).toBe(BEFORE);
		await p.click(t("approve.some", { taken: 2, count: 3 }));
		await p.answered();
		expect(p.app.text(NOTE)).toBe(SOME);
		expect(toldNext(p, 1)).toContain("the user left out 1 of the 3 parts of this change");
		expect(toldNext(p, 1)).toContain('- still "second", not "SECOND and more"');
		await until("the history", () => p.stored("history.json"));
		expect(p.stored("history.json")).toMatchObject([{ tool: "replace_note", path: NOTE, before: BEFORE, after: SOME }]);

		p.run("undo-last-change");
		const undo = await p.dialogWith("Undo");
		// An undo has two places too, and is still one thing.
		expect(parts(undo.modalEl)).toEqual([]);
		await p.click(t("approve.approve"));
		await until("the note as it was", () => p.app.text(NOTE) === BEFORE);
	});

	it("also in a dialog that is there although changes are approved without asking", async () => {
		const p = await startPlugin({ notes: { [NOTE]: BEFORE }, settings: { autoApproveEdits: true } });
		p.server.replies = [rewrite, { content: "Done." }];
		await p.ask("What is in the plan?");
		const { modalEl } = await p.dialogWith(UNASKED_WRITE_CAUTION);
		parts(modalEl)[1].click();
		await p.click(t("approve.some", { taken: 2, count: 3 }));
		await p.answered();
		expect(p.app.text(NOTE)).toBe(SOME);
		expect(toldNext(p, 1)).toContain("left out 1 of the 3 parts");
	});

	it("'Approve all' with a part left out: this change without it, the next one whole and unasked", async () => {
		const p = await startPlugin({ notes: { [NOTE]: BEFORE, "B.md": BEFORE } });
		p.server.replies = [rewrite, { tool: "replace_note", args: { path: "B.md", content: AFTER } }, { content: "Done." }];
		await p.ask("Tidy both plans");
		const { modalEl } = await p.dialogWith(NOTE);
		parts(modalEl)[1].click();
		await p.click(t("approve.all"));
		await settle(SEPARATE_ACTION_MS + 30);
		await p.click(t("approve.confirm.yes"));
		await p.answered();
		expect([p.app.text(NOTE), p.app.text("B.md")]).toEqual([SOME, AFTER]);
	});

	it("concept links: the notice and the history do not count links that were left out", async () => {
		const p = await startPlugin({ notes: { [NOTE]: "About torque.\n\nAnd about gears.\n", "Concepts/Torque.md": "# Torque\n", "Concepts/Gears.md": "# Gears\n" } });
		const suggest = async () => {
			p.app.open(NOTE);
			p.run("suggest-concept-links");
			await p.dialogWith("Concept links");
			await p.click("Show the diff");
			return p.dialogWith("Link ");
		};
		const { modalEl } = await suggest();
		parts(modalEl)[1].click();
		await p.click(t("approve.some", { taken: 1, count: 2 }));
		await until("the notice", () => p.notices.includes(t("notice.concepts.inPart")));
		expect(p.app.text(NOTE)).toBe("About [[Concepts/Torque|torque]].\n\nAnd about gears.\n");
		expect(p.plugin.undo.latest()).toMatchObject({ after: p.app.text(NOTE), summary: t("history.inPart", { summary: "Link 2 concepts in Plan", taken: 1, count: 2 }) });
		await suggest();
		await p.click(t("approve.approve"));
		await until("the other notice", () => p.notices.includes("Linked 1 concept."));
		expect(p.app.text(NOTE)).toBe("About [[Concepts/Torque|torque]].\n\nAnd about [[Concepts/Gears|gears]].\n");
	});

	it("a fix of the vault check is taken or refused as a whole, as before", async () => {
		const p = await startPlugin({ notes: { "A.md": "see [[Old/Target]]\n\nand here\n\nagain [[Old/Target]]\n", "New/Target.md": "here\n" } });
		p.run("suggest-improvements");
		await p.click("Repoint 1 moved link");
		const { modalEl } = await p.dialogWith("A.md");
		expect(modalEl.querySelectorAll(".lva-diff-add")).toHaveLength(2);
		expect(modalEl.querySelectorAll("input")).toHaveLength(0);
	});
});
