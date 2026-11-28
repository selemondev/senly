import { CHECKOUT_DEFAULTS, checkoutMethodLabel } from "@senly/billing-core";

export interface DemoCheckoutPriceSpec {
	readonly key: "usd-only" | "kes-usd";
	readonly title: string;
	readonly productName: string;
	readonly currency: "USD" | "KES";
	readonly unitAmount: number;
	readonly currencyOptions?: Readonly<
		Record<string, { readonly unit_amount: number }>
	>;
}

export const DEMO_CHECKOUT_USD_PRICE_SPEC: DemoCheckoutPriceSpec = {
	key: "usd-only",
	title: "USD-only invoice (Stablecoins)",
	productName: "Demo USD Plan",
	currency: "USD",
	unitAmount: 775,
};

export const DEMO_CHECKOUT_KES_USD_PRICE_SPEC: DemoCheckoutPriceSpec = {
	key: "kes-usd",
	title: "KES with USD option (Stablecoins (USD))",
	productName: "Demo KES + USD Plan",
	currency: "KES",
	unitAmount: 100_000,
	currencyOptions: {
		USD: { unit_amount: 775 },
	},
};

export interface DemoPaymentOptionGroup {
	readonly type: "mobile_money" | "stablecoin";
	readonly currency: string;
	readonly networks: readonly {
		readonly id: string;
		readonly name: string;
		readonly assets?: readonly {
			readonly symbol: string;
			readonly asset_id: string;
			readonly decimals: number;
		}[];
	}[];
}

export interface DemoCheckoutScenario {
	readonly key: DemoCheckoutPriceSpec["key"];
	readonly title: string;
	readonly priceId: string;
	readonly sessionId: string;
	readonly publicToken: string;
	readonly currency: string;
	readonly alternateCurrencies: readonly string[];
	readonly paymentOptions: readonly DemoPaymentOptionGroup[];
	readonly methodLabels: readonly string[];
}

export interface DemoBillingSurface {
	readonly products: {
		create(input: {
			readonly name: string;
			readonly description?: string;
		}): Promise<{ readonly id: string }>;
	};
	readonly prices: {
		create(input: {
			readonly product_id: string;
			readonly currency: string;
			readonly unit_amount: number;
			readonly type: "ONE_TIME";
			readonly currency_options?: Readonly<
				Record<string, { readonly unit_amount: number }>
			>;
		}): Promise<{ readonly id: string }>;
	};
	readonly checkoutSessions: {
		create(input: {
			readonly mode: "PAYMENT";
			readonly customer_email: string;
			readonly customer_name?: string;
			readonly line_items: readonly {
				readonly price_id: string;
				readonly quantity: number;
			}[];
			readonly success_url: string;
			readonly cancel_url: string;
		}): Promise<{
			readonly id: string;
			readonly public_token: string | null;
			readonly currency: string;
			readonly alternate_currencies: readonly string[];
		}>;
	};
	handler(request: Request): Promise<Response>;
}

export interface SeededDemoPrices {
	readonly usdOnlyPriceId: string;
	readonly kesUsdPriceId: string;
}

export const seedDemoCheckoutPrices = async (
	billing: Pick<DemoBillingSurface, "products" | "prices">,
): Promise<SeededDemoPrices> => {
	const usdProduct = await billing.products.create({
		name: DEMO_CHECKOUT_USD_PRICE_SPEC.productName,
		description: "Seeded USD-only demo product",
	});
	const usdPrice = await billing.prices.create({
		product_id: usdProduct.id,
		currency: DEMO_CHECKOUT_USD_PRICE_SPEC.currency,
		unit_amount: DEMO_CHECKOUT_USD_PRICE_SPEC.unitAmount,
		type: "ONE_TIME",
	});

	const kesProduct = await billing.products.create({
		name: DEMO_CHECKOUT_KES_USD_PRICE_SPEC.productName,
		description: "Seeded KES + USD currency_options demo product",
	});
	const kesPrice = await billing.prices.create({
		product_id: kesProduct.id,
		currency: DEMO_CHECKOUT_KES_USD_PRICE_SPEC.currency,
		unit_amount: DEMO_CHECKOUT_KES_USD_PRICE_SPEC.unitAmount,
		type: "ONE_TIME",
		currency_options: DEMO_CHECKOUT_KES_USD_PRICE_SPEC.currencyOptions,
	});

	return {
		usdOnlyPriceId: usdPrice.id,
		kesUsdPriceId: kesPrice.id,
	};
};

export const methodLabelsForPaymentOptions = (
	options: readonly DemoPaymentOptionGroup[],
): string[] => {
	const methods = options.map((group) => ({
		label:
			group.type === "stablecoin"
				? CHECKOUT_DEFAULTS.stablecoinLabel
				: CHECKOUT_DEFAULTS.mobileMoneyLabel,
		currency: group.currency,
	}));
	return methods.map((method) => checkoutMethodLabel(method, methods));
};

