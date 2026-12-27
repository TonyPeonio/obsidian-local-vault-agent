import { afterEach, expect, it } from "vitest";
import { t } from "../../src/i18n";
import { startPlugin, stopPlugin, until } from "./app";

/** On the whole plugin: a note the assistant changed, then renamed, and the change taken back. */

afterEach(stopPlugin);

const PLAN = "Ideas/Plan.md";
const append = { tool: "append_to_note", args: { path: PLAN, content: "beta" } };

it("a change is taken back in the note as it is called now, also after a restart", async () => {
	for (const again of [false, true]) {
		let p = await startPlugin({ notes: { [PLAN]: "alpha\n" }, settings: { preSearch: false, autoApproveEdits: true } });
		p.server.replies = [append, { content: "Added." }];
		await p.ask("Add beta to the plan");
		await until("the change", () => p.app.text(PLAN)?.includes("beta"));
		await p.answered();
		await p.app.fileManager.renameFile(p.app.file(PLAN), "Done/Great plan.md");
		if (again) {
			const tasks: Promise<unknown>[] = [];
			p.app.workspace.trigger("quit", { addPromise: (task: Promise<unknown>) => void tasks.push(task) });
			await Promise.all(tasks);
			p = await startPlugin({ notes: { "Done/Great plan.md": p.app.text("Done/Great plan.md")! }, files: Object.fromEntries(p.app.hidden) });
			await p.chat();
		}
		await p.ask("/undo");
		await p.click(t("approve.approve"));
		await until("the note as it was", () => p.app.text("Done/Great plan.md") === "alpha\n");
		expect(p.app.paths().filter((path) => path.endsWith(".md"))).toEqual(["Done/Great plan.md"]);
	}
});

it("and what one message changed and moved is taken back whole", async () => {
	const p = await startPlugin({ notes: { [PLAN]: "alpha\n" }, settings: { preSearch: false, autoApproveEdits: true } });
	p.server.replies = [append, { tool: "move_note", args: { path: PLAN, new_path: "Done/Plan.md" } }, { tool: "append_to_note", args: { path: "Done/Plan.md", content: "gamma" } }, { content: "Done." }];
	await p.ask("Add beta to the plan, move it to Done and add gamma");
	await until("the changes", () => p.app.text("Done/Plan.md")?.includes("gamma"));
	await p.answered();
	void p.ask("/undo-all");
	for (const n of [1, 2, 3]) {
		await p.click(t("approve.approve"));
		await until(`change ${n}`, () => p.notices.filter((notice) => notice.startsWith("Undone")).length === n);
	}
	await until("the note as it was", () => p.app.text(PLAN) === "alpha\n");
	expect(p.app.paths().filter((path) => path.endsWith(".md"))).toEqual([PLAN]);
});
