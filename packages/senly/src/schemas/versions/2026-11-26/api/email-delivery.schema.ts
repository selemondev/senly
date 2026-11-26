import { EmailDeliveryStatus } from "@senly/shared";
import * as z from "zod";

import { publicIdSchema } from "@/core/utils/public-id";

const EmailDeliveryStatusSchema = z.enum(EmailDeliveryStatus);
const EmailDeliveryIdSchema = publicIdSchema("emd");
const CustomerIdSchema = publicIdSchema("cus");
const TestClockIdSchema = publicIdSchema("clock");
const IntegerSchema = z.number().int();

export const emailDeliveryListRequestSchema = z
	.object({
		customer_id: CustomerIdSchema.optional(),
		test_clock_id: TestClockIdSchema.optional(),
		type: z.string().min(1).max(64).optional(),
		status: EmailDeliveryStatusSchema.optional(),
		limit: z.coerce.number().int().positive().max(100).default(10),
		starting_after: EmailDeliveryIdSchema.optional(),
		ending_before: EmailDeliveryIdSchema.optional(),
	})
	.refine((data) => !(data.starting_after && data.ending_before), {
		message: "starting_after and ending_before are mutually exclusive",
	});

export const emailDeliveryResponseSchema = z.object({
	id: EmailDeliveryIdSchema,
	object: z.literal("email_delivery"),
	customer_id: CustomerIdSchema,
	type: z.string(),
	recipient: z.string(),
	provider: z.string().nullable(),
	provider_message_id: z.string().nullable(),
	status: EmailDeliveryStatusSchema,
	error: z.string().nullable(),
	mode: z.enum(["live", "test"]),
	test_clock_id: TestClockIdSchema.nullable(),
	data: z.record(z.string(), z.unknown()).nullable(),
	clock_time: IntegerSchema.nullable(),
	created_at: IntegerSchema,
});

export const emailDeliveryListResponseSchema = z.object({
	object: z.literal("list"),
	data: z.array(emailDeliveryResponseSchema),
	has_more: z.boolean(),
	url: z.string(),
});

export type EmailDeliveryListRequest = z.infer<
	typeof emailDeliveryListRequestSchema
>;
export type EmailDeliveryResponse = z.infer<typeof emailDeliveryResponseSchema>;
export type EmailDeliveryListResponse = z.infer<
	typeof emailDeliveryListResponseSchema
>;
