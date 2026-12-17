import { afterEach, describe, expect, it, vi } from "vitest";

import { TEST_CLOCK_ADVANCING_REASON } from "../../src/lanes/domain/contract";
import type { ConnectorClient } from "../src/lib/connector";
import { createDomainClient, DomainLaneError } from "../src/lib/domain-client";
import { explainDomainError } from "../src/lib/domain-errors";
import {
	ADVANCE_TIME_BACKWARDS,
	advanceFailure,
	advanceTarget,
	parseAdvanceTo,
} from "../src/routes/test-clocks/advance";

const PAIRING = { token: "tok-abcdef0123456789", port: 4983 };

const CONNECTOR: ConnectorClient = {
	id: "4983:tok-abcd",
	baseUrl: "http://127.0.0.1:4983",
	target: "http://127.0.0.1:4983",
	handshake: () =>
		Promise.reject(new Error("the test clock calls never handshake")),
};

const CLOCK_ID = "clock_0199a0a0-0000-7000-8000-000000000070";
const BASE = "http://127.0.0.1:4983/api/studio/domain/test-clocks";

const CLOCK = {
	id: CLOCK_ID,
	name: "Renewals",
	frozenTime: "2026-01-01T00:00:00.000Z",
	status: "READY",
	advanceTarget: null,
	failure: null,
	createdAt: "2026-09-01T00:00:00.000Z",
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

describe("domain client test clocks", () => {
	it("lists clocks with their customer counts", async () => {
		const page = {
			data: [
				{ ...CLOCK, customerCount: 3, subscriptionCount: 2, nextEvent: null },
			],
			hasMore: false,
		};
		const calls = stubFetch(answer(page));
		const client = createDomainClient(CONNECTOR, PAIRING);

		await expect(client.listTestClocks({ limit: 100 })).resolves.toEqual(page);
		const [url] = onlyCall(calls);
		expect(url).toBe(`${BASE}?limit=100`);
	});

	it("reads a clock with its customers and timeline", async () => {
		const detail = {
			clock: CLOCK,
			customers: [],
			timeline: [],
			subscriptions: [],
			advances: [],
			upcoming: [],
		};
		const calls = stubFetch(answer(detail));
		const client = createDomainClient(CONNECTOR, PAIRING);

		await expect(client.getTestClock(CLOCK_ID)).resolves.toEqual(detail);
		const [url] = onlyCall(calls);
		expect(url).toBe(`${BASE}/${encodeURIComponent(CLOCK_ID)}`);
	});

	it("posts an advance to the clock's advance path", async () => {
		const advancing = {
			...CLOCK,
			status: "ADVANCING",
			advanceTarget: "2026-02-01T00:00:00.000Z",
		};
		const calls = stubFetch(answer(advancing));
		const client = createDomainClient(CONNECTOR, PAIRING);

		await expect(
			client.advanceTestClock(CLOCK_ID, { to: "2026-02-01T00:00:00.000Z" }),
		).resolves.toEqual(advancing);
		const [url, init] = onlyCall(calls);
		expect(url).toBe(`${BASE}/${encodeURIComponent(CLOCK_ID)}/advance`);
		expect(init.method).toBe("POST");
		expect(init.body).toBe(JSON.stringify({ to: "2026-02-01T00:00:00.000Z" }));
	});

	it("creates and deletes a clock", async () => {
		const created = stubFetch(answer(CLOCK, 201));
		const client = createDomainClient(CONNECTOR, PAIRING);
		await expect(
			client.createTestClock({
				name: "Renewals",
				frozenTime: "2026-01-01T00:00:00.000Z",
			}),
		).resolves.toEqual(CLOCK);
		expect(onlyCall(created)).toEqual([
			BASE,
			expect.objectContaining({ method: "POST" }),
		]);

		const deleted = stubFetch(answer({ id: CLOCK_ID, deleted: true }));
		await expect(client.deleteTestClock(CLOCK_ID)).resolves.toEqual({
			id: CLOCK_ID,
			deleted: true,
		});
		const [url, init] = onlyCall(deleted);
		expect(url).toBe(`${BASE}/${encodeURIComponent(CLOCK_ID)}`);
		expect(init.method).toBe("DELETE");
	});

	it("shows the api's own sentence for an advance already running", async () => {
		const message =
			"This test clock is already advancing. Wait for `test_clock.ready`, then advance again.";
		stubFetch(answer({ code: "test_clock_advancing", message }, 409));
		const client = createDomainClient(CONNECTOR, PAIRING);

		const error = await rejectedError(
			client.advanceTestClock(CLOCK_ID, { to: "2026-02-01T00:00:00.000Z" }),
		);

		expect(error).toBeInstanceOf(DomainLaneError);
		expect(error).toMatchObject({ code: "test_clock_advancing", status: 409 });
		expect(explainDomainError(error)).toEqual({
			title: TEST_CLOCK_ADVANCING_REASON,
			body: message,
		});
	});

	it("titles a delete refused by an advance with the same reason as its sentence", async () => {
		const message = `${TEST_CLOCK_ADVANCING_REASON}. Wait for the advance to finish, then delete the clock.`;
		stubFetch(answer({ code: "test_clock_advancing", message }, 409));
		const client = createDomainClient(CONNECTOR, PAIRING);

		const error = await rejectedError(client.deleteTestClock(CLOCK_ID));

		expect(explainDomainError(error)).toEqual({
			title: TEST_CLOCK_ADVANCING_REASON,
			body: message,
		});
	});
});

describe("advance targets", () => {
	it("adds a calendar month in the billing zone, clamped to the end of a shorter month", () => {
		expect(advanceTarget("2026-01-31T09:30:00.000Z", "month", "UTC")).toBe(
			"2026-02-28T09:30:00.000Z",
		);
		expect(
			advanceTarget("2026-01-30T21:30:00.000Z", "month", "Africa/Nairobi"),
		).toBe("2026-02-27T21:30:00.000Z");
		expect(
			advanceTarget("2026-03-01T12:00:00.000Z", "month", "America/New_York"),
		).toBe("2026-04-01T11:00:00.000Z");
		expect(
			advanceTarget("2026-01-15T00:00:00.000Z", "week", "Africa/Nairobi"),
		).toBe("2026-01-22T00:00:00.000Z");
	});

	it("refuses a time at or before the clock's", () => {
		expect(parseAdvanceTo("", "2026-01-01T00:00:00.000Z")).toEqual({
			ok: false,
			message: "Enter a date and time to advance to.",
		});
		const frozen = new Date(2026, 0, 1, 12, 0).toISOString();
		expect(parseAdvanceTo("2026-01-01T12:00", frozen)).toEqual({
			ok: false,
			message: ADVANCE_TIME_BACKWARDS,
		});
		expect(parseAdvanceTo("2026-01-02T12:00", frozen)).toEqual({
			ok: true,
			to: new Date(2026, 0, 2, 12, 0).toISOString(),
		});
	});
});

describe("advance failures", () => {
	const SUBSCRIPTION_ID = "sub_0199a0a0-0000-7000-8000-000000000074";
	const GENERIC = {
		code: "TEST_CLOCK_ADVANCE_FAILED",
		message:
			"The test clock stopped at an event that failed. See the cause, fix it, and advance again to resume.",
	};

	it("leads with the cause and links the record the failing event ran on", () => {
		expect(
			advanceFailure({
				...GENERIC,
				context: {
					test_clock_id: CLOCK_ID,
					failed_at: 1_769_904_000,
					event: { type: "renewal", id: SUBSCRIPTION_ID },
					cause: {
						code: "PAYMENT_PROVIDER_UNAVAILABLE",
						message: "Daraja did not answer the STK push.",
					},
				},
			}),
		).toEqual({
			code: "PAYMENT_PROVIDER_UNAVAILABLE",
			message: "Daraja did not answer the STK push.",
			event: {
				type: "renewal",
				label: "Subscription renewal",
				record: "Subscription",
				id: SUBSCRIPTION_ID,
				route: {
					to: "/subscriptions/$id",
					id: SUBSCRIPTION_ID,
					objectType: "subscription",
				},
			},
			failedAt: "2026-02-01T00:00:00.000Z",
		});
	});

	it("names an unknown event type without linking it, and falls back to the failure's own words", () => {
		expect(
			advanceFailure({
				...GENERIC,
				context: { event: { type: "constructor", id: SUBSCRIPTION_ID } },
			}),
		).toEqual({
			...GENERIC,
			event: {
				type: "constructor",
				label: null,
				record: "Record",
				id: SUBSCRIPTION_ID,
				route: null,
			},
			failedAt: null,
		});
		expect(advanceFailure({ ...GENERIC, context: {} })).toEqual({
			...GENERIC,
			event: null,
			failedAt: null,
		});
	});
});
