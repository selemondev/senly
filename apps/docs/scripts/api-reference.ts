import {
	buildOpenApiDocument,
	type OpenApiDocument,
} from "@senly/core/openapi";

export interface ApiReferenceFile {
	path: string;
	content: string;
}

type JsonPrimitive = string | number | boolean | null;
type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };

interface OpenApiSchema {
	$ref?: string;
	type?: string | string[];
	format?: string;
	description?: string;
	enum?: JsonValue[];
	example?: JsonValue;
	default?: JsonValue;
	anyOf?: OpenApiSchema[];
	oneOf?: OpenApiSchema[];
	items?: OpenApiSchema;
	properties?: Record<string, OpenApiSchema>;
	required?: string[];
}

interface OpenApiParameter {
	name?: string;
	in?: string;
	required?: boolean;
	description?: string;
	schema?: OpenApiSchema;
}

interface OpenApiResponse {
	description?: string;
	content?: Record<string, { schema?: OpenApiSchema }>;
}

interface OpenApiOperation {
	operationId?: string;
	summary?: string;
	description?: string;
	tags?: string[];
	parameters?: OpenApiParameter[];
	requestBody?: {
		content?: Record<string, { schema?: OpenApiSchema }>;
	};
	responses?: Record<string, OpenApiResponse>;
}

type OpenApiMethod = (typeof METHOD_ORDER)[number];
type OpenApiPathItem = Partial<Record<OpenApiMethod, OpenApiOperation>>;
type OpenApiComponentSchemas = Record<string, OpenApiSchema>;

const REFERENCE_DIR = "docs/api";
const REFERENCE_URL = "/docs/api";
const EXCLUDED_TAGS = new Set(["Provider Callbacks", "Webhooks"]);

const METHOD_ORDER = ["get", "post", "put", "patch", "delete"] as const;

const TAG_DESCRIPTIONS = {
	Agents:
		"Register autonomous agents, set per-currency spend mandates, issue scoped keys, and track agent-initiated charges.",
	Benefits:
		"Define reusable entitlements (feature flags, seat pools, license keys, or custom grants) and attach them to products.",
	"Checkout Sessions":
		"Create hosted or embedded checkout flows for one-time payments, subscriptions, and trial signups.",
	"Credit Notes":
		"Adjust finalized invoices by issuing credit back to a customer balance or original payment method in the invoice currency.",
	"Customer Balance Transactions":
		"Inspect and adjust per-currency credit or debit balance entries for a customer.",
	"Customer Portal":
		"Create authenticated self-service portal sessions so customers can manage subscriptions, payment methods, and invoices.",
	Customers:
		"Create, update, export, and inspect billing customers along with their per-currency balances and subscription state.",
	Discounts:
		"Configure percentage or fixed-amount coupons and promotion codes scoped to products, currencies, or redemption limits.",
	Events:
		"Query the immutable billing event stream for audit trails, analytics, and webhook replay.",
	"Invoice Items":
		"Add, update, or remove standalone line items queued for a customer's next invoice.",
	Invoices:
		"Create draft invoices, finalize charges, trigger collection, void unpaid drafts, and download PDFs.",
	Ledger:
		"Inspect double-entry accounting entries and per-currency account balances recorded for every money movement.",
	"License Keys":
		"Issue, validate, activate, and revoke software license keys tied to purchases or active subscriptions.",
	Logs: "Query structured HTTP request logs for debugging API integrations and payment provider calls.",
	Meters:
		"Define usage meters with aggregation rules (sum, count, last, max) for metered billing.",
	"Operator Approvals":
		"Review, approve, or reject human-in-the-loop spend requests triggered when an agent exceeds its mandate.",
	Pay: "Run direct one-step payment flows and provider handoffs under your billing mount.",
	"Payment Intents":
		"Track the full lifecycle of a payment attempt from creation through authorization, capture, or cancellation.",
	"Payment Links":
		"Generate shareable checkout URLs for fixed or customer-chosen amounts without writing a custom checkout page.",
	"Payment Methods":
		"Attach, list, set defaults, and detach customer payment methods across configured providers.",
	"Payment Receipts":
		"Retrieve and resend finalized payment receipts for completed transactions.",
	Payouts:
		"Initiate and track merchant or connected-account payouts in their settlement currency.",
	"Price Tiers":
		"Manage graduated or volume pricing tiers attached to tiered prices.",
	Prices:
		"Define recurring, one-time, or metered prices in integer minor units paired with an ISO currency.",
	Products:
		"Manage sellable plans, add-ons, and one-time items that group one or more prices.",
	Refunds:
		"Issue full or partial refunds in the original charge currency and inspect refund settlement status.",
	Reports:
		"Generate currency-native revenue, aging, tax, and reconciliation summaries.",
	"Subscription Items":
		"Add, update quantities, or remove individual price items on an active subscription.",
	"Subscription Schedules":
		"Schedule multi-phase subscription changes such as introductory discounts, upgrades, or planned cancellations.",
	"Subscription Seats":
		"Assign, list, and revoke individual seat allocations on seat-based subscriptions.",
	Subscriptions:
		"Start, upgrade, pause, resume, and cancel recurring subscriptions with optional proration and trials.",
	"Test Clocks":
		"Advance simulated time in test environments to verify renewals, trials, dunning retries, and schedules.",
	"Usage Alerts":
		"Create per-meter threshold rules that notify your application when customer usage crosses a cap.",
	"Usage Records":
		"Ingest metered usage events with idempotency keys for accurate end-of-cycle invoicing.",
	"Webhook Deliveries":
		"Inspect outbound webhook delivery attempts, HTTP status codes, and retry schedules.",
	"x402 Payments":
		"Verify and settle HTTP 402 pay-per-request payments for APIs and agent endpoints.",
} satisfies Record<string, string>;

