export const examples = [
	{ currency: "USD", amount: 1500, countries: ["US"] },
	{ currency: "KES", amount: 150000, countries: ["KE"] },
	{ currency: "NGN", amount: 1500000, countries: ["NG"] },
	{ currency: "GBP", amount: 1200, countries: ["GB"] },
	{ currency: "INR", amount: 120000, countries: ["IN"] },
	{
		currency: "EUR",
		amount: 1400,
		countries: [
			"AT",
			"BE",
			"BG",
			"CY",
			"DE",
			"EE",
			"ES",
			"FI",
			"FR",
			"GR",
			"HR",
			"IE",
			"IT",
			"LT",
			"LU",
			"LV",
			"MT",
			"NL",
			"PT",
			"SI",
			"SK",
		],
	},
] as const;

export type Example = (typeof examples)[number];

const byCountry = new Map<string, Example>(
	examples.flatMap((example) =>
		example.countries.map((country) => [country, example] as const),
	),
);

export function exampleFor(country?: string | null) {
	return byCountry.get(country ?? "") ?? examples[0];
}

export const exampleVersion = "2026-12-27";

const groups = [
	[
		"plan",
		[
			"basic-usage",
			"catalog",
			"concepts",
			"concepts/money",
			"subscriptions",
			"subscriptions/billing-periods",
		],
	],
	["price", ["sms", "checkout", "payment-links"]],
	[
		"primary",
		[
			"api",
			"catalog/promotion-codes",
			"concepts/idempotency",
			"credit-notes",
			"invoices",
			"mcp/billing-operations",
			"payments/custom-provider",
			"payments/provider-api",
			"plugins/best-practices/common-mistakes",
			"plugins/guides/custom-line-tax",
			"ui",
			"ui/pricing-table",
		],
	],
	[
		"pair",
		[
			"mcp/installation",
			"metering",
			"plugins/best-practices/release-checklist",
			"plugins/best-practices/rules",
			"schema/expressions/lists",
			"tax",
			"ui/customer-portal",
		],
	],
	[
		"dollar",
		[
			"cli/ai",
			"cli/listen",
			"concepts/customers",
			"concepts/pagination",
			"email/nodemailer",
			"mcp/policy-and-proxy",
			"schema/guides/migrations",
			"schema/modifiers/defaults",
		],
	],
	[
		"stablecoin",
		[
			"agents",
			"catalog/price-tiers",
			"customer-balance",
			"glossary",
			"schema/columns/numbers",
			"schema/reference/request-schemas",
			"agents/policies",
			"agents/quotes",
			"payments/solana",
			"payments/tron",
		],
	],
	["provider", ["payments/stripe", "payments/paystack"]],
	[
		"mixed",
		[
			"configuration",
			"concepts/architecture",
			"payments/refunds",
			"test-clocks",
		],
	],
	[
		"api",
		[
			"agents",
			"checkout-sessions",
			"credit-notes",
			"customer-balance-transactions",
			"customer-portal",
			"customers",
			"discounts",
			"invoice-items",
			"invoices",
			"ledger",
			"operator-approvals",
			"pay",
			"payment-intents",
			"payment-links",
			"payment-receipts",
			"payouts",
			"prices",
			"products",
			"refunds",
			"reports",
			"subscription-items",
			"subscriptions",
			"webhook-events/agents-and-operations",
			"webhook-events/catalog-and-subscriptions",
			"webhook-events/customers-and-access",
			"webhook-events/invoices-and-ledger",
			"webhook-events/payments-and-checkout",
			"webhook-events/refunds-and-payouts",
		].map((name) => "api/" + name),
	],
	[
		"preview",
		[
			"accordion",
			"avatar",
			"card",
			"carousel",
			"chart",
			"collapsible",
			"combobox",
			"dialog",
			"drawer",
			"dropdown-menu",
			"hover-card",
			"input-group",
			"menubar",
			"popover",
			"radio-group",
			"select",
			"separator",
			"sheet",
			"table",
			"tabs",
			"toast",
		].map((name) => "senly-ui/components/" + name),
	],
] as const;
export type ExampleGroup = (typeof groups)[number][0];

type Route = {
	file: string;
	type: string;
	topic: string;
	group: ExampleGroup | "home" | "export";
};

export function exampleRoutes() {
	const routes = new Map<string, Route>();
	routes.set("/", {
		file: "/index.html",
		type: "text/html",
		topic: "",
		group: "home",
	});
	const homeData = "/RSC/R/_root.txt";
	routes.set(homeData, {
		file: homeData,
		type: "text/plain",
		topic: "",
		group: "home",
	});
	for (const base of ["/docs", `/docs/${exampleVersion}`]) {
		for (const [group, topics] of groups) {
			for (const topic of topics) {
				const path = base + "/" + topic;
				const page = { topic, group };
				routes.set(path, {
					...page,
					file: path + "/index.html",
					type: "text/html",
				});
				routes.set(path + ".md", {
					...page,
					file: path + ".md",
					type: "text/markdown",
				});
				const data = "/RSC/R" + path + ".txt";
				routes.set(data, { ...page, file: data, type: "text/plain" });
			}
		}
	}
	for (const file of [
		"/llms-full.txt",
		`/docs/${exampleVersion}/llms-full.txt`,
	]) {
		routes.set(file, { topic: "", file, group: "export", type: "text/plain" });
	}
	return routes;
}

export function examplePath(currency: Example["currency"], path: string) {
	return `/_examples/${currency}${path === "/" ? "/index" : path}.txt`;
}
