import { ApiError } from "@senly/errors";
import { PayoutStatus } from "@senly/shared";
import { describe, expect, it } from "vitest";

import type { PayoutEvent } from "../src/payout/payout.machine.js";
import { payoutLifecycle } from "../src/payout/payout.transition.machine.js";

const PAYOUT_EVENTS: readonly PayoutEvent[] = [
	{ type: "PROCESS" },
	{ type: "CANCEL" },
	{ type: "PAYOUT_SUCCEEDED" },
	{ type: "PAYOUT_FAILED" },
];

const PAYOUT_EVENT_BY_TYPE: Readonly<Record<PayoutEvent["type"], PayoutEvent>> =
	{
		PROCESS: { type: "PROCESS" },
		CANCEL: { type: "CANCEL" },
		PAYOUT_SUCCEEDED: { type: "PAYOUT_SUCCEEDED" },
		PAYOUT_FAILED: { type: "PAYOUT_FAILED" },
	};

const ALLOWED_CASES: readonly (readonly [
	PayoutStatus,
	PayoutEvent["type"],
	PayoutStatus,
])[] = [
	[PayoutStatus.PENDING, "PROCESS", PayoutStatus.PROCESSING],
	[PayoutStatus.PENDING, "CANCEL", PayoutStatus.CANCELED],
	[PayoutStatus.PROCESSING, "PAYOUT_SUCCEEDED", PayoutStatus.SUCCEEDED],
	[PayoutStatus.PROCESSING, "PAYOUT_FAILED", PayoutStatus.FAILED],
	[PayoutStatus.FAILED, "CANCEL", PayoutStatus.CANCELED],
	[PayoutStatus.FAILED, "PAYOUT_SUCCEEDED", PayoutStatus.SUCCEEDED],
];

const REFUSED_CASES: readonly (readonly [
	PayoutStatus,
	PayoutEvent["type"],
	string,
])[] = [
	[PayoutStatus.PENDING, "PAYOUT_SUCCEEDED", "PAYOUT_NOT_PROCESSING"],
	[PayoutStatus.PENDING, "PAYOUT_FAILED", "PAYOUT_NOT_PROCESSING"],
	[PayoutStatus.PROCESSING, "PROCESS", "PAYOUT_ALREADY_PROCESSING"],
	[PayoutStatus.PROCESSING, "CANCEL", "PAYOUT_ALREADY_PROCESSING"],
	[PayoutStatus.SUCCEEDED, "PROCESS", "PAYOUT_ALREADY_SUCCEEDED"],
	[PayoutStatus.SUCCEEDED, "CANCEL", "PAYOUT_ALREADY_SUCCEEDED"],
	[PayoutStatus.SUCCEEDED, "PAYOUT_SUCCEEDED", "PAYOUT_ALREADY_SUCCEEDED"],
	[PayoutStatus.SUCCEEDED, "PAYOUT_FAILED", "PAYOUT_ALREADY_SUCCEEDED"],
	[PayoutStatus.FAILED, "PROCESS", "PAYOUT_ALREADY_FAILED"],
	[PayoutStatus.FAILED, "PAYOUT_FAILED", "PAYOUT_ALREADY_FAILED"],
	[PayoutStatus.CANCELED, "PROCESS", "PAYOUT_ALREADY_CANCELED"],
	[PayoutStatus.CANCELED, "CANCEL", "PAYOUT_ALREADY_CANCELED"],
	[PayoutStatus.CANCELED, "PAYOUT_SUCCEEDED", "PAYOUT_ALREADY_CANCELED"],
	[PayoutStatus.CANCELED, "PAYOUT_FAILED", "PAYOUT_ALREADY_CANCELED"],
];

const codeOf = (run: () => void): string => {
	try {
		run();
	} catch (error) {
		expect(error).toBeInstanceOf(ApiError);
		if (error instanceof ApiError) {
			return error.errorCode;
		}
	}
	throw new Error("expected to throw");
};

describe("payoutLifecycle", () => {
	it("covers every status and event pair exactly once", () => {
		const allowedPairs = new Set(
			ALLOWED_CASES.map(([status, type]) => `${status}:${type}`),
		);
		const refusedPairs = new Set(
			REFUSED_CASES.map(([status, type]) => `${status}:${type}`),
		);
		const pairs = payoutLifecycle.statuses.flatMap((status) =>
			PAYOUT_EVENTS.map((event) => `${status}:${event.type}`),
		);
		expect(pairs).toHaveLength(20);
		expect(
			pairs.filter(
				(pair) => !allowedPairs.has(pair) && !refusedPairs.has(pair),
			),
		).toEqual([]);
		expect(allowedPairs.size + refusedPairs.size).toBe(20);
	});

	it.each(ALLOWED_CASES)("moves %s:%s to %s", (status, type, target) => {
		const event = PAYOUT_EVENT_BY_TYPE[type];
		expect(payoutLifecycle.transition(status, event)).toBe(target);
		expect(payoutLifecycle.can(status, event)).toBe(true);
	});

	it.each(REFUSED_CASES)("refuses %s:%s with %s", (status, type, code) => {
		const event = PAYOUT_EVENT_BY_TYPE[type];
		expect(codeOf(() => payoutLifecycle.transition(status, event))).toBe(code);
		expect(payoutLifecycle.can(status, event)).toBe(false);
	});

	it("answers 409 for in-flight refusals and 400 for terminal ones", () => {
		const status = (pair: string) =>
			payoutLifecycle
				.refusals()
				.find((refusal) => `${refusal.status}:${refusal.event}` === pair)
				?.httpStatus;
		expect(status("PROCESSING:PROCESS")).toBe(409);
		expect(status("PROCESSING:CANCEL")).toBe(409);
		expect(status("SUCCEEDED:CANCEL")).toBe(400);
		expect(status("FAILED:PROCESS")).toBe(400);
	});

	it("keeps SUCCEEDED and CANCELED final", () => {
		for (const status of [PayoutStatus.SUCCEEDED, PayoutStatus.CANCELED]) {
			for (const event of PAYOUT_EVENTS) {
				expect(payoutLifecycle.can(status, event)).toBe(false);
			}
		}
	});

	it("lists the statuses each event is allowed from", () => {
		expect(payoutLifecycle.sources({ type: "PROCESS" })).toEqual([
			PayoutStatus.PENDING,
		]);
		expect(payoutLifecycle.sources({ type: "CANCEL" })).toEqual([
			PayoutStatus.PENDING,
			PayoutStatus.FAILED,
		]);
		expect(payoutLifecycle.sources({ type: "PAYOUT_SUCCEEDED" })).toEqual([
			PayoutStatus.PROCESSING,
			PayoutStatus.FAILED,
		]);
		expect(payoutLifecycle.sources({ type: "PAYOUT_FAILED" })).toEqual([
			PayoutStatus.PROCESSING,
		]);
	});

	it("never moves a failed payout back to PROCESSING", () => {
		expect(payoutLifecycle.sources({ type: "PROCESS" })).not.toContain(
			PayoutStatus.FAILED,
		);
	});
});
