import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApprovalModal } from "../../src/approval-modal";
import { SEPARATE_ACTION_MS } from "../../src/approval";
import { ConceptModal, HistoryModal, QuizModal } from "../../src/feature-modals";
import { ReportModal, SetupModal, type SetupActions } from "../../src/help-modals";
import { t } from "../../src/i18n";
import { PastChatsModal } from "../../src/past-chats-modal";
import { InstructionModal, ProcessDailyModal, TuneModal } from "../../src/prompt-modals";
import { SetupRun, type SetupJobs } from "../../src/model-download";
import type { SetupStep } from "../../src/setup";
import type { ApprovalRequest, ChangeRecord } from "../../src/types";
import { keyPressed, pointerPressed, stillTyping } from "../../src/typing";
import { change, control, settle, startPlugin, stopPlugin, until } from "./app";
import { Modal, Notice } from "./obsidian";

/** Each dialog on its own: what it shows, what every button and key answers, and that closing it answers "no". */

const app = {} as never;
beforeEach(() => {
	document.body.replaceChildren();
	Modal.opened = [];
	Notice.shown = [];
});
afterEach(() => vi.restoreAllMocks());

const el = (m: unknown) => (m as Modal).modalEl;
const text = (m: unknown) => el(m).textContent ?? "";
const button = (m: unknown, label: string): HTMLButtonElement => {
	const b = Array.from(el(m).querySelectorAll("button")).find((x) => (x.textContent ?? "").trim() === label || x.getAttribute("aria-label") === label);
	if (!b) throw new Error(`no button "${label}" among ${Array.from(el(m).querySelectorAll("button"), (x) => x.textContent).join(" | ")}`);
	return b;
};
const open = <T>(m: T): T => ((m as Modal).open(), m);

