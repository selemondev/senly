import { describe, expect, it } from "vitest";

import {
	failureMessageOf,
	receiptNumberOf,
	toPaymentIntentSummary,
	toTransactionSummary,
} from "../src/lanes/domain/read";
import type {
	SdkPaymentIntentFull,
	SdkTransactionFull,
} from "../src/lanes/domain/read";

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

describe("toPaymentIntentSummary", () => {
	it("carries the phone, receipt, failure and the customer's name", () => {
		expect(toPaymentIntentSummary(intent, "Amina Achieng")).toMatchObject({
			phoneNumber: "+254715343819",
			receiptNumber: "Q2Z7NH",
			failureMessage: null,
			customerName: "Amina Achieng",
			description: "Payment for order ACME-1001",
		});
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
		expect(toTransactionSummary(transaction, null)).toMatchObject({
			providerReference: "DAR700013",
			customerName: null,
		});
	});
});
