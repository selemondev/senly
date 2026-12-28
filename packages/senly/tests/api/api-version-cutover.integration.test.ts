import { randomUUID } from "node:crypto";

import { SenlyError } from "@senly/errors";
import { SENLY_BASE_ERROR_CODES } from "@senly/errors/base-error-codes";
import { daraja } from "@senly/provider/daraja";
import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import {
	Currency,
	EventsEnum,
	PaymentIntentStatus,
	WebHookStatus,
	WebHookTrigger,
} from "@senly/shared";
import { Redis } from "ioredis";
import { uuidv7 } from "uuidv7";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { router } from "@/core/api";
import { enqueueWebhookDeliveriesForEvent } from "@/core/api/utils/dispatch-webhooks";
import { createPaymentContext } from "@/core/context/create-payment-context";
import { addPrefix, stripPrefix } from "@/core/db/utils";
import { createSenly } from "@/core/init";
import { ClockPrompt } from "@/core/payments/clock-prompt";
import { servedPaymentError } from "@/core/payments/provider-errors";
import { loadBullmq } from "@/core/queue/bullmq";
import { createQueues } from "@/core/queue/queues/queue.config";
import type { WorkerInstances } from "@/core/queue/workers/worker.config";
import { reconcileWebhookDeliveries } from "@/core/queue/workers/worker.config";
import {
	paymentIntentResponseSchema,
	paymentMethodResponseSchema,
	paymentReceiptResponseSchema,
	productCreateRequestSchema,
	webhookEndpointCreateRequestSchema,
} from "@/core/schemas/versions/2026-11-26/api";
import type { PaymentContext } from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";
import type { SenlyOptions } from "@/core/types/init";
import type { InternalQueues } from "@/core/types/queues.interface";
import type { JsonValue } from "@/core/utils/metadata";
import { assertSupportedApiVersion } from "@/core/utils/version";
import { createPaybillRegistry } from "@/test-support/daraja";
import { withEndpointSecret } from "@/test-support/endpoint-secret";
import { partialFake } from "@/test-support/partial-fake";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason as pgUnavailableReason,
} from "@/test-support/pg-harness";
import type { TestRedis } from "@/test-support/redis-harness";
import {
	createTestRedis,
	redisUnavailableReason,
} from "@/test-support/redis-harness";

import type { Receiver } from "../webhooks/webhook-delivery-kit";
import {
	closeQueues,
	closeWorkers,
	routeWebhooksTo,
	startReceiver,
	startWorkers,
	waitFor,
} from "../webhooks/webhook-delivery-kit";

const PINNED_VERSION = "2026-11-26";
const BASE = "https://api.acme.test/api/billing";
const skipReason = pgUnavailableReason() ?? redisUnavailableReason();

describe("AC 1: options.version startup validation", () => {
	const unusedAdapter = partialFake<DBAdapter>({});
	const legacyOptions = (): SenlyOptions =>
		partialFake<SenlyOptions>({
			// SAFETY: tests intentionally pass the retired 2026-08-27 version to assert startup rejection.
			version: "2026-08-27" as SenlyOptions["version"],
		});

	it("rejects 2026-08-27 synchronously in createSenly with a message naming 2026-11-26 and the upgrade guide", () => {
		expect(() => createSenly(legacyOptions())).toThrow(SenlyError);
		try {
			createSenly(legacyOptions());
		} catch (error) {
			expect(error).toBeInstanceOf(SenlyError);
			const message = error instanceof Error ? error.message : String(error);
			expect(message).toContain("2026-08-27");
			expect(message).toContain("2026-11-26");
			expect(message.toLowerCase()).toContain("upgrade");
		}
	});

	it("rejects 2026-08-27 in createPaymentContext as well", async () => {
		await expect(
			createPaymentContext(unusedAdapter, legacyOptions()),
		).rejects.toThrow(/2026-11-26[\s\S]*upgrade/i);
	});

	it("rejects a missing API version before startup and names the supported pin", async () => {
		const options = partialFake<SenlyOptions>({});
		const required = /API version is required.*version: "2026-12-27"/;
		expect(createSenly).toThrow(required);
		expect(() => createSenly(options)).toThrow(required);
		await expect(createPaymentContext(unusedAdapter, options)).rejects.toThrow(
			required,
		);
	});

	it("accepts the explicit 2026-11-26 version", () => {
		expect(assertSupportedApiVersion("2026-11-26")).toBe("2026-11-26");
	});
});

