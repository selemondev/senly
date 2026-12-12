import { PayoutStatus } from "@senly/shared";
import * as z from "zod";

import { metadataSchema } from "@/core/utils/metadata";
import { publicIdSchema } from "@/core/utils/public-id";

import { lastErrorSchema } from "./payment-intent.schema";
import { publishedCurrencySchema } from "./published-currency";
import { publishedProviderSchema } from "./published-provider";
import { reportingValueSchema } from "./reporting.schema";

const PaymentProviderSchema = publishedProviderSchema;
const PayoutStatusSchema = z.enum(PayoutStatus);
const PayoutIdSchema = publicIdSchema("po");
const CustomerIdSchema = publicIdSchema("cus");
const TestClockIdSchema = publicIdSchema("clock");
const MetadataSchema = metadataSchema;
const TimestampSchema = z.number().int();
const LATEST_UNIX_SECONDS = 253_402_300_799;
const CreatedFilterSchema = z.coerce
	.number()
	.int()
	.min(0)
	.max(LATEST_UNIX_SECONDS)
	.optional();
const AccountBalanceAppSchema = z.string().min(1);

export const payoutCreateRequestSchema = z.object({
	customer_id: CustomerIdSchema,
	expected_phone_number: z
		.string()
		.min(1)
		.max(32)
		.optional()
		.describe(
			"Require the customer's current phone number to match this approved payout recipient.",
		),
	amount: z.number().int().positive(),
	currency: publishedCurrencySchema,
	from_balance: z.boolean().optional(),
	description: z.string().trim().min(2).max(100).optional(),
	metadata: MetadataSchema.optional(),
});

export const payoutRetrieveRequestSchema = z.object({
	id: PayoutIdSchema,
});

export const payoutProcessRequestSchema = z.object({}).optional();

export const payoutCancelRequestSchema = z.object({
	cancellation_reason: z.string().optional(),
});

export const payoutListRequestSchema = z
	.object({
		customer_id: CustomerIdSchema.optional(),
		status: PayoutStatusSchema.optional(),
		"created[gt]": CreatedFilterSchema,
		"created[gte]": CreatedFilterSchema,
		"created[lt]": CreatedFilterSchema,
		"created[lte]": CreatedFilterSchema,
		limit: z.coerce.number().int().positive().max(100).default(10),
		starting_after: PayoutIdSchema.optional(),
		ending_before: PayoutIdSchema.optional(),
	})
	.refine((data) => !(data.starting_after && data.ending_before), {
		message: "starting_after and ending_before are mutually exclusive",
	});

export const payoutResponseSchema = z.object({
	id: PayoutIdSchema,
	object: z.literal("payout"),
	customer_id: CustomerIdSchema,
	amount: z.number().int(),
	currency: publishedCurrencySchema,
	status: PayoutStatusSchema,
	provider: PaymentProviderSchema,
	from_balance: z.boolean(),
	phone_number: z.string(),
	receiver_party_public_name: z.string().nullable(),
	originator_conversation_id: z.string(),
	conversation_id: z.string().nullable(),
	provider_reference: z.string().nullable(),
	fee: z.number().int().nullable(),
	provider_metadata: z.unknown().nullable(),
	idempotency_key: z.string().nullable(),
	last_error: lastErrorSchema.nullable(),
	description: z.string().nullable(),
	mode: z.enum(["live", "test"]),
	test_clock_id: TestClockIdSchema.nullable(),
	reporting: reportingValueSchema.nullable(),
	metadata: MetadataSchema.default({}),
	succeeded_at: TimestampSchema.nullable(),
	failed_at: TimestampSchema.nullable(),
	canceled_at: TimestampSchema.nullable(),
	created_at: TimestampSchema,
	updated_at: TimestampSchema.nullable(),
});

export const payoutListResponseSchema = z.object({
	object: z.literal("list"),
	data: z.array(payoutResponseSchema),
	has_more: z.boolean(),
	url: z.string(),
});

export const accountBalanceRequestBodySchema = z
	.object({
		app: AccountBalanceAppSchema.optional(),
	})
	.optional();

export const accountBalanceAccountSchema = z.object({
	name: z.string(),
	currency: z.string(),
	available: z.number().int(),
});

export const accountBalanceRequestResponseSchema = z.object({
	object: z.literal("account_balance_request"),
	app: AccountBalanceAppSchema,
	originator_conversation_id: z.string(),
	conversation_id: z.string(),
	requested_at: TimestampSchema,
});

export const latestAccountBalanceRequestSchema = z.object({
	app: AccountBalanceAppSchema.optional(),
});

export const latestAccountBalanceResponseSchema = z.object({
	object: z.literal("account_balance"),
	app: AccountBalanceAppSchema,
	read_at: TimestampSchema.nullable(),
	completed_at: TimestampSchema.nullable(),
	accounts: z.array(accountBalanceAccountSchema),
});

export type PayoutCreateRequest = z.infer<typeof payoutCreateRequestSchema>;
export type PayoutRetrieveRequest = z.infer<typeof payoutRetrieveRequestSchema>;
export type PayoutCancelRequest = z.infer<typeof payoutCancelRequestSchema>;
export type PayoutListRequest = z.infer<typeof payoutListRequestSchema>;
export type PayoutResponse = z.infer<typeof payoutResponseSchema>;
export type PayoutListResponse = z.infer<typeof payoutListResponseSchema>;
export type AccountBalanceRequestBody = z.infer<
	typeof accountBalanceRequestBodySchema
>;
export type AccountBalanceRequestResponse = z.infer<
	typeof accountBalanceRequestResponseSchema
>;
export type LatestAccountBalanceRequest = z.infer<
	typeof latestAccountBalanceRequestSchema
>;
export type LatestAccountBalanceResponse = z.infer<
	typeof latestAccountBalanceResponseSchema
>;

export const PAYOUT_IN_FLIGHT_STATUSES: PayoutStatus[] = [
	PayoutStatus.PENDING,
	PayoutStatus.PROCESSING,
];
