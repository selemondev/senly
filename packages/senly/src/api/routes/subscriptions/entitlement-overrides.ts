import { ApiError } from "@senly/errors";
import {
	AuditAction,
	AuditActor,
	EventsEnum,
	SubscriptionStatus,
} from "@senly/shared";

import { commonHeaders } from "@/core/api/constant";
import { requestIdMiddleware } from "@/core/api/middlewares/request-id";
import { versionMiddleware } from "@/core/api/middlewares/version";
import { emitEvent } from "@/core/api/utils/emit-events";
import { buildEventData } from "@/core/api/utils/event-schema";
import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import type { BetterCallOpenAPISchema } from "@/core/api/utils/openapi";
import { openapi, publicIdOpenApi } from "@/core/api/utils/openapi";
import {
	errorSchema,
	internalErrorResponse,
	rateLimitResponse,
	serviceUnavailableResponse,
} from "@/core/api/utils/openapi-responses";
import { runPostCommitEffects } from "@/core/api/utils/post-commit-effects";
import { atomicStateChange } from "@/core/atom/atomic-state-change";
import { emitCustomerStateChanged } from "@/core/benefits/state-changed";
import { realClock } from "@/core/context/clock";
import type { CreateEventInput } from "@/core/db/adapters/internal-adapter";
import type {
	EntitlementOverrideDeletedResponse,
	EntitlementOverrideListResponse,
	EntitlementOverrideResponse,
	EntitlementOverrideSetRequest,
	SubscriptionResponse,
} from "@/core/schemas";
import {
	entitlementOverrideParamsSchema,
	entitlementOverrideSetSchema,
	entitlementOverrideSubscriptionParamsSchema,
	MAX_ENTITLEMENT_LIMIT,
} from "@/core/schemas";
import type { RateLimiters } from "@/core/types/redis";

import { createPaymentEndpoint } from "../..";
import {
	auditContext,
	type BenefitRouteContext,
	requestMeta,
} from "../benefits/route-context";

const LIVE_STATUSES: readonly string[] = [
	SubscriptionStatus.ACTIVE,
	SubscriptionStatus.TRIALING,
	SubscriptionStatus.PAST_DUE,
	SubscriptionStatus.PAUSED,
];

const OVERRIDES_ROUTE = "/subscriptions/:id/entitlement_overrides";
const OVERRIDE_ROUTE = "/subscriptions/:id/entitlement_overrides/:key";

const overrideOpenApiSchema: BetterCallOpenAPISchema = {
	type: "object",
	properties: {
		id: publicIdOpenApi("eov"),
		object: { type: "string", enum: ["entitlement_override"] },
		subscription_id: publicIdOpenApi("sub"),
		customer_id: publicIdOpenApi("cus"),
		key: { type: "string", example: "seats" },
		limit: { type: "integer", minimum: 0, example: 25 },
		created_at: { type: "integer", description: "Unix timestamp" },
		updated_at: { type: "integer", description: "Unix timestamp" },
	},
	required: [
		"id",
		"object",
		"subscription_id",
		"customer_id",
		"key",
		"limit",
		"created_at",
		"updated_at",
	],
};

const subscriptionNotFoundResponse = {
	description: "Subscription not found",
	headers: { ...commonHeaders },
	content: {
		"application/json": {
			schema: errorSchema("invalid_request_error", ["SUBSCRIPTION_NOT_FOUND"]),
		},
	},
};

const commonErrorResponses = {
	"429": rateLimitResponse,
	"500": internalErrorResponse,
	"503": serviceUnavailableResponse,
};

const requireSubscription = async (
	ctx: BenefitRouteContext,
	subscriptionId: string,
): Promise<SubscriptionResponse> => {
	const subscription =
		await ctx.context.internalAdapter.findSubscriptionById(subscriptionId);
	if (!subscription) {
		throw new ApiError(
			`No subscription found with id: '${subscriptionId}'`,
			"SUBSCRIPTION_NOT_FOUND",
			404,
		);
	}
	return subscription;
};

const notLive = (subscriptionId: string, status: string) =>
	new ApiError(
		`Subscription '${subscriptionId}' is '${status}', and only ACTIVE, TRIALING, PAST_DUE or PAUSED subscriptions take limit overrides`,
		"ENTITLEMENT_OVERRIDE_SUBSCRIPTION_NOT_LIVE",
		409,
		{ status },
	);

const lockAndEmitStateChanged = async (
	ctx: BenefitRouteContext,
	subscription: SubscriptionResponse,
) => {
	const status = await ctx.context.internalAdapter.lockSubscription(
		subscription.id,
	);
	await emitCustomerStateChanged(
		{
			internalAdapter: ctx.context.internalAdapter,
			version: ctx.context.version,
			requestId: ctx.context.requestId,
		},
		subscription.customer_id,
	);
	return status;
};

