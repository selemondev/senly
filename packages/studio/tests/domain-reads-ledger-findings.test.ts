import { describe, expect, it } from "vitest";

import type { DomainContext } from "../src/lanes/domain";
import type { LedgerFindingRow } from "../src/lanes/domain/read";
import { readLedgerFindings } from "../src/lanes/domain/read";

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