const describeTag = (title: string): string | undefined =>
	Object.entries(TAG_DESCRIPTIONS).find(([key]) => key === title)?.[1];

const RESOURCE_CATEGORIES: Array<{ title: string; slugs: string[] }> = [
	{
		title: "Core Billing",
		slugs: [
			"customers",
			"products",
			"prices",
			"price-tiers",
			"subscriptions",
			"subscription-items",
			"subscription-schedules",
			"subscription-seats",
			"invoices",
			"invoice-items",
			"credit-notes",
			"discounts",
		],
	},
	{
		title: "Payments & Payouts",
		slugs: [
			"checkout-sessions",
			"payment-intents",
			"payment-links",
			"payment-methods",
			"payment-receipts",
			"pay",
			"refunds",
			"payouts",
			"customer-balance-transactions",
			"x402-payments",
		],
	},
	{
		title: "Usage & Entitlements",
		slugs: [
			"meters",
			"usage-records",
			"usage-alerts",
			"benefits",
			"license-keys",
			"customer-portal",
		],
	},
	{
		title: "Agents & Operations",
		slugs: [
			"agents",
			"operator-approvals",
			"ledger",
			"reports",
			"events",
			"logs",
			"test-clocks",
			"webhook-deliveries",
		],
	},
];

const slugify = (value: string): string =>
	value
		.toLowerCase()
		.replaceAll(/[^a-z0-9]+/g, "-")
		.replaceAll(/^-|-$/g, "");

const normalizeProse = (value: string): string =>
	value
		.replaceAll(/\bholds their finalization\b/gi, "pauses their finalization")
		.replaceAll(/\bholds one place\b/gi, "reserves one place")
		.replaceAll(/\bholds at most\b/gi, "includes at most")
		.replaceAll(/\bholds more than\b/gi, "includes more than")
		.replaceAll(/\berror\.context holds\b/gi, "error.context includes")
		.replaceAll(/\bschedule holds\b/gi, "schedule stores")
		.replaceAll(/\b(customer|it|still|already) holds\b/gi, "$1 has")
		.replaceAll(/\bholds a balance\b/gi, "has a balance")
		.replaceAll(/\bwho hold\b/gi, "who have")
		.replaceAll(/\bhold the result\b/gi, "contain the result")
		.replaceAll(/\bKenyan phone number\b/gi, "Phone number")
		.replaceAll(/\bM-PESA numbers\b/gi, "payment methods")
		.replaceAll(/\ban M-PESA number\b/gi, "a payment method")
		.replaceAll(/\bSaved M-PESA number\b/gi, "Saved payment method")
		.replaceAll(/\bDefault M-PESA number\b/gi, "Default payment method")
		.replaceAll(/\bthe M-PESA payment\b/gi, "the payment")
		.replaceAll(
			/\bthe M-PESA receipt number\b/gi,
			"the payment receipt reference",
		)
		.replaceAll(/\bthe M-PESA limit\b/gi, "the provider limit")
		.replaceAll(/\bM-PESA is inactive\b/gi, "the payment provider is inactive")
		.replaceAll(/\ban M-?PESA\b/gi, "a payment provider")
		.replaceAll(/\bM-?PESA\b/gi, "payment provider")
		.replaceAll(/\bstablecoin transfer\b/gi, "direct payment")
		.replaceAll(/\bstablecoins?\b/gi, "payment")
		.replaceAll(/\bin whole shillings\b/gi, "in valid minor units")
		.replaceAll(/\bwhole shillings\b/gi, "whole currency units")
		.replaceAll(/\bshilling payments?\b/gi, "payments")
		.replaceAll(/\bcovers it\b/gi, "pays it in full")
		.replaceAll(/\bcovers at most\b/gi, "spans at most")
		.replaceAll(/\bcovers\b/gi, "documents")
		.replaceAll(/\bin order to\b/gi, "to")
		.replaceAll(/\bcleanly\b/gi, "")
		.replaceAll(/\bholds\b/gi, "contains")
		.replaceAll(/\bhold\b/gi, "keep")
		.replaceAll(/\breads\b/gi, "inspects")
		.replaceAll(/\s*—\s*/g, ", ")
		.replaceAll("example.co.ke", "example.com")
		.replaceAll(/(^|\.\s+)Because\b/g, "$1Since");

