import * as z from "zod";

export const PUBLISHED_PROVIDER = "DARAJA";

export const publishedProviderSchema = z.enum([PUBLISHED_PROVIDER]);

export const publishedCallbackKindSchema = z.enum([
	"stk",
	"transaction_status",
	"transaction_status_timeout",
	"reversal",
	"b2c_result",
	"account_balance_result",
	"c2b_validation",
	"c2b_confirmation",
	"pull",
	"unknown",
]);
