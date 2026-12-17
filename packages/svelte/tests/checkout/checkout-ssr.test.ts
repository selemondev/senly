// @vitest-environment node
import {
	CHECKOUT_DEFAULTS,
	type CheckoutPaymentOption,
	type CheckoutSessionTotals,
	type CheckoutTransport,
	createCheckoutClient,
} from "@senly/billing-core";
import { render as renderServer } from "svelte/server";
import { describe, expect, it } from "vitest";

import Checkout from "../../src/components/checkout/Checkout.svelte";
import type { CheckoutProps } from "../../src/components/checkout/types.js";

const OPTIONS: readonly CheckoutPaymentOption[] = [
	{
		type: "mobile_money",
		currency: "KES",
		networks: [{ id: "mpesa", name: "M-Pesa" }],
	},
	{ type: "stablecoin", currency: "USD", networks: [] },
];

const TOTALS: CheckoutSessionTotals = {
	currency: "KES",
	subtotal: 150_000,
	discount: 0,
	tax: 0,
	total: 150_000,
	lineItems: [
		{
			description: "Server Plan",
			quantity: 1,
			unitAmount: 150_000,
			amount: 150_000,
			discountAmount: 0,
			taxAmount: 0,
		},
	],
};

const transport: CheckoutTransport = {
	paymentOptions: async () => ({ currency: "KES", options: OPTIONS }),
	switchCurrency: async () => {},
	pay: async () => ({ nextAction: { type: "approve_on_phone" } }),
	attempt: async () => null,
	reportTransaction: async () => {},
};

function render(initial: boolean): string {
	const options: Parameters<typeof createCheckoutClient>[0] = { transport };
	if (initial) {
		options.initialPaymentOptions = { currency: "KES", options: OPTIONS };
	}
	const client = createCheckoutClient(options);
	const { body } = renderServer(Checkout, {
		props: {
			merchant: { name: "Senly Hono" },
			product: { name: "Pro" },
			price: "KES 1,500",
			total: "KES 1,500",
			client,
		},
	});
	client.destroy();
	return body;
}

describe("Checkout server render (Svelte)", () => {
	it("shows the payment methods the server passed in, with no loading state", () => {
		const markup = render(true);
		expect(markup).toContain("Mobile money (KES)");
		expect(markup).toContain("Stablecoins (USD)");
		expect(markup).not.toContain("Loading payment methods.");
	});

	it("announces loading payment methods when none were passed in", () => {
		const markup = render(false);
		expect(markup).toContain("Loading payment methods.");
		expect(markup).not.toContain("Mobile money (KES)");
	});

	it("forwards nonce to AnimatedNumber style tags and emits no inline style attributes", () => {
		const client = createCheckoutClient({
			transport,
			initialPaymentOptions: {
				currency: "KES",
				options: OPTIONS,
				totals: TOTALS,
			},
		});
		const { body } = renderServer(Checkout, {
			props: {
				merchant: { name: "Senly Hono" },
				locales: "en-KE",
				nonce: "checkout-csp-nonce",
				client,
			},
		});
		client.destroy();

		const styleTags = body.match(/<style\b[^>]*>/g) ?? [];
		expect(styleTags.length).toBeGreaterThan(0);
		for (const tag of styleTags) {
			expect(tag).toBe('<style nonce="checkout-csp-nonce">');
		}
		expect(body).not.toMatch(/\sstyle=/);
	});

	it("never shows the success receipt from a bare status prop when client is present", () => {
		const client = createCheckoutClient({
			transport,
			initialPaymentOptions: { currency: "KES", options: OPTIONS },
		});
		const { body } = renderServer(Checkout, {
			props: {
				merchant: { name: "Senly Hono" },
				product: { name: "Pro" },
				price: "KES 1,500",
				total: "KES 1,500",
				status: "succeeded",
				client,
			},
		});
		client.destroy();

		expect(body).toContain('data-status="idle"');
		expect(body).not.toContain('data-status="succeeded"');
		expect(body).not.toContain("senly-checkout__success");
		expect(body).not.toContain("Payment successful");
	});
});

