import { isDeepStrictEqual } from "node:util";

import {
	ApiError,
	InvalidTimeZoneError,
	TestClockCustomerImmutableError,
} from "@senly/errors";
import { AuditAction, AuditActor, EventsEnum } from "@senly/shared";

import {
	commonHeaders,
	endingBeforeDescription,
	startingAfterDescription,
} from "@/core/api/constant";
import { requestIdMiddleware } from "@/core/api/middlewares/request-id";
import { versionMiddleware } from "@/core/api/middlewares/version";
import { emitEvent } from "@/core/api/utils/emit-events";
import type { SenlyRequestEventMeta } from "@/core/api/utils/event-schema";
import {
	buildEventData,
	getApiEventMeta,
	getErrorMeta,
} from "@/core/api/utils/event-schema";
import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import type { BetterCallOpenAPISchema } from "@/core/api/utils/openapi";
import { openapi } from "@/core/api/utils/openapi";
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
import { atomicStateChange } from "@/core/atom/atomic-state-change";
import { buildCustomerState } from "@/core/benefits/customer-state";
import { realClock } from "@/core/context/clock";
import {
	isUniqueConstraintViolation,
	violatesConstraint,
} from "@/core/idempotency";
import type {
	CustomerCreate,
	CustomerDeleteResponse,
	CustomerList,
	CustomerResponse,
	CustomerUpdate,
} from "@/core/schemas";
import {
	customerCreateSchema,
	customerListSchema,
	customerRetrieveSchema,
	customerUpdateSchema,
	PUBLISHED_CURRENCIES,
	PUBLISHED_CURRENCY,
} from "@/core/schemas";
import { canApplySubscriptionEvent } from "@/core/subscriptions/lifecycle";
import { canonicalTimeZone } from "@/core/subscriptions/zoned-time";
import { assertTestClocksEnabled } from "@/core/test-clocks/limits";
import type { PaymentContext } from "@/core/types/context";
import type { RateLimiters } from "@/core/types/redis";
import { getAuditIpAddress } from "@/core/utils/request-ip";

import { createPaymentEndpoint } from "../..";

const customerResponseSchema: BetterCallOpenAPISchema = {
	type: "object",
	properties: {
		id: {
			type: "string",
			description: "Unique customer identifier",
		},
		object: {
			type: "string",
			enum: ["customer"],
		},
		email: {
			type: "string",
			format: "email",
		},
		first_name: {
			type: "string",
		},
		last_name: {
			type: "string",
			nullable: true,
		},
		phone_number: {
			type: "string",
			nullable: true,
		},
		external_id: {
			type: "string",
			nullable: true,
			description: "Customer identifier in an external system",
		},
		time_zone: {
			type: "string",
			nullable: true,
			description:
				"The customer's IANA time zone, or null for the default zone",
		},
		account_reference: {
			type: "string",
			nullable: true,
			description:
				"Stable account number the customer types as the paybill account to top up the balance, such as ACC-7KQ4M2XD",
		},
		default_payment_method: {
			type: "string",
			nullable: true,
		},
		test_clock_id: {
			type: "string",
			nullable: true,
			description: "The test clock the customer is on, or null for real time",
		},
		balances: {
			type: "object",
			additionalProperties: { type: "integer" },
			description:
				"Credit the customer holds per ISO currency code, in minor units",
		},
		deleted: {
			type: "boolean",
		},
		deleted_at: {
			type: "integer",
			nullable: true,
		},
		metadata: {
			type: "object",
			additionalProperties: {
				type: "string",
			},
		},
		created_at: {
			type: "integer",
			description: "Unix timestamp",
		},
		updated_at: {
			type: "integer",
			nullable: true,
			description: "Unix timestamp",
		},
	},
	required: [
		"id",
		"object",
		"email",
		"first_name",
		"default_payment_method",
		"external_id",
		"balances",
		"deleted",
		"deleted_at",
		"created_at",
	],
};

