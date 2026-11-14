import { PaymentProviders } from "@senly/shared";

import type { ProviderAdapter } from "../../types";
import { normalizeProviderErrorCode } from "../../utils";
import type { CanonicalDarajaErrorCode } from "./registry";

export const DARAJA_ERROR_CODES: ReadonlyMap<string, CanonicalDarajaErrorCode> =
	new Map<string, CanonicalDarajaErrorCode>([
		["400.003.01", "invalid_access_token"],
		["404.001.03", "invalid_access_token"],
		["400.008.01", "invalid_credentials"],
		["400.008.02", "invalid_credentials"],
		["404.001.04", "invalid_credentials"],
		["18", "invalid_credentials"],
		["20", "invalid_credentials"],
		["400.003.02", "missing_parameter"],
		["400.002.05", "invalid_request_payload"],
		["24", "missing_parameter"],
		["25", "invalid_request_payload"],
		["2001", "invalid_pin"],
		["400.002.02", "invalid_phone_number"],
		["500.003.03", "rate_limit_exceeded"],
		["100000011", "rate_limit_exceeded"],
		["100000002", "rate_limit_exceeded"],
		["1", "insufficient_funds"],
		["2", "invalid_amount"],
		["3", "invalid_amount"],
		["4", "daily_limit_exceeded"],
		["1032", "transaction_cancelled"],
		["1037", "customer_unreachable"],
		["1001", "transaction_in_progress"],
		["500.001.1001", "transaction_in_progress"],
		["1019", "transaction_expired"],
		["500.003.1001", "internal_server_error"],
		["urls_already_registered", "urls_already_registered"],
		["500.003.02", "provider_unavailable"],
		["17", "internal_server_error"],
		["1055", "provider_timeout"],
		["9999", "provider_unavailable"],
		["100000004", "internal_server_error"],
		["00.002.1001", "provider_unavailable"],
		["15", "duplicate_transaction"],
		["500.002.1001", "duplicate_transaction"],
		["8", "merchant_balance_limit_exceeded"],
		["1025", "invalid_request_payload"],
		["2028", "invalid_request_payload"],
		["8006", "customer_pin_locked"],
		["SFC_IC0003", "invalid_request_payload"],
		["26", "provider_unavailable"],
		["100000001", "provider_unavailable"],
		["404.001.01", "resource_not_found"],
		["405.001", "internal_server_error"],
		["404.003.01", "resource_not_found"],
		["429", "rate_limit_exceeded"],
		["500", "internal_server_error"],
		["502", "provider_unavailable"],
		["503", "provider_unavailable"],
		["504", "provider_timeout"],
	]);

export const DARAJA_REVERSAL_ERROR_CODES: ReadonlyMap<
	string,
	CanonicalDarajaErrorCode
> = new Map<string, CanonicalDarajaErrorCode>([
	["1", "reversal_insufficient_balance"],
	["2001", "initiator_rejected"],
	["8006", "security_credential_locked"],
	["11", "reversal_not_accepted"],
	["21", "initiator_rejected"],
	["2006", "reversal_not_accepted"],
	["2028", "initiator_rejected"],
	["R000001", "refund_exceeds_refundable"],
	["R000002", "reversal_missing_transaction"],
]);

export const DARAJA_B2C_ERROR_CODES: ReadonlyMap<
	string,
	CanonicalDarajaErrorCode
> = new Map<string, CanonicalDarajaErrorCode>([
	["1", "payout_insufficient_balance"],
	["2", "payout_amount_rejected"],
	["3", "payout_amount_rejected"],
	["4", "payout_limit_exceeded"],
	["8", "payout_limit_exceeded"],
	["11", "payout_not_accepted"],
	["21", "payout_initiator_rejected"],
	["2001", "payout_initiator_rejected"],
	["2006", "payout_not_accepted"],
	["2028", "payout_not_accepted"],
	["2040", "payout_recipient_rejected"],
	["8006", "payout_credential_locked"],
	["SFC_IC0003", "payout_initiator_rejected"],
	["500.002.1001", "duplicate_transaction"],
]);

export const DARAJA_ACCOUNT_BALANCE_ERROR_CODES: ReadonlyMap<
	string,
	CanonicalDarajaErrorCode
> = new Map<string, CanonicalDarajaErrorCode>([
	["11", "account_balance_not_accepted"],
	["21", "account_balance_initiator_rejected"],
	["2001", "account_balance_initiator_rejected"],
	["2006", "account_balance_not_accepted"],
	["2028", "account_balance_not_accepted"],
	["8006", "account_balance_credential_locked"],
	["SFC_IC0003", "account_balance_initiator_rejected"],
]);

export const DARAJA_ERROR_ADAPTER: ProviderAdapter = {
	id: PaymentProviders.DARAJA,
	mapErrorCode: (code) =>
		DARAJA_ERROR_CODES.get(normalizeProviderErrorCode(code)) ?? "unknown_error",
	mapReversalErrorCode: (code) =>
		DARAJA_REVERSAL_ERROR_CODES.get(normalizeProviderErrorCode(code)) ??
		"unknown_error",
	mapPayoutErrorCode: (code) =>
		DARAJA_B2C_ERROR_CODES.get(normalizeProviderErrorCode(code)) ??
		"unknown_error",
	mapAccountBalanceErrorCode: (code) =>
		DARAJA_ACCOUNT_BALANCE_ERROR_CODES.get(normalizeProviderErrorCode(code)) ??
		"unknown_error",
};
