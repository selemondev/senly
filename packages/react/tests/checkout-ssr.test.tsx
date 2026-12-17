// @vitest-environment node
import {
	type CheckoutPaymentOption,
	type CheckoutSessionTotals,
	type CheckoutTransport,
	createCheckoutClient,
} from "@senly/billing-core";
import { renderToString } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { Checkout } from "../src/components/checkout";

const OPTIONS: readonly CheckoutPaymentOption[] = [
	{
		type: "mobile_money",
		currency: "KES",
		networks: [{ id: "mpesa", name: "M-Pesa" }],
	},
	{ type: "stablecoin", currency: "USD", networks: [] },
];

const transport: CheckoutTransport = {
	paymentOptions: async () => ({ currency: "KES", options: OPTIONS }),
	switchCurrency: async () => {},
	pay: async () => ({ nextAction: { type: "approve_on_phone" } }),
	attempt: async () => null,
	reportTransaction: async () => {},
};

const TOTALS: CheckoutSessionTotals = {
	currency: "KES",
	subtotal: 150_000,
	discount: 0,
	tax: 0,
	total: 150_000,
	lineItems: [
		{
			priceId: "price_pro",
			description: "Field guide",
			quantity: 1,
			unitAmount: 150_000,
			amount: 150_000,
		},
	],
};

function render(initial: boolean): string {
	const client = initial
		? createCheckoutClient({
				transport,
				initialPaymentOptions: { currency: "KES", options: OPTIONS },
			})
		: createCheckoutClient({ transport });
	const markup = renderToString(
		<Checkout
			merchant={{ name: "Senly Hono" }}
			product={{ name: "Pro" }}
			price="KES 1,500"
			total="KES 1,500"
			client={client}
		/>,
	);
	client.destroy();
	return markup;
}

describe("Checkout server render (React)", () => {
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

	it("forwards nonce to every AnimatedNumber style tag and emits no inline styles on checkout elements", () => {
		const client = createCheckoutClient({
			transport,
			initialPaymentOptions: {
				currency: "KES",
				options: OPTIONS,
				totals: TOTALS,
			},
		});
		const markup = renderToString(
			<Checkout
				merchant={{ name: "Senly Hono" }}
				locales="en-KE"
				nonce="checkout-csp-nonce"
				client={client}
			/>,
		);
		client.destroy();

		const styleTags = markup.match(/<style\b[^>]*>/g) ?? [];
		expect(styleTags.length).toBeGreaterThan(0);
		for (const tag of styleTags) {
			expect(tag).toBe('<style nonce="checkout-csp-nonce">');
		}
		const checkoutTagsWithStyle =
			markup.match(/<[^>]*class="[^"]*senly-checkout[^"]*"[^>]*\sstyle=/g) ??
			[];
		expect(checkoutTagsWithStyle).toEqual([]);
	});

	it("never shows the success receipt from a bare status prop when client is present", () => {
		const client = createCheckoutClient({
			transport,
			initialPaymentOptions: { currency: "KES", options: OPTIONS },
		});
		const markup = renderToString(
			<Checkout
				merchant={{ name: "Senly Hono" }}
				product={{ name: "Pro" }}
				price="KES 1,500"
				total="KES 1,500"
				status="succeeded"
				client={client}
			/>,
		);
		client.destroy();

		expect(markup).toContain('data-status="idle"');
		expect(markup).not.toContain('data-status="succeeded"');
		expect(markup).not.toContain("senly-checkout__success");
		expect(markup).not.toContain("Payment successful");
	});

	it("shows a loading state, never the host's price, until the server sends totals", () => {
		const markup = render(false);
		expect(markup).toContain("Loading the order total.");
		expect(markup).toContain('aria-busy="true"');
		expect(markup).not.toContain("KES 1,500");
		expect(markup).not.toContain("senly-checkout__price-value");
	});

	it("shows only the server's totals and adds host images by price id", () => {
		const client = createCheckoutClient({
			transport,
			initialPaymentOptions: {
				currency: "KES",
				options: OPTIONS,
				totals: TOTALS,
			},
		});
		const markup = renderToString(
			<Checkout
				client={client}
				price="KES 9,999"
				total="KES 9,999"
				lineItemImages={{ price_pro: <img alt="Pro art" src="/pro.png" /> }}
				discount={{ code: "LAUNCH20", amount: "KES 777" }}
			/>,
		);
		client.destroy();

		expect(markup).toContain("Field guide");
		expect(markup).toContain('alt="Pro art"');
		expect(markup).not.toContain("KES 9,999");
		expect(markup).toContain("LAUNCH20");
		expect(markup).not.toContain("KES 777");
		expect(markup).not.toContain("Loading the order total.");
		expect(markup).not.toContain("senly-checkout__merchant");
	});

	it("says the total is unavailable when options load without totals", async () => {
		const client = createCheckoutClient({
			transport: {
				...transport,
				paymentOptions: async () => {
					throw new Error("offline");
				},
			},
		});
		await vi.waitFor(() =>
			expect(client.getSnapshot().options.status).toBe("error"),
		);
		const markup = renderToString(
			<Checkout client={client} price="KES 1,500" total="KES 1,500" />,
		);
		client.destroy();

		expect(markup).toContain("The order total is not available right now.");
		expect(markup).not.toContain("KES 1,500");
	});
});
