import { describe, expect, it } from "vitest";
import { addRelatedSection, applyConceptLinks, conceptNames, isConceptNote, setLinkProperty, suggestConcepts } from "../src/concepts";
import type { NoteInfo } from "../src/types";

const note = (path: string): NoteInfo => ({ path, basename: path.split("/").pop()!.replace(/\.md$/, ""), folder: path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "", mtime: 0, ctime: 0, size: 1 });

describe("concept notes", () => {
	it("are in a concept folder, tagged, or typed", () => {
		expect(isConceptNote(note("Concepts/Entropy.md"), ["Concepts"])).toBe(true);
		expect(isConceptNote(note("School/Concepts/Entropy.md"), ["Concepts"])).toBe(true);
		expect(isConceptNote(note("Ideas/Entropy.md"), ["Concepts"])).toBe(false);
		expect(isConceptNote(note("Ideas/Entropy.md"), [], { tags: ["#concept"] })).toBe(true);
		expect(isConceptNote(note("Ideas/Entropy.md"), [], { frontmatter: { type: "Topic" } })).toBe(true);
	});

	it("go by their name and aliases", () => {
		expect(conceptNames(note("Concepts/Gradient Descent.md"), ["GD", "steepest descent"])).toEqual(["Gradient Descent", "steepest descent"]);
		expect(conceptNames(note("Concepts/Entropy.md"), "disorder, S")).toEqual(["Entropy", "disorder"]);
	});
});

const LECTURE = [
	"---",
	"course: PHYS 201",
	"---",
	"# 2026-11-02",
	"",
	"We derived entropy from counting microstates, then used gradient descent to fit the curve.",
	"Entropy again here. Already linked: [[Concepts/Heat Engines]].",
	"`entropy` in code is not a mention.",
].join("\n");

const CONCEPTS = ["Concepts/Entropy.md", "Concepts/Gradient Descent.md", "Concepts/Descent.md", "Concepts/Heat Engines.md", "Concepts/Carnot Cycle.md", "Concepts/Unrelated.md"].map((p) => ({ note: note(p), names: conceptNames(note(p), undefined) }));

describe("suggestConcepts", () => {
	it("finds first plain mentions, longest names first, skipping linked ones; then related ones by meaning", () => {
		const s = suggestConcepts({ path: "Courses/PHYS 201/2026-11-02.md", content: LECTURE }, CONCEPTS, [
			{ path: "Concepts/Carnot Cycle.md", score: 0.8 },
			{ path: "Concepts/Heat Engines.md", score: 0.9 },
			{ path: "Ideas/Not a concept.md", score: 0.99 },
		]);
		expect(s.map((x) => [x.path, x.kind])).toEqual([
			["Concepts/Gradient Descent.md", "mentioned"],
			["Concepts/Entropy.md", "mentioned"],
			["Concepts/Carnot Cycle.md", "related"],
		]);
		expect(s[1].mention).toEqual({ at: LECTURE.indexOf("entropy from"), text: "entropy" });
	});
});

