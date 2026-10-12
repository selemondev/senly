import { PaymentProviders } from "@senly/shared";

import type { ProviderAdapter } from "../../types";
import { normalizeProviderErrorCode } from "../../utils";
import type { CanonicalDarajaErrorCode } from "./registry";

const errorCodes = new Map<string, CanonicalDarajaErrorCode>([
	["400.003.01", "invalid_access_token"],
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
	["1032", "transaction_cancelled"],
	["1037", "transaction_timeout"],
	["1001", "transaction_in_progress"],
	["1019", "transaction_expired"],
	["500.003.1001", "internal_server_error"],
	["500.003.02", "provider_unavailable"],
	["17", "internal_server_error"],
	["1055", "provider_timeout"],
	["9999", "provider_unavailable"],
	["100000004", "internal_server_error"],
	["00.002.1001", "provider_unavailable"],
	["15", "duplicate_transaction"],
	["404.003.01", "resource_not_found"],
]);

export const DARAJA_ERROR_ADAPTER: ProviderAdapter = {
	id: PaymentProviders.DARAJA,
	mapErrorCode: (code) =>
		errorCodes.get(normalizeProviderErrorCode(code)) ?? "unknown_error",
};
