import type { Currency } from "@senly/shared";
import type { JSONType as JsonValue } from "zod";

import type { createDarajaClient } from "./client";
import type { DarajaApp } from "./protocol";

export type TokenData = {
	access_token: string;
	expiresAt: number;
	refreshAt?: number;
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
					Value?: string | number;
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
	amount?: number;
	provider_receipt_number?: string;
	transaction_date?: string;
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
		ResultCode: number | string;
		ResultDesc: string;
		ResultType: number | string;
		TransactionID?: string;
		ReferenceData?: {
			ReferenceItem?:
				| { Key: string; Value?: string | number }
				| Array<{ Key: string; Value?: string | number }>;
		};
		ResultParameters?: {
			ResultParameter?:
				| Array<{ Key: string; Value?: string | number }>
				| { Key: string; Value?: string | number };
		};
	};
}

export interface ParsedTransactionStatusResult {
	conversation_id: string;
	originator_conversation_id: string;
	result_code: number | string;
	result_desc: string;
	result_type: number;
	transaction_id?: string;
	reference_data: Record<string, string | undefined>;
	result_parameters: Record<string, string | undefined>;
	transaction_status?: string;
	receipt_no?: string;
	amount?: number;
}

export interface TransactionStatusTimeoutBody {
	[key: string]: JsonValue | undefined;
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

export interface PullRegisterUrlsRequest {
	short_code?: string;
	nominated_number: string;
	callback_url: string;
}

export interface PullRegisterUrlsResponse {
	ResponseStatus?: string;
	[key: string]: JsonValue | undefined;
}

export interface PullTransactionsRequest {
	short_code?: string;
	start_date: string;
	end_date: string;
	offset?: number;
}

export interface PullTransactionsResponse {
	[key: string]: JsonValue | undefined;
}

export interface ParsedPullTransaction {
	transaction_id: string;
	trx_date: string;
	transaction_at: number | null;
	msisdn: string;
	transaction_type: string;
	bill_ref_number: string;
	amount: number;
}

export interface ParsedPullTransactions {
	response_code: string;
	empty: boolean;
	total_returned: number;
	transactions: ParsedPullTransaction[];
}

export type B2CCommandId =
	| "SalaryPayment"
	| "BusinessPayment"
	| "PromotionPayment";

export interface B2CPaymentRequest {
	originator_conversation_id: string;
	phone_number: string;
	amount: number;
	command_id: B2CCommandId;
	remarks: string;
	occasion?: string;
	result_url?: string;
	timeout_url?: string;
}

export interface B2CPaymentResponse {
	OriginatorConversationID: string;
	ConversationID: string;
	ResponseCode: string;
	ResponseDescription: string;
}

export interface ParsedB2CResult {
	conversation_id: string;
	originator_conversation_id: string;
	result_code: number | string;
	result_desc: string;
	result_type: number;
	success: boolean;
	transaction_id?: string;
	transaction_receipt?: string;
	amount?: number;
	recipient_is_registered_customer?: boolean;
	receiver_party_public_name?: string;
	completed_at?: number;
	charges_paid_account_funds?: number;
	utility_account_funds?: number;
	working_account_funds?: number;
	result_parameters: Record<string, string | undefined>;
}

export interface AccountBalanceRequest {
	app?: DarajaApp;
	remarks?: string;
	result_url?: string;
	timeout_url?: string;
}

export interface AccountBalanceResponse {
	OriginatorConversationID: string;
	ConversationID: string;
	ResponseCode: string;
	ResponseDescription: string;
}

export interface AccountBalanceAccount {
	name: string;
	currency: Currency;
	current: number;
	available: number;
	reserved: number;
	uncleared: number;
}

export interface ParsedAccountBalanceResult {
	conversation_id: string;
	originator_conversation_id: string;
	result_code: number | string;
	result_desc: string;
	result_type: number;
	success: boolean;
	transaction_id?: string;
	accounts: AccountBalanceAccount[];
	completed_at?: number;
	result_parameters: Record<string, string | undefined>;
}

export type DarajaClient = ReturnType<typeof createDarajaClient>;
