import * as z from "zod";

import * as previous from "../../2026-11-26/api/customer-portal.schema";
import { publishedCurrencySchema } from "./published-currency";

export const customerPortalPaymentMethodResponseSchema =
	previous.customerPortalPaymentMethodResponseSchema.extend({
		network: z
			.object({
				id: z.string(),
				label: z.string(),
				currency: publishedCurrencySchema.optional(),
			})
			.optional(),
	});

export const customerPortalSummaryResponseSchema =
	previous.customerPortalSummaryResponseSchema.extend({
		phone_confirmation: z
			.object({
				provider: z.string(),
				network: z.string(),
				label: z.string(),
				currency: publishedCurrencySchema,
				amount: z.int().positive(),
			})
			.nullable()
			.optional(),
		default_payment_method:
			customerPortalPaymentMethodResponseSchema.nullable(),
	});

export type CustomerPortalPaymentMethod = z.infer<
	typeof customerPortalPaymentMethodResponseSchema
>;
