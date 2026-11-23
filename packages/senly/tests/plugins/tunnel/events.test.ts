import { Currency } from "@senly/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { router } from "@/core/api";
import { emitEvent } from "@/core/api/utils/emit-events";
import { buildEventData } from "@/core/api/utils/event-schema";
import {
	emitPaymentProgress,
	maskPhoneNumber,
	PaymentProgress,
} from "@/core/payments/progress-events";
import { ProviderRegistry } from "@/core/payments/provider-registry";
import { cloudflare } from "@/core/plugins/tunnel";
import { createTunnelEventsEndpoint } from "@/core/plugins/tunnel/events";
import type { SenlyRuntimeEvents } from "@/core/runtime/events";
import { createRuntimeEvents } from "@/core/runtime/events";
import { playgroundToken, tunnelEventsToken } from "@/core/security";
import type { PaymentContext } from "@/core/types/context";

const SECRET = "whsec_test_tunnel_events";
const BASE_URL = "http://localhost:3000/api/billing";
const PAYMENT_INTENT_ID = "pi_0d3c5a8e-6b1f-4f2a-9c7d-1e2f3a4b5c6d";
const CHECKOUT_SESSION_ID = "cs_7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";

const countingRuntimeEvents = () => {
	const inner = createRuntimeEvents();
	let subscribers = 0;
	const runtimeEvents: SenlyRuntimeEvents = {
		emit: (event) => inner.emit(event),
		subscribe: (listener) => {
			subscribers += 1;
			const unsubscribe = inner.subscribe(listener);
			return () => {
				subscribers -= 1;
				return unsubscribe();
			};
		},
	};
	return { runtimeEvents, subscribers: () => subscribers };
};

type CheckoutLookup = (id: string) => Promise<{ id: string } | null>;

const findCheckoutSession: CheckoutLookup = async (id) =>
	id === PAYMENT_INTENT_ID ? { id: CHECKOUT_SESSION_ID } : null;

const makeApp = (
	options: { tunnelUrl?: string; lookup?: CheckoutLookup } = {},
) => {
	const { runtimeEvents, subscribers } = countingRuntimeEvents();
	const plugin = cloudflare();
	const tunnelEndpoints =
		options.tunnelUrl === undefined
			? (plugin.endpoints?.() ?? {})
			: { events: createTunnelEventsEndpoint(() => options.tunnelUrl) };
	// SAFETY: the events route reads only secret, runtimeEvents and the checkout lookup; the router needs options and baseURL.
	const context = {
		appName: "Acme",
		baseURL: BASE_URL,
		tunnelURL: "",
		version: "0.0.0-test",
		secret: SECRET,
		runtimeEvents,
		internalAdapter: {
			findCheckoutSessionByPaymentIntentId:
				options.lookup ?? findCheckoutSession,
		},
		pluginNamespaces: { tunnel: tunnelEndpoints },
		paymentRegistry: new ProviderRegistry(),
		options: {
			appName: "Acme",
			baseURL: "http://localhost:3000",
			basePath: "/api/billing",
			version: "2026-08-27",
			secret: SECRET,
		},
	} as unknown as PaymentContext;
	return { app: router(context), context, runtimeEvents, subscribers };
};

type App = { handler: (request: Request) => Promise<Response> };

const openStream = (
	app: App,
	headers: Record<string, string> = {
		authorization: `Bearer ${tunnelEventsToken(SECRET)}`,
	},
) =>
	app.handler(
		new Request(`${BASE_URL}/tunnel/events`, { method: "GET", headers }),
	);

const readUntil = async (
	reader: ReadableStreamDefaultReader<Uint8Array>,
	marker: string,
): Promise<string> => {
	const decoder = new TextDecoder();
	let text = "";
	while (!text.includes(marker)) {
		const { done, value } = await reader.read();
		if (done) break;
		text += decoder.decode(value, { stream: true });
	}
	return text;
};