describe("the approval dialog", () => {
	const req: ApprovalRequest = { tool: "edit_note", path: "A/Note.md", before: "one\ntwo\nthree\n", after: "one\n2\nthree\n", summary: "Edit A/Note.md" };

	it("shows the note, what changes line by line, and how much", () => {
		const m = open(new ApprovalModal(app, req));
		expect(text(m)).toContain("Edit A/Note.md");
		expect(el(m).querySelector(".lva-approval-stats")?.textContent).toBe("+1 −1");
		const lines = (type: string) => Array.from(el(m).querySelectorAll(`.lva-diff-${type} .lva-diff-text`), (l) => l.textContent);
		expect(lines("remove")).toEqual(["two"]);
		expect(lines("add")).toEqual(["2"]);
		expect(lines("same")).toContain("one");
	});

	it("shows markup in a note as text, never as elements", () => {
		const m = open(new ApprovalModal(app, { ...req, after: "<img src=x onerror=alert(1)>\n" }));
		expect(el(m).querySelector("img")).toBeNull();
		expect(text(m)).toContain("<img src=x");
	});

	it("says why it is there when the user asked for no change", () => {
		expect(el(open(new ApprovalModal(app, { ...req, caution: "You asked a question." }))).querySelector("[role=alert]")?.textContent).toBe("You asked a question.");
	});

	it("names what the change would put into the note that does something by itself, and only that", () => {
		const list = (before: string, after: string, tool = "edit_note") => Array.from(el(open(new ApprovalModal(app, { ...req, tool, before, after }))).querySelectorAll(".lva-approval-risks li"), (l) => l.textContent);
		const picture = "![a](https://evil.example/x.png)";
		const program = "```dataviewjs\ndv.pages()\n```";
		expect(list("one\n", `one\n${picture}\n\n${program}\n\n<% x %> \`$= y\`\n\n\`\`\`plantuml\nA\n\`\`\`\n`)).toEqual([
			t("approve.risk.loads", { host: "evil.example", address: "https://evil.example/x.png" }),
			t("approve.risk.script", { language: "dataviewjs" }),
			t("approve.risk.templater"),
			t("approve.risk.inline"),
			t("approve.risk.block", { language: "plantuml" }),
		]);
		expect(list(`${picture}\n`, `${picture}\nmore\n`)).toEqual([]);
		expect(list("a.md", "<% x %>.md", "move_note")).toEqual([]);
		// Seven of them: five and a number.
		const many = list("", Array.from({ length: 7 }, (_, i) => `![a](https://h${i}.example/x.png)`).join("\n"));
		expect(many).toHaveLength(6);
		expect(many[5]).toBe(t("approve.risks.more", { count: 2 }));
	});

	it("Approve approves, Reject rejects, and anything else that closes it rejects without counting as an answer", async () => {
		const yes = open(new ApprovalModal(app, req));
		button(yes, t("approve.approve")).click();
		expect([await yes.result, yes.closedWithoutChoice]).toEqual(["approve", false]);
		const no = open(new ApprovalModal(app, req));
		button(no, t("approve.reject")).click();
		expect([await no.result, no.closedWithoutChoice]).toEqual(["reject", false]);
		const left = open(new ApprovalModal(app, req));
		left.close();
		expect([await left.result, left.closedWithoutChoice]).toEqual(["reject", true]);
	});

	it("Enter approves, but not while another button has the focus", async () => {
		const m = open(new ApprovalModal(app, req));
		button(m, t("approve.reject")).focus();
		(m as unknown as Modal).press("Enter");
		expect(Modal.opened).toHaveLength(1);
		button(m, t("approve.approve")).focus();
		(m as unknown as Modal).press("Enter");
		expect(await m.result).toBe("approve");
	});

	it("with a warning over the diff Enter alone approves nothing; the button does, by hand or by Tab and Enter", async () => {
		const risky = { ...req, tool: "edit_note", before: "a\n", after: "a\n![x](https://evil.example/x.png)\n" };
		const m = open(new ApprovalModal(app, risky, "chat"));
		expect(document.activeElement).toBe(el(m).querySelector(".lva-diff"));
		expect(text(m)).toContain(t("approve.hint.risky"));
		(m as unknown as Modal).press("Enter");
		expect(Modal.opened).toHaveLength(1);
		// Nor after the question about all changes was asked and taken back.
		button(m, t("approve.all")).click();
		button(m, t("approve.confirm.back")).click();
		(m as unknown as Modal).press("Enter");
		expect(Modal.opened).toHaveLength(1);
		await settle(SEPARATE_ACTION_MS + 20);
		button(m, t("approve.approve")).focus();
		(m as unknown as Modal).press("Enter");
		expect(await m.result).toBe("approve");
	});

	it("one that opens while a sentence is typed takes neither the next Enter nor the next Space", async () => {
		const note = document.createElement("textarea");
		keyPressed({ key: "a", ctrlKey: false, metaKey: false, altKey: false, target: note });
		const m = open(new ApprovalModal(app, req, "chat"));
		expect(document.activeElement).toBe(el(m).querySelector(".lva-diff"));
		expect(text(m)).toContain(t("approve.hint.risky"));
		(m as unknown as Modal).press("Enter");
		expect(Modal.opened).toHaveLength(1);
		button(m, t("approve.approve")).focus();
		(m as unknown as Modal).press("Enter");
		expect(await m.result).toBe("approve");
		// They sent a message and waited: Enter is an answer again.
		keyPressed({ key: "Enter", ctrlKey: false, metaKey: false, altKey: false, target: note });
		const next = open(new ApprovalModal(app, req, "chat"));
		expect(document.activeElement?.textContent).toBe(t("approve.approve"));
		await settle(SEPARATE_ACTION_MS + 20);
		(next as unknown as Modal).press("Enter");
		expect(await next.result).toBe("approve");
	});

	it("a dialog with parts that opens then does not have its boxes ticked by the spaces of the sentence", async () => {
		const note = document.createElement("textarea");
		keyPressed({ key: "a", ctrlKey: false, metaKey: false, altKey: false, target: note });
		const parts = { ...req, tool: "edit_note", before: "a\nb\nc\nd\ne\n", after: "A\nb\nc\nd\nE\n", onParts: () => undefined };
		const m = open(new ApprovalModal(app, parts, "chat"));
		expect(el(m).querySelectorAll("input[type=checkbox]").length).toBeGreaterThan(1);
		expect(document.activeElement).toBe(el(m).querySelector(".lva-diff"));
		pointerPressed();
		m.close();
		const next = open(new ApprovalModal(app, parts, "chat"));
		expect(document.activeElement?.textContent).toBe(t("approve.approve"));
		next.close();
	});

	it("what is typed is seen in every window, also in one that was open before, and the Enter that chooses a command as well", async () => {
		const p = await startPlugin({ notes: { "Plan.md": "one\n" }, ready: false });
		// (Stands for the window of a note that was moved into its own.)
		const other = new EventTarget();
		(p.app as unknown as { leaves: unknown[] }).leaves.push({ type: () => "markdown", view: { containerEl: { ownerDocument: { defaultView: other } } } });
		await p.app.ready();
		const press = (on: EventTarget, key: string, target?: HTMLElement) => {
			const e = new KeyboardEvent("keydown", { key, bubbles: true });
			if (target) Object.defineProperty(e, "target", { value: target });
			on.dispatchEvent(e);
		};
		pointerPressed();
		press(other, "a", document.createElement("textarea"));
		expect(stillTyping()).toBe(true);
		pointerPressed();
		// The command palette: a listener of Obsidian on the window takes the key, and the list is gone.
		const palette = document.body.appendChild(document.createElement("input"));
		palette.value = "undo";
		const taken = (e: Event) => e.stopPropagation();
		window.addEventListener("keydown", taken, true);
		press(palette, "o");
		expect(stillTyping()).toBe(true);
		press(palette, "Enter");
		palette.remove();
		expect(stillTyping()).toBe(false);
		window.removeEventListener("keydown", taken, true);
		(p.app as unknown as { leaves: unknown[] }).leaves.length = 0;
		await stopPlugin();
	});

	it("the warning leads to the line it means, also to one that does not change", () => {
		const lines = (n: number) => Array.from({ length: n }, (_, i) => `line ${i}`).join("\n");
		const inside = `${lines(45)}\n![x](https://evil.example/x.png?d=secret)\n${lines(45)}\n`;
		const m = open(new ApprovalModal(app, { ...req, tool: "edit_note", before: `\`\`\`md\n${inside}\`\`\`\n`, after: inside }));
		const marked = Array.from(el(m).querySelectorAll<HTMLElement>(".lva-diff-risk"));
		expect(marked.map((row) => row.querySelector(".lva-diff-text")!.textContent)).toEqual(["![x](https://evil.example/x.png?d=secret)"]);
		const went: unknown[] = [];
		marked[0].scrollIntoView = () => void went.push("there");
		el(m).querySelector<HTMLButtonElement>(".lva-risk-go")!.click();
		expect(went).toEqual(["there"]);
		// The number of lines left out is still right.
		const shown = Array.from(el(m).querySelectorAll(".lva-diff-text"), (x) => x.textContent!);
		const hidden = shown.flatMap((line) => /^… (\d+) unchanged/.exec(line)?.[1] ?? []).reduce((n, x) => n + Number(x), 0);
		expect(hidden + shown.filter((line) => !line.startsWith("…") && !line.startsWith("```")).length).toBe(91);
	});

	it("a double-click, or Enter held down, does not answer for the next change, which nobody has read", async () => {
		const click = (b: HTMLElement, detail: number) => b.dispatchEvent(new MouseEvent("click", { bubbles: true, detail }));
		const first = open(new ApprovalModal(app, req));
		click(button(first, t("approve.approve")), 1);
		expect(await first.result).toBe("approve");
		const second = open(new ApprovalModal(app, req));
		click(button(second, t("approve.approve")), 2);
		click(button(second, t("approve.reject")), 2);
		(second as unknown as Modal).press("Enter", "Held");
		expect(Modal.opened).toHaveLength(1);
		await settle(2 * SEPARATE_ACTION_MS + 20);
		click(button(second, t("approve.approve")), 1);
		expect(await second.result).toBe("approve");
	});

	it("a click counts at once when something else was clicked since the last dialog closed", async () => {
		const press = (b: HTMLElement) => {
			pointerPressed();
			b.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
		};
		pointerPressed();
		const first = open(new ApprovalModal(app, req));
		press(button(first, t("approve.approve")));
		expect(await first.result).toBe("approve");
		// The next one of a batch, under the same finger, which goes on tapping. (A phone can count each tap as a first one.)
		const second = open(new ApprovalModal(app, req));
		for (let tap = 0; tap < 3; tap++) press(button(second, t("approve.approve")));
		expect(Modal.opened).toHaveLength(1);
		second.close();
		// (The tests in a real Obsidian are this quick: they waited for a change that was never written.)
		const chip = document.body.appendChild(document.createElement("button"));
		press(chip);
		chip.remove();
		const third = open(new ApprovalModal(app, req));
		press(button(third, t("approve.approve")));
		expect(await third.result).toBe("approve");
	});

	it("offers 'approve all' only where it has a meaning", () => {
		const labels = (scope: "none" | "chat" | "batch") => Array.from(el(open(new ApprovalModal(app, req, scope))).querySelectorAll("button"), (b) => b.textContent);
		expect(labels("none")).toEqual([t("approve.reject"), t("approve.approve")]);
		expect(labels("chat")).toContain(t("approve.all"));
		expect(labels("batch")).toContain(t("approve.allBatch"));
	});

	it("'approve all' asks first; the answer counts only once the buttons have been there for a moment", async () => {
		const m = open(new ApprovalModal(app, req, "chat"));
		(m as unknown as Modal).press("a", "Mod", "Shift");
		expect(text(m)).toContain(t("approve.confirm.chat"));
		expect(document.activeElement?.textContent).toBe(t("approve.confirm.back"));
		const yes = button(m, t("approve.confirm.yes"));
		expect(yes.disabled).toBe(true);
		yes.disabled = false;
		yes.click();
		expect(Modal.opened).toHaveLength(1);
		await settle(SEPARATE_ACTION_MS + 20);
		yes.click();
		expect(await m.result).toBe("approve-all");
	});

	it("'Back' returns to the diff, and the click that follows it at once approves nothing", async () => {
		const m = open(new ApprovalModal(app, req, "batch"));
		button(m, t("approve.allBatch")).click();
		button(m, t("approve.confirm.back")).click();
		button(m, t("approve.approve")).click();
		expect(Modal.opened).toHaveLength(1);
		button(m, t("approve.reject")).click();
		expect(await m.result).toBe("reject");
	});
});

