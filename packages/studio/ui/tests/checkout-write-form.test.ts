import { describe, expect, it } from "vitest";

import {
	checkoutCreateDirty,
	emptyCheckoutForm,
	removeFocusIndex,
	validateCheckoutCreate,
	withLineAdded,
	withLineRemoved,
} from "../src/routes/checkout-sessions/write-form";
import type { CheckoutFormValues } from "../src/routes/checkout-sessions/write-form";

const CUSTOMER = "cus_40010000-0000-4000-8000-000000000004";
const PRICE = "price_40030000-0005-4000-8000-0000002dc6c5";
const PATH_ERROR = (example: string): string =>
	`Enter a path that starts with a single /, like ${example}`;

const filled = (
	patch: Partial<CheckoutFormValues> = {},
): CheckoutFormValues => ({
	...emptyCheckoutForm(),
	customerId: CUSTOMER,
	lines: [{ id: "0", priceId: PRICE, currency: "KES", quantity: " 2 " }],
	...patch,
});

describe("validateCheckoutCreate", () => {
	it("sends trimmed paths and no link base when the box is empty", () => {
		expect(validateCheckoutCreate(filled({ successPath: " /paid " }))).toEqual({
			state: "ready",
			input: {
				customerId: CUSTOMER,
				lineItems: [{ priceId: PRICE, quantity: 2 }],
				successPath: "/paid",
				cancelPath: "/checkout/cancel",
			},
		});
	});

	it("sends an http(s) link base", () => {
		const verdict = validateCheckoutCreate(
			filled({ linkBaseUrl: "https://shop.example.com" }),
		);
		expect(verdict).toMatchObject({
			state: "ready",
			input: { linkBaseUrl: "https://shop.example.com" },
		});
	});

	it("names every box the lane would refuse", () => {
		expect(
			validateCheckoutCreate({
				customerId: null,
				successPath: "//evil.example",
				cancelPath: "checkout",
				linkBaseUrl: "ftp://shop.example.com",
				lines: [
					{ id: "0", priceId: PRICE, currency: "KES", quantity: "1" },
					{ id: "1", priceId: null, currency: null, quantity: "1.5" },
				],
			}),
		).toEqual({
			state: "invalid",
			errors: {
				customer: "Choose a customer",
				lines: [
					{},
					{
						price: "Choose a price",
						quantity: "Enter a whole quantity, 1 or more",
					},
				],
				successPath: PATH_ERROR("/checkout/success"),
				cancelPath: PATH_ERROR("/checkout/cancel"),
				linkBaseUrl:
					"Enter a full http or https address, like https://shop.example.com",
			},
		});
	});

	it("rejects a price in a different currency from the first line", () => {
		const form = filled();
		form.lines.push({
			id: "1",
			priceId: "price_40030000-0005-4000-8000-0000002dc6c6",
			currency: "USD",
			quantity: "1",
		});
		expect(validateCheckoutCreate(form)).toMatchObject({
			state: "invalid",
			errors: { lines: [{}, { price: "Choose a price in KES" }] },
		});
	});

	it("keeps the checkout paths inside the app and credentials out of the link", () => {
		const form = filled({
			successPath: "/\\shop.example",
			cancelPath: "/a\tb",
			linkBaseUrl: "https://user:pass@shop.example",
		});
		expect(validateCheckoutCreate(form)).toMatchObject({
			state: "invalid",
			errors: {
				successPath: expect.any(String),
				cancelPath: expect.any(String),
				linkBaseUrl: expect.any(String),
			},
		});
	});

	it("rejects signed and exponent quantities", () => {
		for (const quantity of ["-1", "+1", "1e2"]) {
			const form = filled();
			form.lines[0]!.quantity = quantity;
			expect(validateCheckoutCreate(form)).toMatchObject({
				state: "invalid",
				errors: { lines: [{ quantity: expect.any(String) }] },
			});
		}
	});
});

describe("checkout form lines", () => {
	it("keeps one line and gives an added line an id no other row holds", () => {
		const one = emptyCheckoutForm();
		expect(withLineRemoved(one, "0")).toBe(one);
		const two = withLineAdded(withLineAdded(one));
		expect(new Set(withLineRemoved(two, "1").lines.map((l) => l.id)).size).toBe(
			2,
		);
		expect(withLineAdded(withLineRemoved(two, "1")).lines.at(-1)?.id).toBe("3");
	});

	it("counts a picked price as work to discard, not a line id", () => {
		expect(checkoutCreateDirty(emptyCheckoutForm())).toBe(false);
		expect(
			checkoutCreateDirty({
				...emptyCheckoutForm(),
				lines: [{ id: "7", priceId: null, currency: null, quantity: "1" }],
			}),
		).toBe(false);
		expect(checkoutCreateDirty(filled({ customerId: null }))).toBe(true);
	});

	it("stops adding lines at the API limit", () => {
		let form = emptyCheckoutForm();
		for (let at = 1; at < 100; at++) form = withLineAdded(form);
		expect(form.lines).toHaveLength(100);
		expect(withLineAdded(form)).toBe(form);
	});

	it("hands focus to the remove button that took the removed row's place", () => {
		expect(removeFocusIndex(2, 1)).toBe(1);
		expect(removeFocusIndex(2, 2)).toBe(1);
		expect(removeFocusIndex(1, 0)).toBeNull();
		expect(removeFocusIndex(1, 1)).toBeNull();
	});
});
