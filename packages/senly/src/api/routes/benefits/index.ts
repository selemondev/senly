import { isDeepStrictEqual } from "node:util";

import { ApiError } from "@senly/errors";

import type { RateLimiters } from "@/core/types/redis";

import { createPaymentEndpoint } from "../..";

export {
	deleteBenefitFile,
	listBenefitFiles,
	uploadBenefitFile,
} from "./files";

import { AuditAction, AuditActor, EventsEnum } from "@senly/shared";

import { commonHeaders } from "@/core/api/constant";
import { requestIdMiddleware } from "@/core/api/middlewares/request-id";
import { versionMiddleware } from "@/core/api/middlewares/version";
import { emitEvent } from "@/core/api/utils/emit-events";
import { buildEventData } from "@/core/api/utils/event-schema";
import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import { openapi } from "@/core/api/utils/openapi";
import { errorResponseOpenApi } from "@/core/api/utils/openapi-responses";
import { atomicStateChange } from "@/core/atom/atomic-state-change";
import { realClock } from "@/core/context/clock";
import { violatesConstraint } from "@/core/idempotency";
import { dispatchPluginValidateBenefit } from "@/core/plugins/run";
import type {
	BenefitCreateRequest,
	BenefitListRequest,
	BenefitResponse,
	BenefitUpdateRequest,
	ProductBenefitAttachRequest,
	ProductBenefitListRequest,
} from "@/core/schemas";
import {
	benefitCreateSchema,
	benefitListSchema,
	benefitPropertiesSchemaFor,
	benefitRetrieveRequestSchema,
	benefitUpdateSchema,
	productBenefitAttachSchema,
	productBenefitListSchema,
	productBenefitRequestSchema,
	productRetrieveRequestSchema,
} from "@/core/schemas";

import { auditContext, requestMeta } from "./route-context";

const isSlugConflict = (cause: unknown): boolean =>
	violatesConstraint(cause, "benefits_slug_idx");

const benefitResponseOpenApiSchema = {
	type: "object" as const,
	properties: {
		id: { type: "string" },
		object: { type: "string", enum: ["benefit"] },
		type: {
			type: "string",
			enum: [
				"CUSTOM",
				"CREDITS",
				"LICENSE_KEYS",
				"FEATURE_FLAG",
				"FILE_DOWNLOADS",
				"DISCORD",
				"GITHUB_REPOSITORY",
				"SLACK_CONNECT",
				"LIMIT",
			],
		},
		name: { type: "string" },
		slug: { type: "string" },
	},
};

export const createBenefit = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/benefits",
		{
			method: "POST",
			operationId: "createBenefit",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.create],
			body: benefitCreateSchema,
			metadata: {
				// SAFETY: $Infer is a compile-time phantom type marker read by better-call.
				$Infer: { body: {} as BenefitCreateRequest },
				openapi: openapi({
					summary: "Create a benefit",
					tags: ["Benefits"],
					description:
						"Create a benefit. `properties` are validated against the benefit " +
						"`type` (CUSTOM, CREDITS, LICENSE_KEYS, FEATURE_FLAG, FILE_DOWNLOADS, " +
						"DISCORD, GITHUB_REPOSITORY, SLACK_CONNECT, LIMIT). A LIMIT benefit " +
						"carries `{ key, limit }`, a whole number such as 5 seats or 10 projects.",
					responses: {
						"201": {
							description: "Benefit created",
							headers: { ...commonHeaders },
							content: {
								"application/json": { schema: benefitResponseOpenApiSchema },
							},
						},
						"409": errorResponseOpenApi(
							409,
							"A benefit with this slug already exists",
							["BENEFIT_SLUG_CONFLICT"],
						),
					},
				}),
			},
		},
		async (ctx) => {
			const startedAt = realClock.now().getTime();
			const { type, name, slug, description, properties, metadata } = ctx.body;

			await dispatchPluginValidateBenefit(ctx.context.plugins, {
				type,
				properties,
			});

			try {
				const { result } = await atomicStateChange(
					ctx.context.adapter,
					ctx.context.internalAdapter,
					{
						execute: () =>
							ctx.context.internalAdapter.createBenefit({
								type,
								name,
								slug,
								description,
								properties,
								metadata,
							}),
						event: (benefit) => ({
							type: EventsEnum.BENEFIT_CREATED,
							data: { benefit },
							object_type: "benefit",
							object_id: benefit.id,
							api_version: ctx.context.version,
							request_id: ctx.context.requestId,
							idempotency_key: generateEventIdempotencyKey(
								EventsEnum.BENEFIT_CREATED,
								benefit.id,
							),
						}),
						afterEvent: async ({ result: benefit, event }) => {
							await ctx.context.internalAdapter.createAuditLog({
								action: AuditAction.CREATE,
								actor_type: AuditActor.API,
								object_type: "benefit",
								object_id: benefit.id,
								changes: { after: benefit },
								...auditContext(ctx, event.api_version),
							});
						},
					},
				);

				emitEvent(ctx.context, {
					type: "benefit.created",
					data: buildEventData({
						domain: "benefit",
						action: "created",
						resource: result,
						request: requestMeta(ctx, "/benefits", startedAt, 201),
					}),
				});

				return ctx.json(result, { status: 201 });
			} catch (error) {
				if (isSlugConflict(error)) {
					throw new ApiError(
						`A benefit with slug '${slug}' already exists`,
						"BENEFIT_SLUG_CONFLICT",
						409,
					);
				}
				throw error;
			}
		},
	);

