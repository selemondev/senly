import { readFileSync } from "node:fs";

import { listApiVersions } from "@senly/core/openapi";
import { expect, it } from "vitest";
import { z } from "zod";

import { localizeExample, renderExample } from "../scripts/regional-examples";
import {
	exampleFor,
	examples,
	exampleVersion,
	exampleRoutes,
} from "../src/lib/regional-examples";
import worker from "../worker";

it.each([
	["US", "USD", 1500],
	["KE", "KES", 150000],
	["IN", "INR", 120000],
	["NG", "NGN", 1500000],
	["GB", "GBP", 1200],
	["DE", "EUR", 1400],
	["FR", "EUR", 1400],
	["XX", "USD", 1500],
	[null, "USD", 1500],
])(
	"selects an independent catalog price for %s",
	(country, currency, amount) => {
		expect(exampleFor(country)).toMatchObject({ currency, amount });
	},
);

it("uses separate currency options and leaves fixed references alone", () => {
	const text =
		"USD 15.00 or EUR 14.00, USDC and USDT as USD at 1:1. Daraja KES 1,500.00. HTTP 400. /orders/1500";
	expect(localizeExample(text, exampleFor("DE"))).toBe(
		"EUR 14.00 or USD 15.00, USDC and USDT as USD at 1:1. Daraja KES 1,500.00. HTTP 400. /orders/1500",
	);
});

it("keeps the two-seat subtotal, credit, fee and code consistent", () => {
	const text =
		'USD 30.00 `3000` USD 10.00 USD 15.40 money(1500, "USD") money(1400, "EUR")';
	expect(localizeExample(text, exampleFor("KE"))).toBe(
		'KES 3,000.00 `300000` KES 1,495.00 KES 1,500.40 money(150000, "KES") money(1500, "USD")',
	);
	for (const example of examples) {
		expect(localizeExample('unit_amount: 1500, currency: "USD"', example)).toBe(
			`unit_amount: ${example.amount}, currency: "${example.currency}"`,
		);
	}
});

it("routes the current API version through Cloudflare before serving static assets", () => {
	expect(exampleVersion).toBe(listApiVersions().current);
	const config = Bun.JSONC.parse(
		readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8"),
	);
	const { run_worker_first: patterns } = z
		.object({ assets: z.object({ run_worker_first: z.array(z.string()) }) })
		.parse(config).assets;
	for (const path of exampleRoutes().keys()) {
		expect(
			patterns.some((pattern) =>
				pattern.endsWith("*")
					? path.startsWith(pattern.slice(0, -1))
					: path === pattern,
			),
		).toBe(true);
	}
});

function request(path: string, country?: string, accept = "text/html") {
	const request = Object.assign(
		new Request("https://senly.dev" + path, {
			headers: { Accept: accept, "CF-IPCountry": "NG", Cookie: "currency=NGN" },
		}),
		{ cf: { country } },
	);
	return worker.fetch(request, {
		ASSETS: {
			async fetch(asset) {
				return new Response(new URL(asset.url).pathname);
			},
		},
	});
}

it.each(["/docs", `/docs/${exampleVersion}`])(
	"routes HTML, navigation and Markdown together under %s",
	async (root) => {
		for (const topic of ["catalog", "concepts", "concepts/money"]) {
			const page = root + "/" + topic;
			for (const [path, type] of [
				[page, "text/html"],
				[page + ".md", "text/markdown"],
				["/RSC/R" + page + ".txt", "text/plain"],
			] as const) {
				const result = await request(path, "KE");
				expect(await result.text()).toBe("/_examples/KES" + path + ".txt");
				expect(result.headers.get("Content-Type")).toContain(type);
				expect(result.headers.get("Cache-Control")).toBe("private, no-store");
				expect(await (await request(path, "US")).text()).toBe(
					"/_examples/USD" + path + ".txt",
				);
			}
			const markdown = await request(page, "GB", "text/markdown");
			expect(markdown.headers.get("Vary")).toContain("Accept");
			expect(await markdown.text()).toBe("/_examples/GBP" + page + ".md.txt");
		}
	},
);

it("ignores browser overrides and leaves other pages and historical guides unchanged", async () => {
	expect(await (await request("/docs/catalog?currency=NGN")).text()).toBe(
		"/_examples/USD/docs/catalog.txt",
	);
	for (const path of [
		"/docs/2026-11-26/catalog",
		"/docs/concepts/events",
		"/docs/catalog.webp",
		"/docs/payments/daraja",
		"/docs/sandbox",
		"/docs/cli/phone-payments",
		"/docs/x402",
	]) {
		const response = await request(path, "IN");
		expect(await response.text()).toBe(path);
		expect(response.headers.has("Cache-Control")).toBe(false);
	}
	expect((await request("/_examples/INR/docs/catalog.txt", "IN")).status).toBe(
		404,
	);
});

it("preserves unrelated amounts and the stablecoin unit in prose", () => {
	const text =
		"A USD balance, EUR 99.00, USD 15.01, USDT as USD at 1:1, HTTP 400 and /orders/1500.";
	expect(localizeExample(text, exampleFor("GB"))).toBe(text);
});

