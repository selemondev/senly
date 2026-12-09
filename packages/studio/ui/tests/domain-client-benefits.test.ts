import { afterEach, describe, expect, it, vi } from "vitest";

import type { ConnectorClient } from "../src/lib/connector";
import { createDomainClient, DomainLaneError } from "../src/lib/domain-client";
import { isStaleBenefitWrite } from "../src/lib/domain-errors";

const PAIRING = { token: "tok-abcdef0123456789", port: 4983 };

const CONNECTOR: ConnectorClient = {
	id: "4983:tok-abcd",
	baseUrl: "http://127.0.0.1:4983",
	target: "http://127.0.0.1:4983",
	handshake: () =>
		Promise.reject(new Error("the benefit calls never handshake")),
};

const BENEFIT_ID = "ben_0199a0a0-0000-7000-8000-000000000101";
const OTHER_BENEFIT_ID = "ben_0199a0a0-0000-7000-8000-000000000102";
const GRANT_ID = "bgr_0199a0a0-0000-7000-8000-000000000201";
const OTHER_GRANT_ID = "bgr_0199a0a0-0000-7000-8000-000000000202";
const CUSTOMER_ID = "cus_0199a0a0-0000-7000-8000-000000000044";
const PRODUCT_ID = "prod_0199a0a0-0000-7000-8000-000000000011";
const ROOT = "http://127.0.0.1:4983/api/studio/domain";
const BENEFITS = `${ROOT}/benefits`;
const GRANTS = `${ROOT}/benefit-grants`;
const BENEFIT_URL = `${BENEFITS}/${encodeURIComponent(BENEFIT_ID)}`;
const GRANT_URL = `${GRANTS}/${encodeURIComponent(GRANT_ID)}`;

const SUMMARY = {
	id: BENEFIT_ID,
	name: "Pro credits",
	slug: "pro-credits",
	type: "CREDITS",
	state: "active",
	description: "Monthly API credits",
	productCount: 1,
	grantedCount: 2,
	revokedCount: 1,
	configuration: null,
	createdAt: "2026-09-01T09:30:00.000Z",
};

const GRANT = {
	id: GRANT_ID,
	status: "GRANTED",
	benefitId: BENEFIT_ID,
	benefitName: "Pro credits",
	benefitType: "CREDITS",
	customerId: CUSTOMER_ID,
	customerName: "Jane Wanjiru",
	subscriptionId: "sub_0199a0a0-0000-7000-8000-000000000091",
	paymentIntentId: null,
	fulfillmentStatus: null,
	grantedAt: "2026-09-02T08:00:00.000Z",
	revokedAt: null,
	error: null,
	createdAt: "2026-09-02T08:00:00.000Z",
};

const EVENT = {
	id: "evt_0199a0a0-0000-7000-8000-000000000099",
	type: "benefit.created",
	objectType: "benefit",
	objectId: BENEFIT_ID,
	deliveryCount: 1,
	lastDeliveryStatus: "SUCCEEDED",
	successfulDeliveries: 1,
	failedDeliveries: 0,
	createdAt: "2026-09-01T09:30:01.000Z",
};

const DETAIL = {
	benefit: {
		...SUMMARY,
		properties: { meter_slug: "api-calls", units: 1000 },
		metadata: { tier: "pro" },
		updatedAt: "2026-09-02T08:00:00.000Z",
		deletedAt: null,
	},
	products: [{ id: PRODUCT_ID, name: "Pro", active: true }],
	grantCounts: { PENDING: 0, GRANTED: 2, FAILED: 0, REVOKED: 1 },
	grants: [GRANT],
	files: [],
	events: [EVENT],
};

