import * as z from "zod";

import * as previous from "../../2026-11-26/api/customer.schema";
import { publishedCurrencySchema } from "./published-currency";

export const customerListSchema = z
	.object({
		...previous.customerListSchema.shape,
		currency: publishedCurrencySchema
			.optional()
			.describe("Filter balance_gt to a single currency."),
	})
	.refine((data) => !(data.starting_after && data.ending_before), {
		message: "starting_after and ending_before are mutually exclusive",
	});

export const customerResponseSchema = previous.customerResponseSchema.extend({
	balances: z
		.partialRecord(publishedCurrencySchema, z.number().int().nonnegative())
		.default({}),
});

export const customerListResponseSchema =
	previous.customerListResponseSchema.extend({
		data: z.array(customerResponseSchema),
	});

export type CustomerList = z.infer<typeof customerListSchema>;

export type CustomerResponse = z.infer<typeof customerResponseSchema>;

export type CustomerListResponse = z.infer<typeof customerListResponseSchema>;