describe("frontmatter and sections", () => {
	it("sets a link property, merging what is there", () => {
		expect(setLinkProperty("# Note\n", "parent", ["[[A]]"])).toBe('---\nparent:\n  - "[[A]]"\n---\n# Note\n');
		const fm = '---\ncourse: X\nparent: "[[A]]"\ntags: [a]\n---\nbody';
		expect(setLinkProperty(fm, "parent", ["[[A]]", "[[B]]"])).toBe('---\ncourse: X\nparent:\n  - "[[A]]"\n  - "[[B]]"\ntags: [a]\n---\nbody');
		const list = '---\nchild:\n  - "[[A|a]]"\n  - "[[C]]"\n---\nbody';
		expect(setLinkProperty(list, "child", ["[[a]]", "[[D]]"])).toBe('---\nchild:\n  - "[[A|a]]"\n  - "[[C]]"\n  - "[[D]]"\n---\nbody');
		expect(setLinkProperty("---\r\nx: 1\r\n---\r\nb", "parent", ["[[A]]"])).toBe('---\r\nx: 1\r\nparent:\r\n  - "[[A]]"\r\n---\r\nb');
	});

	it.each([
		// Items at the margin are as good YAML as those set in; what was left of them broke every property of the note.
		["items at the margin", 'parent:\n- "[[A]]"\n- "[[B]]"\ntags: [a]', 'parent:\n- "[[A]]"\n- "[[B]]"\n- "[[New]]"\ntags: [a]'],
		["set in further", 'parent:\n    - "[[A]]"', 'parent:\n    - "[[A]]"\n    - "[[New]]"'],
		["with an empty line and a remark", 'parent:\n  - "[[A]]" # first\n\n  # then\n  - "[[B]]"\n\ntags: a', 'parent:\n  - "[[A]]" # first\n\n  # then\n  - "[[B]]"\n  - "[[New]]"\n\ntags: a'],
		["other quotes, and an apostrophe in them", "parent:\n  - '[[Bayes'' theorem]]'", "parent:\n  - '[[Bayes'' theorem]]'\n  - \"[[New]]\""],
		["a value that is no link", "parent: Calculus", 'parent:\n  - Calculus\n  - "[[New]]"'],
		["values that are none, in a list", "parent:\n  - Calculus\n  - 12", 'parent:\n  - Calculus\n  - 12\n  - "[[New]]"'],
		["a list on one line", "parent: [\"[[A, B]]\", 'c, d', e f]", "parent:\n  - \"[[A, B]]\"\n  - 'c, d'\n  - e f\n  - \"[[New]]\""],
		["such a list over some lines", 'parent: [\n  "[[A]]",\n  "[[B]]"\n  ]', 'parent:\n  - "[[A]]"\n  - "[[B]]"\n  - "[[New]]"'],
		["an empty one", "parent: []", 'parent:\n  - "[[New]]"'],
		["links without quotes", "parent: [[A]], [[B]]", 'parent:\n  - "[[A]]"\n  - "[[B]]"\n  - "[[New]]"'],
		["one of them in a list", "parent:\n  - [[A]]", 'parent:\n  - "[[A]]"\n  - "[[New]]"'],
		["the empty item of a template", "parent:\n  - \nx: 1", 'parent:\n  - "[[New]]"\nx: 1'],
		["nothing", "parent:\nx: 1", 'parent:\n  - "[[New]]"\nx: 1'],
		["the link itself, with other words", "parent:\n- '[[new|N]]'", "parent:\n- '[[new|N]]'"],
		["properties of its own", "parent:\n  name: x\ny: 1", "parent:\n  name: x\ny: 1"],
		["a link without quotes beside others, in a list", 'parent: [[[Calculus]], "[[Analysis]]", Algebra]', 'parent:\n  - "[[Calculus]]"\n  - "[[Analysis]]"\n  - Algebra\n  - "[[New]]"'],
		["a remark behind the link", "parent: [[A]] # main", 'parent: # main\n  - "[[A]]"\n  - "[[New]]"'],
		["a remark behind the key", "parent: # the course\n  - a", 'parent: # the course\n  - a\n  - "[[New]]"'],
		["a remark behind the key with an apostrophe, quotes and brackets", 'parent: # the course\'s "main" notes, e.g. [[X]]\n  - "[[A]]"\n  - "[[B]]"', 'parent: # the course\'s "main" notes, e.g. [[X]]\n  - "[[A]]"\n  - "[[B]]"\n  - "[[New]]"'],
		["a remark in brackets above an item at the margin", "parent : # [old]\n- 'it''s'", "parent: # [old]\n- 'it''s'\n- \"[[New]]\""],
		["an item whose words stand on the line below", 'parent:\n  -\n    "[[A]]"', 'parent:\n  -\n    "[[A]]"\n  - "[[New]]"'],
		["an item without words before one with some", "parent:\n  -\n  - a", 'parent:\n  - a\n  - "[[New]]"'],
		["a remark at the margin above its items", 'parent:\n# courses\n- "[[A]]"\nx: 1', 'parent:\n# courses\n- "[[A]]"\n- "[[New]]"\nx: 1'],
		["a remark that belongs to the next", 'parent:\n  - "[[A]]"\n# who\nx: 1', 'parent:\n  - "[[A]]"\n  - "[[New]]"\n# who\nx: 1'],
		["a link with a sign that begins a remark", 'parent: "[[A #1]]"', 'parent:\n  - "[[A #1]]"\n  - "[[New]]"'],
		["an empty text", 'parent: ""\nx: 1', 'parent:\n  - "[[New]]"\nx: 1'],
		["null", "parent: null", 'parent:\n  - "[[New]]"'],
		["~", "parent: ~", 'parent:\n  - "[[New]]"'],
		["a list in a list", "parent: [a, [b, c]]", "parent: [a, [b, c]]"],
		["only lists in it", "parent: [[A], [B]]", "parent: [[A], [B]]"],
		["a text over some lines", "parent: |\n  a\n  b", "parent: |\n  a\n  b"],
		["a list that ends at the margin", 'parent: [\n  "[[A]]"\n]', 'parent: [\n  "[[A]]"\n]'],
	])("a property that has %s", (_what, before, after) => {
		expect(setLinkProperty(`---\n${before}\n---\nbody\n`, "parent", ["[[New]]"])).toBe(`---\n${after}\n---\nbody\n`);
	});

	it("finds the end of the properties as Obsidian does", () => {
		expect(setLinkProperty("---\nx: 1\n--- \nbody", "parent", ["[[A]]"])).toBe('---\nx: 1\nparent:\n  - "[[A]]"\n--- \nbody');
		expect(setLinkProperty("---\n---\nbody", "parent", ["[[A]]"])).toBe('---\nparent:\n  - "[[A]]"\n---\nbody');
		expect(setLinkProperty("---\nx: 1\n---\nbody", "parent", [])).toBe("---\nx: 1\n---\nbody");
	});

	it("writes no link to a note whose name no link can carry, but does not take its name for another one's", () => {
		const concepts = ["C# generics", "generics", "Recursion"].map((name) => ({ note: note(`Concepts/${name}.md`), names: [name] }));
		const found = suggestConcepts({ path: "L.md", content: "Today: C# generics.\n" }, concepts, [{ path: "Concepts/C# generics.md", score: 0.9 }, { path: "Concepts/Recursion.md", score: 0.8 }]);
		expect(found.map((s) => [s.kind, s.path])).toEqual([["related", "Concepts/Recursion.md"]]);
	});

	it("puts a link where the name stands, whatever stands before it, and in no code", () => {
		const concepts = [{ note: note("Concepts/Gradient Descent.md"), names: ["Gradient Descent"] }, { note: note("Concepts/Descent.md"), names: ["Descent"] }];
		const link = (content: string, path = "L1.md") => applyConceptLinks(content, suggestConcepts({ path, content }, concepts), "none");
		// "İ" in small letters is two signs, and moved every place after it by one.
		expect(link("In İstanbul, İzmir: we talked about gradient descent and more.\n")).toBe("In İstanbul, İzmir: we talked about [[Concepts/Gradient Descent|gradient descent]] and more.\n");
		expect(link("Like this:\n\n    run gradient descent\n\nand `gradient descent`.\n")).toBe("Like this:\n\n    run gradient descent\n\nand `gradient descent`.\n");
		expect(link("Like this:\n\n    run gradient descent\n\nand gradient descent.\n")).toBe("Like this:\n\n    run gradient descent\n\nand [[Concepts/Gradient Descent|gradient descent]].\n");
		// A longer name that gets no link, because it has one or is the note itself, is still not the shorter one.
		expect(link("[[Gradient Descent]]: how gradient descent works.\n")).toBe("[[Gradient Descent]]: how gradient descent works.\n");
		expect(link("How gradient descent works.\n", "Concepts/Gradient Descent.md")).toBe("How gradient descent works.\n");
	});

	it("adds related links under their heading once", () => {
		expect(addRelatedSection("text\n", ["Concepts/A.md"])).toBe("text\n\n## Related concepts\n\n- [[Concepts/A]]\n");
		const has = "text\n\n## Related concepts\n\n- [[Concepts/A]]\n\n## Next\nmore";
		expect(addRelatedSection(has, ["Concepts/A.md", "Concepts/B.md"])).toBe("text\n\n## Related concepts\n\n- [[Concepts/A]]\n- [[Concepts/B]]\n\n## Next\nmore");
	});

	it("applies the chosen links, related section and property in one change", () => {
		const s = suggestConcepts({ path: "L.md", content: LECTURE }, CONCEPTS, [{ path: "Concepts/Carnot Cycle.md", score: 0.7 }]);
		const out = applyConceptLinks(LECTURE, s, "parent");
		expect(out).toContain("We derived [[Concepts/Entropy|entropy]] from counting microstates, then used [[Concepts/Gradient Descent|gradient descent]] to fit");
		expect(out).toContain("Entropy again here.");
		expect(out).toContain("## Related concepts\n\n- [[Concepts/Carnot Cycle]]");
		expect(out).toMatch(/^---\ncourse: PHYS 201\nparent:\n {2}- "\[\[Concepts\/Gradient Descent\]\]"\n {2}- "\[\[Concepts\/Entropy\]\]"\n {2}- "\[\[Concepts\/Carnot Cycle\]\]"\n---/);
		expect(applyConceptLinks(LECTURE, [], "parent")).toBe(LECTURE);
	});
});