const GRANT_DETAIL = {
	grant: {
		...GRANT,
		benefitType: "DISCORD",
		fulfillmentStatus: "FAILED",
		error: null,
		properties: { guild_id: "1234567890" },
		updatedAt: "2026-09-02T08:05:00.000Z",
	},
	fulfillments: [
		{
			id: "bful_0199a0a0-0000-7000-8000-000000000301",
			provider: "discord",
			status: "FAILED",
			attempts: 3,
			lastError: "Missing access",
			externalRef: null,
			deliveredAt: null,
			createdAt: "2026-09-02T08:00:00.000Z",
			updatedAt: "2026-09-02T08:05:00.000Z",
		},
	],
	licenseKeys: [
		{
			id: "blk_0199a0a0-0000-7000-8000-000000000401",
			displayKey: "PRO-****-7F3A",
			status: "GRANTED",
			expiresAt: null,
			createdAt: "2026-09-02T08:00:00.000Z",
		},
	],
	chain: { product: null, subscription: null, paymentIntent: null },
	events: [
		{
			...EVENT,
			type: "benefit_grant.created",
			objectType: "benefit_grant",
			objectId: GRANT_ID,
		},
	],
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

describe("domain client benefits", () => {
	it("lists benefits with no query string when the query is empty", async () => {
		const page = { data: [SUMMARY], hasMore: false };
		const calls = stubFetch(answer(page));
		const client = createDomainClient(CONNECTOR, PAIRING);

		await expect(client.listBenefits({})).resolves.toEqual(page);
		const [url, init] = onlyCall(calls);
		expect(url).toBe(BENEFITS);
		expect(init.method).toBe("GET");
		expect(headersOf(init)["x-studio-token"]).toBe(PAIRING.token);
	});

	it("encodes the type, state, search and a forward cursor", async () => {
		const calls = stubFetch(answer({ data: [], hasMore: false }));
		const client = createDomainClient(CONNECTOR, PAIRING);

		await client.listBenefits({
			limit: 25,
			startingAfter: BENEFIT_ID,
			type: "LICENSE_KEYS",
			state: "deleted",
			search: "pro credits",
		});
		const [url] = onlyCall(calls);
		const parsed = new URL(url);
		expect(`${parsed.origin}${parsed.pathname}`).toBe(BENEFITS);
		expect(parsed.searchParams.get("limit")).toBe("25");
		expect(parsed.searchParams.get("starting_after")).toBe(BENEFIT_ID);
		expect(parsed.searchParams.has("ending_before")).toBe(false);
		expect(parsed.searchParams.get("type")).toBe("LICENSE_KEYS");
		expect(parsed.searchParams.get("state")).toBe("deleted");
		expect(parsed.searchParams.get("search")).toBe("pro credits");
	});

	it("encodes a backward cursor and drops a blank search", async () => {
		const calls = stubFetch(answer({ data: [], hasMore: true }));
		const client = createDomainClient(CONNECTOR, PAIRING);

		await client.listBenefits({ endingBefore: OTHER_BENEFIT_ID, search: "  " });
		const [url] = onlyCall(calls);
		const parsed = new URL(url);
		expect(parsed.searchParams.get("ending_before")).toBe(OTHER_BENEFIT_ID);
		expect(parsed.searchParams.has("starting_after")).toBe(false);
		expect(parsed.searchParams.has("search")).toBe(false);
	});

	it("refuses a list whose rows break the benefit shape", async () => {
		stubFetch(
			answer({ data: [{ ...SUMMARY, type: "COUPON" }], hasMore: false }),
		);
		const client = createDomainClient(CONNECTOR, PAIRING);

		await expect(client.listBenefits({})).rejects.toMatchObject({
			kind: "protocol",
		});
	});

	it("reads a benefit with its products, grants, files and events", async () => {
		const calls = stubFetch(answer(DETAIL));
		const client = createDomainClient(CONNECTOR, PAIRING);

		await expect(client.getBenefit(BENEFIT_ID)).resolves.toEqual(DETAIL);
		const [url, init] = onlyCall(calls);
		expect(url).toBe(BENEFIT_URL);
		expect(init.method).toBe("GET");
		expect(init.body).toBeUndefined();
	});

	it("creates a benefit with a POST of the form's body", async () => {
		const calls = stubFetch(answer(DETAIL, 201));
		const client = createDomainClient(CONNECTOR, PAIRING);
		const input = {
			type: "CREDITS" as const,
			name: "Pro credits",
			slug: "pro-credits",
			properties: { meter_slug: "api-calls", units: 1000 },
		};

		await expect(client.createBenefit(input)).resolves.toEqual(DETAIL);
		const [url, init] = onlyCall(calls);
		expect(url).toBe(BENEFITS);
		expect(init.method).toBe("POST");
		expect(headersOf(init)["content-type"]).toBe("application/json");
		expect(JSON.parse(String(init.body))).toEqual(input);
	});

	it("updates a benefit with a PUT of the patch", async () => {
		const calls = stubFetch(answer(DETAIL));
		const client = createDomainClient(CONNECTOR, PAIRING);
		const patch = { active: false, description: null };

		await expect(client.updateBenefit(BENEFIT_ID, patch)).resolves.toEqual(
			DETAIL,
		);
		const [url, init] = onlyCall(calls);
		expect(url).toBe(BENEFIT_URL);
		expect(init.method).toBe("PUT");
		expect(JSON.parse(String(init.body))).toEqual(patch);
	});

	it("deletes a benefit with a bodiless DELETE", async () => {
		const deleted = { id: BENEFIT_ID, deleted: true };
		const calls = stubFetch(answer(deleted));
		const client = createDomainClient(CONNECTOR, PAIRING);

		await expect(client.deleteBenefit(BENEFIT_ID)).resolves.toEqual(deleted);
		const [url, init] = onlyCall(calls);
		expect(url).toBe(BENEFIT_URL);
		expect(init.method).toBe("DELETE");
		expect(init.body).toBeUndefined();
		expect(headersOf(init)["content-type"]).toBeUndefined();
	});

	it("attaches a product with a POST to the benefit's products path", async () => {
		const calls = stubFetch(answer(DETAIL));
		const client = createDomainClient(CONNECTOR, PAIRING);

		await expect(
			client.attachBenefitProduct(BENEFIT_ID, { productId: PRODUCT_ID }),
		).resolves.toEqual(DETAIL);
		const [url, init] = onlyCall(calls);
		expect(url).toBe(`${BENEFIT_URL}/products`);
		expect(init.method).toBe("POST");
		expect(JSON.parse(String(init.body))).toEqual({ productId: PRODUCT_ID });
	});

	it("detaches a product with a bodiless DELETE of that product's path", async () => {
		const detached = { ...DETAIL, products: [] };
		const calls = stubFetch(answer(detached));
		const client = createDomainClient(CONNECTOR, PAIRING);

		await expect(
			client.detachBenefitProduct(BENEFIT_ID, PRODUCT_ID),
		).resolves.toEqual(detached);
		const [url, init] = onlyCall(calls);
		expect(url).toBe(
			`${BENEFIT_URL}/products/${encodeURIComponent(PRODUCT_ID)}`,
		);
		expect(init.method).toBe("DELETE");
		expect(init.body).toBeUndefined();
		expect(headersOf(init)["content-type"]).toBeUndefined();
	});

	it("treats a refused delete of a held benefit as a stale write", async () => {
		stubFetch(
			answer(
				{
					code: "invalid_input",
					message:
						"Customers still hold this benefit. Deactivate it instead, or wait until their grants are revoked.",
				},
				400,
			),
		);
		const client = createDomainClient(CONNECTOR, PAIRING);

		const error = await rejectedError(client.deleteBenefit(BENEFIT_ID));

		expect(error).toBeInstanceOf(DomainLaneError);
		expect(isStaleBenefitWrite(error)).toBe(true);
	});

	it("explains a missing benefit as not found", async () => {
		stubFetch(
			answer(
				{ code: "unknown_benefit", message: `No benefit ${BENEFIT_ID}.` },
				404,
			),
		);
		const client = createDomainClient(CONNECTOR, PAIRING);

		const error = await rejectedError(client.getBenefit(BENEFIT_ID));

		expect(error).toBeInstanceOf(DomainLaneError);
		expect(error).toMatchObject({ code: "unknown_benefit", status: 404 });
		expect(isStaleBenefitWrite(error)).toBe(true);
	});
});

describe("domain client benefit grants", () => {
	it("lists grants with no query string when the query is empty", async () => {
		const page = { data: [GRANT], hasMore: false };
		const calls = stubFetch(answer(page));
		const client = createDomainClient(CONNECTOR, PAIRING);

		await expect(client.listBenefitGrants({})).resolves.toEqual(page);
		const [url, init] = onlyCall(calls);
		expect(url).toBe(GRANTS);
		expect(init.method).toBe("GET");
		expect(headersOf(init)["x-studio-token"]).toBe(PAIRING.token);
	});

	it("encodes the status, benefit, customer, delivery and a backward cursor", async () => {
		const calls = stubFetch(answer({ data: [], hasMore: false }));
		const client = createDomainClient(CONNECTOR, PAIRING);

		await client.listBenefitGrants({
			limit: 10,
			endingBefore: OTHER_GRANT_ID,
			status: "FAILED",
			benefit: BENEFIT_ID,
			customer: CUSTOMER_ID,
			fulfillment: "PENDING",
		});
		const [url] = onlyCall(calls);
		const parsed = new URL(url);
		expect(`${parsed.origin}${parsed.pathname}`).toBe(GRANTS);
		expect(parsed.searchParams.get("limit")).toBe("10");
		expect(parsed.searchParams.get("ending_before")).toBe(OTHER_GRANT_ID);
		expect(parsed.searchParams.has("starting_after")).toBe(false);
		expect(parsed.searchParams.get("status")).toBe("FAILED");
		expect(parsed.searchParams.get("benefit")).toBe(BENEFIT_ID);
		expect(parsed.searchParams.get("customer")).toBe(CUSTOMER_ID);
		expect(parsed.searchParams.get("fulfillment")).toBe("PENDING");
	});

	it("refuses a list whose rows break the grant shape", async () => {
		stubFetch(
			answer({ data: [{ ...GRANT, status: "EXPIRED" }], hasMore: false }),
		);
		const client = createDomainClient(CONNECTOR, PAIRING);

		await expect(client.listBenefitGrants({})).rejects.toMatchObject({
			kind: "protocol",
		});
	});

	it("reads a grant with its deliveries, license keys and events", async () => {
		const calls = stubFetch(answer(GRANT_DETAIL));
		const client = createDomainClient(CONNECTOR, PAIRING);

		await expect(client.getBenefitGrant(GRANT_ID)).resolves.toEqual(
			GRANT_DETAIL,
		);
		const [url, init] = onlyCall(calls);
		expect(url).toBe(GRANT_URL);
		expect(init.method).toBe("GET");
		expect(init.body).toBeUndefined();
	});

	it("explains a missing grant as not found", async () => {
		stubFetch(
			answer(
				{ code: "unknown_benefit_grant", message: `No grant ${GRANT_ID}.` },
				404,
			),
		);
		const client = createDomainClient(CONNECTOR, PAIRING);

		const error = await rejectedError(client.getBenefitGrant(GRANT_ID));

		expect(error).toBeInstanceOf(DomainLaneError);
		expect(error).toMatchObject({ code: "unknown_benefit_grant", status: 404 });
	});
});
