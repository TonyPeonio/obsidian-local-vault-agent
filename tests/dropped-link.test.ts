import { describe, expect, it } from "vitest";
import { droppedLinks } from "../src/dropped-link";
import { FakeVault } from "./fakes";

/** What a drag from the file explorer brings is an address; the message box gets the link. */

describe("an address dropped on the message box", () => {
	const vault = new FakeVault({ "Projects/Plan & more.md": "x", "Day.md": "x", "C++.md": "x", "Odd [x].md": "x" });
	vault.seedFile("Papers/Kinase.pdf");
	const open = (file: string, name = "Notes & more") => `obsidian://open?vault=${encodeURIComponent(name)}&file=${encodeURIComponent(file)}`;
	const links = (text: string) => droppedLinks(text, "Notes & more", vault);

	it("becomes the link to the note or file it names", () => {
		expect(links(open("Projects/Plan & more"))).toBe("[[Projects/Plan & more]]");
		expect(links(open("Projects/Plan & more.md"))).toBe("[[Projects/Plan & more]]");
		expect(links(open("C++"))).toBe("[[C++]]");
		expect(links(open("Papers/Kinase.pdf"))).toBe("[[Papers/Kinase.pdf]]");
		expect(links(`${open("Day")}\r\n${open("Papers/Kinase.pdf")}\n`)).toBe("[[Day]] [[Papers/Kinase.pdf]]");
	});

	it("is left alone when it is anything else", () => {
		for (const other of ["", "Day", "https://example.com/?vault=Notes&file=Day", open("Day", "Other vault"), open("Gone"), open("Odd [x]"), "obsidian://open?vault=Notes%20%26%20more", "obsidian://search?vault=Notes%20%26%20more&file=Day", `see ${open("Day")}`, `${open("Day")}\nand more`, Array(21).fill(open("Day")).join("\n")])
			expect(links(other), other).toBeNull();
	});
});
