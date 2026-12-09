import { afterEach, describe, expect, it, vi } from "vitest";

import type { ConnectorClient } from "../src/lib/connector";
import { createDomainClient, DomainLaneError } from "../src/lib/domain-client";

const PAIRING = { token: "tok-abcdef0123456789", port: 4983 };

const CONNECTOR: ConnectorClient = {
	id: "4983:tok-abcd",
	baseUrl: "http://127.0.0.1:4983",
	target: "http://127.0.0.1:4983",
	handshake: () =>
		Promise.reject(new Error("the customer state call never handshakes")),
};

const CUSTOMER_ID = "cus_0199a0a0-0000-7000-8000-000000000044";
const STATE_URL = `http://127.0.0.1:4983/api/studio/domain/customers/${encodeURIComponent(CUSTOMER_ID)}/state`;

const STATE = {
	customerId: CUSTOMER_ID,
	version: 7,
	generatedAt: "2026-10-25T09:00:00.000Z",
	benefits: [
		{
			benefitId: "ben_0199a0a0-0000-7000-8000-000000000101",
			slug: "api-credits",
			name: "API credits",
			type: "CREDITS",
			meterSlug: "api-calls",
			units: 10000,
			available: 1250,
			credits: [],
			grants: [
				{
					id: "bgr_0199a0a0-0000-7000-8000-000000000201",
					grantedAt: "2026-10-01T00:00:00.000Z",
					source: {
						kind: "subscription",
						subscriptionId: "sub_0199a0a0-0000-7000-8000-000000000301",
						status: "ACTIVE",
						currentPeriodEnd: "2026-11-01T00:00:00.000Z",
						cancelAtPeriodEnd: false,
					},
				},
			],
		},
	],
};

type JsonValue =
	| string
	| number
	| boolean
	| null
	| undefined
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

afterEach(() => {
	vi.unstubAllGlobals();
});

describe("domain client customer state", () => {
	it("reads a customer's current benefits from the state route", async () => {
		const calls = stubFetch(answer(STATE));
		const client = createDomainClient(CONNECTOR, PAIRING);

		await expect(client.fetchCustomerState(CUSTOMER_ID)).resolves.toEqual(
			STATE,
		);
		expect(calls).toHaveLength(1);
		const [url, init] = calls[0] ?? ["", {}];
		expect(url).toBe(STATE_URL);
		expect(init.method).toBe("GET");
		expect(init.body).toBeUndefined();
	});

	it("refuses a state whose benefit breaks the shape", async () => {
		const [benefit] = STATE.benefits;
		stubFetch(
			answer({
				...STATE,
				benefits: [{ ...benefit, available: undefined }],
			}),
		);
		const client = createDomainClient(CONNECTOR, PAIRING);

		await expect(client.fetchCustomerState(CUSTOMER_ID)).rejects.toMatchObject({
			kind: "protocol",
		});
	});

	it("explains a missing customer as not found", async () => {
		stubFetch(
			answer(
				{ code: "unknown_customer", message: `No customer ${CUSTOMER_ID}.` },
				404,
			),
		);
		const client = createDomainClient(CONNECTOR, PAIRING);

		const error = await rejectedError(client.fetchCustomerState(CUSTOMER_ID));

		expect(error).toBeInstanceOf(DomainLaneError);
		expect(error).toMatchObject({ code: "unknown_customer", status: 404 });
	});
});
