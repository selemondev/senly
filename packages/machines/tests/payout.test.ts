import { ApiError } from "@senly/errors";
import { PayoutStatus } from "@senly/shared";
import { describe, expect, it } from "vitest";

import type { PayoutEvent } from "../src/payout/payout.machine.js";
import { payoutLifecycle } from "../src/payout/payout.transition.machine.js";
import type {
	PayoutSendEvent,
	PayoutSendState,
} from "../src/payout_send/payout_send.machine.js";
import { payoutSendLifecycle } from "../src/payout_send/payout_send.transition.machine.js";

const PAYOUT_EVENTS: PayoutEvent["type"][] = [
	"PROCESS",
	"CANCEL",
	"PAYOUT_SUCCEEDED",
	"PAYOUT_FAILED",
];

const ALLOWED: Record<string, PayoutStatus> = {
	[`PENDING:PROCESS`]: PayoutStatus.PROCESSING,
	[`PENDING:CANCEL`]: PayoutStatus.CANCELED,
	[`PROCESSING:PAYOUT_SUCCEEDED`]: PayoutStatus.SUCCEEDED,
	[`PROCESSING:PAYOUT_FAILED`]: PayoutStatus.FAILED,
	[`FAILED:CANCEL`]: PayoutStatus.CANCELED,
	[`FAILED:PAYOUT_SUCCEEDED`]: PayoutStatus.SUCCEEDED,
};

const REFUSED: Record<string, string> = {
	[`PENDING:PAYOUT_SUCCEEDED`]: "PAYOUT_NOT_PROCESSING",
	[`PENDING:PAYOUT_FAILED`]: "PAYOUT_NOT_PROCESSING",
	[`PROCESSING:PROCESS`]: "PAYOUT_ALREADY_PROCESSING",
	[`PROCESSING:CANCEL`]: "PAYOUT_ALREADY_PROCESSING",
	[`SUCCEEDED:PROCESS`]: "PAYOUT_ALREADY_SUCCEEDED",
	[`SUCCEEDED:CANCEL`]: "PAYOUT_ALREADY_SUCCEEDED",
	[`SUCCEEDED:PAYOUT_SUCCEEDED`]: "PAYOUT_ALREADY_SUCCEEDED",
	[`SUCCEEDED:PAYOUT_FAILED`]: "PAYOUT_ALREADY_SUCCEEDED",
	[`FAILED:PROCESS`]: "PAYOUT_ALREADY_FAILED",
	[`FAILED:PAYOUT_FAILED`]: "PAYOUT_ALREADY_FAILED",
	[`CANCELED:PROCESS`]: "PAYOUT_ALREADY_CANCELED",
	[`CANCELED:CANCEL`]: "PAYOUT_ALREADY_CANCELED",
	[`CANCELED:PAYOUT_SUCCEEDED`]: "PAYOUT_ALREADY_CANCELED",
	[`CANCELED:PAYOUT_FAILED`]: "PAYOUT_ALREADY_CANCELED",
};

const codeOf = (run: () => unknown) => {
	try {
		run();
	} catch (error) {
		expect(error).toBeInstanceOf(ApiError);
		return (error as ApiError).errorCode;
	}
	throw new Error("expected to throw");
};

