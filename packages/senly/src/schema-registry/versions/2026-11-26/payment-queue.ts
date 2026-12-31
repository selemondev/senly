import * as z from "zod";

// Persisted job names, Redis keys and payloads from before provider registration.
export const legacyQueue = {
	providerId: "DARAJA",
	configuredProviderId: "daraja",
	networkId: "mpesa",
	assetId: "KES",
	currency: "KES",
	redisScanPatterns: ["*daraja:*"],
	jobRoles: {
		c2b_confirmation_verification: "confirmation_verify",
		c2b_transaction_status_verification: "confirmation_verify",
		c2b_held_confirmation: "confirmation_verify",
		stk_receipt_verification: "receipt_verify",
		stk_prompt_charge_check: "prompt_charge_check",
	},
	keyPrefix: "daraja:",
	copiedPrefixes: [
		"daraja:issued_request:",
		"daraja:txn_status_query:",
		"daraja:retired_reversal_request:",
		"daraja:stk_receipt_contradicted:",
		"daraja:c2b_contradicted:",
		"daraja:c2b_conflicting:",
		"daraja:oauth:",
		"daraja:account_balance:",
	],
} as const;

// Numeric payloads used minor units. Strings used decimal major units.
const amountSchema = z.union([
	z.int().positive(),
	z
		.string()
		.regex(/^\d{1,16}(?:\.\d{1,2})?$/)
		.transform((raw) => {
			const [whole, fraction = ""] = raw.split(".");
			return Number(whole + fraction.padEnd(2, "0"));
		})
		.pipe(z.int().positive()),
]);

const legacyConfirmationInnerSchema = z
	.object({
		TransID: z.string().trim().min(1).optional(),
		TransTime: z.string().optional(),
		TransAmount: amountSchema.optional(),
		BusinessShortCode: z.string().optional(),
		BillRefNumber: z.string().optional(),
		MSISDN: z.string().optional(),
		msisdn_sealed: z.string().optional(),
		FirstName: z.string().optional(),
		MiddleName: z.string().optional(),
		LastName: z.string().optional(),
	})
	.transform(({ BusinessShortCode, ...rest }) => ({
		...rest,
		account: BusinessShortCode,
	}));

export const confirmationSchema = z
	.object({
		confirmation: legacyConfirmationInnerSchema.optional(),
		transaction_id: z.string().trim().min(1).optional(),
		transaction_time: z.string().optional(),
		amount: amountSchema.optional(),
		business_short_code: z.string().optional(),
		bill_ref_number: z.string().optional(),
	})
	.refine(
		(row) =>
			!row.transaction_id ||
			!row.confirmation?.TransID ||
			row.transaction_id === row.confirmation.TransID,
	)
	.transform(({ business_short_code, ...rest }) => ({
		...rest,
		account: business_short_code,
	}));

const identifier = z.string().trim().min(1);
const attempt = z.int().nonnegative().optional();
const legacyId = (prefix: string) =>
	z
		.string()
		.refine(
			(value) =>
				z
					.uuid()
					.safeParse(
						value.startsWith(prefix) ? value.slice(prefix.length) : value,
					).success,
		);
const intentId = legacyId("pi_");
const refundId = z.union([legacyId("ref_"), legacyId("re_")]);
const payoutId = legacyId("po_");
const sender = { provider: identifier, provider_account_id: identifier };
const result = { ...sender, result_code: z.union([z.int(), identifier]) };
const toOutcome = <T extends { result_code: string | number }>({
	result_code,
	...rest
}: T) => ({
	...rest,
	succeeded: String(result_code) === "0",
});
const job = <T extends string, D extends z.ZodType>(type: T, data: D) =>
	z.object({ type: z.literal(type), data });

export const legacyCoreJobSchema = z.discriminatedUnion("type", [
	job(
		"payment_initiation",
		z.object({
			...sender,
			payment_intent_id: intentId,
			amount: z.int().positive(),
			currency: identifier,
			explicit_confirmation: z.boolean().optional(),
			initiation_attempt: identifier.optional(),
		}),
	),
	job(
		"status_check",
		z.object({
			...sender,
			payment_intent_id: intentId,
			provider_transaction_id: identifier,
			attempt,
		}),
	),
	job("refund_initiation", z.object({ ...sender, refund_id: refundId })),
	job("refund_reversal_status_check", z.object({ refund_id: refundId })),
	job("payout_initiation", z.object({ ...sender, payout_id: payoutId })),
	job("payout_status_check", z.object({ payout_id: payoutId })),
	job(
		"callback",
		z
			.object({
				...result,
				payment_intent_id: intentId,
				provider_transaction_id: identifier,
				amount: z.int().positive().optional(),
			})
			.transform(toOutcome),
	),
	job(
		"refund_result",
		z
			.object({
				...result,
				refund_id: refundId,
				reversed_amount: z.int().positive().optional(),
				provider_transaction_id: identifier.optional(),
			})
			.transform(toOutcome),
	),
	job(
		"payout_result",
		z
			.object({
				...result,
				payout_id: payoutId,
				paid_amount: z.int().positive().optional(),
				provider_transaction_id: identifier.optional(),
			})
			.transform(toOutcome),
	),
	z.object({ type: z.literal("status_poll") }),
	z.object({ type: z.literal("pull_recovery_sweep") }),
]);
export const receiptVerificationSchema = z.object({
	attempt,
	callback: z.object({
		payment_intent_id: intentId,
		provider_account_id: identifier,
		provider_receipt_number: identifier,
		transaction_date: identifier.optional(),
		amount: z.int().positive(),
	}),
});
export const promptCheckSchema = z.object({
	checkout_request_id: identifier,
	payment_intent_id: intentId,
	attempt,
});
