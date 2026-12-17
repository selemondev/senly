import { afterEach, describe, expect, it, vi } from "vitest";

import type { ConnectorClient } from "../src/lib/connector";
import { createDomainClient, DomainLaneError } from "../src/lib/domain-client";
import { isStalePaymentMethodWrite } from "../src/lib/domain-errors";

const PAIRING = { token: "tok-abcdef0123456789", port: 4983 };

const CONNECTOR: ConnectorClient = {
	id: "4983:tok-abcd",
	baseUrl: "http://127.0.0.1:4983",
	target: "http://127.0.0.1:4983",
	handshake: () =>
		Promise.reject(new Error("the payment method calls never handshake")),
};

const METHOD_ID = "pm_0199a0a0-0000-7000-8000-000000000081";
const OTHER_ID = "pm_0199a0a0-0000-7000-8000-000000000082";
const CUSTOMER_ID = "cus_0199a0a0-0000-7000-8000-000000000044";
const ROOT = "http://127.0.0.1:4983/api/studio/domain";
const BASE = `${ROOT}/payment-methods`;
const METHOD_URL = `${BASE}/${encodeURIComponent(METHOD_ID)}`;

const SUMMARY = {
	id: METHOD_ID,
	state: "default",
	provider: "DARAJA",
	payerType: "phone",
	network: "mpesa",
	phoneNumber: "+254712345678",
	customerId: CUSTOMER_ID,
	customerName: "Jane Wanjiru",
	lastUsedAt: "2026-09-02T08:00:00.000Z",
	createdAt: "2026-09-01T09:30:00.000Z",
};

const DETAIL = {
	paymentMethod: {
		...SUMMARY,
		metadata: { source: "checkout" },
		deletedAt: null,
		updatedAt: "2026-09-02T08:00:00.000Z",
	},
	subscriptions: [
		{
			id: "sub_0199a0a0-0000-7000-8000-000000000091",
			status: "ACTIVE",
			productName: "Pro",
			currentPeriodEnd: "2026-10-01T00:00:00.000Z",
		},
	],
	invoices: [
		{
			id: "in_0199a0a0-0000-7000-8000-000000000042",
			number: "INV-0042",
			status: "OPEN",
			amountDue: 150_000,
			currency: "KES",
			dueDate: null,
		},
	],
	events: [
		{
			id: "evt_0199a0a0-0000-7000-8000-000000000099",
			type: "payment_method.attached",
			objectType: "payment_method",
			objectId: METHOD_ID,
			deliveryCount: 1,
			lastDeliveryStatus: "SUCCEEDED",
			successfulDeliveries: 1,
			failedDeliveries: 0,
			createdAt: "2026-09-01T09:30:01.000Z",
		},
	],
};

