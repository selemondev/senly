import { LedgerAccount, LedgerDirection } from "@senly/shared";
import * as z from "zod";

import { publicIdSchema } from "@/core/utils/public-id";

const LedgerEntryIdSchema = publicIdSchema("le");
const TransactionIdSchema = publicIdSchema("txn");
const TimestampSchema = z.coerce.number().int().nonnegative();

export const ledgerEntryListRequestSchema = z
	.object({
		account: z.enum(LedgerAccount).optional(),
		created_gte: TimestampSchema.optional(),
		created_lt: TimestampSchema.optional(),
		limit: z.coerce.number().int().positive().max(100).default(10),
		starting_after: LedgerEntryIdSchema.optional(),
		ending_before: LedgerEntryIdSchema.optional(),
	})
	.refine((data) => !(data.starting_after && data.ending_before), {
		message: "starting_after and ending_before are mutually exclusive",
	});

export const ledgerEntryExportRequestSchema = z.object({
	account: z.enum(LedgerAccount).optional(),
	created_gte: TimestampSchema.optional(),
	created_lt: TimestampSchema.optional(),
});

export const ledgerEntryResponseSchema = z.object({
	id: LedgerEntryIdSchema,
	object: z.literal("ledger_entry"),
	entry_group_id: z.string(),
	account: z.enum(LedgerAccount),
	direction: z.enum(LedgerDirection),
	amount: z.number().int().positive(),
	currency: z.literal("KES"),
	source_type: z.string(),
	source_id: z.string(),
	transaction_id: TransactionIdSchema.nullable(),
	description: z.string().nullable(),
	created_at: z.number().int(),
});

export const ledgerEntryListResponseSchema = z.object({
	object: z.literal("list"),
	data: z.array(ledgerEntryResponseSchema),
	has_more: z.boolean(),
	url: z.string(),
});

export type LedgerEntryListRequest = z.infer<
	typeof ledgerEntryListRequestSchema
>;
export type LedgerEntryExportRequest = z.infer<
	typeof ledgerEntryExportRequestSchema
>;
export type LedgerEntryResponse = z.infer<typeof ledgerEntryResponseSchema>;
export type LedgerEntryListResponse = z.infer<
	typeof ledgerEntryListResponseSchema
>;
