import * as z from "zod";

import * as previous from "../../2026-11-26/api/refund.schema";
import { publishedCurrencySchema } from "./published-currency";

export const refundResponseSchema = previous.refundResponseSchema.extend({
	currency: publishedCurrencySchema,
});

export const refundListResponseSchema =
	previous.refundListResponseSchema.extend({
		data: z.array(refundResponseSchema),
	});

export type RefundResponse = z.infer<typeof refundResponseSchema>;

export type RefundListResponse = z.infer<typeof refundListResponseSchema>;
