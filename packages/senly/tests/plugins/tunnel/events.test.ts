import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { router } from "@/core/api";
import { buildEventData } from "@/core/api/utils/event-schema";
import { cloudflare } from "@/core/plugins/tunnel";
import type { SenlyPluginContext } from "@/core/plugins/types";
import type { SenlyRuntimeEvents } from "@/core/runtime/events";
import { createRuntimeEvents } from "@/core/runtime/events";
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

const makeApp = () => {
	const { runtimeEvents, subscribers } = countingRuntimeEvents();
	const plugin = cloudflare();
	// SAFETY: the plugin's endpoint factory ignores its context; the route reads the request context instead.
	const pluginCtx = { runtimeEvents } as unknown as SenlyPluginContext;
	// SAFETY: the events route reads only secret, runtimeEvents and the checkout lookup; the router needs options and baseURL.
	const context = {
		appName: "Acme",
		baseURL: BASE_URL,
		tunnelURL: "",
		version: "0.0.0-test",
		secret: SECRET,
		runtimeEvents,
		internalAdapter: {
			findCheckoutSessionByPaymentIntentId: async (id: string) =>
				id === PAYMENT_INTENT_ID ? { id: CHECKOUT_SESSION_ID } : null,
		},
		pluginNamespaces: { tunnel: plugin.endpoints?.(pluginCtx) ?? {} },
		options: {
			appName: "Acme",
			baseURL: "http://localhost:3000",
			basePath: "/api/billing",
			version: "2026-08-27",
			secret: SECRET,
		},
	} as unknown as PaymentContext;
	return { app: router(context), runtimeEvents, subscribers };
};

type App = { handler: (request: Request) => Promise<Response> };

const openStream = (
	app: App,
	headers: Record<string, string> = { authorization: `Bearer ${SECRET}` },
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
		const { app, runtimeEvents } = makeApp();
		const response = await openStream(app);
		const reader = bodyReader(response);

		runtimeEvents.emit({ type: "customer.created", data: {} });
		const callback = runtimeEvents.emit({
			type: "daraja.callback.received",
			data: buildEventData({
				domain: "daraja",
				action: "callback.received",
				request: {
					requestId: null,
					method: "POST",
					route: "/payment_intents/callback",
					statusCode: 200,
					durationMs: 12,
					userAgent: null,
				},
			}),
		});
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
		expect(parseFrame(text, "payment.callback_received")).toEqual({
			id: callback.id,
			at: new Date(callback.timestamp).toISOString(),
			latencyMs: 12,
		});
		expect(parseFrame(text, "payment.failed")).toEqual({
			id: failed.id,
			at: new Date(failed.timestamp).toISOString(),
			amount: 500,
			currency: "KES",
			reference: "ws_CO_1",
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

	it("rejects a request without the instance secret", async () => {
		const { app, subscribers } = makeApp();

		expect((await openStream(app, {})).status).toBe(401);
		expect(
			(await openStream(app, { authorization: "Bearer wrong" })).status,
		).toBe(401);
		expect(subscribers()).toBe(0);
	});

	it("is not found outside development", async () => {
		process.env.NODE_ENV = "production";
		const { app, subscribers } = makeApp();

		expect((await openStream(app)).status).toBe(404);
		expect(subscribers()).toBe(0);
	});

	it("unsubscribes when the client closes the stream", async () => {
		const { app, subscribers } = makeApp();
		const response = await openStream(app);
		const reader = bodyReader(response);

		expect(subscribers()).toBe(1);
		await reader.cancel();
		expect(subscribers()).toBe(0);
	});
});
