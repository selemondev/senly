import { describe, expect, it } from "vitest";

import {
	cursorPager,
	isPageSize,
	pageSizeField,
	showingLabel,
} from "../src/lib/cursor-pager";

const rows = (...ids: string[]): Array<{ id: string }> =>
	ids.map((id) => ({ id }));

describe("cursorPager", () => {
	it("offers only Next on the newest page", () => {
		const pager = cursorPager({}, 2, { data: rows("d", "c"), hasMore: true });
		expect(pager).toEqual({
			range: { from: 1, to: 2 },
			shown: 2,
			previous: null,
			next: { starting_after: "c", ending_before: undefined, page: 2 },
		});
	});

	it("steps back from a later page with the first row as ending_before", () => {
		const pager = cursorPager({ starting_after: "c", page: 3 }, 2, {
			data: rows("b", "a"),
			hasMore: false,
		});
		expect(pager).toEqual({
			range: { from: 5, to: 6 },
			shown: 2,
			previous: { ending_before: "b", starting_after: undefined, page: 2 },
			next: null,
		});
	});

	it("reads an ending_before page's hasMore as newer rows beyond it", () => {
		const middle = cursorPager({ ending_before: "b", page: 3 }, 2, {
			data: rows("d", "c"),
			hasMore: true,
		});
		expect(middle.range).toEqual({ from: 5, to: 6 });
		expect(middle.previous).toEqual({
			ending_before: "d",
			starting_after: undefined,
			page: 2,
		});
		// The cursor's own row is older than this page, so Next stays open.
		expect(middle.next).toEqual({
			starting_after: "c",
			ending_before: undefined,
			page: 4,
		});
	});

	it("steps back onto page 1 with no cursor, so it is the live head", () => {
		for (const search of [
			{ starting_after: "c", page: 2 },
			{ ending_before: "b", page: 2 },
		]) {
			const second = cursorPager(search, 2, {
				data: rows("d", "c"),
				hasMore: true,
			});
			expect(second.previous).toEqual({
				starting_after: undefined,
				ending_before: undefined,
				page: undefined,
			});
		}
	});

	it("treats an ending_before page with nothing newer as the first page", () => {
		const top = cursorPager({ ending_before: "c", page: 2 }, 2, {
			data: rows("e", "d"),
			hasMore: false,
		});
		expect(top.range).toEqual({ from: 1, to: 2 });
		expect(top.previous).toBeNull();
		expect(top.next?.page).toBe(2);
	});

	it("offers the first page from an empty cursor page instead of stranding", () => {
		for (const search of [
			{ starting_after: "gone", page: 4 },
			{ ending_before: "gone", page: 2 },
		]) {
			const empty = cursorPager(search, 2, { data: [], hasMore: false });
			expect(empty.previous).toEqual({
				starting_after: undefined,
				ending_before: undefined,
				page: undefined,
			});
			expect(empty.next).toBeNull();
		}
	});

	it("reports no range for a cursor URL that does not say its page", () => {
		for (const search of [{ starting_after: "x" }, { ending_before: "x" }]) {
			const unknown = cursorPager(search, 2, {
				data: rows("d", "c"),
				hasMore: true,
			});
			expect(unknown.range).toBeNull();
			expect(unknown.shown).toBe(2);
		}
	});

	it("steps both ways from an unknown position without numbering the page", () => {
		const unknown = cursorPager({ starting_after: "x" }, 2, {
			data: rows("d", "c"),
			hasMore: true,
		});
		expect(unknown.next).toEqual({
			starting_after: "c",
			ending_before: undefined,
			page: undefined,
		});
		// Page 1 is only reached when a backward read finds nothing newer.
		expect(unknown.previous).toEqual({
			ending_before: "d",
			starting_after: undefined,
			page: undefined,
		});
	});

	it("numbers the head again once stepping back from an unknown position reaches it", () => {
		const head = cursorPager({ ending_before: "c" }, 3, {
			data: rows("e", "d"),
			hasMore: false,
		});
		expect(head.range).toEqual({ from: 1, to: 2 });
		expect(head.previous).toBeNull();
		// A short head does not end where page 2 begins, so Next stays unnumbered.
		expect(head.next?.page).toBeUndefined();
	});
});

describe("showingLabel", () => {
	it("counts the rows on screen without the total when the position is unknown", () => {
		const unknown = cursorPager({ starting_after: "x" }, 25, {
			data: rows("e", "d", "c", "b", "a"),
			hasMore: false,
		});
		expect(showingLabel(unknown, 37)).toBe("Showing 5");
	});

	it("appends the total to a known range", () => {
		const second = cursorPager({ starting_after: "x", page: 2 }, 2, {
			data: rows("d", "c"),
			hasMore: true,
		});
		expect(showingLabel(second, 37)).toBe("Showing 3–4 of 37");
	});
});

describe("pageSizeField", () => {
	it("keeps an offered size and heals anything else to 50", () => {
		expect(pageSizeField.parse("100")).toBe(100);
		expect(pageSizeField.parse(25)).toBe(25);
		expect(pageSizeField.parse("10")).toBe(50);
		expect(pageSizeField.parse("abc")).toBe(50);
		expect(pageSizeField.parse(undefined)).toBe(50);
	});
	it("treats only the offered sizes as page sizes", () => {
		expect(isPageSize(50)).toBe(true);
		expect(isPageSize(200)).toBe(false);
	});
});
