import { describe, expect, it } from "vitest";

import type {
	PaymentInstanceModeEvent,
	PaymentInstanceModeState,
} from "../../src/payment_instance_mode/payment_instance_mode.machine.js";
import {
	stampPaymentInstanceMode,
	stateOfPaymentInstanceMode,
	transitionPaymentInstanceMode,
} from "../../src/payment_instance_mode/payment_instance_mode.transition.machine.js";

const stampTest: PaymentInstanceModeEvent = { type: "STAMP_TEST" };
const stampLive: PaymentInstanceModeEvent = { type: "STAMP_LIVE" };

describe("stateOfPaymentInstanceMode", () => {
	it.each([
		[null, "unset"],
		[{ mode: "test" }, "test"],
		[{ mode: "live" }, "live"],
	] as const)("reads %j as %s", (row, state) => {
		expect(stateOfPaymentInstanceMode(row)).toBe(state);
	});
});

describe("stampPaymentInstanceMode", () => {
	it.each([
		["test", "test"],
		["live", "live"],
	] as const)("stamps an unset database %s as %s", (mode, state) => {
		expect(
			transitionPaymentInstanceMode("unset", stampPaymentInstanceMode(mode)),
		).toBe(state);
	});
});

describe("paymentInstanceModeLifecycle", () => {
	it.each([
		["unset", "STAMP_TEST", stampTest, "test"],
		["unset", "STAMP_LIVE", stampLive, "live"],
		["test", "STAMP_TEST", stampTest, null],
		["test", "STAMP_LIVE", stampLive, null],
		["live", "STAMP_TEST", stampTest, null],
		["live", "STAMP_LIVE", stampLive, null],
	] as const)(
		"%s on %s gives %s",
		(state: PaymentInstanceModeState, _label, event, expected) => {
			if (expected === null) {
				expect(() => transitionPaymentInstanceMode(state, event)).toThrow(
					expect.objectContaining({ errorCode: "INVALID_STATUS_TRANSITION" }),
				);
			} else {
				expect(transitionPaymentInstanceMode(state, event)).toBe(expected);
			}
		},
	);
});
