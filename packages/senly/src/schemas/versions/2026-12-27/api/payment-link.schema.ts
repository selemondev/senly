import * as z from "zod";

import * as previous from "../../2026-11-26/api/payment-link.schema";
import { publishedCurrencySchema } from "./published-currency";

export const paymentLinkCreateRequestSchema =
	previous.paymentLinkCreateRequestSchema.extend({
		currency: publishedCurrencySchema
			.optional()
			.describe(
				"Optional currency for the link. Defaults to the first price's currency.",
			),
	});

export const paymentLinkResponseSchema =
	previous.paymentLinkResponseSchema.extend({
		currency: publishedCurrencySchema,
	});

export const paymentLinkListResponseSchema =
	previous.paymentLinkListResponseSchema.extend({
		data: z.array(paymentLinkResponseSchema),
	});

export type PaymentLinkCreateRequest = z.infer<
	typeof paymentLinkCreateRequestSchema
>;

export type PaymentLinkResponse = z.infer<typeof paymentLinkResponseSchema>;

export type PaymentLinkListResponse = z.infer<
	typeof paymentLinkListResponseSchema
>;