const getCustomerEventRequestMeta = (
	ctx: {
		context: PaymentContext & { requestId?: string };
		request?: Request;
	},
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

const isCustomerUniqueConflict = (
	cause: unknown,
	key?: "id" | "phone_number" | "external_id",
) => {
	if (key === "id") return violatesConstraint(cause, "customers_pkey");
	if (key === "phone_number")
		return violatesConstraint(cause, "customer_phone_number_idx");
	if (key === "external_id")
		return violatesConstraint(cause, "customer_external_id_idx");

	return isUniqueConstraintViolation(cause);
};

const emitCustomerFailure = (
	ctx: {
		context: PaymentContext & { requestId?: string };
		request?: Request;
	},
	options: {
		type: string;
		route: string;
		startedAt: number;
		error: unknown;
		customerId?: string | null;
		input?: Record<string, unknown>;
	},
) => {
	const errorMeta = getErrorMeta(options.error);

	emitEvent(ctx.context, {
		type: options.type,
		data: buildEventData({
			domain: "customer",
			action: options.type.replace(/^customer\./, ""),
			outcome: "failed",
			resource: options.customerId ? { id: options.customerId } : null,
			request: getCustomerEventRequestMeta(
				ctx,
				options.route,
				options.startedAt,
				errorMeta.statusCode,
			),
			details: {
				input: options.input ?? null,
			},
			error: errorMeta,
		}),
	});
};

const customerExample = {
	id: "cus_01923f3a-7c2e-7000-8000-000000000001",
	object: "customer",
	email: "amina.wanjiru@example.co.ke",
	first_name: "Amina",
	last_name: "Wanjiru",
	phone_number: "+254712345678",
	external_id: "crm_8842",
	time_zone: "Africa/Nairobi",
	account_reference: "ACC-7KQ4M2XD",
	default_payment_method: null,
	test_clock_id: null,
	balances: { [PUBLISHED_CURRENCY]: 5000 },
	deleted: false,
	deleted_at: null,
	metadata: {
		plan_tier: "growth",
	},
	created_at: 1756290000,
	updated_at: null,
};

const customerStateExample = {
	object: "customer_state",
	customer_id: "cus_01923f3a-7c2e-7000-8000-000000000001",
	version: 4,
	generated_at: 1756290600,
	benefits: [
		{
			benefit_id: "ben_01923f3a-7c2e-7000-8000-000000000010",
			slug: "api-credits",
			name: "API credits",
			type: "CREDITS",
			meter_slug: "api-calls",
			units: 1000,
			available: 640,
			credits: [
				{
					grant_id: "bgr_01923f3a-7c2e-7000-8000-000000000020",
					remaining: 640,
					expires_at: null,
				},
			],
			grants: [
				{
					id: "bgr_01923f3a-7c2e-7000-8000-000000000020",
					granted_at: 1756290000,
					properties: { meter_slug: "api-calls", units: 1000 },
					source: {
						kind: "subscription",
						subscription_id: "sub_01923f3a-7c2e-7000-8000-000000000030",
						status: "ACTIVE",
						current_period_end: 1758968400,
						cancel_at_period_end: false,
					},
				},
			],
		},
		{
			benefit_id: "ben_01923f3a-7c2e-7000-8000-000000000011",
			slug: "team-seats",
			name: "Team seats",
			type: "LIMIT",
			key: "seats",
			limit: 10,
			grants: [
				{
					id: "bgr_01923f3a-7c2e-7000-8000-000000000021",
					granted_at: 1756290000,
					properties: { key: "seats", limit: 10 },
					source: {
						kind: "subscription",
						subscription_id: "sub_01923f3a-7c2e-7000-8000-000000000030",
						status: "ACTIVE",
						current_period_end: 1758968400,
						cancel_at_period_end: false,
					},
				},
			],
		},
	],
	limits: [
		{
			key: "seats",
			limit: 10,
			used: 4,
			remaining: 6,
			source: {
				kind: "benefit",
				benefit_id: "ben_01923f3a-7c2e-7000-8000-000000000011",
			},
		},
	],
	usage_limits: [
		{
			usage_alert_id: "ua_01923f3a-7c2e-7000-8000-000000000040",
			meter_id: "mtr_01923f3a-7c2e-7000-8000-000000000041",
			meter_slug: "api-calls",
			subscription_item_id: null,
			limit: 5000,
			usage: 5000,
			period_start: 1756252800,
			blocked: true,
		},
	],
};

const customerStateDescription =
	"Returns the benefits a customer holds through live grants, with the source of each grant. `allowed` from `check` and `checkFlag` means the customer holds a live grant. `limits` lists one enforced limit per key, from LIMIT benefits and entitlement overrides, with the `used` count kept through POST /customers/:id/limit_usage and `remaining` (limit minus used, negative when used passes the limit); `limit(state, key)` returns it. `usage_limits` lists each usage alert limit with the period's usage; `checkUsage` returns `allowed: false` while a limit blocks the meter. The server decides access with a fresh `state()`. On `customer.state_changed` or `benefit.updated`, apps refetch the state and keep it when its `version` is higher than the one held.";

const customerStateResponses = {
	"200": {
		description: "Customer state retrieved successfully",
		headers: { ...commonHeaders },
		content: {
			"application/json": {
				schema: { $ref: "#/components/schemas/CustomerState" },
				example: customerStateExample,
			},
		},
	},
	"403": originForbiddenResponse,
	"404": {
		description: "Customer not found",
		headers: { ...commonHeaders },
		content: {
			"application/json": {
				schema: errorSchema("invalid_request_error", ["CUSTOMER_NOT_FOUND"]),
			},
		},
	},
	"429": rateLimitResponse,
	"500": internalErrorResponse,
	"503": serviceUnavailableResponse,
};

const decodePathParam = (value: string): string => {
	try {
		return decodeURIComponent(value);
	} catch (error) {
		if (error instanceof URIError) return value;
		throw error;
	}
};

export { anonymizeCustomer, exportCustomer } from "./privacy";

export const createCustomer = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/customers",
		{
			method: "POST",
			operationId: "createCustomer",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.create],
			body: customerCreateSchema,
			metadata: {
				$Infer: {
					body: {} as CustomerCreate,
				},
				openapi: openapi({
					summary: "Create a customer",
					tags: ["Customers"],
					description: "Create a new customer",
					requestBody: {
						content: {
							"application/json": {
								schema: {
									type: "object",
									properties: {
										id: {
											type: "string",
											format: "uuid",
											description: "Optional custom ID (UUIDv7)",
										},
										email: {
											type: "string",
											format: "email",
											description: "Customer's email address",
										},
										first_name: {
											type: "string",
											minLength: 1,
											maxLength: 50,
											description: "Customer's first name",
										},
										last_name: {
											type: "string",
											minLength: 1,
											maxLength: 50,
											description: "Customer's last name",
										},
										phone_number: {
											type: "string",
											pattern: "^\\+254\\d{9}$",
											description: "Kenyan phone number in E.164 format",
										},
										external_id: {
											type: "string",
											minLength: 1,
											maxLength: 255,
											description: "Customer identifier in an external system",
										},
										time_zone: {
											type: "string",
											maxLength: 64,
											description:
												"IANA time zone for the customer's new subscriptions, such as Africa/Nairobi",
										},
										metadata: {
											type: "object",
											additionalProperties: {
												type: "string",
											},
											description: "Arbitrary key-value pairs",
										},
										test_clock_id: {
											type: "string",
											description:
												"Test clock to put the customer on; it can't change later",
										},
									},
									required: ["email", "first_name"],
								},
								example: {
									email: "amina.wanjiru@example.co.ke",
									first_name: "Amina",
									last_name: "Wanjiru",
									phone_number: "+254712345678",
									time_zone: "Africa/Nairobi",
									external_id: "crm_8842",
									metadata: {
										plan_tier: "growth",
									},
								},
							},
						},
					},
					responses: {
						"201": {
							description: "Customer created successfully",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: customerResponseSchema,
									example: customerExample,
								},
							},
						},
						"400": {
							description:
								"Invalid request body or time zone, or the test clock is full",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema(
										"invalid_request_error",
										[
											"VALIDATION_ERROR",
											"INVALID_JSON",
											"INVALID_TIME_ZONE",
											"TEST_CLOCK_CUSTOMER_LIMIT",
										],
										{ includeParam: true },
									),
								},
							},
						},
						"403": originForbiddenResponse,
						"404": {
							description:
								"Test clocks are turned off, or the test clock does not exist",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"TEST_CLOCK_NOT_FOUND",
										"TEST_CLOCKS_DISABLED",
									]),
								},
							},
						},
						"409": {
							description:
								"Customer with this ID, phone number, or external ID already exists",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"CUSTOMER_ALREADY_EXISTS",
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
			const {
				id,
				email,
				first_name,
				last_name,
				phone_number,
				external_id,
				time_zone,
				metadata,
				test_clock_id,
			} = ctx.body;

			try {
				let billingTimeZone: string | undefined;
				if (time_zone !== undefined) {
					const zone = canonicalTimeZone(time_zone);
					if (zone === null) throw new InvalidTimeZoneError(time_zone);
					billingTimeZone = zone;
				}
				if (test_clock_id !== undefined) {
					assertTestClocksEnabled(ctx.context);
				}
				const { result, event } = await atomicStateChange<CustomerResponse>(
					ctx.context.adapter,
					ctx.context.internalAdapter,
					{
						execute: async () => {
							return await ctx.context.internalAdapter.createCustomer({
								id,
								email,
								first_name,
								last_name,
								phone_number,
								external_id,
								time_zone: billingTimeZone,
								metadata,
								test_clock_id,
							});
						},
						event: (customer) => ({
							type: EventsEnum.CUSTOMER_CREATED,
							data: { customer },
							object_type: "customer",
							object_id: customer.id,
							api_version: ctx.context.version,
							request_id: ctx.context.requestId,
							idempotency_key: generateEventIdempotencyKey(
								EventsEnum.CUSTOMER_CREATED,
								customer.id,
							),
						}),
						afterEvent: async ({ result: customer, event }) => {
							await ctx.context.internalAdapter.createAuditLog({
								action: AuditAction.CREATE,
								actor_type: AuditActor.API,
								object_type: "customer",
								object_id: customer.id,
								changes: { after: customer },
								api_version: event.api_version,
								ip_address: getAuditIpAddress(ctx.request, ctx.context.options),
								user_agent: ctx.request?.headers.get("user-agent") ?? undefined,
								metadata: {
									request_id: ctx.context.requestId,
								},
							});
						},
					},
				);

				await runPostCommitEffects(ctx, {
					event,
					scope: "customer.create",
					task: async () => {
						emitEvent(ctx.context, {
							type: "customer.created",
							data: buildEventData({
								domain: "customer",
								action: "created",
								resource: result,
								request: getCustomerEventRequestMeta(
									ctx,
									"/customers",
									startedAt,
									201,
								),
								apiEvent: getApiEventMeta(event),
							}),
						});
					},
				});

				return ctx.json(result, { status: 201 });
			} catch (error) {
				if (isCustomerUniqueConflict(error, "id")) {
					throw new ApiError(
						"Customer with this ID already exists",
						"CUSTOMER_ALREADY_EXISTS",
						409,
					);
				}
				if (isCustomerUniqueConflict(error, "phone_number")) {
					throw new ApiError(
						"Customer with this phone number already exists",
						"CUSTOMER_ALREADY_EXISTS",
						409,
					);
				}
				if (isCustomerUniqueConflict(error, "external_id")) {
					throw new ApiError(
						"Customer with this external ID already exists",
						"CUSTOMER_ALREADY_EXISTS",
						409,
					);
				}
				emitCustomerFailure(ctx, {
					type: "customer.create_failed",
					route: "/customers",
					startedAt,
					error,
					input: {
						id: id ?? null,
						email,
						first_name,
						last_name: last_name ?? null,
						time_zone: time_zone ?? null,
						phone_number: phone_number ?? null,
						external_id: external_id ?? null,
						metadata: metadata ?? {},
					},
				});
				throw error;
			}
		},
	);