const escapeHtml = (value: string): string =>
	value
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;");

const renderDemoHtml = (
	scenarios: readonly DemoCheckoutScenario[],
	checkoutURL: string,
	basePath: string,
): string => {
	const cards = scenarios
		.map((scenario) => {
			const rows = scenario.methodLabels
				.map(
					(label) =>
						`<li class="senly-checkout__method"><span class="senly-checkout__method-label">${escapeHtml(label)}</span></li>`,
				)
				.join("");
			return `<section data-scenario="${escapeHtml(scenario.key)}">
	<h2>${escapeHtml(scenario.title)}</h2>
	<p>Session: <code>${escapeHtml(scenario.publicToken)}</code> (${escapeHtml(scenario.currency)})</p>
	<ul class="senly-checkout__methods">${rows}</ul>
	<a href="${escapeHtml(`${checkoutURL}/react?${new URLSearchParams({ apiURL: basePath, token: scenario.publicToken })}`)}">Pay in Checkout</a>
</section>`;
		})
		.join("\n");

	return `<!doctype html>
<html lang="en">
<head>
	<meta charset="utf-8" />
	<title>Senly Demo Checkout</title>
</head>
<body>
	<main>
		<h1>Senly Demo Checkout</h1>
		${cards}
	</main>
</body>
</html>`;
};

const fetchPaymentOptions = async (
	billing: Pick<DemoBillingSurface, "handler">,
	origin: string,
	basePath: string,
	publicToken: string,
): Promise<readonly DemoPaymentOptionGroup[]> => {
	const url = `${origin}${basePath}/checkout/sessions/public/${encodeURIComponent(publicToken)}/payment_options`;
	const response = await billing.handler(new Request(url, { method: "GET" }));
	if (!response.ok) return [];
	// SAFETY: public payment_options endpoint returns `{ object: "payment_options", options: DemoPaymentOptionGroup[] }`.
	const body = (await response.json()) as {
		options?: readonly DemoPaymentOptionGroup[];
	};
	return Array.isArray(body.options) ? body.options : [];
};

export const createDemoCheckoutHandler = (input: {
	readonly billing: DemoBillingSurface;
	readonly basePath?: string;
	readonly seededPrices?: SeededDemoPrices;
	readonly checkoutURL?: string;
}): ((request: Request) => Promise<Response>) => {
	const basePath = (input.basePath ?? "/api/billing").replace(/\/+$/, "");
	const checkoutURL = (input.checkoutURL ?? "http://127.0.0.1:4310").replace(
		/\/+$/,
		"",
	);
	let pricesPromise: Promise<SeededDemoPrices> | null = input.seededPrices
		? Promise.resolve(input.seededPrices)
		: null;

	const ensurePrices = (): Promise<SeededDemoPrices> => {
		if (pricesPromise === null) {
			pricesPromise = seedDemoCheckoutPrices(input.billing).catch((error) => {
				pricesPromise = null;
				throw error;
			});
		}
		return pricesPromise;
	};

	const buildScenario = async (
		spec: DemoCheckoutPriceSpec,
		priceId: string,
		origin: string,
	): Promise<DemoCheckoutScenario> => {
		const session = await input.billing.checkoutSessions.create({
			mode: "PAYMENT",
			customer_email: `demo-${spec.key}@example.com`,
			customer_name: "Demo Buyer",
			line_items: [{ price_id: priceId, quantity: 1 }],
			success_url: "/demo/checkout?paid=1",
			cancel_url: "/demo/checkout?canceled=1",
		});
		const publicToken = session.public_token ?? "";
		const paymentOptions = publicToken
			? await fetchPaymentOptions(input.billing, origin, basePath, publicToken)
			: [];
		return {
			key: spec.key,
			title: spec.title,
			priceId,
			sessionId: session.id,
			publicToken,
			currency: session.currency,
			alternateCurrencies: session.alternate_currencies,
			paymentOptions,
			methodLabels: methodLabelsForPaymentOptions(paymentOptions),
		};
	};

	return async (request: Request): Promise<Response> => {
		const url = new URL(request.url);
		if (url.pathname.startsWith(`${basePath}/`) || url.pathname === basePath) {
			return input.billing.handler(request);
		}
		if (
			request.method === "GET" &&
			(url.pathname === "/demo/checkout" ||
				url.pathname === "/demo/checkout/sessions")
		) {
			const prices = await ensurePrices();
			const selected = url.searchParams.get("scenario");
			const specs: readonly {
				readonly spec: DemoCheckoutPriceSpec;
				readonly priceId: string;
			}[] = [
				{
					spec: DEMO_CHECKOUT_USD_PRICE_SPEC,
					priceId: prices.usdOnlyPriceId,
				},
				{
					spec: DEMO_CHECKOUT_KES_USD_PRICE_SPEC,
					priceId: prices.kesUsdPriceId,
				},
			];
			const chosen =
				selected === "usd-only" || selected === "kes-usd"
					? specs.filter((entry) => entry.spec.key === selected)
					: specs;
			const scenarios: DemoCheckoutScenario[] = [];
			for (const entry of chosen) {
				scenarios.push(
					await buildScenario(entry.spec, entry.priceId, url.origin),
				);
			}
			if (url.pathname === "/demo/checkout/sessions") {
				return Response.json({ scenarios });
			}
			return new Response(renderDemoHtml(scenarios, checkoutURL, basePath), {
				status: 200,
				headers: {
					"content-type": "text/html; charset=utf-8",
					"cache-control": "no-store",
				},
			});
		}
		return new Response("Not Found", { status: 404 });
	};
};

