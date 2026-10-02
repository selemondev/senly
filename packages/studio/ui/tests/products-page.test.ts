import { afterEach, describe, expect, it, vi } from "vitest";

import type { ConnectorClient } from "../src/lib/connector";
import { createDomainClient, DomainLaneError } from "../src/lib/domain-client";
import {
	formatPriceAmount,
	formatPriceMoney,
	priceHeadline,
	productBillingLabel,
} from "../src/routes/products/detail";
import {
	initialProductsSearch,
	productQueryFromSearch,
	productsSearchSchema,
} from "../src/routes/products/search";

const PAIRING = { token: "tok-abcdef0123456789", port: 4983 };

const CONNECTOR: ConnectorClient = {
	id: "4983:tok-abcd",
	baseUrl: "http://127.0.0.1:4983",
	target: "http://127.0.0.1:4983",
	handshake: () => Promise.reject(new Error("the client never handshakes")),
};

const ID = "prod_40020000-0000-4000-8000-000000000001";

const PRODUCT = {
	id: ID,
	name: "Starter kit",
	description: null,
	type: "good",
	active: true,
	defaultPrice: null,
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

describe("productsSearchSchema", () => {
	it("heals a hand-edited url to the first unfiltered page", () => {
		// 7 is a valid lane limit but not a page size the picker offers, so it
		// heals too: the select would otherwise show a value it has no item for.
		expect(productsSearchSchema.parse({ limit: "7", status: "nope" })).toEqual(
			initialProductsSearch,
		);
	});

	it("keeps the page size, cursor, page and filters a shared link carries", () => {
		expect(
			productsSearchSchema.parse({
				limit: "50",
				ending_before: ID,
				page: "3",
				status: "archived",
				q: "kit",
			}),
		).toEqual({
			limit: 50,
			ending_before: ID,
			page: 3,
			status: "archived",
			q: "kit",
		});
	});

	it("heals a search term the lane would refuse as too long", () => {
		// The lane caps search at 100 characters after trimming; past that the
		// list would answer invalid_query instead of a page.
		expect(productsSearchSchema.parse({ q: "k".repeat(101) }).q).toBe("");
		const padded = ` ${"k".repeat(100)} `;
		expect(productsSearchSchema.parse({ q: padded }).q).toBe(padded);
	});
});

describe("productQueryFromSearch", () => {
	it("maps archived to inactive and trims the search term", () => {
		expect(
			productQueryFromSearch({
				...initialProductsSearch,
				status: "archived",
				q: " kit ",
			}),
		).toMatchObject({ active: false, search: "kit" });
	});

	it("sends no filter for all and no search for a blank box", () => {
		// The lane rejects `search: ""`, so a cleared box must drop the key
		// rather than turn into an invalid_query.
		const query = productQueryFromSearch({ ...initialProductsSearch, q: "  " });
		expect(query).not.toHaveProperty("active");
		expect(query).not.toHaveProperty("search");
	});

	it("maps active to active: true", () => {
		expect(
			productQueryFromSearch({ ...initialProductsSearch, status: "active" }),
		).toMatchObject({ active: true });
	});
});

describe("domain client products", () => {
	it("posts a create to the products route and parses its 201", async () => {
		const calls = stubFetch(answer(PRODUCT, 201));
		const client = createDomainClient(CONNECTOR, PAIRING);

		// `type` and `active` are the create schema's defaults, but its
		// inferred type is the parsed one, so a caller spells them out.
		const input = { name: "Starter kit", type: "good", active: true };
		await expect(client.createProduct(input)).resolves.toMatchObject({
			id: ID,
			name: "Starter kit",
		});

		const [url, init] = onlyCall(calls);
		expect(url).toBe("http://127.0.0.1:4983/api/studio/domain/products");
		expect(init.method).toBe("POST");
		expect(init.headers).toMatchObject({
			"x-studio-token": PAIRING.token,
			"content-type": "application/json",
		});
		expect(JSON.parse(String(init.body))).toEqual(input);
	});

	it("archives and unarchives through their own action paths", async () => {
		// Two routes, not one PUT: the lane journals `products.archive` under
		// its own op, so the verb names what the user did.
		const calls = stubFetch(answer({ ...PRODUCT, active: false }));
		const client = createDomainClient(CONNECTOR, PAIRING);

		await client.archiveProduct(ID);
		await client.unarchiveProduct(ID);

		expect(calls.map(([url, init]) => [url, init.method, init.body])).toEqual([
			[
				`http://127.0.0.1:4983/api/studio/domain/products/${ID}/archive`,
				"POST",
				undefined,
			],
			[
				`http://127.0.0.1:4983/api/studio/domain/products/${ID}/unarchive`,
				"POST",
				undefined,
			],
		]);
	});

	it("turns an unknown_product 404 into a DomainLaneError", async () => {
		stubFetch(
			answer(
				{
					code: "unknown_product",
					message: "No such product. It may have been deleted.",
				},
				404,
			),
		);
		const client = createDomainClient(CONNECTOR, PAIRING);

		const failure = await client.getProduct(ID).catch((error) => error);
		expect(failure).toBeInstanceOf(DomainLaneError);
		expect(failure).toMatchObject({ code: "unknown_product", status: 404 });
	});
});

const base = {
	id: "price_x",
	productId: "prod_x",
	unitAmount: 100,
	currency: "KES",
	type: "RECURRING" as const,
	model: "PER_UNIT" as const,
	billingInterval: "MONTH" as const,
	billingIntervalCount: 1,
	active: true,
	archivedAt: null,
	isDefault: true,
	createdAt: "2026-01-01T00:00:00.000Z",
};

describe("formatPriceMoney", () => {
	it("is money alone, so the column aligns, and names the tiered models", () => {
		expect(formatPriceMoney(base)).toBe("KES\u00a01.00");
		expect(
			formatPriceMoney({ ...base, model: "TIERED", unitAmount: null }),
		).toBe("Graduated");
		expect(
			formatPriceMoney({ ...base, model: "VOLUME", unitAmount: null }),
		).toBe("Volume");
		expect(formatPriceMoney({ ...base, model: "FLAT", unitAmount: null })).toBe(
			"—",
		);
	});
});

describe("productBillingLabel", () => {
	it("puts the model before the cadence, and leaves Standard implicit", () => {
		expect(productBillingLabel(base)).toBe("Per unit · Every month");
		expect(productBillingLabel({ ...base, model: "FLAT" })).toBe("Every month");
		expect(
			productBillingLabel({
				...base,
				model: "FLAT",
				type: "ONE_TIME",
				billingInterval: null,
			}),
		).toBe("One-time");
	});
});

describe("formatPriceAmount", () => {
	it("names tiered models with the same words as the Model column", () => {
		expect(
			formatPriceAmount({ ...base, model: "TIERED", unitAmount: null }),
		).toBe("Graduated");
		expect(
			formatPriceAmount({ ...base, model: "VOLUME", unitAmount: null }),
		).toBe("Volume");
	});
});

describe("priceHeadline", () => {
	it("puts the cadence after the amount", () => {
		expect(priceHeadline(base)).toBe("KES\u00a01.00 per unit / month");
		expect(priceHeadline({ ...base, billingIntervalCount: 3 })).toBe(
			"KES\u00a01.00 per unit / 3 months",
		);
		expect(priceHeadline({ ...base, model: "TIERED", unitAmount: null })).toBe(
			"Graduated / month",
		);
	});
	it("is the amount alone for a one-time price", () => {
		expect(
			priceHeadline({
				...base,
				model: "FLAT",
				type: "ONE_TIME",
				billingInterval: null,
				billingIntervalCount: null,
			}),
		).toBe("KES\u00a01.00");
	});
});
