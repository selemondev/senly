import { describe, expect, it } from "vitest";

import type {
	PaymentMatchKeyEvent,
	PaymentMatchKeyState,
} from "../../src/payment_match_key/payment_match_key.machine.js";
import {
	paymentMatchKeyInsertState,
	stateOfPaymentMatchKey,
	transitionPaymentMatchKey,
} from "../../src/payment_match_key/payment_match_key.transition.machine.js";

const now = new Date("2026-11-20T12:00:00.000Z");
const earlier = new Date("2026-11-20T11:59:59.999Z");
const later = new Date("2026-11-20T12:00:00.001Z");

const release: PaymentMatchKeyEvent = { type: "RELEASE" };
const freeAfterQuarantine: PaymentMatchKeyEvent = {
	type: "FREE",
	quarantineUntil: earlier,
	now,
};
const freeAtQuarantineEnd: PaymentMatchKeyEvent = {
	type: "FREE",
	quarantineUntil: now,
	now,
};
const freeDuringQuarantine: PaymentMatchKeyEvent = {
	type: "FREE",
	quarantineUntil: later,
	now,
};
const freeWithoutQuarantine: PaymentMatchKeyEvent = {
	type: "FREE",
	quarantineUntil: null,
	now,
};

describe("stateOfPaymentMatchKey", () => {
	it.each([
		[true, true, "held"],
		[false, true, "quarantined"],
		[false, false, "free"],
	] as const)(
		"reads active %s, reserved %s as %s",
		(active, reserved, state) => {
			expect(stateOfPaymentMatchKey({ active, reserved })).toBe(state);
		},
	);

	it("refuses an active key that is not reserved", () => {
		expect(() =>
			stateOfPaymentMatchKey({ active: true, reserved: false }),
		).toThrow(expect.objectContaining({ errorCode: "INVALID_STATUS" }));
	});
});

describe("paymentMatchKeyLifecycle", () => {
	it("inserts a reserved key as held", () => {
		expect(paymentMatchKeyInsertState).toEqual({ RESERVE: "held" });
	});

	it.each([
		["held", "RELEASE", release, "quarantined"],
		["held", "FREE after quarantine", freeAfterQuarantine, null],
		["quarantined", "RELEASE", release, null],
		["quarantined", "FREE after quarantine", freeAfterQuarantine, "free"],
		["quarantined", "FREE at quarantine end", freeAtQuarantineEnd, "free"],
		["quarantined", "FREE during quarantine", freeDuringQuarantine, null],
		["quarantined", "FREE without quarantine", freeWithoutQuarantine, null],
		["free", "RELEASE", release, null],
		["free", "FREE after quarantine", freeAfterQuarantine, null],
	] as const)(
		"%s on %s gives %s",
		(state: PaymentMatchKeyState, _label, event, expected) => {
			if (expected === null) {
				expect(() => transitionPaymentMatchKey(state, event)).toThrow(
					expect.objectContaining({ errorCode: "INVALID_STATUS_TRANSITION" }),
				);
			} else {
				expect(transitionPaymentMatchKey(state, event)).toBe(expected);
			}
		},
	);
});