const bodyReader = (response: Response) => {
	if (!response.body) throw new Error("response has no body");
	return response.body.getReader();
};

const parseFrame = (text: string, type: string) => {
	const frame = text
		.split("\n\n")
		.find((block) => block.split("\n").includes(`event: ${type}`));
	if (!frame) throw new Error(`no ${type} frame in ${text}`);
	const dataLine = frame.split("\n").find((line) => line.startsWith("data: "));
	return JSON.parse(dataLine?.slice("data: ".length) ?? "null");
};

describe("tunnel events stream", () => {
	let savedNodeEnv: string | undefined;

	beforeEach(() => {
		savedNodeEnv = process.env.NODE_ENV;
		process.env.NODE_ENV = "development";
	});

	afterEach(() => {
		if (savedNodeEnv === undefined) delete process.env.NODE_ENV;
		else process.env.NODE_ENV = savedNodeEnv;
	});

	it("streams payment.succeeded mapped from the runtime event", async () => {
		const { app, runtimeEvents } = makeApp();
		const response = await openStream(app);

		expect(response.status).toBe(200);
		expect(response.headers.get("content-type")).toContain("text/event-stream");

		const reader = bodyReader(response);
		const createdAt = 1_759_651_200;
		const emitted = runtimeEvents.emit({
			type: "payment_intent.succeeded",
			timestamp: createdAt * 1000 + 4_250,
			data: buildEventData({
				domain: "payment_intent",
				action: "succeeded",
				resource: {
					id: PAYMENT_INTENT_ID,
					amount: 150_000,
					currency: "KES",
					provider_transaction_id: "ws_CO_05102025120000000001",
					provider_metadata: { provider_receipt_number: "TJ51ABCDEF" },
					created_at: createdAt,
				},
			}),
		});

		const text = await readUntil(reader, "event: payment.succeeded");
		await reader.cancel();

		expect(parseFrame(text, "payment.succeeded")).toEqual({
			paymentIntentId: PAYMENT_INTENT_ID,
			id: emitted.id,
			at: new Date(emitted.timestamp).toISOString(),
			amount: 150_000,
			currency: "KES",
			reference: "TJ51ABCDEF",
			checkoutSessionId: CHECKOUT_SESSION_ID,
			latencyMs: 4_250,
		});
	});

	it("maps callbacks, failures and cancellations and drops other events", async () => {
		const { app, context, runtimeEvents } = makeApp();
		const response = await openStream(app);
		const reader = bodyReader(response);

		runtimeEvents.emit({ type: "customer.created", data: {} });
		runtimeEvents.emit({
			type: "daraja.callback.received",
			data: buildEventData({ domain: "daraja", action: "callback.received" }),
		});
		const callback = emitPaymentProgress(
			context,
			PaymentProgress.CALLBACK_RECEIVED,
			{ id: PAYMENT_INTENT_ID },
			{ latency_ms: 12_300 },
		);
		const failed = runtimeEvents.emit({
			type: "payment_intent.failed",
			data: buildEventData({
				domain: "payment_intent",
				action: "failed",
				outcome: "failed",
				resource: {
					id: "pi_11111111-1111-4111-8111-111111111111",
					amount: 500,
					currency: "KES",
					provider_transaction_id: "ws_CO_1",
					provider_metadata: null,
				},
			}),
		});
		runtimeEvents.emit({
			type: "payment_intent.canceled",
			data: buildEventData({
				domain: "payment_intent",
				action: "canceled",
				resource: { id: "pi_x", amount: 900, currency: "KES" },
			}),
		});

		const text = await readUntil(reader, "event: payment.cancelled");
		await reader.cancel();

		expect(text).not.toContain("customer.created");
		expect(text.split("event: payment.callback_received")).toHaveLength(2);
		expect(parseFrame(text, "payment.callback_received")).toEqual({
			id: callback.id,
			at: new Date(callback.timestamp).toISOString(),
			paymentIntentId: PAYMENT_INTENT_ID,
			latencyMs: 12_300,
		});
		expect(parseFrame(text, "payment.failed")).toEqual({
			id: failed.id,
			at: new Date(failed.timestamp).toISOString(),
			paymentIntentId: "pi_11111111-1111-4111-8111-111111111111",
			amount: 500,
			currency: "KES",
		});
		expect(parseFrame(text, "payment.cancelled")).toMatchObject({
			amount: 900,
			currency: "KES",
		});
		const order = [
			"payment.callback_received",
			"payment.failed",
			"payment.cancelled",
		].map((type) => text.indexOf(`event: ${type}`));
		expect(order).toEqual([...order].sort((a, b) => a - b));
	});

	it("opens with tunnel.connected when the tunnel is connected", async () => {
		const { app } = makeApp({ tunnelUrl: "https://dev.acme.com" });
		const reader = bodyReader(await openStream(app));

		const text = await readUntil(reader, "event: tunnel.connected");
		await reader.cancel();

		const handshake = parseFrame(text, "tunnel.connected");
		expect(handshake).toMatchObject({
			id: expect.any(String),
			url: "https://dev.acme.com",
		});
		expect(Number.isNaN(Date.parse(handshake.at))).toBe(false);
	});

	it("sends no tunnel.connected while the tunnel is not connected", async () => {
		const { app, runtimeEvents } = makeApp();
		const reader = bodyReader(await openStream(app));

		runtimeEvents.emit({
			type: "payment_intent.canceled",
			data: buildEventData({
				domain: "payment_intent",
				action: "canceled",
				resource: { id: "pi_x", amount: 900, currency: "KES" },
			}),
		});
		const text = await readUntil(reader, "event: payment.cancelled");
		await reader.cancel();

		expect(text).not.toContain("event: tunnel.connected");
	});

	it("streams a payment without its checkout session when the lookup hangs", async () => {
		const { app, runtimeEvents } = makeApp({
			lookup: () => Promise.withResolvers<{ id: string } | null>().promise,
		});
		const reader = bodyReader(await openStream(app));
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		try {
			runtimeEvents.emit({
				type: "payment_intent.succeeded",
				data: buildEventData({
					domain: "payment_intent",
					action: "succeeded",
					resource: { id: PAYMENT_INTENT_ID, amount: 150_000, currency: "KES" },
				}),
			});
			runtimeEvents.emit({
				type: "payment_intent.canceled",
				data: buildEventData({
					domain: "payment_intent",
					action: "canceled",
					resource: { id: "pi_x", amount: 900, currency: "KES" },
				}),
			});
			await vi.advanceTimersByTimeAsync(10_000);
		} finally {
			vi.useRealTimers();
		}

		const text = await readUntil(reader, "event: payment.cancelled");
		await reader.cancel();

		const succeeded = parseFrame(text, "payment.succeeded");
		expect(succeeded).toMatchObject({ amount: 150_000, currency: "KES" });
		expect(succeeded).not.toHaveProperty("checkoutSessionId");
	});

	const frameTypes = (text: string) =>
		text
			.split("\n")
			.filter((line) => line.startsWith("event: "))
			.map((line) => line.slice("event: ".length));

	const FULL_PHONE = /(?:2547|07)\d{8}/;
	const CHECKOUT_REQUEST_ID = "ws_CO_31102026162045123456789";
	const intent = { id: PAYMENT_INTENT_ID, amount: 100, currency: Currency.KES };
	const rawCallback = {
		CallbackMetadata: {
			Item: [{ Name: "PhoneNumber", Value: 254_712_343_813 }],
		},
	};

	it("streams each stage of a failed payment in order with Senly's error and a masked phone", async () => {
		const { app, context } = makeApp();
		const reader = bodyReader(await openStream(app));

		emitPaymentProgress(context, PaymentProgress.PROMPT_REQUESTED, intent, {
			phone: maskPhoneNumber("254712343813"),
		});
		emitPaymentProgress(context, PaymentProgress.PROMPT_ACCEPTED, intent, {
			checkout_request_id: CHECKOUT_REQUEST_ID,
		});
		emitPaymentProgress(context, PaymentProgress.VERIFIED, intent, {
			outcome: "pending",
		});
		emitPaymentProgress(context, PaymentProgress.RETRY_SCHEDULED, intent, {
			attempt: 2,
			max_attempts: 3,
			next_attempt_at: "2026-10-31T16:21:31.000Z",
		});
		emitPaymentProgress(context, PaymentProgress.VERIFIED, intent, {
			outcome: "failed",
		});
		emitEvent(context, {
			type: "payment_intent.failed",
			data: buildEventData({
				domain: "payment_intent",
				action: "failed",
				outcome: "failed",
				resource: {
					...intent,
					phone_number: "254712343813",
					provider_transaction_id: CHECKOUT_REQUEST_ID,
					provider_metadata: rawCallback,
					last_error: {
						type: "payment_error",
						code: "PAYMENT_TIMED_OUT",
						message: "The buyer did not answer the M-PESA prompt in time.",
						action: "Ask the buyer to try the payment again.",
						agent: {
							retry: "new_payment",
							needs_customer: true,
							instruction: "Start a new payment once the buyer is ready.",
						},
						url: "https://senly.dev/docs/errors/transaction-expired",
						provider_code: "1037",
						timestamp: "2026-10-31T16:22:01.000Z",
					},
				},
			}),
		});

		const text = await readUntil(reader, "event: payment.failed");
		await reader.cancel();

		expect(frameTypes(text)).toEqual([
			"payment.prompt_requested",
			"payment.prompt_accepted",
			"payment.verified",
			"payment.retry_scheduled",
			"payment.verified",
			"payment.failed",
		]);
		expect(parseFrame(text, "payment.prompt_requested")).toMatchObject({
			paymentIntentId: PAYMENT_INTENT_ID,
			amount: 100,
			currency: "KES",
			phone: "07••••3813",
			checkoutSessionId: CHECKOUT_SESSION_ID,
		});
		const accepted = parseFrame(text, "payment.prompt_accepted");
		expect(accepted).toMatchObject({ paymentIntentId: PAYMENT_INTENT_ID });
		expect(accepted).not.toHaveProperty("reference");
		expect(text).not.toContain(CHECKOUT_REQUEST_ID);
		expect(parseFrame(text, "payment.verified")).toMatchObject({
			paymentIntentId: PAYMENT_INTENT_ID,
			outcome: "pending",
		});
		expect(parseFrame(text, "payment.retry_scheduled")).toMatchObject({
			paymentIntentId: PAYMENT_INTENT_ID,
			attempt: 2,
			maxAttempts: 3,
			nextAttemptAt: "2026-10-31T16:21:31.000Z",
		});
		expect(parseFrame(text, "payment.failed")).toMatchObject({
			paymentIntentId: PAYMENT_INTENT_ID,
			amount: 100,
			currency: "KES",
			error: {
				code: "PAYMENT_TIMED_OUT",
				message: "The buyer did not answer the M-PESA prompt in time.",
				action: "Ask the buyer to try the payment again.",
				agent: {
					retry: "new_payment",
					needs_customer: true,
					instruction: "Start a new payment once the buyer is ready.",
				},
				url: "https://senly.dev/docs/errors/transaction-expired",
			},
		});
		expect(text).not.toMatch(FULL_PHONE);
		expect(text).not.toContain("1037");
	});

	it("streams each stage of a succeeded payment in order", async () => {
		const { app, context } = makeApp();
		const reader = bodyReader(await openStream(app));

		emitPaymentProgress(context, PaymentProgress.PROMPT_REQUESTED, intent, {
			phone: maskPhoneNumber("254712343813"),
		});
		emitPaymentProgress(context, PaymentProgress.PROMPT_ACCEPTED, intent, {
			checkout_request_id: CHECKOUT_REQUEST_ID,
		});
		emitPaymentProgress(context, PaymentProgress.CALLBACK_RECEIVED, intent, {
			latency_ms: 14_200,
		});
		emitPaymentProgress(context, PaymentProgress.VERIFIED, intent, {
			outcome: "succeeded",
		});
		emitEvent(context, {
			type: "payment_intent.succeeded",
			data: buildEventData({
				domain: "payment_intent",
				action: "succeeded",
				resource: {
					...intent,
					phone_number: "254712343813",
					provider_transaction_id: CHECKOUT_REQUEST_ID,
					provider_metadata: {
						...rawCallback,
						provider_receipt_number: "TJ51ABCDEF",
					},
				},
			}),
		});

		const text = await readUntil(reader, "event: payment.succeeded");
		await reader.cancel();

		expect(frameTypes(text)).toEqual([
			"payment.prompt_requested",
			"payment.prompt_accepted",
			"payment.callback_received",
			"payment.verified",
			"payment.succeeded",
		]);
		expect(parseFrame(text, "payment.callback_received")).toMatchObject({
			paymentIntentId: PAYMENT_INTENT_ID,
			latencyMs: 14_200,
		});
		expect(parseFrame(text, "payment.verified")).toMatchObject({
			outcome: "succeeded",
		});
		expect(parseFrame(text, "payment.succeeded")).toMatchObject({
			paymentIntentId: PAYMENT_INTENT_ID,
			amount: 100,
			currency: "KES",
			reference: "TJ51ABCDEF",
		});
		expect(parseFrame(text, "payment.succeeded")).not.toHaveProperty("error");
		expect(text).not.toMatch(FULL_PHONE);
	});

	it("streams tunnel.disconnected with the reconnect delay", async () => {
		const { app, runtimeEvents } = makeApp();
		const reader = bodyReader(await openStream(app));

		runtimeEvents.emit({
			type: "tunnel.disconnected",
			data: { url: "https://dev.acme.com", retryInMs: 2_000 },
		});
		const text = await readUntil(reader, "event: tunnel.disconnected");
		await reader.cancel();

		expect(parseFrame(text, "tunnel.disconnected")).toMatchObject({
			url: "https://dev.acme.com",
			retryInMs: 2_000,
		});
	});

	it.each([
		"tunnel.callback_queued",
		"tunnel.callback_replayed",
		"tunnel.callback_refused",
		"tunnel.callback_expired",
		"tunnel.callback_dropped",
		"tunnel.page_while_down",
	])(
		"streams %s with the path, source IP and first arrival time",
		async (type) => {
			const { app, runtimeEvents } = makeApp();
			const reader = bodyReader(await openStream(app));

			runtimeEvents.emit({
				type,
				data: {
					arrivedAt: "2026-11-13T09:15:02.000Z",
					path: "/api/billing/payment_intents/callback",
					method: "POST",
					ip: "203.0.113.5",
					kind: "stk",
				},
			});
			const text = await readUntil(reader, `event: ${type}`);
			await reader.cancel();

			expect(parseFrame(text, type)).toMatchObject({
				arrivedAt: "2026-11-13T09:15:02.000Z",
				path: "/api/billing/payment_intents/callback",
				method: "POST",
				ip: "203.0.113.5",
				callbackKind: "stk",
			});
		},
	);

	it("replays the events after Last-Event-ID when a client reconnects", async () => {
		const { app, context } = makeApp({ tunnelUrl: "https://dev.acme.com" });
		const first = bodyReader(await openStream(app));
		const requested = emitPaymentProgress(
			context,
			PaymentProgress.PROMPT_REQUESTED,
			intent,
			{ phone: maskPhoneNumber("254712343813") },
		);
		emitPaymentProgress(context, PaymentProgress.PROMPT_ACCEPTED, intent, {
			checkout_request_id: CHECKOUT_REQUEST_ID,
		});
		const firstText = await readUntil(first, "event: payment.prompt_accepted");
		await first.cancel();
		emitPaymentProgress(context, PaymentProgress.VERIFIED, intent, {
			outcome: "pending",
		});

		const second = bodyReader(
			await openStream(app, {
				authorization: `Bearer ${tunnelEventsToken(SECRET)}`,
				"last-event-id": requested.id,
			}),
		);
		const secondText = await readUntil(second, "event: payment.verified");
		await second.cancel();

		const greeting = firstText
			.split("\n\n")
			.find((block) => block.includes("event: tunnel.connected"));
		expect(greeting).not.toMatch(/^id: /m);
		expect(frameTypes(secondText)).toEqual([
			"payment.prompt_accepted",
			"payment.verified",
		]);
	});

	it.each([
		["before any event", false],
		["after earlier events", true],
	])(
		"replays the events a client never read from the id it opened with, %s",
		async (_when, earlier) => {
			const { app, context } = makeApp();
			const setup = bodyReader(await openStream(app));
			if (earlier) {
				emitPaymentProgress(context, PaymentProgress.VERIFIED, intent, {
					outcome: "pending",
				});
				await readUntil(setup, "event: payment.verified");
			}
			await setup.cancel();

			const first = bodyReader(await openStream(app));
			const opening = await readUntil(first, "\n\n");
			await first.cancel();
			const cursor = /^id: (.+)$/m.exec(opening)?.[1];
			expect(cursor).toBeDefined();
			emitPaymentProgress(context, PaymentProgress.PROMPT_REQUESTED, intent, {
				phone: maskPhoneNumber("254712343813"),
			});
			emitPaymentProgress(context, PaymentProgress.PROMPT_ACCEPTED, intent, {
				checkout_request_id: CHECKOUT_REQUEST_ID,
			});

			const second = bodyReader(
				await openStream(app, {
					authorization: `Bearer ${tunnelEventsToken(SECRET)}`,
					"last-event-id": cursor ?? "",
				}),
			);
			const text = await readUntil(second, "event: payment.prompt_accepted");
			await second.cancel();

			expect(frameTypes(text)).toEqual([
				"payment.prompt_requested",
				"payment.prompt_accepted",
			]);
		},
	);

	it("rejects a request without the instance secret", async () => {
		const { app, subscribers } = makeApp();

		expect((await openStream(app, {})).status).toBe(401);
		expect(
			(await openStream(app, { authorization: "Bearer wrong" })).status,
		).toBe(401);
		expect(subscribers()).toBe(0);
	});

	it("refuses the playground token and accepts the tunnel token", async () => {
		const { app, subscribers } = makeApp();
		const fresh = playgroundToken(SECRET, new Date());

		expect(
			(await openStream(app, { authorization: `Bearer ${fresh.token}` }))
				.status,
		).toBe(401);
		expect(subscribers()).toBe(0);

		const open = await openStream(app, {
			authorization: `Bearer ${tunnelEventsToken(SECRET)}`,
		});
		expect(open.status).toBe(200);
		await open.body?.cancel();
	});

	it("matches the bearer scheme in any case", async () => {
		const { app } = makeApp();

		for (const scheme of ["bearer", "BEARER", "BeArEr"]) {
			const response = await openStream(app, {
				authorization: `${scheme} ${tunnelEventsToken(SECRET)}`,
			});
			expect(response.status).toBe(200);
			await response.body?.cancel();
		}
	});

	it("is not found outside development", async () => {
		process.env.NODE_ENV = "production";
		const { app, subscribers } = makeApp();

		expect((await openStream(app)).status).toBe(404);
		expect(subscribers()).toBe(0);
	});

	it("keeps one runtime subscription however many streams open and close", async () => {
		const { app, subscribers } = makeApp();

		for (let round = 0; round < 3; round += 1) {
			const reader = bodyReader(await openStream(app));
			await reader.cancel();
		}

		expect(subscribers()).toBe(1);
	});
});
