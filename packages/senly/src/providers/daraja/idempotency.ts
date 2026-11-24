import { buildProviderEventFingerprint } from "../provider-events";
import { DARAJA_PROVIDER_ID } from "./provider-id";
import type { ParsedSTKCallback } from "./types";

export const DARAJA_PROVIDER_ACCOUNT_ID = "default";

export const buildDarajaStkEventFingerprint = (
	callback: ParsedSTKCallback,
): string =>
	buildProviderEventFingerprint({
		provider: DARAJA_PROVIDER_ID,
		checkout_request_id: callback.checkout_request_id,
		result_code: callback.result_code,
		provider_receipt_number: callback.provider_receipt_number ?? null,
		amount: callback.amount ?? null,
		phone_number: callback.phone_number ?? null,
		transaction_date: callback.transaction_date ?? null,
	});
