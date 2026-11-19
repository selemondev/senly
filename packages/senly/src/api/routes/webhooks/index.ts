import { isDeepStrictEqual } from "node:util";

import { ApiError } from "@senly/errors";
import { AuditAction, AuditActor, EventsEnum } from "@senly/shared";

import {
	commonHeaders,
	endingBeforeDescription,
	startingAfterDescription,
} from "@/core/api/constant";
import { requestIdMiddleware } from "@/core/api/middlewares/request-id";
import { versionMiddleware } from "@/core/api/middlewares/version";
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
import { runPostCommitEffects } from "@/core/api/utils/post-commit-effects";
import { atomicStateChange } from "@/core/atom/atomic-state-change";
import { realClock } from "@/core/context/clock";
import { addPrefix, stripPrefix, toUnix } from "@/core/db/utils";
import {
	claimIdempotencyRecord,
	completeIdempotencyRecord,
	idempotencyRequestHashes,
	isUniqueConstraintViolation,
	readIdempotencyKey,
	settleIdempotencyFailure,
} from "@/core/idempotency";
import {
	enqueueWebhookDelivery,
	webhookDeliveryJobData,
} from "@/core/queue/queues/jobs";
import type {
	WebhookEndpointCreateRequest,
	WebhookEndpointListRequest,
	WebhookEndpointRotateSecretRequest,
	WebhookEndpointUpdateRequest,
} from "@/core/schemas";
import {
	webhookEndpointCreateRequestSchema,
	webhookEndpointListRequestSchema,
	webhookEndpointRetrieveRequestSchema,
	webhookEndpointRotateSecretRequestSchema,
	webhookEndpointUpdateRequestSchema,
} from "@/core/schemas";
import {
	WebhookSecretUnreadableError,
	webhookSecretOpens,
} from "@/core/security/webhook-signing";
import type { WebhookEndpointSigningState } from "@/core/types/context";
import type { RateLimiters } from "@/core/types/redis";
import { assertWebhookApiVersion } from "@/core/utils/webhook-api-version";
import { assertWebhookEventTypes } from "@/core/utils/webhook-event-types";
import {
	generateWebhookSecret,
	isValidWebhookSecret,
	sealWebhookSecret,
	webhookEndpointSecretResponse,
} from "@/core/webhooks/endpoint-secrets";

import { createPaymentEndpoint } from "../..";

const isWebhookUrlConflict = (cause: unknown): boolean =>
	isUniqueConstraintViolation(cause);

const webhookEndpointExample = {
	id: "we_01923f3a-7c2e-7000-8000-000000000070",
	object: "webhook_endpoint",
	url: "https://hooks.example.co.ke/senly",
	description: "Production listener",
	enabled_events: ["payment_intent.succeeded", "invoice.paid"],
	is_active: true,
	event_shape: "snapshot",
	api_version: "2026-08-27",
	metadata: {},
	shared_secret: true,
	previous_secret_expires_at: null,
	disabled_reason: null,
	disabled_at: null,
	failing_since: null,
	throttled_until: null,
	deleted: false,
	deleted_at: null,
	created_at: 1756290000,
	updated_at: null,
};

const webhookEndpointSecretExample = {
	object: "webhook_endpoint_secret",
	endpoint_id: "we_01923f3a-7c2e-7000-8000-000000000070",
	shared: false,
	secret: "whsec_Q2hhbmdlVGhpc09uZVRoZVJlY2VpdmVyU2lkZQ==",
	previous_secret_expires_at: 1756376400,
};

const webhookEndpointOpenApiProperties = {
	id: publicIdOpenApi("we"),
	object: { type: "string", enum: ["webhook_endpoint"] },
	url: { type: "string", format: "uri", maxLength: 600 },
	description: { type: "string", nullable: true },
	enabled_events: {
		type: "array",
		items: { type: "string" },
	},
	is_active: { type: "boolean" },
	event_shape: {
		type: "string",
		enum: ["snapshot", "thin"],
	},
	api_version: { type: "string" },
	metadata: {
		type: "object",
		additionalProperties: { type: "string" },
	},
	shared_secret: {
		type: "boolean",
		description:
			"True when the endpoint signs with SENLY_WEBHOOK_SECRET, false when it has its own secret",
	},
	previous_secret_expires_at: {
		type: "integer",
		nullable: true,
		description:
			"Unix timestamp until which deliveries also carry a signature from the previous secret",
	},
	disabled_reason: {
		type: "string",
		enum: ["manual", "gone", "failing"],
		nullable: true,
		description:
			"manual after PUT is_active false, gone after a 410 response, failing after repeated failed deliveries; null while the endpoint is active",
	},
	disabled_at: {
		type: "integer",
		nullable: true,
		description: "Unix timestamp of the disable",
	},
	failing_since: {
		type: "integer",
		nullable: true,
		description:
			"Unix timestamp of the first failed delivery in the current failing run",
	},
	throttled_until: {
		type: "integer",
		nullable: true,
		description:
			"Unix timestamp until which deliveries to the endpoint wait after a 429, 502, 503 or 504 response",
	},
	deleted: { type: "boolean" },
	deleted_at: { type: "integer", nullable: true },
	created_at: {
		type: "integer",
		description: "Unix timestamp",
	},
	updated_at: { type: "integer", nullable: true },
};

