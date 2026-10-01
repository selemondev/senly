import { describe, expect, it } from "vitest";

import { pagerVisible } from "../src/components/domain-pager";
import { cursorPager, firstPage } from "../src/lib/cursor-pager";

const rows = [{ id: "cus_1" }, { id: "cus_2" }];

describe("pagerVisible", () => {
	it("shows the pager for a page of rows once it has loaded", () => {
		const pager = cursorPager(firstPage, 25, { data: rows, hasMore: true });
		expect(pagerVisible(pager, false)).toBe(true);
		expect(pagerVisible(pager, true)).toBe(false);
	});

	it("hides it on an empty first page", () => {
		const pager = cursorPager(firstPage, 25, { data: [], hasMore: false });
		expect(pagerVisible(pager, false)).toBe(false);
	});

	it("keeps it on an empty page a stale cursor reached, so Previous leads back", () => {
		const pager = cursorPager({ starting_after: "cus_gone", page: 3 }, 25, {
			data: [],
			hasMore: false,
		});
		expect(pager.previous).toEqual(firstPage);
		expect(pagerVisible(pager, false)).toBe(true);
	});
});
