/**
 * Refactor notes:
 * - Reused shared timestamp and metadata schemas across audit-log payloads.
 * - Kept the validation contract unchanged.
 */

import { AuditAction, AuditActor } from "@senly/shared";
import * as z from "zod";
import { metadataSchema } from "@/core/utils/metadata";
import { publicIdSchema } from "@/core/utils/public-id";

const AuditActionSchema = z.enum(AuditAction);
const AuditActorSchema = z.enum(AuditActor);
const AuditLogIdSchema = publicIdSchema("al");
const TimestampSchema = z.number().int();
const MetadataSchema = metadataSchema;

export const auditLogRetrieveRequestSchema = z.object({
	id: AuditLogIdSchema,
});

export const auditLogListRequestSchema = z
	.object({
		action: AuditActionSchema.optional(),
		actor_type: AuditActorSchema.optional(),
		actor_id: z.string().optional(),
		object_type: z.string().optional(),
		object_id: z.string().optional(),
		created_gte: TimestampSchema.optional(),
		created_lte: TimestampSchema.optional(),
		limit: z.coerce.number().int().positive().max(100).default(10),
		starting_after: AuditLogIdSchema.optional(),
		ending_before: AuditLogIdSchema.optional(),
	})
	.refine((data) => !(data.starting_after && data.ending_before), {
		message: "starting_after and ending_before are mutually exclusive",
	});

export const auditLogResponseSchema = z.object({
	id: AuditLogIdSchema,
	object: z.literal("audit_log"),
	action: AuditActionSchema,
	actor_type: AuditActorSchema,
	actor_id: z.string().nullable(),
	object_type: z.string(),
	object_id: z.string(),
	changes: z
		.object({
			before: z.record(z.string(), z.unknown()).optional(),
			after: z.record(z.string(), z.unknown()).optional(),
		})
		.nullable(),
	ip_address: z.string().nullable(),
	user_agent: z.string().nullable(),
	api_version: z.string().nullable(),
	metadata: MetadataSchema.default({}),
	created_at: TimestampSchema,
});

export const auditLogListResponseSchema = z.object({
	object: z.literal("list"),
	data: z.array(auditLogResponseSchema),
	has_more: z.boolean(),
	url: z.string(),
});

export type AuditLogRetrieveRequest = z.infer<
	typeof auditLogRetrieveRequestSchema
>;
export type AuditLogListRequest = z.infer<typeof auditLogListRequestSchema>;
export type AuditLogResponse = z.infer<typeof auditLogResponseSchema>;
export type AuditLogListResponse = z.infer<typeof auditLogListResponseSchema>;