const escapeMdxText = (value: string): string =>
	normalizeProse(value)
		.replaceAll("\\", "\\\\")
		.replaceAll("|", "\\|")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll("{", "\\{")
		.replaceAll("}", "\\}")
		.replaceAll(/\r?\n+/g, " ")
		.replaceAll(/\s+/g, " ")
		.replaceAll(
			/\b(4\d{2}|5\d{2})\s+([A-Z][A-Z0-9_]{2,})\b/g,
			'<ApiStatusBadge status="$1" /> **`$2`**',
		)
		.trim();

const formatTagTitle = (tag: string): string => {
	if (tag === "Customer portal") return "Customer Portal";
	if (tag === "Usage alerts") return "Usage Alerts";
	return tag;
};

interface EndpointEntry {
	method: string;
	path: string;
	operationId: string;
	summary: string;
	description: string;
	parameters: OpenApiParameter[];
	requestBodySchema: OpenApiSchema | null;
	responses: Record<string, OpenApiResponse>;
}

const resolveSchema = (
	schema: OpenApiSchema | null | undefined,
	components: OpenApiComponentSchemas,
	depth = 0,
): OpenApiSchema | null => {
	if (!schema || depth > 5) return null;
	if (schema.$ref?.startsWith("#/components/schemas/")) {
		const name = schema.$ref.slice("#/components/schemas/".length);
		return resolveSchema(components[name], components, depth + 1);
	}
	return schema;
};

const describeType = (
	schema: OpenApiSchema | null | undefined,
	components: OpenApiComponentSchemas,
	depth = 0,
): string => {
	const resolved = resolveSchema(schema, components, depth);
	if (!resolved) return "unknown";
	if (Array.isArray(resolved.enum)) {
		const vals = resolved.enum.slice(0, 6).map((v) => String(v));
		const suffix = resolved.enum.length > 6 ? ", ..." : "";
		return `enum (${vals.join(" | ")}${suffix})`;
	}
	if (Array.isArray(resolved.anyOf)) {
		const parts = resolved.anyOf
			.map((item) => describeType(item, components, depth + 1))
			.filter((part, idx, arr) => arr.indexOf(part) === idx);
		return parts.slice(0, 3).join(" | ");
	}
	if (Array.isArray(resolved.oneOf)) {
		const parts = resolved.oneOf
			.map((item) => describeType(item, components, depth + 1))
			.filter((part, idx, arr) => arr.indexOf(part) === idx);
		return parts.slice(0, 3).join(" | ");
	}
	if (resolved.type === "array") {
		const itemType = describeType(resolved.items, components, depth + 1);
		return `${itemType}[]`;
	}
	if (Array.isArray(resolved.type)) {
		return resolved.type.join(" | ");
	}
	if (resolved.type) {
		return resolved.type;
	}
	return "object";
};

