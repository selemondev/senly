import { ApiError } from "@senly/errors";
import { agentIdentityLifecycle } from "@senly/machines/agent_identity/agent_identity.transition.machine";
import type { Currency } from "@senly/shared";
import {
	AgentIdentityStatus,
	AgentOrderStatus,
	AgentQuoteStatus,
	AuditAction,
	AuditActor,
	CheckoutSessionStatus,
	CheckoutSessionMode,
	EventsEnum,
	PaymentIntentStatus,
} from "@senly/shared";

import {
	assertActiveAgentIdentity,
	buildAgentQuoteSnapshot,
	evaluateAgentAuthorizationPolicy,
} from "@/core/agents/commerce";
import { expireAgentOrder as expireAgentOrderWithAudit } from "@/core/agents/order-expiry";
import {
	AGENT_ORDER_APPROVE_SOURCES,
	AGENT_ORDER_CANCEL_SOURCES,
	AGENT_ORDER_COMPLETE_SOURCES,
	AGENT_ORDER_CREATE_CHECKOUT_SOURCES,
	AGENT_ORDER_EXPIRE_SOURCES,
	AGENT_ORDER_REJECT_SOURCES,
	agentOrderApprovalWindowElapsed,
	canCreateAgentCheckoutSession,
	getAgentApprovalUpdate,
	getCanceledAgentOrderUpdate,
	getCheckoutCreatedAgentOrderUpdate,
	getCompletedAgentOrderUpdate,
	getInitialAgentOrderState,
	getRejectedAgentOrderUpdate,
} from "@/core/agents/order-state-machine";
import {
	commonHeaders,
	endingBeforeDescription,
	startingAfterDescription,
} from "@/core/api/constant";
import { requestIdMiddleware } from "@/core/api/middlewares/request-id";
import { versionMiddleware } from "@/core/api/middlewares/version";
import { emitEvent } from "@/core/api/utils/emit-events";
import type {
	SenlyApiEventMeta,
	SenlyRequestEventMeta,
} from "@/core/api/utils/event-schema";
import { buildEventData } from "@/core/api/utils/event-schema";
import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import {
	idempotencyKeyParameter,
	openapi,
	publicIdOpenApi,
} from "@/core/api/utils/openapi";
import {
	errorSchema,
	internalErrorResponse,
	originForbiddenResponse,
	rateLimitResponse,
	serviceUnavailableResponse,
	unsupportedMediaTypeResponse,
} from "@/core/api/utils/openapi-responses";
import { runPostCommitEffects } from "@/core/api/utils/post-commit-effects";
import { getDurationMs } from "@/core/api/utils/request-timing";
import { claimRouteIdempotencyKey } from "@/core/api/utils/route-idempotency";
import { atomicStateChange } from "@/core/atom/atomic-state-change";
import { expireOpenCheckoutSession } from "@/core/checkout/expire-session";
import type { CheckoutSubscriptionStart } from "@/core/checkout/subscription-checkout";
import {
	findCheckoutSubscriptionInvoiceDue,
	runCheckoutSubscriptionEffects,
	startCheckoutSubscription,
} from "@/core/checkout/subscription-checkout";
import { nowUnix, realClock, runWithClock } from "@/core/context/clock";
import { getAdapterOperations } from "@/core/db/hooks";
import { stripPrefix } from "@/core/db/utils";
import { readIdempotencyKey, violatesConstraint } from "@/core/idempotency";
import { resolveConfirm } from "@/core/payments/attempts/resolve-confirm";
import { refuseAmountOffStep } from "@/core/payments/money-scale";
import type {
	AgentAuthorizationPolicyCreateRequest,
	AgentAuthorizationPolicyListRequest,
	AgentAuthorizationPolicyResponse,
	AgentAuthorizationPolicyUpdateRequest,
	AgentIdentityCreateRequest,
	AgentIdentityListRequest,
	AgentIdentityResponse,
	AgentIdentityUpdateRequest,
	AgentOrderApprovalListRequest,
	AgentOrderApproveRequest,
	AgentOrderCreateCheckoutSessionRequest,
	AgentOrderCreateRequest,
	AgentOrderListRequest,
	AgentOrderRejectRequest,
	AgentQuoteCreateRequest,
	AgentQuoteListRequest,
	AgentQuoteResponse,
} from "@/core/schemas";
import {
	agentAuthorizationPolicyCreateRequestSchema,
	agentAuthorizationPolicyListRequestSchema,
	agentAuthorizationPolicyRetrieveRequestSchema,
	agentAuthorizationPolicyUpdateRequestSchema,
	agentIdentityCreateRequestSchema,
	agentIdentityListRequestSchema,
	agentIdentityRetrieveRequestSchema,
	agentIdentityUpdateRequestSchema,
	agentOrderApprovalListRequestSchema,
	agentOrderApproveRequestSchema,
	agentOrderCreateCheckoutSessionRequestSchema,
	agentOrderCreateRequestSchema,
	agentOrderListRequestSchema,
	agentOrderRejectRequestSchema,
	agentOrderRetrieveRequestSchema,
	agentQuoteCreateRequestSchema,
	agentQuoteListRequestSchema,
	agentQuoteRetrieveRequestSchema,
} from "@/core/schemas";
import { resolveRowClock } from "@/core/test-clocks/resolve-clock";
import type {
	AgentOrderRecord,
	AgentQuoteRecord,
	PaymentContext,
} from "@/core/types/context";
import type { RateLimiters } from "@/core/types/redis";
import { getAuditIpAddress } from "@/core/utils/request-ip";

import { createPaymentEndpoint } from "../..";
import { resolveCustomerClock } from "../customer-clock";

type AgentRouteContext = {
	context: PaymentContext & { requestId?: string };
	request?: Request;
};

const getAgentRequestMeta = (
	ctx: AgentRouteContext,
	route: string,
	startedAt: number,
	statusCode: number,
): SenlyRequestEventMeta => {
	return {
		requestId: ctx.context.requestId ?? null,
		method: ctx.request?.method ?? null,
		route,
		statusCode,
		durationMs: getDurationMs(startedAt),
		userAgent: ctx.request?.headers.get("user-agent") ?? null,
		forwardedFor: ctx.request?.headers.get("x-forwarded-for") ?? null,
		realIp: ctx.request?.headers.get("x-real-ip") ?? null,
	};
};

const getAgentApiEventMeta = (
	event?: {
		id: string;
		type: string;
		object_type?: string | null;
		object_id?: string | null;
		api_version?: string | null;
	} | null,
): SenlyApiEventMeta | null =>
	event
		? {
				id: event.id,
				type: event.type,
				objectType: event.object_type ?? null,
				objectId: event.object_id ?? null,
				apiVersion: event.api_version ?? null,
			}
		: null;

const createAgentAuditLog = async (
	ctx: AgentRouteContext,
	input: {
		action: AuditAction;
		object_type: string;
		object_id: string;
		changes: {
			before?: Record<string, unknown>;
			after?: Record<string, unknown>;
		};
		api_version?: string | null;
	},
) => {
	await ctx.context.internalAdapter.createAuditLog({
		action: input.action,
		actor_type: AuditActor.API,
		object_type: input.object_type,
		object_id: input.object_id,
		changes: input.changes,
		api_version: input.api_version ?? undefined,
		ip_address: getAuditIpAddress(ctx.request, ctx.context.options),
		user_agent: ctx.request?.headers.get("user-agent") ?? undefined,
		metadata: ctx.context.requestId
			? { request_id: ctx.context.requestId }
			: {},
	});
};

const expireAgentOrder = (ctx: AgentRouteContext, order: AgentOrderRecord) =>
	expireAgentOrderWithAudit(ctx.context, order, {
		actor_type: AuditActor.API,
		ip_address: getAuditIpAddress(ctx.request, ctx.context.options),
		user_agent: ctx.request?.headers.get("user-agent") ?? undefined,
	});

const IDEMPOTENCY_CONFLICT_CODES = [
	"IDEMPOTENCY_IN_PROGRESS",
	"IDEMPOTENCY_OWNERSHIP_LOST",
	"IDEMPOTENCY_RECORD_EXPIRED",
];

const idempotencyReuseResponse = {
	description: "Idempotency key reused with a different request",
	headers: { ...commonHeaders },
	content: {
		"application/json": {
			schema: errorSchema("invalid_request_error", ["IDEMPOTENCY_KEY_REUSE"]),
		},
	},
};

const claimAgentCreateIdempotency = async <TResponse>(
	ctx: Parameters<typeof claimRouteIdempotencyKey>[0],
	scope: string,
	request: unknown,
) =>
	readIdempotencyKey(ctx)
		? await claimRouteIdempotencyKey<TResponse>(ctx, { scope, request })
		: null;

export const createAgentIdentity = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/agents/identities",
		{
			method: "POST",
			operationId: "createAgentIdentity",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.create],
			body: agentIdentityCreateRequestSchema,
			metadata: {
				$Infer: { body: {} as AgentIdentityCreateRequest },
				openapi: openapi({
					summary: "Create an agent identity",
					tags: ["Agents"],
					description: "Create an agent identity.",
					parameters: [idempotencyKeyParameter(false)],
					responses: {
						"201": { description: "Created", headers: { ...commonHeaders } },
						"400": {
							description: "Invalid request body",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema(
										"invalid_request_error",
										[
											"VALIDATION_ERROR",
											"INVALID_JSON",
											"IDEMPOTENCY_KEY_TOO_LONG",
										],
										{ includeParam: true },
									),
								},
							},
						},
						"403": originForbiddenResponse,
						"409": {
							description:
								"Agent identity with this external ID already exists",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"AGENT_IDENTITY_ALREADY_EXISTS",
										...IDEMPOTENCY_CONFLICT_CODES,
									]),
								},
							},
						},
						"415": unsupportedMediaTypeResponse,
						"422": idempotencyReuseResponse,
						"429": rateLimitResponse,
						"500": internalErrorResponse,
						"503": serviceUnavailableResponse,
					},
				}),
			},
		},
		async (ctx) => {
			const startedAt = realClock.now().getTime();
			const route = "/agents/identities";
			const idempotency =
				await claimAgentCreateIdempotency<AgentIdentityResponse>(
					ctx,
					"agent_identity.create",
					ctx.body,
				);
			if (idempotency?.replay) {
				return ctx.json(idempotency.replay.body, {
					status: idempotency.replay.status ?? 201,
				});
			}
			try {
				const { result, event } = await atomicStateChange(
					ctx.context.adapter,
					ctx.context.internalAdapter,
					{
						execute: () =>
							ctx.context.internalAdapter.createAgentIdentity(ctx.body),
						event: (agentIdentity) => ({
							type: EventsEnum.AGENT_IDENTITY_CREATED,
							data: { agent_identity: agentIdentity },
							object_type: "agent_identity",
							object_id: agentIdentity.id,
							api_version: ctx.context.version,
							request_id: ctx.context.requestId,
							idempotency_key: generateEventIdempotencyKey(
								EventsEnum.AGENT_IDENTITY_CREATED,
								agentIdentity.id,
							),
						}),
						afterEvent: async ({ result, event }) => {
							await createAgentAuditLog(ctx, {
								action: AuditAction.CREATE,
								object_type: "agent_identity",
								object_id: result.id,
								changes: { after: result },
								api_version: event.api_version,
							});
							await idempotency?.complete(result, 201);
						},
					},
				);

				await runPostCommitEffects(ctx, {
					event,
					scope: "agent.identity.create",
					task: async () => {
						emitEvent(ctx.context, {
							type: "agent_identity.created",
							data: buildEventData({
								domain: "agent_identity",
								action: "created",
								resource: result,
								request: getAgentRequestMeta(ctx, route, startedAt, 201),
								apiEvent: getAgentApiEventMeta(event),
							}),
						});
					},
				});

				return ctx.json(result, { status: 201 });
			} catch (error) {
				throw idempotency ? await idempotency.fail(error) : error;
			}
		},
	);

