// @vitest-environment node
import {
	type CheckoutPaymentOption,
	type CheckoutTransport,
	createCheckoutClient,
} from "@senly/billing-core";
import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";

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

function render(initial: boolean): string {
	const client = createCheckoutClient({
		transport,
		...(initial
			? { initialPaymentOptions: { currency: "KES", options: OPTIONS } }
			: {}),
	});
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
});