const sampleStringForField = (name: string, format?: string): string => {
	const key = name.toLowerCase();
	if (format === "email" || key.includes("email")) return "elena@acme.test";
	if (format === "date-time" || key.endsWith("_at"))
		return "2026-06-01T09:00:00Z";
	if (format === "uri" || key.includes("url"))
		return "https://app.example.com/billing";
	if (key === "currency") return "USD";
	if (key === "first_name") return "Elena";
	if (key === "last_name") return "Brooks";
	if (key === "name" || key === "display_name") return "Growth plan";
	if (key.includes("phone")) return "+254712345678";
	if (key.includes("time_zone")) return "UTC";
	if (key === "interval") return "month";
	if (key === "description" || key === "reason") return "Monthly subscription";
	if (key === "customer_id") return "cus_01923f3a7c2e7000";
	if (key === "price_id") return "price_01923f3a7c2e7001";
	if (key === "product_id") return "prod_01923f3a7c2e7002";
	if (key === "subscription_id") return "sub_01923f3a7c2e7003";
	if (key === "invoice_id") return "inv_01923f3a7c2e7004";
	if (key === "external_id") return "usr_42";
	if (key === "id" || key.endsWith("_id")) return "obj_01923f3a7c2e7000";
	if (key === "status") return "active";
	if (key === "object") return "object";
	return "example";
};

const sampleNumberForField = (name: string): number => {
	const key = name.toLowerCase();
	if (key.includes("amount") || key.includes("price") || key.includes("cap"))
		return 4900;
	if (
		key.includes("quantity") ||
		key.includes("seats") ||
		key.includes("count")
	)
		return 1;
	if (key.includes("percent")) return 20;
	if (key.includes("limit")) return 25;
	return 100;
};

const synthesizeExample = (
	schema: OpenApiSchema | null | undefined,
	components: OpenApiComponentSchemas,
	fieldName = "",
	depth = 0,
	onlyRequired = false,
): JsonValue | undefined => {
	const resolved = resolveSchema(schema, components, depth);
	if (!resolved || depth > 3) return undefined;

	if (resolved.example !== undefined) return resolved.example;
	if (resolved.default !== undefined) return resolved.default;
	if (Array.isArray(resolved.enum) && resolved.enum.length > 0) {
		return resolved.enum[0];
	}

	if (Array.isArray(resolved.anyOf) && resolved.anyOf.length > 0) {
		const nonNull = resolved.anyOf.find(
			(item) => resolveSchema(item, components, depth + 1)?.type !== "null",
		);
		return synthesizeExample(
			nonNull ?? resolved.anyOf[0],
			components,
			fieldName,
			depth + 1,
			onlyRequired,
		);
	}

	if (Array.isArray(resolved.oneOf) && resolved.oneOf.length > 0) {
		return synthesizeExample(
			resolved.oneOf[0],
			components,
			fieldName,
			depth + 1,
			onlyRequired,
		);
	}

	const type = Array.isArray(resolved.type)
		? (resolved.type.find((t) => t !== "null") ?? resolved.type[0])
		: resolved.type;

	if (type === "string") {
		return sampleStringForField(fieldName, resolved.format);
	}
	if (type === "integer" || type === "number") {
		return sampleNumberForField(fieldName);
	}
	if (type === "boolean") {
		return true;
	}
	if (type === "array") {
		const item = synthesizeExample(
			resolved.items,
			components,
			fieldName,
			depth + 1,
			onlyRequired,
		);
		return item === undefined ? [] : [item];
	}
	if (type === "object" || resolved.properties) {
		if (!resolved.properties) return {};
		const required = new Set(resolved.required ?? []);
		const entries = Object.entries(resolved.properties);
		const picked = onlyRequired
			? entries.filter(([k]) => required.has(k))
			: entries;
		const finalEntries =
			picked.length > 0 ? picked.slice(0, 6) : entries.slice(0, 4);
		const obj: Record<string, JsonValue> = {};
		for (const [k, prop] of finalEntries) {
			const val = synthesizeExample(prop, components, k, depth + 1, false);
			if (val !== undefined) obj[k] = val;
		}
		return obj;
	}

	return undefined;
};

const extractBodyProperties = (
	schema: OpenApiSchema | null,
	components: OpenApiComponentSchemas,
): Array<{
	name: string;
	type: string;
	required: boolean;
	description: string;
}> => {
	const resolved = resolveSchema(schema, components);
	if (!resolved) return [];

	const requiredSet = new Set(resolved.required ?? []);

	if (resolved.properties) {
		return Object.entries(resolved.properties).map(([name, prop]) => {
			const propResolved = resolveSchema(prop, components);
			const desc = propResolved?.description ?? "";
			return {
				name,
				type: describeType(prop, components),
				required: requiredSet.has(name),
				description: desc,
			};
		});
	}

	return [];
};