export const retrieveAgentIdentity = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/agents/identities/:id",
		{
			method: "GET",
			operationId: "retrieveAgentIdentity",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			params: agentIdentityRetrieveRequestSchema,
			metadata: {
				openapi: openapi({
					summary: "Retrieve an agent identity",
					tags: ["Agents"],
					description: "Retrieve an agent identity by ID.",
					responses: {
						"200": {
							description: "Agent identity retrieved",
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
							description: "Agent identity not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"AGENT_IDENTITY_NOT_FOUND",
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
			const result = await ctx.context.internalAdapter.findAgentIdentityById(
				stripPrefix(ctx.params.id),
			);
			if (!result) {
				throw new ApiError(
					`Agent identity ${ctx.params.id} not found`,
					"AGENT_IDENTITY_NOT_FOUND",
					404,
				);
			}
			return ctx.json(result, { status: 200 });
		},
	);

export const updateAgentIdentity = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/agents/identities/:id",
		{
			method: "PATCH",
			operationId: "updateAgentIdentity",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.update],
			params: agentIdentityRetrieveRequestSchema,
			body: agentIdentityUpdateRequestSchema,
			metadata: {
				$Infer: { body: {} as AgentIdentityUpdateRequest },
				openapi: openapi({
					summary: "Update an agent identity",
					tags: ["Agents"],
					description: "Update an agent identity.",
					responses: {
						"200": {
							description: "Agent identity updated",
							headers: { ...commonHeaders },
						},
						"400": {
							description: "Invalid path parameter or request body",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema(
										"invalid_request_error",
										["VALIDATION_ERROR", "INVALID_JSON"],
										{ includeParam: true },
									),
								},
							},
						},
						"403": originForbiddenResponse,
						"404": {
							description: "Agent identity not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"AGENT_IDENTITY_NOT_FOUND",
									]),
								},
							},
						},
						"409": {
							description:
								"Agent identity with this external ID already exists",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"AGENT_IDENTITY_ALREADY_EXISTS",
									]),
								},
							},
						},
						"415": unsupportedMediaTypeResponse,
						"429": rateLimitResponse,
						"500": internalErrorResponse,
						"503": serviceUnavailableResponse,
					},
				}),
			},
		},
		async (ctx) => {
			const startedAt = realClock.now().getTime();
			const route = "/agents/identities/:id";
			const existing = await ctx.context.internalAdapter.findAgentIdentityById(
				stripPrefix(ctx.params.id),
			);
			if (!existing) {
				throw new ApiError(
					`Agent identity ${ctx.params.id} not found`,
					"AGENT_IDENTITY_NOT_FOUND",
					404,
				);
			}
			const update =
				ctx.body.status === undefined || ctx.body.status === existing.status
					? ctx.body
					: {
							...ctx.body,
							status: agentIdentityLifecycle.transition(existing.status, {
								type:
									ctx.body.status === AgentIdentityStatus.REVOKED
										? "REVOKE"
										: "REACTIVATE",
							}),
						};
			const { result, event } = await atomicStateChange(
				ctx.context.adapter,
				ctx.context.internalAdapter,
				{
					execute: () =>
						ctx.context.internalAdapter.updateAgentIdentity(
							stripPrefix(ctx.params.id),
							update,
						),
					event: (agentIdentity) => ({
						type: EventsEnum.AGENT_IDENTITY_UPDATED,
						data: {
							agent_identity: agentIdentity,
							previous_attributes: existing,
						},
						object_type: "agent_identity",
						object_id: stripPrefix(ctx.params.id),
						api_version: ctx.context.version,
						request_id: ctx.context.requestId,
						idempotency_key: generateEventIdempotencyKey(
							EventsEnum.AGENT_IDENTITY_UPDATED,
							stripPrefix(ctx.params.id),
						),
					}),

					afterEvent: async ({ result, event }) => {
						await createAgentAuditLog(ctx, {
							action: AuditAction.UPDATE,
							object_type: "agent_identity",
							object_id: result.id,
							changes: { before: existing, after: result },
							api_version: event.api_version,
						});
					},
				},
			);

			await runPostCommitEffects(ctx, {
				event,
				scope: "agent.identity.update",
				task: async () => {
					emitEvent(ctx.context, {
						type: "agent_identity.updated",
						data: buildEventData({
							domain: "agent_identity",
							action: "updated",
							resource: result,
							request: getAgentRequestMeta(ctx, route, startedAt, 200),
							apiEvent: getAgentApiEventMeta(event),
						}),
					});
				},
			});

			return ctx.json(result, { status: 200 });
		},
	);

export const listAgentIdentities = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/agents/identities",
		{
			method: "GET",
			operationId: "listAgentIdentities",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			query: agentIdentityListRequestSchema,
			metadata: {
				$Infer: { query: {} as AgentIdentityListRequest },
				openapi: openapi({
					summary: "List agent identities",
					tags: ["Agents"],
					description: "List agent identities, newest first.",
					parameters: [
						{
							name: "status",
							in: "query",
							required: false,
							schema: {
								type: "string",
								enum: Object.values(AgentIdentityStatus),
							},
							description: "Filter by identity status",
						},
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
							description: "Number of identities to return (1-100)",
						},
						{
							name: "starting_after",
							in: "query",
							required: false,
							schema: publicIdOpenApi("agi"),
							description: startingAfterDescription,
						},
						{
							name: "ending_before",
							in: "query",
							required: false,
							schema: publicIdOpenApi("agi"),
							description: endingBeforeDescription,
						},
					],
					responses: {
						"200": {
							description: "Agent identities listed",
							headers: { ...commonHeaders },
						},
						"400": {
							description: "Invalid query parameter",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema(
										"invalid_request_error",
										["VALIDATION_ERROR", "INVALID_CURSOR"],
										{ includeParam: true },
									),
								},
							},
						},
						"403": originForbiddenResponse,
						"429": rateLimitResponse,
						"500": internalErrorResponse,
						"503": serviceUnavailableResponse,
					},
				}),
			},
		},
		async (ctx) => {
			const result = await ctx.context.internalAdapter.listAgentIdentities(
				ctx.query.limit,
				ctx.query.starting_after,
				ctx.query.ending_before,
				{ status: ctx.query.status },
			);
			return ctx.json(result, { status: 200 });
		},
	);

export const createAgentAuthorizationPolicy = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/agents/policies",
		{
			method: "POST",
			operationId: "createAgentAuthorizationPolicy",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.create],
			body: agentAuthorizationPolicyCreateRequestSchema,
			metadata: {
				$Infer: { body: {} as AgentAuthorizationPolicyCreateRequest },
				openapi: openapi({
					summary: "Create an authorization policy",
					tags: ["Agents"],
					description: "Create an agent authorization policy.",
					parameters: [idempotencyKeyParameter(false)],
					responses: {
						"201": {
							description: "Agent authorization policy created",
							headers: { ...commonHeaders },
						},
						"400": {
							description: "Invalid request body",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema(
										"invalid_request_error",
										[
											"VALIDATION_ERROR",
											"INVALID_JSON",
											"IDEMPOTENCY_KEY_TOO_LONG",
										],
										{ includeParam: true },
									),
								},
							},
						},
						"403": originForbiddenResponse,
						"404": {
							description: "Agent identity not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"AGENT_IDENTITY_NOT_FOUND",
									]),
								},
							},
						},
						"409": {
							description: "Conflicts with the current state",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"AGENT_IDENTITY_NOT_ACTIVE",
										...IDEMPOTENCY_CONFLICT_CODES,
									]),
								},
							},
						},
						"415": unsupportedMediaTypeResponse,
						"422": idempotencyReuseResponse,
						"429": rateLimitResponse,
						"500": internalErrorResponse,
						"503": serviceUnavailableResponse,
					},
				}),
			},
		},
		async (ctx) => {
			const startedAt = realClock.now().getTime();
			const route = "/agents/policies";
			const idempotency =
				await claimAgentCreateIdempotency<AgentAuthorizationPolicyResponse>(
					ctx,
					"agent_authorization_policy.create",
					ctx.body,
				);
			if (idempotency?.replay) {
				return ctx.json(idempotency.replay.body, {
					status: idempotency.replay.status ?? 201,
				});
			}
			try {
				await assertActiveAgentIdentity(
					ctx.context,
					stripPrefix(ctx.body.agent_identity_id),
				);
				const { result, event } = await atomicStateChange(
					ctx.context.adapter,
					ctx.context.internalAdapter,
					{
						execute: () =>
							ctx.context.internalAdapter.createAgentAuthorizationPolicy({
								...ctx.body,
								agent_identity_id: stripPrefix(ctx.body.agent_identity_id),
							}),
						event: (policy) => ({
							type: EventsEnum.AGENT_AUTHORIZATION_POLICY_CREATED,
							data: { agent_authorization_policy: policy },
							object_type: "agent_authorization_policy",
							object_id: policy.id,
							api_version: ctx.context.version,
							request_id: ctx.context.requestId,
							idempotency_key: generateEventIdempotencyKey(
								EventsEnum.AGENT_AUTHORIZATION_POLICY_CREATED,
								policy.id,
							),
						}),
						afterEvent: async ({ result, event }) => {
							await createAgentAuditLog(ctx, {
								action: AuditAction.CREATE,
								object_type: "agent_authorization_policy",
								object_id: result.id,
								changes: { after: result },
								api_version: event.api_version,
							});
							await idempotency?.complete(result, 201);
						},
					},
				);

				await runPostCommitEffects(ctx, {
					event,
					scope: "agent.policy.create",
					task: async () => {
						emitEvent(ctx.context, {
							type: "agent_authorization_policy.created",
							data: buildEventData({
								domain: "agent_authorization_policy",
								action: "created",
								resource: result,
								request: getAgentRequestMeta(ctx, route, startedAt, 201),
								apiEvent: getAgentApiEventMeta(event),
							}),
						});
					},
				});

				return ctx.json(result, { status: 201 });
			} catch (error) {
				throw idempotency ? await idempotency.fail(error) : error;
			}
		},
	);

export const retrieveAgentAuthorizationPolicy = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/agents/policies/:id",
		{
			method: "GET",
			operationId: "retrieveAgentAuthorizationPolicy",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			params: agentAuthorizationPolicyRetrieveRequestSchema,
			metadata: {
				openapi: openapi({
					summary: "Retrieve an authorization policy",
					tags: ["Agents"],
					description: "Retrieve an agent authorization policy by ID.",
					responses: {
						"200": {
							description: "Agent authorization policy retrieved",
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
							description: "Agent authorization policy not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"AGENT_AUTHORIZATION_POLICY_NOT_FOUND",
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
			const result =
				await ctx.context.internalAdapter.findAgentAuthorizationPolicyById(
					stripPrefix(ctx.params.id),
				);
			if (!result) {
				throw new ApiError(
					`Agent authorization policy ${ctx.params.id} not found`,
					"AGENT_AUTHORIZATION_POLICY_NOT_FOUND",
					404,
				);
			}
			return ctx.json(result, { status: 200 });
		},
	);

export const updateAgentAuthorizationPolicy = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/agents/policies/:id",
		{
			method: "PATCH",
			operationId: "updateAgentAuthorizationPolicy",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.update],
			params: agentAuthorizationPolicyRetrieveRequestSchema,
			body: agentAuthorizationPolicyUpdateRequestSchema,
			metadata: {
				$Infer: { body: {} as AgentAuthorizationPolicyUpdateRequest },
				openapi: openapi({
					summary: "Update an authorization policy",
					tags: ["Agents"],
					description: "Update an agent authorization policy.",
					responses: {
						"200": {
							description: "Agent authorization policy updated",
							headers: { ...commonHeaders },
						},
						"400": {
							description: "Invalid path parameter or request body",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema(
										"invalid_request_error",
										["VALIDATION_ERROR", "INVALID_JSON"],
										{ includeParam: true },
									),
								},
							},
						},
						"403": originForbiddenResponse,
						"404": {
							description: "Agent authorization policy not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"AGENT_AUTHORIZATION_POLICY_NOT_FOUND",
									]),
								},
							},
						},
						"415": unsupportedMediaTypeResponse,
						"429": rateLimitResponse,
						"500": internalErrorResponse,
						"503": serviceUnavailableResponse,
					},
				}),
			},
		},
		async (ctx) => {
			const startedAt = realClock.now().getTime();
			const route = "/agents/policies/:id";
			const existing =
				await ctx.context.internalAdapter.findAgentAuthorizationPolicyById(
					stripPrefix(ctx.params.id),
				);
			if (!existing) {
				throw new ApiError(
					`Agent authorization policy ${ctx.params.id} not found`,
					"AGENT_AUTHORIZATION_POLICY_NOT_FOUND",
					404,
				);
			}
			const { result, event } = await atomicStateChange(
				ctx.context.adapter,
				ctx.context.internalAdapter,
				{
					execute: () =>
						ctx.context.internalAdapter.updateAgentAuthorizationPolicy(
							stripPrefix(ctx.params.id),
							ctx.body,
						),
					event: (policy) => ({
						type: EventsEnum.AGENT_AUTHORIZATION_POLICY_UPDATED,
						data: {
							agent_authorization_policy: policy,
							previous_attributes: existing,
						},
						object_type: "agent_authorization_policy",
						object_id: stripPrefix(ctx.params.id),
						api_version: ctx.context.version,
						request_id: ctx.context.requestId,
						idempotency_key: generateEventIdempotencyKey(
							EventsEnum.AGENT_AUTHORIZATION_POLICY_UPDATED,
							stripPrefix(ctx.params.id),
						),
					}),
					afterEvent: async ({ result, event }) => {
						await createAgentAuditLog(ctx, {
							action: AuditAction.UPDATE,
							object_type: "agent_authorization_policy",
							object_id: result.id,
							changes: { before: existing, after: result },
							api_version: event.api_version,
						});
					},
				},
			);

			await runPostCommitEffects(ctx, {
				event,
				scope: "agent.policy.update",
				task: async () => {
					emitEvent(ctx.context, {
						type: "agent_authorization_policy.updated",
						data: buildEventData({
							domain: "agent_authorization_policy",
							action: "updated",
							resource: result,
							request: getAgentRequestMeta(ctx, route, startedAt, 200),
							apiEvent: getAgentApiEventMeta(event),
						}),
					});
				},
			});

			return ctx.json(result, { status: 200 });
		},
	);