const webhookEndpointOpenApiRequired = [
	"id",
	"object",
	"url",
	"enabled_events",
	"is_active",
	"event_shape",
	"api_version",
	"metadata",
	"shared_secret",
	"previous_secret_expires_at",
	"disabled_reason",
	"disabled_at",
	"failing_since",
	"throttled_until",
	"deleted",
	"deleted_at",
	"created_at",
];

const webhookEndpointOpenApiSchema = {
	type: "object" as const,
	properties: webhookEndpointOpenApiProperties,
	required: webhookEndpointOpenApiRequired,
};

const webhookEndpointSecretOpenApiSchema = {
	type: "object" as const,
	properties: {
		object: { type: "string", enum: ["webhook_endpoint_secret"] },
		endpoint_id: publicIdOpenApi("we"),
		shared: {
			type: "boolean",
			description: "True when the endpoint signs with SENLY_WEBHOOK_SECRET",
		},
		secret: {
			type: "string",
			nullable: true,
			description:
				"The endpoint's own whsec_ signing secret; null when the endpoint signs with SENLY_WEBHOOK_SECRET",
		},
		previous_secret_expires_at: {
			type: "integer",
			nullable: true,
			description:
				"Unix timestamp until which deliveries also carry a signature from the previous secret",
		},
	},
	required: [
		"object",
		"endpoint_id",
		"shared",
		"secret",
		"previous_secret_expires_at",
	],
};

const HOUR_MS = 60 * 60 * 1000;

const importedWebhookSecret = (secret: string): string => {
	if (!isValidWebhookSecret(secret)) {
		throw new ApiError(
			"The webhook secret must be whsec_ followed by base64 of 24 to 64 bytes",
			"INVALID_WEBHOOK_SECRET",
			400,
		);
	}
	return secret;
};

const secretAttributes = (
	signing: Pick<
		WebhookEndpointSigningState,
		"secret_sealed" | "previous_secret_expires_at"
	>,
) => ({
	shared_secret: signing.secret_sealed === null,
	previous_secret_expires_at: toUnix(signing.previous_secret_expires_at),
});

const webhookEndpointNotFound = (id: string) =>
	new ApiError(
		`Webhook endpoint ${id} not found`,
		"WEBHOOK_ENDPOINT_NOT_FOUND",
		404,
	);

const endpointSecretResponse = (
	signing: WebhookEndpointSigningState,
	instanceSecret: string,
	now: Date,
) => {
	try {
		return webhookEndpointSecretResponse(
			signing.id,
			signing,
			instanceSecret,
			now,
		);
	} catch (error) {
		if (!(error instanceof WebhookSecretUnreadableError)) throw error;
		throw new ApiError(
			`Webhook endpoint ${addPrefix("webhook_endpoints", signing.id)} has a secret that does not open with the current SENLY_WEBHOOK_SECRET; rotate the secret to replace it`,
			"WEBHOOK_ENDPOINT_SECRET_UNREADABLE",
			409,
		);
	}
};

