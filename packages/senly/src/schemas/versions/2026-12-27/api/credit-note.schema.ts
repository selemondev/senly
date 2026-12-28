import * as z from "zod";

import * as previous from "../../2026-11-26/api/credit-note.schema";
import { publishedCurrencySchema } from "./published-currency";

export const creditNoteResponseSchema =
	previous.creditNoteResponseSchema.extend({
		currency: publishedCurrencySchema,
	});

export const creditNoteListResponseSchema =
	previous.creditNoteListResponseSchema.extend({
		data: z.array(creditNoteResponseSchema),
	});

export type CreditNoteResponse = z.infer<typeof creditNoteResponseSchema>;

export type CreditNoteListResponse = z.infer<
	typeof creditNoteListResponseSchema
>;
