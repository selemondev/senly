import { describe, expect, it } from "vitest";

import { cursorPager } from "../src/lib/cursor-pager";

const rows = (...ids: string[]): Array<{ id: string }> =>
	ids.map((id) => ({ id }));

describe("cursorPager", () => {
	it("offers only Next on the newest page", () => {
		const pager = cursorPager({}, 2, { data: rows("d", "c"), hasMore: true });
		expect(pager).toEqual({
			from: 1,
			to: 2,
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
			from: 5,
			to: 6,
			previous: { ending_before: "b", starting_after: undefined, page: 2 },
			next: null,
		});
	});

	it("reads an ending_before page's hasMore as newer rows beyond it", () => {
		const middle = cursorPager({ ending_before: "b", page: 3 }, 2, {
			data: rows("d", "c"),
			hasMore: true,
		});
		expect(middle.from).toBe(5);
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
		expect(top.from).toBe(1);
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
});
