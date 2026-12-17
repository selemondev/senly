import { describe, expect, it } from "vitest";

import {
	createDomainLane,
	domainRoutes,
	matchDomainRoute,
} from "../src/lanes/domain";
import type { DomainLane } from "../src/lanes/domain";
import { DOMAIN_LANE_BASE } from "../src/lanes/domain/contract";
import {
	RELATED,
	RELATED_LIMIT_DEFAULT,
	decodeRelatedQuery,
	encodeRelatedQuery,
	relatedKeys,
	relatedPath,
} from "../src/lanes/domain/related/contract";
import type {
	RelatedKey,
	RelatedPage,
	RelatedQuery,
} from "../src/lanes/domain/related/contract";
import { RELATIONS } from "../src/lanes/domain/related/read";

const CUSTOMER = "cus_00000000-0000-4000-8000-000000000001";

const recordingLane = () => {
	const calls: Array<{
		key: RelatedKey;
		parentId: string;
		query: RelatedQuery;
	}> = [];
	const partial: Partial<DomainLane> = {
		listRelated: <K extends RelatedKey>(
			key: K,
			parentId: string,
			query: RelatedQuery<K>,
		): Promise<RelatedPage<K>> => {
			calls.push({ key, parentId, query });
			return Promise.resolve({ data: [], hasMore: false, total: 0 });
		},
	};
	// SAFETY: only related routes (which invoke listRelated) are exercised on this test double.
	const lane = partial as DomainLane;
	return { lane, calls };
};

describe("studio related-record contract", () => {
	it("keys every relation as <parent>.<segment>", () => {
		for (const key of relatedKeys) {
			const { parent, segment } = RELATED[key];
			expect(key).toBe(`${parent}.${segment}`);
		}
	});

	it("gives every sort key a column and every filter a reader", () => {
		for (const key of relatedKeys) {
			const meta = RELATED[key];
			const def = RELATIONS[key];
			expect(Object.keys(def.columns).sort(), key).toEqual(
				[...meta.sorts].sort(),
			);
			expect(Object.keys(def.filters).sort(), key).toEqual(
				Object.keys(meta.filters).sort(),
			);
		}
	});

	it("mounts one GET per relation under its parent", () => {
		const { lane } = recordingLane();
		const routes = domainRoutes(lane);
		for (const key of relatedKeys) {
			const url = new URL(`http://127.0.0.1${relatedPath(key, CUSTOMER)}`);
			const match = matchDomainRoute(routes, url, "GET");
			expect(match, key).toMatchObject({
				ok: true,
				route: { op: `related.${key}`, method: "GET" },
			});
		}
	});

	it("decodes every query parameter and hands it to the lane", async () => {
		const { lane, calls } = recordingLane();
		const routes = domainRoutes(lane);
		const url = new URL(
			`http://127.0.0.1${DOMAIN_LANE_BASE}/customers/${CUSTOMER}/invoices?limit=100&offset=200&sort=total&order=asc&q=INV-7&status=OPEN`,
		);
		const match = matchDomainRoute(routes, url, "GET");
		if (!match.ok) throw new Error("route did not match");
		const result = await match.route.handle(url);
		expect(result.status).toBe(200);
		expect(calls).toEqual([
			{
				key: "customers.invoices",
				parentId: CUSTOMER,
				query: {
					limit: 100,
					offset: 200,
					sort: "total",
					order: "asc",
					q: "INV-7",
					filters: { status: "OPEN" },
				},
			},
		]);
	});

	it("defaults to the first page of 25 newest first", () => {
		const decoded = decodeRelatedQuery(
			"customers.invoices",
			new URLSearchParams(),
		);
		expect(decoded).toEqual({
			ok: true,
			query: {
				limit: RELATED_LIMIT_DEFAULT,
				offset: 0,
				sort: undefined,
				order: undefined,
				q: undefined,
				filters: {},
			},
		});
	});

	it.each([
		["limit=0", "limit"],
		["limit=101", "limit"],
		["limit=abc", "limit"],
		["offset=-1", "offset"],
		["offset=1.5", "offset"],
		["sort=nope", "sort"],
		["order=sideways", "order"],
		["status=BOGUS", "status"],
		[`q=${"x".repeat(201)}`, "q"],
	])("answers 400 invalid_query for %s", async (query, param) => {
		const { lane, calls } = recordingLane();
		const routes = domainRoutes(lane);
		const url = new URL(
			`http://127.0.0.1${DOMAIN_LANE_BASE}/customers/${CUSTOMER}/invoices?${query}`,
		);
		const match = matchDomainRoute(routes, url, "GET");
		if (!match.ok) throw new Error("route did not match");
		const result = await match.route.handle(url);
		expect(result.status).toBe(400);
		expect(result.body).toMatchObject({
			code: "invalid_query",
			message: expect.stringMatching(new RegExp(`^${param}: `)),
		});
		expect(calls).toHaveLength(0);
	});

	it("ignores filter names the relation does not declare", () => {
		const decoded = decodeRelatedQuery(
			"customers.payment-methods",
			new URLSearchParams("status=OPEN"),
		);
		expect(decoded).toMatchObject({ ok: true, query: { filters: {} } });
	});

	it("round-trips a query through encode and decode", () => {
		const encoded = encodeRelatedQuery<"customers.transactions">({
			limit: 50,
			offset: 100,
			sort: "amount",
			order: "desc",
			q: "ref 7",
			filters: { status: "COMPLETED", type: "PAYMENT" },
		});
		const decoded = decodeRelatedQuery(
			"customers.transactions",
			new URLSearchParams(encoded),
		);
		expect(decoded).toEqual({
			ok: true,
			query: {
				limit: 50,
				offset: 100,
				sort: "amount",
				order: "desc",
				q: "ref 7",
				filters: { status: "COMPLETED", type: "PAYMENT" },
			},
		});
	});

	it("answers the parent's unknown_* error for a malformed parent id", async () => {
		// SAFETY: malformed parent ids fail validation before any adapter method is invoked.
		const ctx = { adapter: {}, internalAdapter: {} } as never;
		const lane = createDomainLane({
			ctxPromise: Promise.resolve(ctx),
			api: null,
		});
		const routes = domainRoutes(lane);
		const url = new URL(
			`http://127.0.0.1${DOMAIN_LANE_BASE}/customers/not-an-id/invoices`,
		);
		const match = matchDomainRoute(routes, url, "GET");
		if (!match.ok) throw new Error("route did not match");
		const result = await match.route.handle(url);
		expect(result.status).toBe(404);
		expect(result.body).toMatchObject({ code: "unknown_customer" });
	});
});
