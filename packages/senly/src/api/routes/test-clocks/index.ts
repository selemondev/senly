import {
	ApiError,
	InvalidTestClockOutcomeError,
	TestClockAccountNotOnClockError,
	TestClockAdvanceTooFarError,
	TestClockNoNextEventError,
	TestClockAdvancingError,
	TestClockNotFoundError,
	TestClocksDisabledError,
	TestClockTimeBackwardsError,
} from "@senly/errors";
import { testClockLifecycle } from "@senly/machines/test_clock/test_clock.transition.machine";
import {
	AuditActor,
	EventsEnum,
	SubscriptionStatus,
	TestClockStatus,
	money,
} from "@senly/shared";

import {
	commonHeaders,
	endingBeforeDescription,
	startingAfterDescription,
} from "@/core/api/constant";
import { requestIdMiddleware } from "@/core/api/middlewares/request-id";
import { versionMiddleware } from "@/core/api/middlewares/version";
import { emitEvent } from "@/core/api/utils/emit-events";
import { buildEventData, getApiEventMeta } from "@/core/api/utils/event-schema";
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
import { fixedClock, runWithClock } from "@/core/context/clock";
import { getAdapterOperations } from "@/core/db/hooks";
import { addPrefix } from "@/core/db/utils";
import { toBaseUnits } from "@/core/payments/asset-amount";
import {
	deliverToSenly,
	simulatePaybill,
} from "@/core/providers/daraja/simulator";
import { enqueueTestClockAdvance } from "@/core/queue/queues/jobs";
import type {
	EventResponse,
	TestClockAdvance,
	TestClockCreate,
	TestClockList,
	TestClockOutcomes,
	TestClockTransfer,
	TestClockTransferResponse,
} from "@/core/schemas";
import {
	testClockAdvanceSchema,
	testClockCreateSchema,
	testClockListSchema,
	testClockOutcomesSchema,
	testClockRetrieveSchema,
	testClockTransferSchema,
} from "@/core/schemas";
import { resolveBillingTimeZone } from "@/core/subscriptions/zoned-time";
import {
	deleteTestClockInTransaction,
	failLostTestClockAdvance,
	latestAllowedAdvance,
	runTestClockDeletionEffects,
} from "@/core/test-clocks";
import { settleTestClock } from "@/core/test-clocks/events";
import { findNextBillingEvent } from "@/core/test-clocks/next-event";
import {
	TEST_CLOCK_OUTCOMES,
	type TestClockOutcomeName,
} from "@/core/test-clocks/outcomes";
import type { PaymentContext, TestClockResponse } from "@/core/types/context";
import type { RateLimiters } from "@/core/types/redis";

import { createPaymentEndpoint } from "../..";

type RouteContext = PaymentContext & { requestId?: string };

const use = (rateLimiter: RateLimiters, limiter: keyof RateLimiters) => [
	versionMiddleware,
	requestIdMiddleware,
	rateLimiter[limiter],
];
const responses = (description: string, status = "200") => ({
	[status]: { description, headers: { ...commonHeaders } },
});

const ADVANCE_FROM = testClockLifecycle.sources({ type: "ADVANCE" });
const ADVANCE_ABORTED_FROM = {
	[TestClockStatus.READY]: testClockLifecycle.sources({
		type: "ADVANCE_ABORTED",
		previous: TestClockStatus.READY,
	}),
	[TestClockStatus.FAILED]: testClockLifecycle.sources({
		type: "ADVANCE_ABORTED",
		previous: TestClockStatus.FAILED,
	}),
};

const assertEnabled = (context: PaymentContext) => {
	if (!context.options.testClocks) throw new TestClocksDisabledError();
};

const requireClock = async (
	context: PaymentContext,
	id: string,
): Promise<TestClockResponse> => {
	const clock = await context.internalAdapter.findTestClockById(id);
	if (!clock) throw new TestClockNotFoundError(id);
	return clock;
};

const inactiveNetwork = (network: string) =>
	new ApiError(
		`Network '${network}' is not active on this server.`,
		"PAYMENT_METHOD_INACTIVE",
		400,
		{ network },
	);