const extractSuccessResponseSchema = (
	responses: Record<string, OpenApiResponse>,
): { status: string; schema: OpenApiSchema } | null => {
	for (const status of ["200", "201"]) {
		const schema = responses[status]?.content?.["application/json"]?.schema;
		if (schema) {
			return { status, schema };
		}
	}
	return null;
};

const renderRequestExamples = (
	entry: EndpointEntry,
	components: OpenApiComponentSchemas,
): string => {
	const upper = entry.method.toUpperCase();
	const isWrite = upper === "POST" || upper === "PUT" || upper === "PATCH";
	const displayPath = entry.path.replaceAll(/\{([^}]+)\}/g, ":$1");
	const url = `http://localhost:3000/api/billing${displayPath}`;

	const sampleBody = entry.requestBodySchema
		? synthesizeExample(entry.requestBodySchema, components, "", 0, true)
		: undefined;
	const hasBody = sampleBody !== undefined;
	const bodyJson = hasBody ? JSON.stringify(sampleBody, null, 2) : "";

	// cURL
	const curlLines: string[] = [];
	if (hasBody || isWrite) {
		curlLines.push(`curl -X ${upper} ${url} \\`);
		if (isWrite) {
			curlLines.push(
				`  -H "Idempotency-Key: req_${slugify(entry.operationId || entry.path)}_01"${hasBody ? " \\" : ""}`,
			);
		}
		if (hasBody) {
			curlLines.push(`  -H "content-type: application/json" \\`);
			curlLines.push(`  -d '${bodyJson}'`);
		}
	} else {
		curlLines.push(`curl -X ${upper} ${url}`);
	}

	// TypeScript fetch
	const tsLines: string[] = [];
	if (!hasBody && upper === "GET") {
		tsLines.push(`const response = await fetch("${url}");`);
	} else {
		tsLines.push(`const response = await fetch("${url}", {`);
		tsLines.push(`\tmethod: "${upper}",`);
		if (isWrite || hasBody) {
			tsLines.push(`\theaders: {`);
			if (hasBody) {
				tsLines.push(`\t\t"content-type": "application/json",`);
			}
			if (isWrite) {
				tsLines.push(
					`\t\t"Idempotency-Key": "req_${slugify(entry.operationId || entry.path)}_01",`,
				);
			}
			tsLines.push(`\t},`);
		}
		if (hasBody) {
			const indented = bodyJson
				.split("\n")
				.map((line, i) => (i === 0 ? line : `\t${line}`))
				.join("\n");
			tsLines.push(`\tbody: JSON.stringify(${indented}),`);
		}
		tsLines.push(`});`);
	}
	tsLines.push(`const data = await response.json();`);

	return [
		'<CodeBlockTabs groupId="api-lang" persist defaultValue="curl">',
		"<CodeBlockTabsList>",
		'\t<CodeBlockTabsTrigger value="curl">cURL</CodeBlockTabsTrigger>',
		'\t<CodeBlockTabsTrigger value="ts">TypeScript</CodeBlockTabsTrigger>',
		"</CodeBlockTabsList>",
		'<CodeBlockTab value="curl">',
		"",
		"```bash",
		...curlLines,
		"```",
		"",
		"</CodeBlockTab>",
		'<CodeBlockTab value="ts">',
		"",
		"```ts",
		...tsLines,
		"```",
		"",
		"</CodeBlockTab>",
		"</CodeBlockTabs>",
	].join("\n");
};