export const retrieveBenefit = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/benefits/:id",
		{
			method: "GET",
			operationId: "retrieveBenefit",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			params: benefitRetrieveRequestSchema,
			metadata: {
				openapi: openapi({
					summary: "Retrieve a benefit",
					tags: ["Benefits"],
					description: "Retrieve a benefit by its ID.",
					responses: {
						"200": {
							description: "Benefit retrieved",
							headers: { ...commonHeaders },
							content: {
								"application/json": { schema: benefitResponseOpenApiSchema },
							},
						},
						"404": errorResponseOpenApi(404, "Benefit not found", [
							"BENEFIT_NOT_FOUND",
						]),
					},
				}),
			},
		},
		async (ctx) => {
			const { id } = ctx.params;
			const benefit = await ctx.context.internalAdapter.findBenefitById(id);
			if (!benefit) {
				throw new ApiError(`Benefit ${id} not found`, "BENEFIT_NOT_FOUND", 404);
			}
			return ctx.json(benefit, { status: 200 });
		},
	);

export const listBenefits = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/benefits",
		{
			method: "GET",
			operationId: "listBenefits",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			query: benefitListSchema,
			metadata: {
				// SAFETY: $Infer is a compile-time phantom type marker read by better-call.
				$Infer: { query: {} as BenefitListRequest },
				openapi: openapi({
					summary: "List benefits",
					tags: ["Benefits"],
					description: "List benefits, filtered by type/active. Newest first.",
					responses: {
						"200": {
							description: "Benefits retrieved",
							headers: { ...commonHeaders },
						},
					},
				}),
			},
		},
		async (ctx) => {
			const { type, active, limit, starting_after, ending_before } = ctx.query;
			const result = await ctx.context.internalAdapter.listBenefits(
				limit,
				starting_after,
				ending_before,
				{ type, active },
			);
			return ctx.json(result, { status: 200 });
		},
	);

