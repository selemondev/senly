import { CheckoutSessionStatus } from "@senly/shared";
import { describe, expect, test } from "vitest";

import { isCheckoutSessionOpen } from "@/core/checkout/expire-session";
import { nowUnix } from "@/core/context/clock";

describe("isCheckoutSessionOpen", () => {
	test("is true only for an OPEN session before its expiry", () => {
		const later = nowUnix() + 60;
		expect(
			isCheckoutSessionOpen({
				status: CheckoutSessionStatus.OPEN,
				expires_at: later,
			}),
		).toBe(true);
		expect(
			isCheckoutSessionOpen({
				status: CheckoutSessionStatus.EXPIRED,
				expires_at: later,
			}),
		).toBe(false);
		expect(
			isCheckoutSessionOpen({
				status: CheckoutSessionStatus.COMPLETE,
				expires_at: later,
			}),
		).toBe(false);
	});

	test("treats an OPEN session at or past its expiry as closed", () => {
		const now = nowUnix();
		expect(
			isCheckoutSessionOpen({
				status: CheckoutSessionStatus.OPEN,
				expires_at: now,
			}),
		).toBe(false);
		expect(
			isCheckoutSessionOpen({
				status: CheckoutSessionStatus.OPEN,
				expires_at: now - 1,
			}),
		).toBe(false);
	});
});