export const createWebhookEndpoint = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/webhook-endpoints",
		{
			method: "POST",
			operationId: "createWebhookEndpoint",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.create],
			body: webhookEndpointCreateRequestSchema,
			metadata: {
				$Infer: {
					body: {} as WebhookEndpointCreateRequest,
				},
				openapi: openapi({
					summary: "Create a webhook endpoint",
					tags: ["Webhooks"],
					description:
						"Create a webhook endpoint to receive event notifications. " +
						"The URL must use HTTPS and a public host: localhost, .local names and private or reserved IP addresses are refused. " +
						"Event types are exact names; wildcards such as 'invoice.*' are refused. You must specify at least one event type to listen for. " +
						"Outbound webhook signatures follow the Standard Webhooks format. " +
						"Every new endpoint signs with a secret of its own, returned once in the response: generated when secret is omitted or 'generate', or the imported whsec_ value. Endpoints created earlier without one keep signing with SENLY_WEBHOOK_SECRET until rotated.",
					requestBody: {
						content: {
							"application/json": {
								schema: {
									type: "object",
									required: ["url", "enabled_events", "api_version"],
									properties: {
										url: {
											type: "string",
											format: "uri",
											maxLength: 600,
											description:
												"The HTTPS URL that will receive webhook POST requests",
										},
										description: {
											type: "string",
											description:
												"Optional description of this webhook endpoint",
										},
										enabled_events: {
											type: "array",
											minItems: 1,
											items: {
												type: "string",
												description: "Event type to subscribe to",
											},
											description:
												"List of event types this endpoint should receive. At least one is required.",
										},
										event_shape: {
											type: "string",
											enum: ["snapshot", "thin"],
											default: "snapshot",
											description:
												"How event payloads are delivered. Use thin to receive event metadata and fetch the latest resource state from the API.",
										},
										api_version: {
											type: "string",
											description:
												"A version Senly ships, e.g. '2026-08-27'; any other value is refused with INVALID_API_VERSION. Stored on the endpoint and returned in its api_version. Deliveries carry the api_version of the event itself, so this value does not change what the receiver gets.",
										},
										metadata: {
											type: "object",
											additionalProperties: { type: "string" },
											description: "Arbitrary key-value pairs",
										},
										secret: {
											type: "string",
											description:
												"Send a whsec_ value to import the endpoint's signing secret. Omitted or 'generate', Senly creates one.",
										},
									},
								},
								example: {
									url: "https://hooks.example.co.ke/senly",
									description: "Production listener",
									enabled_events: ["payment_intent.succeeded", "invoice.paid"],
									event_shape: "snapshot",
									api_version: "2026-08-27",
									secret: "generate",
								},
							},
						},
					},
					responses: {
						"201": {
							description: "Webhook endpoint created successfully",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: {
										...webhookEndpointOpenApiSchema,
										properties: {
											...webhookEndpointOpenApiProperties,
											secret: {
												type: "string",
												description:
													"The endpoint's own whsec_ signing secret, returned once: generated unless the request imported one",
											},
										},
									},
									example: {
										...webhookEndpointExample,
										shared_secret: false,
										secret: webhookEndpointSecretExample.secret,
									},
								},
							},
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
											"INVALID_EVENT_TYPE",
											"INVALID_API_VERSION",
											"INVALID_WEBHOOK_SECRET",
										],
										{ includeParam: true },
									),
								},
							},
						},
						"403": originForbiddenResponse,
						"409": {
							description: "A webhook endpoint with this URL already exists",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"DUPLICATE_WEBHOOK_URL",
										"WEBHOOK_ENDPOINT_ALREADY_EXISTS",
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
			const {
				url,
				description,
				enabled_events,
				event_shape,
				api_version,
				metadata,
				secret,
			} = ctx.body;

			try {
				assertWebhookEventTypes(ctx.context.pluginEvents, enabled_events);
				assertWebhookApiVersion(api_version);

				const ownSecret =
					secret === undefined || secret === "generate"
						? generateWebhookSecret()
						: importedWebhookSecret(secret);

				const existingByUrl =
					await ctx.context.internalAdapter.findWebhookEndpointByUrl(url);
				if (existingByUrl) {
					throw new ApiError(
						`A webhook endpoint with URL ${url} already exists`,
						"DUPLICATE_WEBHOOK_URL",
						409,
					);
				}

				const { result, event } = await atomicStateChange(
					ctx.context.adapter,
					ctx.context.internalAdapter,
					{
						execute: () =>
							ctx.context.internalAdapter.createWebhookEndpoint({
								url,
								description,
								enabled_events,
								event_shape,
								api_version,
								metadata,
								secret_sealed: sealWebhookSecret(ownSecret, ctx.context.secret),
							}),
						event: (webhookEndpoint) => ({
							type: EventsEnum.WEBHOOK_ENDPOINT_CREATED,
							data: { webhook_endpoint: webhookEndpoint },
							object_type: "webhook_endpoint",
							object_id: webhookEndpoint.id,
							api_version: ctx.context.version,
							request_id: ctx.context.requestId,
							idempotency_key: generateEventIdempotencyKey(
								EventsEnum.WEBHOOK_ENDPOINT_CREATED,
								webhookEndpoint.id,
							),
						}),
						afterEvent: async ({ result: webhookEndpoint, event }) => {
							await ctx.context.internalAdapter.createAuditLog({
								action: AuditAction.CREATE,
								actor_type: AuditActor.API,
								object_type: "webhook_endpoint",
								object_id: webhookEndpoint.id,
								changes: { after: webhookEndpoint },
								api_version: event.api_version,
								metadata: { request_id: ctx.context.requestId },
							});
						},
					},
				);

				await runPostCommitEffects(
					{ context: ctx.context },
					{
						event,
						scope: "webhook_endpoint.create",
						task: async () => {},
					},
				);

				return ctx.json({ ...result, secret: ownSecret }, { status: 201 });
			} catch (error) {
				if (isWebhookUrlConflict(error)) {
					throw new ApiError(
						`A webhook endpoint with URL ${url} already exists`,
						"DUPLICATE_WEBHOOK_URL",
						409,
					);
				}

				throw error;
			}
		},
	);