export const updateBenefit = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/benefits/:id",
		{
			method: "PUT",
			operationId: "updateBenefit",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.update],
			params: benefitRetrieveRequestSchema,
			body: benefitUpdateSchema,
			metadata: {
				// SAFETY: $Infer is a compile-time phantom type marker read by better-call.
				$Infer: { body: {} as BenefitUpdateRequest },
				openapi: openapi({
					summary: "Update a benefit",
					tags: ["Benefits"],
					description:
						"Update a benefit. `type` and `slug` are immutable; `properties` " +
						"are validated against the stored benefit type.",
					responses: {
						"200": {
							description: "Benefit updated",
							headers: { ...commonHeaders },
							content: {
								"application/json": { schema: benefitResponseOpenApiSchema },
							},
						},
						"400": errorResponseOpenApi(
							400,
							"Invalid request, or the request changes the benefit type or slug",
							["BENEFIT_SLUG_IMMUTABLE", "BENEFIT_TYPE_IMMUTABLE"],
						),
						"404": errorResponseOpenApi(404, "Benefit not found", [
							"BENEFIT_NOT_FOUND",
						]),
						"422": errorResponseOpenApi(
							422,
							"Benefit properties are invalid for its type",
							["BENEFIT_INVALID_PROPERTIES"],
						),
					},
				}),
			},
		},
		async (ctx) => {
			const startedAt = realClock.now().getTime();
			const { id } = ctx.params;
			const { name, description, properties, active, metadata, type, slug } =
				ctx.body;

			if (type !== undefined) {
				throw new ApiError(
					"A benefit's type cannot be changed",
					"BENEFIT_TYPE_IMMUTABLE",
					400,
				);
			}
			if (slug !== undefined) {
				throw new ApiError(
					"A benefit's slug cannot be changed",
					"BENEFIT_SLUG_IMMUTABLE",
					400,
				);
			}

			const existing = await ctx.context.internalAdapter.findBenefitById(id);
			if (!existing) {
				throw new ApiError(`Benefit ${id} not found`, "BENEFIT_NOT_FOUND", 404);
			}

			let validatedProperties: BenefitResponse["properties"] | undefined;
			if (properties !== undefined) {
				const schema = benefitPropertiesSchemaFor(existing.type);
				const parsed = schema.safeParse(properties);
				if (!parsed.success) {
					throw new ApiError(
						`Invalid properties for ${existing.type} benefit: ${parsed.error.issues
							.map((i) => i.message)
							.join(", ")}`,
						"BENEFIT_INVALID_PROPERTIES",
						422,
					);
				}
				validatedProperties = parsed.data;
				await dispatchPluginValidateBenefit(ctx.context.plugins, {
					type: existing.type,
					properties: validatedProperties,
				});
			}

			if (
				(name === undefined || name === existing.name) &&
				(description === undefined || description === existing.description) &&
				(validatedProperties === undefined ||
					isDeepStrictEqual(validatedProperties, existing.properties)) &&
				(active === undefined || active === existing.active) &&
				(metadata === undefined ||
					isDeepStrictEqual(metadata, existing.metadata))
			) {
				return ctx.json(existing, { status: 200 });
			}

			type BenefitUpdatePatch = Parameters<
				typeof ctx.context.internalAdapter.updateBenefit
			>[1];
			const updatePatch: BenefitUpdatePatch = {};
			if (name !== undefined) updatePatch.name = name;
			if (description !== undefined) updatePatch.description = description;
			if (validatedProperties !== undefined) {
				updatePatch.properties = validatedProperties;
			}
			if (active !== undefined) updatePatch.active = active;
			if (metadata !== undefined) updatePatch.metadata = metadata;

			const { result } = await atomicStateChange(
				ctx.context.adapter,
				ctx.context.internalAdapter,
				{
					execute: () =>
						ctx.context.internalAdapter.updateBenefit(id, updatePatch),
					event: (benefit) => ({
						type: EventsEnum.BENEFIT_UPDATED,
						data: { benefit, previous_attributes: existing },
						object_type: "benefit",
						object_id: benefit.id,
						api_version: ctx.context.version,
						request_id: ctx.context.requestId,
						idempotency_key: generateEventIdempotencyKey(
							EventsEnum.BENEFIT_UPDATED,
							benefit.id,
						),
					}),
					afterEvent: async ({ result: benefit, event }) => {
						await ctx.context.internalAdapter.createAuditLog({
							action: AuditAction.UPDATE,
							actor_type: AuditActor.API,
							object_type: "benefit",
							object_id: benefit.id,
							changes: { before: existing, after: benefit },
							...auditContext(ctx, event.api_version),
						});
					},
				},
			);

			emitEvent(ctx.context, {
				type: "benefit.updated",
				data: buildEventData({
					domain: "benefit",
					action: "updated",
					resource: result,
					request: requestMeta(ctx, "/benefits/:id", startedAt, 200),
				}),
			});

			return ctx.json(result, { status: 200 });
		},
	);