it("keeps per-currency caps, card limits and supported currencies distinct", () => {
	const us = exampleFor("US");
	const gb = exampleFor("GB");
	expect(
		renderExample("KES=50000 USD=4000", "mcp/installation", "pair", us),
	).toBe("USD=50000 EUR=4000");
	expect(
		renderExample(
			"KES 2,000. Minimum NGN 100 for naira or KES 10 for shillings.",
			"payments/refunds",
			"mixed",
			gb,
		),
	).toBe("GBP 2,000. Minimum NGN 100 for naira or KES 10 for shillings.");
	expect(
		renderExample(
			"NGN, GHS, KES, ZAR, USD, XOF. KES 1,500 `150000` `KES`",
			"payments/paystack",
			"provider",
			us,
		),
	).toBe("NGN, GHS, KES, ZAR, USD, XOF. USD 15.00 `1500` `USD`");
	expect(
		renderExample("USD, EUR or GBP. USD 20", "payments/stripe", "provider", gb),
	).toBe("USD, EUR or GBP. GBP 20");
	expect(
		renderExample("USD 20", "payments/stripe", "provider", exampleFor("IN")),
	).toBe("USD 20");
});

it("localizes API amounts without touching schema values, tooltips or provider metadata", () => {
	const source = String.raw`{"children":"USD"} {"children":" \"USD\""} {"children":" \"KES\""}`;
	const options = String.raw`{"children":" \"USD\""}],["$","span",null,{"children":" |"}]`;
	const meta = "Take USD, EUR and GBP card payments";
	const result = renderExample(
		[source, options, meta].join("\n"),
		"api/checkout-sessions",
		"api",
		exampleFor("IN"),
	);
	expect(result).toBe(
		[
			String.raw`{"children":"USD"} {"children":" \"INR\""} {"children":" \"USD\""}`,
			options,
			meta,
		].join("\n"),
	);
	expect(
		renderExample(
			'# Customers\n{"USD": 1200, "KES": 150000}',
			"api/customers",
			"api",
			exampleFor("KE"),
		),
	).toBe('# Customers\n{"KES": 1200, "USD": 150000}');
});

it("uses the same plan for upgrades, half a billing cycle and receipts", () => {
	for (const region of examples) {
		const price = renderExample("USD 15.00", "sms", "price", region);
		const charges = renderExample(
			"USD 15.00 USD 30.00 USD 7.50",
			"subscriptions",
			"plan",
			region,
		);
		expect(charges.startsWith(price + " ")).toBe(true);
		const amounts = Array.from(
			charges.matchAll(/([A-Z]{3}) ([\d,.]+)/g),
			(m) => [m[1], Number(m[2]?.replaceAll(",", "")) * 100],
		);
		expect(amounts).toEqual([
			[region.currency, region.amount],
			[region.currency, region.amount * 2],
			[region.currency, region.amount / 2],
		]);
	}
});
it("serves the same localized export on both full Markdown URLs", async () => {
	for (const path of [
		"/llms-full.txt",
		`/docs/${exampleVersion}/llms-full.txt`,
	]) {
		const response = await request(path, "NG");
		expect(await response.text()).toBe("/_examples/NGN" + path + ".txt");
	}
});

it("keeps the second price under its own key in multiline catalog examples", () => {
	const prices =
		'currency: "USD",\n\tcurrency_options: {\n\t\tEUR: { unit_amount: 1400 },\n\t}';
	expect(renderExample(prices, "basic-usage", "plan", exampleFor("DE"))).toBe(
		'currency: "EUR",\n\tcurrency_options: {\n\t\tUSD: { unit_amount: 1500 },\n\t}',
	);
});

it("uses the catalog prices in previews and keeps the USD stablecoin option distinct", () => {
	const plan = "KES 1,500 a month with a USD 11.50 option";
	expect(
		renderExample(plan, "payments/tron", "stablecoin", exampleFor("US")),
	).toBe("EUR 14.00 a month with a USD 15.00 option");
	const india = exampleFor("IN");
	expect(renderExample(plan, "payments/solana", "stablecoin", india)).toBe(
		"INR 1,200.00 a month with a USD 15.00 option",
	);
	expect(
		renderExample(
			"Pro Monthly (USD 15.00 per month)",
			"senly-ui/components/hover-card",
			"preview",
			india,
		),
	).toBe("Pro Monthly (INR 1,200.00 per month)");
});

it("keeps policy examples readable in Markdown and HTML", () => {
	expect(
		renderExample(
			"A `USD` cap and an <code>EUR</code> refund",
			"mcp/policy-and-proxy",
			"dollar",
			exampleFor("IN"),
		),
	).toBe("An `INR` cap and a <code>USD</code> refund");
});

it("keeps the API price request and response consistent without resizing the social image", () => {
	const india = exampleFor("IN");
	const page =
		'# Prices\n{ currency: "KES", unit_amount: 150000 }\n{ "unit_amount": 1200, "currency": "USD" }';
	expect(renderExample(page, "api/prices", "api", india)).toBe(
		'# Prices\n{ currency: "INR", unit_amount: 120000 }\n{ "unit_amount": 120000, "currency": "INR" }',
	);
	expect(
		renderExample(
			'<meta property="og:image:width" content="1200"><span> 1200</span>',
			"api/prices",
			"api",
			india,
		),
	).toBe('<meta property="og:image:width" content="1200"><span> 120000</span>');
});

it("keeps the home page and client navigation in the same Cloudflare region", async () => {
	for (const country of ["KE", "CA", "NG", "GB", "IN", "DE", undefined]) {
		const { currency } = exampleFor(country);
		for (const [path, asset, type] of [
			["/", "index.txt", "text/html"],
			["/RSC/R/_root.txt", "RSC/R/_root.txt.txt", "text/plain"],
		] as const) {
			const response = await request(path, country);
			expect(await response.text()).toBe(
				"/_examples/" + currency + "/" + asset,
			);
			expect(response.headers.get("Content-Type")).toContain(type);
			expect(response.headers.get("Cache-Control")).toBe("private, no-store");
		}
	}
});