export const retrieveCustomer = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/customers/:id",
		{
			method: "GET",
			operationId: "retrieveCustomer",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			params: customerRetrieveSchema,
			metadata: {
				$Infer: {
					body: {},
				},
				openapi: openapi({
					summary: "Retrieve a customer",
					tags: ["Customers"],
					description: "Retrieve an existing customer by ID",
					parameters: [
						{
							name: "id",
							in: "path",
							required: true,
							description: "The customer's identifier",
						},
					],
					responses: {
						"200": {
							description: "Customer retrieved successfully",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: customerResponseSchema,
									example: customerExample,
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
							description: "Customer not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"CUSTOMER_NOT_FOUND",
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
			const { id } = ctx.params;

			try {
				const customer = await ctx.context.internalAdapter.findCustomerById(id);

				if (!customer) {
					throw new ApiError(
						`No customer found with id: '${id}'`,
						"CUSTOMER_NOT_FOUND",
						404,
					);
				}

				emitEvent(ctx.context, {
					type: "customer.retrieved",
					data: buildEventData({
						domain: "customer",
						action: "retrieved",
						resource: customer,
						request: getCustomerEventRequestMeta(
							ctx,
							"/customers/:id",
							startedAt,
							200,
						),
					}),
				});

				return ctx.json(customer, { status: 200 });
			} catch (error) {
				emitCustomerFailure(ctx, {
					type: "customer.retrieve_failed",
					route: "/customers/:id",
					startedAt,
					error,
					customerId: id,
				});
				throw error;
			}
		},
	);

export const retrieveCustomerState = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/customers/:id/state",
		{
			method: "GET",
			operationId: "retrieveCustomerState",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			params: customerRetrieveSchema,
			metadata: {
				$Infer: {
					body: {},
				},
				openapi: openapi({
					summary: "Retrieve a customer's state",
					tags: ["Customers"],
					description: customerStateDescription,
					parameters: [
						{
							name: "id",
							in: "path",
							required: true,
							description: "The customer's identifier",
						},
					],
					responses: {
						...customerStateResponses,
						"400": {
							description: "Invalid path parameter",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema(
										"invalid_request_error",
										["VALIDATION_ERROR"],
										{
											includeParam: true,
										},
									),
								},
							},
						},
					},
				}),
			},
		},
		async (ctx) => {
			const { id } = ctx.params;
			const state = await buildCustomerState(ctx.context.internalAdapter, id);

			if (!state) {
				throw new ApiError(
					`No customer found with id: '${id}'`,
					"CUSTOMER_NOT_FOUND",
					404,
				);
			}

			return ctx.json(state, { status: 200 });
		},
	);

export const retrieveCustomerStateByExternalId = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/customers/external/:external_id/state",
		{
			method: "GET",
			operationId: "retrieveCustomerStateByExternalId",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			metadata: {
				$Infer: {
					body: {},
				},
				openapi: openapi({
					summary: "Retrieve a customer's state by external id",
					tags: ["Customers"],
					description: customerStateDescription,
					parameters: [
						{
							name: "external_id",
							in: "path",
							required: true,
							schema: {
								type: "string",
							},
							description:
								"The customer's identifier in an external system, percent-encoded",
						},
					],
					responses: customerStateResponses,
				}),
			},
		},
		async (ctx) => {
			const externalId = ctx.request
				? decodePathParam(ctx.params.external_id)
				: ctx.params.external_id;
			const customer =
				await ctx.context.internalAdapter.findCustomerByExternalId(externalId);
			const state = customer
				? await buildCustomerState(ctx.context.internalAdapter, customer.id)
				: null;

			if (!state) {
				throw new ApiError(
					`No customer found with external_id: '${externalId}'`,
					"CUSTOMER_NOT_FOUND",
					404,
				);
			}

			return ctx.json(state, { status: 200 });
		},
	);

