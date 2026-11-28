import { describe, expect, it } from "vitest";

import {
	createDemoCheckoutHandler,
	type DemoBillingSurface,
	type DemoPaymentOptionGroup,
} from "./demo-checkout";

const createFakeBilling = (): DemoBillingSurface => {
	let productSeq = 0;
	let priceSeq = 0;
	let sessionSeq = 0;
	const prices = new Map<
		string,
		{ currency: string; alternateCurrencies: string[] }
	>();
	const sessions = new Map<
		string,
		{ currency: string; alternateCurrencies: string[] }
	>();

	return {
		products: {
			create: async () => {
				productSeq += 1;
				return { id: `prod_${productSeq}` };
			},
		},
		prices: {
			create: async (input) => {
				priceSeq += 1;
				const id = `price_${priceSeq}`;
				prices.set(id, {
					currency: input.currency,
					alternateCurrencies: Object.keys(input.currency_options ?? {}),
				});
				return { id };
			},
		},
		checkoutSessions: {
			create: async (input) => {
				sessionSeq += 1;
				const price = prices.get(input.line_items[0]!.price_id)!;
				const token = `cs_pub_demo_${sessionSeq}`;
				sessions.set(token, price);
				return {
					id: `cs_demo_${sessionSeq}`,
					public_token: token,
					currency: price.currency,
					alternate_currencies: price.alternateCurrencies,
				};
			},
		},
		handler: async (request) => {
			const url = new URL(request.url);
			const match =
				/^\/api\/billing\/checkout\/sessions\/public\/([^/]+)\/payment_options$/.exec(
					url.pathname,
				);
			if (!match) return new Response("Not Found", { status: 404 });
			const session = sessions.get(decodeURIComponent(match[1]!));
			if (!session) return new Response("Not Found", { status: 404 });
			const currencies = [session.currency, ...session.alternateCurrencies];
			const paymentOptions: DemoPaymentOptionGroup[] = [];
			if (currencies.includes("KES")) {
				paymentOptions.push({
					type: "mobile_money",
					currency: "KES",
					networks: [{ id: "mpesa", name: "M-PESA" }],
				});
			}
			if (currencies.includes("USD")) {
				paymentOptions.push({
					type: "stablecoin",
					currency: "USD",
					networks: [
						{
							id: "eip155:31337",
							name: "Local EVM",
							assets: [
								{
									symbol: "USDC",
									asset_id:
										"eip155:31337/erc20:0x5fbdb2315678afecb367f032d93f642f64180aa3",
									decimals: 6,
								},
							],
						},
					],
				});
			}
			return Response.json({
				object: "payment_options",
				currency: session.currency,
				amount_subtotal: 0,
				amount_discount: 0,
				amount_tax: 0,
				amount_total: 0,
				line_items: [],
				options: paymentOptions,
			});
		},
	};
};

describe("studio-fixture /demo/checkout", () => {
	it("seeds a USD-only price reaching 'Stablecoins' and a KES+USD price reaching 'Stablecoins (USD)'", async () => {
		const handler = createDemoCheckoutHandler({
			billing: createFakeBilling(),
		});

		const htmlResponse = await handler(
			new Request("http://127.0.0.1:3000/demo/checkout"),
		);
		expect(htmlResponse.status).toBe(200);
		const html = await htmlResponse.text();
		expect(html).toContain(">Stablecoins<");
		expect(html).toContain(">Stablecoins (USD)<");
		expect(html).toContain(">Mobile money (KES)<");
		expect(html).toContain(
			'<a href="http://127.0.0.1:4310/react?apiURL=%2Fapi%2Fbilling&amp;token=cs_pub_demo_1">Pay in Checkout</a>',
		);

		const jsonResponse = await handler(
			new Request("http://127.0.0.1:3000/demo/checkout/sessions"),
		);
		expect(jsonResponse.status).toBe(200);
		// SAFETY: GET /demo/checkout/sessions returns a JSON object with a scenarios array.
		const body = (await jsonResponse.json()) as {
			scenarios: {
				key: string;
				currency: string;
				alternateCurrencies: string[];
				methodLabels: string[];
			}[];
		};
		expect(body.scenarios).toEqual([
			expect.objectContaining({
				key: "usd-only",
				currency: "USD",
				alternateCurrencies: [],
				methodLabels: ["Stablecoins"],
			}),
			expect.objectContaining({
				key: "kes-usd",
				currency: "KES",
				alternateCurrencies: ["USD"],
				methodLabels: ["Mobile money (KES)", "Stablecoins (USD)"],
			}),
		]);
	});

	it("clears the cached seeding promise after a transient failure so a retry succeeds", async () => {
		const base = createFakeBilling();
		let failOnce = true;
		const billing: DemoBillingSurface = {
			...base,
			products: {
				create: async (input) => {
					if (failOnce) {
						failOnce = false;
						throw new Error("transient db error");
					}
					return base.products.create(input);
				},
			},
		};
		const handler = createDemoCheckoutHandler({ billing });

		await expect(
			handler(new Request("http://127.0.0.1:3000/demo/checkout")),
		).rejects.toThrow("transient db error");

		const recovered = await handler(
			new Request("http://127.0.0.1:3000/demo/checkout"),
		);
		expect(recovered.status).toBe(200);
		const html = await recovered.text();
		expect(html).toContain(">Stablecoins<");
		expect(html).toContain(">Stablecoins (USD)<");
	});
});