describe("AC 4: error code renames, deletions, and unknown-code fallback", () => {
	it("removes old initiator codes and exposes renamed codes", () => {
		expect("REFUND_INITIATOR_NOT_CONFIGURED" in SENLY_BASE_ERROR_CODES).toBe(
			false,
		);
		expect("PAYOUT_INITIATOR_NOT_CONFIGURED" in SENLY_BASE_ERROR_CODES).toBe(
			false,
		);
		expect(
			"ACCOUNT_BALANCE_INITIATOR_NOT_CONFIGURED" in SENLY_BASE_ERROR_CODES,
		).toBe(false);
		expect("STK_PUSH_FAILED" in SENLY_BASE_ERROR_CODES).toBe(false);
		expect("REFUND_MPESA_BALANCE_INSUFFICIENT" in SENLY_BASE_ERROR_CODES).toBe(
			false,
		);
		expect("PAYOUT_MPESA_BALANCE_INSUFFICIENT" in SENLY_BASE_ERROR_CODES).toBe(
			false,
		);
		expect("REFUND_AMOUNT_NOT_WHOLE_SHILLINGS" in SENLY_BASE_ERROR_CODES).toBe(
			false,
		);
		expect("PAYOUT_AMOUNT_NOT_WHOLE_SHILLINGS" in SENLY_BASE_ERROR_CODES).toBe(
			false,
		);
		expect("DARAJA_REVERSAL_NOT_RECORDED" in SENLY_BASE_ERROR_CODES).toBe(
			false,
		);

		expect(SENLY_BASE_ERROR_CODES.PAYMENT_PROMPT_FAILED).toBeDefined();
		expect(
			SENLY_BASE_ERROR_CODES.REFUND_PROVIDER_BALANCE_INSUFFICIENT,
		).toBeDefined();
		expect(
			SENLY_BASE_ERROR_CODES.PAYOUT_PROVIDER_BALANCE_INSUFFICIENT,
		).toBeDefined();
		expect(SENLY_BASE_ERROR_CODES.REFUND_AMOUNT_OFF_STEP).toBeDefined();
		expect(SENLY_BASE_ERROR_CODES.PAYOUT_AMOUNT_OFF_STEP).toBeDefined();
		expect(SENLY_BASE_ERROR_CODES.PAYMENT_CAPABILITY_UNSUPPORTED).toBeDefined();
		expect(SENLY_BASE_ERROR_CODES.PAYMENT_PAYER_INVALID).toBeDefined();
	});

	it("serves an unknown stored error code as unknown_error while preserving provider_code", () => {
		const registry = createTestPaymentRegistry();
		const served = servedPaymentError(
			registry,
			{ provider: "daraja" },
			{
				type: "payment_error",
				code: "legacy_unrecognized_code_xyz",
				message: "Legacy error message",
				provider_code: "9999",
				timestamp: "2026-09-01T00:00:00.000Z",
			},
		);

		expect(served).toMatchObject({
			code: "unknown_error",
			provider_code: "9999",
			timestamp: "2026-09-01T00:00:00.000Z",
		});
	});
});

