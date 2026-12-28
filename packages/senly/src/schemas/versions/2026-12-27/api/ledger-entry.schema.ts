import * as z from "zod";

import * as previous from "../../2026-11-26/api/ledger-entry.schema";
import { publishedCurrencySchema } from "./published-currency";

export const ledgerEntryResponseSchema =
	previous.ledgerEntryResponseSchema.extend({
		currency: publishedCurrencySchema,
	});

export const ledgerEntryListResponseSchema =
	previous.ledgerEntryListResponseSchema.extend({
		data: z.array(ledgerEntryResponseSchema),
	});

export type LedgerEntryResponse = z.infer<typeof ledgerEntryResponseSchema>;

export type LedgerEntryListResponse = z.infer<
	typeof ledgerEntryListResponseSchema
>;
