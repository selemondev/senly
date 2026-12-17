import { DEFAULT_CURRENCY } from "@senly/shared";
import * as z from "zod";

import { defineSenlyEvents } from "@/core/plugins";

const splitCurrencySchema = z.literal(DEFAULT_CURRENCY);

const splitPayoutSchema = z.object({
	id: z.string(),
	recipientId: z.string(),
	currency: splitCurrencySchema,
	grossAmount: z.number(),
	feeAmount: z.number(),
	netAmount: z.number(),
	status: z.enum(["pending", "processing", "succeeded", "failed"]),
	providerTransactionId: z.string().nullable(),
	retriedFromId: z.string().nullable(),
	failureCode: z.string().nullable(),
	retryable: z.boolean(),
	createdAt: z.string(),
	completedAt: z.string().nullable(),
});

export const splitsEvents = defineSenlyEvents({
	allocated: {
		name: "split.allocated",
		webhook: true,
		schema: z.object({
			paymentIntentId: z.string(),
			currency: splitCurrencySchema,
			allocations: z.array(
				z.object({
					recipientId: z.string(),
					ruleId: z.string(),
					lineItemId: z.string().nullable(),
					amount: z.number(),
				}),
			),
		}),
	},
	payoutCreated: {
		name: "split.payout.created",
		webhook: true,
		schema: z.object({
			splitPayout: splitPayoutSchema,
		}),
	},
	payoutSucceeded: {
		name: "split.payout.succeeded",
		webhook: true,
		schema: z.object({
			splitPayout: splitPayoutSchema,
		}),
	},
	payoutFailed: {
		name: "split.payout.failed",
		webhook: true,
		schema: z.object({
			splitPayout: splitPayoutSchema,
			retryable: z.boolean(),
		}),
	},
	payoutReviewRequired: {
		name: "split.payout.review_required",
		webhook: true,
		schema: z.object({
			splitPayout: splitPayoutSchema,
			reason: z.enum([
				"reconciliation_exhausted",
				"stale_processing",
				"callback_url_unavailable",
				"late_success_after_failure",
			]),
		}),
	},
	refundOffset: {
		name: "split.refund_offset",
		webhook: true,
		schema: z.object({
			refundId: z.string(),
			paymentIntentId: z.string(),
			currency: splitCurrencySchema,
			offsets: z.array(
				z.object({
					recipientId: z.string(),
					pendingOffset: z.number(),
					availableOffset: z.number(),
				}),
			),
		}),
	},
	balanceNegative: {
		name: "split.balance_negative",
		webhook: true,
		schema: z.object({
			recipientId: z.string(),
			currency: splitCurrencySchema,
			available: z.number(),
		}),
	},
});
