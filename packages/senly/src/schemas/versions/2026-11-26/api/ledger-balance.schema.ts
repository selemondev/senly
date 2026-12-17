import * as z from "zod";

import { PUBLISHED_LEDGER_ACCOUNTS } from "./ledger-account-names";
import { publishedCurrencySchema } from "./published-currency";

const TimestampSchema = z.coerce.number().int().nonnegative();

export const ledgerBalanceRequestSchema = z
	.object({
		created_gte: TimestampSchema.optional().describe(
			"Only entries created at or after this unix time. Defaults to the first entry.",
		),
		created_lt: TimestampSchema.optional().describe(
			"Only entries created before this unix time. Defaults to now.",
		),
		currency: publishedCurrencySchema
			.optional()
			.describe("Filter balances to a single currency."),
	})
	.refine(
		(data) =>
			data.created_gte === undefined ||
			data.created_lt === undefined ||
			data.created_gte < data.created_lt,
		{
			message:
				"created_gte must be earlier than created_lt. Send a created_gte before created_lt.",
			path: ["created_gte"],
		},
	);

export const ledgerAccountBalanceSchema = z.object({
	account: z.enum(PUBLISHED_LEDGER_ACCOUNTS),
	currency: publishedCurrencySchema,
	debit: z.number().int().nonnegative(),
	credit: z.number().int().nonnegative(),
	net: z.number().int(),
});

export const ledgerBalanceReportResponseSchema = z.object({
	object: z.literal("ledger_balance_report"),
	created_gte: z.number().int().nullable(),
	created_lt: z.number().int().nullable(),
	data: z.array(ledgerAccountBalanceSchema),
});

export type LedgerBalanceRequest = z.infer<typeof ledgerBalanceRequestSchema>;
export type LedgerAccountBalance = z.infer<typeof ledgerAccountBalanceSchema>;
export type LedgerBalanceReportResponse = z.infer<
	typeof ledgerBalanceReportResponseSchema
>;