describe("Checkout order totals from a client (Svelte)", () => {
	function renderWith(
		initialPaymentOptions?: Parameters<
			typeof createCheckoutClient
		>[0]["initialPaymentOptions"],
	): string {
		const client = createCheckoutClient({ transport, initialPaymentOptions });
		const { body } = renderServer(Checkout, {
			props: { price: "HOST PRICE 9", total: "HOST TOTAL 9", client },
		});
		client.destroy();
		return body;
	}

	it("shows a loading state and never the host price before the totals arrive", () => {
		const markup = renderWith();
		expect(markup).toContain(CHECKOUT_DEFAULTS.totalsLoadingMessage);
		expect(markup).toContain('aria-busy="true"');
		expect(markup).not.toContain("HOST PRICE 9");
		expect(markup).not.toContain("HOST TOTAL 9");
		expect(markup).not.toContain("senly-checkout__merchant-name");
	});

	it("shows the server total and title instead of the host props", () => {
		const markup = renderWith({
			currency: "KES",
			options: OPTIONS,
			totals: TOTALS,
		});
		expect(markup).toContain("Server Plan");
		expect(markup).toMatch(/1,500/);
		expect(markup).not.toContain("HOST PRICE 9");
		expect(markup).not.toContain("HOST TOTAL 9");
		expect(markup).not.toContain(CHECKOUT_DEFAULTS.totalsLoadingMessage);
	});

	it("says the total is unavailable when the options arrived without totals", () => {
		const markup = renderWith({ currency: "KES", options: OPTIONS });
		expect(markup).toContain(CHECKOUT_DEFAULTS.totalsUnavailableMessage);
		expect(markup).not.toContain("HOST PRICE 9");
	});

	it("still renders the host props without a client", () => {
		const { body } = renderServer(Checkout, {
			props: {
				merchant: { name: "Senly Hono" },
				product: { name: "Pro" },
				price: "HOST PRICE 9",
				total: "HOST TOTAL 9",
			},
		});
		expect(body).toContain("HOST PRICE 9");
		expect(body).toContain("Senly Hono");
		expect(body).not.toContain(CHECKOUT_DEFAULTS.totalsLoadingMessage);
	});

	it("shows the host picture for a server line item by price id, with the server amount", () => {
		const client = createCheckoutClient({
			transport,
			initialPaymentOptions: {
				currency: "KES",
				options: OPTIONS,
				totals: {
					...TOTALS,
					lineItems: [
						{ ...TOTALS.lineItems![0]!, priceId: "price_1" },
						{
							...TOTALS.lineItems![0]!,
							description: "Add-on",
							priceId: "price_2",
						},
					],
				},
			},
		});
		const { body } = renderServer(Checkout, {
			props: { client, lineItemImages: { price_1: "PLAN-PICTURE" } },
		});
		client.destroy();
		expect(body).toContain("senly-checkout__thumb");
		expect(body).toContain("PLAN-PICTURE");
		expect(body.match(/senly-checkout__thumb/g)).toHaveLength(1);
		expect(body.match(/senly-checkout__item-amount/g)).toHaveLength(2);
	});

	it("never shows the host discount amount with a client", () => {
		const client = createCheckoutClient({
			transport,
			initialPaymentOptions: {
				currency: "KES",
				options: OPTIONS,
				totals: TOTALS,
			},
		});
		const { body } = renderServer(Checkout, {
			props: { client, discount: { code: "LAUNCH20", amount: 777 } },
		});
		client.destroy();
		expect(body).toContain("LAUNCH20");
		expect(body).not.toContain("777");
	});

	it("requires the order props only without a client", () => {
		// @ts-expect-error merchant, product, price and total are required without a client
		const withoutClient: CheckoutProps = {};
		const withClient: CheckoutProps = {
			client: createCheckoutClient({ transport }),
		};
		withClient.client?.destroy();
		expect(withoutClient).toEqual({});
	});
});
