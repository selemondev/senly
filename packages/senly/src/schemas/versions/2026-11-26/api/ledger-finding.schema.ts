import * as z from "zod";

import { publicIdSchema } from "@/core/utils/public-id";

const LedgerFindingIdSchema = publicIdSchema("lfd");

export const ledgerFindingListRequestSchema = z
	.object({
		limit: z.coerce.number().int().positive().max(100).default(10),
		starting_after: LedgerFindingIdSchema.optional(),
		ending_before: LedgerFindingIdSchema.optional(),
	})
	.refine((data) => !(data.starting_after && data.ending_before), {
		message: "starting_after and ending_before are mutually exclusive",
	});

export const ledgerFindingResponseSchema = z.object({
	id: LedgerFindingIdSchema,
	object: z.literal("ledger_finding"),
	invariant: z.string(),
	severity: z.enum(["CRITICAL", "HIGH"]),
	detail: z.string(),
	evidence: z.record(z.string(), z.unknown()),
	detected_at: z.number().int(),
	last_seen_at: z.number().int(),
});

export const ledgerFindingListResponseSchema = z.object({
	object: z.literal("list"),
	data: z.array(ledgerFindingResponseSchema),
	has_more: z.boolean(),
	url: z.string(),
});

export type LedgerFindingListRequest = z.infer<
	typeof ledgerFindingListRequestSchema
>;
export type LedgerFindingResponse = z.infer<typeof ledgerFindingResponseSchema>;
export type LedgerFindingListResponse = z.infer<
	typeof ledgerFindingListResponseSchema
>;