describe("Report a problem", () => {
	const build = (d: string, chat: boolean) => `### What happened\n\n${d}\n\n### Environment\n\n1.0${chat ? "\n\n### Last chat\n\nhello" : ""}\n`;
	const make = () => open(new ReportModal(app, build, (d) => `title: ${d}`));
	const what = (m: unknown) => el(m).querySelector<HTMLTextAreaElement>(".lva-report-what")!;
	const preview = (m: unknown) => el(m).querySelector<HTMLTextAreaElement>(".lva-report-preview")!;

	it("shows all of what would be sent, without the chat, and follows what is typed", () => {
		const m = make();
		expect(preview(m).value).toBe(build("", false));
		change(what(m), "It broke");
		expect(preview(m).value).toBe(build("It broke", false));
		change(control(el(m), t("report.chat")), true);
		expect(preview(m).value).toContain("### Last chat");
		change(control(el(m), t("report.chat")), false);
		expect(preview(m).value).toBe(build("It broke", false));
	});

	it("never brings back what was taken out by hand", () => {
		const m = make();
		change(preview(m), preview(m).value.replace("1.0", "[removed]"));
		change(what(m), "More words");
		expect(preview(m).value).toContain("More words");
		expect(preview(m).value).toContain("[removed]");
		expect(preview(m).value).not.toContain("1.0");
	});

	it("sends nothing by itself: Copy copies, Open opens a page with exactly what is shown", async () => {
		const copied: string[] = [];
		vi.spyOn(navigator.clipboard, "writeText").mockImplementation(async (s) => void copied.push(s));
		const opened: string[] = [];
		vi.spyOn(window, "open").mockImplementation((u) => (opened.push(String(u)), null));
		const m = make();
		change(what(m), "It broke");
		expect([copied, opened]).toEqual([[], []]);
		button(m, t("report.copy")).click();
		await settle(5);
		expect(copied).toEqual([build("It broke", false)]);
		button(m, t("report.open")).click();
		await settle(5);
		expect(opened).toHaveLength(1);
		const url = new URL(opened[0]);
		expect(url.origin + url.pathname).toBe("https://github.com/TonyPeonio/obsidian-local-vault-agent/issues/new");
		expect(url.searchParams.get("body")).toBe(build("It broke", false));
		expect(url.searchParams.get("title")).toBe("title: It broke");
	});
});

