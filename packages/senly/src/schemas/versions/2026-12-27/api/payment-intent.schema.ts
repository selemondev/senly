import * as z from "zod";

import * as previous from "../../2026-11-26/api/payment-intent.schema";
import { paymentPhoneSchema } from "./payment-method.schema";
import { publishedCurrencySchema } from "./published-currency";

const [approveOnPhone, payWithReference, sendTransfer] =
	previous.paymentAttemptNextActionSchema.options;
export const paymentAttemptNextActionSchema = z.discriminatedUnion("type", [
	approveOnPhone,
	payWithReference.extend({ currency: publishedCurrencySchema }),
	sendTransfer,
]);

export const paymentAttemptResponseSchema =
	previous.paymentAttemptResponseSchema.extend({
		flow: z.enum([
			"PUSH_PROMPT",
			"PAYER_TRANSFER",
			"UNSOLICITED",
			"HOSTED",
			"POPUP",
		]),
		currency: publishedCurrencySchema,
		next_action: paymentAttemptNextActionSchema.nullable(),
	});

export const paymentIntentCreateRequestSchema =
	previous.paymentIntentCreateRequestSchema.extend({
		phone_number: paymentPhoneSchema.optional(),
		provider: z
			.string()
			.min(1)
			.optional()
			.describe("Registered provider for this payment."),
		currency: publishedCurrencySchema.describe(
			"Three-letter ISO currency code.",
		),
	});

export const paymentIntentConfirmRequestSchema =
	previous.paymentIntentConfirmRequestSchema.extend({
		phone_number: paymentPhoneSchema.optional(),
		expected_money: z
			.object({ amount: z.int().positive(), currency: publishedCurrencySchema })
			.optional()
			.describe(
				"Only confirm if the amount in minor units and currency still match these approved terms.",
			),
	});

export const paymentIntentResponseSchema =
	previous.paymentIntentResponseSchema.extend({
		currency: publishedCurrencySchema,
		latest_attempt: paymentAttemptResponseSchema.nullable(),
		attempts: z.array(paymentAttemptResponseSchema).optional(),
		next_action: paymentAttemptNextActionSchema.nullable(),
	});

export const paymentIntentListResponseSchema =
	previous.paymentIntentListResponseSchema.extend({
		data: z.array(paymentIntentResponseSchema),
	});

export type PaymentAttemptNextAction = z.infer<
	typeof paymentAttemptNextActionSchema
>;

export type PaymentAttemptResponse = z.infer<
	typeof paymentAttemptResponseSchema
>;

export type PaymentIntentCreateRequest = z.infer<
	typeof paymentIntentCreateRequestSchema
>;

export type PaymentIntentConfirmRequest = z.infer<
	typeof paymentIntentConfirmRequestSchema
>;

export type PaymentIntentResponse = z.infer<typeof paymentIntentResponseSchema>;

export type PaymentIntentListResponse = z.infer<
	typeof paymentIntentListResponseSchema
>;

export const paymentIntentUpdateRequestSchema =
	previous.paymentIntentUpdateRequestSchema.safeExtend({
		phone_number: paymentPhoneSchema.optional(),
	});
export type PaymentIntentUpdateRequest = z.infer<
	typeof paymentIntentUpdateRequestSchema
>;