export const listAgentAuthorizationPolicies = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/agents/policies",
		{
			method: "GET",
			operationId: "listAgentAuthorizationPolicies",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			query: agentAuthorizationPolicyListRequestSchema,
			metadata: {
				$Infer: { query: {} as AgentAuthorizationPolicyListRequest },
				openapi: openapi({
					summary: "List authorization policies",
					tags: ["Agents"],
					description: "List agent authorization policies, newest first.",
					parameters: [
						{
							name: "agent_identity_id",
							in: "query",
							required: false,
							schema: publicIdOpenApi("agi"),
							description: "Filter by agent identity",
						},
						{
							name: "active",
							in: "query",
							required: false,
							schema: { type: "boolean" },
							description: "Filter by active status",
						},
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
							description: "Number of policies to return (1-100)",
						},
						{
							name: "starting_after",
							in: "query",
							required: false,
							schema: publicIdOpenApi("agp"),
							description: startingAfterDescription,
						},
						{
							name: "ending_before",
							in: "query",
							required: false,
							schema: publicIdOpenApi("agp"),
							description: endingBeforeDescription,
						},
					],
					responses: {
						"200": {
							description: "Agent authorization policies listed",
							headers: { ...commonHeaders },
						},
						"400": {
							description: "Invalid query parameter",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema(
										"invalid_request_error",
										["VALIDATION_ERROR", "INVALID_CURSOR"],
										{ includeParam: true },
									),
								},
							},
						},
						"403": originForbiddenResponse,
						"429": rateLimitResponse,
						"500": internalErrorResponse,
						"503": serviceUnavailableResponse,
					},
				}),
			},
		},
		async (ctx) => {
			const result =
				await ctx.context.internalAdapter.listAgentAuthorizationPolicies(
					ctx.query.limit,
					ctx.query.starting_after,
					ctx.query.ending_before,
					{
						agent_identity_id: ctx.query.agent_identity_id
							? stripPrefix(ctx.query.agent_identity_id)
							: undefined,
						active: ctx.query.active,
					},
				);
			return ctx.json(result, { status: 200 });
		},
	);

export const createAgentQuote = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/agents/quotes",
		{
			method: "POST",
			operationId: "createAgentQuote",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.create],
			body: agentQuoteCreateRequestSchema,
			metadata: {
				$Infer: { body: {} as AgentQuoteCreateRequest },
				openapi: openapi({
					summary: "Create an agent quote",
					tags: ["Agents"],
					description:
						"Create an agent quote for a customer under an authorization policy.",
					parameters: [idempotencyKeyParameter(false)],
					responses: {
						"201": {
							description: "Agent quote created",
							headers: { ...commonHeaders },
						},
						"400": {
							description:
								"Invalid request, the authorization policy refuses the quote, or the price cannot be quoted",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema(
										"invalid_request_error",
										[
											"VALIDATION_ERROR",
											"INVALID_JSON",
											"IDEMPOTENCY_KEY_TOO_LONG",
											"AGENT_AUTHORIZATION_POLICY_MISMATCH",
											"AGENT_AUTHORIZATION_POLICY_REQUIRED",
											"AGENT_COMMERCE_CURRENCY_NOT_SUPPORTED",
											"AGENT_COMMERCE_TRIAL_NOT_SUPPORTED",
											"PRICE_BILLING_INTERVAL_MISMATCH",
											"AGENT_POLICY_PROVIDER_NOT_ALLOWED",
											"CURRENCY_MISMATCH",
											"PRICE_NOT_ACTIVE",
											"PRODUCT_NOT_ACTIVE",
											"PRICE_NOT_QUOTABLE",
											"PRICE_TYPE_MISMATCH",
											"PRODUCT_TYPE_REQUIRED",
										],
										{ includeParam: true },
									),
								},
							},
						},
						"403": {
							description:
								"Request origin not trusted, or the quote total is above the policy maximum",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"AGENT_CURRENCY_NOT_AUTHORIZED",
										"AGENT_POLICY_MAX_AMOUNT_EXCEEDED",
										"REQUEST_ORIGIN_FORBIDDEN",
									]),
								},
							},
						},
						"404": {
							description:
								"Agent identity, authorization policy, customer, price or product not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"AGENT_AUTHORIZATION_POLICY_NOT_FOUND",
										"AGENT_IDENTITY_NOT_FOUND",
										"CUSTOMER_NOT_FOUND",
										"PRICE_NOT_FOUND",
										"PRODUCT_NOT_FOUND",
									]),
								},
							},
						},
						"409": {
							description: "Agent identity or authorization policy not active",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"AGENT_AUTHORIZATION_POLICY_INACTIVE",
										"AGENT_IDENTITY_NOT_ACTIVE",
										"SUBSCRIPTION_ITEM_DUPLICATE_PRICE",
										...IDEMPOTENCY_CONFLICT_CODES,
									]),
								},
							},
						},
						"415": unsupportedMediaTypeResponse,
						"422": idempotencyReuseResponse,
						"429": rateLimitResponse,
						"500": internalErrorResponse,
						"503": serviceUnavailableResponse,
					},
				}),
			},
		},
		async (ctx) => {
			const startedAt = realClock.now().getTime();
			const route = "/agents/quotes";
			const idempotency = await claimAgentCreateIdempotency<AgentQuoteResponse>(
				ctx,
				"agent_quote.create",
				ctx.body,
			);
			if (idempotency?.replay) {
				return ctx.json(idempotency.replay.body, {
					status: idempotency.replay.status ?? 201,
				});
			}
			try {
				await assertActiveAgentIdentity(
					ctx.context,
					stripPrefix(ctx.body.agent_identity_id),
				);

				const customer = await ctx.context.internalAdapter.findCustomerById(
					stripPrefix(ctx.body.customer_id),
				);
				if (!customer) {
					throw new ApiError(
						`Customer ${ctx.body.customer_id} not found`,
						"CUSTOMER_NOT_FOUND",
						404,
					);
				}
				return await runWithClock(
					await resolveRowClock(
						ctx.context.internalAdapter,
						customer.test_clock_id,
					),
					async () => {
						const policy =
							await ctx.context.internalAdapter.findAgentAuthorizationPolicyById(
								stripPrefix(ctx.body.authorization_policy_id),
							);
						if (!policy) {
							throw new ApiError(
								`Agent authorization policy ${ctx.body.authorization_policy_id} not found`,
								"AGENT_AUTHORIZATION_POLICY_NOT_FOUND",
								404,
							);
						}
						if (
							stripPrefix(policy.agent_identity_id) !==
							stripPrefix(ctx.body.agent_identity_id)
						) {
							throw new ApiError(
								`Agent authorization policy ${ctx.body.authorization_policy_id} does not belong to agent identity ${ctx.body.agent_identity_id}`,
								"AGENT_AUTHORIZATION_POLICY_MISMATCH",
								400,
							);
						}
						const provider = ctx.body.provider;

						const snapshot = await buildAgentQuoteSnapshot(
							ctx.context,
							ctx.body.line_items,
						);

						const policyLimits =
							await ctx.context.internalAdapter.findAgentAuthorizationPolicyLimits(
								stripPrefix(policy.id),
							);
						const policyDecision = evaluateAgentAuthorizationPolicy(
							{
								totalAmount: snapshot.totalAmount,
								currency: snapshot.currency,
								provider,
							},
							{ ...policy, limits: policyLimits },
						);

						const { result, event } = await atomicStateChange(
							ctx.context.adapter,
							ctx.context.internalAdapter,
							{
								execute: () =>
									ctx.context.internalAdapter.createAgentQuote({
										agent_identity_id: stripPrefix(ctx.body.agent_identity_id),
										authorization_policy_id: stripPrefix(
											ctx.body.authorization_policy_id,
										),
										customer_id: stripPrefix(ctx.body.customer_id),
										mode: snapshot.mode,
										currency: snapshot.currency,
										provider,
										total_amount: snapshot.totalAmount,
										approval_required: policyDecision.approvalRequired,
										line_items: snapshot.lineItems,
										expires_at:
											nowUnix() + (ctx.body.expires_in_minutes ?? 30) * 60,
										metadata: ctx.body.metadata,
									}),
								event: (agentQuote) => ({
									type: EventsEnum.AGENT_QUOTE_CREATED,
									data: { agent_quote: agentQuote },
									object_type: "agent_quote",
									object_id: agentQuote.id,
									api_version: ctx.context.version,
									request_id: ctx.context.requestId,
									idempotency_key: generateEventIdempotencyKey(
										EventsEnum.AGENT_QUOTE_CREATED,
										agentQuote.id,
									),
								}),
								afterEvent: async ({ result, event }) => {
									await createAgentAuditLog(ctx, {
										action: AuditAction.CREATE,
										object_type: "agent_quote",
										object_id: result.id,
										changes: { after: result },
										api_version: event.api_version,
									});
									await idempotency?.complete(result, 201);
								},
							},
						);

						await runPostCommitEffects(ctx, {
							event,
							scope: "agent.quote.create",
							task: async () => {
								emitEvent(ctx.context, {
									type: "agent_quote.created",
									data: buildEventData({
										domain: "agent_quote",
										action: "created",
										resource: result,
										request: getAgentRequestMeta(ctx, route, startedAt, 201),
										apiEvent: getAgentApiEventMeta(event),
									}),
								});
							},
						});

						return ctx.json(result, { status: 201 });
					},
				);
			} catch (error) {
				throw idempotency ? await idempotency.fail(error) : error;
			}
		},
	);

export const retrieveAgentQuote = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/agents/quotes/:id",
		{
			method: "GET",
			operationId: "retrieveAgentQuote",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			params: agentQuoteRetrieveRequestSchema,
			metadata: {
				openapi: openapi({
					summary: "Retrieve an agent quote",
					tags: ["Agents"],
					description: "Retrieve an agent quote by ID.",
					responses: {
						"200": {
							description: "Agent quote retrieved",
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
							description: "Agent quote not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"AGENT_QUOTE_NOT_FOUND",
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
			const result = await ctx.context.internalAdapter.findAgentQuoteById(
				stripPrefix(ctx.params.id),
			);
			if (!result) {
				throw new ApiError(
					`Agent quote ${ctx.params.id} not found`,
					"AGENT_QUOTE_NOT_FOUND",
					404,
				);
			}
			return ctx.json(result, { status: 200 });
		},
	);

export const listAgentQuotes = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/agents/quotes",
		{
			method: "GET",
			operationId: "listAgentQuotes",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			query: agentQuoteListRequestSchema,
			metadata: {
				$Infer: { query: {} as AgentQuoteListRequest },
				openapi: openapi({
					summary: "List agent quotes",
					tags: ["Agents"],
					description: "List agent quotes, newest first.",
					parameters: [
						{
							name: "agent_identity_id",
							in: "query",
							required: false,
							schema: publicIdOpenApi("agi"),
							description: "Filter by agent identity",
						},
						{
							name: "customer_id",
							in: "query",
							required: false,
							schema: publicIdOpenApi("cus"),
							description: "Filter by customer",
						},
						{
							name: "status",
							in: "query",
							required: false,
							schema: { type: "string", enum: Object.values(AgentQuoteStatus) },
							description: "Filter by quote status",
						},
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
							description: "Number of quotes to return (1-100)",
						},
						{
							name: "starting_after",
							in: "query",
							required: false,
							schema: publicIdOpenApi("agq"),
							description: startingAfterDescription,
						},
						{
							name: "ending_before",
							in: "query",
							required: false,
							schema: publicIdOpenApi("agq"),
							description: endingBeforeDescription,
						},
					],
					responses: {
						"200": {
							description: "Agent quotes listed",
							headers: { ...commonHeaders },
						},
						"400": {
							description: "Invalid query parameter",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema(
										"invalid_request_error",
										["VALIDATION_ERROR", "INVALID_CURSOR"],
										{ includeParam: true },
									),
								},
							},
						},
						"403": originForbiddenResponse,
						"429": rateLimitResponse,
						"500": internalErrorResponse,
						"503": serviceUnavailableResponse,
					},
				}),
			},
		},
		async (ctx) => {
			const result = await ctx.context.internalAdapter.listAgentQuotes(
				ctx.query.limit,
				ctx.query.starting_after,
				ctx.query.ending_before,
				{
					agent_identity_id: ctx.query.agent_identity_id
						? stripPrefix(ctx.query.agent_identity_id)
						: undefined,
					customer_id: ctx.query.customer_id
						? stripPrefix(ctx.query.customer_id)
						: undefined,
					status: ctx.query.status,
				},
			);
			return ctx.json(result, { status: 200 });
		},
	);

