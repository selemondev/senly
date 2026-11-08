import { ApiError } from "@senly/errors";
import {
	AuditAction,
	AuditActor,
	BenefitType,
	EventsEnum,
} from "@senly/shared";
import { randomUUID } from "uncrypto";

import {
	commonHeaders,
	endingBeforeDescription,
	startingAfterDescription,
} from "@/core/api/constant";
import { requestIdMiddleware } from "@/core/api/middlewares/request-id";
import { versionMiddleware } from "@/core/api/middlewares/version";
import { emitEvent } from "@/core/api/utils/emit-events";
import { buildEventData } from "@/core/api/utils/event-schema";
import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import { openapi, publicIdOpenApi } from "@/core/api/utils/openapi";
import {
	errorSchema,
	internalErrorResponse,
	originForbiddenResponse,
	rateLimitResponse,
	serviceUnavailableResponse,
	unsupportedMediaTypeResponse,
} from "@/core/api/utils/openapi-responses";
import { atomicStateChange } from "@/core/atom/atomic-state-change";
import { realClock } from "@/core/context/clock";
import type { CreateEventInput } from "@/core/db/adapters/internal-adapter";
import type { BenefitFileListRequest, BenefitResponse } from "@/core/schemas";
import {
	benefitFileListSchema,
	benefitFileRetrieveRequestSchema,
	benefitRetrieveRequestSchema,
} from "@/core/schemas";
import type { RateLimiters } from "@/core/types/redis";
import type { StorageAdapter } from "@/core/types/storage";

import { createPaymentEndpoint } from "../..";
import {
	type BenefitRouteContext,
	auditContext,
	requestMeta,
} from "./route-context";

const benefitUpdatedEvent = (
	ctx: BenefitRouteContext,
	benefit: BenefitResponse,
): CreateEventInput<EventsEnum.BENEFIT_UPDATED> => ({
	type: EventsEnum.BENEFIT_UPDATED,
	data: { benefit },
	object_type: "benefit",
	object_id: benefit.id,
	api_version: ctx.context.version,
	request_id: ctx.context.requestId,
	idempotency_key: generateEventIdempotencyKey(
		EventsEnum.BENEFIT_UPDATED,
		benefit.id,
	),
});

const emitBenefitUpdated = (
	ctx: BenefitRouteContext,
	benefit: BenefitResponse,
	route: string,
	startedAt: number,
	statusCode: number,
) =>
	emitEvent(ctx.context, {
		type: "benefit.updated",
		data: buildEventData({
			domain: "benefit",
			action: "updated",
			resource: benefit,
			request: requestMeta(ctx, route, startedAt, statusCode),
		}),
	});

const MAX_BENEFIT_FILE_BYTES = 500 * 1024 * 1024;

const sanitizeFilename = (raw: string): string => {
	const base = (raw || "download").split(/[/\\]/).pop() ?? "download";
	const cleaned = base
		.replace(/[^a-zA-Z0-9._-]/g, "_")
		.replace(/^\.+/, "")
		.slice(0, 200);
	return cleaned.length > 0 ? cleaned : "download";
};

const requireStorage = (ctx: BenefitRouteContext): StorageAdapter => {
	const storage = ctx.context.storage;
	if (!storage) {
		throw new ApiError(
			"File storage is not configured. Pass a StorageAdapter to createSenly({ storage }) to use FILE_DOWNLOADS benefits.",
			"STORAGE_NOT_CONFIGURED",
			501,
		);
	}
	return storage;
};

const requireFileDownloadsBenefit = async (
	ctx: BenefitRouteContext,
	benefitId: string,
): Promise<BenefitResponse> => {
	const benefit = await ctx.context.internalAdapter.findBenefitById(benefitId);
	if (!benefit) {
		throw new ApiError(
			`Benefit ${benefitId} not found`,
			"BENEFIT_NOT_FOUND",
			404,
		);
	}
	if ((benefit.type as string) !== BenefitType.FILE_DOWNLOADS) {
		throw new ApiError(
			`Benefit ${benefitId} is not a FILE_DOWNLOADS benefit; files can only be attached to downloadable benefits`,
			"BENEFIT_NOT_FILE_DOWNLOADS",
			400,
		);
	}
	return benefit;
};

const benefitFileResponseOpenApiSchema = {
	type: "object" as const,
	properties: {
		id: { type: "string" },
		object: { type: "string", enum: ["benefit_file"] },
		benefit_id: { type: "string" },
		filename: { type: "string" },
		size: { type: "integer" },
		content_type: { type: "string", nullable: true },
	},
};

