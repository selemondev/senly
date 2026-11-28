// @vitest-environment node
import {
	type CheckoutPaymentOption,
	type CheckoutTransport,
	createCheckoutClient,
} from "@senly/billing-core";
import { render as renderServer } from "svelte/server";
import { describe, expect, it } from "vitest";

import Checkout from "../../src/components/checkout/Checkout.svelte";

const OPTIONS: readonly CheckoutPaymentOption[] = [
	{
		type: "mobile_money",
		currency: "KES",
		networks: [{ id: "mpesa", name: "M-Pesa", payWithReference: false }],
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

function render(initial: boolean): string {
	const client = createCheckoutClient({
		transport,
		...(initial
			? { initialPaymentOptions: { currency: "KES", options: OPTIONS } }
			: {}),
	});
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
			initialPaymentOptions: { currency: "KES", options: OPTIONS },
		});
		const { body } = renderServer(Checkout, {
			props: {
				merchant: { name: "Senly Hono" },
				product: { name: "Pro" },
				price: 1500,
				total: 1500,
				format: {
					style: "currency",
					currency: "KES",
					maximumFractionDigits: 0,
				},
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
