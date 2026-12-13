import { describe, expect, it } from "vitest";

import {
	checkoutSessionCreateInputSchema,
	checkoutSessionIdSchema,
	decodeCheckoutSessionListQuery,
	encodeCheckoutSessionListQuery,
} from "../src/lanes/domain/contract";

const SESSION_ID = "cs_01234567-89ab-cdef-0123-456789abcdef";
const OTHER_SESSION_ID = "cs_fedcba98-7654-3210-fedc-ba9876543210";
const CUSTOMER_ID = "cus_01234567-89ab-cdef-0123-456789abcdef";
const PRICE_ID = "price_01234567-89ab-cdef-0123-456789abcdef";
const decode = (query: string) =>
	decodeCheckoutSessionListQuery(new URLSearchParams(query));
const body = {
	customerId: CUSTOMER_ID,
	lineItems: [{ priceId: PRICE_ID, quantity: 2 }],
	successPath: "/checkout/success",
	cancelPath: "/checkout/cancel",
	idempotencyKey: "studio-7f3a",
};

describe("checkout session ids", () => {
	it("accepts cs_<uuid> and refuses another prefix, a bare uuid or a public token", () => {
		expect(checkoutSessionIdSchema.safeParse(SESSION_ID).success).toBe(true);
		for (const id of [
			CUSTOMER_ID,
			"01234567-89ab-cdef-0123-456789abcdef",
			"cs_pub_9Vk2sQ7pXn4TzL8m",
		]) {
			expect(checkoutSessionIdSchema.safeParse(id).success, id).toBe(false);
		}
	});
});

describe("checkout session list query", () => {
	it("defaults the limit, holds it to 1..100 and decodes both filters", () => {
		expect(decode(`status=OPEN&customer=${CUSTOMER_ID}`).data).toEqual({
			limit: 50,
			status: ["OPEN"],
			customer: CUSTOMER_ID,
		});
		expect(decode("limit=100").data?.limit).toBe(100);
		for (const query of [
			"limit=0",
			"limit=101",
			"limit=ten",
			"status=open",
			"status=PAID",
			`customer=${SESSION_ID}`,
			`starting_after=${CUSTOMER_ID}`,
		]) {
			expect(decode(query).success, query).toBe(false);
		}
	});
	it("refuses both cursors at once", () => {
		const parsed = decode(
			`starting_after=${SESSION_ID}&ending_before=${OTHER_SESSION_ID}`,
		);
		expect(parsed.error?.issues[0]?.message).toContain("mutually exclusive");
	});
	it("round-trips every field through encode and decode", () => {
		for (const query of [
			{
				limit: 50,
				startingAfter: SESSION_ID,
				status: ["EXPIRED" as const],
				customer: CUSTOMER_ID,
			},
			{ limit: 10, endingBefore: OTHER_SESSION_ID },
		]) {
			expect(decode(encodeCheckoutSessionListQuery(query)).data).toEqual(query);
		}
	});
});

describe("checkout session create body", () => {
	it("accepts a payment session with or without a link base", () => {
		expect(checkoutSessionCreateInputSchema.safeParse(body).success).toBe(true);
		expect(
			checkoutSessionCreateInputSchema.safeParse({
				...body,
				linkBaseUrl: "http://localhost:3000",
			}).success,
		).toBe(true);
	});
	it("refuses a body the lane cannot send or the SDK would refuse", () => {
		const { idempotencyKey: _key, ...keyless } = body;
		for (const [label, bad] of [
			["no lines", { ...body, lineItems: [] }],
			[
				"too many lines",
				{
					...body,
					lineItems: Array.from({ length: 101 }, () => body.lineItems[0]),
				},
			],
			[
				"oversized quantity",
				{
					...body,
					lineItems: [{ priceId: PRICE_ID, quantity: 2_147_483_648 }],
				},
			],
			["backslash in path", { ...body, successPath: "/\\shop.test" }],
			["line break in path", { ...body, cancelPath: "/cancel\nnext" }],
			[
				"credentials in link base",
				{ ...body, linkBaseUrl: "https://name:password@shop.test" },
			],
			["missing slashes", { ...body, linkBaseUrl: "https:shop.test" }],
			["invalid host", { ...body, linkBaseUrl: "https://[" }],
			[
				"zero quantity",
				{ ...body, lineItems: [{ priceId: PRICE_ID, quantity: 0 }] },
			],
			[
				"fractional quantity",
				{ ...body, lineItems: [{ priceId: PRICE_ID, quantity: 1.5 }] },
			],
			[
				"another resource's id as price",
				{ ...body, lineItems: [{ priceId: CUSTOMER_ID, quantity: 1 }] },
			],
			[
				"protocol-relative success path",
				{ ...body, successPath: "//evil.example/ok" },
			],
			[
				"absolute cancel url",
				{ ...body, cancelPath: "https://shop.example/cancel" },
			],
			[
				"non-http link base",
				{ ...body, linkBaseUrl: "ftp://pay.example.co.ke" },
			],
			["relative link base", { ...body, linkBaseUrl: "pay.example.co.ke" }],
			["empty key", { ...body, idempotencyKey: "" }],
			["no key", keyless],
		] as const) {
			expect(
				checkoutSessionCreateInputSchema.safeParse(bad).success,
				label,
			).toBe(false);
		}
	});
});
