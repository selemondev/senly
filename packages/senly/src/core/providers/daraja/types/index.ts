/**
 * Refactor notes:
 * - Switched the Daraja client dependency to a type-only import.
 */
import type { createDarajaClient } from "../client";

export type TokenData = {
	access_token: string;
	expiresAt: number;
};

export type TokenConfig = {
	ttl: number;
	refreshThreshold: number;
	maxRetries: number;
	retryDelay: number;
	timeout: number;
};

export interface STKPushRequest {
	phone_number: string;
	amount: number;
	account_reference: string;
	transaction_desc?: string;
	callback_url?: string;
	/** Per-transaction callback token appended to the CallBackURL (opt-in). */
	callback_token?: string;
}

export interface STKPushResponse {
	MerchantRequestID: string;
	CheckoutRequestID: string;
	ResponseCode: string;
	ResponseDescription: string;
	CustomerMessage: string;
}

export interface STKQueryRequest {
	checkout_request_id: string;
}

export interface STKQueryResponse {
	ResponseCode: string;
	ResponseDescription: string;
	MerchantRequestID: string;
	CheckoutRequestID: string;
	ResultCode: string;
	ResultDesc: string;
}

export interface C2BRegisterUrlsRequest {
	short_code?: string;
	response_type: "Completed" | "Cancelled";
	confirmation_url?: string;
	validation_url?: string;
}

export interface C2BRegisterUrlsResponse {
	OriginatorCoversationID: string;
	ResponseCode: string;
	ResponseDescription: string;
}

export interface C2BSimulateRequest {
	short_code?: string | number;
	command_id: "CustomerBuyGoodsOnline" | "CustomerPayBillOnline";
	amount: number;
	msisdn: string;
	bill_ref_number?: string | null;
}

export interface C2BSimulateResponse {
	OriginatorCoversationID: string;
	ResponseCode: string;
	ResponseDescription: string;
}

export interface STKCallbackBody {
	Body: {
		stkCallback: {
			MerchantRequestID: string;
			CheckoutRequestID: string;
			ResultCode: number;
			ResultDesc: string;
			CallbackMetadata?: {
				Item: Array<{
					Name: string;
					Value: string | number;
				}>;
			};
		};
	};
}

export interface ParsedSTKCallback {
	merchant_request_id: string;
	checkout_request_id: string;
	result_code: number;
	result_desc: string;
	success: boolean;
	/** Only present on success */
	amount?: number;
	/** Only present on success */
	provider_receipt_number?: string;
	/** Only present on success */
	transaction_date?: string;
	/** Only present on success */
	phone_number?: string;
}

export interface C2BCallbackBody {
	TransactionType: string;
	TransID: string;
	TransTime: string;
	TransAmount: string;
	BusinessShortCode: string;
	BillRefNumber: string;
	InvoiceNumber?: string;
	OrgAccountBalance?: string;
	ThirdPartyTransID?: string;
	MSISDN: string;
	FirstName?: string;
	MiddleName?: string;
	LastName?: string;
}

export interface ParsedC2BCallback {
	transaction_type: string;
	transaction_id: string;
	transaction_time: string;
	transaction_at: number;
	transaction_amount: number;
	business_short_code: string;
	bill_ref_number: string;
	invoice_number?: string;
	org_account_balance?: string;
	third_party_transaction_id?: string;
	msisdn: string;
	normalized_msisdn?: string;
	msisdn_is_masked: boolean;
	first_name?: string;
	middle_name?: string;
	last_name?: string;
}

export interface C2BValidationResponseBody {
	ResultCode:
		| "0"
		| "C2B00011"
		| "C2B00012"
		| "C2B00013"
		| "C2B00014"
		| "C2B00015"
		| "C2B00016";
	ResultDesc: "Accepted" | "Rejected";
	ThirdPartyTransID?: string;
}

export interface TransactionStatusQueryRequest {
	initiator?: string;
	security_credential?: string;
	transaction_id?: string;
	original_conversation_id?: string;
	party_a?: string;
	identifier_type?: "1" | "2" | "3" | "4";
	result_url?: string;
	timeout_url?: string;
	remarks?: string;
	occasion?: string;
}

export interface TransactionStatusQueryResponse {
	OriginatorConversationID: string;
	ConversationID: string;
	ResponseCode: string;
	ResponseDescription: string;
}

export interface TransactionStatusResultBody {
	Result: {
		ConversationID: string;
		OriginatorConversationID: string;
		ResultCode: number;
		ResultDesc: string;
		ResultType: number;
		TransactionID?: string;
		ReferenceData?: {
			ReferenceItem?:
				| { Key: string; Value?: string }
				| Array<{ Key: string; Value?: string }>;
		};
		ResultParameters?: {
			ResultParameter?:
				| Array<{ Key: string; Value?: string }>
				| { Key: string; Value?: string };
		};
	};
}

export interface ParsedTransactionStatusResult {
	conversation_id: string;
	originator_conversation_id: string;
	result_code: number;
	result_desc: string;
	result_type: number;
	transaction_id?: string;
	reference_data: Record<string, string | undefined>;
	result_parameters: Record<string, string | undefined>;
	transaction_status?: string;
	receipt_no?: string;
	/** Internal minor units (normalized from the provider's whole shillings). */
	amount?: number;
}

export interface TransactionStatusTimeoutBody {
	[key: string]: unknown;
}

export interface ReversalRequest {
	transaction_id: string;
	amount: number;
	receiver_party?: string;
	remarks?: string;
	occasion?: string;
	result_url?: string;
	timeout_url?: string;
}

export interface ReversalResponse {
	OriginatorConversationID: string;
	ConversationID: string;
	ResponseCode: string;
	ResponseDescription: string;
}

// ─── Pull Transactions (inbound-C2B recovery for discarded callbacks) ───

export interface PullRegisterUrlsRequest {
	short_code?: string;
	/** Safaricom MSISDN on the shortcode KYC (Org portal). */
	nominated_number: string;
	callback_url: string;
}

export interface PullRegisterUrlsResponse {
	ResponseStatus?: string;
	[key: string]: unknown;
}

export interface PullTransactionsRequest {
	short_code?: string;
	/** "YYYY-MM-DD HH:mm:ss" — window capped at 48h of history by Daraja. */
	start_date: string;
	end_date: string;
	/** Offset pagination (row to start from), not a page number. */
	offset?: number;
}

export interface PullTransactionsResponse {
	[key: string]: unknown;
}

/** One pulled C2B transaction, normalized (amount in internal minor units). */
export interface ParsedPullTransaction {
	transaction_id: string;
	trx_date: string;
	/** Parsed epoch ms of `trx_date`, or null if unparseable. */
	transaction_at: number | null;
	msisdn: string;
	transaction_type: string;
	bill_ref_number: string;
	/** Internal minor units (normalized from the provider's whole shillings). */
	amount: number;
}

export interface ParsedPullTransactions {
	response_code: string;
	/** ResponseCode 1001 (or a zero-row page) — empty, NOT an error. */
	empty: boolean;
	/**
	 * Count of rows the provider actually returned on this page, BEFORE malformed
	 * rows are dropped from `transactions`. Pagination must page on this raw count
	 * (short-page detection and offset advance) — using the surviving-row count
	 * would end the sweep early and drift the offset whenever any row fails to parse.
	 */
	total_returned: number;
	transactions: ParsedPullTransaction[];
}

export type DarajaClient = ReturnType<typeof createDarajaClient>;