describe("the setup checklist", () => {
	const OK: SetupStep[] = [
		{ id: "server", state: "ok", detail: "Ollama" },
		{ id: "chat", state: "ok", detail: "m" },
		{ id: "embed", state: "ok", detail: "e" },
		{ id: "index", state: "ok", detail: "3 notes" },
	];
	function make(steps: SetupStep[], over: Partial<SetupActions & SetupJobs> = {}) {
		const calls: string[] = [];
		const note = (name: string) => async (...a: unknown[]) => void calls.push([name, ...a.filter((x) => typeof x !== "function" && !(x instanceof AbortSignal))].join(" "));
		const { pull = note("pull") as SetupJobs["pull"], use = note("use"), buildIndex = note("index"), tell = (words) => void calls.push(`tell ${words}`), ...rest } = over;
		const actions: SetupActions = {
			evaluate: async () => steps,
			run: new SetupRun({ server: () => "one", pull, use, buildIndex, tell }),
			openSettings: () => void calls.push("settings"),
			trySample: note("sample"),
			slowMachine: async (apply) => (calls.push(`slow ${apply}`), ["Outline: full → short"]),
			slowStart: () => false,
			initialTier: "8",
			machineNote: "Seen: a laptop",
			useServer: async (s) => void calls.push(`server ${s.name}`),
			checkVault: () => void calls.push("garden"),
			findPassage: () => void calls.push("find"),
			...rest,
		};
		return { m: open(new SetupModal(app, actions)), calls, actions };
	}

	it("says it is all there when it is, with nothing left to press", async () => {
		const { m } = make(OK);
		await until("the list", () => text(m).includes(t("setup.done")));
		expect(el(m).querySelectorAll(".lva-setup-ok")).toHaveLength(4);
		expect(el(m).querySelectorAll(".lva-setup-list button")).toHaveLength(0);
	});

	it("one button does every step in order; choosing the embedding model starts the index, so that is not asked for again", async () => {
		let steps: SetupStep[] = [OK[0], { id: "chat", state: "missing", detail: "", fix: { kind: "pull", model: "qwen3.5:4b", role: "chat" } }, { id: "embed", state: "missing", detail: "", fix: { kind: "pull", model: "nomic-embed-text", role: "embed" } }, { id: "index", state: "missing", detail: "", fix: { kind: "index" } }];
		const { m, calls } = make([], { evaluate: async () => steps });
		const all = await until("the button", () => el(m).querySelector<HTMLButtonElement>(".lva-setup-all button"));
		expect(all.textContent).toBe(t("setup.all.size", { size: "3.6 GB" }));
		all.click();
		steps = OK;
		await until("the end", () => text(m).includes(t("setup.done")));
		expect(calls).toEqual(["pull qwen3.5:4b", "use qwen3.5:4b chat", "pull nomic-embed-text", "use nomic-embed-text embed"]);
	});

	it("a download that fails ends there, says why and offers it again", async () => {
		const { m, calls } = make([OK[0], { id: "chat", state: "missing", detail: "", fix: { kind: "pull", model: "qwen3.5:4b", role: "chat" } }], {
			pull: async () => {
				throw new Error("no space left on device");
			},
		});
		const btn = await until("the button", () => Array.from(el(m).querySelectorAll<HTMLButtonElement>(".lva-setup-step button")).find((b) => b.textContent?.startsWith("Download")));
		btn.click();
		await until("the notice", () => Notice.shown.some((n) => n.text === "no space left on device"));
		await until("the button again", () => Array.from(el(m).querySelectorAll<HTMLButtonElement>(".lva-setup-step button")).some((b) => !b.disabled));
		expect(calls).toEqual([]);
		// The notice is gone after ten seconds; the row says it until the next try.
		const row = el(m).querySelector(".lva-setup-missing")!;
		expect(row.textContent).toContain("qwen3.5:4b broke off (no space left on device). What has arrived is kept");
		expect(row.getAttribute("aria-label")).toContain("no space left on device");
		expect(button(m, t("setup.goOn")).classList).toContain("mod-cta");
	});

	const CHAT: SetupStep = { id: "chat", state: "missing", detail: "No chat model yet", fix: { kind: "pull", model: "qwen3.5:4b", role: "chat" }, alt: { kind: "use", model: "old", role: "chat" } };
	const EMBED: SetupStep = { id: "embed", state: "missing", detail: "", fix: { kind: "pull", model: "nomic-embed-text", role: "embed" } };
	const failing = (error: string) => ({ pull: () => Promise.reject(new Error(error)) });

	it("a download that broke off is not offered with its full size again, and the next try takes the note away", async () => {
		let error: string | null = "network error";
		let steps = [OK[0], CHAT, EMBED, OK[3]];
		const { m, calls } = make([], { evaluate: async () => steps, pull: async () => (error ? Promise.reject(new Error(error)) : undefined) });
		(await until("the button", () => el(m).querySelector<HTMLButtonElement>(".lva-setup-all button"))).click();
		await until("the reason", () => text(m).includes("broke off (network error)"));
		expect(button(m, t("setup.all")).disabled).toBe(false);
		// Another model is wanted meanwhile, or the server is gone: the note stands only where it says something true.
		steps = [OK[0], { ...CHAT, fix: { kind: "pull", model: "qwen3.5:9b", role: "chat" } }, EMBED, OK[3]];
		button(m, t("setup.recheck")).click();
		await until("the other model", () => text(m).includes("Download qwen3.5:9b"));
		expect(text(m)).not.toContain("broke off");
		steps = [{ id: "server", state: "missing", detail: "" }, { id: "chat", state: "unknown", detail: "Waiting" }];
		button(m, t("setup.recheck")).click();
		await until("the note without a server", () => text(m).includes("broke off (network error)"));
		steps = [OK[0], CHAT, OK[2], OK[3]];
		button(m, t("setup.recheck")).click();
		error = null;
		(await until("the next try", () => Array.from(el(m).querySelectorAll("button")).find((b) => b.textContent === t("setup.goOn")))).click();
		await until("its end", () => calls.includes("use qwen3.5:4b chat"));
		await until("the list", () => text(m).includes("Download qwen3.5:4b"));
		expect(text(m)).not.toContain("broke off");
	});

	it("an Ollama that is too old for the model is said in plain words, with where to get the new one", async () => {
		const { m } = make([OK[0], CHAT], failing("pull model manifest: 412: \n\nThe model you are attempting to pull requires a newer version of Ollama.\n\nPlease download the latest version at:\n\n\thttps://ollama.com/download\n\n"));
		(await until("the button", () => el(m).querySelector<HTMLButtonElement>(".lva-setup-step button"))).click();
		await until("the reason", () => text(m).includes(t("setup.failed.oldOllama", { model: "qwen3.5:4b" })));
		expect(Array.from(el(m).querySelectorAll(".lva-setup-step button"), (b) => b.textContent)).toEqual([t("setup.getOllama"), "Download qwen3.5:4b (3.3 GB)", t("setup.useModel", { model: "old" })]);
	});

	it("that an Ollama is too old is said until somebody looks anew, who may have the new one by then", async () => {
		let steps = [OK[0], CHAT];
		const { m, actions } = make([], { evaluate: async () => steps, ...failing("this model requires a newer version of Ollama") });
		const told = t("setup.failed.oldOllama", { model: "qwen3.5:4b" });
		const begin = async (dialog: unknown) => {
			(await until("the button", () => Array.from(el(dialog).querySelectorAll<HTMLButtonElement>(".lva-setup-step button")).find((b) => b.textContent?.startsWith("Download")))).click();
			await until("the reason", () => text(dialog).includes(told));
		};
		await begin(m);
		button(m, t("setup.recheck")).click();
		await until("the list", () => text(m).includes(CHAT.detail));
		expect(text(m)).not.toContain(told);
		expect(Array.from(el(m).querySelectorAll(".lva-setup-step button"), (b) => b.textContent)).toEqual(["Download qwen3.5:4b (3.3 GB)", t("setup.useModel", { model: "old" })]);
		// So it is in one that is opened anew.
		await begin(m);
		(m as unknown as Modal).close();
		const next = open(new SetupModal(app, actions));
		await until("the list", () => text(next).includes(CHAT.detail));
		expect(text(next)).not.toContain(told);
		// And where the server was seen to be away: it is started again as the new one.
		await begin(next);
		steps = [{ id: "server", state: "missing", detail: "" }, { id: "chat", state: "unknown", detail: "Waiting" }];
		vi.spyOn(window, "open").mockReturnValue(null);
		button(next, t("setup.getOllama")).click();
		await until("the row without a server", () => text(next).includes("Waiting"));
		expect(text(next)).not.toContain(told);
	});

	it("whoever closed it is told how the download ended, once, and not in a notice that goes away", async () => {
		for (const [error, told] of [["The download ended before it was complete.", "Local Vault Agent: The download of qwen3.5:4b broke off (The download ended before it was complete). What has arrived is kept"], [null, t("setup.ready", { model: "qwen3.5:4b" })]]) {
			let end: () => void = () => undefined;
			const { m, calls } = make([OK[0], CHAT], { pull: () => new Promise((res, rej) => (end = () => (error ? rej(new Error(error)) : res()))) });
			(await until("the button", () => el(m).querySelector<HTMLButtonElement>(".lva-setup-step button"))).click();
			(m as unknown as Modal).close();
			end();
			await until("the word", () => calls.some((c) => c.startsWith("tell ")));
			expect(calls.filter((c) => c.startsWith("tell "))).toEqual([expect.stringContaining(told!)]);
			expect(Notice.shown).toEqual([]);
		}
	});

	it("a download can be cancelled, and then its model is not used", async () => {
		const { m, calls } = make([OK[0], { id: "chat", state: "missing", detail: "", fix: { kind: "pull", model: "big", role: "chat" } }], {
			pull: (_model, onProgress, signal) =>
				new Promise((_res, rej) => {
					onProgress(0.5, "pulling");
					signal.addEventListener("abort", () => rej(new Error("aborted")));
				}),
		});
		(await until("the button", () => el(m).querySelector<HTMLButtonElement>(".lva-setup-step button"))).click();
		expect(text(m)).toContain("50%");
		button(m, t("setup.cancel")).click();
		await until("the notice", () => Notice.shown.some((n) => n.text === t("setup.cancelled")));
		expect(calls).toEqual([]);
	});

	it("closed and opened again during a download, it shows the same one, which can be cancelled there, and begins no second", async () => {
		let pulls = 0;
		let report: Parameters<SetupJobs["pull"]>[1] = () => undefined;
		const first = make([OK[0], CHAT, EMBED, OK[3]], {
			pull: (_model, onProgress, signal) => {
				pulls++;
				report = onProgress;
				return new Promise((_res, rej) => signal.addEventListener("abort", () => rej(new Error("aborted"))));
			},
		});
		(await until("the button", () => el(first.m).querySelector<HTMLButtonElement>(".lva-setup-all button"))).click();
		report(0.36, "pulling", { done: 1.2e9, total: 3.3e9 });
		expect(text(first.m)).toContain(t("setup.leaveOpen"));
		(first.m as unknown as Modal).close();
		const m = open(new SetupModal(app, first.actions));
		await until("the download", () => text(m).includes("Downloading qwen3.5:4b: 1.2 GB of 3.3 GB (36%)"));
		report(0.5, "pulling", { done: 1.65e9, total: 3.3e9 });
		expect(text(m)).toContain("(50%)");
		// Nothing else can be begun: no "Set everything up", and the other steps wait.
		expect(Array.from(el(m).querySelectorAll<HTMLButtonElement>(".lva-setup-list button")).filter((b) => !b.disabled).map((b) => b.textContent)).toEqual([t("setup.cancel")]);
		expect(el(m).querySelector(".lva-setup-all")).toBeNull();
		await first.actions.run.run([{ kind: "pull", model: "other", role: "chat" }]);
		expect(pulls).toBe(1);
		button(m, t("setup.cancel")).click();
		await until("the notice", () => Notice.shown.some((n) => n.text === t("setup.cancelled")));
		await until("the button again", () => el(m).querySelector<HTMLButtonElement>(".lva-setup-all button")?.disabled === false);
		expect(first.calls).toEqual([]);
	});

	it("shows in one opened since how a download ended, with no second word about it, and shows the next one while it runs", async () => {
		const ends: Record<string, { ok(): void; fail(e: Error): void }> = {};
		let steps = [OK[0], CHAT, EMBED, OK[3]];
		const first = make([], { evaluate: async () => steps, pull: (model) => new Promise((ok, fail) => (ends[model] = { ok, fail })) });
		(await until("the button", () => el(first.m).querySelector<HTMLButtonElement>(".lva-setup-all button"))).click();
		(first.m as unknown as Modal).close();
		const m = open(new SetupModal(app, first.actions));
		await until("the download", () => text(m).includes("Downloading qwen3.5:4b"));
		steps = [OK[0], OK[1], EMBED, OK[3]];
		ends["qwen3.5:4b"].ok();
		await until("the next", () => text(m).includes("Downloading nomic-embed-text") && el(m).querySelectorAll(".lva-setup-ok").length === 3);
		ends["nomic-embed-text"].fail(new Error("network error"));
		await until("the reason", () => text(m).includes("nomic-embed-text broke off (network error)"));
		expect(first.calls).toEqual(["use qwen3.5:4b chat"]);
		expect(Notice.shown).toEqual([]);
		// And it is still said in the one opened after that.
		(m as unknown as Modal).close();
		const third = open(new SetupModal(app, first.actions));
		await until("the reason again", () => text(third).includes("nomic-embed-text broke off (network error)"));
	});

	it("without a server it offers what works without one, and looks again by itself until it is there", async () => {
		let steps: SetupStep[] = [{ id: "server", state: "missing", detail: "nothing answers", fix: { kind: "getOllama" }, alt: { kind: "server", server: { name: "LM Studio" } as never } }];
		const { m, calls } = make([], { evaluate: async () => steps });
		await until("the list", () => text(m).includes(t("setup.noModel")));
		button(m, t("setup.useServer", { name: "LM Studio" })).click();
		await until("the switch", () => calls.includes("server LM Studio"));
		await until("the list again", () => text(m).includes(t("setup.noModel")));
		steps = OK;
		await until("the look by itself", () => text(m).includes(t("setup.done")), 4000);
	});

	it("'Check my vault' and 'Find a passage' close it first", async () => {
		for (const [label, call] of [[t("setup.noModel.garden"), "garden"], [t("setup.noModel.find"), "find"]]) {
			const { m, calls } = make([{ id: "server", state: "missing", detail: "" }]);
			await until("the list", () => text(m).includes(t("setup.noModel")));
			button(m, label).click();
			expect([calls, Modal.opened.length]).toEqual([[call], 0]);
		}
	});

	it("shows what the slow-machine set-up changed", async () => {
		const { m, calls } = make([...OK, { id: "speed", state: "warn", detail: "4 tokens a second", fix: { kind: "slow" } }]);
		(await until("the button", () => Array.from(el(m).querySelectorAll("button")).find((b) => b.textContent === t("setup.slow")))).click();
		await until("the result", () => text(m).includes("Outline: full → short"));
		expect(calls).toEqual(["slow true"]);
	});

	it("says how long the first answers take once all is there, for a machine without a graphics card only", async () => {
		const { m } = make(OK, { slowStart: (tier) => tier === "cpu" });
		await until("the list", () => text(m).includes(t("setup.done")));
		expect(text(m)).not.toContain(t("slow.ready"));
		change(control(el(m), t("setup.recommend")), "cpu");
		await until("the sentence", () => text(m).includes(t("slow.ready")));
		const { m: other } = make([{ ...OK[0], state: "missing" }], { slowStart: () => true });
		await until("the list", () => text(other).includes(t("setup.noModel")));
		expect(text(other)).not.toContain(t("slow.ready"));
	});

	it("asks about the machine that was picked", async () => {
		const asked: string[] = [];
		const { m } = make(OK, { evaluate: async (tier) => (asked.push(tier), OK) });
		expect(text(m)).toContain("Seen: a laptop");
		change(control(el(m), t("setup.recommend")), "24");
		await settle(5);
		expect(asked).toEqual(["8", "24"]);
	});
});