export const retrieveWebhookEndpoint = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/webhook-endpoints/:id",
		{
			method: "GET",
			operationId: "retrieveWebhookEndpoint",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			params: webhookEndpointRetrieveRequestSchema,
			metadata: {
				openapi: openapi({
					summary: "Retrieve a webhook endpoint",
					tags: ["Webhooks"],
					description:
						"Retrieve a webhook endpoint by its ID. Returns the full webhook endpoint " +
						"object including enabled events, active status, and metadata. " +
						"shared_secret shows whether the endpoint signs with SENLY_WEBHOOK_SECRET or its own secret; the response never contains a secret.",
					responses: {
						"200": {
							description: "Webhook endpoint retrieved successfully",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: webhookEndpointOpenApiSchema,
									example: webhookEndpointExample,
								},
							},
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
							description: "Webhook endpoint not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"WEBHOOK_ENDPOINT_NOT_FOUND",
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

			const webhookEndpoint =
				await ctx.context.internalAdapter.findWebhookEndpointById(id);
			if (!webhookEndpoint) {
				throw new ApiError(
					`Webhook endpoint ${id} not found`,
					"WEBHOOK_ENDPOINT_NOT_FOUND",
					404,
				);
			}

			return ctx.json(webhookEndpoint, { status: 200 });
		},
	);
export const retrieveWebhookEndpointSecret = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/webhook-endpoints/:id/secret",
		{
			method: "GET",
			operationId: "retrieveWebhookEndpointSecret",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			params: webhookEndpointRetrieveRequestSchema,
			metadata: {
				openapi: openapi({
					summary: "Retrieve a webhook endpoint secret",
					tags: ["Webhooks"],
					description:
						"Retrieve the whsec_ signing secret of a webhook endpoint that has its own secret. " +
						"An endpoint that signs with SENLY_WEBHOOK_SECRET returns 409 WEBHOOK_ENDPOINT_SECRET_SHARED; the instance secret is never returned.",
					responses: {
						"200": {
							description: "Webhook endpoint secret retrieved successfully",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: webhookEndpointSecretOpenApiSchema,
									example: webhookEndpointSecretExample,
								},
							},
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
							description: "Webhook endpoint not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"WEBHOOK_ENDPOINT_NOT_FOUND",
									]),
								},
							},
						},
						"409": {
							description:
								"The endpoint signs with SENLY_WEBHOOK_SECRET, or its secret does not open with the current SENLY_WEBHOOK_SECRET",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"WEBHOOK_ENDPOINT_SECRET_SHARED",
										"WEBHOOK_ENDPOINT_SECRET_UNREADABLE",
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

			const signing =
				await ctx.context.internalAdapter.findWebhookEndpointSigningState(id);
			if (!signing) throw webhookEndpointNotFound(id);
			if (signing.secret_sealed === null) {
				throw new ApiError(
					`Webhook endpoint ${id} signs with SENLY_WEBHOOK_SECRET and has no secret of its own`,
					"WEBHOOK_ENDPOINT_SECRET_SHARED",
					409,
				);
			}

			return ctx.json(
				endpointSecretResponse(signing, ctx.context.secret, realClock.now()),
				{ status: 200 },
			);
		},
	);