if (import.meta.main) {
	const { createServer } = await import("node:http");
	const { shared } = await import("@senly/core");
	const { senly } = await import("./senly");
	const port = Number(process.env.PORT ?? "3000");
	const toCurrency = (code: string) =>
		code === "USD" ? shared.Currency.USD : shared.Currency.KES;
	const billing: DemoBillingSurface = {
		products: {
			create: async (input) => {
				const created = await senly.products.create(input);
				return { id: created.id };
			},
		},
		prices: {
			create: async (input) => {
				let currencyOptions:
					| Partial<
							Record<
								typeof shared.Currency.USD | typeof shared.Currency.KES,
								{ unit_amount: number }
							>
					  >
					| undefined;
				if (input.currency_options !== undefined) {
					const options: Partial<
						Record<
							typeof shared.Currency.USD | typeof shared.Currency.KES,
							{ unit_amount: number }
						>
					> = {};
					if (input.currency_options.USD !== undefined) {
						options[shared.Currency.USD] = {
							unit_amount: input.currency_options.USD.unit_amount,
						};
					}
					if (input.currency_options.KES !== undefined) {
						options[shared.Currency.KES] = {
							unit_amount: input.currency_options.KES.unit_amount,
						};
					}
					currencyOptions = options;
				}
				const created = await senly.prices.create({
					product_id: input.product_id,
					currency: toCurrency(input.currency),
					unit_amount: input.unit_amount,
					type: shared.Price.ONE_TIME,
					currency_options: currencyOptions,
				});
				return { id: created.id };
			},
		},
		checkoutSessions: {
			create: async (input) => {
				const created = await senly.checkout.sessions.create(
					{
						mode: shared.CheckoutSessionMode.PAYMENT,
						customer_email: input.customer_email,
						customer_name: input.customer_name,
						line_items: [...input.line_items],
						success_url: input.success_url,
						cancel_url: input.cancel_url,
					},
					{ idempotencyKey: crypto.randomUUID() },
				);
				return {
					id: created.id,
					public_token: created.public_token ?? null,
					currency: created.currency,
					alternate_currencies: created.alternate_currencies ?? [],
				};
			},
		},
		handler: (request) => senly.handler(request),
	};
	const handler = createDemoCheckoutHandler({
		billing,
		checkoutURL: process.env.SENLY_CHECKOUT_FIXTURE_URL,
	});
	const server = createServer(async (req, res) => {
		try {
			const host = req.headers.host ?? `127.0.0.1:${port}`;
			const url = new URL(req.url ?? "/", `http://${host}`);
			const headers = new Headers();
			for (const [key, value] of Object.entries(req.headers)) {
				if (value === undefined) continue;
				if (Array.isArray(value)) {
					for (const item of value) headers.append(key, item);
				} else {
					headers.set(key, value);
				}
			}
			const method = req.method ?? "GET";
			let body: Uint8Array<ArrayBuffer> | undefined;
			if (method !== "GET" && method !== "HEAD") {
				const chunks: Buffer[] = [];
				for await (const chunk of req) {
					chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
				}
				if (chunks.length > 0) {
					const joined = Buffer.concat(chunks);
					body = new Uint8Array(joined.byteLength);
					body.set(joined);
				}
			}
			const request = new Request(url, {
				method,
				headers,
				body,
			});
			const response = await handler(request);
			res.statusCode = response.status;
			response.headers.forEach((value, key) => {
				res.setHeader(key, value);
			});
			res.end(Buffer.from(await response.arrayBuffer()));
		} catch (error) {
			if (!res.headersSent) {
				res.statusCode = 500;
				res.setHeader("content-type", "application/json; charset=utf-8");
				res.end(
					JSON.stringify({
						error: error instanceof Error ? error.message : String(error),
					}),
				);
			} else if (!res.writableEnded) {
				res.end();
			}
		}
	});
	server.listen(port, "127.0.0.1", () => {
		console.log(
			`Demo checkout listening on http://127.0.0.1:${port}/demo/checkout`,
		);
	});
}