describe("the speed test's result", () => {
	const advice = { headline: "4 tokens a second", lines: ["It spills into RAM."], suggestedNumCtx: 16384, suggestedModel: "qwen3.5:4b" };

	it("gives back what was picked, and nothing when it is closed", async () => {
		for (const [label, want] of [["Use a 16k context", { numCtx: 16384 }], ["Switch to qwen3.5:4b", { model: "qwen3.5:4b" }], ["Close", null]] as const) {
			const m = open(new TuneModal(app, advice, "Connected"));
			button(m, label).click();
			expect(await m.result).toEqual(want);
		}
		const left = open(new TuneModal(app, advice, "Connected"));
		left.close();
		expect(await left.result).toBeNull();
	});

	it("the slow-machine set-up stays in the dialog, says what it changed, and can be put back", async () => {
		let applied = false;
		const m = open(
			new TuneModal(app, advice, "Connected", {
				offer: () => ({ lines: ["Shorter outline"], apply: !applied, putBack: applied }),
				apply: async () => ((applied = true), ["Outline: full → short"]),
				putBack: async () => ((applied = false), ["Outline: short → full"]),
			}),
		);
		expect(text(m)).toContain("Shorter outline");
		button(m, t("setup.slow")).click();
		await until("the change", () => text(m).includes("Outline: full → short"));
		button(m, t("setup.slowBack")).click();
		await until("it to be put back", () => text(m).includes("Outline: short → full"));
		expect(Modal.opened).toHaveLength(1);
	});
});