export const uploadBenefitFile = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/benefits/:id/files",
		{
			method: "POST",
			operationId: "uploadBenefitFile",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.create],
			params: benefitRetrieveRequestSchema,
			disableBody: true,
			metadata: {
				openapi: openapi({
					summary: "Upload a benefit file",
					tags: ["Benefits"],
					description:
						"Upload a file for a FILE_DOWNLOADS benefit (multipart/form-data, " +
						"field `file`). Streams the bytes to the configured StorageAdapter " +
						"and records the object key + metadata.",
					responses: {
						"201": {
							description: "File uploaded and attached",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: benefitFileResponseOpenApiSchema,
								},
							},
						},
						"400": {
							description:
								"Invalid path parameter or upload body, or the benefit is not a file downloads benefit",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema(
										"invalid_request_error",
										[
											"VALIDATION_ERROR",
											"BENEFIT_NOT_FILE_DOWNLOADS",
											"FILE_FIELD_REQUIRED",
											"INVALID_MULTIPART_BODY",
											"UPLOAD_REQUEST_UNREADABLE",
										],
										{ includeParam: true },
									),
								},
							},
						},
						"403": originForbiddenResponse,
						"404": {
							description: "Benefit not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"BENEFIT_NOT_FOUND",
									]),
								},
							},
						},
						"411": {
							description: "Content-Length header missing",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"CONTENT_LENGTH_REQUIRED",
									]),
								},
							},
						},
						"413": {
							description: "File too large",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"BENEFIT_FILE_TOO_LARGE",
									]),
								},
							},
						},
						"415": unsupportedMediaTypeResponse,
						"429": rateLimitResponse,
						"500": internalErrorResponse,
						"501": {
							description: "File storage not configured",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("api_error", ["STORAGE_NOT_CONFIGURED"]),
								},
							},
						},
						"503": serviceUnavailableResponse,
					},
				}),
			},
		},
		async (ctx) => {
			const startedAt = realClock.now().getTime();
			const { id } = ctx.params;
			const storage = requireStorage(ctx);
			const benefit = await requireFileDownloadsBenefit(ctx, id);

			const request = ctx.request;
			if (!request) {
				throw new ApiError(
					"Upload request could not be read.",
					"UPLOAD_REQUEST_UNREADABLE",
					400,
				);
			}

			const requestType = request.headers.get("content-type") ?? "";
			if (
				requestType.split(";")[0]?.trim().toLowerCase() !==
				"multipart/form-data"
			) {
				throw new ApiError(
					requestType
						? `Content-Type "${requestType}" is not allowed. Allowed types: multipart/form-data`
						: "Content-Type is required. Allowed types: multipart/form-data",
					"UNSUPPORTED_MEDIA_TYPE",
					415,
				);
			}

			const rawLength = request.headers.get("content-length");
			const declaredLength =
				rawLength === null ? Number.NaN : Number(rawLength);
			if (!Number.isFinite(declaredLength) || declaredLength < 0) {
				throw new ApiError(
					"A Content-Length header is required for uploads.",
					"CONTENT_LENGTH_REQUIRED",
					411,
				);
			}
			if (declaredLength > MAX_BENEFIT_FILE_BYTES) {
				throw new ApiError(
					"File exceeds the maximum upload size.",
					"BENEFIT_FILE_TOO_LARGE",
					413,
				);
			}

			let form: FormData;
			try {
				form = await request.formData();
			} catch {
				throw new ApiError(
					"Expected a multipart/form-data upload with a `file` field.",
					"INVALID_MULTIPART_BODY",
					400,
				);
			}

			const file = form.get("file");
			if (!(file instanceof File)) {
				throw new ApiError(
					"Missing `file` field in the multipart upload.",
					"FILE_FIELD_REQUIRED",
					400,
				);
			}

			if (file.size > MAX_BENEFIT_FILE_BYTES) {
				throw new ApiError(
					"File exceeds the maximum upload size.",
					"BENEFIT_FILE_TOO_LARGE",
					413,
				);
			}

			const displayName = (file.name || "download").slice(0, 255);
			const keySegment = sanitizeFilename(file.name);
			const contentType = file.type || undefined;
			const body = new Uint8Array(await file.arrayBuffer());
			const storageKey = `benefits/${id}/${randomUUID()}/${keySegment}`;

			await storage.put({
				key: storageKey,
				body,
				contentType,
				contentLength: body.byteLength,
			});

			const { result: record } = await atomicStateChange(
				ctx.context.adapter,
				ctx.context.internalAdapter,
				{
					execute: () =>
						ctx.context.internalAdapter.createBenefitFile({
							benefit_id: id,
							storage_key: storageKey,
							filename: displayName,
							size: body.byteLength,
							content_type: contentType ?? null,
						}),
					event: () => benefitUpdatedEvent(ctx, benefit),
					afterEvent: async ({ result: created, event }) => {
						await ctx.context.internalAdapter.createAuditLog({
							action: AuditAction.CREATE,
							actor_type: AuditActor.API,
							object_type: "benefit_file",
							object_id: created.id,
							changes: { after: created },
							...auditContext(ctx, event.api_version),
						});
					},
				},
			);

			emitBenefitUpdated(ctx, benefit, "/benefits/:id/files", startedAt, 201);

			return ctx.json(record, { status: 201 });
		},
	);

