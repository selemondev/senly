import * as z from "zod";

import { shillingsToMinorUnits } from "@/core/payments/money-scale";

import type {
	C2BCallbackBody,
	C2BRegisterUrlsRequest,
	C2BSimulateRequest,
	C2BValidationResponseBody,
	ParsedC2BCallback,
	ParsedPullTransactions,
	ParsedSTKCallback,
	ParsedTransactionStatusResult,
	PullRegisterUrlsRequest,
	PullTransactionsRequest,
	ReversalRequest,
	STKCallbackBody,
	STKPushRequest,
	STKQueryRequest,
	TransactionStatusQueryRequest,
	TransactionStatusResultBody,
	TransactionStatusTimeoutBody,
} from "./types";
import { normalizePhoneNumber } from "./utils";

const trimmedString = () => z.string().transform((value) => value.trim());
// `.optional()` is what lets the key be absent: zod 4 treats a transformed union
// that merely includes `z.undefined()` as a required key.
const optionalTrimmedString = () =>
	z
		.union([z.string(), z.null(), z.undefined()])
		.transform((value) => {
			if (typeof value !== "string") {
				return undefined;
			}
			const normalized = value.trim();
			return normalized === "" ? undefined : normalized;
		})
		.optional();

export const stkPushRequestSchema = z.object({
	phone_number: trimmedString(),
	amount: z.number().min(0),
	account_reference: trimmedString(),
	transaction_desc: optionalTrimmedString(),
	callback_url: optionalTrimmedString(),
	callback_token: optionalTrimmedString(),
}) satisfies z.ZodType<STKPushRequest>;

export const stkQueryRequestSchema = z.object({
	checkout_request_id: trimmedString(),
}) satisfies z.ZodType<STKQueryRequest>;

export const stkCallbackSchema = z.object({
	Body: z.object({
		stkCallback: z.object({
			MerchantRequestID: trimmedString(),
			CheckoutRequestID: trimmedString(),
			ResultCode: z.number().int(),
			ResultDesc: trimmedString(),
			CallbackMetadata: z
				.object({
					Item: z.array(
						z.object({
							Name: trimmedString(),
							Value: z.union([z.string(), z.number()]),
						}),
					),
				})
				.optional(),
		}),
	}),
}) satisfies z.ZodType<STKCallbackBody>;

export const c2bRegisterUrlsRequestSchema = z.object({
	short_code: z.union([z.string(), z.undefined()]).optional(),
	response_type: z.enum(["Completed", "Cancelled"]),
	confirmation_url: optionalTrimmedString(),
	validation_url: optionalTrimmedString(),
}) satisfies z.ZodType<C2BRegisterUrlsRequest>;

export const c2bSimulateRequestSchema = z.object({
	short_code: z.union([z.string(), z.number(), z.undefined()]).optional(),
	command_id: z.enum(["CustomerBuyGoodsOnline", "CustomerPayBillOnline"]),
	amount: z.number().min(0),
	msisdn: trimmedString(),
	bill_ref_number: z.union([z.string(), z.null(), z.undefined()]).optional(),
}) satisfies z.ZodType<C2BSimulateRequest>;

export const c2bCallbackSchema = z.object({
	TransactionType: trimmedString(),
	TransID: trimmedString(),
	TransTime: trimmedString(),
	TransAmount: trimmedString(),
	BusinessShortCode: trimmedString(),
	BillRefNumber: trimmedString(),
	InvoiceNumber: optionalTrimmedString(),
	OrgAccountBalance: optionalTrimmedString(),
	ThirdPartyTransID: optionalTrimmedString(),
	MSISDN: trimmedString(),
	FirstName: optionalTrimmedString(),
	MiddleName: optionalTrimmedString(),
	LastName: optionalTrimmedString(),
}) satisfies z.ZodType<C2BCallbackBody>;

