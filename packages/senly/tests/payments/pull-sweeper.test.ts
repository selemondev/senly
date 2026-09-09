import { describe, expect, it } from "vitest";

import type { PulledRecoveryOutcome } from "@/core/payments/pull-sweeper";
import { sweepPulledTransactions } from "@/core/payments/pull-sweeper";
import type {
	ParsedPullTransaction,
	ParsedPullTransactions,
} from "@/core/providers/daraja/types";

const tx = (id: string): ParsedPullTransaction => ({
	transaction_id: id,
	trx_date: "2026-07-05T10:00:00Z",
	transaction_at: 0,
	msisdn: "254700000000",
	transaction_type: "c2b-pay-bill-debit",
	bill_ref_number: "INV-001",
	amount: 1500,
});

const page = (
	ids: string[],
	{
		empty = false,
		// Raw rows the provider returned, before malformed ones were dropped from
		// `transactions`. Defaults to the surviving-row count (no drops); pass a
		// larger value to simulate a full page that lost rows to parsing.
		rawCount,
	}: { empty?: boolean; rawCount?: number } = {},
): ParsedPullTransactions => ({
	response_code: empty ? "1001" : "1000",
	empty,
	total_returned: rawCount ?? ids.length,
	transactions: ids.map(tx),
});

describe("sweepPulledTransactions", () => {
	it("walks offset pages until a short page and recovers every transaction", async () => {
		const offsets: number[] = [];
		const pages = [page(["a", "b"]), page(["c"])]; // full page (2), then short (1)
		const summary = await sweepPulledTransactions({
			pageSize: 2,
			pullPage: async (offset) => {
				offsets.push(offset);
				return pages.shift() ?? page([], { empty: true });
			},
			recover: async () => "recovered",
		});
		expect(offsets).toEqual([0, 2]); // advanced by the first page's row count
		expect(summary.pages).toBe(2);
		expect(summary.transactions).toBe(3);
		expect(summary.recovered).toBe(3);
	});

	it("stops immediately on an empty (1001) first page", async () => {
		let calls = 0;
		const summary = await sweepPulledTransactions({
			pageSize: 100,
			pullPage: async () => {
				calls++;
				return page([], { empty: true });
			},
			recover: async () => "recovered",
		});
		expect(calls).toBe(1);
		expect(summary.pages).toBe(1);
		expect(summary.transactions).toBe(0);
	});

	it("tallies recovered / duplicate / unmatched outcomes", async () => {
		const outcomes: Record<string, PulledRecoveryOutcome> = {
			a: "recovered",
			b: "duplicate",
			c: "unmatched",
		};
		const pages = [page(["a", "b", "c"])]; // exactly one full page, then empty
		const summary = await sweepPulledTransactions({
			pageSize: 3,
			pullPage: async () => pages.shift() ?? page([], { empty: true }),
			recover: async (t) => outcomes[t.transaction_id]!,
		});
		expect(summary).toMatchObject({
			transactions: 3,
			recovered: 1,
			duplicates: 1,
			unmatched: 1,
			errors: 0,
		});
	});

	it("counts a per-transaction error and keeps going (one bad row never aborts)", async () => {
		const pages = [page(["a", "b", "c"])]; // one full page, then empty
		const summary = await sweepPulledTransactions({
			pageSize: 3,
			pullPage: async () => pages.shift() ?? page([], { empty: true }),
			recover: async (t) => {
				if (t.transaction_id === "b") throw new Error("boom");
				return "recovered";
			},
			logger: { warn: () => {} },
		});
		expect(summary.errors).toBe(1);
		expect(summary.recovered).toBe(2);
		expect(summary.transactions).toBe(3);
	});

	it("without a known pageSize, paginates until an empty page", async () => {
		const pages = [
			page(["a", "b"]),
			page(["c", "d"]),
			page([], { empty: true }),
		];
		const offsets: number[] = [];
		const summary = await sweepPulledTransactions({
			// pageSize omitted — terminate only on the empty page.
			pullPage: async (offset) => {
				offsets.push(offset);
				return pages.shift() ?? page([], { empty: true });
			},
			recover: async () => "recovered",
		});
		expect(offsets).toEqual([0, 2, 4]);
		expect(summary.transactions).toBe(4);
		expect(summary.recovered).toBe(4);
	});

	it("does not end early when a full page has rows dropped by parsing", async () => {
		// First page is a FULL provider page (pageSize raw rows) but one row failed
		// to parse, so only 2 survive. Keying termination off the surviving count
		// would break here and skip the second page; keying off total_returned walks on.
		const pages = [
			page(["a", "b"], { rawCount: 3 }), // full raw page of 3, 1 dropped
			page(["c"]), // short page → last
		];
		const offsets: number[] = [];
		const summary = await sweepPulledTransactions({
			pageSize: 3,
			pullPage: async (offset) => {
				offsets.push(offset);
				return pages.shift() ?? page([], { empty: true });
			},
			recover: async () => "recovered",
		});
		expect(offsets).toEqual([0, 3]); // advanced by RAW count (3), not survivors (2)
		expect(summary.pages).toBe(2);
		expect(summary.transactions).toBe(3);
		expect(summary.recovered).toBe(3);
	});

	it("advances past a page whose rows all failed to parse (not treated as empty)", async () => {
		// A page that returned rows but dropped every one is NOT the end of the window.
		const pages = [
			page([], { rawCount: 5 }), // 5 raw rows, all dropped, still a full page
			page(["a"]), // real data on the next page — must not be skipped
		];
		const offsets: number[] = [];
		const summary = await sweepPulledTransactions({
			pageSize: 5,
			pullPage: async (offset) => {
				offsets.push(offset);
				return pages.shift() ?? page([], { empty: true });
			},
			recover: async () => "recovered",
		});
		expect(offsets).toEqual([0, 5]);
		expect(summary.recovered).toBe(1);
	});

	it("respects the maxPages safety bound on an unbounded feed", async () => {
		let calls = 0;
		const summary = await sweepPulledTransactions({
			pageSize: 1,
			maxPages: 3,
			pullPage: async () => {
				calls++;
				return page(["x"]); // always a full page → would loop forever unbounded
			},
			recover: async () => "recovered",
			logger: { warn: () => {} },
		});
		expect(calls).toBe(3);
		expect(summary.pages).toBe(3);
	});
});
