import type {
	LogDrainRecord,
	LoggerOptions,
	PublicLogger,
} from "@senly/logger";
import {
	createAppLogger,
	createProviderLog,
	createRequestLog,
	ensureGlobalRegExp,
	flushRuntimeLogs,
	initRuntimeLogger,
	redactLogValue,
	redactStringValue,
} from "@senly/logger";
import {
	createLogStream,
	getRecentLogs,
	subscribeToLogs,
} from "@senly/logger/stream";
import {
	Currency,
	EventsEnum,
	PaymentIntentStatus,
	PaymentProviders,
} from "@senly/shared";
import { describe, expect, test } from "vitest";

import { emitEvent } from "@/core/api/utils/emit-events";
import { atomicStateChange } from "@/core/atom/atomic-state-change";
import type { SenlyPluginLogger } from "@/core/plugins";
import { initRuntimeLogging } from "@/core/runtime/logging";
import type { PaymentIntentResponse } from "@/core/schemas";
import type { SenlyOptions } from "@/core/types/init";
import {
	getDrainDropTotalForTests,
	getLoggingConfigForTests,
} from "@/test-support/logger-testing";

const _loggerOptions = {
	drain: () => {},
	sampling: {
		rates: { info: 10 },
	},
} satisfies LoggerOptions;

// @ts-expect-error Runtime logging is always on, so public logger config has no enabled switch.
const _loggerOptionsRejectEnabled = { enabled: false } satisfies LoggerOptions;

// @ts-expect-error Plugin loggers expose set/info/warn/error, not drain or emit internals.
type _PluginLoggerRejectsEmit = SenlyPluginLogger["emit"];

// @ts-expect-error Host application loggers expose set/info/warn/error, not lifecycle emit internals.
type _PublicLoggerRejectsEmit = PublicLogger["emit"];

// @ts-expect-error Public Senly config exposes logger, not evlog.
type _SenlyOptionsRejectsEvlog = SenlyOptions["evlog"];

// @ts-expect-error Public Senly config exposes logger, not legacy logging.
type _SenlyOptionsRejectsLogging = SenlyOptions["logging"];

