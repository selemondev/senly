import { afterEach, describe, expect, it, vi } from "vitest";

import type { CheckoutSessionCreateInput } from "../../src/lanes/domain/contract";
import type { ConnectorClient } from "../src/lib/connector";
import { ConnectorError } from "../src/lib/connector";
import { createDomainClient, DomainLaneError } from "../src/lib/domain-client";
import { isStaleCheckoutSessionWrite } from "../src/lib/domain-errors";
import { expiresText } from "../src/routes/checkout-sessions/list";

const PAIRING = { token: "tok-abcdef0123456789", port: 4983 };

const CONNECTOR: ConnectorClient = {
	id: "4983:tok-abcd",
	baseUrl: "http://127.0.0.1:4983",
	target: "http://127.0.0.1:4983",
	handshake: () => Promise.reject(new Error("the client never handshakes")),
};

const BASE = "http://127.0.0.1:4983/api/studio/domain";
const ID = "cs_40090000-0000-4000-8000-000000000001";
const CUSTOMER = "cus_40010000-0000-4000-8000-000000000004";
const PRICE = "price_40030000-0005-4000-8000-0000002dc6c5";

const SESSION = {
	id: ID,
	customerId: CUSTOMER,
	customerName: "Amina Otieno",
	customerEmail: "amina@example.com",
	mode: "PAYMENT",
	status: "OPEN",
	pastExpiry: false,
	amount: 300_000,
	currency: "KES",
	itemCount: 1,
	linkUrl: null,
	paymentIntentId: null,
	subscriptionId: null,
	expiresAt: "2026-09-29T00:00:00.000Z",
	completedAt: null,
	createdAt: "2026-09-28T00:00:00.000Z",
};

const answer = (body: unknown, status = 200): Response =>
	new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/json" },
	});

/** Stands in for the network and keeps every request the call made. */
const stubFetch = (response: Response) => {
	const calls: [string, RequestInit][] = [];
	vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
		calls.push([url, init]);
		return Promise.resolve(response.clone());
	});
	return calls;
};

/**
 * The one request the call made. Absent means the client never reached fetch,
 * which would otherwise read as a passing assertion against `undefined`.
 */
const onlyCall = (calls: [string, RequestInit][]): [string, RequestInit] => {
	expect(calls).toHaveLength(1);
	const [call] = calls;
	if (call === undefined) throw new Error("the client never called fetch");
	return call;
};

afterEach(() => {
	vi.unstubAllGlobals();
});

describe("domain client checkout sessions", () => {
	it("lists through the checkout sessions route with every filter encoded", async () => {
		const calls = stubFetch(answer({ data: [SESSION], hasMore: true }));
		const client = createDomainClient(CONNECTOR, PAIRING);

		await expect(
			client.listCheckoutSessions({
				limit: 50,
				status: "OPEN",
				customer: CUSTOMER,
			}),
		).resolves.toMatchObject({ data: [{ id: ID }], hasMore: true });

		const sent = new URL(onlyCall(calls)[0]);
		expect(sent.pathname).toBe("/api/studio/domain/checkout-sessions");
		expect(Object.fromEntries(sent.searchParams)).toEqual({
			limit: "50",
			status: "OPEN",
			customer: CUSTOMER,
		});
	});

	it("posts a create with its idempotency key in the body", async () => {
		const input: CheckoutSessionCreateInput = {
			customerId: CUSTOMER,
			lineItems: [{ priceId: PRICE, quantity: 2 }],
			successPath: "/checkout/success",
			cancelPath: "/checkout/cancel",
			linkBaseUrl: "https://shop.example.com",
			idempotencyKey: "key-1",
		};
		const calls = stubFetch(answer(SESSION, 201));
		const client = createDomainClient(CONNECTOR, PAIRING);

		await expect(client.createCheckoutSession(input)).resolves.toMatchObject({
			id: ID,
		});

		const [url, init] = onlyCall(calls);
		expect([url, init.method, JSON.parse(String(init.body))]).toEqual([
			`${BASE}/checkout-sessions`,
			"POST",
			input,
		]);
	});

	it("posts an expire with an empty body to the session's own path", async () => {
		const calls = stubFetch(answer({ ...SESSION, status: "EXPIRED" }));
		const client = createDomainClient(CONNECTOR, PAIRING);

		await expect(client.expireCheckoutSession(ID)).resolves.toMatchObject({
			status: "EXPIRED",
		});

		const [url, init] = onlyCall(calls);
		expect([url, init.method, JSON.parse(String(init.body))]).toEqual([
			`${BASE}/checkout-sessions/${ID}/expire`,
			"POST",
			{},
		]);
	});
});

describe("isStaleCheckoutSessionWrite", () => {
	it("reloads for a write the session's new status refused", () => {
		expect(
			isStaleCheckoutSessionWrite(
				new DomainLaneError("checkout_session_not_open", "x", 409),
			),
		).toBe(true);
	});

	it("leaves every other failure to the toast alone", () => {
		// A create still running leaves nothing to reload: the reader submits
		// the same form again and the replay answers that session.
		for (const code of [
			"checkout_create_in_progress",
			"invalid_input",
			"unknown_checkout_session",
		] as const) {
			expect(
				isStaleCheckoutSessionWrite(new DomainLaneError(code, "x", 400)),
			).toBe(false);
		}
		expect(
			isStaleCheckoutSessionWrite(new ConnectorError("unreachable", "x")),
		).toBe(false);
	});
});

describe("expiresText", () => {
	const now = new Date(2026, 6, 1, 12);
	const inDays = (days: number) =>
		new Date(2026, 6, 1 + days, 12).toISOString();
	it("counts down an open session and dates an expired one", () => {
		expect(
			expiresText(
				{ status: "OPEN", pastExpiry: false, expiresAt: inDays(3) },
				now,
			),
		).toBe("in 3 days");
		expect(
			expiresText(
				{ status: "OPEN", pastExpiry: true, expiresAt: inDays(-2) },
				now,
			),
		).toBe("Expired 2 days ago");
		expect(
			expiresText(
				{ status: "EXPIRED", pastExpiry: false, expiresAt: inDays(-2) },
				now,
			),
		).toBe("Expired 2 days ago");
	});
	it("reads a bare Expired when the session expired before its expiry date", () => {
		expect(
			expiresText(
				{ status: "EXPIRED", pastExpiry: false, expiresAt: inDays(1) },
				now,
			),
		).toBe("Expired");
		expect(
			expiresText(
				{ status: "OPEN", pastExpiry: true, expiresAt: inDays(1) },
				now,
			),
		).toBe("Expired");
	});
	it("has no expiry to show once completed", () => {
		expect(
			expiresText(
				{ status: "COMPLETE", pastExpiry: false, expiresAt: inDays(-2) },
				now,
			),
		).toBeNull();
	});
});