export const listBenefitFiles = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/benefits/:id/files",
		{
			method: "GET",
			operationId: "listBenefitFiles",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			params: benefitRetrieveRequestSchema,
			query: benefitFileListSchema,
			metadata: {
				$Infer: { query: {} as BenefitFileListRequest },
				openapi: openapi({
					summary: "List benefit files",
					tags: ["Benefits"],
					description:
						"List the files attached to a FILE_DOWNLOADS benefit, newest first.",
					parameters: [
						{
							name: "limit",
							in: "query",
							required: false,
							schema: {
								type: "integer",
								minimum: 1,
								maximum: 100,
								default: 10,
							},
							description: "Number of files to return (1-100)",
						},
						{
							name: "starting_after",
							in: "query",
							required: false,
							schema: publicIdOpenApi("bfi"),
							description: startingAfterDescription,
						},
						{
							name: "ending_before",
							in: "query",
							required: false,
							schema: publicIdOpenApi("bfi"),
							description: endingBeforeDescription,
						},
					],
					responses: {
						"200": {
							description: "Benefit files retrieved",
							headers: { ...commonHeaders },
						},
						"400": {
							description:
								"Invalid path or query parameter, or the benefit is not a file downloads benefit",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema(
										"invalid_request_error",
										[
											"VALIDATION_ERROR",
											"INVALID_CURSOR",
											"BENEFIT_NOT_FILE_DOWNLOADS",
										],
										{ includeParam: true },
									),
								},
							},
						},
						"403": originForbiddenResponse,
						"404": {
							description: "Benefit not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"BENEFIT_NOT_FOUND",
									]),
								},
							},
						},
						"429": rateLimitResponse,
						"500": internalErrorResponse,
						"503": serviceUnavailableResponse,
					},
				}),
			},
		},
		async (ctx) => {
			const { id } = ctx.params;
			await requireFileDownloadsBenefit(ctx, id);
			const { limit, starting_after, ending_before } = ctx.query;
			const files = await ctx.context.internalAdapter.listBenefitFiles(
				id,
				limit,
				starting_after,
				ending_before,
			);
			return ctx.json(files, { status: 200 });
		},
	);

export const deleteBenefitFile = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/benefits/:id/files/:fileId",
		{
			method: "DELETE",
			operationId: "deleteBenefitFile",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.delete],
			params: benefitFileRetrieveRequestSchema,
			metadata: {
				openapi: openapi({
					summary: "Delete a benefit file",
					tags: ["Benefits"],
					description:
						"Delete a benefit file: removes the object from storage " +
						"(best-effort) and the `benefit_files` row.",
					responses: {
						"200": {
							description: "File deleted",
							headers: { ...commonHeaders },
						},
						"400": {
							description: "Invalid path parameter",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema(
										"invalid_request_error",
										["VALIDATION_ERROR"],
										{ includeParam: true },
									),
								},
							},
						},
						"403": originForbiddenResponse,
						"404": {
							description: "Benefit file not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"BENEFIT_FILE_NOT_FOUND",
									]),
								},
							},
						},
						"429": rateLimitResponse,
						"500": internalErrorResponse,
						"501": {
							description: "File storage not configured",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("api_error", ["STORAGE_NOT_CONFIGURED"]),
								},
							},
						},
						"503": serviceUnavailableResponse,
					},
				}),
			},
		},
		async (ctx) => {
			const startedAt = realClock.now().getTime();
			const { id, fileId } = ctx.params;
			const storage = requireStorage(ctx);

			const file =
				await ctx.context.internalAdapter.findBenefitFileById(fileId);
			if (!file || file.benefit_id !== id) {
				throw new ApiError(
					`File ${fileId} is not attached to benefit ${id}`,
					"BENEFIT_FILE_NOT_FOUND",
					404,
				);
			}

			// Best effort: deleting the row is what revokes access, so a bucket error must not strand it.
			try {
				await storage.delete(file.storage_key);
			} catch (error) {
				ctx.context.logger.logWarning(
					"Failed to delete benefit file object from storage; removing the row anyway.",
					{
						domain: "benefit",
						action: "file.storage_delete_failed",
						outcome: "degraded",
						error: {
							message: error instanceof Error ? error.message : String(error),
						},
					},
				);
			}

			const { result } = await atomicStateChange(
				ctx.context.adapter,
				ctx.context.internalAdapter,
				{
					execute: async () => {
						const removed =
							await ctx.context.internalAdapter.deleteBenefitFile(fileId);
						const benefit = removed
							? await ctx.context.internalAdapter.findBenefitById(id)
							: null;
						return { benefit };
					},
					event: ({ benefit }) =>
						benefit ? benefitUpdatedEvent(ctx, benefit) : null,
					afterEvent: async ({ event }) => {
						await ctx.context.internalAdapter.createAuditLog({
							action: AuditAction.DELETE,
							actor_type: AuditActor.API,
							object_type: "benefit_file",
							object_id: file.id,
							changes: { before: file },
							...auditContext(ctx, event.api_version),
						});
					},
				},
			);

			if (result.benefit) {
				emitBenefitUpdated(
					ctx,
					result.benefit,
					"/benefits/:id/files/:fileId",
					startedAt,
					200,
				);
			}

			return ctx.json(
				{ id: fileId, object: "benefit_file", deleted: true },
				{ status: 200 },
			);
		},
	);