export const cancelAgentQuote = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/agents/quotes/:id/cancel",
		{
			method: "POST",
			operationId: "cancelAgentQuote",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.update],
			params: agentQuoteRetrieveRequestSchema,
			metadata: {
				$Infer: { body: {} },
				openapi: openapi({
					summary: "Cancel an agent quote",
					tags: ["Agents"],
					description:
						"Cancel an open agent quote so that no order can be placed from it. A repeated call on a canceled quote returns the quote.",
					responses: {
						"200": {
							description: "Agent quote canceled",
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
							description: "Agent quote not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"AGENT_QUOTE_NOT_FOUND",
									]),
								},
							},
						},
						"409": {
							description: "The quote is no longer open",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"AGENT_QUOTE_NOT_OPEN",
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
			const startedAt = realClock.now().getTime();
			const route = "/agents/quotes/:id/cancel";
			const quoteId = stripPrefix(ctx.params.id);
			const existing =
				await ctx.context.internalAdapter.findAgentQuoteById(quoteId);
			if (!existing) {
				throw new ApiError(
					`Agent quote ${ctx.params.id} not found`,
					"AGENT_QUOTE_NOT_FOUND",
					404,
				);
			}
			if (existing.status === AgentQuoteStatus.CANCELED) {
				return ctx.json(existing, { status: 200 });
			}

			const { result, event } = await atomicStateChange(
				ctx.context.adapter,
				ctx.context.internalAdapter,
				{
					execute: async () => {
						const canceled =
							await ctx.context.internalAdapter.cancelOpenAgentQuote(quoteId);
						if (!canceled) {
							throw new ApiError(
								`Agent quote ${ctx.params.id} is not open`,
								"AGENT_QUOTE_NOT_OPEN",
								409,
							);
						}
						return canceled;
					},
					event: (agentQuote) => ({
						type: EventsEnum.AGENT_QUOTE_UPDATED,
						data: {
							agent_quote: agentQuote,
							previous_attributes: { status: existing.status },
						},
						object_type: "agent_quote",
						object_id: quoteId,
						api_version: ctx.context.version,
						request_id: ctx.context.requestId,
						idempotency_key: generateEventIdempotencyKey(
							EventsEnum.AGENT_QUOTE_UPDATED,
							`${quoteId}:canceled`,
						),
					}),
					afterEvent: async ({ result: canceled, event }) => {
						await createAgentAuditLog(ctx, {
							action: AuditAction.UPDATE,
							object_type: "agent_quote",
							object_id: canceled.id,
							changes: { before: existing, after: canceled },
							api_version: event.api_version,
						});
					},
				},
			);

			await runPostCommitEffects(ctx, {
				event,
				scope: "agent.quote.cancel",
				task: async () => {
					emitEvent(ctx.context, {
						type: "agent_quote.updated",
						data: buildEventData({
							domain: "agent_quote",
							action: "updated",
							resource: result,
							request: getAgentRequestMeta(ctx, route, startedAt, 200),
							apiEvent: getAgentApiEventMeta(event),
						}),
					});
				},
			});

			return ctx.json(result, { status: 200 });
		},
	);

export const createAgentOrder = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/agents/orders",
		{
			method: "POST",
			operationId: "createAgentOrder",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.create],
			body: agentOrderCreateRequestSchema,
			metadata: {
				$Infer: { body: {} as AgentOrderCreateRequest },
				openapi: openapi({
					summary: "Create an agent order",
					tags: ["Agents"],
					description: "Create an agent order from an open agent quote.",
					responses: {
						"200": {
							description: "Agent order created",
							headers: { ...commonHeaders },
						},
						"400": {
							description:
								"Invalid request, or the authorization policy refuses the order",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema(
										"invalid_request_error",
										[
											"VALIDATION_ERROR",
											"INVALID_JSON",
											"AGENT_AUTHORIZATION_POLICY_REQUIRED",
											"AGENT_COMMERCE_CURRENCY_NOT_SUPPORTED",
											"AGENT_POLICY_PROVIDER_NOT_ALLOWED",
										],
										{ includeParam: true },
									),
								},
							},
						},
						"403": {
							description:
								"Request origin not trusted, or the order total is above the policy maximum",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"AGENT_CURRENCY_NOT_AUTHORIZED",
										"AGENT_POLICY_MAX_AMOUNT_EXCEEDED",
										"REQUEST_ORIGIN_FORBIDDEN",
									]),
								},
							},
						},
						"404": {
							description: "Agent quote not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"AGENT_IDENTITY_NOT_FOUND",
										"AGENT_QUOTE_NOT_FOUND",
									]),
								},
							},
						},
						"409": {
							description:
								"Agent identity or authorization policy not active, policy unavailable, or the quote expired or was already used",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"AGENT_AUTHORIZATION_POLICY_INACTIVE",
										"AGENT_AUTHORIZATION_POLICY_UNAVAILABLE",
										"AGENT_IDENTITY_NOT_ACTIVE",
										"AGENT_QUOTE_EXPIRED",
										"AGENT_QUOTE_NOT_OPEN",
									]),
								},
							},
						},
						"415": unsupportedMediaTypeResponse,
						"429": rateLimitResponse,
						"500": internalErrorResponse,
						"503": serviceUnavailableResponse,
					},
				}),
			},
		},
		async (ctx) => {
			const startedAt = realClock.now().getTime();
			const route = "/agents/orders";

			const quote = await ctx.context.internalAdapter.findAgentQuoteById(
				stripPrefix(ctx.body.quote_id),
			);

			if (!quote) {
				throw new ApiError(
					`Agent quote ${ctx.body.quote_id} not found`,
					"AGENT_QUOTE_NOT_FOUND",
					404,
				);
			}
			return await runWithClock(
				await resolveCustomerClock(
					ctx.context.internalAdapter,
					stripPrefix(quote.customer_id),
				),
				async () => {
					if (quote.status !== AgentQuoteStatus.OPEN) {
						if (quote.status === AgentQuoteStatus.ACCEPTED) {
							const existingOrder =
								await ctx.context.internalAdapter.findAgentOrderByQuoteId(
									stripPrefix(quote.id),
								);
							if (existingOrder) {
								return ctx.json(existingOrder, { status: 200 });
							}
						}

						throw new ApiError(
							`Agent quote ${ctx.body.quote_id} is not open`,
							"AGENT_QUOTE_NOT_OPEN",
							409,
						);
					}

					if (quote.expires_at <= nowUnix()) {
						const { result, event } = await atomicStateChange(
							ctx.context.adapter,
							ctx.context.internalAdapter,
							{
								execute: async () => {
									const expiredQuote =
										await ctx.context.internalAdapter.expireOpenAgentQuote(
											stripPrefix(quote.id),
										);

									if (!expiredQuote) {
										throw new ApiError(
											`Agent quote ${ctx.body.quote_id} is not open`,
											"AGENT_QUOTE_NOT_OPEN",
											409,
										);
									}

									return expiredQuote;
								},

								event: (agentQuote) => ({
									type: EventsEnum.AGENT_QUOTE_UPDATED,
									data: {
										agent_quote: agentQuote,
										previous_attributes: {
											status: quote.status,
										},
									},
									object_type: "agent_quote",
									object_id: stripPrefix(quote.id),
									api_version: ctx.context.version,
									request_id: ctx.context.requestId,
									idempotency_key: generateEventIdempotencyKey(
										EventsEnum.AGENT_QUOTE_UPDATED,
										stripPrefix(quote.id),
									),
								}),

								afterEvent: async ({ result, event }) => {
									await createAgentAuditLog(ctx, {
										action: AuditAction.UPDATE,
										object_type: "agent_quote",
										object_id: result.id,
										changes: {
											before: quote,
											after: result,
										},
										api_version: event.api_version,
									});
								},
							},
						);

						await runPostCommitEffects(ctx, {
							event,
							scope: "agent.quote.expire",
							task: async () => {
								emitEvent(ctx.context, {
									type: "agent_quote.updated",
									data: buildEventData({
										domain: "agent_quote",
										action: "updated",
										resource: result,
										request: getAgentRequestMeta(ctx, route, startedAt, 409),
										apiEvent: getAgentApiEventMeta(event),
									}),
								});
							},
						});

						throw new ApiError(
							`Agent quote ${ctx.body.quote_id} has expired`,
							"AGENT_QUOTE_EXPIRED",
							409,
						);
					}

					const initialOrderState = getInitialAgentOrderState();

					const {
						result: { order, created },
						event,
					} = await atomicStateChange<{
						order: Awaited<
							ReturnType<typeof ctx.context.internalAdapter.createAgentOrder>
						>;
						created: boolean;
						acceptedQuote: AgentQuoteRecord | null;
					}>(ctx.context.adapter, ctx.context.internalAdapter, {
						execute: async () => {
							await assertActiveAgentIdentity(
								ctx.context,
								stripPrefix(quote.agent_identity_id),
							);
							const orderPolicy =
								await ctx.context.internalAdapter.findAgentAuthorizationPolicyById(
									stripPrefix(quote.authorization_policy_id),
								);
							if (
								!orderPolicy ||
								stripPrefix(orderPolicy.agent_identity_id) !==
									stripPrefix(quote.agent_identity_id)
							) {
								throw new ApiError(
									`Agent authorization policy ${quote.authorization_policy_id} is unavailable for this agent`,
									"AGENT_AUTHORIZATION_POLICY_UNAVAILABLE",
									409,
									orderPolicy
										? {
												status: "OTHER_AGENT_IDENTITY",
												agent_identity_id: orderPolicy.agent_identity_id,
											}
										: { status: "NOT_FOUND" },
								);
							}
							const orderPolicyLimits =
								await ctx.context.internalAdapter.findAgentAuthorizationPolicyLimits(
									stripPrefix(orderPolicy.id),
								);
							evaluateAgentAuthorizationPolicy(
								{
									totalAmount: quote.total_amount,
									currency: quote.currency as Currency,
									provider: quote.provider,
								},
								{ ...orderPolicy, limits: orderPolicyLimits },
							);

							const acceptedQuote =
								await ctx.context.internalAdapter.acceptOpenAgentQuote(
									stripPrefix(quote.id),
								);

							if (!acceptedQuote) {
								const existingOrder =
									await ctx.context.internalAdapter.findAgentOrderByQuoteId(
										stripPrefix(quote.id),
									);

								if (existingOrder) {
									return {
										order: existingOrder,
										created: false,
										acceptedQuote: null,
									};
								}

								throw new ApiError(
									`Agent quote ${ctx.body.quote_id} is not open`,
									"AGENT_QUOTE_NOT_OPEN",
									409,
								);
							}

							return {
								order: await ctx.context.internalAdapter.createAgentOrder({
									quote_id: stripPrefix(acceptedQuote.id),
									agent_identity_id: stripPrefix(
										acceptedQuote.agent_identity_id,
									),
									authorization_policy_id: stripPrefix(
										acceptedQuote.authorization_policy_id,
									),
									customer_id: stripPrefix(acceptedQuote.customer_id),
									mode: acceptedQuote.mode,
									currency: acceptedQuote.currency,
									provider: acceptedQuote.provider,
									total_amount: acceptedQuote.total_amount,
									approval_required: acceptedQuote.approval_required,
									required_approvals: orderPolicy.required_approvals,
									approval_expires_at:
										nowUnix() + orderPolicy.approval_window_minutes * 60,
									status: initialOrderState.status,
									line_items: acceptedQuote.line_items,
									metadata: ctx.body.metadata,
								}),
								created: true,
								acceptedQuote,
							};
						},

						event: ({ order, created }) => {
							if (!created) return null;

							return {
								type: EventsEnum.AGENT_ORDER_CREATED,
								data: { agent_order: order },
								object_type: "agent_order",
								object_id: order.id,
								api_version: ctx.context.version,
								request_id: ctx.context.requestId,
								idempotency_key: generateEventIdempotencyKey(
									EventsEnum.AGENT_ORDER_CREATED,
									order.id,
								),
							};
						},

						afterEvent: async ({ result, event }) => {
							const { order, created, acceptedQuote } = result;

							if (!created || !acceptedQuote) return;

							const quoteEvent = await ctx.context.internalAdapter.createEvent({
								type: EventsEnum.AGENT_QUOTE_UPDATED,
								data: {
									agent_quote: acceptedQuote,
									previous_attributes: {
										status: quote.status,
									},
								},
								object_type: "agent_quote",
								object_id: stripPrefix(quote.id),
								api_version: ctx.context.version,
								request_id: ctx.context.requestId,
								idempotency_key: generateEventIdempotencyKey(
									EventsEnum.AGENT_QUOTE_UPDATED,
									stripPrefix(quote.id),
								),
							});

							await createAgentAuditLog(ctx, {
								action: AuditAction.UPDATE,
								object_type: "agent_quote",
								object_id: quote.id,
								changes: {
									before: quote,
									after: acceptedQuote,
								},
								api_version: quoteEvent.api_version,
							});

							await createAgentAuditLog(ctx, {
								action: AuditAction.CREATE,
								object_type: "agent_order",
								object_id: order.id,
								changes: { after: order },
								api_version: event.api_version,
							});
						},
					});

					if (created) {
						await runPostCommitEffects(ctx, {
							event,
							scope: "agent.order.create",
							task: async () => {
								emitEvent(ctx.context, {
									type: "agent_order.created",
									data: buildEventData({
										domain: "agent_order",
										action: "created",
										resource: order,
										request: getAgentRequestMeta(ctx, route, startedAt, 201),
										apiEvent: getAgentApiEventMeta(event),
									}),
								});
							},
						});
					}

					return ctx.json(order, { status: created ? 201 : 200 });
				},
			);
		},
	);