export const updateCustomer = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/customers/:id",
		{
			method: "PUT",
			operationId: "updateCustomer",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.update],
			params: customerRetrieveSchema,
			body: customerUpdateSchema,
			metadata: {
				$Infer: {
					body: {} as CustomerUpdate,
				},
				openapi: openapi({
					summary: "Update a customer",
					tags: ["Customers"],
					description:
						"Update an existing customer. Only the provided fields will be updated.",
					requestBody: {
						content: {
							"application/json": {
								schema: {
									type: "object",
									properties: {
										email: {
											type: "string",
											format: "email",
											description: "Customer's email address",
										},
										first_name: {
											type: "string",
											minLength: 1,
											maxLength: 50,
											description: "Customer's first name",
										},
										last_name: {
											type: "string",
											minLength: 1,
											maxLength: 50,
											description: "Customer's last name",
										},
										phone_number: {
											type: "string",
											pattern: "^\\+254\\d{9}$",
											description: "Kenyan phone number in E.164 format",
										},
										external_id: {
											type: "string",
											minLength: 1,
											maxLength: 255,
											nullable: true,
											description:
												"Customer identifier in an external system; set null to clear it",
										},
										time_zone: {
											type: "string",
											maxLength: 64,
											nullable: true,
											description:
												"IANA time zone for the customer's new subscriptions, such as Europe/London; set null to use the default zone",
										},
										metadata: {
											type: "object",
											additionalProperties: {
												type: "string",
											},
											description: "Arbitrary key-value pairs",
										},
										default_payment_method: {
											type: "string",
											description: "Default payment method for the customer",
										},
									},
								},
								example: {
									phone_number: "+254722334455",
									time_zone: "Europe/London",
									metadata: {
										plan_tier: "scale",
									},
								},
							},
						},
					},
					responses: {
						"200": {
							description: "Customer updated successfully",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: customerResponseSchema,
									example: {
										...customerExample,
										phone_number: "+254722334455",
										time_zone: "Europe/London",
										metadata: {
											plan_tier: "scale",
										},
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
											"INVALID_TIME_ZONE",
											"TEST_CLOCK_CUSTOMER_IMMUTABLE",
										],
										{ includeParam: true },
									),
								},
							},
						},
						"403": originForbiddenResponse,
						"404": {
							description: "Customer not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"CUSTOMER_NOT_FOUND",
									]),
								},
							},
						},
						"409": {
							description:
								"Phone number or external ID already in use by another customer",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"EXTERNAL_ID_ALREADY_IN_USE",
										"PHONE_NUMBER_ALREADY_IN_USE",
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
			const { id } = ctx.params;
			const {
				email,
				first_name,
				last_name,
				phone_number,
				default_payment_method,
				external_id,
				time_zone,
				metadata,
			} = ctx.body;

			try {
				const billingTimeZone =
					time_zone === undefined || time_zone === null
						? time_zone
						: canonicalTimeZone(time_zone);
				if (typeof time_zone === "string" && billingTimeZone === null) {
					throw new InvalidTimeZoneError(time_zone);
				}

				const existing = await ctx.context.internalAdapter.findCustomerById(id);

				if (!existing) {
					throw new ApiError(
						`No customer found with id: '${id}'`,
						"CUSTOMER_NOT_FOUND",
						404,
					);
				}

				if (ctx.body.test_clock_id !== undefined) {
					throw new TestClockCustomerImmutableError({
						customerId: existing.id,
						testClockId: existing.test_clock_id,
					});
				}

				if (
					(email === undefined || email.toLowerCase() === existing.email) &&
					(first_name === undefined || first_name === existing.first_name) &&
					(last_name === undefined || last_name === existing.last_name) &&
					(phone_number === undefined ||
						phone_number === existing.phone_number) &&
					(default_payment_method === undefined ||
						default_payment_method === existing.default_payment_method) &&
					(external_id === undefined || external_id === existing.external_id) &&
					(billingTimeZone === undefined ||
						billingTimeZone === existing.time_zone) &&
					(metadata === undefined ||
						isDeepStrictEqual(metadata, existing.metadata))
				) {
					return ctx.json(existing, { status: 200 });
				}

				const previous_attributes: Record<string, unknown> = {};
				if (email !== undefined && email !== existing.email)
					previous_attributes.email = existing.email;
				if (first_name !== undefined && first_name !== existing.first_name)
					previous_attributes.first_name = existing.first_name;
				if (last_name !== undefined && last_name !== existing.last_name)
					previous_attributes.last_name = existing.last_name;
				if (
					phone_number !== undefined &&
					phone_number !== existing.phone_number
				)
					previous_attributes.phone_number = existing.phone_number;
				if (
					default_payment_method !== undefined &&
					default_payment_method !== existing.default_payment_method
				)
					previous_attributes.default_payment_method =
						existing.default_payment_method;
				if (external_id !== undefined && external_id !== existing.external_id)
					previous_attributes.external_id = existing.external_id;
				if (
					billingTimeZone !== undefined &&
					billingTimeZone !== existing.time_zone
				)
					previous_attributes.time_zone = existing.time_zone;
				if (metadata !== undefined)
					previous_attributes.metadata = existing.metadata;

				const { result, event } = await atomicStateChange<CustomerResponse>(
					ctx.context.adapter,
					ctx.context.internalAdapter,
					{
						execute: () => {
							return ctx.context.internalAdapter.updateCustomer(id, {
								email,
								first_name,
								last_name,
								phone_number,
								default_payment_method,
								external_id,
								metadata,
								time_zone: billingTimeZone,
							});
						},

						afterEvent: async ({ result: customer, event }) => {
							await ctx.context.internalAdapter.createAuditLog({
								action: AuditAction.UPDATE,
								actor_type: AuditActor.API,
								object_type: "customer",
								object_id: customer.id,
								changes: {
									before: previous_attributes,
									after: customer,
								},
								api_version: event.api_version,
								ip_address: getAuditIpAddress(ctx.request, ctx.context.options),
								user_agent: ctx.request?.headers.get("user-agent") ?? undefined,
								metadata: {
									request_id: ctx.context.requestId,
								},
							});
						},

						event: (customer) => ({
							type: EventsEnum.CUSTOMER_UPDATED,
							data: { customer, previous_attributes },
							object_type: "customer",
							object_id: customer.id,
							api_version: ctx.context.version,
							request_id: ctx.context.requestId,
							idempotency_key: generateEventIdempotencyKey(
								EventsEnum.CUSTOMER_UPDATED,
								customer.id,
							),
						}),
					},
				);

				await runPostCommitEffects(
					ctx as {
						context: PaymentContext & { requestId?: string };
						request?: Request;
					},
					{
						event,
						scope: "customer.update",
						task: async () => {
							emitEvent(ctx.context, {
								type: "customer.updated",
								data: buildEventData({
									domain: "customer",
									action: "updated",
									resource: result,
									request: getCustomerEventRequestMeta(
										ctx,
										"/customers/:id",
										startedAt,
										200,
									),
									apiEvent: getApiEventMeta(event),
									details: {
										previousAttributes: previous_attributes,
									},
								}),
							});
						},
					},
				);

				return ctx.json(result, { status: 200 });
			} catch (error) {
				if (isCustomerUniqueConflict(error, "phone_number")) {
					throw new ApiError(
						"A customer with this phone number already exists",
						"PHONE_NUMBER_ALREADY_IN_USE",
						409,
					);
				}
				if (isCustomerUniqueConflict(error, "external_id")) {
					throw new ApiError(
						"This external ID is already in use by another customer",
						"EXTERNAL_ID_ALREADY_IN_USE",
						409,
					);
				}
				emitCustomerFailure(ctx, {
					type: "customer.update_failed",
					route: "/customers/:id",
					startedAt,
					error,
					customerId: id,
					input: {
						email: email ?? null,
						first_name: first_name ?? null,
						last_name: last_name ?? null,
						phone_number: phone_number ?? null,
						default_payment_method: default_payment_method ?? null,
						external_id: external_id ?? null,
						time_zone: time_zone ?? null,
						metadata: metadata ?? null,
					},
				});
				throw error;
			}
		},
	);

