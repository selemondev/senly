import { afterEach, describe, expect, it, vi } from "vitest";

import type { ConnectorClient } from "../src/lib/connector";
import { createDomainClient, DomainLaneError } from "../src/lib/domain-client";
import {
	discountExpiry,
	redemptionsLabel,
} from "../src/routes/discounts/detail";
import {
	discountQueryFromSearch,
	discountsSearchSchema,
	initialDiscountsSearch,
} from "../src/routes/discounts/search";

const PAIRING = { token: "tok-abcdef0123456789", port: 4983 };

const CONNECTOR: ConnectorClient = {
	id: "4983:tok-abcd",
	baseUrl: "http://127.0.0.1:4983",
	target: "http://127.0.0.1:4983",
	handshake: () => Promise.reject(new Error("the client never handshakes")),
};

const ID = "di_40030000-0000-4000-8000-000000000001";

const DISCOUNT = {
	id: ID,
	code: "SAVE10",
	name: "Ten off",
	type: "PERCENTAGE",
	value: 10,
	duration: "ONCE",
	durationInMonths: null,
	maxUses: 100,
	timesRedeemed: 4,
	state: "valid",
	active: true,
	startsAt: null,
	expiresAt: null,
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

describe("discountsSearchSchema", () => {
	it("heals a hand-edited url to the first unfiltered page", () => {
		// 7 is a valid lane limit but not a page size the picker offers, so it
		// heals too: the select would otherwise show a value it has no item for.
		expect(discountsSearchSchema.parse({ limit: "7", active: "nope" })).toEqual(
			initialDiscountsSearch,
		);
	});

	it("keeps the page size, cursor, page and filters a shared link carries", () => {
		expect(
			discountsSearchSchema.parse({
				limit: "50",
				ending_before: ID,
				page: "3",
				active: "inactive",
				code: "SAVE",
			}),
		).toEqual({
			limit: 50,
			ending_before: ID,
			page: 3,
			active: "inactive",
			code: "SAVE",
		});
	});

	it("heals a code the lane would refuse as too long", () => {
		// The lane caps code at 50 characters after trimming; past that the
		// list would answer invalid_query instead of a page.
		expect(discountsSearchSchema.parse({ code: "S".repeat(51) }).code).toBe("");
		const padded = ` ${"S".repeat(50)} `;
		expect(discountsSearchSchema.parse({ code: padded }).code).toBe(padded);
	});
});

describe("discountQueryFromSearch", () => {
	it("maps inactive to active: false and trims the code", () => {
		expect(
			discountQueryFromSearch({
				...initialDiscountsSearch,
				active: "inactive",
				code: " SAVE10 ",
			}),
		).toMatchObject({ active: false, code: "SAVE10" });
	});

	it("sends no filter for all and no code for a blank box", () => {
		// The lane rejects `code: ""`, so a cleared box must drop the key
		// rather than turn into an invalid_query.
		const query = discountQueryFromSearch({
			...initialDiscountsSearch,
			code: "  ",
		});
		expect(query).not.toHaveProperty("active");
		expect(query).not.toHaveProperty("code");
	});

	it("maps active to active: true", () => {
		expect(
			discountQueryFromSearch({ ...initialDiscountsSearch, active: "active" }),
		).toMatchObject({ active: true });
	});
});

describe("domain client discounts", () => {
	it("lists through the discounts route with the filters encoded", async () => {
		const calls = stubFetch(answer({ data: [DISCOUNT], hasMore: false }));
		const client = createDomainClient(CONNECTOR, PAIRING);

		await expect(
			client.listDiscounts({ limit: 25, code: "SAVE", active: false }),
		).resolves.toMatchObject({ data: [{ id: ID }], hasMore: false });

		const [url] = onlyCall(calls);
		expect(url).toBe(
			"http://127.0.0.1:4983/api/studio/domain/discounts?limit=25&code=SAVE&active=false",
		);
	});

	it("posts a create to the discounts route and parses its 201", async () => {
		const calls = stubFetch(answer(DISCOUNT, 201));
		const client = createDomainClient(CONNECTOR, PAIRING);

		// The SDK's defaulted fields (here `type`, `duration`) stay unsent: the
		// lane fills them in, so the draft type leaves them optional.
		const input = {
			code: "SAVE10",
			value: 500,
			minimum_amount: 0,
			maximum_discount_amount: 0,
		};
		await expect(client.createDiscount(input)).resolves.toMatchObject({
			id: ID,
			code: "SAVE10",
		});

		const [url, init] = onlyCall(calls);
		expect(url).toBe("http://127.0.0.1:4983/api/studio/domain/discounts");
		expect(init.method).toBe("POST");
		expect(init.headers).toMatchObject({
			"x-studio-token": PAIRING.token,
			"content-type": "application/json",
		});
		expect(JSON.parse(String(init.body))).toEqual(input);
	});

	it("updates with a PUT and deletes with a DELETE on the discount", async () => {
		// Studio's update stays a PUT like its siblings; the lane translates
		// it to the SDK's POST.
		const calls = stubFetch(answer({ ...DISCOUNT, active: false }));
		const client = createDomainClient(CONNECTOR, PAIRING);

		await client.updateDiscount(ID, { active: false });

		const [url, init] = onlyCall(calls);
		expect([url, init.method, JSON.parse(String(init.body))]).toEqual([
			`http://127.0.0.1:4983/api/studio/domain/discounts/${ID}`,
			"PUT",
			{ active: false },
		]);

		const deleted = stubFetch(answer({ id: ID, deleted: true }));
		await expect(client.deleteDiscount(ID)).resolves.toEqual({
			id: ID,
			deleted: true,
		});
		const [deleteUrl, deleteInit] = onlyCall(deleted);
		expect([deleteUrl, deleteInit.method, deleteInit.body]).toEqual([
			`http://127.0.0.1:4983/api/studio/domain/discounts/${ID}`,
			"DELETE",
			undefined,
		]);
	});

	it("turns an unknown_discount 404 into a DomainLaneError", async () => {
		stubFetch(
			answer(
				{
					code: "unknown_discount",
					message: "No such discount. It may have been deleted.",
				},
				404,
			),
		);
		const client = createDomainClient(CONNECTOR, PAIRING);

		const failure = await client.getDiscount(ID).catch((error) => error);
		expect(failure).toBeInstanceOf(DomainLaneError);
		expect(failure).toMatchObject({ code: "unknown_discount", status: 404 });
	});
});

describe("discountExpiry", () => {
	it("says when a scheduled code starts, otherwise when it expires", () => {
		expect(
			discountExpiry({
				state: "scheduled",
				startsAt: "2026-11-01T00:00:00.000Z",
				expiresAt: null,
			}),
		).toEqual({
			kind: "starts",
			at: "2026-11-01T00:00:00.000Z",
		});
		expect(
			discountExpiry({
				state: "valid",
				startsAt: null,
				expiresAt: "2026-12-31T00:00:00.000Z",
			}),
		).toEqual({
			kind: "expires",
			at: "2026-12-31T00:00:00.000Z",
		});
		expect(
			discountExpiry({ state: "valid", startsAt: null, expiresAt: null }),
		).toBeNull();
	});
});

describe("redemptionsLabel", () => {
	it("shows the cap when there is one", () => {
		expect(redemptionsLabel({ timesRedeemed: 4, maxUses: 100 })).toBe(
			"4 / 100",
		);
		expect(redemptionsLabel({ timesRedeemed: 4, maxUses: null })).toBe("4");
	});
});
