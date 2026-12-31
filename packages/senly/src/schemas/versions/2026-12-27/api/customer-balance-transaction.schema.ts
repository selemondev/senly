import * as z from "zod";

import * as previous from "../../2026-11-26/api/customer-balance-transaction.schema";
import { publishedCurrencySchema } from "./published-currency";

export const customerBalanceTransactionResponseSchema =
	previous.customerBalanceTransactionResponseSchema.extend({
		currency: publishedCurrencySchema,
	});

export const customerBalanceTransactionListResponseSchema =
	previous.customerBalanceTransactionListResponseSchema.extend({
		data: z.array(customerBalanceTransactionResponseSchema),
	});

export const customerBalanceTransactionCreateRequestSchema =
	previous.customerBalanceTransactionCreateRequestSchema.extend({
		currency: publishedCurrencySchema.describe(
			"Three-letter ISO currency code",
		),
	});

export type CustomerBalanceTransactionResponse = z.infer<
	typeof customerBalanceTransactionResponseSchema
>;

export type CustomerBalanceTransactionListResponse = z.infer<
	typeof customerBalanceTransactionListResponseSchema
>;

export type CustomerBalanceTransactionCreateRequest = z.infer<
	typeof customerBalanceTransactionCreateRequestSchema
>;
