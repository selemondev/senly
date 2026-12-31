import { afterEach, describe, expect, it, vi } from "vitest";

import type { ConnectorClient } from "../src/lib/connector";
import { createDomainClient, DomainLaneError } from "../src/lib/domain-client";

const PAIRING = { token: "tok-abcdef0123456789", port: 4983 };

const CONNECTOR: ConnectorClient = {
	id: "4983:tok-abcd",
	baseUrl: "http://127.0.0.1:4983",
	target: "http://127.0.0.1:4983",
	handshake: () => Promise.reject(new Error("the reads never handshake")),
};

const INTENT_ID = "pi_40010000-000d-4000-8000-0000000f424d";

const INTENT = {
	id: INTENT_ID,
	status: "SUCCEEDED",
	provider: "DARAJA",
	amount: 2500,
	currency: "KES",
	customerId: "cus_40010000-000d-4000-8000-0000000f424d",
	customerName: "Ruth Achieng",
	phoneNumber: "+254715343819",
	receiptNumber: null,
	failureCode: null,
	failureMessage: null,
	providerCode: null,
	checkoutRequestId: "ws_CO_2600811",
	callback: "received",
	invoiceId: null,
	subscriptionId: null,
	description: "third seeded intent",
	needsReconciliation: false,
	createdAt: "2026-09-01T09:00:00.000Z",
};

const DELIVERY_ID = "whd_40010000-000d-4000-8000-0000000f424d";

const DELIVERY = {
	id: DELIVERY_ID,
	endpointId: "we_40010000-000d-4000-8000-0000000f424d",
	eventId: "evt_40010000-000d-4000-8000-0000000f424d",
	eventType: "payment_intent.succeeded",
	url: "https://hooks.example.test/senly",
	status: "PENDING",
	attempts: 2,
	statusCode: 502,
	responseTimeMs: 812,
	deliveredAt: null,
	nextRetryAt: "2026-09-14T10:00:00.000Z",
	trigger: "RETRY",
	createdAt: "2026-09-14T09:00:00.000Z",
};

type JsonValue =
	| string
	| number
	| boolean
	| null
	| readonly JsonValue[]
	| { readonly [key: string]: JsonValue };

const answer = (body: JsonValue, status = 200): Response =>
	new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/json" },
	});

const rejectedError = async <T>(promise: Promise<T>): Promise<Error> => {
	try {
		await promise;
	} catch (cause) {
		if (cause instanceof Error) return cause;
		throw new Error(`expected rejection with Error, got ${String(cause)}`);
	}
	throw new Error("expected promise to reject");
};

const stubFetch = (response: Response) => {
	const calls: [string, RequestInit][] = [];
	vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
		calls.push([url, init]);
		return Promise.resolve(response.clone());
	});
	return calls;
};

const onlyCall = (calls: [string, RequestInit][]): [string, RequestInit] => {
	expect(calls).toHaveLength(1);
	const [call] = calls;
	if (call === undefined)
		throw new Error("the domain client never called fetch");
	return call;
};

afterEach(() => {
	vi.unstubAllGlobals();
});

describe("domain client phase 3 reads", () => {
	it("routes balance reads and refreshes to the selected registration", async () => {
		const client = createDomainClient(CONNECTOR, PAIRING);
		const url =
			"http://127.0.0.1:4983/api/studio/domain/payouts/balance?app=north";
		const reads = stubFetch(
			answer({ app: "north", accounts: [], readAt: null, completedAt: null }),
		);
		await client.getAccountBalance(undefined, "north");
		expect(onlyCall(reads)[0]).toBe(url);
		const requests = stubFetch(
			answer({ requestedAt: "2026-09-01T09:00:00.000Z" }, 202),
		);
		await client.requestAccountBalance(undefined, "north");
		expect(onlyCall(requests)[0]).toBe(url);
	});

	it("parses a payment intent list through the lane contract", async () => {
		const calls = stubFetch(answer({ data: [INTENT], hasMore: false }));
		const client = createDomainClient(CONNECTOR, PAIRING);

		await expect(client.listPaymentIntents({ limit: 25 })).resolves.toEqual({
			data: [INTENT],
			hasMore: false,
		});

		const [url] = onlyCall(calls);
		expect(url).toBe(
			"http://127.0.0.1:4983/api/studio/domain/payment-intents?limit=25",
		);
	});

	it("turns a 404 body into the lane's unknown_payment_intent code", async () => {
		stubFetch(
			answer(
				{ code: "unknown_payment_intent", message: "no such payment intent." },
				404,
			),
		);
		const client = createDomainClient(CONNECTOR, PAIRING);

		const error = await rejectedError(client.getPaymentIntent(INTENT_ID));

		expect(error).toBeInstanceOf(DomainLaneError);
		expect(error).toMatchObject({
			code: "unknown_payment_intent",
			status: 404,
		});
	});
});

describe("domain client delivery retry", () => {
	it("posts to the delivery's retry path with an empty body", async () => {
		const calls = stubFetch(answer(DELIVERY));
		const client = createDomainClient(CONNECTOR, PAIRING);

		await expect(client.retryWebhookDelivery(DELIVERY_ID)).resolves.toEqual(
			DELIVERY,
		);

		const [url, init] = onlyCall(calls);
		expect(init.method).toBe("POST");
		expect(url).toBe(
			`http://127.0.0.1:4983/api/studio/domain/webhook-deliveries/${encodeURIComponent(
				DELIVERY_ID,
			)}/retry`,
		);
		expect(init.body).toBeUndefined();
		expect(init.headers).toEqual({ "x-studio-token": PAIRING.token });
	});

	it("keeps a read-only refusal a lane error, not a connector error", async () => {
		stubFetch(
			answer(
				{ code: "read_only", message: "this connector is read-only." },
				403,
			),
		);
		const client = createDomainClient(CONNECTOR, PAIRING);

		const error = await rejectedError(client.retryWebhookDelivery(DELIVERY_ID));

		expect(error).toBeInstanceOf(DomainLaneError);
		expect(error).toMatchObject({ code: "read_only", status: 403 });
	});
});
