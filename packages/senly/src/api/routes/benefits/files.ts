// Every endpoint returns 501 without a StorageAdapter, rather than accept an upload it could never serve.

import { ApiError } from "@senly/errors";
import { BenefitType } from "@senly/shared";
import { randomUUID } from "uncrypto";

import { commonHeaders } from "@/core/api/constant";
import { requestIdMiddleware } from "@/core/api/middlewares/request-id";
import { versionMiddleware } from "@/core/api/middlewares/version";
import { openapi } from "@/core/api/utils/openapi";
import {
	internalErrorResponse,
	rateLimitResponse,
	serviceUnavailableResponse,
} from "@/core/api/utils/openapi-responses";
import type { BenefitResponse } from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";
import type { RateLimiters } from "@/core/types/redis";
import type { StorageAdapter } from "@/core/types/storage";

import { createPaymentEndpoint } from "../..";

type FileRouteContext = {
	context: PaymentContext & { requestId?: string };
	request?: Request;
};

// `request.formData()` buffers the whole body in memory, so this caps memory per upload.
const MAX_BENEFIT_FILE_BYTES = 500 * 1024 * 1024;

// Strips directory parts and odd characters so a filename cannot inject path segments into the storage key.
const sanitizeFilename = (raw: string): string => {
	const base = (raw || "download").split(/[/\\]/).pop() ?? "download";
	const cleaned = base
		.replace(/[^a-zA-Z0-9._-]/g, "_")
		.replace(/^\.+/, "")
		.slice(0, 200);
	return cleaned.length > 0 ? cleaned : "download";
};

// Without `createSenly({ storage })` an upload would silently drop the bytes, so fail loud.
const requireStorage = (ctx: FileRouteContext): StorageAdapter => {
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
	ctx: FileRouteContext,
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
	// The versioned zod enum lacks FILE_DOWNLOADS but the DB enum has it, so compare as strings.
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
						"429": rateLimitResponse,
						"500": internalErrorResponse,
						"503": serviceUnavailableResponse,
					},
				}),
			},
		},
		async (ctx) => {
			const { id } = ctx.params;
			const storage = requireStorage(ctx);
			await requireFileDownloadsBenefit(ctx, id);

			// Multipart is not a JSON body, so it is parsed from the raw request here.
			const request = ctx.request;
			if (!request) {
				throw new ApiError(
					"Upload request could not be read.",
					"UPLOAD_REQUEST_UNREADABLE",
					400,
				);
			}

			// `formData()` buffers the whole body, so Content-Length is required to bound memory before parsing.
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

			// Content-Length may understate the real size.
			if (file.size > MAX_BENEFIT_FILE_BYTES) {
				throw new ApiError(
					"File exceeds the maximum upload size.",
					"BENEFIT_FILE_TOO_LARGE",
					413,
				);
			}

			// Only the storage-key segment is sanitized; the original name is kept for display.
			const displayName = (file.name || "download").slice(0, 255);
			const keySegment = sanitizeFilename(file.name);
			const contentType = file.type || undefined;
			const body = new Uint8Array(await file.arrayBuffer());
			// The UUID keeps keys unique when the same filename is uploaded twice.
			const storageKey = `benefits/${id}/${randomUUID()}/${keySegment}`;

			await storage.put({
				key: storageKey,
				body,
				contentType,
				contentLength: body.byteLength,
			});

			const record = await ctx.context.internalAdapter.createBenefitFile({
				benefit_id: id,
				storage_key: storageKey,
				filename: displayName,
				size: body.byteLength,
				content_type: contentType ?? null,
			});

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
			metadata: {
				openapi: openapi({
					summary: "List benefit files",
					tags: ["Benefits"],
					description: "List the files attached to a FILE_DOWNLOADS benefit.",
					responses: {
						"200": {
							description: "Benefit files retrieved",
							headers: { ...commonHeaders },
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
			const files =
				await ctx.context.internalAdapter.findBenefitFilesByBenefit(id);
			return ctx.json(
				{ object: "list", data: files, has_more: false },
				{ status: 200 },
			);
		},
	);

export const deleteBenefitFile = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/benefits/:id/files/:fileId",
		{
			method: "DELETE",
			operationId: "deleteBenefitFile",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.delete],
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
						"429": rateLimitResponse,
						"500": internalErrorResponse,
						"503": serviceUnavailableResponse,
					},
				}),
			},
		},
		async (ctx) => {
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

			await ctx.context.internalAdapter.deleteBenefitFile(fileId);

			return ctx.json(
				{ id: fileId, object: "benefit_file", deleted: true },
				{ status: 200 },
			);
		},
	);