const overrideEvent = (
	ctx: BenefitRouteContext,
	type:
		| EventsEnum.ENTITLEMENT_OVERRIDE_CREATED
		| EventsEnum.ENTITLEMENT_OVERRIDE_UPDATED
		| EventsEnum.ENTITLEMENT_OVERRIDE_DELETED,
	override: EntitlementOverrideResponse,
	previousLimit?: number,
): CreateEventInput => ({
	type,
	data:
		type === EventsEnum.ENTITLEMENT_OVERRIDE_UPDATED
			? {
					entitlement_override: override,
					previous_attributes: { limit: previousLimit },
				}
			: { entitlement_override: override },
	object_type: "entitlement_override",
	object_id: override.id,
	api_version: ctx.context.version,
	request_id: ctx.context.requestId,
	idempotency_key: generateEventIdempotencyKey(type, override.id),
});

export const setEntitlementOverride = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		OVERRIDES_ROUTE,
		{
			method: "POST",
			operationId: "setEntitlementOverride",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.create],
			params: entitlementOverrideSubscriptionParamsSchema,
			body: entitlementOverrideSetSchema,
			metadata: {
				$Infer: { body: {} as EntitlementOverrideSetRequest },
				openapi: openapi({
					summary: "Set a limit override",
					tags: ["Subscriptions"],
					description:
						"Sets the limit for one key on one subscription. The override replaces " +
						"the LIMIT benefits this subscription grants for that key, even when it " +
						"is lower. Customer state still takes the highest value across the " +
						"customer's other live grants. Setting a key that already has an " +
						"override replaces its limit and returns 200.",
					requestBody: {
						content: {
							"application/json": {
								schema: {
									type: "object",
									required: ["key", "limit"],
									properties: {
										key: {
											type: "string",
											maxLength: 255,
											example: "seats",
											description:
												"The LIMIT key, in lowercase letters, digits, hyphens and underscores.",
										},
										limit: {
											type: "integer",
											minimum: 0,
											maximum: MAX_ENTITLEMENT_LIMIT,
											example: 25,
										},
									},
								},
							},
						},
					},
					responses: {
						"200": {
							description: "Override replaced",
							headers: { ...commonHeaders },
							content: {
								"application/json": { schema: overrideOpenApiSchema },
							},
						},
						"201": {
							description: "Override created",
							headers: { ...commonHeaders },
							content: {
								"application/json": { schema: overrideOpenApiSchema },
							},
						},
						"409": {
							description: "Subscription is not live",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"ENTITLEMENT_OVERRIDE_SUBSCRIPTION_NOT_LIVE",
									]),
								},
							},
						},
						"404": subscriptionNotFoundResponse,
						...commonErrorResponses,
					},
				}),
			},
		},
		async (ctx) => {
			const startedAt = realClock.now().getTime();
			const { id } = ctx.params;
			const { key, limit } = ctx.body;
			const { internalAdapter } = ctx.context;

			const subscription = await requireSubscription(ctx, id);
			if (!LIVE_STATUSES.includes(subscription.status)) {
				throw notLive(id, subscription.status);
			}

			const { result, event } = await atomicStateChange(
				ctx.context.adapter,
				internalAdapter,
				{
					execute: async () => {
						const status = await lockAndEmitStateChanged(ctx, subscription);
						if (!status || !LIVE_STATUSES.includes(status)) {
							throw notLive(id, status ?? "missing");
						}
						const existing = await internalAdapter.findEntitlementOverride(
							id,
							key,
						);
						if (!existing) {
							return {
								override: await internalAdapter.createEntitlementOverride({
									subscription_id: id,
									customer_id: subscription.customer_id,
									key,
									limit,
								}),
								before: null,
							};
						}
						const updated =
							await internalAdapter.updateEntitlementOverrideLimit(
								existing.id,
								limit,
							);
						if (!updated) {
							throw new Error(`Override ${existing.id} vanished under lock`);
						}
						return { override: updated, before: existing };
					},
					event: ({ override, before }) =>
						before
							? overrideEvent(
									ctx,
									EventsEnum.ENTITLEMENT_OVERRIDE_UPDATED,
									override,
									before.limit,
								)
							: overrideEvent(
									ctx,
									EventsEnum.ENTITLEMENT_OVERRIDE_CREATED,
									override,
								),
					afterEvent: async ({ result: { override, before }, event }) => {
						await internalAdapter.createAuditLog({
							action: before ? AuditAction.UPDATE : AuditAction.CREATE,
							actor_type: AuditActor.API,
							object_type: "entitlement_override",
							object_id: override.id,
							changes: before
								? { before, after: override }
								: { after: override },
							...auditContext(ctx, event.api_version),
						});
					},
				},
			);

			const statusCode = result.before ? 200 : 201;
			await runPostCommitEffects(ctx, {
				event,
				scope: "entitlement_override.set",
				task: async () => {
					emitEvent(ctx.context, {
						type: result.before
							? "entitlement_override.updated"
							: "entitlement_override.created",
						data: buildEventData({
							domain: "entitlement_override",
							action: result.before ? "updated" : "created",
							resource: result.override,
							request: requestMeta(ctx, OVERRIDES_ROUTE, startedAt, statusCode),
						}),
					});
				},
			});

			return ctx.json(result.override, { status: statusCode });
		},
	);

