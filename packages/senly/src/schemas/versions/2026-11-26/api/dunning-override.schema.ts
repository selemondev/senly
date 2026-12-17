import * as z from "zod";

/** Fields left out inherit the instance `dunning` setting; ranges are checked against the merged result. */
export const dunningOverrideSchema = z
	.object({
		retryDelaysDays: z
			.array(z.number())
			.optional()
			.describe("Days between payment retries, one entry per retry."),
		retryHours: z
			.object({ start: z.number(), end: z.number() })
			.optional()
			.describe(
				"Local hours in which a retry prompt is sent. end is after start.",
			),
		spreadMinutes: z
			.number()
			.optional()
			.describe(
				"Minutes over which prompt times are spread, at most the length of retryHours in minutes.",
			),
		paydayWindow: z
			.union([
				z.object({ fromDay: z.number(), toDay: z.number() }),
				z.literal(false),
			])
			.optional()
			.describe("Days of the month preferred for retry prompts, or false."),
		emails: z
			.object({
				paymentFailed: z.boolean().optional(),
				retryUpcoming: z
					.union([z.boolean(), z.object({ leadHours: z.number() })])
					.optional(),
				unpaid: z.boolean().optional(),
			})
			.strict()
			.optional(),
		invoiceReminders: z
			.object({
				offsetsDays: z.array(z.number()),
				uncollectibleAfterDays: z.number(),
			})
			.optional(),
		endAction: z
			.enum(["UNPAID", "CANCEL", "PAST_DUE"])
			.optional()
			.describe(
				"What happens after the last retry fails: UNPAID marks the subscription UNPAID, CANCEL cancels it and marks its open invoice uncollectible, PAST_DUE leaves it PAST_DUE with no further retries.",
			),
	})
	.strict()
	.describe(
		"Dunning schedule for this object. Fields left out inherit the instance dunning setting. A subscription override wins over its product override.",
	);

export type DunningOverrideInput = z.infer<typeof dunningOverrideSchema>;
