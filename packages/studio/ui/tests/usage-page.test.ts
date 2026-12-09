import { afterEach, describe, expect, it, vi } from "vitest";

import type { ConnectorClient } from "../src/lib/connector";
import { createDomainClient } from "../src/lib/domain-client";

const PAIRING = { token: "tok-abcdef0123456789", port: 4983 };

const CONNECTOR: ConnectorClient = {
	id: "4983:tok-abcd",
	baseUrl: "http://127.0.0.1:4983",
	target: "http://127.0.0.1:4983",
	handshake: () => Promise.reject(new Error("the client never handshakes")),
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
	if (call === undefined) throw new Error("the client never called fetch");
	return call;
};

afterEach(() => {
	vi.unstubAllGlobals();
});

const METER = "mtr_400d0000-0000-4000-8000-000000c65d40";
const CUSTOMER = "cus_40010000-0000-4000-8000-000000000004";
const EVENT = {
	id: "uev_40130000-0000-4000-8000-000000000001",
	customerId: CUSTOMER,
	customerName: "Amina Otieno",
	externalCustomerId: "usr_amina",
	eventName: "api.call",
	properties: { quantity: 3 },
	timestamp: "2026-09-12T08:00:00.000Z",
	createdAt: "2026-09-12T08:00:01.000Z",
	idempotencyKey: "idem_amina_1",
	status: "accepted",
	meters: [{ id: METER, name: "API calls", active: true }],
};
const USAGE = {
	meterId: METER,
	customerId: CUSTOMER,
	periodStart: "2026-09-01T00:00:00.000Z",
	periodEnd: "2026-10-01T00:00:00.000Z",
	measured: 12,
	credited: 2,
	billable: 10,
};

describe("domain client usage", () => {
	it("reads usage for one customer over the period the panel chose", async () => {
		const calls = stubFetch(answer(USAGE));
		const client = createDomainClient(CONNECTOR, PAIRING);

		await expect(
			client.getMeterUsage(METER, {
				customer: CUSTOMER,
				start: USAGE.periodStart,
				end: USAGE.periodEnd,
			}),
		).resolves.toEqual(USAGE);

		const sent = new URL(onlyCall(calls)[0]);
		expect(sent.pathname).toBe(`/api/studio/domain/meters/${METER}/usage`);
		expect(Object.fromEntries(sent.searchParams)).toEqual({
			customer: CUSTOMER,
			start: USAGE.periodStart,
			end: USAGE.periodEnd,
		});
	});

	it("lists usage events with every filter in the lane's names", async () => {
		const calls = stubFetch(answer({ data: [EVENT], hasMore: false }));
		const client = createDomainClient(CONNECTOR, PAIRING);

		await expect(
			client.listUsageEvents({
				limit: 50,
				customer: CUSTOMER,
				eventName: "api.call",
				from: "2026-09-01T00:00:00.000Z",
				to: "2026-09-30T23:59:59.999Z",
			}),
		).resolves.toMatchObject({ data: [{ id: EVENT.id }], hasMore: false });

		const sent = new URL(onlyCall(calls)[0]);
		expect(sent.pathname).toBe("/api/studio/domain/usage-events");
		expect(Object.fromEntries(sent.searchParams)).toEqual({
			limit: "50",
			customer: CUSTOMER,
			event_name: "api.call",
			from: "2026-09-01T00:00:00.000Z",
			to: "2026-09-30T23:59:59.999Z",
		});
	});
});