const renderEndpointSection = (
	entry: EndpointEntry,
	components: OpenApiComponentSchemas,
): string => {
	const upper = entry.method.toUpperCase();
	const heading = entry.summary || `${upper} ${entry.path}`;
	const parts: string[] = [
		`## ${escapeMdxText(heading)}`,
		"",
		`<ApiEndpoint method="${upper}" path="${entry.path}" />`,
	];

	if (entry.description && entry.description !== entry.summary) {
		parts.push("", escapeMdxText(entry.description));
	}

	const pathAndQuery = entry.parameters.filter(
		(param) => param.in === "path" || param.in === "query",
	);

	if (pathAndQuery.length > 0) {
		parts.push(
			"",
			"### Parameters",
			"",
			"| Name | In | Type | Required | Description |",
			"| --- | --- | --- | --- | --- |",
		);
		for (const param of pathAndQuery) {
			const name = param.name ?? "";
			const location = param.in ?? "";
			const type = describeType(param.schema, components);
			const required = param.required === true ? "**Required**" : "Optional";
			const desc = param.description ? escapeMdxText(param.description) : "";
			parts.push(
				`| \`${name}\` | \`${location}\` | \`${escapeMdxText(type)}\` | ${required} | ${desc} |`,
			);
		}
	}

	const bodyFields = extractBodyProperties(entry.requestBodySchema, components);
	if (bodyFields.length > 0) {
		parts.push(
			"",
			"### Request body",
			"",
			"| Field | Type | Required | Description |",
			"| --- | --- | --- | --- |",
		);
		for (const field of bodyFields) {
			parts.push(
				`| \`${field.name}\` | \`${escapeMdxText(field.type)}\` | ${field.required ? "**Required**" : "Optional"} | ${escapeMdxText(field.description)} |`,
			);
		}
	}

	parts.push(
		"",
		"### Example request",
		"",
		renderRequestExamples(entry, components),
	);

	const successRes = extractSuccessResponseSchema(entry.responses);
	if (successRes) {
		const sampleRes = synthesizeExample(successRes.schema, components);
		if (sampleRes !== undefined) {
			parts.push(
				"",
				`### Example response (\`${successRes.status}\`)`,
				"",
				"```json",
				JSON.stringify(sampleRes, null, 2),
				"```",
			);
		}
	}

	const responseEntries = Object.entries(entry.responses);
	if (responseEntries.length > 0) {
		parts.push(
			"",
			"### Responses",
			"",
			"| Status | Description |",
			"| --- | --- |",
		);
		for (const [status, response] of responseEntries) {
			const desc = response.description
				? escapeMdxText(response.description)
				: "";
			parts.push(`| <ApiStatusBadge status="${status}" /> | ${desc} |`);
		}
	}

	return parts.join("\n");
};

const renderTagPage = (
	title: string,
	endpoints: EndpointEntry[],
	components: OpenApiComponentSchemas,
): string => {
	const overview =
		describeTag(title) ??
		`HTTP endpoints for ${title}, mounted under your configured base path (default \`/api/billing\`).`;

	const frontmatter = [
		"---",
		`title: ${JSON.stringify(title)}`,
		`description: ${JSON.stringify(overview)}`,
		"---",
	].join("\n");

	const summaryRows = endpoints.map((entry) => {
		const upper = entry.method.toUpperCase();
		const heading = escapeMdxText(entry.summary || `${upper} ${entry.path}`);
		const anchor = slugify(heading);
		return `| <ApiMethodBadge method="${upper}" /> | \`${entry.path}\` | [${heading}](#${anchor}) |`;
	});

	const sections = endpoints.map((entry) =>
		renderEndpointSection(entry, components),
	);

	return [
		frontmatter,
		"",
		overview,
		"",
		"All endpoints mount under your configured base path (default `/api/billing`).",
		"",
		"| Method | Path | Endpoint |",
		"| --- | --- | --- |",
		...summaryRows,
		"",
		...sections.flatMap((section) => [section, ""]),
	].join("\n");
};

const renderWebhooksCatalogPage = (doc: OpenApiDocument): string => {
	const groups = new Map<string, Array<{ event: string; summary: string }>>();

	for (const [eventName, webhook] of Object.entries(doc.webhooks).sort(
		([a], [b]) => a.localeCompare(b),
	)) {
		const prefix = eventName.split(".")[0] ?? "other";
		const list = groups.get(prefix) ?? [];
		list.push({
			event: eventName,
			summary: webhook.post.summary || "",
		});
		groups.set(prefix, list);
	}

	const sections: string[] = [];
	for (const [prefix, events] of groups) {
		sections.push(
			`## \`${prefix}.*\``,
			"",
			"| Event | Description |",
			"| --- | --- |",
			...events.map(
				({ event, summary }) => `| \`${event}\` | ${escapeMdxText(summary)} |`,
			),
			"",
		);
	}

	return [
		"---",
		`title: "Webhook Events"`,
		`description: ${JSON.stringify(`Catalog of all ${Object.keys(doc.webhooks).length} webhook events emitted by Senly.`)}`,
		"---",
		"",
		`Senly emits **${Object.keys(doc.webhooks).length} core webhook events** across billing resources. Verify every delivery signature as described in [Webhooks](/docs/webhooks).`,
		"",
		...sections,
	].join("\n");
};