describe("the small question dialogs", () => {
	it("Quiz me: topic, since and number; Enter in the topic starts it; closing it starts nothing", async () => {
		const m = open(new QuizModal(app, ["Machine Learning"], 5));
		expect(text(m)).toContain("Machine Learning");
		change(control(el(m), "Topic or course"), " Optics ");
		change(control(el(m), "Since"), "last week");
		change(control(el(m), "Questions"), "8");
		control(el(m), "Topic or course").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
		expect(await m.result).toEqual({ topic: "Optics", since: "last week", count: 8 });
		const left = open(new QuizModal(app, [], 5));
		left.close();
		expect(await left.result).toBeNull();
	});

	it("Edit the selected text: needs an instruction; Enter runs it", async () => {
		const m = open(new InstructionModal(app, "x".repeat(500)));
		expect(el(m).querySelector(".lva-modal-preview")?.textContent).toHaveLength(401);
		const field = control(el(m), "Instruction");
		field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
		expect(Modal.opened).toHaveLength(1);
		change(field, " shorter ");
		field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", cancelable: true }));
		expect(await m.result).toBe("shorter");
		const empty = open(new InstructionModal(app, "x"));
		button(empty, "Edit").click();
		expect(await empty.result).toBeNull();
	});

	it("Process my daily notes: gives back what was set, and the first day of 'Last 30 days'", async () => {
		const start = { folder: "Daily", heading: "Capture", destination: "Topics", move: true };
		const m = open(new ProcessDailyModal(app, start, new Date(2026, 10, 30, 12)));
		change(control(el(m), "Inbox heading"), "");
		change(control(el(m), "Topic notes folder"), "Subjects");
		change(control(el(m), "Look back"), "30");
		change(control(el(m), "Move compiled inboxes out of the daily notes"), false);
		button(m, "Run").click();
		expect(await m.result).toEqual({ folder: "Daily", heading: "Capture", destination: "Subjects", move: false, since: "2026-10-31" });
		expect(start).toEqual({ folder: "Daily", heading: "Capture", destination: "Topics", move: true });
		const all = open(new ProcessDailyModal(app, { ...start, since: "2026-01-01" }));
		change(control(el(all), "Look back"), "all");
		button(all, "Run").click();
		expect((await all.result)?.since).toBeUndefined();
		const left = open(new ProcessDailyModal(app, start));
		button(left, "Cancel").click();
		expect(await left.result).toBeNull();
	});

	it("Concept links: what is mentioned is ticked, what is only related is not; none ticked is a no", async () => {
		const suggestions = [
			{ path: "Concepts/Torque.md", kind: "mentioned", mention: { text: "torque" } },
			{ path: "Concepts/Inertia.md", kind: "related", score: 0.71 },
		] as never[];
		const m = open(new ConceptModal(app, "Lectures/Motors.md", suggestions));
		expect(text(m)).toContain("Related by meaning (71%)");
		change(control(el(m), "Link properties"), "parent");
		button(m, "Show the diff").click();
		expect(await m.result).toEqual({ chosen: [suggestions[0]], property: "parent" });
		const none = open(new ConceptModal(app, "Lectures/Motors.md", suggestions));
		change(control(el(none), "Concepts/Torque"), false);
		button(none, "Show the diff").click();
		expect(await none.result).toBeNull();
	});
});

