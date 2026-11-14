import { describe, expect, it } from "vitest";

import type { DomainContext } from "../src/lanes/domain";
import type { LedgerFindingRow } from "../src/lanes/domain/read";
import {
	readLedgerFindingDetail,
	readLedgerFindings,
} from "../src/lanes/domain/read";

const uuid = (tail: number): string =>
	`00000000-0000-4000-8000-${String(tail).padStart(12, "0")}`;

const row = (tail: number, evidence: unknown): LedgerFindingRow => ({
	id: uuid(tail),
	invariant: "I12_REFUNDS_WITHIN_CAPTURE",
	severity: "CRITICAL",
	detail: "a payment was refunded more than it captured",
	evidence,
	detected_at: new Date("2026-11-13T12:00:00.000Z"),
	last_seen_at: new Date("2026-11-13T12:10:00.000Z"),
	resolved_at: null,
});

const contextOver = (rows: LedgerFindingRow[]) => {
	const calls: unknown[] = [];
	const ctx = {
		adapter: {
			findMany: async (data: unknown) => {
				calls.push(data);
				const { limit, sortBy } = data as {
					limit: number;
					sortBy: { direction: "asc" | "desc" };
				};
				const ordered = [...rows].sort((a, b) =>
					sortBy.direction === "asc"
						? a.id.localeCompare(b.id)
						: b.id.localeCompare(a.id),
				);
				return ordered.slice(0, limit);
			},
		},
	} as unknown as DomainContext;
	return { ctx, calls };
};

describe("readLedgerFindings", () => {
	it("lists unresolved findings newest first with ISO times and prefixed ids", async () => {
		const { ctx, calls } = contextOver([
			row(1, { paymentIntentId: "a" }),
			row(2, { paymentIntentId: "b" }),
		]);

		const list = await readLedgerFindings(ctx, { limit: 25 });

		expect(list.data.map((finding) => finding.id)).toEqual([
			`lfd_${uuid(2)}`,
			`lfd_${uuid(1)}`,
		]);
		expect(list.data[0]).toMatchObject({
			invariant: "I12_REFUNDS_WITHIN_CAPTURE",
			severity: "CRITICAL",
			evidence: { paymentIntentId: "b" },
			detectedAt: "2026-11-13T12:00:00.000Z",
			lastSeenAt: "2026-11-13T12:10:00.000Z",
		});
		expect(list.hasMore).toBe(false);
		expect(calls[0]).toMatchObject({
			model: "ledger_findings",
			where: [{ field: "resolved_at", value: null }],
		});
	});

	it("reports another page when more findings exist than the limit", async () => {
		const { ctx } = contextOver([row(1, {}), row(2, {}), row(3, {})]);

		const list = await readLedgerFindings(ctx, { limit: 2 });

		expect(list.data).toHaveLength(2);
		expect(list.hasMore).toBe(true);
	});

	it("shows an empty evidence object when the stored value is not an object", async () => {
		const { ctx } = contextOver([row(1, null)]);

		const list = await readLedgerFindings(ctx, { limit: 25 });

		expect(list.data[0]?.evidence).toEqual({});
	});
});

describe("readLedgerFindingDetail", () => {
	const detailContext = (rows: LedgerFindingRow[]) => {
		const calls: unknown[] = [];
		const ctx = {
			adapter: {
				findMany: async (data: unknown) => {
					calls.push(data);
					const { where } = data as {
						where: Array<{ field: string; value: string }>;
					};
					return rows.filter((found) => found.id === where[0]?.value);
				},
			},
		} as unknown as DomainContext;
		return { ctx, calls };
	};

	it("returns the finding with its full text, evidence and resolved time", async () => {
		const resolved = {
			...row(4, { paymentIntentId: "pi_1", refunded: 9000, captured: 5000 }),
			resolved_at: new Date("2026-11-13T13:00:00.000Z"),
		};
		const { ctx, calls } = detailContext([resolved]);

		const detail = await readLedgerFindingDetail(ctx, `lfd_${uuid(4)}`);

		expect(detail.finding).toMatchObject({
			id: `lfd_${uuid(4)}`,
			detail: "a payment was refunded more than it captured",
			evidence: { paymentIntentId: "pi_1", refunded: 9000, captured: 5000 },
			resolvedAt: "2026-11-13T13:00:00.000Z",
		});
		expect(calls[0]).toMatchObject({
			model: "ledger_findings",
			where: [{ field: "id", value: uuid(4) }],
		});
	});

	it("reports no resolved time for an open finding", async () => {
		const { ctx } = detailContext([row(5, {})]);

		const detail = await readLedgerFindingDetail(ctx, `lfd_${uuid(5)}`);

		expect(detail.finding.resolvedAt).toBeNull();
	});

	it("rejects an id that is not a finding id and an id with no row", async () => {
		const { ctx } = detailContext([]);

		await expect(readLedgerFindingDetail(ctx, "pay_123")).rejects.toMatchObject(
			{ code: "unknown_ledger_finding" },
		);
		await expect(
			readLedgerFindingDetail(ctx, `lfd_${uuid(9)}`),
		).rejects.toMatchObject({ code: "unknown_ledger_finding" });
	});
});
