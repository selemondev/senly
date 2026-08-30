/**
 * Refactor notes:
 * - Reused shared UUID, bounded-string, date, and timestamp schemas across idempotency-key payloads.
 * - Kept the validation contract unchanged.
 */
import * as z from "zod";

const IdempotencyKeyIdSchema = z.uuid({ version: "v7" });
const IdempotencyKeyResponseIdSchema = z.uuid({ version: "v7" });
const KeySchema = z.string().min(1).max(255);
const RequestPathSchema = z.string().max(150);
const RequestMethodSchema = z.string().max(10);
const ObjectTypeSchema = z.string().max(50);
const ObjectIdSchema = z.string().max(255);
const ExpiresAtSchema = z.coerce.date();
const TimestampSchema = z.number().int();

const HttpStatusSchema = z.number().int().min(100).max(599);

export const idempotencyKeyCreateSchema = z.object({
	key: KeySchema,

	request_path: RequestPathSchema.optional(),
	request_method: RequestMethodSchema.optional(),

	request_body: z.unknown().optional(),

	object_type: ObjectTypeSchema.optional(),
	object_id: ObjectIdSchema.optional(),
	expires_at: ExpiresAtSchema.optional(),
});

export const idempotencyKeyRetrieveSchema = z.object({
	id: IdempotencyKeyIdSchema,
});

export const idempotencyKeyRetrieveByKeySchema = z.object({
	key: KeySchema,
});

export const idempotencyKeyUpdateSchema = z
	.object({
		request_path: RequestPathSchema.optional(),
		request_method: RequestMethodSchema.optional(),
		request_body: z.unknown().optional(),

		response_status: HttpStatusSchema.optional(),
		response_body: z.unknown().optional(),

		object_type: ObjectTypeSchema.optional(),
		object_id: ObjectIdSchema.optional(),
		expires_at: ExpiresAtSchema.optional(),
	})
	.refine((data) => Object.values(data).some((val) => val !== undefined), {
		message: "At least one field must be provided",
	});

export const idempotencyKeyDeleteSchema = z.object({
	id: IdempotencyKeyIdSchema,
});

export const idempotencyKeyListSchema = z.object({
	limit: TimestampSchema.positive().max(100).optional(),
	starting_after: IdempotencyKeyIdSchema.optional(),
	ending_before: IdempotencyKeyIdSchema.optional(),

	key: KeySchema.optional(),
	object_type: ObjectTypeSchema.optional(),
	object_id: ObjectIdSchema.optional(),

	expires_before: ExpiresAtSchema.optional(),
	expires_after: ExpiresAtSchema.optional(),
});

export const idempotencyKeyResponseSchema = z.object({
	id: IdempotencyKeyResponseIdSchema,
	object: z.literal("idempotency_key"),

	key: KeySchema,

	request_path: RequestPathSchema.nullable(),
	request_method: RequestMethodSchema.nullable(),
	request_body: z.unknown().nullable(),

	response_status: HttpStatusSchema.optional(),
	response_body: z.unknown().nullable(),

	object_type: ObjectTypeSchema.nullable(),
	object_id: ObjectIdSchema.nullable(),

	expires_at: ExpiresAtSchema.nullable(),

	created_at: TimestampSchema,
	updated_at: TimestampSchema.nullable(),
});

export const idempotencyKeyListResponseSchema = z.object({
	object: z.literal("list"),
	data: z.array(idempotencyKeyResponseSchema),
	has_more: z.boolean(),
	url: z.string(),
});

export const idempotencyKeyDeleteResponseSchema = z.object({
	id: IdempotencyKeyIdSchema,
	object: z.literal("idempotency_key"),
	deleted: z.literal(true),
});

export type IdempotencyKeyCreateRequest = z.infer<
	typeof idempotencyKeyCreateSchema
>;
export type IdempotencyKeyRetrieveRequest = z.infer<
	typeof idempotencyKeyRetrieveSchema
>;
export type IdempotencyKeyRetrieveByKeyRequest = z.infer<
	typeof idempotencyKeyRetrieveByKeySchema
>;
export type IdempotencyKeyUpdateRequest = z.infer<
	typeof idempotencyKeyUpdateSchema
>;
export type IdempotencyKeyDeleteRequest = z.infer<
	typeof idempotencyKeyDeleteSchema
>;
export type IdempotencyKeyListRequest = z.infer<
	typeof idempotencyKeyListSchema
>;

export type IdempotencyKeyResponse = z.infer<
	typeof idempotencyKeyResponseSchema
>;
export type IdempotencyKeyListResponse = z.infer<
	typeof idempotencyKeyListResponseSchema
>;
export type IdempotencyKeyDeleteResponse = z.infer<
	typeof idempotencyKeyDeleteResponseSchema
>;
