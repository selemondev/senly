import { describe, expect, it } from "vitest";

import { payoutStatusSchema } from "../../src/lanes/domain/contract";
import {
	cancelDisabledReason,
	PAYOUT_STATUS_LABELS,
	PAYOUT_STATUS_TONES,
	payoutAmount,
	payoutFloatOf,
	payoutNoticeTitle,
	payoutTimeline,
	processDisabledReason,
} from "../src/routes/payouts/format";

describe("payout status wording", () => {
	it("names every lifecycle status with its own label and tone", () => {
		expect(
			payoutStatusSchema.options.map((status) => [
				status,
				PAYOUT_STATUS_LABELS[status],
				PAYOUT_STATUS_TONES[status],
			]),
		).toEqual([
			["PENDING", "Pending", "warning"],
			["PROCESSING", "Processing", "info"],
			["SUCCEEDED", "Succeeded", "positive"],
			["FAILED", "Failed", "negative"],
			["CANCELED", "Canceled", "neutral"],
		]);
	});
});

describe("payout actions follow the lifecycle", () => {
	it("allows Process only while pending", () => {
		expect(
			payoutStatusSchema.options.filter(
				(status) => processDisabledReason(status) === null,
			),
		).toEqual(["PENDING"]);
	});

	it("allows Cancel while pending or failed", () => {
		expect(
			payoutStatusSchema.options.filter(
				(status) => cancelDisabledReason(status) === null,
			),
		).toEqual(["PENDING", "FAILED"]);
	});

	it("tells a failed payout to start a new one instead of retrying", () => {
		expect(processDisabledReason("FAILED")).toMatch(/create a new payout/);
	});

	it("gives every blocked status a reason", () => {
		for (const status of ["PROCESSING", "SUCCEEDED", "CANCELED"] as const) {
			expect(processDisabledReason(status)).not.toBe(null);
		}
		for (const status of ["PROCESSING", "SUCCEEDED", "CANCELED"] as const) {
			expect(cancelDisabledReason(status)).not.toBe(null);
		}
	});
});

describe("payoutAmount", () => {
	it("shows minor units as shillings", () => {
		expect(payoutAmount({ amount: 150_000, currency: "KES" })).toBe(
			"KES\u00a01,500.00",
		);
	});
});

describe("payoutNoticeTitle", () => {
	it("titles each notice kind", () => {
		expect(
			payoutNoticeTitle({ kind: "reconciliation_pending", reason: null }),
		).toBe("Reconciliation pending");
		expect(payoutNoticeTitle({ kind: "outcome_unknown", reason: null })).toBe(
			"Outcome unknown",
		);
	});
});

describe("payoutFloatOf", () => {
	const snapshot = {
		readAt: "2026-11-06T21:20:00.000Z",
		completedAt: null,
		accounts: [
			{ name: "Working Account", currency: "KES", available: 100 },
			{ name: "Utility Account", currency: "KES", available: 5_000_000 },
		],
	};

	it("picks the Utility Account as the payout float", () => {
		expect(payoutFloatOf(snapshot)?.available).toBe(5_000_000);
	});

	it("is null when M-PESA reported no Utility Account", () => {
		expect(payoutFloatOf({ ...snapshot, accounts: [] })).toBe(null);
	});
});

describe("payoutTimeline", () => {
	it("lists the times a payout reached in order", () => {
		expect(
			payoutTimeline({
				createdAt: "2026-11-06T10:00:00.000Z",
				failedAt: "2026-11-06T10:05:00.000Z",
				succeededAt: "2026-11-06T11:00:00.000Z",
				canceledAt: null,
			}).map((entry) => entry.label),
		).toEqual(["Created", "Failed", "Succeeded"]);
	});

	it("shows only Created for a payout nothing has happened to", () => {
		expect(
			payoutTimeline({
				createdAt: "2026-11-06T10:00:00.000Z",
				failedAt: null,
				succeededAt: null,
				canceledAt: null,
			}),
		).toEqual([
			{ id: "created", label: "Created", iso: "2026-11-06T10:00:00.000Z" },
		]);
	});

	it("puts Canceled after the failure it closed", () => {
		expect(
			payoutTimeline({
				createdAt: "2026-11-06T10:00:00.000Z",
				failedAt: "2026-11-06T10:05:00.000Z",
				succeededAt: null,
				canceledAt: "2026-11-06T10:30:00.000Z",
			}).map((entry) => entry.id),
		).toEqual(["created", "failed", "canceled"]);
	});
});
