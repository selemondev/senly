import { describe, expect, it } from "vitest";

import type {
	PaymentIntentDetail,
	ProviderCallbackSummary,
} from "../../src/lanes/domain/contract";
import { callbackCurl } from "../src/routes/callbacks/curl";
import {
	callbackHandling,
	callbackOutcomeCodeSentence,
} from "../src/routes/callbacks/handling";
import {
	attemptStatusTone,
	blockTimeDeltaText,
	intentProviderCode,
	PAYER_CLAIM_TEXT,
	payerMatchLabel,
} from "../src/routes/payment-intents/lifecycle";
import {
	ledgerTotals,
	refundSourceId,
} from "../src/routes/transactions/ledger";

const callback = (
	patch: Partial<ProviderCallbackSummary> = {},
): ProviderCallbackSummary => ({
	id: "pcb_1",
	provider: "DARAJA",
	kind: "stk",
	outcome: "processed",
	outcomeCode: null,
	providerCode: "0",
	amount: 1500,
	currency: "KES",
	providerReference: "ws_CO_1",
	paymentIntentId: "pi_1",
	createdAt: "2026-11-13T12:00:20.000Z",
	...patch,
});

const detail = (
	intent: Partial<PaymentIntentDetail["intent"]> = {},
	rest: Partial<Omit<PaymentIntentDetail, "intent">> = {},
): PaymentIntentDetail => ({
	intent: {
		id: "pi_1",
		status: "PROCESSING",
		provider: "DARAJA",
		amount: 1500,
		currency: "KES",
		customerId: null,
		customerName: null,
		phoneNumber: "+254712345678",
		receiptNumber: null,
		failureCode: null,
		providerCode: null,
		checkoutRequestId: "ws_CO_1",
		callback: "waiting",
		invoiceId: null,
		subscriptionId: null,
		failureMessage: null,
		description: null,
		createdAt: "2026-11-13T12:00:00.000Z",
		providerTransactionId: null,
		providerMetadata: null,
		idempotencyKey: null,
		error: null,
		metadata: null,
		completedAt: null,
		canceledAt: null,
		updatedAt: "2026-11-13T12:00:05.000Z",
		needsReconciliation: false,
		reconciliation: null,
		lastError: null,
		...intent,
	},
	attempts: [],
	events: [],
	transactions: [],
	refunds: [],
	paybillReceiptId: null,
	callbacks: [],
	invoice: null,
	checkoutSessionId: null,
	refundTarget: null,
	...rest,
});

describe("attempt timeline helpers", () => {
	it("labels claimed payer match neutrally and omits none", () => {
		expect(payerMatchLabel("claimed")).toBe(PAYER_CLAIM_TEXT);
		expect(payerMatchLabel("none")).toBeNull();
	});

	it("formats block time delta relative to attempt creation", () => {
		expect(
			blockTimeDeltaText(
				"2026-11-13T12:00:45.000Z",
				"2026-11-13T12:00:00.000Z",
			),
		).toBe("+45s vs attempt creation");
		expect(
			blockTimeDeltaText(
				"2026-11-13T12:01:30.000Z",
				"2026-11-13T12:00:00.000Z",
			),
		).toBe("+1m 30s vs attempt creation");
		expect(blockTimeDeltaText(null, "2026-11-13T12:00:00.000Z")).toBeNull();
	});

	it("reads providerCode from callback before falling back to intent", () => {
		expect(
			intentProviderCode(
				detail(
					{ providerCode: "1" },
					{ callbacks: [callback({ providerCode: "1032" })] },
				),
			),
		).toBe("1032");
		expect(intentProviderCode(detail({ providerCode: "1" }))).toBe("1");
	});

	it("maps attempt statuses to semantic tones", () => {
		expect(attemptStatusTone("SUCCEEDED")).toBe("positive");
		expect(attemptStatusTone("FAILED")).toBe("negative");
		expect(attemptStatusTone("PROCESSING")).toBe("info");
		expect(attemptStatusTone("REQUIRES_ACTION")).toBe("warning");
	});
});

describe("callbackHandling", () => {
	const base = {
		kind: "stk",
		outcomeCode: null,
		httpStatus: 200,
		durationMs: 4,
	};

	it("says nothing changed and why for an unmatched callback", () => {
		expect(
			callbackHandling({
				...base,
				outcome: "unmatched",
				outcomeCode: "unknown_request",
			}),
		).toEqual({
			headline: "Senly found no record for this callback and made no changes.",
			reason: "No payment intent matches this provider request reference.",
			nothingChanged: true,
		});
	});

	it("keeps an unknown code visible as a reason code", () => {
		expect(
			callbackHandling({ ...base, outcome: "refused", outcomeCode: "C2B00012" })
				.reason,
		).toBe("Reason code: C2B00012.");
	});

	it("describes a processed callback without a reason", () => {
		expect(callbackHandling({ ...base, outcome: "processed" })).toEqual({
			headline: "Senly processed the callback.",
			reason: null,
			nothingChanged: false,
		});
	});

	it("reads an interim result type", () => {
		expect(callbackOutcomeCodeSentence("result_type_1")).toBe(
			"The provider sent result type 1, which is not the final result.",
		);
	});
});

describe("callbackCurl", () => {
	it("posts the stored body and headers to the route under $SENLY_URL", () => {
		expect(
			callbackCurl({
				route: "payment_intents/callback",
				headers: {
					"content-type": "application/json",
					host: "localhost:3000",
					"content-length": "12",
				},
				body: { Body: { note: "it's" } },
			}),
		).toBe(
			[
				`curl -X POST "$SENLY_URL/payment_intents/callback"`,
				`  -H 'content-type: application/json'`,
				`  --data-raw '{"Body":{"note":"it'\\''s"}}'`,
			].join(" \\\n"),
		);
	});

	it("sends no data for a callback without a body", () => {
		expect(
			callbackCurl({ route: "/daraja/b2c", headers: {}, body: null }),
		).toBe(`curl -X POST "$SENLY_URL/daraja/b2c"`);
	});
});

describe("ledgerTotals", () => {
	it("reports balanced debits and credits per currency", () => {
		expect(
			ledgerTotals([
				{ direction: "DEBIT", amount: 2500, currency: "KES" },
				{ direction: "CREDIT", amount: 2500, currency: "KES" },
			]),
		).toEqual([{ currency: "KES", debit: 2500, credit: 2500, balanced: true }]);
	});

	it("flags entries whose debits differ from credits", () => {
		const [total] = ledgerTotals([
			{ direction: "DEBIT", amount: 2500, currency: "KES" },
			{ direction: "CREDIT", amount: 2000, currency: "KES" },
		]);
		expect(total).toMatchObject({ balanced: false, debit: 2500, credit: 2000 });
	});

	it("returns nothing for a transaction without entries", () => {
		expect(ledgerTotals([])).toEqual([]);
	});

	it("finds the refund behind a refund transaction", () => {
		expect(
			refundSourceId([
				{ sourceType: "payment_intent", sourceId: "a" },
				{ sourceType: "refund", sourceId: "b" },
			]),
		).toBe("ref_b");
		expect(refundSourceId([{ sourceType: "refund", sourceId: "ref_c" }])).toBe(
			"ref_c",
		);
		expect(refundSourceId([])).toBeNull();
	});
});