describe("payoutLifecycle", () => {
	it("covers every status and event pair exactly once", () => {
		const pairs = payoutLifecycle.statuses.flatMap((status) =>
			PAYOUT_EVENTS.map((type) => `${status}:${type}`),
		);
		expect(pairs).toHaveLength(20);
		expect(
			pairs.filter((pair) => !(pair in ALLOWED) && !(pair in REFUSED)),
		).toEqual([]);
		expect(Object.keys(ALLOWED).length + Object.keys(REFUSED).length).toBe(20);
	});

	it.each(Object.entries(ALLOWED))("moves %s to %s", (pair, target) => {
		const [status, type] = pair.split(":") as [
			PayoutStatus,
			PayoutEvent["type"],
		];
		expect(payoutLifecycle.transition(status, { type } as PayoutEvent)).toBe(
			target,
		);
		expect(payoutLifecycle.can(status, { type } as PayoutEvent)).toBe(true);
	});

	it.each(Object.entries(REFUSED))("refuses %s with %s", (pair, code) => {
		const [status, type] = pair.split(":") as [
			PayoutStatus,
			PayoutEvent["type"],
		];
		expect(
			codeOf(() => payoutLifecycle.transition(status, { type } as PayoutEvent)),
		).toBe(code);
		expect(payoutLifecycle.can(status, { type } as PayoutEvent)).toBe(false);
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
			for (const type of PAYOUT_EVENTS) {
				expect(payoutLifecycle.can(status, { type } as PayoutEvent)).toBe(
					false,
				);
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

const SEND_STATES: PayoutSendState[] = [
	"not_processing",
	"unsent",
	"requested",
	"outcome_unknown",
	"acknowledged",
	"reconciliation_pending",
];

const SEND_ALLOWED: Record<string, PayoutSendState> = {
	"not_processing:PROCESS": "unsent",
	"unsent:REQUEST": "requested",
	"unsent:FAIL_UNSENT": "not_processing",
	"requested:ACK": "acknowledged",
	"requested:REJECT": "not_processing",
	"requested:RELEASE": "unsent",
	"requested:OUTCOME_UNKNOWN": "outcome_unknown",
	"outcome_unknown:OUTCOME_UNKNOWN": "outcome_unknown",
	"outcome_unknown:RESULT_NOT_RECEIVED": "reconciliation_pending",
	"acknowledged:RESULT_NOT_RECEIVED": "reconciliation_pending",
	"reconciliation_pending:RESULT_NOT_RECEIVED": "reconciliation_pending",
};

const SEND_EVENTS: PayoutSendEvent["type"][] = [
	"PROCESS",
	"REQUEST",
	"FAIL_UNSENT",
	"ACK",
	"REJECT",
	"RELEASE",
	"OUTCOME_UNKNOWN",
	"RESULT_NOT_RECEIVED",
];

describe("payoutSendLifecycle", () => {
	const pairs = SEND_STATES.flatMap((state) =>
		SEND_EVENTS.map((type) => [state, type] as const),
	);

	it.each(pairs)("handles %s then %s", (state, type) => {
		const target = SEND_ALLOWED[`${state}:${type}`];
		const event = { type } as PayoutSendEvent;
		expect(payoutSendLifecycle.can(state, event)).toBe(target !== undefined);
		if (target) {
			expect(payoutSendLifecycle.transition(state, event)).toBe(target);
		} else {
			expect(codeOf(() => payoutSendLifecycle.transition(state, event))).toBe(
				"INVALID_STATUS_TRANSITION",
			);
		}
	});

	it("accepts REQUEST only from unsent", () => {
		expect(payoutSendLifecycle.sources({ type: "REQUEST" })).toEqual([
			"unsent",
		]);
	});

	it("accepts ACK, REJECT and RELEASE only from requested", () => {
		for (const type of ["ACK", "REJECT", "RELEASE"] as const) {
			expect(payoutSendLifecycle.sources({ type })).toEqual(["requested"]);
		}
	});

	it("accepts OUTCOME_UNKNOWN from requested and outcome_unknown", () => {
		expect(payoutSendLifecycle.sources({ type: "OUTCOME_UNKNOWN" })).toEqual([
			"requested",
			"outcome_unknown",
		]);
	});

	it("accepts RESULT_NOT_RECEIVED from every sent state", () => {
		expect(
			payoutSendLifecycle.sources({ type: "RESULT_NOT_RECEIVED" }),
		).toEqual(["outcome_unknown", "acknowledged", "reconciliation_pending"]);
	});
});
