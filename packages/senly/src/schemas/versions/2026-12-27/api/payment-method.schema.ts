import { E164_PHONE_MESSAGE, E164_PHONE_PATTERN } from "@senly/shared";
import * as z from "zod";

import * as previous from "../../2026-11-26/api/payment-method.schema";

export const paymentPhoneSchema = z
	.string()
	.regex(E164_PHONE_PATTERN, E164_PHONE_MESSAGE)
	.describe("Payer phone number in E.164 format.");

export const paymentMethodCreateRequestSchema =
	previous.paymentMethodCreateRequestSchema.extend({
		phone_number: paymentPhoneSchema,
		provider: z
			.string()
			.min(1)
			.optional()
			.describe(
				"Registered provider for this phone number. Omit when only one supports phone prompts.",
			),
	});

export type PaymentMethodCreateRequest = z.infer<
	typeof paymentMethodCreateRequestSchema
>;