export const retrieveAgentOrder = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/agents/orders/:id",
		{
			method: "GET",
			operationId: "retrieveAgentOrder",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			params: agentOrderRetrieveRequestSchema,
			metadata: {
				openapi: openapi({
					summary: "Retrieve an agent order",
					tags: ["Agents"],
					description: "Retrieve an agent order by ID.",
					responses: {
						"200": {
							description: "Agent order retrieved",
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
							description: "Agent order not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"AGENT_ORDER_NOT_FOUND",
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
			const result = await ctx.context.internalAdapter.findAgentOrderById(
				stripPrefix(ctx.params.id),
			);
			if (!result) {
				throw new ApiError(
					`Agent order ${ctx.params.id} not found`,
					"AGENT_ORDER_NOT_FOUND",
					404,
				);
			}
			return ctx.json(result, { status: 200 });
		},
	);

export const listAgentOrders = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/agents/orders",
		{
			method: "GET",
			operationId: "listAgentOrders",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			query: agentOrderListRequestSchema,
			metadata: {
				$Infer: { query: {} as AgentOrderListRequest },
				openapi: openapi({
					summary: "List agent orders",
					tags: ["Agents"],
					description: "List agent orders, newest first.",
					parameters: [
						{
							name: "agent_identity_id",
							in: "query",
							required: false,
							schema: publicIdOpenApi("agi"),
							description: "Filter by agent identity",
						},
						{
							name: "customer_id",
							in: "query",
							required: false,
							schema: publicIdOpenApi("cus"),
							description: "Filter by customer",
						},
						{
							name: "status",
							in: "query",
							required: false,
							schema: { type: "string", enum: Object.values(AgentOrderStatus) },
							description: "Filter by order status",
						},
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
							description: "Number of orders to return (1-100)",
						},
						{
							name: "starting_after",
							in: "query",
							required: false,
							schema: publicIdOpenApi("ago"),
							description: startingAfterDescription,
						},
						{
							name: "ending_before",
							in: "query",
							required: false,
							schema: publicIdOpenApi("ago"),
							description: endingBeforeDescription,
						},
					],
					responses: {
						"200": {
							description: "Agent orders listed",
							headers: { ...commonHeaders },
						},
						"400": {
							description: "Invalid query parameter",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema(
										"invalid_request_error",
										["VALIDATION_ERROR", "INVALID_CURSOR"],
										{ includeParam: true },
									),
								},
							},
						},
						"403": originForbiddenResponse,
						"429": rateLimitResponse,
						"500": internalErrorResponse,
						"503": serviceUnavailableResponse,
					},
				}),
			},
		},
		async (ctx) => {
			const result = await ctx.context.internalAdapter.listAgentOrders(
				ctx.query.limit,
				ctx.query.starting_after,
				ctx.query.ending_before,
				{
					agent_identity_id: ctx.query.agent_identity_id
						? stripPrefix(ctx.query.agent_identity_id)
						: undefined,
					customer_id: ctx.query.customer_id
						? stripPrefix(ctx.query.customer_id)
						: undefined,
					status: ctx.query.status,
				},
			);
			return ctx.json(result, { status: 200 });
		},
	);

export const approveAgentOrder = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/agents/orders/:id/approve",
		{
			method: "POST",
			operationId: "approveAgentOrder",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.update],
			params: agentOrderRetrieveRequestSchema,
			body: agentOrderApproveRequestSchema,
			metadata: {
				$Infer: { body: {} as AgentOrderApproveRequest },
				openapi: openapi({
					summary: "Approve an agent order",
					tags: ["Agents"],
					description:
						"Record one human approval attestation. The host must authenticate and authorize the approver.",
					responses: {
						"200": {
							description: "Approval recorded",
							headers: { ...commonHeaders },
						},
						"400": {
							description: "Invalid path parameter or request body",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema(
										"invalid_request_error",
										["VALIDATION_ERROR", "INVALID_JSON"],
										{ includeParam: true },
									),
								},
							},
						},
						"403": originForbiddenResponse,
						"404": {
							description: "Agent order not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"AGENT_ORDER_NOT_FOUND",
									]),
								},
							},
						},
						"409": {
							description: "Conflicts with the current state",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"AGENT_ORDER_APPROVAL_EXPIRED",
										"AGENT_ORDER_APPROVAL_NOT_REQUIRED",
										"AGENT_ORDER_INVALID_STATE_TRANSITION",
									]),
								},
							},
						},
						"415": unsupportedMediaTypeResponse,
						"429": rateLimitResponse,
						"500": internalErrorResponse,
						"503": serviceUnavailableResponse,
					},
				}),
			},
		},
		async (ctx) => {
			const startedAt = realClock.now().getTime();
			const route = "/agents/orders/:id/approve";
			const orderId = stripPrefix(ctx.params.id);
			const existing =
				await ctx.context.internalAdapter.findAgentOrderById(orderId);
			if (!existing) {
				throw new ApiError(
					`Agent order ${ctx.params.id} not found`,
					"AGENT_ORDER_NOT_FOUND",
					404,
				);
			}
			return await runWithClock(
				await resolveCustomerClock(
					ctx.context.internalAdapter,
					stripPrefix(existing.customer_id),
				),
				async () => {
					const approvalNow = nowUnix();
					if (
						AGENT_ORDER_EXPIRE_SOURCES.includes(existing.status) &&
						agentOrderApprovalWindowElapsed(existing, approvalNow)
					) {
						await expireAgentOrder(ctx, existing);
						throw new ApiError(
							`Agent order ${ctx.params.id} approval window has expired`,
							"AGENT_ORDER_APPROVAL_EXPIRED",
							409,
						);
					}
					if (AGENT_ORDER_EXPIRE_SOURCES.includes(existing.status)) {
						const duplicate =
							await ctx.context.internalAdapter.findAgentOrderApprovalByApprover(
								orderId,
								ctx.body.approved_by_id,
							);
						if (duplicate) return ctx.json(existing, { status: 200 });
					}
					if (!AGENT_ORDER_APPROVE_SOURCES.includes(existing.status)) {
						throw new ApiError(
							`Agent order ${ctx.params.id} does not accept approvals`,
							"AGENT_ORDER_APPROVAL_NOT_REQUIRED",
							409,
						);
					}

					const approvalChange = await (async () => {
						try {
							return await atomicStateChange(
								ctx.context.adapter,
								ctx.context.internalAdapter,
								{
									execute: async () => {
										const lockedOrder =
											await ctx.context.internalAdapter.updateAgentOrderIfStatus(
												orderId,
												AGENT_ORDER_APPROVE_SOURCES,
												{ status: AgentOrderStatus.REQUIRES_APPROVAL },
											);
										if (!lockedOrder) {
											const currentOrder =
												await ctx.context.internalAdapter.findAgentOrderById(
													orderId,
												);
											const duplicate =
												await ctx.context.internalAdapter.findAgentOrderApprovalByApprover(
													orderId,
													ctx.body.approved_by_id,
												);
											if (currentOrder && duplicate) {
												return {
													order: currentOrder,
													approval: duplicate,
													created: false,
												};
											}
											throw new ApiError(
												`Agent order ${ctx.params.id} no longer accepts approvals`,
												"AGENT_ORDER_APPROVAL_NOT_REQUIRED",
												409,
											);
										}
										const lockedNow = nowUnix();
										if (
											agentOrderApprovalWindowElapsed(lockedOrder, lockedNow)
										) {
											throw new ApiError(
												`Agent order ${ctx.params.id} approval window has expired`,
												"AGENT_ORDER_APPROVAL_EXPIRED",
												409,
											);
										}

										const duplicate =
											await ctx.context.internalAdapter.findAgentOrderApprovalByApprover(
												orderId,
												ctx.body.approved_by_id,
											);
										if (duplicate) {
											return {
												order: lockedOrder,
												approval: duplicate,
												created: false,
											};
										}
										const approvalCommittedAt = nowUnix();
										if (
											agentOrderApprovalWindowElapsed(
												lockedOrder,
												approvalCommittedAt,
											)
										) {
											throw new ApiError(
												`Agent order ${ctx.params.id} approval window has expired`,
												"AGENT_ORDER_APPROVAL_EXPIRED",
												409,
											);
										}

										const recordedApproval =
											await ctx.context.internalAdapter.createAgentOrderApproval(
												{
													agent_order_id: orderId,
													approved_by_type: "human",
													approved_by_id: ctx.body.approved_by_id,
													metadata: ctx.body.metadata,
												},
											);
										const approvalCount =
											await ctx.context.internalAdapter.countAgentOrderApprovals(
												orderId,
											);
										const updatedOrder =
											await ctx.context.internalAdapter.updateAgentOrderIfStatus(
												orderId,
												AGENT_ORDER_APPROVE_SOURCES,
												getAgentApprovalUpdate(lockedOrder, {
													approval_count: approvalCount,
													approved_by_id: ctx.body.approved_by_id,
													approved_at: approvalCommittedAt,
												}),
												{ approval_expires_after: approvalCommittedAt },
											);
										if (!updatedOrder) {
											const currentOrder =
												await ctx.context.internalAdapter.findAgentOrderById(
													orderId,
												);
											if (
												currentOrder &&
												agentOrderApprovalWindowElapsed(currentOrder)
											) {
												throw new ApiError(
													`Agent order ${ctx.params.id} approval window has expired`,
													"AGENT_ORDER_APPROVAL_EXPIRED",
													409,
												);
											}
											throw new ApiError(
												`Agent order ${ctx.params.id} no longer accepts approvals`,
												"AGENT_ORDER_APPROVAL_NOT_REQUIRED",
												409,
											);
										}
										return {
											order: updatedOrder,
											approval: recordedApproval,
											created: true,
										};
									},
									event: ({
										order: updatedOrder,
										approval: recordedApproval,
										created,
									}) =>
										created
											? {
													type: EventsEnum.AGENT_ORDER_UPDATED,
													data: {
														agent_order: updatedOrder,
														approval: recordedApproval,
														previous_attributes: {
															status: existing.status,
															approval_count: existing.approval_count,
														},
													},
													object_type: "agent_order",
													object_id: orderId,
													api_version: ctx.context.version,
													request_id: ctx.context.requestId,
													idempotency_key: generateEventIdempotencyKey(
														EventsEnum.AGENT_ORDER_UPDATED,
														`${orderId}:approval:${stripPrefix(recordedApproval.id)}`,
													),
												}
											: null,
									afterEvent: async ({
										result: {
											order: updatedOrder,
											approval: recordedApproval,
											created: approvalCreated,
										},
										event,
									}) => {
										if (!approvalCreated) return;
										await createAgentAuditLog(ctx, {
											action: AuditAction.CREATE,
											object_type: "agent_order_approval",
											object_id: recordedApproval.id,
											changes: { after: recordedApproval },
											api_version: event.api_version,
										});
										await createAgentAuditLog(ctx, {
											action: AuditAction.UPDATE,
											object_type: "agent_order",
											object_id: updatedOrder.id,
											changes: { before: existing, after: updatedOrder },
											api_version: event.api_version,
										});
									},
								},
							);
						} catch (error) {
							if (
								error instanceof ApiError &&
								error.errorCode === "AGENT_ORDER_APPROVAL_EXPIRED"
							) {
								const currentOrder =
									await ctx.context.internalAdapter.findAgentOrderById(orderId);
								if (
									currentOrder &&
									AGENT_ORDER_EXPIRE_SOURCES.includes(currentOrder.status)
								) {
									await expireAgentOrder(ctx, currentOrder);
								}
							}
							throw error;
						}
					})();
					const {
						result: { order, created },
						event,
					} = approvalChange;

					if (created) {
						await runPostCommitEffects(ctx, {
							event,
							scope: "agent.order.approve",
							task: async () => {
								emitEvent(ctx.context, {
									type: "agent_order.updated",
									data: buildEventData({
										domain: "agent_order",
										action: "updated",
										resource: order,
										request: getAgentRequestMeta(ctx, route, startedAt, 200),
										apiEvent: getAgentApiEventMeta(event),
									}),
								});
							},
						});
					}

					return ctx.json(order, { status: 200 });
				},
			);
		},
	);

