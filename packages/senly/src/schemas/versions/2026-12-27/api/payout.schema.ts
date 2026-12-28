import * as z from "zod";

import * as previous from "../../2026-11-26/api/payout.schema";
import { publishedCurrencySchema } from "./published-currency";

export const payoutCreateRequestSchema =
	previous.payoutCreateRequestSchema.extend({
		currency: publishedCurrencySchema,
	});

export const payoutResponseSchema = previous.payoutResponseSchema.extend({
	currency: publishedCurrencySchema,
});

export const payoutListResponseSchema =
	previous.payoutListResponseSchema.extend({
		data: z.array(payoutResponseSchema),
	});

export type PayoutCreateRequest = z.infer<typeof payoutCreateRequestSchema>;

export type PayoutResponse = z.infer<typeof payoutResponseSchema>;

export type PayoutListResponse = z.infer<typeof payoutListResponseSchema>;
