import * as z from "zod";

import * as previous from "../../2026-11-26/api/x402-payment.schema";
import { publishedCurrencySchema } from "./published-currency";

export const x402PaymentResponseSchema =
	previous.x402PaymentResponseSchema.extend({
		currency: publishedCurrencySchema,
	});

export const x402PaymentListResponseSchema =
	previous.x402PaymentListResponseSchema.extend({
		data: z.array(x402PaymentResponseSchema),
	});

export type X402PaymentResponse = z.infer<typeof x402PaymentResponseSchema>;

export type X402PaymentListResponse = z.infer<
	typeof x402PaymentListResponseSchema
>;