describe("runtime logging", () => {
	test("public logger options accept external drain and sampling", () => {
		expect(_loggerOptions.sampling?.rates?.info).toBe(10);
	});

	test("emits one wide event with request context", async () => {
		const events: any[] = [];
		await initRuntimeLogger("runtime-test", {
			silent: true,
			drains: [
				(event) => {
					events.push(event);
				},
			],
			stream: { buffer: 10 },
		});

		const logger = createRequestLog({
			requestId: "req_1",
			method: "POST",
			route: "/v1/payment_intents",
			statusCode: 200,
			durationMs: 12,
		});
		logger.set({
			payment: {
				paymentIntentId: "pi_1",
				amount: 1000,
				currency: "KES",
			},
			outcome: "success",
		});

		logger.info("Request completed");
		await flushRuntimeLogs();

		expect(events).toHaveLength(1);
		expect(events[0].request.requestId).toBe("req_1");
		expect(events[0].payment.paymentIntentId).toBe("pi_1");
		expect(typeof events[0].id).toBe("string");
		expect(getRecentLogs()).toHaveLength(1);
	});

	test("runtime logger streams when config is omitted", async () => {
		const streamed: any[] = [];
		await initRuntimeLogger("runtime-test");
		const unsubscribe = subscribeToLogs((event) => {
			streamed.push(event);
		});

		createRequestLog({
			requestId: "req_default",
			method: "GET",
			route: "/v1/customers",
		}).info("Request completed");
		await new Promise((resolve) => setTimeout(resolve, 0));
		unsubscribe();

		expect(streamed).toHaveLength(1);
		expect(streamed[0].request.requestId).toBe("req_default");
	});

	test("redacts sensitive fields and raw payloads by default", () => {
		const redacted = redactLogValue(
			{
				authorization: "Bearer token",
				phone_number: "254700000000",
				callback: {
					password: "secret",
				},
			},
			{
				redactPhoneNumbers: true,
			},
		) as { authorization: string; phone_number: string; callback: unknown };

		expect(redacted.authorization).toBe("[redacted]");
		expect(redacted.phone_number).toBe("[redacted]");
		expect(redacted.callback).toBe("[redacted]");
	});

	test("value patterns mask tokens, cards, and phone numbers inside strings", () => {
		expect(
			redactStringValue("auth Bearer sk_live_abcdef123456", {
				redactPhoneNumbers: true,
			}),
		).toBe("auth Bearer ***");
		expect(
			redactStringValue("jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abc123", {}),
		).toBe("jwt eyJ***.***");
		expect(redactStringValue("card 4111111111111111 used", {})).toBe(
			"card ****1111 used",
		);
		expect(
			redactStringValue("customer +254700000000 paid", {
				redactPhoneNumbers: true,
			}),
		).toBe("customer ****000 paid");
	});

	test("class instances survive redaction intact", () => {
		const settledAt = new Date("2026-07-01T12:00:00Z");
		const attempts = new Map([["daraja", 2]]);
		const redacted = redactLogValue(
			{ payment: { settledAt, attempts } },
			{ redactPhoneNumbers: true },
		) as { payment: { settledAt: Date; attempts: Map<string, number> } };

		expect(redacted.payment.settledAt).toBe(settledAt);
		expect(redacted.payment.attempts).toBe(attempts);
	});

	test("class instances with enumerable fields still get key redaction", () => {
		class ProviderCredentials {
			provider = "daraja";
			password = "super-secret";
		}
		const redacted = redactLogValue(
			{ credentials: new ProviderCredentials() },
			{},
		) as { credentials: { provider: string; password: string } };

		expect(redacted.credentials.provider).toBe("daraja");
		expect(redacted.credentials.password).toBe("[redacted]");
	});

	test("uppercase bearer tokens are masked", () => {
		expect(redactStringValue("auth BEARER sk_live_abcdef123456", {})).toBe(
			"auth Bearer ***",
		);
	});

	test("errors are flattened to plain fields with patterns applied", () => {
		const cause = new Error("upstream timeout");
		const error = new Error("callback from +254711222333 failed", { cause });
		(error as Error & { code?: string }).code = "CALLBACK_FAILED";
		const redacted = redactLogValue(
			{ error },
			{ redactPhoneNumbers: true },
		) as {
			error: {
				name: string;
				message: string;
				stack?: string;
				code?: string;
				cause: { message: string };
			};
		};

		expect(redacted.error.name).toBe("Error");
		expect(redacted.error.message).toBe("callback from ****333 failed");
		expect(typeof redacted.error.stack).toBe("string");
		expect(redacted.error.code).toBe("CALLBACK_FAILED");
		expect(redacted.error.cause.message).toBe("upstream timeout");
	});

	test("custom phone and value patterns are injectable", () => {
		const nigerianMsisdn = /\b(?:234|0)[789]\d{9}\b/g;
		expect(
			redactStringValue("customer 08031234567 paid", {
				redactPhoneNumbers: true,
				phonePatterns: [nigerianMsisdn],
			}),
		).toBe("customer ****567 paid");
		expect(
			redactStringValue("ref SECRET_ABC123 done", {
				patterns: [/SECRET_\w+/g],
			}),
		).toBe("ref [redacted] done");
	});

	test("redaction returns the original reference when nothing matches", () => {
		const fields = {
			payment: { paymentIntentId: "pi_1", currency: "KES" },
			outcome: "success",
		};
		expect(redactLogValue(fields, { redactPhoneNumbers: true })).toBe(fields);
	});

	test("value patterns apply to nested log fields", () => {
		const redacted = redactLogValue(
			{
				note: "callback from +254711222333 confirmed",
			},
			{ redactPhoneNumbers: true },
		) as { note: string };

		expect(redacted.note).toBe("callback from ****333 confirmed");
	});

	test("drain drops are counted and reported through onDrainError", async () => {
		const drops: number[] = [];
		await initRuntimeLogger("runtime-test", {
			silent: true,
			pipeline: false,
			drain: () => {
				throw new Error("sink offline");
			},
			onDrainError: (_error, droppedCount) => {
				drops.push(droppedCount);
			},
		});

		createRequestLog({
			requestId: "req_drop",
			method: "GET",
			route: "/v1/customers",
		}).info("Request completed");
		await flushRuntimeLogs();

		expect(drops).toEqual([1]);
		expect(getDrainDropTotalForTests()).toBe(1);
	});

	test("app logger flush delivers batched drain records", async () => {
		const external: any[] = [];
		await initRuntimeLogger("runtime-test", {
			silent: true,
			drain: (records) => {
				external.push(...records.map((record) => record.event));
			},
		});

		const logger = createAppLogger({ runtime: { service: "Billing" } });
		logger.info("Checkout started");
		await logger.flush();

		expect(external).toHaveLength(1);
		expect(typeof external[0].id).toBe("string");
	});

	test("batched records reach the drain as one array call", async () => {
		const calls: LogDrainRecord[][] = [];
		await initRuntimeLogger("runtime-test", {
			silent: true,
			drain: (records) => {
				calls.push(records);
			},
		});

		createRequestLog({
			requestId: "req_batch_1",
			method: "GET",
			route: "/v1/customers",
		}).info("Request completed");
		createRequestLog({
			requestId: "req_batch_2",
			method: "GET",
			route: "/v1/customers",
		}).info("Request completed");
		await flushRuntimeLogs();

		expect(calls).toHaveLength(1);
		expect(calls[0]).toHaveLength(2);
	});

	test("follow-up terminal calls emit fresh events with carried context", async () => {
		const streamed: any[] = [];
		await initRuntimeLogger("runtime-test", { silent: true });
		const unsubscribe = subscribeToLogs((event) => {
			streamed.push(event);
		});

		const logger = createRequestLog({
			requestId: "req_followup",
			method: "POST",
			route: "/v1/payment_intents",
		});
		logger.info("Payment initiated");
		logger.set({ outcome: "success" });
		logger.info("Payment settled");
		await flushRuntimeLogs();
		unsubscribe();

		expect(streamed).toHaveLength(2);
		expect(streamed[0].request.requestId).toBe("req_followup");
		expect(streamed[1].request.requestId).toBe("req_followup");
		expect(streamed[1].outcome).toBe("success");
	});

	test("logWarning emits a structured warn event alongside the console line", async () => {
		const streamed: any[] = [];
		await initRuntimeLogger("runtime-test", { silent: true });
		const unsubscribe = subscribeToLogs((event) => {
			streamed.push(event);
		});

		createAppLogger({ runtime: { service: "Billing" } }).logWarning(
			"Base URL could not be determined.",
			{ action: "base_url.missing", outcome: "degraded" },
		);
		await flushRuntimeLogs();
		unsubscribe();

		expect(streamed).toHaveLength(1);
		expect(streamed[0].level).toBe("warn");
		expect(streamed[0].action).toBe("base_url.missing");
	});

	test("injected redaction patterns gain the g flag automatically", async () => {
		await initRuntimeLogging("runtime-test", {
			redact: { patterns: [/SECRET_\w+/] },
		});

		const configured = getLoggingConfigForTests().redact.patterns;
		expect(configured).toHaveLength(1);
		expect(configured?.[0]?.global).toBe(true);
		expect(ensureGlobalRegExp(/abc/i).flags).toBe("gi");
		expect(ensureGlobalRegExp(/abc/g)).toEqual(/abc/g);
	});

	test("drain failures and subscriber failures do not throw", async () => {
		const received: any[] = [];
		await initRuntimeLogger("runtime-test", {
			silent: true,
			pipeline: false,
			drains: [
				() => {
					throw new Error("drain failed");
				},
				(event) => {
					received.push(event);
				},
			],
			stream: { buffer: 10 },
		});
		const unsubscribe = subscribeToLogs(() => {
			throw new Error("subscriber failed");
		});

		const logger = createRequestLog({
			requestId: "req_2",
			method: "GET",
			route: "/v1/customers",
		});

		logger.info("Request completed");
		await flushRuntimeLogs();
		unsubscribe();
		expect(received).toHaveLength(1);
	});

	test("public logger drain uses evlog-compatible drain context", async () => {
		const external: any[] = [];
		await initRuntimeLogger("runtime-test", {
			silent: true,
			drain: (records) => {
				external.push(...records.map((record) => record.event));
			},
		});

		createRequestLog({
			requestId: "req_drain",
			method: "GET",
			route: "/v1/events",
		}).info("Request completed");
		await flushRuntimeLogs();

		expect(external).toHaveLength(1);
		expect(external[0].request.requestId).toBe("req_drain");
	});

	test("public logger config is normalized into runtime logging", async () => {
		const external: any[] = [];
		const streamed: any[] = [];
		await initRuntimeLogging("runtime-test", {
			drain: (records) => {
				external.push(...records.map((record) => record.event));
			},
			sampling: {
				rates: { info: 0 },
			},
		});
		const unsubscribe = subscribeToLogs((event) => {
			streamed.push(event);
		});

		createRequestLog({
			requestId: "req_logger_config",
			method: "GET",
			route: "/v1/logger",
		}).info("Request completed");
		const failed = createRequestLog({
			requestId: "req_logger_config_failed",
			method: "POST",
			route: "/v1/logger",
			statusCode: 500,
		});
		failed.error("failed");
		await flushRuntimeLogs();
		unsubscribe();

		expect(streamed.map((event) => event.request.requestId)).toEqual([
			"req_logger_config",
			"req_logger_config_failed",
		]);
		expect(external.map((event) => event.request.requestId)).toEqual([
			"req_logger_config_failed",
		]);
	});

	test("sampling drops noisy info logs but keeps errors", async () => {
		const events: any[] = [];
		const streamed: any[] = [];
		await initRuntimeLogger("runtime-test", {
			silent: true,
			stream: { buffer: 10 },
			drain: (records) => {
				events.push(...records.map((record) => record.event));
			},
			sampling: {
				rates: {
					info: 0,
				},
			},
		});
		const unsubscribe = subscribeToLogs((event) => {
			streamed.push(event);
		});

		createRequestLog({
			requestId: "req_info",
			method: "GET",
			route: "/v1/products",
		}).info("Request completed");

		const failed = createRequestLog({
			requestId: "req_error",
			method: "POST",
			route: "/v1/payment_intents",
			statusCode: 500,
		});
		failed.error("payment failed", {
			outcome: "failed",
			error: {
				code: "PAYMENT_FAILED",
				message: "Payment failed",
				statusCode: 500,
			},
		});
		await flushRuntimeLogs();
		unsubscribe();

		expect(events).toHaveLength(1);
		expect(events[0].request.requestId).toBe("req_error");
		expect(streamed.map((event) => event.request.requestId)).toEqual([
			"req_info",
			"req_error",
		]);
	});

	test("app-level logger streams and drains redacted records", async () => {
		const external: any[] = [];
		const streamed: any[] = [];
		await initRuntimeLogger("runtime-test", {
			silent: true,
			stream: { buffer: 10 },
			drain: (records) => {
				external.push(...records.map((record) => record.event));
			},
		});
		const unsubscribe = subscribeToLogs((event) => {
			streamed.push(event);
		});

		const logger = createAppLogger({
			runtime: {
				service: "Billing",
			},
		});
		logger.set({
			"app.area": "checkout",
			authorization: "Bearer token",
		});
		logger.info("Checkout started");
		await flushRuntimeLogs();
		unsubscribe();

		expect(streamed).toHaveLength(1);
		expect(external).toHaveLength(1);
		expect(external[0]["app.area"]).toBe("checkout");
		expect(external[0].authorization).toBe("[redacted]");
	});

	test("stream buffer, filters, and live subscribers work", async () => {
		const stream = createLogStream({
			buffer: 2,
			perSubscriberQueue: 2,
			filter: (event) => event.domain !== "ignored",
		});
		const live: any[] = [];
		const unsubscribe = stream.subscribe(
			(event) => {
				live.push(event);
			},
			{
				filter: (event) => event.domain === "provider",
			},
		);

		stream.drain({
			timestamp: "1",
			level: "info",
			service: "s",
			environment: "test",
			domain: "ignored",
		});
		stream.drain({
			timestamp: "2",
			level: "info",
			service: "s",
			environment: "test",
			domain: "provider",
		});
		stream.drain({
			timestamp: "3",
			level: "info",
			service: "s",
			environment: "test",
			domain: "payment",
		});

		await new Promise((resolve) => setTimeout(resolve, 0));
		unsubscribe();

		expect(stream.recent()).toHaveLength(2);
		expect(live).toHaveLength(1);
		expect(live[0].domain).toBe("provider");
	});

	test("provider callback logs carry provider and payment context", async () => {
		const events: any[] = [];
		await initRuntimeLogger("runtime-test", {
			silent: true,
			drains: [
				(event) => {
					events.push(event);
				},
			],
		});

		const logger = createProviderLog({
			provider: {
				provider: PaymentProviders.DARAJA,
				providerEventId: "fingerprint_1",
				providerTransactionId: "C2B_TX_001",
				callbackType: "c2b.confirmation",
			},
			payment: {
				paymentIntentId: "pi_1",
				invoiceId: "inv_1",
			},
			outcome: "duplicate",
		});

		logger.info("Provider callback processed");
		await flushRuntimeLogs();

		expect(events).toHaveLength(1);
		expect(events[0].provider.provider).toBe(PaymentProviders.DARAJA);
		expect(events[0].provider.callbackType).toBe("c2b.confirmation");
		expect(events[0].payment.invoiceId).toBe("inv_1");
		expect(events[0].outcome).toBe("duplicate");
	});

	test("runtime emitEvent does not create durable domain events", async () => {
		let durableEventCreated = false;
		const runtimeEvents: any[] = [];
		const logEvents: any[] = [];
		await initRuntimeLogger("runtime-test", {
			silent: true,
			drains: [
				(event) => {
					logEvents.push(event);
				},
			],
		});
		const context = {
			appName: "Billing",
			baseURL: "",
			tunnelURL: "",
			version: "2026-08-27",
			runtimeEvents: {
				emit(event: any) {
					runtimeEvents.push(event);
					return {
						id: event.id ?? "runtime_1",
						timestamp: event.timestamp ?? Date.now(),
						...event,
					};
				},
			},
			internalAdapter: {
				createEvent() {
					durableEventCreated = true;
				},
			},
		} as any;

		emitEvent(context, {
			type: "runtime.test",
			data: {
				request: {
					requestId: "req_runtime",
				},
			},
		});

		expect(runtimeEvents).toHaveLength(1);
		expect(durableEventCreated).toBe(false);
		await flushRuntimeLogs();
		expect(logEvents).toHaveLength(1);
		expect(logEvents[0].runtime.service).toBe("Billing");
		expect(Object.hasOwn(logEvents[0], "sen" + "ly")).toBe(false);
		expect(logEvents[0].request.route).toBe("/runtime/events/runtime.test");
	});

	test("atomicStateChange still creates durable domain events", async () => {
		const durableEvents: any[] = [];
		const adapter = {
			async transaction(fn: (trx: unknown) => Promise<unknown>) {
				return fn(this);
			},
		};
		const internalAdapter = {
			async createEvent(event: any) {
				durableEvents.push(event);
				return {
					id: "evt_1",
					object_type: event.object_type,
					object_id: event.object_id,
					...event,
				};
			},
		};

		await atomicStateChange(adapter as any, internalAdapter as any, {
			execute: async (): Promise<PaymentIntentResponse> => ({
				id: "pi_0194f0a0-0000-7000-8000-000000000001",
				object: "payment_intent",
				amount: 100_000,
				currency: Currency.KES,
				customer_id: "cus_0194f0a0-0000-7000-8000-000000000002",
				phone_number: "+254712345678",
				provider: PaymentProviders.DARAJA,
				status: PaymentIntentStatus.REQUIRES_CONFIRMATION,
				provider_transaction_id: null,
				provider_metadata: null,
				idempotency_key: null,
				description: null,
				subscription_id: null,
				invoice_id: null,
				last_error: null,
				test_clock_id: null,
				metadata: {},
				created_at: 1_700_000_000,
				updated_at: null,
				completed_at: null,
				canceled_at: null,
			}),
			event: (paymentIntent) => ({
				type: EventsEnum.PAYMENT_INTENT_CREATED,
				data: { payment_intent: paymentIntent },
				object_type: "payment_intent",
				object_id: paymentIntent.id,
				api_version: "2026-08-27",
				request_id: "req_atomic",
				idempotency_key: "ik_atomic",
			}),
		});

		expect(durableEvents).toHaveLength(1);
		expect(durableEvents[0].idempotency_key).toBe("ik_atomic");
	});
});