export const rotateWebhookEndpointSecret = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/webhook-endpoints/:id/rotate_secret",
		{
			method: "POST",
			operationId: "rotateWebhookEndpointSecret",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.update],
			params: webhookEndpointRetrieveRequestSchema,
			body: webhookEndpointRotateSecretRequestSchema,
			metadata: {
				$Infer: {
					body: {} as WebhookEndpointRotateSecretRequest,
				},
				openapi: openapi({
					summary: "Rotate a webhook endpoint secret",
					tags: ["Webhooks"],
					description:
						"Move a webhook endpoint to a new signing secret. Without secret or shared, Senly generates a new whsec_ secret; " +
						"secret imports a whsec_ secret; shared set to true moves the endpoint to SENLY_WEBHOOK_SECRET. " +
						"For expires_in_hours after the rotation, deliveries carry a second signature from the previous secret; 0 drops the previous secret at once. " +
						"A previous secret that does not open with the current SENLY_WEBHOOK_SECRET is dropped at once. " +
						"A second rotation inside that window drops the older previous secret. " +
						"shared set to true on an endpoint that already signs with SENLY_WEBHOOK_SECRET changes nothing, except that a previous secret that does not open with the current SENLY_WEBHOOK_SECRET is dropped. " +
						"Accepts an Idempotency-Key header.",
					parameters: [
						{
							name: "Idempotency-Key",
							in: "header",
							required: false,
							schema: { type: "string" },
							description:
								"A replay with the same key and body returns the endpoint's current secret without rotating again",
						},
					],
					requestBody: {
						content: {
							"application/json": {
								schema: {
									type: "object",
									properties: {
										expires_in_hours: {
											type: "integer",
											minimum: 0,
											maximum: 168,
											default: 24,
											description:
												"Hours during which deliveries also carry a signature from the previous secret",
										},
										secret: {
											type: "string",
											description:
												"A whsec_ secret to import: whsec_ followed by base64 of 24 to 64 bytes. Cannot be combined with shared.",
										},
										shared: {
											type: "boolean",
											enum: [true],
											description:
												"Set to true to sign with SENLY_WEBHOOK_SECRET. Cannot be combined with secret.",
										},
									},
								},
								example: { expires_in_hours: 24 },
							},
						},
					},
					responses: {
						"200": {
							description: "Webhook endpoint secret rotated successfully",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: webhookEndpointSecretOpenApiSchema,
									example: webhookEndpointSecretExample,
								},
							},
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
											"INVALID_WEBHOOK_SECRET",
										],
										{ includeParam: true },
									),
								},
							},
						},
						"403": originForbiddenResponse,
						"404": {
							description: "Webhook endpoint not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"WEBHOOK_ENDPOINT_NOT_FOUND",
									]),
								},
							},
						},
						"409": {
							description:
								"The stored secret does not open with the current SENLY_WEBHOOK_SECRET, or a request with this Idempotency-Key is in progress, expired or lost its lock",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"IDEMPOTENCY_IN_PROGRESS",
										"IDEMPOTENCY_OWNERSHIP_LOST",
										"IDEMPOTENCY_RECORD_EXPIRED",
										"WEBHOOK_ENDPOINT_SECRET_UNREADABLE",
									]),
								},
							},
						},
						"415": unsupportedMediaTypeResponse,
						"422": {
							description: "Idempotency key reused with a different request",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"IDEMPOTENCY_KEY_REUSE",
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
			const { expires_in_hours, secret, shared } = ctx.body;
			const instanceSecret = ctx.context.secret;
			const idempotencyKey = readIdempotencyKey(ctx);
			let idempotencyRecordId: string | null = null;
			let idempotencyLockToken: number | null = null;

			try {
				if (idempotencyKey) {
					const idempotency = await claimIdempotencyRecord(ctx.context, {
						scope: `webhook_endpoint.rotate_secret:${id}`,
						key: idempotencyKey,
						...idempotencyRequestHashes({
							id,
							expires_in_hours,
							secret: secret ?? null,
							shared: shared ?? null,
						}),
					});
					if (idempotency.kind === "replay") {
						// Trade-off: replays read the endpoint's current secret instead of a stored copy, so no plaintext secret sits in idempotency_records, at the cost of reflecting any later rotation.
						const signing =
							await ctx.context.internalAdapter.findWebhookEndpointSigningState(
								id,
							);
						if (!signing) throw webhookEndpointNotFound(id);
						return ctx.json(
							endpointSecretResponse(signing, instanceSecret, realClock.now()),
							{ status: idempotency.responseStatus ?? 200 },
						);
					}
					idempotencyRecordId = idempotency.recordId;
					idempotencyLockToken = idempotency.lockToken;
				}

				const now = realClock.now();
				const current =
					await ctx.context.internalAdapter.findWebhookEndpointSigningState(id);
				if (!current) throw webhookEndpointNotFound(id);

				const previousUnreadable = (
					state: Pick<WebhookEndpointSigningState, "previous_secret_sealed">,
				): boolean =>
					state.previous_secret_sealed !== null &&
					!webhookSecretOpens(state.previous_secret_sealed, instanceSecret);

				if (
					shared === true &&
					current.secret_sealed === null &&
					!previousUnreadable(current)
				) {
					const unchanged = endpointSecretResponse(
						current,
						instanceSecret,
						now,
					);
					if (idempotencyRecordId) {
						await completeIdempotencyRecord(ctx.context, {
							recordId: idempotencyRecordId,
							lockToken: idempotencyLockToken!,
							responseBody: { ...unchanged, secret: null },
							responseStatus: 200,
						});
						idempotencyRecordId = null;
						idempotencyLockToken = null;
					}
					return ctx.json(unchanged, { status: 200 });
				}

				const nextSecretSealed =
					shared === true
						? null
						: sealWebhookSecret(
								secret === undefined
									? generateWebhookSecret()
									: importedWebhookSecret(secret),
								instanceSecret,
							);
				const previousSecretExpiresAt =
					expires_in_hours > 0
						? new Date(now.getTime() + expires_in_hours * HOUR_MS)
						: null;
				let previousAttributes = secretAttributes(current);

				const { result, event } = await atomicStateChange(
					ctx.context.adapter,
					ctx.context.internalAdapter,
					{
						execute: async () => {
							const rotated =
								await ctx.context.internalAdapter.rotateWebhookEndpointSecret(
									id,
									(locked) => {
										previousAttributes = secretAttributes(locked);
										if (
											nextSecretSealed === null &&
											locked.secret_sealed === null
										) {
											return previousUnreadable(locked)
												? {
														secret_sealed: null,
														previous_secret_sealed: null,
														previous_secret_expires_at: null,
													}
												: {
														secret_sealed: null,
														previous_secret_sealed:
															locked.previous_secret_sealed,
														previous_secret_expires_at:
															locked.previous_secret_expires_at,
													};
										}
										const keepPrevious =
											previousSecretExpiresAt !== null &&
											(locked.secret_sealed === null ||
												webhookSecretOpens(
													locked.secret_sealed,
													instanceSecret,
												));
										return {
											secret_sealed: nextSecretSealed,
											previous_secret_sealed: keepPrevious
												? locked.secret_sealed
												: null,
											previous_secret_expires_at: keepPrevious
												? previousSecretExpiresAt
												: null,
										};
									},
								);
							if (!rotated) throw webhookEndpointNotFound(id);
							return rotated;
						},
						event: ({ endpoint }) => ({
							type: EventsEnum.WEBHOOK_ENDPOINT_UPDATED,
							data: {
								webhook_endpoint: endpoint,
								previous_attributes: previousAttributes,
							},
							object_type: "webhook_endpoint",
							object_id: id,
							api_version: ctx.context.version,
							request_id: ctx.context.requestId,
							idempotency_key: generateEventIdempotencyKey(
								EventsEnum.WEBHOOK_ENDPOINT_UPDATED,
								id,
							),
						}),
						afterEvent: async ({ result: { signing }, event }) => {
							await ctx.context.internalAdapter.createAuditLog({
								action: AuditAction.UPDATE,
								actor_type: AuditActor.API,
								object_type: "webhook_endpoint",
								object_id: id,
								changes: {
									before: previousAttributes,
									after: secretAttributes(signing),
								},
								api_version: event.api_version,
								metadata: { request_id: ctx.context.requestId },
							});
							if (idempotencyRecordId) {
								await completeIdempotencyRecord(ctx.context, {
									recordId: idempotencyRecordId,
									lockToken: idempotencyLockToken!,
									responseBody: {
										...endpointSecretResponse(signing, instanceSecret, now),
										secret: null,
									},
									responseStatus: 200,
								});
							}
						},
					},
				);
				idempotencyRecordId = null;
				idempotencyLockToken = null;

				await runPostCommitEffects(
					{ context: ctx.context },
					{
						event,
						scope: "webhook_endpoint.rotate_secret",
						task: async () => {},
					},
				);

				return ctx.json(
					endpointSecretResponse(result.signing, instanceSecret, now),
					{ status: 200 },
				);
			} catch (error) {
				if (idempotencyRecordId) {
					throw await settleIdempotencyFailure(ctx.context, {
						recordId: idempotencyRecordId,
						lockToken: idempotencyLockToken!,
						error,
						requestId: ctx.context.requestId,
					});
				}
				throw error;
			}
		},
	);