export const deleteBenefit = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/benefits/:id",
		{
			method: "DELETE",
			operationId: "deleteBenefit",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.delete],
			params: benefitRetrieveRequestSchema,
			metadata: {
				openapi: openapi({
					summary: "Delete a benefit",
					tags: ["Benefits"],
					description:
						"Soft-delete a benefit. Rejected while any grant is GRANTED; pending grants are revoked.",
					responses: {
						"200": {
							description: "Benefit deleted",
							headers: { ...commonHeaders },
						},
						"404": errorResponseOpenApi(404, "Benefit not found", [
							"BENEFIT_NOT_FOUND",
						]),
						"409": errorResponseOpenApi(
							409,
							"Conflicts with the current state",
							["BENEFIT_HAS_ACTIVE_GRANTS"],
						),
					},
				}),
			},
		},
		async (ctx) => {
			const startedAt = realClock.now().getTime();
			const { id } = ctx.params;

			const existing = await ctx.context.internalAdapter.findBenefitById(id);
			if (!existing) {
				throw new ApiError(`Benefit ${id} not found`, "BENEFIT_NOT_FOUND", 404);
			}

			const { result } = await atomicStateChange(
				ctx.context.adapter,
				ctx.context.internalAdapter,
				{
					execute: async () => {
						const deleted =
							await ctx.context.internalAdapter.softDeleteBenefit(id);
						if (!deleted) {
							throw new ApiError(
								`Benefit ${id} not found`,
								"BENEFIT_NOT_FOUND",
								404,
							);
						}
						const grantedCount =
							await ctx.context.internalAdapter.countGrantedGrantsForBenefit(
								id,
							);
						if (grantedCount > 0) {
							throw new ApiError(
								`Benefit ${id} has ${grantedCount} active grant(s) and cannot be deleted`,
								"BENEFIT_HAS_ACTIVE_GRANTS",
								409,
							);
						}
						await ctx.context.internalAdapter.revokeUngrantedGrantsForBenefit(
							id,
						);
						return deleted;
					},
					event: (benefit) => ({
						type: EventsEnum.BENEFIT_DELETED,
						data: {
							benefit: {
								id: benefit.id,
								object: "benefit" as const,
								deleted: true as const,
							},
						},
						object_type: "benefit",
						object_id: benefit.id,
						api_version: ctx.context.version,
						request_id: ctx.context.requestId,
						idempotency_key: generateEventIdempotencyKey(
							EventsEnum.BENEFIT_DELETED,
							id,
						),
					}),
					afterEvent: async ({ result: benefit, event }) => {
						await ctx.context.internalAdapter.createAuditLog({
							action: AuditAction.DELETE,
							actor_type: AuditActor.API,
							object_type: "benefit",
							object_id: benefit.id,
							changes: { before: existing },
							...auditContext(ctx, event.api_version),
						});
					},
				},
			);

			emitEvent(ctx.context, {
				type: "benefit.deleted",
				data: buildEventData({
					domain: "benefit",
					action: "deleted",
					resource: { id: result.id },
					request: requestMeta(ctx, "/benefits/:id", startedAt, 200),
				}),
			});

			return ctx.json(
				{ id: result.id, object: "benefit", deleted: true },
				{ status: 200 },
			);
		},
	);

