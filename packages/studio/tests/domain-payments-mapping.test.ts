import { MPESA_ERROR_SOURCE } from "@senly/provider/daraja/errors";
import { describe, expect, it } from "vitest";

import {
	failureMessageOf,
	paymentErrorOf,
	providerCodeOf,
	receiptNumberOf,
	toPaymentIntentSummary,
	toRefundSummary,
	toTransactionSummary,
} from "../src/lanes/domain/read";
import type {
	SdkPaymentIntentFull,
	SdkRefund,
	SdkTransactionFull,
} from "../src/lanes/domain/read";
import { MPESA_REGISTRY } from "./support/payment-registry";

const storedError = {
	type: "payment_error",
	code: "insufficient_funds",
	message: "The customer's M-PESA balance was too low for this payment.",
	action: "Offer a new payment once the buyer has topped up M-PESA.",
	agent: {
		retry: "new_attempt",
		needs_customer: true,
		instruction: "Create a new payment attempt once the buyer is ready.",
	},
	url: "https://senly.dev/docs/errors/insufficient-funds",
	provider_code: "1",
	timestamp: "2026-10-30T09:00:00.000Z",
};

const intent: SdkPaymentIntentFull = {
	id: "pi_40050000-0001-4000-8000-000004c4b401",
	status: "SUCCEEDED",
	provider: "DARAJA",
	amount: 250_000,
	currency: "KES",
	customer_id: "cus_40010000-0007-4000-8000-0000000f4247",
	phone_number: "+254715343819",
	subscription_id: null,
	invoice_id: null,
	provider_transaction_id: "ws_CO_2600811",
	provider_metadata: {
		merchant_request_id: "29115-34620561-1",
		checkout_request_id: "ws_CO_2600811",
		provider_receipt_number: "Q2Z7NH",
	},
	idempotency_key: null,
	description: "Payment for order ACME-1001",
	last_error: null,
	metadata: null,
	completed_at: 1_767_600_000,
	canceled_at: null,
	created_at: 1_767_599_910,
	updated_at: 1_767_600_000,
};

describe("receiptNumberOf", () => {
	it("reads the worker's provider_receipt_number and nothing else", () => {
		expect(receiptNumberOf(intent.provider_metadata)).toBe("Q2Z7NH");
		expect(receiptNumberOf({ receiptNumber: "Q2Z7NH" })).toBeNull();
		expect(receiptNumberOf({ provider_receipt_number: "" })).toBeNull();
		expect(receiptNumberOf(null)).toBeNull();
		expect(receiptNumberOf("Q2Z7NH")).toBeNull();
	});
});

describe("providerCodeOf", () => {
	it("reads the Daraja result code stored in last_error.provider_code", () => {
		expect(providerCodeOf(storedError)).toBe("1");
		expect(providerCodeOf({ provider_code: "" })).toBeNull();
		expect(providerCodeOf({ code: "provider_declined" })).toBeNull();
		expect(providerCodeOf(null)).toBeNull();
	});
});

describe("failureMessageOf", () => {
	it("reads last_error.message when it is text", () => {
		expect(
			failureMessageOf({
				code: "provider_declined",
				message: "The subscriber has insufficient funds.",
			}),
		).toBe("The subscriber has insufficient funds.");
		expect(failureMessageOf({ code: "x" })).toBeNull();
		expect(failureMessageOf(null)).toBeNull();
	});
});

const mpesaSource = () => MPESA_ERROR_SOURCE;

describe("paymentErrorOf", () => {
	it("reads every field of a stored payment error", () => {
		expect(paymentErrorOf(storedError, mpesaSource)).toEqual({
			code: "insufficient_funds",
			message: storedError.message,
			action: storedError.action,
			customerMessage:
				"The M-PESA balance is too low for this payment. Top up M-PESA, then try again.",
			providerCode: "1",
			url: "https://senly.dev/docs/errors/insufficient-funds",
			agent: {
				retry: "new_attempt",
				waitSeconds: null,
				needsCustomer: true,
				instruction: storedError.agent.instruction,
			},
		});
	});

	it("carries the wait of an after_wait agent block", () => {
		expect(
			paymentErrorOf(
				{
					...storedError,
					agent: {
						...storedError.agent,
						retry: "after_wait",
						wait_seconds: 60,
					},
				},
				mpesaSource,
			)?.agent,
		).toMatchObject({ retry: "after_wait", waitSeconds: 60 });
	});

	it("reads an older error that stored only a code and a message", () => {
		expect(
			paymentErrorOf(
				{
					code: "provider_declined",
					message: "The subscriber has insufficient funds.",
				},
				mpesaSource,
			),
		).toEqual({
			code: "provider_declined",
			message: "The subscriber has insufficient funds.",
			action: null,
			customerMessage: "The payment did not go through. Try again.",
			providerCode: null,
			url: null,
			agent: null,
		});
	});

	it("drops a docs link that is not https and an agent block it cannot read", () => {
		const parsed = paymentErrorOf(
			{
				...storedError,
				url: "javascript:alert(1)",
				agent: { retry: "later", needs_customer: "no" },
			},
			mpesaSource,
		);
		expect(parsed?.url).toBeNull();
		expect(parsed?.agent).toBeNull();
		expect(
			paymentErrorOf({ ...storedError, url: "/errors/x" }, mpesaSource)?.url,
		).toBeNull();
	});

	it("answers null when nothing readable is stored", () => {
		expect(paymentErrorOf(null, mpesaSource)).toBeNull();
		expect(paymentErrorOf({}, mpesaSource)).toBeNull();
		expect(paymentErrorOf("timeout", mpesaSource)).toBeNull();
	});
});