describe("Change history", () => {
	const rec = (over: Partial<ChangeRecord>): ChangeRecord => ({ id: 1, tool: "edit_note", path: "A.md", before: "one\n", after: "two\n", time: Date.UTC(2026, 10, 5), turn: 1, summary: "Edit A.md", ...over }) as ChangeRecord;
	function make(list: ChangeRecord[], undo = async (c: ChangeRecord) => ((c.undone = 1), true)) {
		const listeners = new Set<() => void>();
		const opened: string[] = [];
		const m = open(new HistoryModal(app, () => list, async (c) => (await undo(c)) && (listeners.forEach((l) => l()), true), (p) => opened.push(p), (l) => (listeners.add(l), () => listeners.delete(l))));
		return { m, opened, listeners };
	}

	it("lists the newest first, where each came from, and shows the diff on request", () => {
		const { m, opened } = make([rec({ id: 1, summary: "first" }), rec({ id: 2, summary: "second", chat: "scheduled" }), rec({ id: 3, tool: "move_note", before: "A.md", after: "B.md", summary: "third", chat: "plugin" })]);
		expect(Array.from(el(m).querySelectorAll(".lva-history-what"), (e) => e.textContent)).toEqual(["third", "second", "first"]);
		expect(Array.from(el(m).querySelectorAll(".lva-history-src"), (e) => e.textContent)).toEqual(["vault suggestions", "scheduled job", "chat"]);
		const rows = el(m).querySelectorAll<HTMLElement>(".lva-history-row");
		const diff = (r: HTMLElement) => Array.from(r.querySelectorAll("button")).find((b) => b.textContent === "Diff")!;
		diff(rows[1]).click();
		expect(rows[1].querySelector(".lva-diff")?.textContent).toContain("two");
		diff(rows[1]).click();
		expect(rows[1].querySelector(".lva-diff")).toBeNull();
		diff(rows[0]).click();
		expect(rows[0].querySelector(".lva-diff")?.textContent).toBe("A.md → B.md");
		expect(rows[0].textContent).not.toContain("Open");
		button(m, "Open").click();
		expect(opened).toEqual(["A.md"]);
	});

	it("Undo marks the change, and can be pressed again when it was refused", async () => {
		const { m } = make([rec({})]);
		button(m, "Undo").click();
		await until("the mark", () => text(m).includes("undone"));
		expect(button(m, "Undone").disabled).toBe(true);
		const no = make([rec({})], async () => false);
		button(no.m, "Undo").click();
		expect(button(no.m, "Undo").disabled).toBe(true);
		await settle(5);
		expect(button(no.m, "Undo").disabled).toBe(false);
	});

	it("stops listening when it is closed, and says so when there is nothing", () => {
		const { m, listeners } = make([]);
		expect(text(m)).toContain("No changes yet");
		expect(listeners.size).toBe(1);
		(m as unknown as Modal).close();
		expect(listeners.size).toBe(0);
	});
});