export const deleteCustomer = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/customers/:id",
		{
			method: "DELETE",
			operationId: "deleteCustomer",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.delete],
			params: customerRetrieveSchema,
			metadata: {
				$Infer: {
					body: {},
				},
				openapi: openapi({
					summary: "Delete a customer",
					tags: ["Customers"],
					description:
						"Permanently delete a customer. This cannot be undone. Subscriptions that have not ended must be canceled first, and any remaining balance must be refunded or debited.",
					responses: {
						"200": {
							description: "Customer deleted successfully",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: {
										type: "object",
										properties: {
											id: {
												type: "string",
											},
											object: {
												type: "string",
												enum: ["customer"],
											},
											deleted: {
												type: "boolean",
												enum: [true],
											},
										},
										required: ["id", "object", "deleted"],
									},
									example: {
										id: "cus_01923f3a-7c2e-7000-8000-000000000001",
										object: "customer",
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
							description: "Customer not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"CUSTOMER_NOT_FOUND",
									]),
								},
							},
						},
						"409": {
							description:
								"Customer has subscriptions that have not ended and must be canceled first, or holds a balance that must be refunded or debited first",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"CUSTOMER_HAS_ACTIVE_SUBSCRIPTIONS",
										"CUSTOMER_HAS_BALANCE",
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
			const { id } = ctx.params;

			try {
				const existing = await ctx.context.internalAdapter.findCustomerById(id);

				if (!existing) {
					throw new ApiError(
						`No customer found with id: '${id}'`,
						"CUSTOMER_NOT_FOUND",
						404,
					);
				}

				const liveSubscriptions = (
					await ctx.context.internalAdapter.findSubscriptionsByCustomer(id)
				).filter((subscription) =>
					canApplySubscriptionEvent(subscription.status, { type: "CANCEL" }),
				);

				if (liveSubscriptions.length > 0) {
					throw new ApiError(
						"Cannot delete a customer with subscriptions that have not ended. Cancel those subscriptions first.",
						"CUSTOMER_HAS_ACTIVE_SUBSCRIPTIONS",
						409,
					);
				}

				const { result, event } =
					await atomicStateChange<CustomerDeleteResponse>(
						ctx.context.adapter,
						ctx.context.internalAdapter,
						{
							execute: () => {
								return ctx.context.internalAdapter.deleteCustomer(id);
							},

							event: (customer) => ({
								type: EventsEnum.CUSTOMER_DELETED,
								data: {
									customer: {
										id: customer.id,
										object: "customer",
										deleted: true,
									},
								},
								object_type: "customer",
								object_id: customer.id,
								api_version: ctx.context.version,
								request_id: ctx.context.requestId,
								idempotency_key: generateEventIdempotencyKey(
									EventsEnum.CUSTOMER_DELETED,
									id,
								),
							}),

							afterEvent: async ({ event }) => {
								await ctx.context.internalAdapter.createAuditLog({
									action: AuditAction.DELETE,
									actor_type: AuditActor.API,
									object_type: "customer",
									object_id: id,
									changes: { before: existing },
									api_version: event.api_version,
									ip_address: getAuditIpAddress(
										ctx.request,
										ctx.context.options,
									),
									user_agent:
										ctx.request?.headers.get("user-agent") ?? undefined,
									metadata: {
										request_id: ctx.context.requestId,
									},
								});
							},
						},
					);

				await runPostCommitEffects(
					ctx as {
						context: PaymentContext & { requestId?: string };
						request?: Request;
					},
					{
						event,
						scope: "customer.delete",
						task: async () => {
							emitEvent(ctx.context, {
								type: "customer.deleted",
								data: buildEventData({
									domain: "customer",
									action: "deleted",
									resource: existing,
									request: getCustomerEventRequestMeta(
										ctx,
										"/customers/:id",
										startedAt,
										200,
									),
									apiEvent: getApiEventMeta(event),
									related: {
										deletion: result,
									},
									details: {
										subscriptions: {
											activeCount: liveSubscriptions.length,
										},
									},
								}),
							});
						},
					},
				);

				return ctx.json(result, { status: 200 });
			} catch (error) {
				emitCustomerFailure(ctx, {
					type: "customer.delete_failed",
					route: "/customers/:id",
					startedAt,
					error,
					customerId: id,
				});
				throw error;
			}
		},
	);