export const updateWebhookEndpoint = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/webhook-endpoints/:id",
		{
			method: "PUT",
			operationId: "updateWebhookEndpoint",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.update],
			params: webhookEndpointRetrieveRequestSchema,
			body: webhookEndpointUpdateRequestSchema,
			metadata: {
				$Infer: {
					body: {} as WebhookEndpointUpdateRequest,
				},
				openapi: openapi({
					summary: "Update a webhook endpoint",
					tags: ["Webhooks"],
					description:
						"Update a webhook endpoint. You can change the URL, enabled events, " +
						"active status, description, API version, and metadata. At least one field must be provided. " +
						"If changing the URL, the new URL must use HTTPS with a public host and must not already be in use. ",
					requestBody: {
						content: {
							"application/json": {
								schema: {
									type: "object",
									properties: {
										url: {
											type: "string",
											format: "uri",
											maxLength: 600,
											description: "Updated HTTPS URL for webhook delivery",
										},
										description: {
											type: "string",
											nullable: true,
											description: "Updated description. Set to null to clear.",
										},
										enabled_events: {
											type: "array",
											minItems: 1,
											items: { type: "string" },
											description:
												"Updated list of event types. Replaces all existing events.",
										},
										is_active: {
											type: "boolean",
											description:
												"false disables the endpoint without deleting it and fails its pending and retrying deliveries; true enables it and clears disabled_reason, disabled_at, failing_since and throttled_until",
										},
										event_shape: {
											type: "string",
											enum: ["snapshot", "thin"],
											description:
												"Choose snapshot to receive full event data or thin to receive event metadata and fetch the latest resource state.",
										},
										api_version: {
											type: "string",
											description:
												"A version Senly ships, e.g. '2026-08-27'; any other value is refused with INVALID_API_VERSION. Stored on the endpoint only: deliveries carry the api_version of the event itself, so this value does not change what the receiver gets.",
										},
										metadata: {
											type: "object",
											additionalProperties: { type: "string" },
											description:
												"Updated metadata. Replaces the entire metadata object.",
										},
									},
								},
								example: {
									description: "Production listener (v2)",
									enabled_events: [
										"payment_intent.succeeded",
										"invoice.paid",
										"subscription.updated",
									],
									is_active: true,
								},
							},
						},
					},
					responses: {
						"200": {
							description: "Webhook endpoint updated successfully",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: webhookEndpointOpenApiSchema,
									example: {
										...webhookEndpointExample,
										description: "Production listener (v2)",
										enabled_events: [
											"payment_intent.succeeded",
											"invoice.paid",
											"subscription.updated",
										],
										updated_at: 1756293600,
									},
								},
							},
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
											"INVALID_EVENT_TYPE",
											"INVALID_API_VERSION",
										],
										{ includeParam: true },
									),
								},
							},
						},
						"403": originForbiddenResponse,
						"404": {
							description: "Webhook endpoint not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"WEBHOOK_ENDPOINT_NOT_FOUND",
									]),
								},
							},
						},
						"409": {
							description: "Another webhook endpoint already uses this URL",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"DUPLICATE_WEBHOOK_URL",
										"WEBHOOK_ENDPOINT_ALREADY_EXISTS",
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
			const { id } = ctx.params;
			const {
				url,
				description,
				enabled_events,
				is_active,
				event_shape,
				api_version,
				metadata,
			} = ctx.body;

			if (enabled_events !== undefined) {
				assertWebhookEventTypes(ctx.context.pluginEvents, enabled_events);
			}
			if (api_version !== undefined) assertWebhookApiVersion(api_version);

			const existing =
				await ctx.context.internalAdapter.findWebhookEndpointById(id);
			if (!existing) {
				throw new ApiError(
					`Webhook endpoint ${id} not found`,
					"WEBHOOK_ENDPOINT_NOT_FOUND",
					404,
				);
			}

			if (url !== undefined && url !== existing.url) {
				const existingByUrl =
					await ctx.context.internalAdapter.findWebhookEndpointByUrl(url);
				if (existingByUrl && existingByUrl.id !== id) {
					throw new ApiError(
						`Another webhook endpoint already uses URL ${url}`,
						"DUPLICATE_WEBHOOK_URL",
						409,
					);
				}
			}

			if (
				(url === undefined || url === existing.url) &&
				(description === undefined || description === existing.description) &&
				(enabled_events === undefined ||
					isDeepStrictEqual(enabled_events, existing.enabled_events)) &&
				(is_active === undefined ||
					(is_active === existing.is_active &&
						(is_active === false ||
							(existing.disabled_reason === null &&
								existing.disabled_at === null &&
								existing.failing_since === null &&
								existing.throttled_until === null)))) &&
				(event_shape === undefined || event_shape === existing.event_shape) &&
				(api_version === undefined || api_version === existing.api_version) &&
				(metadata === undefined ||
					isDeepStrictEqual(metadata, existing.metadata))
			) {
				return ctx.json(existing, { status: 200 });
			}

			const updateData: Record<string, unknown> = {};
			if (url !== undefined) updateData.url = url;
			if (description !== undefined) updateData.description = description;
			if (enabled_events !== undefined)
				updateData.enabled_events = enabled_events;
			if (is_active !== undefined) updateData.is_active = is_active;
			if (event_shape !== undefined) updateData.event_shape = event_shape;
			if (api_version !== undefined) updateData.api_version = api_version;
			if (metadata !== undefined) updateData.metadata = metadata;

			const previousAttributes: Record<string, unknown> = {};
			if (url !== undefined) previousAttributes.url = existing.url;
			if (description !== undefined)
				previousAttributes.description = existing.description;
			if (enabled_events !== undefined)
				previousAttributes.enabled_events = existing.enabled_events;
			if (is_active !== undefined)
				previousAttributes.is_active = existing.is_active;
			if (event_shape !== undefined)
				previousAttributes.event_shape = existing.event_shape;
			if (api_version !== undefined)
				previousAttributes.api_version = existing.api_version;
			if (metadata !== undefined)
				previousAttributes.metadata = existing.metadata;

			try {
				const { result, event } = await atomicStateChange(
					ctx.context.adapter,
					ctx.context.internalAdapter,
					{
						execute: async () => {
							const updated =
								await ctx.context.internalAdapter.updateWebhookEndpoint(
									id,
									updateData,
								);
							if (!updated) {
								throw new ApiError(
									`Webhook endpoint ${id} not found`,
									"WEBHOOK_ENDPOINT_NOT_FOUND",
									404,
								);
							}
							if (is_active === false) {
								await ctx.context.internalAdapter.failQueuedWebhookDeliveries(
									id,
									"Webhook endpoint disabled before delivery",
								);
							}
							return updated;
						},
						event: (updated) => ({
							type: EventsEnum.WEBHOOK_ENDPOINT_UPDATED,
							data: {
								webhook_endpoint: updated,
								previous_attributes: previousAttributes,
							},
							object_type: "webhook_endpoint",
							object_id: id,
							api_version: ctx.context.version,
							request_id: ctx.context.requestId,
							idempotency_key: generateEventIdempotencyKey(
								EventsEnum.WEBHOOK_ENDPOINT_UPDATED,
								id,
							),
						}),
						afterEvent: async ({ event }) => {
							await ctx.context.internalAdapter.createAuditLog({
								action: AuditAction.UPDATE,
								actor_type: AuditActor.API,
								object_type: "webhook_endpoint",
								object_id: id,
								changes: {
									before: previousAttributes,
									after: updateData,
								},
								api_version: event.api_version,
								metadata: { request_id: ctx.context.requestId },
							});
						},
					},
				);

				await runPostCommitEffects(
					{ context: ctx.context },
					{
						event,
						scope: "webhook_endpoint.update",
						task: async () => {},
					},
				);

				return ctx.json(result, { status: 200 });
			} catch (error) {
				if (isWebhookUrlConflict(error)) {
					throw new ApiError(
						`Another webhook endpoint already uses URL ${url}`,
						"DUPLICATE_WEBHOOK_URL",
						409,
					);
				}

				throw error;
			}
		},
	);