export const c2bValidationResponseSchema = z.object({
	ResultCode: z.enum([
		"0",
		"C2B00011",
		"C2B00012",
		"C2B00013",
		"C2B00014",
		"C2B00015",
		"C2B00016",
	]),
	ResultDesc: z.enum(["Accepted", "Rejected"]),
	ThirdPartyTransID: optionalTrimmedString(),
}) satisfies z.ZodType<C2BValidationResponseBody>;

export const transactionStatusQueryRequestSchema = z.object({
	initiator: optionalTrimmedString(),
	security_credential: optionalTrimmedString(),
	transaction_id: optionalTrimmedString(),
	original_conversation_id: optionalTrimmedString(),
	party_a: optionalTrimmedString(),
	identifier_type: z.enum(["1", "2", "3", "4"]).optional(),
	result_url: optionalTrimmedString(),
	timeout_url: optionalTrimmedString(),
	remarks: optionalTrimmedString(),
	occasion: optionalTrimmedString(),
}) satisfies z.ZodType<TransactionStatusQueryRequest>;

export const reversalRequestSchema = z.object({
	transaction_id: trimmedString(),
	amount: z.number().min(0),
	receiver_party: optionalTrimmedString(),
	remarks: optionalTrimmedString(),
	occasion: optionalTrimmedString(),
	result_url: optionalTrimmedString(),
	timeout_url: optionalTrimmedString(),
}) satisfies z.ZodType<ReversalRequest>;

export const transactionStatusResultSchema = z.object({
	Result: z.object({
		ConversationID: trimmedString(),
		OriginatorConversationID: trimmedString(),
		ResultCode: z.number().int(),
		ResultDesc: trimmedString(),
		ResultType: z.number().int(),
		TransactionID: optionalTrimmedString(),
		ReferenceData: z
			.object({
				ReferenceItem: z
					.union([
						z.object({ Key: trimmedString(), Value: optionalTrimmedString() }),
						z.array(
							z.object({
								Key: trimmedString(),
								Value: optionalTrimmedString(),
							}),
						),
					])
					.optional(),
			})
			.optional(),
		ResultParameters: z
			.object({
				ResultParameter: z
					.union([
						z.object({ Key: trimmedString(), Value: optionalTrimmedString() }),
						z.array(
							z.object({
								Key: trimmedString(),
								Value: optionalTrimmedString(),
							}),
						),
					])
					.optional(),
			})
			.optional(),
	}),
}) satisfies z.ZodType<TransactionStatusResultBody>;

export const transactionStatusTimeoutSchema = z.record(
	z.string(),
	z.unknown(),
) satisfies z.ZodType<TransactionStatusTimeoutBody>;

const toParameterMap = (
	input:
		| Array<{ Key: string; Value?: string }>
		| { Key: string; Value?: string }
		| undefined,
) => {
	const items = !input ? [] : Array.isArray(input) ? input : [input];
	return Object.fromEntries(
		items.map((item) => [item.Key, item.Value]),
	) as Record<string, string | undefined>;
};

const parseDarajaTimestamp = (value: string): number => {
	const digits = value.trim();

	if (!/^\d{14}$/.test(digits)) {
		throw new Error(`Invalid Daraja timestamp: ${value}`);
	}

	const year = Number(digits.slice(0, 4));
	const month = Number(digits.slice(4, 6)) - 1;
	const day = Number(digits.slice(6, 8));
	const hours = Number(digits.slice(8, 10));
	const minutes = Number(digits.slice(10, 12));
	const seconds = Number(digits.slice(12, 14));

	return Math.floor(
		new Date(year, month, day, hours, minutes, seconds).getTime() / 1000,
	);
};

const normalizeC2BMsisdn = (
	msisdn: string,
): {
	normalized_msisdn?: string;
	msisdn_is_masked: boolean;
} => {
	try {
		return {
			normalized_msisdn: normalizePhoneNumber(msisdn),
			msisdn_is_masked: false,
		};
	} catch {
		return {
			normalized_msisdn: undefined,
			msisdn_is_masked: true,
		};
	}
};

