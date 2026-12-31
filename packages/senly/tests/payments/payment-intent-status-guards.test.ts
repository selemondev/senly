import type { PaymentIntentEvent } from "@senly/machines";
import { paymentIntentLifecycle } from "@senly/machines";
import { describe, expect, it } from "vitest";

import { STRAY_PAYMENT_INTENT_CANCELABLE_STATUSES } from "@/core/checkout/subscription-checkout";
import { UNSENT_INTENT_STATUSES } from "@/core/customer-balance";
import { CANCELABLE_PAYMENT_INTENT_STATUSES } from "@/core/invoices/void-invoice";
import { UNSENT_INITIATION_FAILURE_SOURCES } from "@/core/payments/attempts/send-attempt";
import { BALANCE_FUNDING_SUCCEEDABLE_STATUSES } from "@/core/payments/credit-payment-receipt";
import { DUNNING_EXHAUSTED_FAILABLE_STATUSES } from "@/core/queue/workers/shared";

const narrowerSets: [string, readonly string[], PaymentIntentEvent][] = [
	[
		"balance-funding receipt",
		BALANCE_FUNDING_SUCCEEDABLE_STATUSES,
		{ type: "PAYMENT_SUCCEEDED" },
	],
	[
		"stray checkout intent cancel",
		STRAY_PAYMENT_INTENT_CANCELABLE_STATUSES,
		{ type: "CANCEL" },
	],
	["balance-applied cancel", UNSENT_INTENT_STATUSES, { type: "CANCEL" }],
	[
		"invoice void cancel",
		CANCELABLE_PAYMENT_INTENT_STATUSES,
		{ type: "CANCEL" },
	],
	[
		"unsent initiation failure",
		UNSENT_INITIATION_FAILURE_SOURCES,
		{ type: "ATTEMPT_FAILED" },
	],
	[
		"dunning exhausted intent failure",
		DUNNING_EXHAUSTED_FAILABLE_STATUSES,
		{ type: "PAYMENT_FAILED" },
	],
];

describe("payment intent write guards", () => {
	it("allows an incoming payment to fund a balance only on a fresh intent", () => {
		expect(BALANCE_FUNDING_SUCCEEDABLE_STATUSES).toEqual([
			"REQUIRES_CONFIRMATION",
		]);
	});
	it("keeps active prompts out of cancellations when a paybill credit pays an invoice", () => {
		expect(UNSENT_INTENT_STATUSES).toEqual(["REQUIRES_CONFIRMATION", "FAILED"]);
	});
	it.each(narrowerSets)(
		"%s guard is a subset of the lifecycle's sources for its event",
		(_name, statuses, event) => {
			const sources: readonly string[] = paymentIntentLifecycle.sources(event);
			expect(statuses.filter((status) => !sources.includes(status))).toEqual(
				[],
			);
		},
	);
});