export const deleteWebhookEndpoint = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/webhook-endpoints/:id",
		{
			method: "DELETE",
			operationId: "deleteWebhookEndpoint",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.delete],
			params: webhookEndpointRetrieveRequestSchema,
			metadata: {
				openapi: openapi({
					summary: "Delete a webhook endpoint",
					tags: ["Webhooks"],
					description:
						"Soft delete a webhook endpoint in Senly. Any pending webhook deliveries " +
						"for this endpoint will be canceled. Deleted endpoints are no longer returned by active API lookups.",
					responses: {
						"200": {
							description: "Webhook endpoint deleted successfully",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: {
										type: "object",
										properties: {
											id: publicIdOpenApi("we", {
												description: "ID of the deleted webhook endpoint",
											}),
											object: {
												type: "string",
												enum: ["webhook_endpoint"],
											},
											deleted: {
												type: "boolean",
												enum: [true],
											},
										},
										required: ["id", "object", "deleted"],
									},
									example: {
										id: "we_01923f3a-7c2e-7000-8000-000000000070",
										object: "webhook_endpoint",
										deleted: true,
									},
								},
							},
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
							description: "Webhook endpoint not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"WEBHOOK_ENDPOINT_NOT_FOUND",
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

			const existing =
				await ctx.context.internalAdapter.findWebhookEndpointById(id);
			if (!existing) {
				throw new ApiError(
					`Webhook endpoint ${id} not found`,
					"WEBHOOK_ENDPOINT_NOT_FOUND",
					404,
				);
			}

			const { result, event } = await atomicStateChange(
				ctx.context.adapter,
				ctx.context.internalAdapter,
				{
					execute: async () => {
						const deleted =
							await ctx.context.internalAdapter.deleteWebhookEndpoint(id);
						if (!deleted) {
							throw new ApiError(
								`Webhook endpoint ${id} not found`,
								"WEBHOOK_ENDPOINT_NOT_FOUND",
								404,
							);
						}
						return deleted;
					},
					event: () => ({
						type: EventsEnum.WEBHOOK_ENDPOINT_DELETED,
						data: {
							webhook_endpoint: {
								...existing,
								deleted: true,
								deleted_at: toUnix(realClock.now()),
							},
						},
						object_type: "webhook_endpoint",
						object_id: id,
						api_version: ctx.context.version,
						request_id: ctx.context.requestId,
						idempotency_key: generateEventIdempotencyKey(
							EventsEnum.WEBHOOK_ENDPOINT_DELETED,
							id,
						),
					}),
					afterEvent: async ({ event }) => {
						await ctx.context.internalAdapter.createAuditLog({
							action: AuditAction.DELETE,
							actor_type: AuditActor.API,
							object_type: "webhook_endpoint",
							object_id: id,
							changes: { before: existing },
							api_version: event.api_version,
							metadata: { request_id: ctx.context.requestId },
						});
					},
				},
			);

			await runPostCommitEffects(
				{ context: ctx.context },
				{
					event,
					scope: "webhook_endpoint.delete",
					task: async () => {},
				},
			);

			return ctx.json(result, { status: 200 });
		},
	);
export const listWebhookEndpoints = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/webhook-endpoints",
		{
			method: "GET",
			operationId: "listWebhookEndpoints",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			query: webhookEndpointListRequestSchema,
			metadata: {
				$Infer: {
					query: {} as WebhookEndpointListRequest,
				},
				openapi: openapi({
					summary: "List webhook endpoints",
					tags: ["Webhooks"],
					description:
						"List webhook endpoints with optional filtering by active status. " +
						"Results are sorted by creation date descending and support cursor-based pagination.",
					parameters: [
						{
							name: "is_active",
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
								default: "10",
							},
							description: "Number of results to return (1-100)",
						},
						{
							name: "starting_after",
							in: "query",
							required: false,
							schema: publicIdOpenApi("we"),
							description: startingAfterDescription,
						},
						{
							name: "ending_before",
							in: "query",
							required: false,
							schema: publicIdOpenApi("we"),
							description: endingBeforeDescription,
						},
					],
					responses: {
						"200": {
							description: "Webhook endpoints retrieved successfully",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: {
										type: "object",
										properties: {
											object: { type: "string", enum: ["list"] },
											data: {
												type: "array",
												items: webhookEndpointOpenApiSchema,
											},
											has_more: {
												type: "boolean",
												description:
													"Whether there are more results available after this page",
											},
											url: { type: "string" },
										},
										required: ["object", "data", "has_more", "url"],
									},
									example: {
										object: "list",
										data: [webhookEndpointExample],
										has_more: false,
										url: "/api/billing/webhook-endpoints",
									},
								},
							},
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
			const { is_active, limit, starting_after, ending_before } = ctx.query;

			const result = await ctx.context.internalAdapter.listWebhookEndpoints(
				limit,
				starting_after,
				ending_before,
				{
					is_active,
				},
			);

			return ctx.json(result, { status: 200 });
		},
	);

export const sendWebhookEndpointTest = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/webhook-endpoints/:id/test",
		{
			method: "POST",
			operationId: "sendWebhookEndpointTest",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.update],
			params: webhookEndpointRetrieveRequestSchema,
			metadata: {
				openapi: openapi({
					summary: "Send a test event to a webhook endpoint",
					tags: ["Webhooks"],
					description:
						"Send one signed webhook_endpoint.test event to the webhook endpoint and return the delivery. " +
						"The delivery shows in the delivery log with trigger MANUAL, and a failed test delivery does not count toward disabling the endpoint. " +
						"A disabled endpoint is refused with WEBHOOK_ENDPOINT_DISABLED.",
					responses: {
						"200": {
							description: "Test delivery queued",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: { $ref: "#/components/schemas/WebhookDelivery" },
								},
							},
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
							description: "Webhook endpoint not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"WEBHOOK_ENDPOINT_NOT_FOUND",
									]),
								},
							},
						},
						"409": {
							description: "Webhook endpoint is disabled",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"WEBHOOK_ENDPOINT_DISABLED",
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
			const endpoint =
				await ctx.context.internalAdapter.findWebhookEndpointById(
					stripPrefix(ctx.params.id),
				);
			if (!endpoint) throw webhookEndpointNotFound(ctx.params.id);
			if (!endpoint.is_active)
				throw new ApiError(
					`Webhook endpoint ${endpoint.id} is disabled; enable it before sending a test event`,
					"WEBHOOK_ENDPOINT_DISABLED",
					409,
				);
			const delivery =
				await ctx.context.internalAdapter.createWebhookTestDelivery(endpoint, {
					api_version: ctx.context.version,
					request_id: ctx.context.requestId,
				});
			const queues = ctx.context.internalQueues;
			if (queues) {
				await enqueueWebhookDelivery(queues, webhookDeliveryJobData(delivery));
			}
			return ctx.json(delivery, { status: 200 });
		},
	);
