import * as z from "zod";

import * as previous from "../../2026-11-26/api/ledger-balance.schema";
import { publishedCurrencySchema } from "./published-currency";

export const ledgerBalanceRequestSchema = z
	.object({
		...previous.ledgerBalanceRequestSchema.shape,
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

export const ledgerAccountBalanceSchema =
	previous.ledgerAccountBalanceSchema.extend({
		currency: publishedCurrencySchema,
	});

export const ledgerBalanceReportResponseSchema =
	previous.ledgerBalanceReportResponseSchema.extend({
		data: z.array(ledgerAccountBalanceSchema),
	});

export type LedgerBalanceRequest = z.infer<typeof ledgerBalanceRequestSchema>;

export type LedgerAccountBalance = z.infer<typeof ledgerAccountBalanceSchema>;

export type LedgerBalanceReportResponse = z.infer<
	typeof ledgerBalanceReportResponseSchema
>;
