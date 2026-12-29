import { redactLogValue } from "@senly/logger";
import {
	NAME_KEYS,
	normalizeRedactionKey,
	PHONE_KEYS,
	REDACTED,
	SECRET_KEYS,
} from "@senly/logger/redaction-keys";
import { type Currency, currencyExponent, isCurrency } from "@senly/shared";
import * as z from "zod";

import { RECEIPT_NUMBER_PATTERN } from "./protocol/callbacks";
import type {
	AccountBalanceAccount,
	AccountBalanceRequest,
	B2CPaymentRequest,
	C2BCallbackBody,
	C2BRegisterUrlsRequest,
	C2BRegisterUrlsResponse,
	C2BSimulateRequest,
	C2BSimulateResponse,
	C2BValidationResponseBody,
	ParsedAccountBalanceResult,
	ParsedB2CResult,
	ParsedC2BCallback,
	ParsedPullTransactions,
	ParsedSTKCallback,
	ParsedTransactionStatusResult,
	PullRegisterUrlsRequest,
	PullRegisterUrlsResponse,
	PullTransactionsRequest,
	ReversalRequest,
	ReversalResponse,
	STKCallbackBody,
	STKPushRequest,
	STKPushResponse,
	STKQueryRequest,
	STKQueryResponse,
	TransactionStatusQueryRequest,
	TransactionStatusQueryResponse,
	TransactionStatusResultBody,
	TransactionStatusTimeoutBody,
} from "./protocol/messages";
import { isWholeShillingAmount } from "./protocol/money";
import { normalizePhoneNumber } from "./protocol/phone";
import { APPLICATIONS } from "./protocol/settings";
import {
	parseDateTime,
	parseDottedDateTime,
	parseTimestampSeconds,
} from "./protocol/time";

export type { PaymentClient as DarajaClient } from "./http/client";
export type * from "./protocol/messages";
export { RECEIPT_NUMBER_PATTERN as DARAJA_RECEIPT_NUMBER_PATTERN };

const jsonValueSchema = z.json();

const trimmedString = () => z.string().transform((value) => value.trim());
const optionalTrimmedString = () =>
	z
		.union([z.string(), z.null(), z.undefined()])
		.transform((value) => {
			if (value === null || value === undefined) {
				return undefined;
			}
			const normalized = value.trim();
			return normalized === "" ? undefined : normalized;
		})
		.optional();

const optionalParameterValue = () =>
	z
		.union([z.number().transform(String), z.string(), z.null(), z.undefined()])
		.pipe(optionalTrimmedString())
		.optional();

const SIGNED_AMOUNT_PATTERN = /^-?\d+(\.\d+)?$/;

const signedMinorUnits = (
	value: string | undefined,
	currency: Currency = "KES",
): number | undefined => {
	const text = value?.trim();
	if (text === undefined || !SIGNED_AMOUNT_PATTERN.test(text)) return undefined;
	const fractionDigits = currencyExponent(currency);
	const [whole, fraction = ""] = text.split(".");
	if (/[^0]/.test(fraction.slice(fractionDigits))) return undefined;
	const minorUnits = Number(
		whole + fraction.slice(0, fractionDigits).padEnd(fractionDigits, "0"),
	);
	return Number.isSafeInteger(minorUnits) ? minorUnits : undefined;
};

const AMOUNT_PATTERN = /^\d+(\.\d{1,2})?$/;

export const parseAmountMinorUnits = (
	value: string | number | undefined,
): number | undefined => {
	if (value === undefined) return undefined;
	const text = String(value).trim();
	if (!AMOUNT_PATTERN.test(text)) return undefined;
	const minorUnits = signedMinorUnits(text);
	return minorUnits !== undefined && minorUnits > 0 ? minorUnits : undefined;
};

export const stkPushRequestSchema = z.object({
	phone_number: trimmedString(),
	amount: z.number().min(0),
	account_reference: trimmedString(),
	transaction_desc: optionalTrimmedString(),
	callback_token: optionalTrimmedString(),
}) satisfies z.ZodType<STKPushRequest>;

export const stkQueryRequestSchema = z.object({
	checkout_request_id: trimmedString(),
}) satisfies z.ZodType<STKQueryRequest>;

const STK_CALLBACK_REQUIRED_ITEMS: ReadonlySet<string> = new Set([
	"Amount",
	"MpesaReceiptNumber",
]);