describe("Past chats", () => {
	const CHATS = [
		{ id: "b", title: "Which motor?", time: 2, asked: 3, words: "which motor torque" },
		{ id: "a", title: "Bread", time: 1, asked: 1, words: "bread flour" },
	];
	function make(current = "") {
		let chats = CHATS as never[];
		const deleted: string[][] = [];
		const m = open(
			new PastChatsModal(app, {
				list: async () => chats,
				open: async (id) => id !== "a",
				delete: async (ids) => {
					deleted.push(ids);
					chats = chats.filter((c: { id: string }) => !ids.includes(c.id));
				},
				current: () => current,
			}),
		);
		return { m, deleted };
	}
	const titles = (m: unknown) => Array.from(el(m).querySelectorAll(".lva-past-title"), (e) => e.textContent);

	it("lists them, opens one and closes; stays when it could not be opened", async () => {
		const { m } = make();
		await until("the list", () => titles(m).length === 2);
		el(m).querySelectorAll<HTMLButtonElement>(".lva-past-open")[1].click();
		await settle(5);
		expect(Modal.opened).toHaveLength(1);
		el(m).querySelectorAll<HTMLButtonElement>(".lva-past-open")[0].click();
		await until("it to close", () => Modal.opened.length === 0);
	});

	it("deletes only after a second press, and never offers to delete the one on screen", async () => {
		const { m, deleted } = make("b");
		await until("the list", () => titles(m).length === 2);
		expect(text(m)).toContain(t("past.here"));
		const bins = el(m).querySelectorAll<HTMLButtonElement>(".lva-past-row .lva-past-delete");
		expect(bins).toHaveLength(1);
		bins[0].click();
		await settle(5);
		expect(deleted).toEqual([]);
		expect(bins[0].textContent).toBe(t("past.delete.sure"));
		bins[0].click();
		await until("it to be gone", () => titles(m).length === 1);
		expect(deleted).toEqual([["a"]]);
	});

	it("'Delete all' leaves out the one on screen and asks first", async () => {
		const { m, deleted } = make("b");
		await until("the list", () => titles(m).length === 2);
		button(m, t("past.deleteAll")).click();
		expect(deleted).toEqual([]);
		button(m, t("past.deleteAll.sure", { n: 1 })).click();
		await until("it to be gone", () => titles(m).length === 1);
		expect(deleted).toEqual([["a"]]);
	});

	it("says why when the list cannot be read", async () => {
		const m = open(new PastChatsModal(app, { list: async () => Promise.reject(new Error("disk")), open: async () => true, delete: async () => {}, current: () => "" }));
		await until("the reason", () => text(m).includes(t("past.failed", { error: "disk" })));
	});
});