export const parseStkCallbackBody = (body: unknown): ParsedSTKCallback => {
	const parsed = stkCallbackSchema.parse(body);
	const callback = parsed.Body.stkCallback;
	const success = callback.ResultCode === 0;

	const result: ParsedSTKCallback = {
		merchant_request_id: callback.MerchantRequestID,
		checkout_request_id: callback.CheckoutRequestID,
		result_code: callback.ResultCode,
		result_desc: callback.ResultDesc,
		success,
	};

	if (success && callback.CallbackMetadata) {
		for (const item of callback.CallbackMetadata.Item) {
			switch (item.Name) {
				case "Amount":
					// M-PESA reports whole shillings; store internally as minor units.
					result.amount = shillingsToMinorUnits(Number(item.Value));
					break;
				case "MpesaReceiptNumber":
					result.provider_receipt_number = String(item.Value);
					break;
				case "TransactionDate":
					result.transaction_date = String(item.Value);
					break;
				case "PhoneNumber":
					result.phone_number = String(item.Value);
					break;
			}
		}
	}

	return result;
};

export const parseC2BCallbackBody = (body: unknown): ParsedC2BCallback => {
	const parsed = c2bCallbackSchema.parse(body);
	const { normalized_msisdn, msisdn_is_masked } = normalizeC2BMsisdn(
		parsed.MSISDN,
	);

	return {
		transaction_type: parsed.TransactionType,
		transaction_id: parsed.TransID,
		transaction_time: parsed.TransTime,
		transaction_at: parseDarajaTimestamp(parsed.TransTime),
		// M-PESA reports whole shillings; store internally as minor units.
		transaction_amount: shillingsToMinorUnits(Number(parsed.TransAmount)),
		business_short_code: parsed.BusinessShortCode,
		bill_ref_number: parsed.BillRefNumber,
		invoice_number: parsed.InvoiceNumber,
		org_account_balance: parsed.OrgAccountBalance,
		third_party_transaction_id: parsed.ThirdPartyTransID,
		msisdn: parsed.MSISDN,
		normalized_msisdn,
		msisdn_is_masked,
		first_name: parsed.FirstName,
		middle_name: parsed.MiddleName,
		last_name: parsed.LastName,
	};
};

export const buildC2BValidationResponse = (input?: {
	accepted?: boolean;
	result_code?: C2BValidationResponseBody["ResultCode"];
	third_party_transaction_id?: string;
}): C2BValidationResponseBody => {
	const accepted =
		input?.accepted ?? (!input?.result_code || input.result_code === "0");
	return c2bValidationResponseSchema.parse({
		ResultCode: accepted ? "0" : (input?.result_code ?? "C2B00016"),
		ResultDesc: accepted ? "Accepted" : "Rejected",
		...(input?.third_party_transaction_id
			? { ThirdPartyTransID: input.third_party_transaction_id }
			: {}),
	});
};

export const parseTransactionStatusResultBody = (
	body: unknown,
): ParsedTransactionStatusResult => {
	const parsed = transactionStatusResultSchema.parse(body);
	const result = parsed.Result;
	const referenceData = toParameterMap(result.ReferenceData?.ReferenceItem);
	const resultParameters = toParameterMap(
		result.ResultParameters?.ResultParameter,
	);

	return {
		conversation_id: result.ConversationID,
		originator_conversation_id: result.OriginatorConversationID,
		result_code: result.ResultCode,
		result_desc: result.ResultDesc,
		result_type: result.ResultType,
		transaction_id: result.TransactionID,
		reference_data: referenceData,
		result_parameters: resultParameters,
		transaction_status: resultParameters.TransactionStatus,
		receipt_no: resultParameters.ReceiptNo,
		// Normalized to internal minor units at the boundary, like the STK/C2B
		// parsers, so comparing it with an internal amount has no 100x scale trap.
		amount:
			resultParameters.Amount === undefined
				? undefined
				: shillingsToMinorUnits(Number(resultParameters.Amount)),
	};
};