export const rejectAgentOrder = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/agents/orders/:id/reject",
		{
			method: "POST",
			operationId: "rejectAgentOrder",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.update],
			params: agentOrderRetrieveRequestSchema,
			body: agentOrderRejectRequestSchema,
			metadata: {
				$Infer: { body: {} as AgentOrderRejectRequest },
				openapi: openapi({
					summary: "Reject an agent order",
					tags: ["Agents"],
					description:
						"Record a human rejection before checkout creation. The host must authenticate and authorize the reviewer.",
					responses: {
						"200": {
							description: "Agent order rejected",
							headers: { ...commonHeaders },
						},
						"400": {
							description: "Invalid path parameter or request body",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema(
										"invalid_request_error",
										["VALIDATION_ERROR", "INVALID_JSON"],
										{ includeParam: true },
									),
								},
							},
						},
						"403": originForbiddenResponse,
						"404": {
							description: "Agent order not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"AGENT_ORDER_NOT_FOUND",
									]),
								},
							},
						},
						"409": {
							description: "Conflicts with the current state",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"AGENT_ORDER_APPROVAL_EXPIRED",
										"AGENT_ORDER_INVALID_STATE_TRANSITION",
										"AGENT_ORDER_REJECTION_NOT_ALLOWED",
									]),
								},
							},
						},
						"415": unsupportedMediaTypeResponse,
						"429": rateLimitResponse,
						"500": internalErrorResponse,
						"503": serviceUnavailableResponse,
					},
				}),
			},
		},
		async (ctx) => {
			const startedAt = realClock.now().getTime();
			const route = "/agents/orders/:id/reject";
			const orderId = stripPrefix(ctx.params.id);
			const existing =
				await ctx.context.internalAdapter.findAgentOrderById(orderId);
			if (!existing) {
				throw new ApiError(
					`Agent order ${ctx.params.id} not found`,
					"AGENT_ORDER_NOT_FOUND",
					404,
				);
			}
			return await runWithClock(
				await resolveCustomerClock(
					ctx.context.internalAdapter,
					stripPrefix(existing.customer_id),
				),
				async () => {
					if (
						AGENT_ORDER_EXPIRE_SOURCES.includes(existing.status) &&
						agentOrderApprovalWindowElapsed(existing)
					) {
						await expireAgentOrder(ctx, existing);
						throw new ApiError(
							`Agent order ${ctx.params.id} approval window has expired`,
							"AGENT_ORDER_APPROVAL_EXPIRED",
							409,
						);
					}
					if (
						existing.status === AgentOrderStatus.REJECTED &&
						existing.rejected_by_id === ctx.body.rejected_by_id &&
						existing.rejection_reason === ctx.body.reason
					) {
						return ctx.json(existing, { status: 200 });
					}
					if (!AGENT_ORDER_REJECT_SOURCES.includes(existing.status)) {
						throw new ApiError(
							`Agent order ${ctx.params.id} cannot be rejected in status ${existing.status}`,
							"AGENT_ORDER_REJECTION_NOT_ALLOWED",
							409,
						);
					}

					const rejectionChange = await (async () => {
						try {
							return await atomicStateChange(
								ctx.context.adapter,
								ctx.context.internalAdapter,
								{
									execute: async () => {
										const lockedOrder =
											await ctx.context.internalAdapter.updateAgentOrderIfStatus(
												orderId,
												[existing.status],
												{ status: existing.status },
											);
										if (!lockedOrder) {
											throw new ApiError(
												`Agent order ${ctx.params.id} changed before rejection`,
												"AGENT_ORDER_REJECTION_NOT_ALLOWED",
												409,
											);
										}
										const rejectionNow = nowUnix();
										if (
											agentOrderApprovalWindowElapsed(lockedOrder, rejectionNow)
										) {
											throw new ApiError(
												`Agent order ${ctx.params.id} approval window has expired`,
												"AGENT_ORDER_APPROVAL_EXPIRED",
												409,
											);
										}
										const rejected =
											await ctx.context.internalAdapter.updateAgentOrderIfStatus(
												orderId,
												[lockedOrder.status],
												getRejectedAgentOrderUpdate(lockedOrder, {
													rejected_by_id: ctx.body.rejected_by_id,
													reason: ctx.body.reason,
												}),
												{ approval_expires_after: rejectionNow },
											);
										if (!rejected) {
											const currentOrder =
												await ctx.context.internalAdapter.findAgentOrderById(
													orderId,
												);
											if (
												currentOrder &&
												agentOrderApprovalWindowElapsed(currentOrder)
											) {
												throw new ApiError(
													`Agent order ${ctx.params.id} approval window has expired`,
													"AGENT_ORDER_APPROVAL_EXPIRED",
													409,
												);
											}
											throw new ApiError(
												`Agent order ${ctx.params.id} can no longer be rejected`,
												"AGENT_ORDER_REJECTION_NOT_ALLOWED",
												409,
											);
										}
										return rejected;
									},
									event: (rejectedOrder) => ({
										type: EventsEnum.AGENT_ORDER_UPDATED,
										data: {
											agent_order: rejectedOrder,
											previous_attributes: { status: existing.status },
										},
										object_type: "agent_order",
										object_id: orderId,
										api_version: ctx.context.version,
										request_id: ctx.context.requestId,
										idempotency_key: generateEventIdempotencyKey(
											EventsEnum.AGENT_ORDER_UPDATED,
											`${orderId}:rejected`,
										),
									}),
									afterEvent: async ({ result: rejectedOrder, event }) => {
										await createAgentAuditLog(ctx, {
											action: AuditAction.UPDATE,
											object_type: "agent_order",
											object_id: rejectedOrder.id,
											changes: { before: existing, after: rejectedOrder },
											api_version: event.api_version,
										});
									},
								},
							);
						} catch (error) {
							if (
								error instanceof ApiError &&
								error.errorCode === "AGENT_ORDER_APPROVAL_EXPIRED"
							) {
								const currentOrder =
									await ctx.context.internalAdapter.findAgentOrderById(orderId);
								if (
									currentOrder &&
									AGENT_ORDER_EXPIRE_SOURCES.includes(currentOrder.status)
								) {
									await expireAgentOrder(ctx, currentOrder);
								}
							}
							throw error;
						}
					})();
					const { result, event } = rejectionChange;

					await runPostCommitEffects(ctx, {
						event,
						scope: "agent.order.reject",
						task: async () => {
							emitEvent(ctx.context, {
								type: "agent_order.updated",
								data: buildEventData({
									domain: "agent_order",
									action: "updated",
									resource: result,
									request: getAgentRequestMeta(ctx, route, startedAt, 200),
									apiEvent: getAgentApiEventMeta(event),
								}),
							});
						},
					});

					return ctx.json(result, { status: 200 });
				},
			);
		},
	);

export const cancelAgentOrder = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/agents/orders/:id/cancel",
		{
			method: "POST",
			operationId: "cancelAgentOrder",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.update],
			params: agentOrderRetrieveRequestSchema,
			metadata: {
				$Infer: { body: {} },
				openapi: openapi({
					summary: "Cancel an agent order",
					tags: ["Agents"],
					description:
						"Cancel an approved agent order or an order with an open checkout session before the buyer pays. A canceled order refuses new checkout sessions and its open checkout session expires. A repeated call on a canceled order returns the order.",
					responses: {
						"200": {
							description: "Agent order canceled",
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
							description: "Agent order not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"AGENT_ORDER_NOT_FOUND",
									]),
								},
							},
						},
						"409": {
							description:
								"The order is not in a cancelable status, its approval expired, or its payment is in progress or complete",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"AGENT_ORDER_APPROVAL_EXPIRED",
										"AGENT_ORDER_CANCELLATION_NOT_ALLOWED",
										"AGENT_ORDER_INVALID_STATE_TRANSITION",
										"AGENT_ORDER_PAYMENT_IN_PROGRESS",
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
			const startedAt = realClock.now().getTime();
			const route = "/agents/orders/:id/cancel";
			const orderId = stripPrefix(ctx.params.id);
			const existing =
				await ctx.context.internalAdapter.findAgentOrderById(orderId);
			if (!existing) {
				throw new ApiError(
					`Agent order ${ctx.params.id} not found`,
					"AGENT_ORDER_NOT_FOUND",
					404,
				);
			}
			return await runWithClock(
				await resolveCustomerClock(
					ctx.context.internalAdapter,
					stripPrefix(existing.customer_id),
				),
				async () => {
					if (existing.status === AgentOrderStatus.CANCELED) {
						return ctx.json(existing, { status: 200 });
					}
					if (
						AGENT_ORDER_EXPIRE_SOURCES.includes(existing.status) &&
						agentOrderApprovalWindowElapsed(existing)
					) {
						await expireAgentOrder(ctx, existing);
						throw new ApiError(
							`Agent order ${ctx.params.id} approval window has expired`,
							"AGENT_ORDER_APPROVAL_EXPIRED",
							409,
						);
					}
					if (!AGENT_ORDER_CANCEL_SOURCES.includes(existing.status)) {
						throw new ApiError(
							`Agent order ${ctx.params.id} cannot be canceled in status ${existing.status}`,
							"AGENT_ORDER_CANCELLATION_NOT_ALLOWED",
							409,
						);
					}

					const sessionId = existing.checkout_session_id
						? stripPrefix(existing.checkout_session_id)
						: null;
					const openSession = sessionId
						? await ctx.context.internalAdapter.findCheckoutSessionById(
								sessionId,
							)
						: null;
					if (openSession?.status === CheckoutSessionStatus.COMPLETE) {
						throw new ApiError(
							`Agent order ${ctx.params.id} is already paid`,
							"AGENT_ORDER_CANCELLATION_NOT_ALLOWED",
							409,
						);
					}
					if (sessionId && openSession?.status === CheckoutSessionStatus.OPEN) {
						try {
							await expireOpenCheckoutSession(
								ctx.context,
								sessionId,
								AuditActor.API,
							);
						} catch (error) {
							if (
								error instanceof ApiError &&
								error.errorCode === "PAYMENT_IN_PROGRESS"
							) {
								throw new ApiError(
									`Agent order ${ctx.params.id} has a payment in progress and cannot be canceled`,
									"AGENT_ORDER_PAYMENT_IN_PROGRESS",
									409,
								);
							}
							if (
								!(
									error instanceof ApiError &&
									error.errorCode === "SESSION_NOT_OPEN"
								)
							) {
								throw error;
							}
						}
					}

					const { result, event } = await atomicStateChange(
						ctx.context.adapter,
						ctx.context.internalAdapter,
						{
							execute: async () => {
								const lockedOrder =
									await ctx.context.internalAdapter.updateAgentOrderIfStatus(
										orderId,
										[existing.status],
										{ status: existing.status },
									);
								if (!lockedOrder) {
									throw new ApiError(
										`Agent order ${ctx.params.id} changed before cancellation`,
										"AGENT_ORDER_CANCELLATION_NOT_ALLOWED",
										409,
									);
								}
								const currentSession =
									await ctx.context.internalAdapter.findCheckoutSessionByAgentOrderId(
										orderId,
									);
								if (
									currentSession &&
									currentSession.status !== CheckoutSessionStatus.EXPIRED
								) {
									throw new ApiError(
										`Agent order ${ctx.params.id} has a checkout session that is not expired`,
										"AGENT_ORDER_CANCELLATION_NOT_ALLOWED",
										409,
									);
								}
								const canceled =
									await ctx.context.internalAdapter.updateAgentOrderIfStatus(
										orderId,
										AGENT_ORDER_CANCEL_SOURCES,
										getCanceledAgentOrderUpdate(lockedOrder),
									);
								if (!canceled) {
									throw new ApiError(
										`Agent order ${ctx.params.id} can no longer be canceled`,
										"AGENT_ORDER_CANCELLATION_NOT_ALLOWED",
										409,
									);
								}
								return canceled;
							},
							event: (canceledOrder) => ({
								type: EventsEnum.AGENT_ORDER_UPDATED,
								data: {
									agent_order: canceledOrder,
									previous_attributes: { status: existing.status },
								},
								object_type: "agent_order",
								object_id: orderId,
								api_version: ctx.context.version,
								request_id: ctx.context.requestId,
								idempotency_key: generateEventIdempotencyKey(
									EventsEnum.AGENT_ORDER_UPDATED,
									`${orderId}:canceled`,
								),
							}),
							afterEvent: async ({ result: canceledOrder, event }) => {
								await createAgentAuditLog(ctx, {
									action: AuditAction.UPDATE,
									object_type: "agent_order",
									object_id: canceledOrder.id,
									changes: { before: existing, after: canceledOrder },
									api_version: event.api_version,
								});
							},
						},
					);

					await runPostCommitEffects(ctx, {
						event,
						scope: "agent.order.cancel",
						task: async () => {
							emitEvent(ctx.context, {
								type: "agent_order.updated",
								data: buildEventData({
									domain: "agent_order",
									action: "updated",
									resource: result,
									request: getAgentRequestMeta(ctx, route, startedAt, 200),
									apiEvent: getAgentApiEventMeta(event),
								}),
							});
						},
					});

					return ctx.json(result, { status: 200 });
				},
			);
		},
	);