describe("toPaymentIntentSummary", () => {
	it("never lists a wallet address as a phone or a transaction as a checkout request", () => {
		expect(
			toPaymentIntentSummary(
				{
					...intent,
					phone_number: "",
					provider_metadata: null,
					latest_attempt: {
						payer: { type: "address", display: "0x7099••••79C8" },
					},
				},
				null,
				"none",
			),
		).toMatchObject({ phoneNumber: null, checkoutRequestId: null });
	});

	it("carries the phone, receipt, failure and the customer's name", () => {
		expect(
			toPaymentIntentSummary(intent, "Amina Achieng", "received"),
		).toMatchObject({
			phoneNumber: "+254715343819",
			receiptNumber: "Q2Z7NH",
			checkoutRequestId: "ws_CO_2600811",
			callback: "received",
			invoiceId: null,
			failureCode: null,
			failureMessage: null,
			providerCode: null,
			customerName: "Amina Achieng",
			description: "Payment for order ACME-1001",
		});
	});

	it("carries the error code of a failed intent", () => {
		expect(
			toPaymentIntentSummary(
				{ ...intent, status: "FAILED", last_error: storedError },
				null,
				"none",
			),
		).toMatchObject({
			failureCode: "insufficient_funds",
			providerCode: "1",
			failureMessage: storedError.message,
		});
	});
});

describe("toRefundSummary", () => {
	it("carries the refund's structured error", () => {
		const refund: SdkRefund = {
			id: "ref_40080000-0001-4000-8000-000004c4b401",
			payment_intent_id: intent.id,
			provider: "DARAJA",
			amount: 250_000,
			currency: "KES",
			reason: "REQUESTED_BY_CUSTOMER",
			status: "FAILED",
			last_error: { code: "reversal_not_accepted", message: "Declined." },
			provider_metadata: null,
			created_at: 1_767_600_120,
		};
		expect(toRefundSummary(refund, MPESA_REGISTRY).error).toMatchObject({
			code: "reversal_not_accepted",
			message: "Declined.",
		});
		expect(
			toRefundSummary({ ...refund, last_error: null }, MPESA_REGISTRY).error,
		).toBeNull();
	});

	it("carries the review reason of a flagged refund", () => {
		const refund: SdkRefund = {
			id: "ref_40080000-0001-4000-8000-000004c4b402",
			payment_intent_id: intent.id,
			provider: "DARAJA",
			amount: 250_000,
			currency: "KES",
			reason: "REQUESTED_BY_CUSTOMER",
			status: "SUCCEEDED",
			last_error: null,
			provider_metadata: {
				review: { reason: "late_success_exceeds_refundable" },
			},
			created_at: 1_767_600_120,
		};
		expect(toRefundSummary(refund, MPESA_REGISTRY).review).toEqual({
			reason: "late_success_exceeds_refundable",
		});
		expect(
			toRefundSummary(
				{ ...refund, provider_metadata: { review: 7 } },
				MPESA_REGISTRY,
			).review,
		).toBeNull();
		expect(
			toRefundSummary({ ...refund, provider_metadata: null }, MPESA_REGISTRY)
				.review,
		).toBeNull();
	});
});

describe("toTransactionSummary", () => {
	it("carries the provider reference and the customer's name", () => {
		const transaction: SdkTransactionFull = {
			id: "txn_40070000-0001-4000-8000-000004c4b401",
			customer_id: intent.customer_id,
			payment_intent_id: intent.id,
			amount: 250_000,
			type: "PAYMENT",
			status: "COMPLETED",
			payment_provider: "DARAJA",
			provider_reference: "DAR700013",
			provider_metadata: null,
			description: null,
			metadata: null,
			created_at: 1_767_600_060,
			updated_at: null,
		};
		expect(
			toTransactionSummary(transaction, null, {
				currency: "KES",
				failureCode: null,
				failureMessage: null,
				providerCode: null,
				channel: "push_prompt",
				phoneNumber: "+254715343819",
				receiptId: null,
				receiptNumber: "Q2Z7NH",
				invoiceId: null,
				invoiceNumber: null,
				callbackId: null,
			}),
		).toMatchObject({
			providerReference: "DAR700013",
			customerName: null,
			channel: "push_prompt",
			receiptNumber: "Q2Z7NH",
		});
	});
});