export const listEntitlementOverrides = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		OVERRIDES_ROUTE,
		{
			method: "GET",
			operationId: "listEntitlementOverrides",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			params: entitlementOverrideSubscriptionParamsSchema,
			metadata: {
				openapi: openapi({
					summary: "List limit overrides",
					tags: ["Subscriptions"],
					description:
						"Lists every limit override on a subscription, ordered by key.",
					responses: {
						"200": {
							description: "The subscription's limit overrides",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: {
										type: "object",
										properties: {
											object: { type: "string", enum: ["list"] },
											data: { type: "array", items: overrideOpenApiSchema },
											has_more: { type: "boolean" },
											url: { type: "string" },
										},
										required: ["object", "data", "has_more", "url"],
									},
								},
							},
						},
						"404": subscriptionNotFoundResponse,
						...commonErrorResponses,
					},
				}),
			},
		},
		async (ctx) => {
			const { id } = ctx.params;
			await requireSubscription(ctx, id);
			const data =
				await ctx.context.internalAdapter.listEntitlementOverridesBySubscription(
					id,
				);
			const list: EntitlementOverrideListResponse = {
				object: "list",
				data,
				has_more: false,
				url: `/v1/subscriptions/${id}/entitlement_overrides`,
			};
			return ctx.json(list, { status: 200 });
		},
	);

export const deleteEntitlementOverride = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		OVERRIDE_ROUTE,
		{
			method: "DELETE",
			operationId: "deleteEntitlementOverride",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.delete],
			params: entitlementOverrideParamsSchema,
			metadata: {
				openapi: openapi({
					summary: "Delete a limit override",
					tags: ["Subscriptions"],
					description:
						"Deletes the override for one key. The subscription's LIMIT benefits " +
						"for that key apply again.",
					responses: {
						"200": {
							description: "Override deleted",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: {
										type: "object",
										properties: {
											id: publicIdOpenApi("eov"),
											object: {
												type: "string",
												enum: ["entitlement_override"],
											},
											deleted: { type: "boolean", enum: [true] },
										},
										required: ["id", "object", "deleted"],
									},
								},
							},
						},
						"404": {
							description: "Subscription or override not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"SUBSCRIPTION_NOT_FOUND",
										"ENTITLEMENT_OVERRIDE_NOT_FOUND",
									]),
								},
							},
						},
						...commonErrorResponses,
					},
				}),
			},
		},
		async (ctx) => {
			const startedAt = realClock.now().getTime();
			const { id, key } = ctx.params;
			const { internalAdapter } = ctx.context;
			const subscription = await requireSubscription(ctx, id);

			const { result, event } = await atomicStateChange(
				ctx.context.adapter,
				internalAdapter,
				{
					execute: async () => {
						await lockAndEmitStateChanged(ctx, subscription);
						const existing = await internalAdapter.findEntitlementOverride(
							id,
							key,
						);
						if (!existing) {
							throw new ApiError(
								`Subscription '${id}' has no override for key '${key}'`,
								"ENTITLEMENT_OVERRIDE_NOT_FOUND",
								404,
							);
						}
						await internalAdapter.deleteEntitlementOverride(existing.id);
						return existing;
					},
					event: (override) =>
						overrideEvent(
							ctx,
							EventsEnum.ENTITLEMENT_OVERRIDE_DELETED,
							override,
						),
					afterEvent: async ({ result: override, event }) => {
						await internalAdapter.createAuditLog({
							action: AuditAction.DELETE,
							actor_type: AuditActor.API,
							object_type: "entitlement_override",
							object_id: override.id,
							changes: { before: override },
							...auditContext(ctx, event.api_version),
						});
					},
				},
			);

			await runPostCommitEffects(ctx, {
				event,
				scope: "entitlement_override.delete",
				task: async () => {
					emitEvent(ctx.context, {
						type: "entitlement_override.deleted",
						data: buildEventData({
							domain: "entitlement_override",
							action: "deleted",
							resource: result,
							request: requestMeta(ctx, OVERRIDE_ROUTE, startedAt, 200),
						}),
					});
				},
			});

			const deleted: EntitlementOverrideDeletedResponse = {
				id: result.id,
				object: "entitlement_override",
				deleted: true,
			};
			return ctx.json(deleted, { status: 200 });
		},
	);