export const attachProductBenefit = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/products/:id/benefits",
		{
			method: "POST",
			operationId: "attachProductBenefit",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.create],
			params: productRetrieveRequestSchema,
			body: productBenefitAttachSchema,
			metadata: {
				// SAFETY: $Infer is a compile-time phantom type marker read by better-call.
				$Infer: { body: {} as ProductBenefitAttachRequest },
				openapi: openapi({
					summary: "Attach a benefit to a product",
					tags: ["Benefits"],
					description: "Attach a benefit to a product.",
					responses: {
						"201": {
							description: "Benefit attached",
							headers: { ...commonHeaders },
						},
						"404": errorResponseOpenApi(404, "Benefit or product not found", [
							"BENEFIT_NOT_FOUND",
							"PRODUCT_NOT_FOUND",
						]),
						"409": errorResponseOpenApi(
							409,
							"Conflicts with the current state",
							["BENEFIT_ALREADY_ATTACHED"],
						),
					},
				}),
			},
		},
		async (ctx) => {
			const { id } = ctx.params;
			const { benefit_id } = ctx.body;

			const product = await ctx.context.internalAdapter.findProductById(id);
			if (!product) {
				throw new ApiError(`Product ${id} not found`, "PRODUCT_NOT_FOUND", 404);
			}
			const benefit =
				await ctx.context.internalAdapter.findBenefitById(benefit_id);
			if (!benefit) {
				throw new ApiError(
					`Benefit ${benefit_id} not found`,
					"BENEFIT_NOT_FOUND",
					404,
				);
			}

			const existing = await ctx.context.internalAdapter.findProductBenefit(
				id,
				benefit_id,
			);
			if (existing) {
				throw new ApiError(
					`Benefit ${benefit_id} is already attached to product ${id}`,
					"BENEFIT_ALREADY_ATTACHED",
					409,
				);
			}

			try {
				const result = await ctx.context.internalAdapter.attachProductBenefit(
					id,
					benefit_id,
				);
				return ctx.json(result, { status: 201 });
			} catch (error) {
				if (violatesConstraint(error, "product_benefits_product_benefit_idx")) {
					throw new ApiError(
						`Benefit ${benefit_id} is already attached to product ${id}`,
						"BENEFIT_ALREADY_ATTACHED",
						409,
					);
				}
				throw error;
			}
		},
	);

export const detachProductBenefit = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/products/:id/benefits/:benefitId",
		{
			method: "DELETE",
			operationId: "detachProductBenefit",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.delete],
			params: productBenefitRequestSchema,
			metadata: {
				openapi: openapi({
					summary: "Detach a benefit from a product",
					tags: ["Benefits"],
					description: "Detach a benefit from a product.",
					responses: {
						"200": {
							description: "Benefit detached",
							headers: { ...commonHeaders },
						},
						"404": errorResponseOpenApi(
							404,
							"Benefit not attached to the product",
							["BENEFIT_NOT_ATTACHED"],
						),
					},
				}),
			},
		},
		async (ctx) => {
			const { id, benefitId } = ctx.params;
			const detached = await ctx.context.internalAdapter.detachProductBenefit(
				id,
				benefitId,
			);
			if (!detached) {
				throw new ApiError(
					`Benefit ${benefitId} is not attached to product ${id}`,
					"BENEFIT_NOT_ATTACHED",
					404,
				);
			}
			return ctx.json(
				{
					id,
					benefit_id: benefitId,
					object: "product_benefit",
					detached: true,
				},
				{ status: 200 },
			);
		},
	);

export const listProductBenefits = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/products/:id/benefits",
		{
			method: "GET",
			operationId: "listProductBenefits",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			params: productRetrieveRequestSchema,
			query: productBenefitListSchema,
			metadata: {
				// SAFETY: $Infer is a compile-time phantom type marker read by better-call.
				$Infer: { query: {} as ProductBenefitListRequest },
				openapi: openapi({
					summary: "List product benefits",
					tags: ["Benefits"],
					description:
						"List the benefits attached to a product, most recently attached first.",
					responses: {
						"200": {
							description: "Product benefits retrieved",
							headers: { ...commonHeaders },
						},
						"404": errorResponseOpenApi(404, "Product not found", [
							"PRODUCT_NOT_FOUND",
						]),
					},
				}),
			},
		},
		async (ctx) => {
			const { id } = ctx.params;
			const product = await ctx.context.internalAdapter.findProductById(id);
			if (!product) {
				throw new ApiError(`Product ${id} not found`, "PRODUCT_NOT_FOUND", 404);
			}
			const { limit, starting_after, ending_before } = ctx.query;
			const result = await ctx.context.internalAdapter.listProductBenefits(
				id,
				limit,
				starting_after,
				ending_before,
			);
			return ctx.json(result, { status: 200 });
		},
	);