const scriptOutboundTransfer = (
	context: PaymentContext,
	clock: TestClockResponse,
	body: Extract<TestClockTransfer, { direction: "outbound" }>,
): TestClockTransferResponse => {
	const owner = context.paymentRegistry
		.router()
		.byNetwork(body.network, { testClock: true });
	if (!owner) throw inactiveNetwork(body.network);
	if (owner.adapter.testTransfers === undefined) {
		throw new ApiError(
			`Simulated outbound transfers are not supported for network '${body.network}'.`,
			"PAYMENT_CAPABILITY_UNSUPPORTED",
			400,
			{ network: body.network },
		);
	}
	const asset =
		body.asset === undefined
			? owner.network.assets[0]
			: owner.network.assets.find(
					(candidate) =>
						candidate.id === body.asset || candidate.symbol === body.asset,
				);
	if (asset === undefined) {
		throw new ApiError(
			`Network '${body.network}' has no asset '${body.asset ?? ""}'.`,
			"VALIDATION_ERROR",
			400,
			{ param: "asset" },
		);
	}
	const status = body.status ?? "final";
	const scripted = owner.adapter.testTransfers.outbound({
		network: owner.network.id,
		assetId: asset.id,
		destination: body.destination,
		amount: toBaseUnits(money(body.amount, asset.unit), asset),
		occurredAt: new Date(clock.frozen_time * 1000),
		status,
		transaction: body.transaction,
	});
	if (!scripted.ok) {
		if (scripted.problem === "destination") {
			throw new ApiError(
				`${owner.network.name} needs a valid destination address.`,
				"PAYMENT_PAYER_INVALID",
				400,
				{
					param: "destination",
					network: owner.network.id,
					payer_type: owner.network.payer.type,
				},
			);
		}
		throw new ApiError(
			`The outbound transfer has an invalid ${scripted.problem}.`,
			"VALIDATION_ERROR",
			400,
			{ param: scripted.problem },
		);
	}
	return {
		network: owner.network.id,
		trans_id: scripted.transaction,
		accepted: status !== "reverted",
		provider_code: status,
		matched: false,
		invoice_id: null,
	};
};

const emitTestClockRuntimeEvent = (
	context: RouteContext,
	action: string,
	resource: unknown,
	event: Pick<EventResponse, "id" | "type"> | null,
) =>
	emitEvent(context, {
		type: `test_clock.${action}`,
		data: buildEventData({
			domain: "test_clock",
			action,
			resource,
			apiEvent: getApiEventMeta(event),
		}),
	});

const INTERVALS = {
	DAY: { name: "day", days: 1 },
	WEEK: { name: "week", days: 7 },
	MONTH: { name: "month", days: 30 },
	YEAR: { name: "year", days: 365 },
} as const;

const BILLING_SUBSCRIPTION_STATUSES = [
	SubscriptionStatus.INCOMPLETE,
	SubscriptionStatus.TRIALING,
	SubscriptionStatus.ACTIVE,
	SubscriptionStatus.PAST_DUE,
	SubscriptionStatus.PAUSED,
];

const findShortestInterval = async (
	context: PaymentContext,
	testClockId: string,
): Promise<{
	interval: "day" | "week" | "month" | "year";
	count: number;
} | null> => {
	const { findMany } = getAdapterOperations(context.adapter);
	const subscriptions = await findMany(
		"subscriptions",
		[
			{ field: "test_clock_id", value: testClockId },
			{
				field: "status",
				value: BILLING_SUBSCRIPTION_STATUSES,
				operator: "in",
			},
		],
		{ limit: 10_000 },
	);
	if (subscriptions.length === 0) return null;
	const items = await findMany(
		"subscription_items",
		[
			{
				field: "subscription_id",
				value: subscriptions.map((subscription) => subscription.id),
				operator: "in",
			},
		],
		{ limit: 10_000 },
	);
	if (items.length === 0) return null;
	const prices = await findMany(
		"prices",
		[
			{
				field: "id",
				value: [...new Set(items.map((item) => item.price_id))],
				operator: "in",
			},
		],
		{ limit: 10_000 },
	);

	type Interval = { interval: keyof typeof INTERVALS; count: number };
	let shortest: Interval | null = null;
	for (const price of prices) {
		if (!price.billing_interval) continue;
		const candidate: Interval = {
			interval: price.billing_interval,
			count: price.billing_interval_count ?? 1,
		};
		if (
			!shortest ||
			INTERVALS[candidate.interval].days * candidate.count <
				INTERVALS[shortest.interval].days * shortest.count
		) {
			shortest = candidate;
		}
	}
	return shortest
		? { interval: INTERVALS[shortest.interval].name, count: shortest.count }
		: null;
};