const renderIndexPage = (
	doc: OpenApiDocument,
	tagGroups: Array<{ slug: string; title: string; count: number }>,
	totalEndpoints: number,
): string => {
	const bySlug = new Map(tagGroups.map((g) => [g.slug, g]));
	const placed = new Set<string>();
	const categorySections: string[] = [];

	for (const cat of RESOURCE_CATEGORIES) {
		const rows: string[] = [];
		for (const slug of cat.slugs) {
			const group = bySlug.get(slug);
			if (!group) continue;
			placed.add(slug);
			const desc = describeTag(group.title) ?? "";
			rows.push(
				`| [${group.title}](${REFERENCE_URL}/${group.slug}) | ${group.count} | ${escapeMdxText(desc)} |`,
			);
		}
		if (cat.title === "Agents & Operations") {
			rows.push(
				`| [Webhook Events](${REFERENCE_URL}/webhook-events) | ${Object.keys(doc.webhooks).length} events | Catalog of all outbound webhook event types. |`,
			);
		}
		if (rows.length > 0) {
			categorySections.push(
				`### ${cat.title}`,
				"",
				"| Resource | Endpoints | Summary |",
				"| --- | --- | --- |",
				...rows,
				"",
			);
		}
	}

	const remaining = tagGroups.filter((g) => !placed.has(g.slug));
	if (remaining.length > 0) {
		categorySections.push(
			"### Other",
			"",
			"| Resource | Endpoints | Summary |",
			"| --- | --- | --- |",
			...remaining.map(
				(g) =>
					`| [${g.title}](${REFERENCE_URL}/${g.slug}) | ${g.count} | ${escapeMdxText(describeTag(g.title) ?? "")} |`,
			),
			"",
		);
	}

	return [
		"---",
		`title: "API Reference"`,
		`description: ${JSON.stringify(`HTTP API reference for Senly (${totalEndpoints} endpoints across ${tagGroups.length} resource groups, API version ${doc.info.version}).`)}`,
		"---",
		"",
		`Senly exposes **${totalEndpoints} HTTP endpoints** across **${tagGroups.length} resource groups** and **${Object.keys(doc.webhooks).length} webhook events** (API version \`${doc.info.version}\`).`,
		"",
		"## Base URL and conventions",
		"",
		"- **Base path:** Mounted at `/api/billing` by default (`http://localhost:3000/api/billing` locally, `https://<your-domain>/api/billing` in production).",
		"- **Content type:** Send and receive JSON with `content-type: application/json`.",
		'- **Idempotency:** Pass `Idempotency-Key: <unique-key>` on write requests (`POST`, `PUT`, `PATCH`) so retries return the original result. Reusing a key with a different body returns <ApiStatusBadge status="422" /> **`IDEMPOTENCY_KEY_REUSE`**.',
		'- **Pagination:** List endpoints accept cursor parameters `limit`, `starting_after`, and `ending_before` and return `{ object: "list", data, has_more, url }`.',
		"- **Currency-native amounts:** Every amount is an integer in minor units paired with its ISO currency code (for example, `150000` with `KES` represents `KES 1,500.00`, and `1200` with `USD` represents `12.00 USDC/USDT`). Senly never converts currencies automatically.",
		"- **Errors:** Every error returns a structured JSON envelope documented in [Errors](/docs/errors).",
		"",
		"## Quick example",
		"",
		'<CodeBlockTabs groupId="api-lang" persist defaultValue="curl">',
		"<CodeBlockTabsList>",
		'\t<CodeBlockTabsTrigger value="curl">cURL</CodeBlockTabsTrigger>',
		'\t<CodeBlockTabsTrigger value="ts">TypeScript</CodeBlockTabsTrigger>',
		"</CodeBlockTabsList>",
		'<CodeBlockTab value="curl">',
		"",
		"```bash",
		"curl -X POST http://localhost:3000/api/billing/customers \\",
		'  -H "Idempotency-Key: req_customer_01" \\',
		'  -H "content-type: application/json" \\',
		`  -d '{"first_name":"Elena","email":"elena@acme.test"}'`,
		"```",
		"",
		"</CodeBlockTab>",
		'<CodeBlockTab value="ts">',
		"",
		"```ts",
		'const response = await fetch("http://localhost:3000/api/billing/customers", {',
		'\tmethod: "POST",',
		"\theaders: {",
		'\t\t"content-type": "application/json",',
		'\t\t"Idempotency-Key": "req_customer_01",',
		"\t},",
		"\tbody: JSON.stringify({",
		'\t\tfirst_name: "Elena",',
		'\t\temail: "elena@acme.test",',
		"\t}),",
		"});",
		"const customer = await response.json();",
		"```",
		"",
		"</CodeBlockTab>",
		"</CodeBlockTabs>",
		"",
		"## Resource groups",
		"",
		...categorySections,
	].join("\n");
};

