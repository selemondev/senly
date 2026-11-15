import { describe, expect, it } from "vitest";

import type {
	PaymentIntentDetail,
	ProviderCallbackSummary,
} from "../../src/lanes/domain/contract";
import { darajaResultMeaning } from "../src/lib/daraja-results";
import { callbackCurl } from "../src/routes/callbacks/curl";
import {
	callbackHandling,
	callbackOutcomeCodeSentence,
} from "../src/routes/callbacks/handling";
import {
	intentResultSentence,
	lifecycleSteps,
} from "../src/routes/payment-intents/lifecycle";
import { receiptMatchExplanation } from "../src/routes/receipts/match";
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
	resultCode: "0",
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
		needsReconciliation: false,
		description: null,
		createdAt: "2026-11-13T12:00:00.000Z",
		reconciliation: null,
		providerTransactionId: null,
		providerMetadata: null,
		idempotencyKey: null,
		lastError: null,
		error: null,
		metadata: null,
		completedAt: null,
		canceledAt: null,
		updatedAt: "2026-11-13T12:00:05.000Z",
		...intent,
	},
	events: [],
	transactions: [],
	refunds: [],
	paybillReceiptId: null,
	callbacks: [],
	invoice: null,
	checkoutSessionId: null,
	...rest,
});

const states = (input: PaymentIntentDetail): Record<string, string> =>
	Object.fromEntries(
		lifecycleSteps(input).map((step) => [step.id, step.state]),
	);

describe("darajaResultMeaning", () => {
	it("explains an STK cancellation in plain English", () => {
		expect(darajaResultMeaning("stk", "1032")).toBe(
			"The customer cancelled the prompt.",
		);
	});

	it("reads a code per context and returns null for an unknown code", () => {
		expect(darajaResultMeaning("b2c", "2040")).toBe(
			"The recipient cannot receive this payout.",
		);
		expect(darajaResultMeaning("stk", "2040")).toBeNull();
		expect(darajaResultMeaning("stk", "constructor")).toBeNull();
		expect(darajaResultMeaning("stk", null)).toBeNull();
	});
});

describe("lifecycleSteps", () => {
	it("waits at the callback step for a prompt that was accepted", () => {
		const steps = lifecycleSteps(detail());
		expect(steps.map((step) => step.id)).toEqual([
			"created",
			"sent",
			"accepted",
			"callback",
			"receipt",
		]);
		expect(states(detail())).toMatchObject({
			created: "done",
			sent: "done",
			accepted: "done",
			callback: "current",
			receipt: "pending",
		});
		expect(steps.find((step) => step.id === "callback")?.waitingSince).toBe(
			"2026-11-13T12:00:05.000Z",
		);
	});

	it("says no callback has arrived once the wait is over", () => {
		const steps = lifecycleSteps(detail({ callback: "none" }));
		expect(steps.find((step) => step.id === "callback")?.note).toBe(
			"No callback has arrived.",
		);
	});

	it("stops at a failed receipt step with the customer's reason", () => {
		const failed = detail(
			{ status: "FAILED", callback: "received", providerCode: "1032" },
			{ callbacks: [callback({ resultCode: "1032", outcome: "processed" })] },
		);
		expect(states(failed)).toMatchObject({
			callback: "done",
			receipt: "failed",
		});
		expect(
			lifecycleSteps(failed).find((step) => step.id === "callback")?.note,
		).toBe("The customer cancelled the prompt.");
		expect(intentResultSentence(failed)).toBe(
			"The customer cancelled the prompt.",
		);
	});

	it("marks a rejected request as failed at the send step", () => {
		const rejected = detail({
			status: "FAILED",
			checkoutRequestId: null,
			callback: "none",
			failureMessage: "Invalid access token",
		});
		const steps = lifecycleSteps(rejected);
		expect(steps.find((step) => step.id === "sent")).toMatchObject({
			state: "failed",
			note: "Invalid access token",
		});
		expect(states(rejected).accepted).toBe("skipped");
	});

	it("adds an invoice step that is done once the invoice is paid", () => {
		const paid = detail(
			{
				status: "SUCCEEDED",
				callback: "received",
				receiptNumber: "SLK1234567",
				completedAt: "2026-11-13T12:00:30.000Z",
				invoiceId: "in_1",
			},
			{
				callbacks: [callback()],
				invoice: { status: "PAID", paidAt: "2026-11-13T12:00:31.000Z" },
			},
		);
		const steps = lifecycleSteps(paid);
		expect(steps.at(-1)).toMatchObject({
			id: "invoice",
			state: "done",
			at: "2026-11-13T12:00:31.000Z",
		});
		expect(states(paid).receipt).toBe("done");
	});

	it("flags a succeeded payment whose invoice is still open", () => {
		const open = detail(
			{
				status: "SUCCEEDED",
				callback: "received",
				receiptNumber: "SLK1234567",
				invoiceId: "in_1",
			},
			{ callbacks: [callback()], invoice: { status: "OPEN", paidAt: null } },
		);
		expect(lifecycleSteps(open).at(-1)).toMatchObject({
			state: "current",
			note: "Payment succeeded but the invoice is not paid.",
		});
	});
});

describe("callbackHandling", () => {
	const base = {
		kind: "stk" as const,
		outcomeCode: null,
		httpStatus: 200,
		durationMs: 4,
	};

	it("says nothing changed and why for an unmatched callback", () => {
		expect(
			callbackHandling({
				...base,
				outcome: "unmatched",
				outcomeCode: "unknown_checkout_request",
			}),
		).toEqual({
			headline: "Senly found no record for this callback and made no changes.",
			reason: "No payment intent has this CheckoutRequestID.",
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
			"M-PESA sent result type 1, which is not the final result.",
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

describe("receiptMatchExplanation", () => {
	const receipt = {
		match: "matched" as const,
		matchReason: null,
		accountReference: "INV-0042",
		invoiceNumber: "INV-0042",
		invoiceId: "in_1",
		paymentIntentId: null,
		customerName: "Ada Lovelace",
	};

	it("shows the account number equal to the invoice number", () => {
		expect(receiptMatchExplanation(receipt).headline).toBe(
			"Account number INV-0042 equals invoice number INV-0042.",
		);
	});

	it("names the invoice without claiming how when the numbers differ", () => {
		expect(
			receiptMatchExplanation({ ...receipt, accountReference: "ada" }).headline,
		).toBe("Applied to invoice INV-0042.");
	});

	it("shows what was tried for an unmatched receipt", () => {
		expect(
			receiptMatchExplanation({
				...receipt,
				match: "unmatched",
				matchReason: "unknown_account",
				invoiceNumber: null,
				invoiceId: null,
			}),
		).toEqual({
			headline: "Account number INV-0042 equals no invoice number.",
			tried: "Compared the account number with invoice numbers.",
		});
	});

	it("names the customer whose balance was credited", () => {
		expect(
			receiptMatchExplanation({ ...receipt, match: "credited" }).headline,
		).toBe(
			"No invoice was applied. The amount was credited to Ada Lovelace's balance.",
		);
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
