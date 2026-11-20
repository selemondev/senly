import { describe, expect, it } from "vitest";

import type {
	PaymentAttemptEvent,
	PaymentAttemptStatus,
} from "../../src/payment_attempt/payment_attempt.machine.js";
import {
	paymentAttemptInsertStatus,
	paymentAttemptLifecycle,
	transitionPaymentAttempt,
} from "../../src/payment_attempt/payment_attempt.transition.machine.js";

type EventType = PaymentAttemptEvent["type"];

const events: EventType[] = [
	"ISSUE",
	"SEND_UNKNOWN",
	"REFERENCE_FOUND",
	"FAIL",
	"SUPERSEDE",
	"SETTLE",
	"SETTLE_LATE",
];

const moves: Record<
	PaymentAttemptStatus,
	Partial<Record<EventType, PaymentAttemptStatus>>
> = {
	STARTED: {
		ISSUE: "PENDING",
		SEND_UNKNOWN: "OUTCOME_UNKNOWN",
		FAIL: "FAILED",
		SUPERSEDE: "SUPERSEDED",
		SETTLE: "SUCCEEDED",
	},
	PENDING: { FAIL: "FAILED", SUPERSEDE: "SUPERSEDED", SETTLE: "SUCCEEDED" },
	OUTCOME_UNKNOWN: {
		REFERENCE_FOUND: "PENDING",
		FAIL: "FAILED",
		SUPERSEDE: "SUPERSEDED",
		SETTLE: "SUCCEEDED",
	},
	SUCCEEDED: {},
	SUCCEEDED_LATE: {},
	FAILED: { SETTLE_LATE: "SUCCEEDED_LATE" },
	SUPERSEDED: { SETTLE_LATE: "SUCCEEDED_LATE" },
};

const pairs = Object.entries(moves).flatMap(([status, allowed]) =>
	events.map(
		(type): [PaymentAttemptStatus, EventType, PaymentAttemptStatus | null] => [
			// SAFETY: `moves` is keyed by PaymentAttemptStatus, so every entry key is one.
			status as PaymentAttemptStatus,
			type,
			allowed[type] ?? null,
		],
	),
);

describe("paymentAttemptLifecycle", () => {
	it("has exactly the moves in the table, with SUCCEEDED and SUCCEEDED_LATE final", () => {
		const graph = paymentAttemptLifecycle.graph();
		expect(
			Object.fromEntries(
				graph.states.map((state) => [
					state.status,
					Object.fromEntries(state.on.map((edge) => [edge.event, edge.target])),
				]),
			),
		).toEqual(moves);
		expect(
			graph.states.filter((state) => state.final).map((state) => state.status),
		).toEqual(["SUCCEEDED", "SUCCEEDED_LATE"]);
	});

	it.each(pairs)("%s on %s gives %s", (status, type, expected) => {
		if (expected === null) {
			expect(() => transitionPaymentAttempt(status, { type })).toThrow(
				expect.objectContaining({ errorCode: "INVALID_STATUS_TRANSITION" }),
			);
		} else {
			expect(transitionPaymentAttempt(status, { type })).toBe(expected);
		}
	});

	it("inserts a created attempt as STARTED and a settled one as SUCCEEDED", () => {
		expect(paymentAttemptInsertStatus).toEqual({
			CREATE: "STARTED",
			CREATE_SETTLED: "SUCCEEDED",
		});
		expect(paymentAttemptLifecycle.graph().createdIn).toEqual([
			"STARTED",
			"SUCCEEDED",
		]);
	});
});