type BuildOpenApiCtx = Parameters<typeof buildOpenApiDocument>[0]["ctx"];

export const buildApiReference = async (): Promise<ApiReferenceFile[]> => {
	const minimalOptions: Partial<BuildOpenApiCtx["options"]> = {
		appName: "Senly",
		baseURL: "https://app.example.com",
		basePath: "/api/billing",
		plugins: [],
	};
	const minimalCtx: Partial<BuildOpenApiCtx> = {
		appName: "Senly",
		// SAFETY: buildOpenApiDocument only reads appName, baseURL, basePath, and plugins from options.
		options: minimalOptions as BuildOpenApiCtx["options"],
		plugins: [],
	};
	// SAFETY: buildOpenApiDocument only reads appName, options, plugins, and providerRegistry; no database or Redis connection is needed.
	const ctx = minimalCtx as BuildOpenApiCtx;
	const doc = await buildOpenApiDocument({
		ctx,
		serverUrl: "https://app.example.com/api/billing",
	});

	// SAFETY: buildOpenApiDocument emits OpenAPI 3.1 path items keyed by path template.
	const docPaths = doc.paths as Record<string, OpenApiPathItem | undefined>;
	// SAFETY: buildOpenApiDocument emits OpenAPI 3.1 schema definitions under components.schemas.
	const componentSchemas = doc.components.schemas as OpenApiComponentSchemas;

	const byTag = new Map<string, EndpointEntry[]>();

	for (const [pathTemplate, pathItem] of Object.entries(docPaths)) {
		if (!pathItem) continue;
		for (const method of METHOD_ORDER) {
			const op = pathItem[method];
			if (!op) continue;
			const tags = op.tags && op.tags.length > 0 ? op.tags : ["General"];
			const primaryTag = tags[0] ?? "General";
			if (EXCLUDED_TAGS.has(primaryTag)) continue;

			const requestBodySchema =
				op.requestBody?.content?.["application/json"]?.schema ?? null;

			const responses: Record<string, OpenApiResponse> = op.responses ?? {};

			const list = byTag.get(primaryTag) ?? [];
			list.push({
				method,
				path: pathTemplate,
				operationId: op.operationId ?? "",
				summary: op.summary ?? "",
				description: op.description ?? "",
				parameters: op.parameters ?? [],
				requestBodySchema,
				responses,
			});
			byTag.set(primaryTag, list);
		}
	}

	const sortedTags = [...byTag.entries()]
		.map(([rawTag, endpoints]) => {
			const title = formatTagTitle(rawTag);
			return { slug: slugify(title), title, endpoints };
		})
		.sort((a, b) => a.title.localeCompare(b.title));

	const totalEndpoints = sortedTags.reduce(
		(sum, group) => sum + group.endpoints.length,
		0,
	);

	const availableSlugs = new Set(sortedTags.map((t) => t.slug));
	const metaPages: string[] = ["index"];
	const placedInMeta = new Set<string>();
	for (const cat of RESOURCE_CATEGORIES) {
		const catSlugs = cat.slugs.filter((s) => availableSlugs.has(s));
		if (catSlugs.length === 0) continue;
		metaPages.push(`---${cat.title}---`, ...catSlugs);
		for (const s of catSlugs) placedInMeta.add(s);
		if (cat.title === "Agents & Operations") {
			metaPages.push("webhook-events");
		}
	}
	for (const tag of sortedTags) {
		if (!placedInMeta.has(tag.slug)) metaPages.push(tag.slug);
	}

	const files: ApiReferenceFile[] = [
		{
			path: `${REFERENCE_DIR}/meta.json`,
			content: `${JSON.stringify(
				{
					title: "API Reference",
					pages: metaPages,
				},
				null,
				2,
			)}\n`,
		},
		{
			path: `${REFERENCE_DIR}/index.mdx`,
			content: renderIndexPage(
				doc,
				sortedTags.map(({ slug, title, endpoints }) => ({
					slug,
					title,
					count: endpoints.length,
				})),
				totalEndpoints,
			),
		},
		{
			path: `${REFERENCE_DIR}/webhook-events.mdx`,
			content: renderWebhooksCatalogPage(doc),
		},
	];

	for (const group of sortedTags) {
		files.push({
			path: `${REFERENCE_DIR}/${group.slug}.mdx`,
			content: renderTagPage(group.title, group.endpoints, componentSchemas),
		});
	}

	return files;
};