export const pullRegisterUrlsRequestSchema = z.object({
	short_code: z.union([z.string(), z.undefined()]).optional(),
	nominated_number: trimmedString(),
	callback_url: trimmedString(),
}) satisfies z.ZodType<PullRegisterUrlsRequest>;

export const pullTransactionsRequestSchema = z.object({
	short_code: z.union([z.string(), z.undefined()]).optional(),
	start_date: trimmedString(),
	end_date: trimmedString(),
	offset: z.number().int().min(0).optional(),
}) satisfies z.ZodType<PullTransactionsRequest>;

/** Daraja returns this ResponseCode when the window has no transactions. */
export const PULL_EMPTY_RESPONSE_CODE = "1001";

const coercedString = () =>
	z.union([z.string(), z.number()]).transform((value) => String(value).trim());

const pullTransactionRowSchema = z
	.object({
		transactionId: coercedString(),
		trxDate: coercedString().optional(),
		msisdn: coercedString().optional(),
		sender: coercedString().optional(),
		transactiontype: coercedString().optional(),
		billreference: coercedString().optional(),
		amount: coercedString().optional(),
		organizationname: coercedString().optional(),
	})
	.passthrough();

const pullTransactionsResponseSchema = z
	.object({
		ResponseRefID: coercedString().optional(),
		ResponseCode: coercedString(),
		ResponseMessage: coercedString().optional(),
		// Officially a DOUBLE-nested array: `Response: [ [ {...} ] ]`. On an empty
		// window it can also be the string "[[]]", so keep this permissive.
		Response: z.unknown().optional(),
	})
	.passthrough();

/**
 * Parse one Pull Transactions query page (daraja-manual §1.5). Handles the
 * official quirks: ResponseCode 1001 = empty-not-error, the double-nested
 * `Response` array, and whole-shilling amounts (normalized to minor units).
 * Rows that don't parse are dropped rather than failing the whole page, so a
 * single malformed row can never abort a recovery sweep.
 */
export const parsePullTransactionsResponse = (
	body: unknown,
): ParsedPullTransactions => {
	const parsed = pullTransactionsResponseSchema.parse(body);
	const code = parsed.ResponseCode;

	if (code === PULL_EMPTY_RESPONSE_CODE) {
		return {
			response_code: code,
			empty: true,
			total_returned: 0,
			transactions: [],
		};
	}

	// Flatten the double-nested array; tolerate a single level or a bare object.
	const rawRows: unknown[] = [];
	const response = parsed.Response;
	if (Array.isArray(response)) {
		for (const inner of response) {
			if (Array.isArray(inner)) {
				rawRows.push(...inner);
			} else if (inner && typeof inner === "object") {
				rawRows.push(inner);
			}
		}
	}

	const transactions = rawRows
		.map((row) => pullTransactionRowSchema.safeParse(row))
		.flatMap((result) => (result.success ? [result.data] : []))
		.flatMap((row) => {
			const shillings = row.amount ? Number(row.amount) : 0;
			if (!Number.isFinite(shillings)) {
				// A non-numeric amount can never match an invoice; drop the row rather
				// than emit NaN that would silently classify as unmatched forever.
				return [];
			}
			const parsedAt = row.trxDate ? Date.parse(row.trxDate) : Number.NaN;
			return [
				{
					transaction_id: row.transactionId,
					trx_date: row.trxDate ?? "",
					transaction_at: Number.isNaN(parsedAt) ? null : parsedAt,
					msisdn: row.msisdn ?? "",
					transaction_type: row.transactiontype ?? "",
					bill_ref_number: row.billreference ?? "",
					amount: shillingsToMinorUnits(shillings),
				},
			];
		});

	return {
		response_code: code,
		empty: transactions.length === 0,
		// Raw rows the provider returned (before dropping malformed ones) — pagination
		// must key off this, not the surviving `transactions` length.
		total_returned: rawRows.length,
		transactions,
	};
};
