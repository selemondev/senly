import { describe, expect, it } from "vitest";

/**
 * The catalog's product routes: which op and lane method each path and verb
 * resolve to, and the 404/405 split the connector owes a caller.
 *
 * `matchDomainRoute` is pure and each route answers its own malformed query,
 * so a lane whose methods only record their calls is enough. Two routes share
 * `products.update` (the edit and the unarchive), so the op alone cannot tell
 * them apart; each case also runs its route and names the lane method it
 * reached.
 */
import { domainRoutes, matchDomainRoute } from "../src/lanes/domain";
import type { DomainLane } from "../src/lanes/domain";
import { DOMAIN_LANE_BASE } from "../src/lanes/domain/contract";

const PRODUCT_ID = "prod_00000000-0000-4000-8000-000000007000";

type Recorded = { method: string; args: unknown[] };

/** A lane whose every method records its call and answers a marker. */
const recordingLane = (): { lane: DomainLane; calls: Recorded[] } => {
	const calls: Recorded[] = [];
	const record =
		(method: string) =>
		(...args: unknown[]): Promise<never> => {
			calls.push({ method, args });
			// SAFETY: the routes only forward what the lane answers, so a marker
			// stands in for every return type.
			return Promise.resolve({ recorded: method } as never);
		};
	// SAFETY: only the product routes run here, and each reaches only the
	// product methods this lane defines.
	const lane = {
		listProducts: record("listProducts"),
		getProduct: record("getProduct"),
		createProduct: record("createProduct"),
		updateProduct: record("updateProduct"),
		archiveProduct: record("archiveProduct"),
		unarchiveProduct: record("unarchiveProduct"),
		deleteProduct: record("deleteProduct"),
	} as unknown as DomainLane;
	return { lane, calls };
};

const domainUrl = (path: string): URL =>
	new URL(`http://127.0.0.1${DOMAIN_LANE_BASE}${path}`);

describe("studio domain catalog product routes", () => {
	it("resolves every product path and verb to its op and lane method", async () => {
		const body = { name: "Mug" };
		const cases: Array<{
			path: string;
			method: string;
			op: string;
			status: number;
			call: Recorded;
		}> = [
			{
				path: "/products",
				method: "GET",
				op: "products.list",
				status: 200,
				call: { method: "listProducts", args: [{ limit: 25 }] },
			},
			{
				path: `/products/${PRODUCT_ID}`,
				method: "GET",
				op: "products.get",
				status: 200,
				call: { method: "getProduct", args: [PRODUCT_ID] },
			},
			{
				path: "/products",
				method: "POST",
				op: "products.create",
				// What `POST /products` answers: studio and the api agree.
				status: 201,
				call: { method: "createProduct", args: [body] },
			},
			{
				path: `/products/${PRODUCT_ID}`,
				method: "PUT",
				op: "products.update",
				status: 200,
				call: { method: "updateProduct", args: [PRODUCT_ID, body] },
			},
			{
				path: `/products/${PRODUCT_ID}/archive`,
				method: "POST",
				op: "products.archive",
				status: 200,
				call: { method: "archiveProduct", args: [PRODUCT_ID] },
			},
			{
				path: `/products/${PRODUCT_ID}/unarchive`,
				method: "POST",
				op: "products.update",
				status: 200,
				call: { method: "unarchiveProduct", args: [PRODUCT_ID] },
			},
			{
				path: `/products/${PRODUCT_ID}`,
				method: "DELETE",
				op: "products.delete",
				status: 200,
				call: { method: "deleteProduct", args: [PRODUCT_ID] },
			},
		];

		for (const { path, method, op, status, call } of cases) {
			const { lane, calls } = recordingLane();
			const url = domainUrl(path);
			const match = matchDomainRoute(domainRoutes(lane), url, method);
			if (!match.ok) throw new Error(`expected ${method} ${path} to match`);
			expect(match.route.op, `${method} ${path}`).toBe(op);

			const result = await match.route.handle(url, body);

			expect(result, `${method} ${path}`).toEqual({
				status,
				body: { recorded: call.method },
			});
			expect(calls, `${method} ${path}`).toEqual([call]);
		}
	});

	it("answers a verb the product path lacks with its allow list", () => {
		const routes = domainRoutes(recordingLane().lane);
		const match = matchDomainRoute(
			routes,
			domainUrl(`/products/${PRODUCT_ID}`),
			"PATCH",
		);
		if (match.ok || match.reason !== "method_not_allowed") {
			throw new Error("expected PATCH on a product to be a 405");
		}
		expect([...match.allow].sort()).toEqual(["DELETE", "GET", "PUT"]);

		// The action paths exist under POST only.
		expect(
			matchDomainRoute(
				routes,
				domainUrl(`/products/${PRODUCT_ID}/archive`),
				"GET",
			),
		).toEqual({ ok: false, reason: "method_not_allowed", allow: ["POST"] });
	});

	it("answers an unknown product action as an unknown route", () => {
		const routes = domainRoutes(recordingLane().lane);
		for (const path of [
			`/products/${PRODUCT_ID}/nope`,
			`/products/${PRODUCT_ID}/archive/extra`,
		]) {
			expect(matchDomainRoute(routes, domainUrl(path), "POST"), path).toEqual({
				ok: false,
				reason: "unknown_route",
			});
		}
	});

	it("passes the list's own query through, and refuses a bad one first", async () => {
		const { lane, calls } = recordingLane();
		const routes = domainRoutes(lane);
		const list = (query: string) => {
			const url = domainUrl(`/products?${query}`);
			const match = matchDomainRoute(routes, url, "GET");
			if (!match.ok) throw new Error("expected the product list to match");
			return match.route.handle(url);
		};

		expect(await list("active=false&search=mug")).toMatchObject({
			status: 200,
		});
		expect(calls).toEqual([
			{
				method: "listProducts",
				args: [{ limit: 25, active: false, search: "mug" }],
			},
		]);

		const refused = await list("starting_after=cus_1");
		expect(refused.status).toBe(400);
		expect(refused.body).toMatchObject({ code: "invalid_query" });
		// The decode failed first: the lane was never asked to read.
		expect(calls).toHaveLength(1);
	});
});