export const listAgentOrderApprovals = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/agents/orders/:id/approvals",
		{
			method: "GET",
			operationId: "listAgentOrderApprovals",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			params: agentOrderRetrieveRequestSchema,
			query: agentOrderApprovalListRequestSchema,
			metadata: {
				$Infer: { query: {} as AgentOrderApprovalListRequest },
				openapi: openapi({
					summary: "List agent order approvals",
					tags: ["Agents"],
					description:
						"List the human approval attestations recorded for an agent order, newest first.",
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
							description: "Number of approvals to return (1-100)",
						},
						{
							name: "starting_after",
							in: "query",
							required: false,
							schema: publicIdOpenApi("aga"),
							description: startingAfterDescription,
						},
						{
							name: "ending_before",
							in: "query",
							required: false,
							schema: publicIdOpenApi("aga"),
							description: endingBeforeDescription,
						},
					],
					responses: {
						"200": {
							description: "Agent order approvals listed",
							headers: { ...commonHeaders },
						},
						"400": {
							description: "Invalid path parameter or query parameter",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema(
										"invalid_request_error",
										["VALIDATION_ERROR", "INVALID_CURSOR"],
										{ includeParam: true },
									),
								},
							},
						},
						"403": originForbiddenResponse,
						"404": {
							description: "Agent order not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"AGENT_ORDER_NOT_FOUND",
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
			const orderId = stripPrefix(ctx.params.id);
			const order =
				await ctx.context.internalAdapter.findAgentOrderById(orderId);
			if (!order) {
				throw new ApiError(
					`Agent order ${ctx.params.id} not found`,
					"AGENT_ORDER_NOT_FOUND",
					404,
				);
			}
			const { limit, starting_after, ending_before } = ctx.query;
			const result = await ctx.context.internalAdapter.listAgentOrderApprovals(
				orderId,
				limit,
				starting_after,
				ending_before,
			);
			return ctx.json(result, { status: 200 });
		},
	);

