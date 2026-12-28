import {
	PAYMENT_ERROR_DEFINITIONS,
	type PaymentErrorCode,
	type PaymentErrorDefinition,
} from "@senly/errors";
import { describe, expect, it } from "vitest";

import {
	MPESA_ERROR_DEFINITIONS,
	MPESA_PROVIDER_ERRORS,
} from "../../src/daraja/index.js";
import SERVED from "./fixtures/mpesa-served-errors.json";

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
	"test_clocks_disabled",
	"payment_initiation_failed",
	"payment_method_inactive",
	"reversal_insufficient_balance",
	"payout_insufficient_balance",
	"payout_limit_exceeded",
	"refund_transfer_invalid",
	"refund_transfer_reverted",
	"refund_transfer_not_found",
	"send_state_unreadable",
	"unknown_error",
	"initiator_rejected",
	"security_credential_locked",
	"reversal_not_accepted",
	"reversal_outcome_unknown",
	"reversal_no_response",
	"reversal_unconfirmed",
	"reversal_result_unapplied",
	"reversal_claimed_by_another_refund",
	"reversal_settled_by_another_refund",
	"reversal_late_success",
	"reversal_amount_mismatch",
	"reversal_missing_transaction",
	"refund_exceeds_refundable",
	"reversal_receipt_not_found",
	"refund_initiation_failed",
	"payout_initiator_rejected",
	"payout_credential_locked",
	"payout_not_accepted",
	"payout_amount_rejected",
	"payout_recipient_rejected",
	"payout_initiation_failed",
	"payout_outcome_unknown",
	"payout_result_unapplied",
	"payout_late_success",
	"payout_amount_mismatch",
	"payout_no_response",
	"account_balance_initiator_rejected",
	"account_balance_credential_locked",
	"account_balance_not_accepted",
];

describe("payment error definitions", () => {
	it("core owns the dunning, payment-type and unknown error codes", () => {
		expect(Object.keys(PAYMENT_ERROR_DEFINITIONS).sort()).toEqual(
			[...CORE_CODES].sort(),
		);
	});

	it.each(Object.entries(SERVED))(
		"%s sits in exactly one of core or M-PESA with its old code, type and status",
		(code, old) => {
			const inCore = Object.hasOwn(PAYMENT_ERROR_DEFINITIONS, code);
			const inMpesa = Object.hasOwn(MPESA_ERROR_DEFINITIONS, code);
			expect(inCore !== inMpesa).toBe(true);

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
		expect(owned.sort()).toEqual(Object.keys(SERVED).sort());
	});

	it.each(["refund", "payout", "balance"] as const)(
		"maps every M-PESA %s result to a core outcome code",
		(context) => {
			for (const code of MPESA_PROVIDER_ERRORS.codes[context].values()) {
				expect(Object.hasOwn(PAYMENT_ERROR_DEFINITIONS, code)).toBe(true);
			}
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
