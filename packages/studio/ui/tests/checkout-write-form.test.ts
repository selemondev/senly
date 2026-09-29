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
	lines: [{ id: "0", priceId: PRICE, quantity: " 2 " }],
	...patch,
});

describe("validateCheckoutCreate", () => {
	it("sends trimmed paths and no link base when the box is empty", () => {
		expect(
			validateCheckoutCreate(filled({ successPath: " /paid " }), "key-1"),
		).toEqual({
			state: "ready",
			input: {
				customerId: CUSTOMER,
				lineItems: [{ priceId: PRICE, quantity: 2 }],
				successPath: "/paid",
				cancelPath: "/checkout/cancel",
				idempotencyKey: "key-1",
			},
		});
	});

	it("sends an http(s) link base", () => {
		const verdict = validateCheckoutCreate(
			filled({ linkBaseUrl: "https://shop.example.com" }),
			"k",
		);
		expect(verdict).toMatchObject({
			state: "ready",
			input: { linkBaseUrl: "https://shop.example.com" },
		});
	});

	it("names every box the lane would refuse", () => {
		expect(
			validateCheckoutCreate(
				{
					customerId: null,
					successPath: "//evil.example",
					cancelPath: "checkout",
					linkBaseUrl: "ftp://shop.example.com",
					lines: [
						{ id: "0", priceId: PRICE, quantity: "1" },
						{ id: "1", priceId: null, quantity: "1.5" },
					],
				},
				"k",
			),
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
				lines: [{ id: "7", priceId: null, quantity: "1" }],
			}),
		).toBe(false);
		expect(checkoutCreateDirty(filled({ customerId: null }))).toBe(true);
	});

	it("hands focus to the remove button that took the removed row's place", () => {
		// Three rows, the middle one goes: the row below moves up into index 1.
		expect(removeFocusIndex(2, 1)).toBe(1);
		// The last of three goes: nothing moved up, so the row above.
		expect(removeFocusIndex(2, 2)).toBe(1);
		// Down to one row, whose remove is disabled: no remove button to land on.
		expect(removeFocusIndex(1, 0)).toBeNull();
		expect(removeFocusIndex(1, 1)).toBeNull();
	});
});
