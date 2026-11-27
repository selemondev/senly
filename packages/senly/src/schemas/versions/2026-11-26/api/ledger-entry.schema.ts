import { LedgerDirection } from "@senly/shared";
import * as z from "zod";

import { publicIdSchema } from "@/core/utils/public-id";

import { PUBLISHED_LEDGER_ACCOUNTS } from "./ledger-account-names";
import { publishedCurrencySchema } from "./published-currency";

const LedgerEntryIdSchema = publicIdSchema("le");
const TransactionIdSchema = publicIdSchema("txn");
const TimestampSchema = z.coerce.number().int().nonnegative();
const SourceTypeSchema = z.string().min(1).max(50);
const SourceIdSchema = z.string().min(1).max(255);
const sourceIdNeedsType = {
	message:
		"source_id needs source_type. Send source_type, such as payment_intent or refund, with source_id.",
	path: ["source_id"],
};

export const ledgerEntryListRequestSchema = z
	.object({
		account: z.enum(PUBLISHED_LEDGER_ACCOUNTS).optional(),
		created_gte: TimestampSchema.optional(),
		created_lt: TimestampSchema.optional(),
		source_type: SourceTypeSchema.optional(),
		source_id: SourceIdSchema.optional(),
		limit: z.coerce.number().int().positive().max(100).default(10),
		starting_after: LedgerEntryIdSchema.optional(),
		ending_before: LedgerEntryIdSchema.optional(),
	})
	.refine((data) => !(data.starting_after && data.ending_before), {
		message: "starting_after and ending_before are mutually exclusive",
	})
	.refine((data) => !(data.source_id && !data.source_type), sourceIdNeedsType);

export const ledgerEntryExportRequestSchema = z
	.object({
		account: z.enum(PUBLISHED_LEDGER_ACCOUNTS).optional(),
		created_gte: TimestampSchema.optional(),
		created_lt: TimestampSchema.optional(),
		source_type: SourceTypeSchema.optional(),
		source_id: SourceIdSchema.optional(),
	})
	.refine((data) => !(data.source_id && !data.source_type), sourceIdNeedsType);

export const ledgerEntryResponseSchema = z.object({
	id: LedgerEntryIdSchema,
	object: z.literal("ledger_entry"),
	entry_group_id: z.string(),
	account: z.enum(PUBLISHED_LEDGER_ACCOUNTS),
	direction: z.enum(LedgerDirection),
	amount: z.number().int().positive(),
	currency: publishedCurrencySchema,
	source_type: z.string(),
	source_id: z.string(),
	transaction_id: TransactionIdSchema.nullable(),
	description: z.string().nullable(),
	created_at: z.number().int(),
	effective_at: z.number().int(),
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