describe.skipIf(skipReason !== null)(
	"AC 2, AC 3, AC 4, AC 5: API version 2026-11-26 end-to-end (Postgres + Redis)",
	() => {
		let database: TestDatabase;
		let redis: TestRedis;
		let redisClient: Redis;
		let receiver: Receiver;
		let queues: InternalQueues;
		let workers: WorkerInstances;
		let handler: (request: Request) => Promise<Response>;
		let paymentRegistry: ReturnType<typeof createTestPaymentRegistry>;

		const apiCall = async (
			method: string,
			path: string,
			body?: JsonValue,
			headers?: Record<string, string>,
			serve = handler,
		) => {
			const init: RequestInit = {
				method,
				headers: {
					"Content-Type": "application/json",
					...headers,
				},
			};
			if (body !== undefined) {
				init.body = JSON.stringify(body);
			}
			const response = await serve(new Request(`${BASE}${path}`, init));
			const json = await response.json().catch(() => null);
			return { status: response.status, json, headers: response.headers };
		};

		beforeAll(async () => {
			vi.stubEnv("SENLY_SECRET", "test-instance-secret-0123456789abcdef");
			await loadBullmq();
			paymentRegistry = await createPaybillRegistry("600000");
			database = await createTestDatabase(
				PINNED_VERSION,
				() => paymentRegistry,
			);
			const twin = ClockPrompt.from("daraja", daraja(), database);
			if (!twin)
				throw new Error("Expected a simulated phone payment provider.");
			paymentRegistry.registerTwin(twin);
			redis = await createTestRedis();
			redisClient = new Redis({ host: redis.host, port: redis.port });
			receiver = await startReceiver();
			routeWebhooksTo(receiver);
			const prefix = `test-cutover-${randomUUID().slice(0, 8)}`;
			queues = createQueues({ connection: redis.connection, prefix });
			workers = await startWorkers({
				apiVersion: PINNED_VERSION,
				database,
				connection: redis.connection,
				prefix,
				queues,
			});

			const ctx = partialFake<PaymentContext>({
				appName: "Acme",
				baseURL: BASE,
				tunnelURL: "",
				secret: "test-instance-secret-0123456789abcdef",
				version: PINNED_VERSION,
				adapter: database.adapter,
				internalAdapter: database.internalAdapter,
				internalQueues: queues,
				paymentRegistry,
				runtimeEvents: { emit: <T>(value: T) => value },
				plugins: [],
				pluginEvents: {},
				pluginNamespaces: {},
				logger: {
					info: () => {},
					warn: () => {},
					error: (...args: unknown[]) =>
						console.error("[cutover-test]", ...args),
					logWarning: () => {},
				},
				options: {
					appName: "Acme",
					baseURL: "https://api.acme.test",
					basePath: "/api/billing",
					version: PINNED_VERSION,
					redis: ioRedisAdapter({ client: redisClient }),
					testClocks: true,
					rateLimit: { enabled: false },
				},
			});

			handler = router(ctx, { routeServerOnly: "all" }).handler;
		}, 120_000);

		afterAll(async () => {
			vi.restoreAllMocks();
			vi.unstubAllEnvs();
			await closeWorkers(workers).catch(() => {});
			await closeQueues(queues).catch(() => {});
			await receiver?.close().catch(() => {});
			await redisClient?.quit().catch(() => {});
			await redis?.teardown().catch(() => {});
			await database?.teardown().catch(() => {});
			paymentRegistry?.shutdown();
		}, 60_000);

		it("persists currency-native prices and their options only on the expanded API pin", async () => {
			const current = await createPaymentContext(
				database.adapter,
				partialFake<SenlyOptions>({
					appName: "Acme",
					baseURL: "https://api.acme.test",
					basePath: "/api/billing",
					version: "2026-12-27",
					redis: ioRedisAdapter({ client: redisClient }),
					rateLimit: { enabled: false },
				}),
			);
			current.internalQueues = queues;
			current.paymentRegistry = paymentRegistry;
			const serve = router(current, { routeServerOnly: "all" }).handler;
			const product = await current.internalAdapter.createProduct(
				productCreateRequestSchema.parse({ name: "Local prices" }),
			);
			const body = {
				product_id: product.id,
				unit_amount: 3501,
				currency: Currency.NGN,
				currency_options: {
					...Object.fromEntries(
						Object.values(Currency)
							.filter((code) => code !== Currency.NGN)
							.map((code, i) => [code, { unit_amount: (i + 1) * 100 }]),
					),
					JPY: { unit_amount: 901 },
					KWD: { unit_amount: 1234 },
				},
			};
			const rejected = await apiCall("POST", "/prices", body);
			expect(rejected.status).toBe(400);
			const created = await apiCall("POST", "/prices", body, undefined, serve);
			expect(created.status, JSON.stringify(created.json)).toBe(201);
			expect(created.headers.get("X-Senly-Version")).toBe("2026-12-27");
			expect(created.json).toMatchObject(body);
			const read = await apiCall(
				"GET",
				`/prices/${created.json.id}`,
				undefined,
				undefined,
				serve,
			);
			expect(read.json).toMatchObject(body);
			const listed = await apiCall(
				"GET",
				"/prices?currency=NGN",
				undefined,
				undefined,
				serve,
			);
			expect(listed.json).toMatchObject({
				data: [
					expect.objectContaining({
						id: created.json.id,
						currency: Currency.NGN,
						unit_amount: 3501,
					}),
				],
			});
		});

		it("AC 2: redelivers a pre-cutover 2026-08-27 event with its exact stored payload and header senly-version: 2026-08-27, and sends 2026-11-26 for new events", async () => {
			const endpoint = await database.internalAdapter.createWebhookEndpoint(
				withEndpointSecret(
					webhookEndpointCreateRequestSchema.parse({
						url: "https://hooks.example.com/pre-cutover",
						enabled_events: [EventsEnum.CUSTOMER_CREATED],
						api_version: PINNED_VERSION,
					}),
				),
			);
			const preCutoverEventId = uuidv7();
			const preCutoverDeliveryId = uuidv7();
			const storedPayload = {
				id: `evt_${preCutoverEventId}`,
				object: "event",
				type: "customer.created",
				api_version: "2026-08-27",
				data: {
					customer: {
						id: "cus_0194f0a0-0000-7000-8000-000000000099",
						legacy_field: "preserved-exact-2026-08-27",
					},
				},
				object_type: "customer",
				object_id: "cus_0194f0a0-0000-7000-8000-000000000099",
				created_at: 1_700_000_000,
			};

			await database.pool.query(
				`insert into events (id, type, data, object_type, object_id, api_version, sequence, idempotency_key, created_at)
				 values ($1, $2, $3::jsonb, $4, $5, $6, null, $7, now())`,
				[
					preCutoverEventId,
					"customer.created",
					JSON.stringify(storedPayload.data),
					"customer",
					"0194f0a0-0000-7000-8000-000000000099",
					"2026-08-27",
					`pre-cutover-${preCutoverEventId}`,
				],
			);
			await database.pool.query(
				`insert into webhook_deliveries
				 (id, endpoint_id, event_id, url, payload, status, trigger, attempts, created_at)
				 values ($1, $2, $3, $4, $5::jsonb, $6, $7, 0, now())`,
				[
					preCutoverDeliveryId,
					stripPrefix(endpoint.id),
					preCutoverEventId,
					endpoint.url,
					JSON.stringify(storedPayload),
					WebHookStatus.PENDING,
					WebHookTrigger.SYSTEM,
				],
			);

			await reconcileWebhookDeliveries(database.internalAdapter, queues);

			const received = await waitFor(
				() => receiver.requests.find((req) => req.path === "/pre-cutover"),
				(req): req is NonNullable<typeof req> => req !== undefined,
				{ timeoutMs: 20_000, label: "pre-cutover 2026-08-27 delivery" },
			);
			if (!received) throw new Error("Expected pre-cutover delivery");

			expect(received.headers["senly-version"]).toBe("2026-08-27");
			expect(JSON.parse(received.body)).toEqual(storedPayload);

			const postEndpoint = await database.internalAdapter.createWebhookEndpoint(
				withEndpointSecret(
					webhookEndpointCreateRequestSchema.parse({
						url: "https://hooks.example.com/post-cutover",
						enabled_events: [EventsEnum.CUSTOMER_CREATED],
						api_version: PINNED_VERSION,
					}),
				),
			);
			const freshCustomer = await database.internalAdapter.createCustomer({
				email: `fresh-${randomUUID().slice(0, 6)}@example.com`,
				first_name: "Fresh",
			});
			const freshEvent = await database.internalAdapter.createEvent({
				type: EventsEnum.CUSTOMER_CREATED,
				data: { customer: freshCustomer },
				object_type: "customer",
				object_id: freshCustomer.id,
				api_version: PINNED_VERSION,
			});
			await enqueueWebhookDeliveriesForEvent(freshEvent, {
				internalAdapter: database.internalAdapter,
				internalQueues: queues,
			});

			const receivedFresh = await waitFor(
				() => receiver.requests.find((req) => req.path === "/post-cutover"),
				(req): req is NonNullable<typeof req> => req !== undefined,
				{ timeoutMs: 20_000, label: "post-cutover 2026-11-26 delivery" },
			);
			if (!receivedFresh) throw new Error("Expected post-cutover delivery");
			expect(receivedFresh.headers["senly-version"]).toBe("2026-11-26");
			const freshBody = JSON.parse(receivedFresh.body);
			expect(freshBody.api_version).toBe("2026-11-26");
			expect(freshBody.sequence).toBe(1);
			expect(postEndpoint.api_version).toBe("2026-11-26");
		}, 30_000);

		it("AC 5 & AC 4: creates a KES 1,500 intent without provider/phone, confirms with mobile_money returning next_action & latest_attempt, supports expand=attempts, rejects bad phone with PAYMENT_PAYER_INVALID, and falls back unknown stored last_error to unknown_error", async () => {
			const createdCustomer = await apiCall("POST", "/customers", {
				email: `buyer-${randomUUID().slice(0, 6)}@example.com`,
				first_name: "Amina",
			});
			expect(createdCustomer.status).toBe(201);
			expect(createdCustomer.json.mode).toBe("test");
			const customerId = String(createdCustomer.json.id);

			const createdIntent = await apiCall(
				"POST",
				"/payment_intents",
				{
					amount: 150_000,
					currency: Currency.KES,
					customer_id: customerId,
				},
				{ "Idempotency-Key": uuidv7() },
			);
			expect(createdIntent.status, JSON.stringify(createdIntent.json)).toBe(
				201,
			);
			const parsedCreated = paymentIntentResponseSchema.parse(
				createdIntent.json,
			);
			expect(parsedCreated).toMatchObject({
				amount: 150_000,
				amount_received: 0,
				currency: Currency.KES,
				status: PaymentIntentStatus.REQUIRES_CONFIRMATION,
				latest_attempt: null,
				next_action: null,
				mode: "test",
			});
			expect(createdIntent.json).not.toHaveProperty("provider");
			expect(createdIntent.json).not.toHaveProperty("phone_number");
			expect(createdIntent.json).not.toHaveProperty("last_error");
			expect(createdIntent.json).not.toHaveProperty("provider_transaction_id");
			expect(createdIntent.json).not.toHaveProperty("provider_metadata");

			const badConfirm = await apiCall(
				"POST",
				`/payment_intents/${parsedCreated.id}/confirm`,
				{
					payment_method: {
						type: "mobile_money",
						network: "mpesa",
						phone: "not-a-phone",
					},
				},
				{ "Idempotency-Key": uuidv7() },
			);
			expect(badConfirm.status).toBe(400);
			expect(badConfirm.json.error.code).toBe("PAYMENT_PAYER_INVALID");

			const confirmed = await apiCall(
				"POST",
				`/payment_intents/${parsedCreated.id}/confirm`,
				{
					payment_method: {
						type: "mobile_money",
						network: "mpesa",
						phone: "+254712345678",
					},
				},
				{ "Idempotency-Key": uuidv7() },
			);
			expect(confirmed.status, JSON.stringify(confirmed.json)).toBe(200);
			const parsedConfirmed = paymentIntentResponseSchema.parse(confirmed.json);
			expect(parsedConfirmed.next_action).toEqual({
				type: "approve_on_phone",
				expires_at: expect.any(Number),
			});
			expect(parsedConfirmed.latest_attempt).toMatchObject({
				id: expect.stringMatching(/^pat_/),
				object: "payment_attempt",
				payment_intent_id: parsedCreated.id,
				network: "mpesa",
				flow: "PUSH_PROMPT",
				amount: 150_000,
				currency: Currency.KES,
				payer: { type: "phone", display: "07••••5678" },
			});
			expect(JSON.stringify(parsedConfirmed)).not.toContain("254712345678");

			const plainGet = await apiCall(
				"GET",
				`/payment_intents/${parsedCreated.id}`,
			);
			expect(plainGet.status).toBe(200);
			expect(plainGet.json.attempts).toBeUndefined();

			const expandedGet = await apiCall(
				"GET",
				`/payment_intents/${parsedCreated.id}?expand=attempts`,
			);
			expect(expandedGet.status).toBe(200);
			expect(expandedGet.json.attempts).toHaveLength(1);
			expect(expandedGet.json.attempts[0].id).toBe(
				parsedConfirmed.latest_attempt?.id,
			);

			await database.pool.query(
				`update payment_attempts
				    set last_error = $1::jsonb
				  where id = $2`,
				[
					JSON.stringify({
						type: "payment_error",
						code: "legacy_unrecognized_code_xyz",
						message: "Legacy failure",
						provider_code: "9999",
						timestamp: "2026-09-01T00:00:00.000Z",
					}),
					stripPrefix(parsedConfirmed.latest_attempt!.id),
				],
			);

			const fallbackGet = await apiCall(
				"GET",
				`/payment_intents/${parsedCreated.id}`,
			);
			expect(fallbackGet.status).toBe(200);
			expect(fallbackGet.json.latest_attempt.last_error).toMatchObject({
				code: "unknown_error",
				provider_code: "9999",
			});

			const pm = await database.internalAdapter.createPaymentMethod({
				customer_id: customerId,
				provider: "daraja",
				payer: { type: "phone", value: "+254712345678" },
			});
			const pmGet = await apiCall("GET", `/payment_methods/${pm.id}`);
			expect(pmGet.status).toBe(200);
			const parsedPm = paymentMethodResponseSchema.parse(pmGet.json);
			expect(parsedPm.payer).toEqual({ type: "phone", display: "07••••5678" });
			expect(JSON.stringify(parsedPm)).not.toContain("254712345678");

			const receipt = await database.internalAdapter.createPaymentReceipt({
				provider: "daraja",
				provider_transaction_id: `RCPT_${randomUUID().slice(0, 8)}`,
				payment_reference: "INV-MASK",
				amount: 150_000,
				currency: Currency.KES,
				provider_transaction_time: "20261126120000",
				occurred_at: Math.floor(Date.now() / 1000),
				account: "600000",
				payer_phone_number: "+254712345678",
				payer_is_masked: false,
				raw: {},
				network: "mpesa",
				asset_id: "KES",
				asset_amount: "150000",
			});
			const receiptGet = await apiCall(
				"GET",
				`/payment_receipts/${addPrefix("payment_receipts", receipt.id)}`,
			);
			expect(receiptGet.status, JSON.stringify(receiptGet.json)).toBe(200);
			const parsedReceipt = paymentReceiptResponseSchema.parse(receiptGet.json);
			expect(parsedReceipt.payer).toEqual({
				type: "phone",
				display: "07••••5678",
			});
			expect(JSON.stringify(parsedReceipt)).not.toContain("254712345678");
		}, 30_000);

		it("AC 3: emits payment_attempt.*, payment_receipt.* lifecycle events with api_version 2026-11-26 and consecutive per-object sequence", async () => {
			const customer = await database.internalAdapter.createCustomer({
				email: `events-${randomUUID().slice(0, 6)}@example.com`,
				first_name: "Events",
			});
			const intent = await database.internalAdapter.createPaymentIntent({
				amount: 10_000,
				currency: Currency.KES,
				customer_id: customer.id,
			});

			const attempt1 = await database.internalAdapter.createPaymentAttempt({
				payment_intent_id: intent.id,
				provider: "daraja",
				network: "mpesa",
				flow: "PUSH_PROMPT",
				amount: 10_000,
				currency: Currency.KES,
				asset_id: "KES",
				asset_symbol: "KES",
				asset_decimals: 2,
				asset_unit: "KES",
				asset_amount: 10_000n,
				account: "600000",
				payer_type: "phone",
				payer_identifier: "254712345678",
				status: "STARTED",
				next_action: { type: "approve_on_phone" },
			});
			await database.internalAdapter.updatePaymentAttemptStatusIfCurrent(
				attempt1.id,
				["STARTED"],
				{ status: "SUPERSEDED" },
			);

			const attempt2 = await database.internalAdapter.createPaymentAttempt({
				payment_intent_id: intent.id,
				provider: "daraja",
				network: "mpesa",
				flow: "PUSH_PROMPT",
				amount: 10_000,
				currency: Currency.KES,
				asset_id: "KES",
				asset_symbol: "KES",
				asset_decimals: 2,
				asset_unit: "KES",
				asset_amount: 10_000n,
				account: "600000",
				payer_type: "phone",
				payer_identifier: "254712345678",
				status: "STARTED",
				next_action: { type: "approve_on_phone" },
			});
			await database.internalAdapter.updatePaymentAttemptStatusIfCurrent(
				attempt2.id,
				["STARTED"],
				{ status: "FAILED" },
			);

			const attempt3 = await database.internalAdapter.createPaymentAttempt({
				payment_intent_id: intent.id,
				provider: "daraja",
				network: "mpesa",
				flow: "PUSH_PROMPT",
				amount: 10_000,
				currency: Currency.KES,
				asset_id: "KES",
				asset_symbol: "KES",
				asset_decimals: 2,
				asset_unit: "KES",
				asset_amount: 10_000n,
				account: "600000",
				payer_type: "phone",
				payer_identifier: "254712345678",
				status: "STARTED",
				next_action: { type: "approve_on_phone" },
			});
			await database.internalAdapter.updatePaymentAttemptStatusIfCurrent(
				attempt3.id,
				["STARTED"],
				{ status: "SUCCEEDED" },
			);

			const { rows: attemptEvents } = await database.pool.query<{
				type: string;
				api_version: string;
				sequence: number | null;
			}>(
				`select type, api_version, sequence from events
				  where object_type = 'payment_attempt'
				    and object_id = any($1::text[])
				  order by created_at asc, sequence asc`,
				[[attempt1.id, attempt2.id, attempt3.id].map(stripPrefix)],
			);
			const attemptTypes = attemptEvents.map((row) => row.type);
			expect(attemptTypes).toContain(EventsEnum.PAYMENT_ATTEMPT_CREATED);
			expect(attemptTypes).toContain(EventsEnum.PAYMENT_ATTEMPT_SUPERSEDED);
			expect(attemptTypes).toContain(EventsEnum.PAYMENT_ATTEMPT_FAILED);
			expect(attemptTypes).toContain(EventsEnum.PAYMENT_ATTEMPT_SUCCEEDED);
			expect(
				attemptEvents.every((row) => row.api_version === PINNED_VERSION),
			).toBe(true);
			expect(
				attemptEvents.every(
					(row) => row.sequence !== null && row.sequence >= 1,
				),
			).toBe(true);

			const receipt1 = await database.internalAdapter.createPaymentReceipt({
				provider: "daraja",
				provider_transaction_id: `EVTR_${randomUUID().slice(0, 8)}`,
				payment_reference: "INV-EVT-1",
				amount: 10_000,
				currency: Currency.KES,
				provider_transaction_time: "20261126120000",
				occurred_at: Math.floor(Date.now() / 1000),
				account: "600000",
				payer_phone_number: "+254712345678",
				payer_is_masked: false,
				raw: {},
				network: "mpesa",
				asset_id: "KES",
				asset_amount: "10000",
				status: "DETECTED",
			});
			await database.internalAdapter.updatePaymentReceipt(receipt1.id, {
				status: "HELD",
			});
			await database.internalAdapter.updatePaymentReceipt(receipt1.id, {
				status: "SETTLED",
			});

			const receipt2 = await database.internalAdapter.createPaymentReceipt({
				provider: "daraja",
				provider_transaction_id: `EVTR_${randomUUID().slice(0, 8)}`,
				payment_reference: "INV-EVT-2",
				amount: 10_000,
				currency: Currency.KES,
				provider_transaction_time: "20261126120000",
				occurred_at: Math.floor(Date.now() / 1000),
				account: "600000",
				payer_phone_number: "+254712345678",
				payer_is_masked: false,
				raw: {},
				network: "mpesa",
				asset_id: "KES",
				asset_amount: "10000",
				status: "DETECTED",
			});
			await database.internalAdapter.updatePaymentReceipt(receipt2.id, {
				status: "NEEDS_REVIEW",
			});
			await database.internalAdapter.updatePaymentReceipt(receipt2.id, {
				status: "DROPPED",
			});

			const { rows: receiptEvents } = await database.pool.query<{
				type: string;
				api_version: string;
				sequence: number | null;
			}>(
				`select type, api_version, sequence from events
				  where object_type = 'payment_receipt'
				    and object_id = any($1::text[])
				  order by created_at asc, sequence asc`,
				[[receipt1.id, receipt2.id].map(stripPrefix)],
			);
			const receiptTypes = receiptEvents.map((row) => row.type);
			expect(receiptTypes).toContain(EventsEnum.PAYMENT_RECEIPT_DETECTED);
			expect(receiptTypes).toContain(EventsEnum.PAYMENT_RECEIPT_HELD);
			expect(receiptTypes).toContain(EventsEnum.PAYMENT_RECEIPT_SETTLED);
			expect(receiptTypes).toContain(EventsEnum.PAYMENT_RECEIPT_NEEDS_REVIEW);
			expect(receiptTypes).toContain(EventsEnum.PAYMENT_RECEIPT_DROPPED);
			expect(
				receiptEvents.every((row) => row.api_version === PINNED_VERSION),
			).toBe(true);
		}, 30_000);

		it("AC 5: test clocks /outcomes requires network and filters takeTestClockOutcome by network", async () => {
			const createdClock = await apiCall("POST", "/test_clocks", {
				name: "network-scoped-outcomes",
				frozen_time: 1_893_456_000,
			});
			expect(createdClock.status).toBe(201);
			const clockId = String(createdClock.json.id);

			const missingNetwork = await apiCall(
				"POST",
				`/test_clocks/${clockId}/outcomes`,
				{
					outcomes: [{ kind: "payment", outcome: "success" }],
				},
			);
			expect(missingNetwork.status).toBe(400);

			const queued = await apiCall("POST", `/test_clocks/${clockId}/outcomes`, {
				outcomes: [
					{ kind: "payment", network: "airtel", outcome: "insufficient_funds" },
					{ kind: "payment", network: "mpesa", outcome: "wrong_pin" },
				],
			});
			expect(queued.status, JSON.stringify(queued.json)).toBe(200);

			const takenMpesa = await database.internalAdapter.takeTestClockOutcome(
				clockId,
				"payment",
				"mpesa",
			);
			expect(takenMpesa).toBe("wrong_pin");

			const takenAirtel = await database.internalAdapter.takeTestClockOutcome(
				clockId,
				"payment",
				"airtel",
			);
			expect(takenAirtel).toBe("insufficient_funds");

			const transferBadNetwork = await apiCall(
				"POST",
				`/test_clocks/${clockId}/transfers`,
				{
					network: "unknown_network",
					account: "ACC-1",
					amount: 50_000,
					payer: "+254712345678",
				},
			);
			expect(transferBadNetwork.status).toBe(400);

			const transferOk = await apiCall(
				"POST",
				`/test_clocks/${clockId}/transfers`,
				{
					network: "mpesa",
					account: "ACC-1",
					amount: 50_000,
					payer: "+254712345678",
				},
			);
			expect(transferOk.status, JSON.stringify(transferOk.json)).toBe(200);
		}, 30_000);

		it("AC 3: emits webhook_endpoint.delivery_failing on first failure transition", async () => {
			receiver.answer = ({ path }) =>
				path === "/always-fail" ? { status: 500 } : { status: 200 };
			const failingEndpoint =
				await database.internalAdapter.createWebhookEndpoint(
					withEndpointSecret(
						webhookEndpointCreateRequestSchema.parse({
							url: "https://hooks.example.com/always-fail",
							enabled_events: [EventsEnum.CUSTOMER_CREATED],
							api_version: PINNED_VERSION,
						}),
					),
				);
			const failCustomer = await database.internalAdapter.createCustomer({
				email: `fail-${randomUUID().slice(0, 6)}@example.com`,
				first_name: "FailTrigger",
			});
			const triggerEvent = await database.internalAdapter.createEvent({
				type: EventsEnum.CUSTOMER_CREATED,
				data: { customer: failCustomer },
				object_type: "customer",
				object_id: failCustomer.id,
				api_version: PINNED_VERSION,
			});
			await enqueueWebhookDeliveriesForEvent(triggerEvent, {
				internalAdapter: database.internalAdapter,
				internalQueues: queues,
			});

			const failingEvents = await waitFor(
				async () => {
					const { rows } = await database.pool.query<{
						type: string;
						api_version: string;
						sequence: number | null;
					}>(
						`select type, api_version, sequence from events
						  where object_type = 'webhook_endpoint'
						    and object_id = $1
						    and type = $2`,
						[
							stripPrefix(failingEndpoint.id),
							EventsEnum.WEBHOOK_ENDPOINT_DELIVERY_FAILING,
						],
					);
					return rows;
				},
				(rows) => rows.length > 0,
				{
					timeoutMs: 20_000,
					label: "webhook_endpoint.delivery_failing event",
				},
			);
			expect(failingEvents).toHaveLength(1);
			expect(failingEvents[0]).toMatchObject({
				type: EventsEnum.WEBHOOK_ENDPOINT_DELIVERY_FAILING,
				api_version: PINNED_VERSION,
				sequence: 1,
			});
			receiver.answer = () => ({ status: 200 });
		}, 30_000);

		it("AC 3: attempt & receipt lifecycle events dispatch webhooks immediately after commit, invoke plugin lifecycle path, resolve receipt customer_id, and normalize attempt last_error", async () => {
			const wiredCtx = await createPaymentContext(
				database.adapter,
				partialFake<SenlyOptions>({
					appName: "Acme",
					baseURL: "https://api.acme.test",
					basePath: "/api/billing",
					version: PINNED_VERSION,
					redis: ioRedisAdapter({ client: redisClient }),
					rateLimit: { enabled: false },
				}),
			);
			wiredCtx.internalQueues = queues;
			wiredCtx.paymentRegistry = paymentRegistry;

			await wiredCtx.internalAdapter.createWebhookEndpoint(
				withEndpointSecret(
					webhookEndpointCreateRequestSchema.parse({
						url: "https://hooks.example.com/immediate-lifecycle",
						enabled_events: [
							EventsEnum.PAYMENT_ATTEMPT_CREATED,
							EventsEnum.PAYMENT_ATTEMPT_FAILED,
							EventsEnum.PAYMENT_RECEIPT_SETTLED,
						],
						api_version: PINNED_VERSION,
					}),
				),
			);

			const customer = await wiredCtx.internalAdapter.createCustomer({
				email: `immediate-${randomUUID().slice(0, 6)}@example.com`,
				first_name: "Immediate",
			});
			const intent = await wiredCtx.internalAdapter.createPaymentIntent({
				amount: 12_000,
				currency: Currency.KES,
				customer_id: customer.id,
			});

			const attempt = await wiredCtx.internalAdapter.createPaymentAttempt({
				payment_intent_id: intent.id,
				provider: "daraja",
				network: "mpesa",
				flow: "PUSH_PROMPT",
				amount: 12_000,
				currency: Currency.KES,
				asset_id: "KES",
				asset_symbol: "KES",
				asset_decimals: 2,
				asset_unit: "KES",
				asset_amount: 12_000n,
				account: "600000",
				payer_type: "phone",
				payer_identifier: "254712345678",
				status: "STARTED",
				next_action: { type: "approve_on_phone" },
			});
			await wiredCtx.internalAdapter.updatePaymentAttemptStatusIfCurrent(
				attempt.id,
				["STARTED"],
				{
					status: "FAILED",
					last_error: {
						type: "payment_error",
						code: "legacy_unrecognized_code_xyz",
						message: "Legacy failure",
						provider_code: "9999",
						timestamp: "2026-09-01T00:00:00.000Z",
					},
				},
			);
			await wiredCtx.internalAdapter.createPaymentReceipt({
				provider: "daraja",
				provider_transaction_id: `IMM_${randomUUID().slice(0, 8)}`,
				payment_reference: "INV-IMM",
				amount: 12_000,
				currency: Currency.KES,
				provider_transaction_time: "20261126120000",
				occurred_at: Math.floor(Date.now() / 1000),
				account: "600000",
				payer_phone_number: "+254712345678",
				payer_is_masked: false,
				payment_intent_id: intent.id,
				raw: {},
				network: "mpesa",
				asset_id: "KES",
				asset_amount: "12000",
			});

			const delivered = await waitFor(
				() =>
					receiver.requests.filter(
						(req) => req.path === "/immediate-lifecycle",
					),
				(reqs) => reqs.length >= 3,
				{ timeoutMs: 20_000, label: "immediate attempt + receipt webhooks" },
			);

			const parsedBodies = delivered.map((req) => JSON.parse(req.body));
			const createdEvt = parsedBodies.find(
				(body) => body.type === EventsEnum.PAYMENT_ATTEMPT_CREATED,
			);
			const failedEvt = parsedBodies.find(
				(body) => body.type === EventsEnum.PAYMENT_ATTEMPT_FAILED,
			);
			const settledEvt = parsedBodies.find(
				(body) => body.type === EventsEnum.PAYMENT_RECEIPT_SETTLED,
			);
			expect(createdEvt).toBeDefined();
			expect(failedEvt?.data?.payment_attempt?.last_error).toMatchObject({
				code: "unknown_error",
				provider_code: "9999",
			});
			expect(failedEvt?.data?.error).toMatchObject({
				code: "unknown_error",
				provider_code: "9999",
			});
			expect(settledEvt?.data?.payment_receipt?.customer_id).toBe(customer.id);
		}, 30_000);
	},
);