export const listCustomers = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/customers",
		{
			method: "GET",
			operationId: "listCustomers",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			query: customerListSchema,
			metadata: {
				$Infer: {
					query: {} as CustomerList,
				},
				openapi: openapi({
					summary: "List customers",
					tags: ["Customers"],
					description:
						"List all customers, with optional filtering and cursor-based pagination.",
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
								description:
									"Number of customers to return. Between 1 and 100.",
							},
						},
						{
							name: "starting_after",
							in: "query",
							required: false,
							schema: { type: "string" },
							description: startingAfterDescription,
						},
						{
							name: "ending_before",
							in: "query",
							required: false,
							schema: { type: "string" },
							description: endingBeforeDescription,
						},
						{
							name: "email",
							in: "query",
							required: false,
							schema: {
								type: "string",
								format: "email",
								description: "Filter by exact email address.",
							},
						},
						{
							name: "phone_number",
							in: "query",
							required: false,
							schema: {
								type: "string",
								description: "Filter by exact phone number.",
							},
						},
						{
							name: "external_id",
							in: "query",
							required: false,
							schema: {
								type: "string",
								minLength: 1,
								maxLength: 255,
								description: "Filter by exact external identifier.",
							},
						},
						{
							name: "balance_gt",
							in: "query",
							required: false,
							schema: {
								type: "integer",
								minimum: 0,
								description:
									"Return only customers whose balance in cents is above this amount. balance_gt=0 lists the customers who hold credit.",
							},
						},
						{
							name: "currency",
							in: "query",
							required: false,
							schema: {
								type: "string",
								enum: [...PUBLISHED_CURRENCIES],
								description: "Filter balance_gt to a single currency.",
							},
						},
						{
							name: "test_clock_id",
							in: "query",
							required: false,
							schema: {
								type: "string",
								description:
									"Return only the customers on this test clock, such as clock_01923f3a-7c2e-7000-8000-000000000004.",
							},
						},
					],
					responses: {
						"200": {
							description: "A paginated list of customers",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: {
										type: "object",
										properties: {
											object: {
												type: "string",
												enum: ["list"],
											},
											data: {
												type: "array",
												items: customerResponseSchema,
											},
											has_more: {
												type: "boolean",
												description:
													"Whether there are more results beyond this page.",
											},
											url: {
												type: "string",
												description: "The URL for this list endpoint.",
											},
										},
										required: ["object", "data", "has_more", "url"],
									},
									example: {
										object: "list",
										data: [customerExample],
										has_more: false,
										url: "/api/billing/customers",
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
			const startedAt = realClock.now().getTime();
			const {
				limit,
				starting_after,
				ending_before,
				email,
				phone_number,
				external_id,
				balance_gt,
				currency,
				test_clock_id,
			} = ctx.query;

			try {
				const customers = await ctx.context.internalAdapter.listCustomers(
					limit,
					starting_after,
					ending_before,
					{
						email,
						phone_number,
						external_id,
						balance_gt,
						currency,
						test_clock_id,
					},
				);

				emitEvent(ctx.context, {
					type: "customer.listed",
					data: buildEventData({
						domain: "customer",
						action: "listed",
						resource: customers,
						request: getCustomerEventRequestMeta(
							ctx,
							"/customers",
							startedAt,
							200,
						),
						details: {
							summary: {
								count: customers.data.length,
								hasMore: customers.has_more,
							},
							query: {
								limit: limit ?? null,
								starting_after: starting_after ?? null,
								ending_before: ending_before ?? null,
								email: email ?? null,
								phone_number: phone_number ?? null,
								external_id: external_id ?? null,
								balance_gt: balance_gt ?? null,
								test_clock_id: test_clock_id ?? null,
							},
						},
					}),
				});

				return ctx.json(customers, { status: 200 });
			} catch (error) {
				emitCustomerFailure(ctx, {
					type: "customer.list_failed",
					route: "/customers",
					startedAt,
					error,
					input: {
						limit: limit ?? null,
						starting_after: starting_after ?? null,
						ending_before: ending_before ?? null,
						email: email ?? null,
						phone_number: phone_number ?? null,
						external_id: external_id ?? null,
						balance_gt: balance_gt ?? null,
						test_clock_id: test_clock_id ?? null,
					},
				});
				throw error;
			}
		},
	);