export const stkCallbackSchema = z.object({
	Body: z.object({
		stkCallback: z
			.object({
				MerchantRequestID: trimmedString(),
				CheckoutRequestID: trimmedString(),
				ResultCode: z.number().int(),
				ResultDesc: trimmedString(),
				CallbackMetadata: z
					.object({
						Item: z.array(
							z.object({
								Name: trimmedString(),
								Value: z
									.union([z.string(), z.number(), z.null()])
									.transform((value) => value ?? undefined)
									.optional(),
							}),
						),
					})
					.optional(),
			})
			.superRefine((callback, ctx) => {
				if (callback.ResultCode !== 0) return;
				for (const [index, item] of (
					callback.CallbackMetadata?.Item ?? []
				).entries()) {
					const missing =
						item.Value === undefined &&
						STK_CALLBACK_REQUIRED_ITEMS.has(item.Name);
					const malformedReceipt =
						item.Name === "MpesaReceiptNumber" &&
						item.Value !== undefined &&
						!RECEIPT_NUMBER_PATTERN.test(String(item.Value));
					if (missing || malformedReceipt) {
						ctx.addIssue({
							code: "custom",
							path: ["CallbackMetadata", "Item", index, "Value"],
						});
					}
				}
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
	Currency: z.literal("KES").optional(),
	currency: z.literal("KES").optional(),
	TransactionType: trimmedString(),
	TransID: trimmedString(),
	TransTime: trimmedString(),
	TransAmount: trimmedString().refine(
		(value) => parseAmountMinorUnits(value) !== undefined,
		"TransAmount must be a positive number of shillings with at most two decimals",
	),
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
	amount: z
		.number()
		.positive()
		.refine(isWholeShillingAmount, "Reversal amount must be whole shillings"),
	receiver_party: optionalTrimmedString(),
	remarks: optionalTrimmedString(),
	occasion: optionalTrimmedString(),
	result_url: optionalTrimmedString(),
	timeout_url: optionalTrimmedString(),
}) satisfies z.ZodType<ReversalRequest>;

export const B2C_COMMAND_IDS = [
	"SalaryPayment",
	"BusinessPayment",
	"PromotionPayment",
] as const;

export const b2cPaymentRequestSchema = z.object({
	originator_conversation_id: z.string().trim().min(1).max(100),
	phone_number: trimmedString(),
	amount: z
		.number()
		.positive()
		.refine(isWholeShillingAmount, "B2C amount must be whole shillings"),
	command_id: z.enum(B2C_COMMAND_IDS),
	remarks: z.string().trim().min(2).max(100),
	occasion: optionalTrimmedString(),
	result_url: optionalTrimmedString(),
	timeout_url: optionalTrimmedString(),
}) satisfies z.ZodType<B2CPaymentRequest>;

export const accountBalanceRequestSchema = z.object({
	app: z.enum(APPLICATIONS).optional(),
	remarks: z.string().trim().min(2).max(100).optional(),
	result_url: optionalTrimmedString(),
	timeout_url: optionalTrimmedString(),
}) satisfies z.ZodType<AccountBalanceRequest>;

const resultTypeSchema = z.union([
	z.number().int(),
	z
		.string()
		.trim()
		.regex(/^\d+$/)
		.transform((value) => Number(value)),
]);

export const transactionStatusResultSchema = z.object({
	Result: z.object({
		ConversationID: trimmedString(),
		OriginatorConversationID: trimmedString(),
		ResultCode: z.union([z.number().int(), trimmedString()]),
		ResultDesc: trimmedString(),
		ResultType: resultTypeSchema,
		TransactionID: optionalTrimmedString(),
		ReferenceData: z
			.object({
				ReferenceItem: z
					.union([
						z.object({ Key: trimmedString(), Value: optionalParameterValue() }),
						z.array(
							z.object({
								Key: trimmedString(),
								Value: optionalParameterValue(),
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
						z.object({ Key: trimmedString(), Value: optionalParameterValue() }),
						z.array(
							z.object({
								Key: trimmedString(),
								Value: optionalParameterValue(),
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
	jsonValueSchema,
) satisfies z.ZodType<TransactionStatusTimeoutBody>;

const toParameterMap = (
	input:
		| Array<{ Key: string; Value?: string }>
		| { Key: string; Value?: string }
		| undefined,
) => {
	const items = !input ? [] : Array.isArray(input) ? input : [input];
	const parametersByKey: Record<string, string | undefined> =
		Object.create(null);
	for (const item of items) {
		parametersByKey[item.Key] = item.Value;
	}
	return parametersByKey;
};

interface NormalizedC2BMsisdn {
	normalized_msisdn?: string;
	msisdn_is_masked: boolean;
}

const normalizeC2BMsisdn = (msisdn: string): NormalizedC2BMsisdn => {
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
			if (item.Value === undefined) continue;
			switch (item.Name) {
				case "Amount":
					result.amount = parseAmountMinorUnits(item.Value);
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
	const amount = parseAmountMinorUnits(parsed.TransAmount);
	if (amount === undefined) throw new TypeError("Invalid paybill amount.");
	const { normalized_msisdn, msisdn_is_masked } = normalizeC2BMsisdn(
		parsed.MSISDN,
	);

	return {
		transaction_type: parsed.TransactionType,
		transaction_id: parsed.TransID,
		transaction_time: parsed.TransTime,
		transaction_at: parseTimestampSeconds(parsed.TransTime),
		transaction_amount: amount,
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
	const validationResponse: C2BValidationResponseBody = {
		ResultCode: accepted ? "0" : (input?.result_code ?? "C2B00016"),
		ResultDesc: accepted ? "Accepted" : "Rejected",
	};
	if (input?.third_party_transaction_id) {
		validationResponse.ThirdPartyTransID = input.third_party_transaction_id;
	}
	return c2bValidationResponseSchema.parse(validationResponse);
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
	const parsedResultCode = z.string().safeParse(result.ResultCode);

	return {
		conversation_id: result.ConversationID,
		originator_conversation_id: result.OriginatorConversationID,
		result_code:
			parsedResultCode.success &&
			/^(?:0|-?[1-9]\d*)$/.test(parsedResultCode.data) &&
			Number.isSafeInteger(Number(parsedResultCode.data))
				? Number(parsedResultCode.data)
				: result.ResultCode,
		result_desc: result.ResultDesc,
		result_type: result.ResultType,
		transaction_id: result.TransactionID,
		reference_data: referenceData,
		result_parameters: resultParameters,
		transaction_status: resultParameters.TransactionStatus,
		receipt_no: resultParameters.ReceiptNo,
		amount: parseAmountMinorUnits(resultParameters.Amount),
	};
};

const isSuccessfulResultCode = (resultCode: number | string): boolean =>
	resultCode === 0 || resultCode === "0";

// STRUCTURAL: parses an unvalidated Daraja B2C callback body via parseTransactionStatusResultBody.
export const parseB2CResult = (body: unknown): ParsedB2CResult =>
	b2cFromStatus(parseTransactionStatusResultBody(body));

export function b2cFromStatus(
	status: ParsedTransactionStatusResult,
): ParsedB2CResult {
	const parameters = status.result_parameters;
	const registered =
		parameters.B2CRecipientIsRegisteredCustomer?.trim().toUpperCase();
	const completedAt = parameters.TransactionCompletedDateTime
		? parseDottedDateTime(parameters.TransactionCompletedDateTime)
		: null;

	return {
		conversation_id: status.conversation_id,
		originator_conversation_id: status.originator_conversation_id,
		result_code: status.result_code,
		result_desc: status.result_desc,
		result_type: status.result_type,
		success: isSuccessfulResultCode(status.result_code),
		transaction_id: status.transaction_id,
		transaction_receipt: parameters.TransactionReceipt ?? status.transaction_id,
		amount: parseAmountMinorUnits(parameters.TransactionAmount),
		recipient_is_registered_customer:
			registered === "Y" ? true : registered === "N" ? false : undefined,
		receiver_party_public_name: parameters.ReceiverPartyPublicName,
		completed_at: completedAt ?? undefined,
		charges_paid_account_funds: signedMinorUnits(
			parameters.B2CChargesPaidAccountAvailableFunds,
		),
		utility_account_funds: signedMinorUnits(
			parameters.B2CUtilityAccountAvailableFunds,
		),
		working_account_funds: signedMinorUnits(
			parameters.B2CWorkingAccountAvailableFunds,
		),
		result_parameters: parameters,
	};
}

const ACCOUNT_BALANCE_FIELD_COUNT = 6;

const parseAccountBalanceAccount = (
	segment: string,
): AccountBalanceAccount | undefined => {
	const fields = segment.split("|").map((field) => field.trim());
	if (fields.length !== ACCOUNT_BALANCE_FIELD_COUNT) return undefined;
	const [name, currency, current, available, reserved, uncleared] = fields;
	if (!currency || !isCurrency(currency)) return undefined;
	const currentUnits = signedMinorUnits(current, currency);
	const availableUnits = signedMinorUnits(available, currency);
	const reservedUnits = signedMinorUnits(reserved, currency);
	const unclearedUnits = signedMinorUnits(uncleared, currency);
	if (
		!name ||
		currentUnits === undefined ||
		availableUnits === undefined ||
		reservedUnits === undefined ||
		unclearedUnits === undefined
	) {
		return undefined;
	}
	return {
		name,
		currency,
		current: currentUnits,
		available: availableUnits,
		reserved: reservedUnits,
		uncleared: unclearedUnits,
	};
};

// STRUCTURAL: parses an unvalidated Daraja Account Balance callback body via parseTransactionStatusResultBody.
export const parseAccountBalanceResult = (
	body: unknown,
): ParsedAccountBalanceResult => {
	const status = parseTransactionStatusResultBody(body);
	const parameters = status.result_parameters;
	const completedAt = parameters.BOCompletedTime
		? parseDateTime(parameters.BOCompletedTime)
		: null;

	return {
		conversation_id: status.conversation_id,
		originator_conversation_id: status.originator_conversation_id,
		result_code: status.result_code,
		result_desc: status.result_desc,
		result_type: status.result_type,
		success: isSuccessfulResultCode(status.result_code),
		transaction_id: status.transaction_id,
		accounts: (parameters.AccountBalance ?? "")
			.split("&")
			.map(parseAccountBalanceAccount)
			.filter((account) => account !== undefined),
		completed_at: completedAt ?? undefined,
		result_parameters: parameters,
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

export const pullTransactionsResponseSchema = z
	.object({
		ResponseRefID: coercedString().optional(),
		ResponseCode: coercedString(),
		ResponseMessage: coercedString().optional(),
		Response: jsonValueSchema.optional(),
	})
	.catchall(jsonValueSchema);

const responseCode = () => coercedString().pipe(z.string().min(1));
const responseText = () => z.string().default("");
const responseId = () => z.string().trim().default("");

const requireWhenAccepted =
	<K extends string>(...keys: K[]) =>
	(
		value: { ResponseCode: string } & Record<K, string>,
		ctx: z.RefinementCtx,
	) => {
		if (value.ResponseCode !== "0") return;
		for (const key of keys) {
			if (!value[key]) {
				ctx.addIssue({
					code: "custom",
					path: [key],
					message: `${key} is required when ResponseCode is "0"`,
				});
			}
		}
	};

export const stkPushResponseSchema = z
	.object({
		ResponseCode: responseCode(),
		ResponseDescription: responseText(),
		CustomerMessage: responseText(),
		MerchantRequestID: responseId(),
		CheckoutRequestID: responseId(),
	})
	.passthrough()
	.superRefine(
		requireWhenAccepted("MerchantRequestID", "CheckoutRequestID"),
	) satisfies z.ZodType<STKPushResponse>;

export const stkQueryResponseSchema = z
	.object({
		ResponseCode: responseCode(),
		ResponseDescription: responseText(),
		MerchantRequestID: responseId(),
		CheckoutRequestID: responseId(),
		ResultCode: coercedString().default(""),
		ResultDesc: responseText(),
	})
	.passthrough()
	.superRefine(
		requireWhenAccepted("ResultCode"),
	) satisfies z.ZodType<STKQueryResponse>;

export const conversationAckResponseSchema = z
	.object({
		ResponseCode: responseCode(),
		ResponseDescription: responseText(),
		OriginatorConversationID: responseId(),
		ConversationID: responseId(),
	})
	.passthrough()
	.superRefine(
		requireWhenAccepted("OriginatorConversationID", "ConversationID"),
	) satisfies z.ZodType<TransactionStatusQueryResponse & ReversalResponse>;

export const c2bAckResponseSchema = z
	.object({
		OriginatorCoversationID: responseId(),
		ResponseCode: responseCode(),
		ResponseDescription: responseText(),
	})
	.passthrough() satisfies z.ZodType<
	C2BRegisterUrlsResponse & C2BSimulateResponse
>;

export const pullRegisterUrlsResponseSchema = z
	.object({ ResponseStatus: coercedString().optional() })
	.catchall(jsonValueSchema) satisfies z.ZodType<PullRegisterUrlsResponse>;

/** Drops unparseable rows instead of failing the page, so one bad row cannot abort a recovery sweep. */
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

	const rawRows: unknown[] = [];
	const response = parsed.Response;
	if (Array.isArray(response)) {
		for (const inner of response) {
			if (Array.isArray(inner)) {
				for (const row of inner) rawRows.push(row);
			} else if (inner instanceof Object) {
				rawRows.push(inner);
			}
		}
	}

	const transactions = rawRows
		.map((row) => pullTransactionRowSchema.safeParse(row))
		.flatMap((result) => (result.success ? [result.data] : []))
		.flatMap((row) => {
			const amount = parseAmountMinorUnits(row.amount);
			if (amount === undefined) {
				return [];
			}
			const parsedAt = row.trxDate ? parseDateTime(row.trxDate) : null;
			return [
				{
					transaction_id: row.transactionId,
					trx_date: row.trxDate ?? "",
					transaction_at: parsedAt,
					msisdn: row.msisdn ?? "",
					transaction_type: row.transactiontype ?? "",
					bill_ref_number: row.billreference ?? "",
					amount,
				},
			];
		});

	return {
		response_code: code,
		empty: transactions.length === 0,
		total_returned: rawRows.length,
		transactions,
	};
};

export type CallbackJson =
	| string
	| number
	| boolean
	| null
	| readonly CallbackJson[]
	| CallbackJsonObject;

export interface CallbackJsonObject {
	readonly [key: string]: CallbackJson;
}

const STORED_BODY_REDACTION = {
	keys: [...SECRET_KEYS, ...NAME_KEYS],
	redactValuePatterns: false,
	redactPhoneNumbers: false,
	includeRawPayloads: true,
};

const PHONE_PATTERN = /^\+?\d{9,15}$/;

const isJsonObject = (value: CallbackJson): value is CallbackJsonObject =>
	value instanceof Object && !Array.isArray(value);

const maskPhone = (value: CallbackJson): CallbackJson => {
	if (value === null || value === "") return value;
	const text = String(value).trim();
	return PHONE_PATTERN.test(text) ? `****${text.slice(-3)}` : REDACTED;
};

const redactLabelledValue = (
	label: CallbackJson | undefined,
	value: CallbackJson,
): CallbackJson | undefined => {
	if (label === undefined || label === null || label instanceof Object) {
		return undefined;
	}
	const key = normalizeRedactionKey(String(label));
	if (PHONE_KEYS.has(key)) return maskPhone(value);
	if (NAME_KEYS.has(key)) return REDACTED;
	return undefined;
};

const maskSensitiveFields = (
	value: CallbackJson,
	depth: number,
): CallbackJson => {
	if (depth > 32) return REDACTED;
	if (Array.isArray(value)) {
		return value.map((item: CallbackJson) =>
			maskSensitiveFields(item, depth + 1),
		);
	}
	if (!isJsonObject(value)) return value;

	const masked: Record<string, CallbackJson> = {};
	for (const [key, entry] of Object.entries(value)) {
		const normalized = normalizeRedactionKey(key);
		masked[key] = PHONE_KEYS.has(normalized)
			? maskPhone(entry)
			: NAME_KEYS.has(normalized)
				? REDACTED
				: maskSensitiveFields(entry, depth + 1);
	}
	const labelledValue = value.Value;
	if (labelledValue !== undefined) {
		const labelled = redactLabelledValue(
			value.Name ?? value.Key,
			labelledValue,
		);
		if (labelled !== undefined) masked.Value = labelled;
	}
	return masked;
};

// STRUCTURAL: the stored body is whatever Safaricom posted, redacted in place.
export const redactCallbackBody = (body: unknown): unknown =>
	redactLogValue(
		// SAFETY: every callback body reaches here from JSON.parse, so each value is JSON.
		maskSensitiveFields(body as CallbackJson, 0),
		STORED_BODY_REDACTION,
	);