const isOutcomeName = (value: string): value is TestClockOutcomeName =>
	TEST_CLOCK_OUTCOMES.some((outcome) => outcome === value);

export const createTestClock = (r: RateLimiters) =>
	createPaymentEndpoint(
		"/test_clocks",
		{
			method: "POST",
			operationId: "createTestClock",
			use: use(r, "create"),
			body: testClockCreateSchema,
			metadata: {
				public: true,
				$Infer: { body: {} as TestClockCreate },
				openapi: openapi({
					summary: "Create a test clock",
					tags: ["Test Clocks"],
					description:
						"Create a test clock frozen at `frozen_time`. Customers created with its id live on its time.",
					responses: {
						...responses("Test clock created", "201"),
						"400": {
							description: "Invalid request body",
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
							description: "Test clocks are turned off",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"TEST_CLOCKS_DISABLED",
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
			assertEnabled(ctx.context);
			const { result, event } = await atomicStateChange(
				ctx.context.adapter,
				ctx.context.internalAdapter,
				{
					execute: () =>
						ctx.context.internalAdapter.createTestClock({
							name: ctx.body.name,
							frozen_time: new Date(ctx.body.frozen_time * 1000),
						}),
					event: (clock) => ({
						type: EventsEnum.TEST_CLOCK_CREATED,
						data: clock,
						object_type: "test_clock",
						object_id: clock.id,
						api_version: ctx.context.version,
						request_id: ctx.context.requestId,
						idempotency_key: generateEventIdempotencyKey(
							EventsEnum.TEST_CLOCK_CREATED,
							clock.id,
						),
					}),
				},
			);
			await runPostCommitEffects(ctx, {
				event,
				scope: "test_clock.create",
				task: async () => {
					emitTestClockRuntimeEvent(ctx.context, "created", result, event);
				},
			});
			return ctx.json(result, { status: 201 });
		},
	);

export const listTestClocks = (r: RateLimiters) =>
	createPaymentEndpoint(
		"/test_clocks",
		{
			method: "GET",
			operationId: "listTestClocks",
			use: use(r, "read"),
			query: testClockListSchema,
			metadata: {
				public: true,
				$Infer: { query: {} as TestClockList },
				openapi: openapi({
					summary: "List test clocks",
					tags: ["Test Clocks"],
					description: "List test clocks, newest first.",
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
							description: "Number of test clocks to return (1-100)",
						},
						{
							name: "starting_after",
							in: "query",
							required: false,
							schema: publicIdOpenApi("clock"),
							description: startingAfterDescription,
						},
						{
							name: "ending_before",
							in: "query",
							required: false,
							schema: publicIdOpenApi("clock"),
							description: endingBeforeDescription,
						},
					],
					responses: {
						...responses("Test clocks listed"),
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
						"404": {
							description: "Test clocks are turned off",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"TEST_CLOCKS_DISABLED",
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
			assertEnabled(ctx.context);
			const { data, has_more } =
				await ctx.context.internalAdapter.listTestClocks({
					limit: ctx.query.limit ?? 10,
					starting_after: ctx.query.starting_after,
					ending_before: ctx.query.ending_before,
				});
			return ctx.json({
				object: "list" as const,
				data,
				has_more,
			});
		},
	);

export const retrieveTestClock = (r: RateLimiters) =>
	createPaymentEndpoint(
		"/test_clocks/:id",
		{
			method: "GET",
			operationId: "retrieveTestClock",
			use: use(r, "read"),
			params: testClockRetrieveSchema,
			metadata: {
				public: true,
				openapi: openapi({
					summary: "Retrieve a test clock",
					tags: ["Test Clocks"],
					description: "Retrieve a test clock with its time and status.",
					responses: {
						...responses("Test clock retrieved"),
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
							description:
								"Test clocks are turned off, or the clock does not exist",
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
						"429": rateLimitResponse,
						"500": internalErrorResponse,
						"503": serviceUnavailableResponse,
					},
				}),
			},
		},
		async (ctx) => {
			assertEnabled(ctx.context);
			return ctx.json(await requireClock(ctx.context, ctx.params.id));
		},
	);

export const deleteTestClock = (r: RateLimiters) =>
	createPaymentEndpoint(
		"/test_clocks/:id",
		{
			method: "DELETE",
			operationId: "deleteTestClock",
			use: use(r, "delete"),
			params: testClockRetrieveSchema,
			metadata: {
				public: true,
				openapi: openapi({
					summary: "Delete a test clock",
					tags: ["Test Clocks"],
					description:
						"Delete a test clock and its customers. The deletion cancels the clock's subscriptions, voids its DRAFT and OPEN invoices, and cancels its unsent payment intents, PENDING refunds and PENDING payouts, with one event for each. A clock can't be deleted while it is advancing (409 TEST_CLOCK_ADVANCING), or while it has a PROCESSING or REQUIRES_ACTION payment intent, a PROCESSING refund or payout, or a partly paid DRAFT or OPEN invoice (409 PAYMENT_IN_PROGRESS). An ADVANCING clock that has not changed for 60 seconds and has no advance job queued turns FAILED with cause TEST_CLOCK_ADVANCE_LOST, and the delete goes ahead.",
					responses: {
						...responses("Test clock deleted"),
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
							description:
								"Test clocks are turned off, or the clock does not exist",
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
							description: "Conflicts with the current state",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"PAYMENT_IN_PROGRESS",
										"TEST_CLOCK_ADVANCING",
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
			assertEnabled(ctx.context);
			const clock = await failLostTestClockAdvance(
				ctx.context,
				await requireClock(ctx.context, ctx.params.id),
			);
			if (clock.status === TestClockStatus.ADVANCING) {
				throw new TestClockAdvancingError({
					testClockId: clock.id,
					// SAFETY: the table's check constraint requires advance_target while ADVANCING.
					advanceTarget: clock.advance_target as number,
				});
			}
			const deleted = {
				id: clock.id,
				object: "test_clock" as const,
				deleted: true as const,
			};
			const { result: deletion, event } = await runWithClock(
				fixedClock(clock.id, new Date(clock.frozen_time * 1000)),
				() =>
					atomicStateChange(ctx.context.adapter, ctx.context.internalAdapter, {
						requireTransaction: true,
						execute: () =>
							deleteTestClockInTransaction(ctx.context, clock, {
								apiVersion: ctx.context.version,
								requestId: ctx.context.requestId,
								audit: {
									actor_type: AuditActor.API,
									...(ctx.context.requestId
										? { metadata: { request_id: ctx.context.requestId } }
										: {}),
								},
							}),
						event: () => ({
							type: EventsEnum.TEST_CLOCK_DELETED,
							data: deleted,
							object_type: "test_clock",
							object_id: clock.id,
							api_version: ctx.context.version,
							request_id: ctx.context.requestId,
							idempotency_key: generateEventIdempotencyKey(
								EventsEnum.TEST_CLOCK_DELETED,
								clock.id,
							),
						}),
					}),
			);
			await runPostCommitEffects(ctx, {
				event,
				scope: "test_clock.delete",
				task: async () => {
					emitTestClockRuntimeEvent(ctx.context, "deleted", deleted, event);
				},
			});
			await runTestClockDeletionEffects(ctx.context, deletion);
			return ctx.json(deleted);
		},
	);

export const advanceTestClock = (r: RateLimiters) =>
	createPaymentEndpoint(
		"/test_clocks/:id/advance",
		{
			method: "POST",
			operationId: "advanceTestClock",
			use: use(r, "update"),
			params: testClockRetrieveSchema,
			body: testClockAdvanceSchema,
			metadata: {
				public: true,
				$Infer: { body: {} as TestClockAdvance },
				openapi: openapi({
					summary: "Advance a test clock",
					tags: ["Test Clocks"],
					description:
						"Start moving the clock to `to` (unix seconds), or to its next billing event with `next_event: true`; send one of the two. An advance to the next event moves the clock to the earliest due renewal, trial end, resume, incomplete-subscription expiry, dunning retry or invoice finalization, runs it and stops; reminders and payment status checks run on the way but never end the advance. Returns the clock as ADVANCING; `test_clock.ready` fires when the worker finishes. One advance to a time covers at most two billing periods of the shortest subscription on the clock, or two years without subscriptions; an advance to the next event looks for an event inside the same span. An ADVANCING clock that has not changed for 60 seconds and has no advance job queued turns FAILED with cause TEST_CLOCK_ADVANCE_LOST, and the new advance starts from the clock's current time.",
					responses: {
						...responses("Test clock advancing"),
						"400": {
							description:
								"Invalid request body, or the target time is before the clock time or too far ahead",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema(
										"invalid_request_error",
										[
											"VALIDATION_ERROR",
											"INVALID_JSON",
											"TEST_CLOCK_ADVANCE_TOO_FAR",
											"TEST_CLOCK_TIME_BACKWARDS",
										],
										{ includeParam: true },
									),
								},
							},
						},
						"403": originForbiddenResponse,
						"404": {
							description:
								"Test clocks are turned off, or the clock does not exist",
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
							description: "Conflicts with the current state",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"TEST_CLOCK_ADVANCING",
										"TEST_CLOCK_NO_NEXT_EVENT",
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
			assertEnabled(ctx.context);
			const { internalAdapter } = ctx.context;
			const clock = await failLostTestClockAdvance(
				ctx.context,
				await requireClock(ctx.context, ctx.params.id),
			);
			const requested = ctx.body.to;
			if (clock.status === TestClockStatus.ADVANCING) {
				throw new TestClockAdvancingError({
					testClockId: clock.id,
					// SAFETY: the table's check constraint requires advance_target while ADVANCING.
					advanceTarget: clock.advance_target as number,
				});
			}
			if (requested !== undefined && requested <= clock.frozen_time) {
				throw new TestClockTimeBackwardsError({
					testClockId: clock.id,
					frozenTime: clock.frozen_time,
					requestedTo: requested,
				});
			}
			const allowed = latestAllowedAdvance({
				frozenTime: new Date(clock.frozen_time * 1000),
				shortestInterval: await findShortestInterval(ctx.context, clock.id),
				zone: resolveBillingTimeZone({
					defaultTimeZone: ctx.context.options.billingTimeZone,
				}),
			});
			const latestAllowedTo = Math.floor(allowed.at.getTime() / 1000);
			let to: number;
			if (requested === undefined) {
				const next = await findNextBillingEvent(
					ctx.context,
					clock.id,
					new Date(latestAllowedTo * 1000),
				);
				if (!next) {
					throw new TestClockNoNextEventError({
						testClockId: clock.id,
						frozenTime: clock.frozen_time,
						searchedTo: latestAllowedTo,
					});
				}
				to = Math.max(
					Math.ceil(next.at.getTime() / 1000),
					clock.frozen_time + 1,
				);
			} else {
				if (requested > latestAllowedTo) {
					throw new TestClockAdvanceTooFarError({
						testClockId: clock.id,
						requestedTo: requested,
						latestAllowedTo,
						limit: allowed.limit,
					});
				}
				to = requested;
			}

			const queues = ctx.context.internalQueues;
			if (!queues) {
				throw new ApiError(
					"Test clock advances run on the worker queues, which are not configured.",
					"SERVICE_UNAVAILABLE",
					503,
				);
			}

			const { result, event } = await atomicStateChange(
				ctx.context.adapter,
				internalAdapter,
				{
					execute: async () => {
						const advancing = await internalAdapter.transitionTestClock(
							clock.id,
							ADVANCE_FROM,
							{
								status: TestClockStatus.ADVANCING,
								advance_target: new Date(to * 1000),
							},
						);
						if (!advancing) {
							const current = await internalAdapter.findTestClockById(clock.id);
							throw new TestClockAdvancingError({
								testClockId: clock.id,
								advanceTarget: current?.advance_target ?? to,
							});
						}
						return advancing;
					},
					event: (advancing) => ({
						type: EventsEnum.TEST_CLOCK_ADVANCING,
						data: advancing,
						object_type: "test_clock",
						object_id: advancing.id,
						api_version: ctx.context.version,
						request_id: ctx.context.requestId,
						idempotency_key: generateEventIdempotencyKey(
							EventsEnum.TEST_CLOCK_ADVANCING,
							advancing.id,
						),
					}),
				},
			);

			try {
				await enqueueTestClockAdvance(queues, { test_clock_id: clock.id });
			} catch (cause) {
				await settleTestClock(
					{
						context: ctx.context,
						adapter: ctx.context.adapter,
						internalAdapter,
						apiVersion: ctx.context.version,
					},
					clock.id,
					clock.status === TestClockStatus.FAILED
						? EventsEnum.TEST_CLOCK_FAILED
						: EventsEnum.TEST_CLOCK_READY,
					ADVANCE_ABORTED_FROM[clock.status],
					{
						status: clock.status,
						advance_target: null,
						failure: clock.failure,
					},
				);
				throw cause;
			}

			await runPostCommitEffects(ctx, {
				event,
				scope: "test_clock.advance",
				task: async () => {
					emitTestClockRuntimeEvent(ctx.context, "advancing", result, event);
				},
			});
			return ctx.json(result);
		},
	);

export const queueTestClockOutcomes = (r: RateLimiters) =>
	createPaymentEndpoint(
		"/test_clocks/:id/outcomes",
		{
			method: "POST",
			operationId: "queueTestClockOutcomes",
			use: use(r, "update"),
			params: testClockRetrieveSchema,
			body: testClockOutcomesSchema,
			metadata: {
				public: true,
				$Infer: { body: {} as TestClockOutcomes },
				openapi: openapi({
					summary: "Queue payment outcomes",
					tags: ["Test Clocks"],
					description:
						"Queue simulated outcomes for the next payments, refunds or payouts on the clock, in order. They override the customer's test phone number.",
					responses: {
						...responses("Outcomes queued"),
						"400": {
							description:
								"Invalid request body, or an unknown payment outcome",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema(
										"invalid_request_error",
										[
											"VALIDATION_ERROR",
											"INVALID_JSON",
											"INVALID_TEST_CLOCK_OUTCOME",
										],
										{ includeParam: true },
									),
								},
							},
						},
						"403": originForbiddenResponse,
						"404": {
							description:
								"Test clocks are turned off, or the clock does not exist",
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
						"415": unsupportedMediaTypeResponse,
						"429": rateLimitResponse,
						"500": internalErrorResponse,
						"503": serviceUnavailableResponse,
					},
				}),
			},
		},
		async (ctx) => {
			assertEnabled(ctx.context);
			const outcomes = ctx.body.outcomes.map(({ kind, network, outcome }) => {
				if (!isOutcomeName(outcome)) {
					throw new InvalidTestClockOutcomeError({
						outcome,
						allowed: TEST_CLOCK_OUTCOMES,
					});
				}
				return { kind, network, outcome };
			});
			const clock = await requireClock(ctx.context, ctx.params.id);
			return ctx.json(
				await ctx.context.internalAdapter.pushTestClockOutcomes(
					clock.id,
					outcomes,
				),
			);
		},
	);

export const simulateTestClockTransfer = (r: RateLimiters) =>
	createPaymentEndpoint(
		"/test_clocks/:id/transfers",
		{
			method: "POST",
			operationId: "simulateTestClockTransfer",
			use: use(r, "create"),
			params: testClockRetrieveSchema,
			body: testClockTransferSchema,
			metadata: {
				public: true,
				// SAFETY: $Infer is a type-level marker read only by Better Call's client type inference.
				$Infer: { body: {} as TestClockTransfer },
				openapi: openapi({
					summary: "Simulate a transfer",
					tags: ["Test Clocks"],
					description:
						"Simulate a transfer on the given network at the clock's time. `amount` is in minor units. An inbound transfer pays into the merchant's account. An outbound transfer with `direction: \"outbound\"` and a `destination` scripts a chain transfer from the merchant's account, such as a recorded refund.",
					responses: {
						...responses("Transfer simulated"),
						"400": {
							description:
								"Invalid request body, unsupported network, invalid payer, or the account belongs to a customer outside the clock",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema(
										"invalid_request_error",
										[
											"VALIDATION_ERROR",
											"INVALID_JSON",
											"PAYMENT_METHOD_INACTIVE",
											"PAYMENT_PAYER_INVALID",
											"PAYMENT_CAPABILITY_UNSUPPORTED",
											"TEST_CLOCK_ACCOUNT_NOT_ON_CLOCK",
										],
										{ includeParam: true },
									),
								},
							},
						},
						"403": originForbiddenResponse,
						"404": {
							description:
								"Test clocks are turned off, or the clock does not exist",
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
						"415": unsupportedMediaTypeResponse,
						"429": rateLimitResponse,
						"500": internalErrorResponse,
						"503": serviceUnavailableResponse,
					},
				}),
			},
		},
		async (ctx) => {
			assertEnabled(ctx.context);
			const { internalAdapter } = ctx.context;
			const clock = await requireClock(ctx.context, ctx.params.id);
			if (ctx.body.direction === "outbound") {
				return ctx.json(scriptOutboundTransfer(ctx.context, clock, ctx.body));
			}
			const { network, account, amount, payer } = ctx.body;

			const owner = ctx.context.paymentRegistry
				.router()
				.byNetwork(network, { testClock: true });
			if (!owner) throw inactiveNetwork(network);

			let normalizedPayer: string | null = payer ?? null;
			if (owner.network.payer.type === "phone") {
				normalizedPayer =
					payer && owner.adapter.collect
						? owner.adapter.collect.normalizePayer(owner.network.id, payer)
						: null;
				if (!normalizedPayer) {
					throw new ApiError(
						`${owner.network.name} needs the payer's phone number in international format, such as 254712345678.`,
						"PAYMENT_PAYER_INVALID",
						400,
						{
							param: "payer",
							network: owner.network.id,
							payer_type: owner.network.payer.type,
						},
					);
				}
			} else if (payer && owner.adapter.collect) {
				normalizedPayer = owner.adapter.collect.normalizePayer(
					owner.network.id,
					payer,
				);
				if (!normalizedPayer) {
					throw new ApiError(
						`${owner.network.name} needs a valid payer identifier.`,
						"PAYMENT_PAYER_INVALID",
						400,
						{
							param: "payer",
							network: owner.network.id,
							payer_type: owner.network.payer.type,
						},
					);
				}
			}

			const invoice = await internalAdapter.findInvoiceByNumber(account);
			const accountOwner = invoice
				? { clockId: invoice.test_clock_id, customerId: invoice.customer_id }
				: await internalAdapter
						.findCustomerByAccountReference(account)
						.then((customer) =>
							customer
								? {
										clockId: customer.test_clock_id,
										customerId: customer.id,
									}
								: null,
						);
			if (accountOwner && accountOwner.clockId !== clock.id) {
				throw new TestClockAccountNotOnClockError({
					testClockId: clock.id,
					account,
					customerId: accountOwner.customerId,
				});
			}

			if (owner.adapter.id !== "DARAJA") {
				throw new ApiError(
					`Simulated inbound transfers are not supported for network '${network}'.`,
					"PAYMENT_CAPABILITY_UNSUPPORTED",
					400,
					{ network },
				);
			}

			const payment = await runWithClock(
				fixedClock(clock.id, new Date(clock.frozen_time * 1000)),
				() =>
					simulatePaybill({
						deliver: deliverToSenly(ctx.context),
						baseURL: ctx.context.baseURL,
						account,
						amount,
						phone: normalizedPayer!.replace(/^\+/, ""),
					}),
			);
			const receipt = payment.accepted
				? await internalAdapter.findPaymentReceiptByProviderTransactionId(
						owner.adapter.id,
						payment.trans_id,
					)
				: null;
			const invoiceId = receipt?.matched_invoice_id ?? null;
			return ctx.json({
				network,
				trans_id: payment.trans_id,
				accepted: payment.accepted,
				provider_code: payment.result_code,
				matched: invoiceId !== null,
				invoice_id:
					invoiceId === null ? null : addPrefix("invoices", invoiceId),
			});
		},
	);
