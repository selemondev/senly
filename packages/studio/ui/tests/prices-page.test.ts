import { afterEach, describe, expect, it, vi } from "vitest";

import type { ConnectorClient } from "../src/lib/connector";
import { createDomainClient, DomainLaneError } from "../src/lib/domain-client";
import {
	initialPricesSearch,
	priceQueryFromSearch,
	pricesSearchSchema,
} from "../src/routes/prices/search";

const PAIRING = { token: "tok-abcdef0123456789", port: 4983 };

const CONNECTOR: ConnectorClient = {
	id: "4983:tok-abcd",
	baseUrl: "http://127.0.0.1:4983",
	target: "http://127.0.0.1:4983",
	handshake: () => Promise.reject(new Error("the client never handshakes")),
};

const ID = "price_40030000-0000-4000-8000-000000000001";
const PRODUCT_ID = "prod_40020000-0000-4000-8000-000000000001";

const PRICE = {
	id: ID,
	productId: PRODUCT_ID,
	unitAmount: 150050,
	currency: "KES",
	type: "ONE_TIME",
	model: "FLAT",
	billingInterval: null,
	billingIntervalCount: null,
	active: true,
	archivedAt: null,
	isDefault: false,
	createdAt: "2026-09-01T09:00:00.000Z",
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

describe("pricesSearchSchema", () => {
	it("heals a hand-edited url to the first unfiltered page", () => {
		expect(
			pricesSearchSchema.parse({
				limit: "7",
				status: "nope",
				type: "YEARLY",
				model: "flat",
			}),
		).toEqual(initialPricesSearch);
	});

	it("keeps the page size, cursor, page and filters a shared link carries", () => {
		expect(
			pricesSearchSchema.parse({
				limit: "50",
				ending_before: ID,
				page: "3",
				product: PRODUCT_ID,
				status: "archived",
				type: "RECURRING",
				model: "TIERED",
			}),
		).toEqual({
			limit: 50,
			ending_before: ID,
			page: 3,
			product: PRODUCT_ID,
			status: "archived",
			type: "RECURRING",
			model: "TIERED",
		});
	});

	it("drops a product filter the lane would refuse as malformed", () => {
		// The lane checks the product id's shape; a hand-edited one would
		// answer invalid_query instead of a page.
		expect(
			pricesSearchSchema.parse({ product: "prod_nope" }).product,
		).toBeUndefined();
	});
});

describe("priceQueryFromSearch", () => {
	it("sends each chosen filter", () => {
		expect(
			priceQueryFromSearch({
				...initialPricesSearch,
				product: PRODUCT_ID,
				status: "inactive",
				type: "METERED",
				model: "PACKAGE",
			}),
		).toMatchObject({
			product: PRODUCT_ID,
			status: "inactive",
			type: "METERED",
			model: "PACKAGE",
		});
	});

	it("sends no filter for all", () => {
		// No status is the lane's own "active and inactive, never archived".
		const query = priceQueryFromSearch(initialPricesSearch);
		expect(query).not.toHaveProperty("product");
		expect(query).not.toHaveProperty("status");
		expect(query).not.toHaveProperty("type");
		expect(query).not.toHaveProperty("model");
	});
});

describe("domain client prices", () => {
	it("encodes the list's filters into the prices route's query", async () => {
		// A soft-deleted product leaves its prices behind, nameless.
		const orphan = {
			...PRICE,
			id: "price_40030000-0000-4000-8000-000000000002",
			productName: null,
		};
		const calls = stubFetch(
			answer({
				data: [{ ...PRICE, productName: "Usage Credits" }, orphan],
				hasMore: false,
			}),
		);
		const client = createDomainClient(CONNECTOR, PAIRING);

		await expect(
			client.listPrices({ product: PRODUCT_ID, status: "archived" }),
		).resolves.toMatchObject({
			data: [
				{ id: ID, productName: "Usage Credits" },
				{ id: orphan.id, productName: null },
			],
		});

		const [url] = onlyCall(calls);
		expect(url).toBe(
			`http://127.0.0.1:4983/api/studio/domain/prices?product=${PRODUCT_ID}&status=archived`,
		);
	});

	it("posts a create to the prices route and parses its 201", async () => {
		const calls = stubFetch(answer({ price: PRICE }, 201));
		const client = createDomainClient(CONNECTOR, PAIRING);

		const input = {
			product_id: PRODUCT_ID,
			type: "ONE_TIME",
			pricing_model: "FLAT",
			unit_amount: 150050,
			currency: "KES",
			makeDefault: true,
		} as const;
		await expect(client.createPrice(input)).resolves.toEqual({ price: PRICE });

		const [url, init] = onlyCall(calls);
		expect(url).toBe("http://127.0.0.1:4983/api/studio/domain/prices");
		expect(init.method).toBe("POST");
		expect(init.headers).toMatchObject({
			"x-studio-token": PAIRING.token,
			"content-type": "application/json",
		});
		expect(JSON.parse(String(init.body))).toEqual(input);
	});

	it("parses a 201 partial body to the partial variant", async () => {
		// The price exists but a later step failed: still a 201, and the page
		// has to say what exists rather than treat it as an error.
		const partial = {
			priceId: ID,
			failedStep: "make_default",
			message: `Price ${ID} was created but isn't the default: boom.`,
		};
		stubFetch(answer({ partial }, 201));
		const client = createDomainClient(CONNECTOR, PAIRING);

		await expect(
			client.createPrice({
				product_id: PRODUCT_ID,
				type: "ONE_TIME",
				pricing_model: "FLAT",
				unit_amount: 150050,
				currency: "KES",
				makeDefault: true,
			}),
		).resolves.toEqual({ partial });
	});

	it("archives through its own action path", async () => {
		// The lane journals `prices.archive` under its own op; it carries no
		// body because archiving is final and takes nothing.
		const calls = stubFetch(answer({ id: ID, archived: true }));
		const client = createDomainClient(CONNECTOR, PAIRING);

		await expect(client.archivePrice(ID)).resolves.toEqual({
			id: ID,
			archived: true,
		});

		const [url, init] = onlyCall(calls);
		expect([url, init.method, init.body]).toEqual([
			`http://127.0.0.1:4983/api/studio/domain/prices/${ID}/archive`,
			"POST",
			undefined,
		]);
	});

	it("reads the active meters as one page", async () => {
		const meter = {
			id: "mtr_40040000-0000-4000-8000-000000000001",
			name: "API calls",
			slug: "api-calls",
			eventName: "api.call",
			aggregation: "SUM",
			aggregationProperty: "quantity",
			active: true,
			createdAt: "2026-09-01T09:00:00.000Z",
		};
		const calls = stubFetch(answer({ data: [meter], hasMore: false }));
		const client = createDomainClient(CONNECTOR, PAIRING);

		await expect(
			client.listMeters({ active: true, limit: 100 }),
		).resolves.toEqual({ data: [meter], hasMore: false });
		const [url] = onlyCall(calls);
		expect(url).toBe(
			"http://127.0.0.1:4983/api/studio/domain/meters?limit=100&active=true",
		);
	});

	it("turns an unknown_price 404 into a DomainLaneError", async () => {
		stubFetch(
			answer(
				{
					code: "unknown_price",
					message: "No such price. It may have been archived.",
				},
				404,
			),
		);
		const client = createDomainClient(CONNECTOR, PAIRING);

		const failure = await client.getPrice(ID).catch((error) => error);
		expect(failure).toBeInstanceOf(DomainLaneError);
		expect(failure).toMatchObject({ code: "unknown_price", status: 404 });
	});
});
