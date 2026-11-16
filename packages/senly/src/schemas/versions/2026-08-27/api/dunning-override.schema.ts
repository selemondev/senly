import * as z from "zod";

/** Fields left out inherit the instance `dunning` setting; ranges are checked against the merged result. */
export const dunningOverrideSchema = z
	.object({
		retryDelaysDays: z.array(z.number()).optional(),
		retryHours: z.object({ start: z.number(), end: z.number() }).optional(),
		spreadMinutes: z.number().optional(),
		paydayWindow: z
			.union([
				z.object({ fromDay: z.number(), toDay: z.number() }),
				z.literal(false),
			])
			.optional(),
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
		endAction: z.enum(["UNPAID", "CANCEL", "PAST_DUE"]).optional(),
	})
	.strict();

export type DunningOverrideInput = z.infer<typeof dunningOverrideSchema>;
