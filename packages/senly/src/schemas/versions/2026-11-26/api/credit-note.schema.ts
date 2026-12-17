import {
	CreditNoteOutcome,
	CreditNoteReason,
	CreditNoteStatus,
} from "@senly/shared";
import * as z from "zod";

import { metadataSchema } from "@/core/utils/metadata";
import { prefixedIdSchema, publicIdSchema } from "@/core/utils/public-id";

import { publishedCurrencySchema } from "./published-currency";
import { reportingValueSchema } from "./reporting.schema";

const CreditNoteIdSchema = publicIdSchema("cn");
const InvoiceIdSchema = publicIdSchema("in");
const InvoiceLineItemIdSchema = prefixedIdSchema("il");
const CustomerIdSchema = publicIdSchema("cus");
const RefundIdSchema = publicIdSchema("ref");
const TimestampSchema = z.number().int();

export const creditNoteLineRequestSchema = z.object({
	invoice_item_id: InvoiceLineItemIdSchema,
	amount: z.number().int().positive().max(2_147_483_647),
});

export const creditNoteCreateRequestSchema = z
	.object({
		invoice_id: InvoiceIdSchema,
		amount: z.number().int().positive().max(2_147_483_647).optional(),
		lines: z.array(creditNoteLineRequestSchema).min(1).max(100).optional(),
		outcome: z.enum(CreditNoteOutcome),
		reason: z.enum(CreditNoteReason).optional(),
		memo: z.string().max(5000).optional(),
		metadata: metadataSchema.optional(),
	})
	.refine(
		(data) => (data.amount === undefined) !== (data.lines === undefined),
		{
			message: "Send either amount or lines, not both",
			path: ["amount"],
		},
	)
	.refine(
		(data) =>
			data.lines === undefined ||
			new Set(data.lines.map((line) => line.invoice_item_id)).size ===
				data.lines.length,
		{
			message: "Each invoice_item_id may appear at most once in lines",
			path: ["lines"],
		},
	);

export const creditNoteRetrieveRequestSchema = z.object({
	id: CreditNoteIdSchema,
});

export const creditNotePdfByTokenRequestSchema = z.object({
	token: z.string().min(1).max(256),
	id: CreditNoteIdSchema,
});

export const creditNoteListRequestSchema = z
	.object({
		invoice_id: InvoiceIdSchema.optional(),
		customer_id: CustomerIdSchema.optional(),
		limit: z.coerce.number().int().positive().max(100).default(10),
		starting_after: CreditNoteIdSchema.optional(),
		ending_before: CreditNoteIdSchema.optional(),
	})
	.refine((data) => !(data.starting_after && data.ending_before), {
		message: "starting_after and ending_before are mutually exclusive",
	});

export const creditNoteLineResponseSchema = z.object({
	invoice_item_id: InvoiceLineItemIdSchema,
	description: z.string(),
	amount: z.number().int(),
	tax: z.number().int(),
});

export const creditNoteResponseSchema = z.object({
	id: CreditNoteIdSchema,
	object: z.literal("credit_note"),
	number: z.string(),
	invoice_id: InvoiceIdSchema,
	customer_id: CustomerIdSchema,
	status: z.enum(CreditNoteStatus),
	outcome: z.enum(CreditNoteOutcome),
	reason: z.enum(CreditNoteReason),
	amount: z.number().int(),
	tax: z.number().int(),
	currency: publishedCurrencySchema,
	lines: z.array(creditNoteLineResponseSchema),
	refund_id: RefundIdSchema.nullable(),
	memo: z.string().nullable(),
	reporting: reportingValueSchema.nullable(),
	metadata: metadataSchema.default({}),
	voided_at: TimestampSchema.nullable(),
	created_at: TimestampSchema,
	updated_at: TimestampSchema.nullable(),
});

export const creditNoteListResponseSchema = z.object({
	object: z.literal("list"),
	data: z.array(creditNoteResponseSchema),
	has_more: z.boolean(),
	url: z.string(),
});

export type CreditNoteCreateRequest = z.infer<
	typeof creditNoteCreateRequestSchema
>;
export type CreditNoteListRequest = z.infer<typeof creditNoteListRequestSchema>;
export type CreditNoteLineResponse = z.infer<
	typeof creditNoteLineResponseSchema
>;
export type CreditNoteResponse = z.infer<typeof creditNoteResponseSchema>;
export type CreditNoteListResponse = z.infer<
	typeof creditNoteListResponseSchema
>;