export const createAgentOrderCheckoutSession = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/agents/orders/:id/checkout_session",
		{
			method: "POST",
			operationId: "createAgentOrderCheckoutSession",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.create],
			params: agentOrderRetrieveRequestSchema,
			body: agentOrderCreateCheckoutSessionRequestSchema,
			metadata: {
				$Infer: { body: {} as AgentOrderCreateCheckoutSessionRequest },
				openapi: openapi({
					summary: "Create an order checkout session",
					tags: ["Agents"],
					description: "Create a checkout session for an approved agent order.",
					responses: {
						"200": {
							description: "Checkout session created",
							headers: { ...commonHeaders },
						},
						"400": {
							description:
								"Invalid request, the authorization policy refuses the payment, a payment method or provider mismatch, a payment method inactive on this server, or an order total not in whole shillings or above the M-PESA limit",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema(
										"invalid_request_error",
										[
											"VALIDATION_ERROR",
											"INVALID_JSON",
											"AGENT_AUTHORIZATION_POLICY_REQUIRED",
											"AGENT_COMMERCE_CURRENCY_NOT_SUPPORTED",
											"AGENT_ORDER_PAYMENT_METHOD_REQUIRED",
											"AGENT_ORDER_PROVIDER_MISMATCH",
											"AGENT_POLICY_PROVIDER_NOT_ALLOWED",
											"INVALID_AMOUNT",
											"PAYMENT_AMOUNT_EXCEEDS_LIMIT",
											"PAYMENT_METHOD_MISMATCH",
											"PAYMENT_METHOD_INACTIVE",
										],
										{ includeParam: true },
									),
								},
							},
						},
						"403": {
							description:
								"Request origin not trusted, or the order total is above the policy maximum",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"AGENT_CURRENCY_NOT_AUTHORIZED",
										"AGENT_POLICY_MAX_AMOUNT_EXCEEDED",
										"REQUEST_ORIGIN_FORBIDDEN",
									]),
								},
							},
						},
						"404": {
							description: "Agent order, customer, or payment method not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"AGENT_IDENTITY_NOT_FOUND",
										"AGENT_ORDER_NOT_FOUND",
										"CUSTOMER_NOT_FOUND",
										"PAYMENT_METHOD_NOT_FOUND",
									]),
								},
							},
						},
						"409": {
							description:
								"Agent order not approved, approval expired, payment in progress or already succeeded, or the agent identity or policy is not active",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"AGENT_AUTHORIZATION_POLICY_INACTIVE",
										"AGENT_IDENTITY_NOT_ACTIVE",
										"AGENT_ORDER_APPROVAL_EXPIRED",
										"AGENT_ORDER_INVALID_STATE_TRANSITION",
										"AGENT_ORDER_NOT_APPROVED",
										"AGENT_ORDER_PAYMENT_ALREADY_SUCCEEDED",
										"AGENT_ORDER_PAYMENT_CANCELLATION_UNVERIFIED",
										"AGENT_ORDER_PAYMENT_IN_PROGRESS",
										"AGENT_ORDER_PAYMENT_REQUIRES_CANCELLATION",
									]),
								},
							},
						},
						"415": unsupportedMediaTypeResponse,
						"429": rateLimitResponse,
						"500": internalErrorResponse,
						"503": serviceUnavailableResponse,
					},
				}),
			},
		},
		async (ctx) => {
			const startedAt = realClock.now().getTime();
			const route = "/agents/orders/:id/checkout_session";

			const order = await ctx.context.internalAdapter.findAgentOrderById(
				stripPrefix(ctx.params.id),
			);

			if (!order) {
				throw new ApiError(
					`Agent order ${ctx.params.id} not found`,
					"AGENT_ORDER_NOT_FOUND",
					404,
				);
			}
			return await runWithClock(
				await resolveCustomerClock(
					ctx.context.internalAdapter,
					stripPrefix(order.customer_id),
				),
				async () => {
					if (
						AGENT_ORDER_EXPIRE_SOURCES.includes(order.status) &&
						agentOrderApprovalWindowElapsed(order)
					) {
						await expireAgentOrder(ctx, order);
						throw new ApiError(
							`Agent order ${ctx.params.id} approval window has expired`,
							"AGENT_ORDER_APPROVAL_EXPIRED",
							409,
						);
					}

					if (!ctx.body.payment_method_id) {
						throw new ApiError(
							`Agent order ${ctx.params.id} requires a payment method to create a checkout session`,
							"AGENT_ORDER_PAYMENT_METHOD_REQUIRED",
							400,
						);
					}

					if (!canCreateAgentCheckoutSession(order.status)) {
						throw new ApiError(
							`Agent order ${ctx.params.id} is not approved`,
							"AGENT_ORDER_NOT_APPROVED",
							409,
						);
					}

					const customer = await ctx.context.internalAdapter.findCustomerById(
						stripPrefix(order.customer_id),
					);

					if (!customer) {
						throw new ApiError(
							`Customer ${order.customer_id} not found`,
							"CUSTOMER_NOT_FOUND",
							404,
						);
					}

					const paymentMethod =
						await ctx.context.internalAdapter.findPaymentMethodById(
							stripPrefix(ctx.body.payment_method_id),
						);

					if (!paymentMethod) {
						throw new ApiError(
							`Payment method ${ctx.body.payment_method_id} not found`,
							"PAYMENT_METHOD_NOT_FOUND",
							404,
						);
					}

					if (paymentMethod.customer_id !== order.customer_id) {
						throw new ApiError(
							`Payment method ${ctx.body.payment_method_id} does not belong to customer ${order.customer_id}`,
							"PAYMENT_METHOD_MISMATCH",
							400,
						);
					}
					if (paymentMethod.provider !== order.provider) {
						throw new ApiError(
							`Payment method provider ${paymentMethod.provider} does not match agent order provider ${order.provider}`,
							"AGENT_ORDER_PROVIDER_MISMATCH",
							400,
						);
					}
					const paymentMethodPayer =
						await ctx.context.internalAdapter.findPaymentMethodPayer(
							ctx.body.payment_method_id,
						);
					const paymentMethodPhone =
						paymentMethodPayer?.payer?.type === "phone"
							? paymentMethodPayer.payer.value
							: null;
					if (!paymentMethodPhone) {
						throw new ApiError(
							`Payment method ${ctx.body.payment_method_id} does not have a phone payer for this checkout`,
							"PAYMENT_PAYER_INVALID",
							400,
						);
					}
					ctx.context.paymentRegistry.assertActive(
						order.provider,
						"buyer",
						customer.test_clock_id,
					);

					const customerId = stripPrefix(order.customer_id);

					try {
						const subscriptionStarted: {
							start: CheckoutSubscriptionStart | null;
						} = { start: null };
						const {
							result: { session, updatedOrder, created, repairedOrderBefore },
							event,
						} = await atomicStateChange<{
							session: Awaited<
								ReturnType<
									typeof ctx.context.internalAdapter.createCheckoutSession
								>
							>;
							paymentIntent: Awaited<
								ReturnType<
									typeof ctx.context.internalAdapter.createPaymentIntent
								>
							> | null;
							updatedOrder: Awaited<
								ReturnType<typeof ctx.context.internalAdapter.updateAgentOrder>
							>;
							created: boolean;
							repairedOrderBefore: typeof order | null;
						}>(ctx.context.adapter, ctx.context.internalAdapter, {
							execute: async () => {
								subscriptionStarted.start = null;
								const existingSession =
									await ctx.context.internalAdapter.findCheckoutSessionByAgentOrderId(
										stripPrefix(order.id),
									);

								if (
									existingSession &&
									existingSession.status !== CheckoutSessionStatus.EXPIRED
								) {
									const currentOrder =
										await ctx.context.internalAdapter.findAgentOrderById(
											stripPrefix(order.id),
										);

									return {
										session: existingSession,
										paymentIntent: null,
										updatedOrder: currentOrder ?? order,
										created: false,
										repairedOrderBefore:
											existingSession.status ===
												CheckoutSessionStatus.COMPLETE &&
											currentOrder &&
											currentOrder.status !== AgentOrderStatus.COMPLETED
												? currentOrder
												: null,
									};
								}

								if (
									existingSession &&
									existingSession.status === CheckoutSessionStatus.EXPIRED
								) {
									const existingPaymentIntent =
										existingSession.payment_intent_id
											? await ctx.context.internalAdapter.findPaymentIntentById(
													stripPrefix(existingSession.payment_intent_id),
												)
											: null;

									if (
										existingPaymentIntent?.status ===
											PaymentIntentStatus.PROCESSING ||
										existingPaymentIntent?.status ===
											PaymentIntentStatus.REQUIRES_ACTION
									) {
										throw new ApiError(
											`Agent order ${order.id} has an unsettled payment intent`,
											"AGENT_ORDER_PAYMENT_IN_PROGRESS",
											409,
										);
									}

									if (
										existingPaymentIntent?.status ===
										PaymentIntentStatus.SUCCEEDED
									) {
										throw new ApiError(
											`Agent order ${order.id} already has a succeeded payment intent`,
											"AGENT_ORDER_PAYMENT_ALREADY_SUCCEEDED",
											409,
										);
									}
									if (
										existingPaymentIntent?.status ===
										PaymentIntentStatus.CANCELED
									) {
										const canceledFromStatus = (
											existingPaymentIntent.metadata as Record<
												string,
												unknown
											> | null
										)?.canceled_from_status;
										if (
											canceledFromStatus !==
												PaymentIntentStatus.REQUIRES_CONFIRMATION &&
											canceledFromStatus !== PaymentIntentStatus.FAILED
										) {
											throw new ApiError(
												`Canceled payment intent ${existingPaymentIntent.id} may already have reached the provider`,
												"AGENT_ORDER_PAYMENT_CANCELLATION_UNVERIFIED",
												409,
											);
										}
									}

									if (
										existingPaymentIntent &&
										existingPaymentIntent.status !==
											PaymentIntentStatus.CANCELED
									) {
										throw new ApiError(
											`Payment intent ${existingPaymentIntent.id} must be canceled before replacing the expired checkout session`,
											"AGENT_ORDER_PAYMENT_REQUIRES_CANCELLATION",
											409,
										);
									}

									await ctx.context.internalAdapter.updateCheckoutSession(
										stripPrefix(existingSession.id),
										{
											agent_order_id: null,
										},
									);
								}
								const checkoutOrder =
									await ctx.context.internalAdapter.findAgentOrderById(
										stripPrefix(order.id),
									);
								if (!checkoutOrder) {
									throw new ApiError(
										`Agent order ${ctx.params.id} not found`,
										"AGENT_ORDER_NOT_FOUND",
										404,
									);
								}
								if (
									checkoutOrder.status === AgentOrderStatus.APPROVED &&
									agentOrderApprovalWindowElapsed(checkoutOrder)
								) {
									throw new ApiError(
										`Agent order ${ctx.params.id} approval window has expired`,
										"AGENT_ORDER_APPROVAL_EXPIRED",
										409,
									);
								}
								if (!canCreateAgentCheckoutSession(checkoutOrder.status)) {
									throw new ApiError(
										`Agent order ${ctx.params.id} is not approved`,
										"AGENT_ORDER_NOT_APPROVED",
										409,
									);
								}
								const lockedCheckoutOrder =
									await ctx.context.internalAdapter.updateAgentOrderIfStatus(
										stripPrefix(order.id),
										[checkoutOrder.status],
										{ status: checkoutOrder.status },
									);
								if (!lockedCheckoutOrder) {
									throw new ApiError(
										`Agent order ${ctx.params.id} changed before checkout creation`,
										"AGENT_ORDER_NOT_APPROVED",
										409,
									);
								}
								if (
									lockedCheckoutOrder.status === AgentOrderStatus.APPROVED &&
									agentOrderApprovalWindowElapsed(lockedCheckoutOrder)
								) {
									throw new ApiError(
										`Agent order ${ctx.params.id} approval window has expired`,
										"AGENT_ORDER_APPROVAL_EXPIRED",
										409,
									);
								}

								await assertActiveAgentIdentity(
									ctx.context,
									stripPrefix(order.agent_identity_id),
								);

								const orderPolicy =
									await ctx.context.internalAdapter.findAgentAuthorizationPolicyById(
										stripPrefix(order.authorization_policy_id),
									);

								const orderPolicyLimits = orderPolicy
									? await ctx.context.internalAdapter.findAgentAuthorizationPolicyLimits(
											stripPrefix(orderPolicy.id),
										)
									: [];
								evaluateAgentAuthorizationPolicy(
									{
										totalAmount: order.total_amount,
										currency: order.currency as Currency,
										provider: order.provider,
									},
									orderPolicy
										? { ...orderPolicy, limits: orderPolicyLimits }
										: null,
								);
								refuseAmountOffStep(
									order.total_amount,
									order.currency,
									ctx.context.paymentRegistry
										.router()
										.amountRules(order.currency),
								);
								if (order.mode !== CheckoutSessionMode.SUBSCRIPTION) {
									await resolveConfirm(ctx.context, {
										intent: {
											id: null,
											amount: order.total_amount,
											currency: order.currency,
											test_clock_id: customer.test_clock_id ?? null,
										},
										paymentMethod: {
											provider: order.provider,
											phone: paymentMethodPhone,
										},
									});
								}

								const session =
									await ctx.context.internalAdapter.createCheckoutSession({
										agent_order_id: stripPrefix(order.id),
										mode: order.mode,
										customer_id: customerId,
										customer_email: customer.email,
										currency: order.currency,
										success_url: ctx.body.success_url,
										cancel_url: ctx.body.cancel_url,
										payment_method_id: stripPrefix(ctx.body.payment_method_id),
										line_items: order.line_items.map((lineItem) => ({
											price_id: lineItem.price_id,
											quantity: lineItem.quantity,
										})),
										metadata: {
											...order.metadata,
											agent_order_id: order.id,
											agent_identity_id: order.agent_identity_id,
										},
										checkout: ctx.body.checkout,
									});

								let subscriptionInvoiceId: string | null = null;
								if (order.mode === CheckoutSessionMode.SUBSCRIPTION) {
									const start = await startCheckoutSubscription(
										ctx.context.adapter,
										ctx.context.internalAdapter,
										session,
										{
											phoneNumber: paymentMethodPhone,
											refuseUnchargeable: (amount, currency) =>
												resolveConfirm(ctx.context, {
													intent: {
														id: null,
														amount,
														currency,
														test_clock_id: session.test_clock_id,
													},
													paymentMethod: {
														provider: order.provider,
														phone: paymentMethodPhone,
													},
												}),
											writer: {
												apiVersion: ctx.context.version,
												requestId:
													ctx.context.requestId ?? `agent_order:${order.id}`,
												actor: AuditActor.API,
											},
										},
									);
									subscriptionStarted.start = start;
									const invoice = await findCheckoutSubscriptionInvoiceDue(
										ctx.context.internalAdapter,
										start.subscription.id,
									);
									if (!invoice || invoice.amount_due !== order.total_amount) {
										throw new ApiError(
											`The live prices of agent order ${order.id} no longer add up to its approved total`,
											"AGENT_ORDER_TOTAL_CHANGED",
											409,
										);
									}
									subscriptionInvoiceId = stripPrefix(invoice.id);
								}

								const paymentIntent =
									await ctx.context.internalAdapter.createPaymentIntent({
										amount: order.total_amount,
										currency: order.currency,
										phone_number: paymentMethodPhone,
										customer_id: customerId,
										provider: order.provider,
										description: `Agent order ${order.id}`,
										metadata: {
											agent_order_id: order.id,
											checkout_session_id: session.id,
											agent_identity_id: order.agent_identity_id,
										},
									});

								if (subscriptionInvoiceId && subscriptionStarted.start) {
									await getAdapterOperations(ctx.context.adapter).update(
										"payment_intents",
										[{ field: "id", value: stripPrefix(paymentIntent.id) }],
										{
											invoice_id: subscriptionInvoiceId,
											subscription_id: stripPrefix(
												subscriptionStarted.start.subscription.id,
											),
										},
									);
								}

								const linkedSession =
									await ctx.context.internalAdapter.updateCheckoutSession(
										stripPrefix(session.id),
										{
											payment_intent_id: stripPrefix(paymentIntent.id),
										},
									);

								const checkoutTransitionAt = nowUnix();
								const updatedOrder =
									await ctx.context.internalAdapter.updateAgentOrderIfStatus(
										stripPrefix(order.id),
										AGENT_ORDER_CREATE_CHECKOUT_SOURCES,
										getCheckoutCreatedAgentOrderUpdate(lockedCheckoutOrder, {
											checkout_session_id: stripPrefix(linkedSession.id),
											payment_intent_id: stripPrefix(paymentIntent.id),
											invoice_id: subscriptionInvoiceId,
										}),
										lockedCheckoutOrder.status === AgentOrderStatus.APPROVED
											? { approval_expires_after: checkoutTransitionAt }
											: undefined,
									);

								if (!updatedOrder) {
									if (
										lockedCheckoutOrder.status === AgentOrderStatus.APPROVED
									) {
										throw new ApiError(
											`Agent order ${ctx.params.id} approval window has expired`,
											"AGENT_ORDER_APPROVAL_EXPIRED",
											409,
										);
									}
									throw new ApiError(
										`Agent order ${ctx.params.id} is not approved`,
										"AGENT_ORDER_NOT_APPROVED",
										409,
									);
								}

								return {
									session: linkedSession,
									paymentIntent,
									updatedOrder,
									created: true,
									repairedOrderBefore: null,
								};
							},

							event: ({ updatedOrder, created }) => {
								if (!created) return null;

								return {
									type: EventsEnum.AGENT_ORDER_UPDATED,
									data: {
										agent_order: updatedOrder,
										previous_attributes: {
											status: order.status,
											checkout_session_id: order.checkout_session_id,
											payment_intent_id: order.payment_intent_id,
										},
									},
									object_type: "agent_order",
									object_id: stripPrefix(order.id),
									api_version: ctx.context.version,
									request_id: ctx.context.requestId,
									idempotency_key: generateEventIdempotencyKey(
										EventsEnum.AGENT_ORDER_UPDATED,
										stripPrefix(order.id),
									),
								};
							},

							afterEvent: async ({ result, event }) => {
								const { session, paymentIntent, updatedOrder, created } =
									result;

								if (!created) return;

								if (!paymentIntent) {
									throw new Error(
										`Agent order ${order.id} checkout session was created without a linked payment intent`,
									);
								}

								const checkoutSessionEvent =
									await ctx.context.internalAdapter.createEvent({
										type: EventsEnum.CHECKOUT_SESSION_CREATED,
										data: { checkout_session: session },
										object_type: "checkout_session",
										object_id: session.id,
										api_version: ctx.context.version,
										request_id: ctx.context.requestId,
										idempotency_key: generateEventIdempotencyKey(
											EventsEnum.CHECKOUT_SESSION_CREATED,
											session.id,
										),
									});

								const paymentIntentEvent =
									await ctx.context.internalAdapter.createEvent({
										type: EventsEnum.PAYMENT_INTENT_CREATED,
										data: { payment_intent: paymentIntent },
										object_type: "payment_intent",
										object_id: paymentIntent.id,
										api_version: ctx.context.version,
										request_id: ctx.context.requestId,
										idempotency_key: generateEventIdempotencyKey(
											EventsEnum.PAYMENT_INTENT_CREATED,
											paymentIntent.id,
										),
									});

								await createAgentAuditLog(ctx, {
									action: AuditAction.CREATE,
									object_type: "checkout_session",
									object_id: session.id,
									changes: { after: session },
									api_version: checkoutSessionEvent.api_version,
								});

								await createAgentAuditLog(ctx, {
									action: AuditAction.CREATE,
									object_type: "payment_intent",
									object_id: paymentIntent.id,
									changes: { after: paymentIntent },
									api_version: paymentIntentEvent.api_version,
								});

								await createAgentAuditLog(ctx, {
									action: AuditAction.UPDATE,
									object_type: "agent_order",
									object_id: updatedOrder.id,
									changes: {
										before: order,
										after: updatedOrder,
									},
									api_version: event.api_version,
								});
							},
						});

						let finalOrder = updatedOrder;

						if (created) {
							if (subscriptionStarted.start) {
								await runCheckoutSubscriptionEffects(
									ctx.context,
									subscriptionStarted.start,
								);
							}
							await runPostCommitEffects(ctx, {
								event,
								scope: "agent.order.checkout_session",
								task: async () => {
									emitEvent(ctx.context, {
										type: "agent_order.updated",
										data: buildEventData({
											domain: "agent_order",
											action: "updated",
											resource: updatedOrder,
											request: getAgentRequestMeta(ctx, route, startedAt, 201),
											apiEvent: getAgentApiEventMeta(event),
										}),
									});
								},
							});
						} else if (repairedOrderBefore) {
							const { result, event } = await atomicStateChange(
								ctx.context.adapter,
								ctx.context.internalAdapter,
								{
									execute: () =>
										ctx.context.internalAdapter.updateAgentOrderIfStatus(
											stripPrefix(order.id),
											AGENT_ORDER_COMPLETE_SOURCES,
											getCompletedAgentOrderUpdate(repairedOrderBefore),
										),

									event: (agentOrder) =>
										agentOrder
											? {
													type: EventsEnum.AGENT_ORDER_UPDATED,
													data: {
														agent_order: agentOrder,
														previous_attributes: {
															status: repairedOrderBefore.status,
														},
													},
													object_type: "agent_order",
													object_id: stripPrefix(order.id),
													api_version: ctx.context.version,
													request_id: ctx.context.requestId,
													idempotency_key: generateEventIdempotencyKey(
														EventsEnum.AGENT_ORDER_UPDATED,
														stripPrefix(order.id),
													),
												}
											: null,

									afterEvent: async ({ result, event }) => {
										if (!result) return;
										await createAgentAuditLog(ctx, {
											action: AuditAction.UPDATE,
											object_type: "agent_order",
											object_id: result.id,
											changes: {
												before: repairedOrderBefore,
												after: result,
											},
											api_version: event.api_version,
										});
									},
								},
							);

							if (result) {
								finalOrder = result;

								await runPostCommitEffects(ctx, {
									event,
									scope: "agent.order.checkout_session.repair",
									task: async () => {
										emitEvent(ctx.context, {
											type: "agent_order.updated",
											data: buildEventData({
												domain: "agent_order",
												action: "updated",
												resource: finalOrder,
												request: getAgentRequestMeta(
													ctx,
													route,
													startedAt,
													200,
												),
												apiEvent: getAgentApiEventMeta(event),
											}),
										});
									},
								});
							} else {
								finalOrder =
									(await ctx.context.internalAdapter.findAgentOrderById(
										stripPrefix(order.id),
									)) ?? finalOrder;
							}
						}

						return ctx.json(
							{
								order: finalOrder,
								checkout_session: session,
							},
							{ status: created ? 201 : 200 },
						);
					} catch (error) {
						if (
							error instanceof ApiError &&
							error.errorCode === "AGENT_ORDER_APPROVAL_EXPIRED"
						) {
							const currentOrder =
								await ctx.context.internalAdapter.findAgentOrderById(
									stripPrefix(order.id),
								);
							if (
								currentOrder &&
								AGENT_ORDER_EXPIRE_SOURCES.includes(currentOrder.status)
							) {
								await expireAgentOrder(ctx, currentOrder);
							}
							throw error;
						}
						if (
							violatesConstraint(error, "checkout_session_agent_order_idx") ||
							violatesConstraint(error, "agent_orders_quote_idx")
						) {
							const existingSession =
								await ctx.context.internalAdapter.findCheckoutSessionByAgentOrderId(
									stripPrefix(order.id),
								);

							const currentOrder =
								await ctx.context.internalAdapter.findAgentOrderById(
									stripPrefix(order.id),
								);

							if (existingSession && currentOrder) {
								return ctx.json(
									{
										order: currentOrder,
										checkout_session: existingSession,
									},
									{ status: 200 },
								);
							}
						}

						throw error;
					}
				},
			);
		},
	);
