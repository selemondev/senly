import { describe, expect, it } from "vitest";

import {
	MPESA_ERROR_DEFINITIONS,
	MPESA_NETWORK,
	MPESA_PROVIDER_ERRORS,
	PAYMENT_ERROR_DEFINITIONS,
	type PaymentErrorCode,
	type PaymentErrorDefinition,
	renderPaymentErrorDefinition,
} from "../src/index.js";
import {
	DARAJA_ERROR_CODES,
	DARAJA_ERROR_REGISTRY,
} from "../src/providers/daraja/registry.js";

const CORE_CODES: readonly PaymentErrorCode[] = [
	"insufficient_funds",
	"daily_limit_exceeded",
	"customer_unreachable",
	"transaction_expired",
	"transaction_cancelled",
	"invalid_pin",
	"customer_pin_locked",
	"transaction_in_progress",
	"duplicate_transaction",
	"merchant_balance_limit_exceeded",
	"invalid_phone_number",
	"invalid_amount",
	"invalid_access_token",
	"invalid_credentials",
	"rate_limit_exceeded",
	"provider_unavailable",
	"provider_timeout",
	"internal_server_error",
	"payment_initiation_failed",
	"payment_method_inactive",
	"reversal_insufficient_balance",
	"payout_insufficient_balance",
	"payout_limit_exceeded",
	"unknown_error",
];

describe("payment error definitions", () => {
	it("core owns the dunning, payment-type and unknown error codes", () => {
		expect(Object.keys(PAYMENT_ERROR_DEFINITIONS).sort()).toEqual(
			[...CORE_CODES].sort(),
		);
	});

	it.each(DARAJA_ERROR_CODES)(
		"%s sits in exactly one of core or M-PESA with its old code, type and status",
		(code) => {
			const inCore = Object.hasOwn(PAYMENT_ERROR_DEFINITIONS, code);
			const inMpesa = Object.hasOwn(MPESA_ERROR_DEFINITIONS, code);
			expect(inCore !== inMpesa).toBe(true);

			const old = DARAJA_ERROR_REGISTRY[code];
			const definitions: Record<string, PaymentErrorDefinition> = inCore
				? PAYMENT_ERROR_DEFINITIONS
				: MPESA_ERROR_DEFINITIONS;
			const owned = definitions[code];
			expect({
				code: owned?.code,
				type: owned?.type,
				statusCode: owned?.statusCode,
			}).toEqual({
				code: old.code,
				type: old.type,
				statusCode: old.statusCode,
			});
		},
	);

	it("holds no code outside the old registry", () => {
		const owned = [
			...Object.keys(PAYMENT_ERROR_DEFINITIONS),
			...Object.keys(MPESA_ERROR_DEFINITIONS),
		];
		expect(owned.sort()).toEqual(Object.keys(DARAJA_ERROR_REGISTRY).sort());
	});

	it("renders insufficient_funds for M-PESA with the text served today", () => {
		const rendered = renderPaymentErrorDefinition(
			"insufficient_funds",
			"M-PESA",
			MPESA_PROVIDER_ERRORS.wording,
		);

		expect(rendered.message).toBe(
			"The customer's M-PESA balance was too low for this payment.",
		);
		expect(rendered.action).toBe(
			"Show the customer message and offer a new payment once the buyer has topped up M-PESA.",
		);
		expect(rendered.customerMessage).toBe(
			"The M-PESA balance is too low for this payment. Top up M-PESA, then try again.",
		);
		expect(rendered.agent).toEqual({
			retry: "new_payment",
			needs_customer: true,
			instruction:
				"Do not confirm this payment intent again; create a new payment intent with POST /payment_intents when the buyer asks to pay again.",
		});
	});

	it.each(CORE_CODES)(
		"renders core %s for M-PESA exactly as the old registry serves it",
		(code) => {
			expect(
				renderPaymentErrorDefinition(
					code,
					MPESA_NETWORK,
					MPESA_PROVIDER_ERRORS.wording,
				),
			).toEqual(DARAJA_ERROR_REGISTRY[code]);
		},
	);

	it("names a network in core wording only through {network}", () => {
		const text = JSON.stringify(PAYMENT_ERROR_DEFINITIONS);
		expect(text).not.toMatch(/M-PESA|Safaricom|Daraja|DARAJA|\btill\b|paybill/);
	});

	it("gives every definition an action, agent guidance and a customer message", () => {
		for (const definition of [
			...Object.values(PAYMENT_ERROR_DEFINITIONS),
			...Object.values(MPESA_ERROR_DEFINITIONS),
		]) {
			expect(definition.action.length).toBeGreaterThan(0);
			expect(definition.agent.instruction.length).toBeGreaterThan(0);
			expect(definition.customerMessage.length).toBeGreaterThan(0);
		}
	});
});
