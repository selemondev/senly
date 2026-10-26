import { describe, expect, it, vi } from "vitest";

import type { PulledRecoveryOutcome } from "@/core/payments/pull-sweeper";
import {
	sweepPulledTransactions,
	verifyC2BConfirmation,
} from "@/core/payments/pull-sweeper";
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
		// Raw rows before parsing; defaults to the surviving count, so pass more to simulate a lossy full page.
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
		const pages = [page(["a", "b"]), page(["c"])];
		const summary = await sweepPulledTransactions({
			pageSize: 2,
			pullPage: async (offset) => {
				offsets.push(offset);
				return pages.shift() ?? page([], { empty: true });
			},
			recover: async () => "recovered",
		});
		expect(offsets).toEqual([0, 2]);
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
		const pages = [page(["a", "b", "c"])];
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
		const pages = [page(["a", "b", "c"])];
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
		// A full raw page lost a row to parsing; termination must key off total_returned, not the survivors.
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

describe("verifyC2BConfirmation", () => {
	// 13:00:00 in Nairobi is 10:00:00 UTC.
	const job = {
		transaction_id: "LIVE1",
		transaction_time: "20260705130000",
		amount: 1500,
		business_short_code: "600000",
		bill_ref_number: "INV-001",
		attempt: 0,
	};
	const nowMs = Date.parse("2026-07-05T10:01:00Z");
	const deps = (pages: ParsedPullTransactions[]) => ({
		nowMs,
		pullPage: vi.fn(
			async (
				_window: { start_date: string; end_date: string },
				_offset: number,
			) => pages.shift() ?? page([], { empty: true }),
		),
		recover: vi.fn(async (): Promise<PulledRecoveryOutcome> => "recovered"),
		reschedule: vi.fn(async () => {}),
		logger: { warn: vi.fn() },
	});

	it("settles from the Pull row with the same TransID, paging a window around TransTime", async () => {
		const d = deps([page(["a", "b"]), page(["LIVE1"])]);

		expect(await verifyC2BConfirmation(job, d)).toBe("recovered");
		expect(d.pullPage.mock.calls).toEqual([
			[
				{ start_date: "2026-07-05 12:50:00", end_date: "2026-07-05 13:01:00" },
				0,
			],
			[
				{ start_date: "2026-07-05 12:50:00", end_date: "2026-07-05 13:01:00" },
				2,
			],
		]);
		expect(d.recover).toHaveBeenCalledOnce();
		expect(d.recover).toHaveBeenCalledWith(tx("LIVE1"));
		expect(d.reschedule).not.toHaveBeenCalled();
	});

	it("reschedules with the next delay while Pull does not list the TransID", async () => {
		const d = deps([page(["other"])]);

		expect(await verifyC2BConfirmation(job, d)).toBe("rescheduled");
		expect(d.recover).not.toHaveBeenCalled();
		expect(d.reschedule).toHaveBeenCalledWith({ ...job, attempt: 1 }, 30_000);
	});

	it("retries a failed Pull on the same schedule", async () => {
		const d = deps([]);
		d.pullPage.mockRejectedValueOnce(new Error("503"));

		expect(await verifyC2BConfirmation({ ...job, attempt: 1 }, d)).toBe(
			"rescheduled",
		);
		expect(d.reschedule).toHaveBeenCalledWith({ ...job, attempt: 2 }, 120_000);
	});

	it("stops after the last retry without settling", async () => {
		const d = deps([]);

		expect(await verifyC2BConfirmation({ ...job, attempt: 3 }, d)).toBe(
			"not_found",
		);
		expect(d.reschedule).not.toHaveBeenCalled();
		expect(d.recover).not.toHaveBeenCalled();
		expect(d.logger.warn).toHaveBeenCalledOnce();
	});

	it.each([
		["amount", { amount: 250_000 }],
		["bill reference", { bill_ref_number: "INV-999" }],
	])(
		"warns and settles from the Pull row when the confirmation's %s disagrees",
		async (_field, claim) => {
			const d = deps([page(["LIVE1"])]);

			expect(await verifyC2BConfirmation({ ...job, ...claim }, d)).toBe(
				"recovered",
			);
			expect(d.logger.warn).toHaveBeenCalledOnce();
			expect(d.recover).toHaveBeenCalledOnce();
			expect(d.recover).toHaveBeenCalledWith(tx("LIVE1"));
			expect(d.reschedule).not.toHaveBeenCalled();
		},
	);
});