const DETACHED = {
	...DETAIL,
	paymentMethod: {
		...DETAIL.paymentMethod,
		state: "detached",
		customerId: null,
		customerName: null,
	},
	subscriptions: [],
	invoices: [],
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

const headersOf = (init: RequestInit): Record<string, string> =>
	Object.fromEntries(new Headers(init.headers).entries());

afterEach(() => {
	vi.unstubAllGlobals();
});

describe("domain client payment methods", () => {
	it("lists payment methods with no query string when the query is empty", async () => {
		const page = { data: [SUMMARY], hasMore: false };
		const calls = stubFetch(answer(page));
		const client = createDomainClient(CONNECTOR, PAIRING);

		await expect(client.listPaymentMethods({})).resolves.toEqual(page);
		const [url, init] = onlyCall(calls);
		expect(url).toBe(BASE);
		expect(init.method).toBe("GET");
		expect(headersOf(init)["x-studio-token"]).toBe(PAIRING.token);
	});

	it("encodes the customer, state, search and a forward cursor", async () => {
		const calls = stubFetch(answer({ data: [], hasMore: false }));
		const client = createDomainClient(CONNECTOR, PAIRING);

		await client.listPaymentMethods({
			limit: 25,
			startingAfter: METHOD_ID,
			customer: CUSTOMER_ID,
			state: "detached",
			search: "+2547 12",
		});
		const [url] = onlyCall(calls);
		const parsed = new URL(url);
		expect(`${parsed.origin}${parsed.pathname}`).toBe(BASE);
		expect(parsed.searchParams.get("limit")).toBe("25");
		expect(parsed.searchParams.get("starting_after")).toBe(METHOD_ID);
		expect(parsed.searchParams.has("ending_before")).toBe(false);
		expect(parsed.searchParams.get("customer")).toBe(CUSTOMER_ID);
		expect(parsed.searchParams.get("state")).toBe("detached");
		expect(parsed.searchParams.get("search")).toBe("+2547 12");
	});

	it("encodes a backward cursor and drops a blank search", async () => {
		const calls = stubFetch(answer({ data: [], hasMore: true }));
		const client = createDomainClient(CONNECTOR, PAIRING);

		await client.listPaymentMethods({
			endingBefore: OTHER_ID,
			state: "deleted",
			search: "   ",
		});
		const [url] = onlyCall(calls);
		const parsed = new URL(url);
		expect(parsed.searchParams.get("ending_before")).toBe(OTHER_ID);
		expect(parsed.searchParams.has("starting_after")).toBe(false);
		expect(parsed.searchParams.get("state")).toBe("deleted");
		expect(parsed.searchParams.has("search")).toBe(false);
	});

	it("refuses a list whose rows break the payment method shape", async () => {
		stubFetch(
			answer({ data: [{ ...SUMMARY, state: "expired" }], hasMore: false }),
		);
		const client = createDomainClient(CONNECTOR, PAIRING);

		await expect(client.listPaymentMethods({})).rejects.toMatchObject({
			kind: "protocol",
		});
	});

	it("reads a payment method with the subscriptions, invoices and events that use it", async () => {
		const calls = stubFetch(answer(DETAIL));
		const client = createDomainClient(CONNECTOR, PAIRING);

		await expect(client.getPaymentMethod(METHOD_ID)).resolves.toEqual(DETAIL);
		const [url, init] = onlyCall(calls);
		expect(url).toBe(METHOD_URL);
		expect(init.method).toBe("GET");
		expect(init.body).toBeUndefined();
	});

	it("creates a payment method with a POST of the form's body", async () => {
		const calls = stubFetch(answer(DETAIL, 201));
		const client = createDomainClient(CONNECTOR, PAIRING);
		const input = {
			customer_id: CUSTOMER_ID,
			phone_number: "+254712345678",
			metadata: { source: "studio" },
		};

		await expect(client.createPaymentMethod(input)).resolves.toEqual(DETAIL);
		const [url, init] = onlyCall(calls);
		expect(url).toBe(BASE);
		expect(init.method).toBe("POST");
		expect(headersOf(init)["content-type"]).toBe("application/json");
		expect(JSON.parse(String(init.body))).toEqual(input);
	});

	it("updates a payment method's metadata with a PUT", async () => {
		const calls = stubFetch(answer(DETAIL));
		const client = createDomainClient(CONNECTOR, PAIRING);
		const patch = { metadata: { label: "Work phone" } };

		await expect(client.updatePaymentMethod(METHOD_ID, patch)).resolves.toEqual(
			DETAIL,
		);
		const [url, init] = onlyCall(calls);
		expect(url).toBe(METHOD_URL);
		expect(init.method).toBe("PUT");
		expect(JSON.parse(String(init.body))).toEqual(patch);
	});

	it("attaches a payment method to a customer with a POST to its attach path", async () => {
		const calls = stubFetch(answer(DETAIL));
		const client = createDomainClient(CONNECTOR, PAIRING);

		await client.attachPaymentMethod(METHOD_ID, { customer_id: CUSTOMER_ID });
		const [url, init] = onlyCall(calls);
		expect(url).toBe(`${METHOD_URL}/attach`);
		expect(init.method).toBe("POST");
		expect(JSON.parse(String(init.body))).toEqual({
			customer_id: CUSTOMER_ID,
		});
	});

	it("detaches a payment method with a bodiless POST to its detach path", async () => {
		const calls = stubFetch(answer(DETACHED));
		const client = createDomainClient(CONNECTOR, PAIRING);

		await expect(client.detachPaymentMethod(METHOD_ID)).resolves.toEqual(
			DETACHED,
		);
		const [url, init] = onlyCall(calls);
		expect(url).toBe(`${METHOD_URL}/detach`);
		expect(init.method).toBe("POST");
		expect(init.body).toBeUndefined();
		expect(headersOf(init)["content-type"]).toBeUndefined();
	});

	it("deletes a payment method with a bodiless DELETE", async () => {
		const deleted = { id: METHOD_ID, deleted: true };
		const calls = stubFetch(answer(deleted));
		const client = createDomainClient(CONNECTOR, PAIRING);

		await expect(client.deletePaymentMethod(METHOD_ID)).resolves.toEqual(
			deleted,
		);
		const [url, init] = onlyCall(calls);
		expect(url).toBe(METHOD_URL);
		expect(init.method).toBe("DELETE");
		expect(init.body).toBeUndefined();
	});

	it("makes a method the default with a bodiless POST to its default path", async () => {
		const calls = stubFetch(answer(DETAIL));
		const client = createDomainClient(CONNECTOR, PAIRING);

		await expect(client.makeDefaultPaymentMethod(METHOD_ID)).resolves.toEqual(
			DETAIL,
		);
		const [url, init] = onlyCall(calls);
		expect(url).toBe(`${METHOD_URL}/default`);
		expect(init.method).toBe("POST");
		expect(init.body).toBeUndefined();
		expect(headersOf(init)["content-type"]).toBeUndefined();
	});

	it("treats a refused default on a detached method as a stale write", async () => {
		stubFetch(
			answer(
				{
					code: "invalid_input",
					message:
						"Attach this payment method to a customer before making it the default.",
				},
				400,
			),
		);
		const client = createDomainClient(CONNECTOR, PAIRING);

		const error = await rejectedError(
			client.makeDefaultPaymentMethod(METHOD_ID),
		);

		expect(error).toBeInstanceOf(DomainLaneError);
		expect(isStalePaymentMethodWrite(error)).toBe(true);
	});

	it("explains a missing payment method as not found", async () => {
		stubFetch(
			answer(
				{
					code: "unknown_payment_method",
					message: `No payment method ${METHOD_ID}.`,
				},
				404,
			),
		);
		const client = createDomainClient(CONNECTOR, PAIRING);

		const error = await rejectedError(client.getPaymentMethod(METHOD_ID));

		expect(error).toBeInstanceOf(DomainLaneError);
		expect(error).toMatchObject({
			code: "unknown_payment_method",
			status: 404,
		});
	});
});
