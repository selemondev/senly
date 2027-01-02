import {
	buildOpenApiDocument,
	type OpenApiDocument,
	type OpenApiRouter,
	readVersionedSchema,
	toOpenApiPathTemplate,
} from "@senly/core/openapi";
import { z } from "zod";

import { exampleVersion } from "../src/lib/regional-examples";
import { operationDescription } from "./api-descriptions";
import {
	checkoutBaseURL,
	checkoutExample,
	isExampleObject,
	requestExample,
} from "./api-examples";

export interface ApiReferenceFile {
	path: string;
	content: string;
}

type JsonPrimitive = string | number | boolean | null;
export type JsonValue =
	| JsonPrimitive
	| JsonValue[]
	| { [key: string]: JsonValue };

interface OpenApiSchema {
	$ref?: string;
	type?: string | string[];
	format?: string;
	description?: string;
	const?: JsonValue;
	nullable?: boolean;
	pattern?: string;
	minLength?: number;
	maxLength?: number;
	minimum?: number;
	maximum?: number;
	minItems?: number;
	enum?: JsonValue[];
	example?: JsonValue;
	default?: JsonValue;
	allOf?: OpenApiSchema[];
	anyOf?: OpenApiSchema[];
	oneOf?: OpenApiSchema[];
	items?: OpenApiSchema;
	properties?: Record<string, OpenApiSchema>;
	required?: string[];
	additionalProperties?: boolean | OpenApiSchema;
	propertyNames?: OpenApiSchema;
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
	"x-senly-server-only"?: boolean;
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
interface ReferenceComponents {
	version: string;
	schemas: Record<string, OpenApiSchema>;
}

interface PropertyRow {
	name: string;
	type: string;
	required: boolean;
	nullable: boolean;
	description: string;
}

interface ResourceObjectLink {
	schemaName: string;
	slug: string;
	anchor: string;
	label: string;
}

const REFERENCE_DIR = "docs/api";
const REFERENCE_URL = "/docs/api";
const EXCLUDED_TAGS = new Set(["Provider Callbacks"]);

const METHOD_ORDER = ["get", "post", "put", "patch", "delete"] as const;

const TAG_DESCRIPTIONS = {
	Agents:
		"An agent places orders on a customer’s behalf. Its authorization policy sets a spending limit for each currency.",
	Benefits:
		"A benefit gives a customer access to a purchase, such as a file or a license. Each grant records who has access.",
	"Checkout Sessions":
		"A checkout session holds the items a customer wants to buy and the payment options available for that purchase.",
	"Credit Notes":
		"A credit note reduces the amount due on an invoice or records a credit or refund after payment.",
	"Customer Balance Transactions":
		"Each balance transaction records a credit or debit in one currency on a customer’s account.",
	"Customer Portal":
		"A portal session lets one customer view invoices, manage payment methods and change subscriptions.",
	Customers:
		"A customer record connects a person or business to their invoices, subscriptions and balances.",
	Discounts:
		"A discount reduces the price by a percentage or a fixed amount. Promotion codes let customers apply it at checkout.",
	Events:
		"An event records a billing change, such as an invoice payment or a subscription cancellation.",
	"Invoice Items":
		"An invoice item describes one charge, including its quantity, unit price and currency.",
	Invoices:
		"An invoice lists the charges a customer owes. Finalizing a draft assigns its invoice number and makes the balance payable.",
	Ledger:
		"The ledger records debits and credits for each transaction, with separate balances for each currency.",
	"License Keys":
		"A license key gives a customer access to software. Validation checks the key and its usage limits.",
	Logs: "The log stream shows HTTP requests as they reach your billing server.",
	Meters:
		"A meter combines usage events into a billable quantity, such as the number of API requests a customer made this month.",
	"Operator Approvals":
		"An operator approval records a request for a person to review a pending action before it proceeds.",
	Pay: "An invoice payment link gives the customer access to payment options, the latest attempt and the receipt after payment.",
	"Payment Intents":
		"A payment intent records how much to collect from a customer and tracks the payment through confirmation or cancellation.",
	"Payment Links":
		"A payment link lets customers start checkout from a shared URL. Each visit can create a separate checkout session.",
	"Payment Methods":
		"A payment method stores the details a customer uses to pay, such as a mobile money phone number.",
	"Payment Receipts":
		"A payment receipt records an incoming payment. If the payment has no match, you can assign it to a payment attempt or credit a customer.",
	Payouts:
		"A payout records money leaving your account. You can check your balance, review a payout or cancel a pending payout.",
	"Price Tiers":
		"Each tier sets the price for a range of quantities, such as the first 100 units of a product.",
	Prices:
		"A price sets the amount and currency for a product, along with how often the customer pays.",
	Products:
		"A product describes what you sell, such as a plan or an add-on. Its prices specify what customers pay.",
	Refunds:
		"A refund returns all or part of a payment in the original currency. Creating a refund and processing it are separate operations.",
	Reports:
		"Billing reports show revenue, monthly recurring revenue, churn and usage revenue. Each report also has a CSV export.",
	"Subscription Items":
		"A subscription item pairs a price with a quantity, such as five seats on a monthly plan.",
	"Subscription Schedules":
		"A schedule divides a subscription into phases, such as an introductory period followed by the regular plan.",
	"Subscription Seats":
		"A seat assigns one unit of a subscription item to a user in your application.",
	Subscriptions:
		"A subscription groups the items a customer pays for on a recurring basis and tracks their renewal dates.",
	"Test Clocks":
		"A test clock moves a group of test customers through renewals, trials and payment retries without waiting for the dates to pass.",
	"Usage Alerts":
		"A usage alert notifies you when a customer reaches a threshold, such as 80% of a monthly request limit.",
	"Usage Records":
		"A usage record adds a quantity to a subscription item for billing, such as the number of messages sent.",
	"Webhook Deliveries":
		"A delivery records an attempt to send an event to a webhook endpoint, including the response and retry schedule.",
	"Webhook Endpoints":
		"A webhook endpoint is a URL on your server that receives the billing events you select.",
	"x402 Payments":
		"An x402 payment records a customer’s payment for an HTTP request. You can review the payment if the customer did not receive the response.",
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
			"webhook-endpoints",
			"webhook-deliveries",
		],
	},
];

const SINGULAR_TITLE_OVERRIDES = {
	"Checkout Sessions": "Checkout Session",
	"Credit Notes": "Credit Note",
	"Customer Balance Transactions": "Customer Balance Transaction",
	"Customer Portal": "Customer Portal Session",
	"Invoice Items": "Invoice Item",
	"License Keys": "License Key",
	"Operator Approvals": "Operator Approval",
	"Payment Intents": "Payment Intent",
	"Payment Links": "Payment Link",
	"Payment Methods": "Payment Method",
	"Payment Receipts": "Payment Receipt",
	"Price Tiers": "Price Tier",
	"Subscription Items": "Subscription Item",
	"Subscription Schedules": "Subscription Schedule",
	"Subscription Seats": "Subscription Seat",
	"Test Clocks": "Test Clock",
	"Usage Alerts": "Usage Alert",
	"Usage Records": "Usage Record",
	"Webhook Deliveries": "Webhook Delivery",
	"Webhook Endpoints": "Webhook Endpoint",
	"x402 Payments": "x402 Payment",
	Customers: "Customer",
	Products: "Product",
	Prices: "Price",
	Subscriptions: "Subscription",
	Invoices: "Invoice",
	Discounts: "Discount",
	Refunds: "Refund",
	Payouts: "Payout",
	Meters: "Meter",
	Benefits: "Benefit",
	Agents: "Agent",
	Events: "Event",
	Logs: "Log Entry",
} satisfies Record<string, string>;

const singularTitleOf = (title: string): string =>
	Object.entries(SINGULAR_TITLE_OVERRIDES).find(
		([key]) => key === title,
	)?.[1] ?? (title.endsWith("s") ? title.slice(0, -1) : title);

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
		.replaceAll(/\bin order to\b/gi, "to")
		.replaceAll(/\bcleanly\b/gi, "")
		.replaceAll(/\bcan\x27t\b/gi, "cannot")
		.replaceAll(/\bit\x27s\b/gi, "it is")
		.replaceAll(/\breads\b/gi, "inspects")
		.replaceAll(/\s*—\s*/g, ", ")
		.replaceAll("example.co.ke", "example.com")
		.replaceAll(/(^|\.\s+)Because\b/g, "$1Since");

const escapePlainSegment = (segment: string): string =>
	segment
		.replaceAll("\\", "\\\\")
		.replaceAll("|", "\\|")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll("{", "\\{")
		.replaceAll("}", "\\}")
		.replaceAll(
			/\b(4\d{2}|5\d{2})\s+([A-Z][A-Z0-9_]{2,})\b/g,
			'<ApiStatusBadge status="$1" /> **`$2`**',
		);

const escapeMdxText = (value: string): string =>
	normalizeProse(value)
		.split(/(`[^`]+`)/g)
		.map((part) =>
			part.startsWith("`") && part.endsWith("`") && part.length >= 2
				? part.replaceAll("|", "\\|")
				: escapePlainSegment(part),
		)
		.join("")
		.replaceAll(/\r?\n+/g, " ")
		.replaceAll(/\s+/g, " ")
		.trim();

const escapeMdxCodeCell = (value: string): string =>
	normalizeProse(value)
		.replaceAll("|", "\\|")
		.replaceAll(/\r?\n+/g, " ")
		.replaceAll(/\s+/g, " ")
		.trim();

const headingAnchor = (text: string): string =>
	text
		.toLowerCase()
		.replaceAll(/[`"'().,:/\\[\]{}?!*+@#$%^&=<>;|~]/g, "")
		.trim()
		.replaceAll(/\s+/g, "-");
const formatTagTitle = (tag: string): string => {
	if (tag === "Customer portal") return "Customer Portal";
	if (tag === "Usage alerts") return "Usage Alerts";
	if (tag === "Webhooks") return "Webhook Endpoints";
	return tag;
};

interface EndpointEntry {
	serverOnly: boolean;
	routeName: string;
	bodyValidator?: z.ZodType;
	method: string;
	path: string;
	operationId: string;
	summary: string;
	description: string;
	parameters: OpenApiParameter[];
	requestBodySchema: OpenApiSchema | null;
	responses: Record<string, OpenApiResponse>;
}

const schemaRefName = (
	schema: OpenApiSchema | null | undefined,
): string | null => {
	if (!schema?.$ref?.startsWith("#/components/schemas/")) return null;
	return schema.$ref.slice("#/components/schemas/".length);
};

const resolveSchema = (
	schema: OpenApiSchema | null | undefined,
	components: ReferenceComponents,
	depth = 0,
): OpenApiSchema | null => {
	if (!schema || depth > 6) return null;
	const refName = schemaRefName(schema);
	if (refName !== null) {
		return resolveSchema(components.schemas[refName], components, depth + 1);
	}
	if (schema.allOf) {
		const properties: Record<string, OpenApiSchema> = {};
		const required = new Set(schema.required);
		for (const part of schema.allOf) {
			const resolved = resolveSchema(part, components, depth + 1);
			if (!resolved?.properties) return schema;
			Object.assign(properties, resolved.properties);
			for (const field of resolved.required ?? []) required.add(field);
		}
		return {
			...schema,
			type: "object",
			properties: { ...properties, ...schema.properties },
			required: [...required],
		};
	}
	return schema;
};

const isSchemaNullable = (
	schema: OpenApiSchema | null | undefined,
	components: ReferenceComponents,
	depth = 0,
): boolean => {
	if (!schema || depth > 4) return false;
	if (schema.nullable === true) return true;
	const resolved = resolveSchema(schema, components, depth);
	if (!resolved) return false;
	if (resolved.nullable === true) return true;
	if (Array.isArray(resolved.type) && resolved.type.includes("null"))
		return true;
	if (Array.isArray(resolved.anyOf)) {
		return resolved.anyOf.some((branch) => {
			const b = resolveSchema(branch, components, depth + 1);
			return b?.type === "null";
		});
	}
	if (Array.isArray(resolved.oneOf)) {
		return resolved.oneOf.some((branch) => {
			const b = resolveSchema(branch, components, depth + 1);
			return b?.type === "null";
		});
	}
	return false;
};

const unwrapNonNullBranch = (
	schema: OpenApiSchema | null | undefined,
	components: ReferenceComponents,
	depth = 0,
): OpenApiSchema | null => {
	const resolved = resolveSchema(schema, components, depth);
	if (!resolved) return null;
	const branches = resolved.anyOf ?? resolved.oneOf;
	if (Array.isArray(branches)) {
		const nonNull = branches.filter((item) => {
			const b = resolveSchema(item, components, depth + 1);
			return b !== null && b.type !== "null";
		});
		if (nonNull.length === 1) {
			return unwrapNonNullBranch(nonNull[0], components, depth + 1);
		}
	}
	return resolved;
};

const describeType = (
	schema: OpenApiSchema | null | undefined,
	components: ReferenceComponents,
	depth = 0,
): string => {
	if (!schema || depth > 5) return "unknown";
	const nullableFlag = schema.nullable === true;
	const resolved = resolveSchema(schema, components, depth);
	if (!resolved) return "unknown";
	const isNull = nullableFlag || resolved.nullable === true;

	let base = "unknown";

	if (resolved.const !== undefined) {
		base = JSON.stringify(resolved.const);
	} else if (Array.isArray(resolved.enum)) {
		const vals = resolved.enum.slice(0, 8).map((v) => String(v));
		const suffix = resolved.enum.length > 8 ? ", ..." : "";
		base = `enum (${vals.join(" | ")}${suffix})`;
	} else if (Array.isArray(resolved.anyOf)) {
		const parts = resolved.anyOf
			.map((item) => describeType(item, components, depth + 1))
			.filter((part, idx, arr) => arr.indexOf(part) === idx);
		base = parts.slice(0, 4).join(" | ");
	} else if (Array.isArray(resolved.oneOf)) {
		const parts = resolved.oneOf
			.map((item) => describeType(item, components, depth + 1))
			.filter((part, idx, arr) => arr.indexOf(part) === idx);
		base = parts.slice(0, 4).join(" | ");
	} else if (resolved.type === "array") {
		const itemType = describeType(resolved.items, components, depth + 1);
		base = `${itemType}[]`;
	} else if (Array.isArray(resolved.type)) {
		base = resolved.type.join(" | ");
	} else if (
		(resolved.type === "object" || resolved.additionalProperties) &&
		!resolved.properties &&
		resolved.additionalProperties &&
		resolved.additionalProperties !== true
	) {
		const keyType = resolved.propertyNames
			? describeType(resolved.propertyNames, components, depth + 1)
			: "string";
		const valType = describeType(
			resolved.additionalProperties,
			components,
			depth + 1,
		);
		base = `Record<${keyType}, ${valType}>`;
	} else if (resolved.type) {
		base = resolved.type;
	} else if (resolved.properties) {
		base = "object";
	}

	if (isNull && !base.includes("null")) {
		return `${base} | null`;
	}
	return base;
};

const extractPrefixFromPattern = (pattern?: string): string | null => {
	if (!pattern) return null;
	const match = /^\^([a-z][a-z0-9_]*)_/.exec(pattern);
	return match?.[1] ?? null;
};

const isStringValue = (value: unknown): value is string =>
	Object.prototype.toString.call(value) === "[object String]";

const OBJECT_ID_PREFIXES = {
	account_balance: "bal",
	agent_authorization_policy: "agp",
	agent_identity: "agi",
	agent_order: "ago",
	agent_quote: "agq",
	audit_log: "al",
	benefit: "ben",
	benefit_fulfillment: "bfl",
	benefit_grant: "bgr",
	checkout_session: "cs",
	credit_note: "cn",
	customer: "cus",
	customer_balance_transaction: "cbt",
	customer_portal_session: "cps",
	discount: "di",
	entitlement_override: "eov",
	event: "evt",
	invoice: "in",
	invoice_item: "il",
	ledger_entry: "le",
	ledger_finding: "lfd",
	license_key: "lk",
	log: "log",
	meter: "mtr",
	operator_approval: "oap",
	payment_attempt: "pat",
	payment_intent: "pi",
	payment_link: "plink",
	payment_method: "pm",
	payment_receipt: "rcpt",
	payout: "po",
	price: "price",
	price_tier: "pt",
	product: "prod",
	refund: "ref",
	subscription: "sub",
	subscription_item: "si",
	subscription_schedule: "ss",
	subscription_seat: "seat",
	test_clock: "clock",
	transaction: "txn",
	usage_alert: "ua",
	usage_record: "mbur",
	webhook_delivery: "whd",
	webhook_endpoint: "we",
	x402_payment: "x402",
} satisfies Record<string, string>;

const prefixForObject = (objectName: string): string =>
	Object.entries(OBJECT_ID_PREFIXES).find(([key]) => key === objectName)?.[1] ??
	"obj";

const NULLABLE_INACTIVE_FIELDS = new Set([
	"deleted_at",
	"disabled_reason",
	"disabled_at",
	"failing_since",
	"throttled_until",
	"previous_secret_expires_at",
	"canceled_at",
	"ended_at",
	"revoked_at",
	"voided_at",
	"paused_at",
	"failure_code",
	"failure_message",
]);

const sampleStringForField = (
	name: string,
	version: string,
	format?: string,
	pattern?: string,
	objectHint?: string,
): string => {
	const prefix = extractPrefixFromPattern(pattern);
	if (prefix !== null) {
		return `${prefix}_01923f3a-7c2e-7000-8000-000000000001`;
	}
	const key = name.toLowerCase();
	if (format === "email" || key.includes("email")) return "elena@acme.test";
	if (format === "date-time" || key === "timestamp")
		return `${version}T09:00:00Z`;
	if (objectHint === "checkout_session" || objectHint === "payment_link") {
		const session = objectHint === "checkout_session";
		const token = session
			? "cs_pub_9Vk2sQ7pXn4TzL8mCbR1dHwYqF3jN0aE"
			: "plink_pub_Qx7mN2pV9kLr4TzB8cWd1HsYf3jA0eGu";
		const path = `/${session ? "checkout" : "buy"}/${token}`;
		if (key === "public_token" || key === "token") return token;
		if (key === "path") return path;
		if (key === "url") return checkoutBaseURL + path;
		if (key === "success_url")
			return session ? "/billing/success" : "/checkout/success";
		if (key === "cancel_url")
			return session ? "/billing/cancel" : "/checkout/cancel";
	}
	if (format === "uri" || key.includes("url"))
		return "https://hooks.example.com/senly";
	if (key === "api_version") return version;
	if (pattern === "^[a-f0-9]{64}$")
		return "7bcf065e7232a824df7ed4833dc735b266dee507f561c2de7456a828069bc73a";
	if (key === "currency") return "USD";
	if (key === "first_name") return "Elena";
	if (key === "last_name") return "Brooks";
	if (key === "name" || key === "display_name") return "Growth plan";
	if (key.includes("phone")) return "+254712345678";
	if (key.includes("time_zone")) return "UTC";
	if (key === "interval") return "month";
	if (key === "description" || key === "reason") return "Monthly subscription";
	if (key === "secret") return "whsec_c2VubHlfd2ViaG9va19zZWNyZXRfZXhhbXBsZQ==";
	if (key === "enabled_events") return "invoice.paid";
	if (key === "account_reference") return "ACC-7KQ4M2XD";
	if (key === "default_payment_method" || key === "payment_method_id")
		return "pm_01923f3a-7c2e-7000-8000-000000000001";
	if (key === "test_clock_id")
		return "clock_01923f3a-7c2e-7000-8000-000000000004";
	if (key === "customer_id") return "cus_01923f3a-7c2e-7000-8000-000000000001";
	if (key === "price_id") return "price_01923f3a-7c2e-7000-8000-000000000002";
	if (key === "product_id") return "prod_01923f3a-7c2e-7000-8000-000000000003";
	if (key === "subscription_id")
		return "sub_01923f3a-7c2e-7000-8000-000000000004";
	if (key === "invoice_id") return "in_01923f3a-7c2e-7000-8000-000000000005";
	if (key === "payment_intent_id")
		return "pi_01923f3a-7c2e-7000-8000-000000000006";
	if (key === "object_type") return objectHint ?? "customer";
	if (key === "object_id") {
		const targetPrefix = prefixForObject(objectHint ?? "customer");
		return `${targetPrefix}_01923f3a-7c2e-7000-8000-000000000001`;
	}
	if (key === "request_id") return "req_01923f3a-7c2e-7000-8000-000000000007";
	if (key === "external_id") return "usr_42";
	if (key === "id") {
		const idPrefix = objectHint ? prefixForObject(objectHint) : "id";
		return `${idPrefix}_01923f3a-7c2e-7000-8000-000000000001`;
	}
	if (key.endsWith("_id")) {
		const stem = key.slice(0, -3);
		return `${prefixForObject(stem)}_01923f3a-7c2e-7000-8000-000000000001`;
	}
	if (key === "status") return "active";
	if (key === "object") return objectHint ?? "object";
	return "example";
};

const sampleNumberForField = (name: string): number => {
	const key = name.toLowerCase();
	if (
		key.endsWith("_at") ||
		key === "frozen_time" ||
		key.includes("period_start") ||
		key.includes("period_end") ||
		key.includes("until") ||
		key.includes("since")
	) {
		return 1_795_600_000;
	}
	if (key === "sequence") return 1;
	if (key.includes("amount") || key.includes("price") || key.includes("cap"))
		return 1200;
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
	components: ReferenceComponents,
	fieldName = "",
	depth = 0,
	onlyRequired = false,
	maxFields = 24,
	objectHint?: string,
	method?: string,
): JsonValue | undefined => {
	const resolved = resolveSchema(schema, components, depth);
	if (!resolved || depth > 4) return undefined;

	if (
		NULLABLE_INACTIVE_FIELDS.has(fieldName) &&
		isSchemaNullable(schema, components)
	) {
		return null;
	}

	if (resolved.const !== undefined) return resolved.const;
	if (resolved.example !== undefined) return resolved.example;
	if (resolved.default !== undefined) return resolved.default;
	if (Array.isArray(resolved.enum) && resolved.enum.length > 0) {
		if (components.version === exampleVersion) {
			if (fieldName === "currency" && resolved.enum.includes("USD"))
				return "USD";
			if (fieldName === "alternate_currencies" && resolved.enum.includes("KES"))
				return "KES";
		}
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
			maxFields,
			objectHint,
			method,
		);
	}

	if (Array.isArray(resolved.oneOf) && resolved.oneOf.length > 0) {
		return synthesizeExample(
			resolved.oneOf[0],
			components,
			fieldName,
			depth + 1,
			onlyRequired,
			maxFields,
			objectHint,
			method,
		);
	}

	const type = Array.isArray(resolved.type)
		? (resolved.type.find((t) => t !== "null") ?? resolved.type[0])
		: resolved.type;

	if (type === "string") {
		return sampleStringForField(
			fieldName,
			components.version,
			resolved.format,
			resolved.pattern,
			objectHint,
		);
	}
	if (type === "integer" || type === "number") {
		return sampleNumberForField(fieldName);
	}
	if (type === "boolean") {
		return fieldName === "deleted" || fieldName.startsWith("has_more")
			? false
			: true;
	}
	if (type === "array") {
		const item = synthesizeExample(
			resolved.items,
			components,
			fieldName,
			depth + 1,
			onlyRequired,
			Math.min(maxFields, 10),
			objectHint,
		);
		return item === undefined ? [] : [item];
	}
	if (type === "object" || resolved.properties) {
		if (!resolved.properties) {
			if (fieldName === "balances") return { USD: 1200, KES: 150000 };
			return {};
		}
		const objProp = resolveSchema(resolved.properties.object, components);
		const detectedObject = isStringValue(objProp?.const)
			? objProp.const
			: Array.isArray(objProp?.enum) && isStringValue(objProp.enum[0])
				? objProp.enum[0]
				: undefined;
		const localHint =
			detectedObject && detectedObject !== "event"
				? detectedObject
				: objectHint;
		const required = new Set(resolved.required ?? []);
		const entries = Object.entries(resolved.properties);
		const picked = onlyRequired
			? entries.filter(([k]) => required.has(k))
			: entries;
		const completeCheckout =
			(depth === 0 && detectedObject === "checkout_session") ||
			detectedObject === "checkout_session_line_item";
		const limit = onlyRequired
			? Math.min(maxFields, 8)
			: completeCheckout
				? picked.length
				: maxFields;
		const finalEntries =
			picked.length > 0
				? picked.filter(
						([key], index) => index < limit || key.startsWith("has_more_"),
					)
				: entries.slice(0, 6);
		const obj: Record<string, JsonValue> = {};
		for (const [k, prop] of finalEntries) {
			const childHint =
				k === "id" && detectedObject === "event" ? "event" : localHint;
			const val = synthesizeExample(
				prop,
				components,
				k,
				depth + 1,
				false,
				Math.min(maxFields, 12),
				childHint,
			);
			if (val !== undefined) obj[k] = val;
		}
		if (detectedObject === "event" && isStringValue(obj.timestamp)) {
			obj.created_at = Date.parse(obj.timestamp) / 1000;
		}
		return checkoutExample(obj, method);
	}

	return undefined;
};

const formatPropertyDescription = (
	prop: OpenApiSchema,
	resolved: OpenApiSchema | null,
): string => {
	const baseDesc = prop.description ?? resolved?.description ?? "";
	const notes: string[] = [];
	if (baseDesc) notes.push(baseDesc);

	const defaultVal = prop.default ?? resolved?.default;
	if (defaultVal !== undefined) {
		notes.push(`Default: \`${JSON.stringify(defaultVal)}\`.`);
	}

	if (resolved && Array.isArray(resolved.enum) && resolved.enum.length > 8) {
		const allValues = resolved.enum.map((v) => `\`${String(v)}\``).join(", ");
		notes.push(`Values: ${allValues}.`);
	}

	if (
		resolved?.maxLength !== undefined &&
		!baseDesc.includes(String(resolved.maxLength))
	) {
		notes.push(`Max length: \`${resolved.maxLength}\`.`);
	}

	return notes.join(" ");
};

const extractSchemaProperties = (
	schema: OpenApiSchema | null | undefined,
	components: ReferenceComponents,
	options: {
		prefix?: string;
		maxDepth?: number;
		depth?: number;
		visitedRefs?: Set<string>;
		stopAtLinkedSchemas?: Map<string, ResourceObjectLink>;
	} = {},
): PropertyRow[] => {
	const prefix = options.prefix ?? "";
	const maxDepth = options.maxDepth ?? 2;
	const depth = options.depth ?? 0;
	const visitedRefs = options.visitedRefs ?? new Set<string>();
	const stopAtLinkedSchemas = options.stopAtLinkedSchemas;

	const resolved = unwrapNonNullBranch(schema, components);
	if (!resolved?.properties) return [];

	const requiredSet = new Set(resolved.required ?? []);
	const rows: PropertyRow[] = [];

	for (const [name, prop] of Object.entries(resolved.properties)) {
		const fullName = prefix ? `${prefix}.${name}` : name;
		const propRef = schemaRefName(prop) ?? schemaRefName(prop.allOf?.[0]);
		const propResolved = unwrapNonNullBranch(prop, components);
		const nullable = isSchemaNullable(prop, components);
		const linked =
			propRef !== null && stopAtLinkedSchemas
				? stopAtLinkedSchemas.get(propRef)
				: undefined;

		let typeText = describeType(prop, components);
		let desc = formatPropertyDescription(prop, propResolved);
		if (name === "api_version") {
			desc = desc.replace(
				/e\.g\. '\d{4}-\d{2}-\d{2}'/,
				`e.g. '${components.version}'`,
			);
		}

		if (linked) {
			typeText = linked.label;
			const linkNote = `See [${linked.label}](${REFERENCE_URL}/${linked.slug}#${linked.anchor}).`;
			desc = desc ? `${desc} ${linkNote}` : linkNote;
		}

		rows.push({
			name: fullName,
			type: typeText,
			required: requiredSet.has(name),
			nullable,
			description: desc,
		});

		if (linked && prop.allOf) {
			for (const part of prop.allOf) {
				if (!part.properties) continue;
				rows.push(
					...extractSchemaProperties(part, components, {
						prefix: fullName,
						depth: depth + 1,
						maxDepth,
						stopAtLinkedSchemas,
					}),
				);
			}
		}
		if (linked || depth >= maxDepth) continue;
		if (propRef !== null && visitedRefs.has(propRef)) continue;

		const nextVisited = new Set(visitedRefs);
		if (propRef !== null) nextVisited.add(propRef);

		if (propResolved?.properties) {
			rows.push(
				...extractSchemaProperties(propResolved, components, {
					prefix: fullName,
					maxDepth,
					depth: depth + 1,
					visitedRefs: nextVisited,
					stopAtLinkedSchemas,
				}),
			);
		} else if (propResolved?.type === "array" && propResolved.items) {
			const itemRef = schemaRefName(propResolved.items);
			const itemResolved = unwrapNonNullBranch(propResolved.items, components);
			const itemLinked =
				itemRef !== null && stopAtLinkedSchemas
					? stopAtLinkedSchemas.get(itemRef)
					: undefined;
			if (itemLinked) {
				const last = rows[rows.length - 1];
				if (last) {
					const linkNote = `Items: [${itemLinked.label}](${REFERENCE_URL}/${itemLinked.slug}#${itemLinked.anchor}).`;
					last.description = last.description
						? `${last.description} ${linkNote}`
						: linkNote;
				}
			} else if (
				itemResolved?.properties &&
				(itemRef === null || !nextVisited.has(itemRef))
			) {
				const arrVisited = new Set(nextVisited);
				if (itemRef !== null) arrVisited.add(itemRef);
				rows.push(
					...extractSchemaProperties(itemResolved, components, {
						prefix: `${fullName}[]`,
						maxDepth,
						depth: depth + 1,
						visitedRefs: arrVisited,
						stopAtLinkedSchemas,
					}),
				);
			}
		}
	}

	return rows;
};

const renderPropertyTable = (
	rows: PropertyRow[],
	mode: "request" | "response",
): string[] => {
	if (rows.length === 0) return [];
	if (mode === "request") {
		const lines = [
			"| Field | Type | Required | Description |",
			"| --- | --- | --- | --- |",
		];
		for (const row of rows) {
			lines.push(
				`| \`${row.name}\` | \`${escapeMdxCodeCell(row.type)}\` | ${row.required ? "**Required**" : "Optional"} | ${escapeMdxText(row.description)} |`,
			);
		}
		return lines;
	}

	const lines = [
		"| Field | Type | Nullable | Description |",
		"| --- | --- | --- | --- |",
	];
	for (const row of rows) {
		lines.push(
			`| \`${row.name}\` | \`${escapeMdxCodeCell(row.type)}\` | ${row.nullable ? "Yes" : "No"} | ${escapeMdxText(row.description)} |`,
		);
	}
	return lines;
};

const renderWebhookDataTable = (rows: PropertyRow[]): string[] => {
	if (rows.length === 0) return [];
	const lines = [
		"| Field | Type | Required | Description |",
		"| --- | --- | --- | --- |",
	];
	for (const row of rows) {
		const desc = row.description.includes("](/docs/api/")
			? row.description
			: escapeMdxText(row.description);
		lines.push(
			`| \`${row.name}\` | \`${escapeMdxCodeCell(row.type)}\` | ${row.required ? "**Required**" : "Optional"} | ${desc} |`,
		);
	}
	return lines;
};

const schemaVariants = (schema: OpenApiSchema): OpenApiSchema[] => {
	const branches = schema.anyOf ?? schema.oneOf;
	if (branches) return branches.flatMap(schemaVariants);
	for (const name of schema.required ?? []) {
		const alternatives = schema.properties?.[name]?.oneOf;
		if (!alternatives?.every((choice) => choice.properties?.type?.const))
			continue;
		return alternatives.map((choice) => ({
			...schema,
			properties: { ...schema.properties, [name]: choice },
		}));
	}
	return [schema];
};

const renderSchemaTables = (
	schema: OpenApiSchema,
	components: ReferenceComponents,
	mode: "request" | "response",
): string[] => {
	const variants = schemaVariants(schema);
	return variants.flatMap((variant) => {
		const rows = extractSchemaProperties(variant, components, { maxDepth: 2 });
		if (!rows.length) return [];
		const discriminator = rows.findLast(
			(row) =>
				(row.name === "status" || row.name.endsWith(".type")) &&
				row.type.startsWith('"'),
		);
		const label =
			variants.length > 1 && discriminator
				? [`\`${discriminator.name}: ${discriminator.type}\``, ""]
				: [];
		return ["", ...label, ...renderPropertyTable(rows, mode)];
	});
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

const schemaIdentity = (
	schema: OpenApiSchema | null | undefined,
	components: ReferenceComponents,
): string | null => {
	const ref = schemaRefName(schema);
	if (ref !== null) return ref;
	const resolved = resolveSchema(schema, components);
	if (!resolved?.properties) return null;
	return Object.keys(resolved.properties).sort().join(",");
};

const findPrimaryResourceSchema = (
	endpoints: EndpointEntry[],
	components: ReferenceComponents,
): { schema: OpenApiSchema; refName: string | null } | null => {
	const retrieve = endpoints.find(
		(e) =>
			e.method === "get" &&
			e.path.endsWith("/{id}") &&
			extractSuccessResponseSchema(e.responses) !== null,
	);
	if (retrieve) {
		const res = extractSuccessResponseSchema(retrieve.responses);
		if (res) {
			const resolved = resolveSchema(res.schema, components);
			if (resolved?.properties) {
				return { schema: res.schema, refName: schemaRefName(res.schema) };
			}
		}
	}

	const create = endpoints.find(
		(e) =>
			e.method === "post" &&
			!e.path.includes("/{") &&
			extractSuccessResponseSchema(e.responses) !== null,
	);
	if (create) {
		const res = extractSuccessResponseSchema(create.responses);
		if (res) {
			const resolved = resolveSchema(res.schema, components);
			if (resolved?.properties) {
				return { schema: res.schema, refName: schemaRefName(res.schema) };
			}
		}
	}

	const list = endpoints.find(
		(e) =>
			e.method === "get" &&
			!e.path.includes("/{") &&
			extractSuccessResponseSchema(e.responses) !== null,
	);
	if (list) {
		const res = extractSuccessResponseSchema(list.responses);
		const resolved = res ? resolveSchema(res.schema, components) : null;
		const dataItems = resolved?.properties?.data?.items;
		const itemResolved = resolveSchema(dataItems, components);
		if (dataItems && itemResolved?.properties) {
			return { schema: dataItems, refName: schemaRefName(dataItems) };
		}
	}

	return null;
};

const sdkName = (entry: EndpointEntry) =>
	entry.routeName === "benefits.files.upload"
		? "billing.$api.benefits.files.upload"
		: `billing.${entry.routeName}`;

const accessLabel = (entry: EndpointEntry) =>
	entry.serverOnly
		? "Server SDK"
		: entry.path.startsWith("/test_clocks")
			? "Test HTTP"
			: "HTTP";

const renderSdkExample = (
	entry: EndpointEntry,
	method: string,
	body: JsonValue | undefined,
): string => {
	const input: Record<string, JsonValue> = {};
	for (const param of entry.parameters) {
		if (
			!param.name ||
			!param.required ||
			(param.in !== "path" && param.in !== "query")
		)
			continue;
		input[param.name] =
			param.schema?.example ??
			(param.name === "period_start"
				? "2026-12-01T00:00:00Z"
				: param.name === "period_end"
					? "2027-01-01T00:00:00Z"
					: param.name === "key"
						? "api-requests"
						: param.schema?.pattern?.startsWith("^il_")
							? "il_1"
							: sampleStringForField(
									param.name,
									"",
									param.schema?.format,
									param.schema?.pattern,
								));
	}
	if (body instanceof Object) Object.assign(input, body);
	if (method === "benefits.files.upload") {
		return [
			"An upload needs the original multipart request. After checking that the user can edit this benefit, pass the request to `billing.$api` with the benefit ID. The request needs a `file` field and a `Content-Length` header.",
			"",
			'```ts title="src/upload.ts"',
			'import { billing } from "./billing";',
			"",
			"export async function uploadFile(request: Request, id: string) {",
			"  return billing.$api.benefits.files.upload({ params: { id }, request });",
			"}",
			"```",
		].join("\n");
	}
	const fields = Object.entries(input).map(([key, value]) => {
		let expression = JSON.stringify(value, null, 2).replaceAll("\n", "\n  ");
		if (
			method === "meters.usage" &&
			(key === "period_start" || key === "period_end")
		) {
			expression = `new Date(${expression})`;
		}
		if (method === "meters.create" && key === "aggregation")
			expression = `shared.UsageAggregation.${value}`;
		if (method === "creditNotes.create" && key === "outcome")
			expression = `shared.CreditNoteOutcome.${value}`;
		return `  ${key}: ${expression},`;
	});
	const args = [fields.length ? `{\n${fields.join("\n")}\n}` : "{}"];
	if (["post", "put", "patch"].includes(entry.method)) {
		args.push(
			`{ idempotencyKey: "${slugify(method.replaceAll(".", "-"))}-01" }`,
		);
	}
	return [
		'```ts title="src/example.ts"',
		...(fields.some((field) => field.includes("shared."))
			? ['import { shared } from "@senlys/core";']
			: []),
		'import { billing } from "./billing";',
		"",
		`const result = await billing.${method}(${args.join(", ")});`,
		"```",
	].join("\n");
};

const renderRequestExamples = (
	entry: EndpointEntry,
	components: ReferenceComponents,
): string => {
	const upper = entry.method.toUpperCase();
	const isWrite = upper === "POST" || upper === "PUT" || upper === "PATCH";
	const displayPath = entry.path.replaceAll(/\{([^}]+)\}/g, ":$1");
	const url = `http://localhost:3000/api/billing${displayPath}`;

	const body = entry.requestBodySchema;
	const hosted =
		body &&
		schemaVariants(body).find(
			(variant) =>
				variant.properties?.selection?.properties?.type?.const === "hosted",
		);
	const generatedBody =
		entry.operationId === "payCheckoutSessionByToken" &&
		body?.properties?.phone_number
			? {
					phone_number: sampleStringForField(
						"phone_number",
						components.version,
					),
				}
			: synthesizeExample(hosted ?? body, components, "", 0, true);
	const sampleBody = requestExample(entry.routeName, generatedBody);
	const validation = entry.bodyValidator?.safeParse(sampleBody);
	if (validation && !validation.success) {
		throw new Error(
			`${components.version} ${entry.routeName}: ${validation.error.message}`,
		);
	}
	if (entry.serverOnly)
		return renderSdkExample(entry, entry.routeName, sampleBody);
	const hasBody = sampleBody !== undefined;
	const bodyJson = hasBody ? JSON.stringify(sampleBody, null, 2) : "";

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
	if (entry.path.endsWith(".pdf") || entry.path.endsWith("/pdf")) {
		curlLines[0] += " --output document.pdf";
		tsLines.push("const pdf = await response.blob();");
	} else if (!entry.responses["204"]) {
		tsLines.push("const data = await response.json();");
	}

	return [
		'<CodeBlockTabs groupId="api-lang" persist defaultValue="curl">',
		"<CodeBlockTabsList>",
		'\t<CodeBlockTabsTrigger value="curl">cURL</CodeBlockTabsTrigger>',
		'\t<CodeBlockTabsTrigger value="ts">TypeScript</CodeBlockTabsTrigger>',
		"</CodeBlockTabsList>",
		'<CodeBlockTab value="curl">',
		"",
		'```bash title="Terminal"',
		...curlLines,
		"```",
		"",
		"</CodeBlockTab>",
		'<CodeBlockTab value="ts">',
		"",
		'```ts title="request.ts"',
		...tsLines,
		"```",
		"",
		"</CodeBlockTab>",
		"</CodeBlockTabs>",
	].join("\n");
};

const exampleNotes = (entry: EndpointEntry): string[] => {
	if (entry.serverOnly) return [];
	const values = entry.parameters
		.filter((p) => p.in === "path")
		.map((p) => "`:" + p.name + "`");
	const notes: string[] = [];
	if (values.length) {
		const source = entry.path.startsWith("/test_clocks")
			? "the test clock ID"
			: entry.path.startsWith("/pay/")
				? "the token from the invoice payment link"
				: entry.path.startsWith("/payment_links/")
					? "the public token from the payment link"
					: entry.path.startsWith("/checkout/")
						? "the checkout session’s public token"
						: "the portal session token";
		notes.push(
			`Replace ${values.join(" and ")} with ${source}${values.length > 1 ? " and the corresponding record ID" : ""}.`,
		);
	}
	if (
		entry.routeName.endsWith("reportTransaction") ||
		entry.routeName.endsWith("reportTransactionByPublicToken")
	)
		notes.push("Use the transaction ID from the customer’s transfer.");
	if (entry.routeName === "checkout.sessions.payByPublicToken")
		notes.push("Use the selection from the payment options for this session.");
	return notes.length ? [notes.join(" "), ""] : [];
};

const renderEndpointSection = (
	entry: EndpointEntry,
	components: ReferenceComponents,
	primaryObjectInfo: {
		identity: string | null;
		heading: string;
		anchor: string;
	} | null,
): string => {
	const upper = entry.method.toUpperCase();
	const heading = entry.summary || `${upper} ${entry.path}`;
	const parts: string[] = [
		`## ${escapeMdxText(heading)}`,
		"",
		entry.serverOnly
			? `**Server SDK** · \`${sdkName(entry)}()\``
			: `<ApiEndpoint method="${upper}" path="${entry.path}" />`,
	];

	if (entry.description && entry.description !== entry.summary) {
		for (const paragraph of operationDescription(
			entry.routeName,
			entry.description,
		)) {
			const text = entry.serverOnly
				? paragraph
						.replaceAll(
							"Requires an Idempotency-Key header.",
							"Pass `idempotencyKey` in the second argument.",
						)
						.replaceAll(
							"Accepts an Idempotency-Key header",
							"You can pass `idempotencyKey` in the second argument",
						)
						.replaceAll("an Idempotency-Key header", "an idempotency key")
						.replaceAll("Idempotency-Key", "idempotency key")
				: paragraph;
			parts.push("", escapeMdxText(text));
		}
	}

	const parameters = entry.parameters;
	if (parameters.length > 0) {
		parts.push(
			"",
			"### Parameters",
			"",
			"| Name | In | Type | Required | Description |",
			"| --- | --- | --- | --- | --- |",
		);
		for (const param of parameters) {
			const keyOption = entry.serverOnly && param.name === "Idempotency-Key";
			const name = keyOption ? "idempotencyKey" : (param.name ?? "");
			const location = entry.serverOnly
				? keyOption
					? "options"
					: "input"
				: (param.in ?? "");
			const type =
				entry.routeName === "meters.usage" &&
				(name === "period_start" || name === "period_end")
					? "Date"
					: describeType(param.schema, components);
			const required = param.required === true ? "**Required**" : "Optional";
			const desc = keyOption
				? "Reuse this key when retrying the same operation."
				: param.description
					? escapeMdxText(param.description)
					: "";
			parts.push(
				`| \`${name}\` | \`${location}\` | \`${escapeMdxCodeCell(type)}\` | ${required} | ${desc} |`,
			);
		}
	}

	if (entry.requestBodySchema) {
		const body = renderSchemaTables(
			entry.requestBodySchema,
			components,
			"request",
		);
		if (body.length) parts.push("", "### Request body", ...body);
	}

	parts.push(
		"",
		"### Example request",
		"",
		...exampleNotes(entry),
		renderRequestExamples(entry, components),
	);

	for (const [status, response] of Object.entries(entry.responses)) {
		const schema = response.content?.["application/json"]?.schema;
		if (!status.startsWith("2") || !schema) continue;
		const resIdentity = schemaIdentity(schema, components);
		if (
			primaryObjectInfo?.identity !== null &&
			primaryObjectInfo !== null &&
			resIdentity === primaryObjectInfo.identity
		) {
			parts.push(
				"",
				`### Response (\`${status}\`)`,
				"",
				`Returns [${primaryObjectInfo.heading}](#${primaryObjectInfo.anchor}).`,
			);
		} else {
			const fields = renderSchemaTables(schema, components, "response");
			if (fields.length > 0) {
				parts.push("", `### Response fields (\`${status}\`)`, ...fields);
			}
		}

		const sampleRes = synthesizeExample(
			schema,
			components,
			"",
			0,
			false,
			24,
			undefined,
			entry.routeName,
		);
		if (sampleRes !== undefined) {
			parts.push(
				"",
				`### Example response (\`${status}\`)`,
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
	components: ReferenceComponents,
	primaryObject: {
		schema: OpenApiSchema;
		refName: string | null;
		heading: string;
		anchor: string;
	} | null,
): string => {
	const overview =
		describeTag(title) ?? `Operations and response fields for ${title}.`;

	const frontmatter = [
		"---",
		`title: ${JSON.stringify(title)}`,
		`description: ${JSON.stringify(overview)}`,
		"---",
	].join("\n");

	const summaryRows = endpoints.map((entry) => {
		const upper = entry.method.toUpperCase();
		const heading = escapeMdxText(entry.summary || `${upper} ${entry.path}`);
		const anchor = headingAnchor(heading);
		const method = entry.serverOnly
			? `\`${sdkName(entry)}\``
			: `<ApiMethodBadge method="${upper}" /> \`${entry.path}\``;
		return `| ${accessLabel(entry)} | ${method} | [${heading}](#${anchor}) |`;
	});

	const objectSection: string[] = [];
	const primaryObjectInfo = primaryObject
		? {
				identity: schemaIdentity(primaryObject.schema, components),
				heading: primaryObject.heading,
				anchor: primaryObject.anchor,
			}
		: null;

	if (primaryObject) {
		const objFields = extractSchemaProperties(
			primaryObject.schema,
			components,
			{ maxDepth: 2 },
		);
		if (objFields.length > 0) {
			objectSection.push(
				`## ${primaryObject.heading}`,
				"",
				...renderPropertyTable(objFields, "response"),
				"",
			);
			const exampleObj = synthesizeExample(
				primaryObject.schema,
				components,
				"",
				0,
				false,
				28,
			);
			if (exampleObj !== undefined) {
				objectSection.push(
					"```json",
					JSON.stringify(exampleObj, null, 2),
					"```",
					"",
				);
			}
		}
	}

	const sections = endpoints.map((entry) =>
		renderEndpointSection(entry, components, primaryObjectInfo),
	);

	return [
		frontmatter,
		"",
		overview,
		"",
		endpoints.every((entry) => entry.serverOnly)
			? "Use the `billing` object from [manual setup](/docs/manual-setup) in your server code. Replace sample IDs with your own records and use a new idempotency key for each new write."
			: endpoints.some((entry) => entry.path.startsWith("/test_clocks"))
				? "Set `NODE_ENV=development` and `testClocks: true` to try these routes with a [test clock](/docs/test-clocks)."
				: endpoints.some((entry) => entry.serverOnly)
					? "Use the [server SDK](/docs/api#base-url-and-conventions) for methods on `billing`. For HTTP requests, append the listed path to `/api/billing`."
					: "Send these HTTP requests to your billing server under `/api/billing`.",
		"",
		"| Access | Method or path | Operation |",
		"| --- | --- | --- |",
		...summaryRows,
		"",
		...objectSection,
		...sections.flatMap((section) => [section, ""]),
	].join("\n");
};

const eventDescriptions = new Map<string, string>([
	[
		"checkout_session.completed",
		"The buyer completed checkout after payment settled or with nothing due.",
	],
	[
		"checkout_session.expired",
		"The session closed before the buyer completed checkout.",
	],
	[
		"checkout_session.updated",
		"The buyer applied a promotion code or changed the session currency.",
	],
	["discount.max_uses_reached", "The discount reached its redemption limit."],
	["discount.redeemed", "Senly recorded a use of the discount."],
	["operator_approval.created", "An action needs approval from an operator."],
	["operator_approval.approved", "An operator approved the requested action."],
	["operator_approval.canceled", "An operator canceled the approval request."],
	["benefit_grant.granted", "The customer gained access to the benefit."],
	["invoice.vat_relief_recorded", "Senly recorded VAT relief on the invoice."],
	["invoice.paid", "The invoice balance reached zero."],
	[
		"invoice.payment_reminder",
		"A payment reminder is due for an unpaid invoice.",
	],
	["invoice.payment_failed", "A payment attempt for the invoice failed."],
	["invoice.payment_succeeded", "A payment toward the invoice succeeded."],
	[
		"invoice.payment_retry_upcoming",
		"The next scheduled payment retry is approaching.",
	],
	["invoice.upcoming", "A subscription renewal is approaching."],
	[
		"invoice.marked_uncollectible",
		"Senly marked the unpaid invoice as uncollectible.",
	],
	[
		"subscription.trial_will_end",
		"The subscription is approaching the end of its trial.",
	],
	["payment_receipt.credited", "The payment increased the customer’s balance."],
	[
		"payment_receipt.unmatched",
		"Senly received a payment without a matching payment attempt.",
	],
	[
		"payment_receipt.needs_review",
		"An operator needs to review the payment before Senly can apply it.",
	],
	[
		"payment_intent.requires_reconciliation",
		"The payment needs review before Senly can confirm its outcome.",
	],
	[
		"benefit_grant.manual_revocation_required",
		"An operator needs to remove the customer’s access.",
	],
	[
		"webhook_endpoint.delivery_failing",
		"Repeated deliveries to the endpoint failed.",
	],
	["webhook_endpoint.test", "Senly sent a test event to the endpoint."],
	["customer.state_changed", "The customer’s billing or access state changed."],
	[
		"meter.threshold_reached",
		"Usage on the meter reached a configured threshold.",
	],
	["ledger.finding_detected", "A ledger check found an inconsistency."],
	["provider.account_changed", "The provider account changed."],
	["provider.network_recovered", "The payment network recovered."],
	[
		"provider.network_unhealthy",
		"The payment network failed its health check.",
	],
	[
		"x402_payment.delivery_lost",
		"The transfer failed after the server delivered the paid response.",
	],
	[
		"x402_payment.undelivered",
		"The transfer settled without a record of delivery for the paid response.",
	],
]);

const humanizeEventDescription = (
	eventName: string,
	summary: string,
): string => {
	if (summary && summary.trim() !== eventName) {
		return summary;
	}
	const description = eventDescriptions.get(eventName);
	if (description) return description;
	const [rawResource = "resource", rawAction = "updated"] =
		eventName.split(".");
	const resource = rawResource.replaceAll("_", " ");
	const action = rawAction.replaceAll("_", " ");
	if (action === "review required") return `The ${resource} needs review.`;
	if (action === "processing" || action === "advancing" || action === "ready")
		return `The ${resource} is ${action}.`;
	if (action === "succeeded" || action === "failed" || action === "expired")
		return `The ${resource} ${action}.`;
	return `The ${resource} was ${action}.`;
};

const ENVELOPE_DESCRIPTIONS = {
	id: "Prefixed event ID (`evt_...`), constant across every retry and replay of the event.",
	object: 'Object discriminator (`"event"`).',
	type: "Exact event type name such as `customer.created` or `invoice.paid`.",
	created_at: "Unix timestamp in seconds when Senly recorded the event.",
	timestamp: "ISO-8601 UTC timestamp string when Senly recorded the event.",
	sequence:
		"Monotonic per-object event counter for detecting out-of-order deliveries; `null` when no object applies.",
	object_type:
		"Primary resource type such as `customer`, `subscription`, or `invoice` (`null` when no single resource applies).",
	object_id:
		"Prefixed primary resource ID such as `cus_...`, `sub_...`, or `in_...` (`null` when no single resource applies).",
	request_id:
		"Request ID that initiated the change, or `null` for background worker events.",
	data: 'Event payload object. Delivered on `event_shape: "snapshot"` endpoints and omitted on `event_shape: "thin"` endpoints when `object_type` and `object_id` are present.',
} satisfies Record<string, string>;

const describeEnvelopeField = (
	fieldName: string,
	version: string,
): string | undefined =>
	fieldName === "api_version"
		? `API version that shaped the event payload (for example \`${version}\`). Matches the \`senly-version\` header.`
		: Object.entries(ENVELOPE_DESCRIPTIONS).find(
				([key]) => key === fieldName,
			)?.[1];

interface WebhookEntry {
	event: string;
	summary: string;
	parameters: OpenApiParameter[];
	envelopeSchema: OpenApiSchema | null;
	dataSchema: OpenApiSchema | null;
}

const WEBHOOK_EVENT_DOMAINS = [
	{
		slug: "customers-and-access",
		title: "Customers & Access Events",
		description:
			"Webhook event payloads for customers, customer balance transactions, benefits, benefit grants, fulfillments, entitlement overrides, and license keys.",
		prefixes: [
			"customer",
			"customer_balance_transaction",
			"benefit",
			"benefit_grant",
			"benefit_fulfillment",
			"entitlement_override",
			"license_key",
		],
	},
	{
		slug: "catalog-and-subscriptions",
		title: "Catalog & Subscription Events",
		description:
			"Webhook event payloads for products, prices, discounts, usage meters, usage records, subscriptions, items, schedules, and seats.",
		prefixes: [
			"product",
			"price",
			"discount",
			"meter",
			"usage_record",
			"subscription",
			"subscription_item",
			"subscription_schedule",
			"subscription_seat",
		],
	},
	{
		slug: "invoices-and-ledger",
		title: "Invoices & Ledger Events",
		description:
			"Webhook event payloads for invoices, invoice items, credit notes, account balances, and ledger entries.",
		prefixes: [
			"invoice",
			"invoice_item",
			"credit_note",
			"account_balance",
			"ledger",
		],
	},
	{
		slug: "payments-and-checkout",
		title: "Payments & Checkout Events",
		description:
			"Webhook event payloads for checkout sessions, payment links, payment intents, attempts, methods, receipts, and x402 payments.",
		prefixes: [
			"checkout_session",
			"payment_link",
			"payment_intent",
			"payment_attempt",
			"payment_method",
			"payment_receipt",
			"x402_payment",
		],
	},
	{
		slug: "refunds-and-payouts",
		title: "Refunds & Payout Events",
		description:
			"Webhook event payloads for refunds, payouts, transactions, and payment provider status updates.",
		prefixes: ["refund", "payout", "transaction", "provider"],
	},
	{
		slug: "agents-and-operations",
		title: "Agents & Operations Events",
		description:
			"Webhook event payloads for autonomous agents, policies, quotes, orders, operator approvals, webhook endpoints, deliveries, events, audit logs, and test clocks.",
		prefixes: [
			"agent_identity",
			"agent_authorization_policy",
			"agent_quote",
			"agent_order",
			"operator_approval",
			"webhook_endpoint",
			"webhook_delivery",
			"event",
			"audit_log",
			"test_clock",
		],
	},
] as const;

const snapshotStatuses = new Map<string, string>([
	["benefit_fulfillment.delivered", "DELIVERED"],
	["benefit_grant.failed", "FAILED"],
	["checkout_session.completed", "COMPLETE"],
	["payment_receipt.credited", "credited"],
	["x402_payment.delivery_lost", "DELIVERY_LOST"],
]);

const snapshotFields = (sample: JsonValue, event: string, prefix: string) => {
	if (!isExampleObject(sample)) return sample;
	const data = sample.data;
	if (!isExampleObject(data)) return sample;
	const resource = data.object === prefix ? data : data[prefix];
	if (!isExampleObject(resource)) return sample;
	const status = snapshotStatuses.get(event) ?? resource.status;
	const fields = Object.fromEntries(
		Object.entries(resource).filter(
			([key]) =>
				[
					"id",
					"object",
					"currency",
					"customer_id",
					"status",
					"frozen_time",
				].includes(key) || key.startsWith("has_more_"),
		),
	);
	const excerpt = { ...fields, status };
	return {
		...sample,
		data: resource === data ? excerpt : { [prefix]: excerpt },
	};
};

const renderWebhookDomainPage = (
	domain: (typeof WEBHOOK_EVENT_DOMAINS)[number],
	domainGroups: Array<[string, WebhookEntry[]]>,
	components: ReferenceComponents,
	linkedSchemas: Map<string, ResourceObjectLink>,
): string => {
	const eventCount = domainGroups.reduce(
		(sum, [, list]) => sum + list.length,
		0,
	);
	const sections: string[] = [];
	for (const [prefix, groupEntries] of domainGroups) {
		sections.push(`## \`${prefix}.*\``, "");

		sections.push(
			"| Event | `data` keys | Description |",
			"| --- | --- | --- |",
		);
		for (const entry of groupEntries) {
			const resolvedData = resolveSchema(entry.dataSchema, components);
			const dataKeys = resolvedData?.properties
				? Object.keys(resolvedData.properties)
						.map((k) => `\`${k}\``)
						.join(", ")
				: "None";
			const desc = escapeMdxText(
				humanizeEventDescription(entry.event, entry.summary),
			);
			sections.push(
				`| [\`${entry.event}\`](#${headingAnchor(entry.event)}) | ${dataKeys} | ${desc} |`,
			);
		}
		sections.push("");

		const sampleEvent =
			groupEntries.find((entry) => snapshotStatuses.has(entry.event)) ??
			groupEntries.find((entry) => entry.event === `${prefix}.created`) ??
			groupEntries[0];
		if (sampleEvent?.envelopeSchema) {
			const sampleJson = synthesizeExample(
				sampleEvent.envelopeSchema,
				components,
				"",
				0,
				false,
				18,
				prefix,
			);
			if (sampleJson !== undefined) {
				sections.push(
					`<details>`,
					`<summary>Example snapshot fields (\`${sampleEvent.event}\`)</summary>`,
					"",
					"```json",
					JSON.stringify(
						snapshotFields(sampleJson, sampleEvent.event, prefix),
						null,
						2,
					),
					"```",
					"",
					`</details>`,
					"",
				);
			}
		}

		for (const entry of groupEntries) {
			sections.push(`### \`${entry.event}\``, "");
			sections.push(
				escapeMdxText(humanizeEventDescription(entry.event, entry.summary)),
				"",
			);

			const dataRows = extractSchemaProperties(entry.dataSchema, components, {
				prefix: "data",
				maxDepth: 2,
				stopAtLinkedSchemas: linkedSchemas,
			});
			if (dataRows.length > 0) {
				sections.push(...renderWebhookDataTable(dataRows), "");
			}
		}
	}

	return [
		"---",
		`title: ${JSON.stringify(domain.title)}`,
		`description: ${JSON.stringify(domain.description)}`,
		"---",
		"",
		`These ${eventCount} events cover ${domainGroups.length} resource groups. Find the event name in the delivery’s \`type\` field, then check its fields below. See [Webhook Events](${REFERENCE_URL}/webhook-events) for delivery headers and message formats.`,
		"",
		...sections,
	].join("\n");
};

const renderWebhookEventFiles = (
	doc: OpenApiDocument,
	components: ReferenceComponents,
	linkedSchemas: Map<string, ResourceObjectLink>,
): ApiReferenceFile[] => {
	// SAFETY: OpenAPI 3.1 webhooks map event names to PathItem-like objects with a post operation.
	const rawWebhooks = doc.webhooks as Record<
		string,
		{ post?: OpenApiOperation } | undefined
	>;

	const entries: WebhookEntry[] = [];
	for (const [eventName, webhook] of Object.entries(rawWebhooks).sort(
		([a], [b]) => a.localeCompare(b),
	)) {
		const post = webhook?.post;
		if (!post) continue;
		const envelopeSchema =
			post.requestBody?.content?.["application/json"]?.schema ?? null;
		const resolvedEnvelope = resolveSchema(envelopeSchema, components);
		const dataSchema = resolvedEnvelope?.properties?.data ?? null;
		entries.push({
			event: eventName,
			summary: post.summary ?? "",
			parameters: post.parameters ?? [],
			envelopeSchema,
			dataSchema,
		});
	}

	const firstEntry = entries[0];
	const headerRows: string[] = [];
	if (firstEntry) {
		for (const param of firstEntry.parameters) {
			const name = param.name ?? "";
			const type = describeType(param.schema, components);
			const required = param.required === true ? "**Required**" : "Optional";
			const desc = param.description ? escapeMdxText(param.description) : "";
			headerRows.push(
				`| \`${name}\` | \`${escapeMdxCodeCell(type)}\` | ${required} | ${desc} |`,
			);
		}
	}

	const envelopeRows: string[] = [];
	const resolvedFirstEnvelope = resolveSchema(
		firstEntry?.envelopeSchema,
		components,
	);
	if (resolvedFirstEnvelope?.properties) {
		const requiredSet = new Set(resolvedFirstEnvelope.required ?? []);
		for (const [fieldName, prop] of Object.entries(
			resolvedFirstEnvelope.properties,
		)) {
			const type =
				fieldName === "type" ? "string" : describeType(prop, components);
			const required =
				fieldName === "data"
					? "Snapshot only"
					: requiredSet.has(fieldName)
						? "**Required**"
						: "Optional";
			const desc =
				describeEnvelopeField(fieldName, components.version) ??
				escapeMdxText(prop.description ?? "");
			envelopeRows.push(
				`| \`${fieldName}\` | \`${escapeMdxCodeCell(type)}\` | ${required} | ${desc} |`,
			);
		}
	}

	const sampleCustomerEntry =
		entries.find((e) => e.event === "customer.created") ?? firstEntry;
	const snapshotSample = sampleCustomerEntry?.envelopeSchema
		? synthesizeExample(
				sampleCustomerEntry.envelopeSchema,
				components,
				"",
				0,
				false,
				20,
			)
		: undefined;
	const thinSample: Record<string, JsonValue> = {};
	if (
		snapshotSample &&
		snapshotSample instanceof Object &&
		!Array.isArray(snapshotSample)
	) {
		for (const [k, v] of Object.entries(snapshotSample)) {
			if (k !== "data") thinSample[k] = v;
		}
	}

	const groups = new Map<string, WebhookEntry[]>();
	for (const entry of entries) {
		const prefix = entry.event.split(".")[0] ?? "other";
		const list = groups.get(prefix) ?? [];
		list.push(entry);
		groups.set(prefix, list);
	}

	const prefixToDomainSlug = new Map<string, string>();
	for (const domain of WEBHOOK_EVENT_DOMAINS) {
		for (const p of domain.prefixes) prefixToDomainSlug.set(p, domain.slug);
	}

	const groupsByDomain = new Map<string, Array<[string, WebhookEntry[]]>>();
	for (const domain of WEBHOOK_EVENT_DOMAINS) {
		groupsByDomain.set(domain.slug, []);
	}
	for (const [prefix, list] of groups) {
		const targetSlug =
			prefixToDomainSlug.get(prefix) ?? "agents-and-operations";
		groupsByDomain.get(targetSlug)?.push([prefix, list]);
	}

	const domainRows: string[] = [];
	const allEventRows: string[] = [];
	const subpageFiles: ApiReferenceFile[] = [];
	const subpageSlugs: string[] = ["index"];

	for (const domain of WEBHOOK_EVENT_DOMAINS) {
		const domainGroups = groupsByDomain.get(domain.slug) ?? [];
		if (domainGroups.length === 0) continue;
		subpageSlugs.push(domain.slug);
		const count = domainGroups.reduce((sum, [, list]) => sum + list.length, 0);
		const prefixesList = domainGroups.map(([p]) => `\`${p}.*\``).join(", ");
		domainRows.push(
			`| [${domain.title}](${REFERENCE_URL}/webhook-events/${domain.slug}) | ${count} | ${prefixesList} |`,
		);
		for (const [, list] of domainGroups) {
			for (const entry of list) {
				const desc = escapeMdxText(
					humanizeEventDescription(entry.event, entry.summary),
				);
				allEventRows.push(
					`| [\`${entry.event}\`](${REFERENCE_URL}/webhook-events/${domain.slug}#${headingAnchor(entry.event)}) | [${domain.title}](${REFERENCE_URL}/webhook-events/${domain.slug}) | ${desc} |`,
				);
			}
		}
		subpageFiles.push({
			path: `${REFERENCE_DIR}/webhook-events/${domain.slug}.mdx`,
			content: renderWebhookDomainPage(
				domain,
				domainGroups,
				components,
				linkedSchemas,
			),
		});
	}

	const payloadTabs =
		snapshotSample !== undefined
			? [
					'<CodeBlockTabs groupId="webhook-shape" persist defaultValue="snapshot">',
					"<CodeBlockTabsList>",
					'\t<CodeBlockTabsTrigger value="snapshot">Snapshot payload</CodeBlockTabsTrigger>',
					'\t<CodeBlockTabsTrigger value="thin">Thin payload</CodeBlockTabsTrigger>',
					"</CodeBlockTabsList>",
					'<CodeBlockTab value="snapshot">',
					"",
					"```json",
					JSON.stringify(snapshotSample, null, 2),
					"```",
					"",
					"</CodeBlockTab>",
					'<CodeBlockTab value="thin">',
					"",
					"```json",
					JSON.stringify(thinSample, null, 2),
					"```",
					"",
					"</CodeBlockTab>",
					"</CodeBlockTabs>",
				]
			: [];

	const indexContent = [
		"---",
		`title: "Webhook Events"`,
		`description: ${JSON.stringify(`Delivery headers, snapshot and thin payloads, and fields for ${entries.length} webhook events.`)}`,
		"---",
		"",
		"A webhook delivers a billing event to your server in a signed HTTP request. For example, `invoice.paid` tells your application that an invoice is paid.",
		"",
		`Choose the events you want on a [webhook endpoint](${REFERENCE_URL}/webhook-endpoints), then [verify the signature](/docs/webhooks#verify-the-delivery) before processing each delivery. This reference lists ${entries.length} events across ${groups.size} resource groups.`,
		"",
		"## Delivery headers",
		"",
		"Every outbound webhook HTTP `POST` carries these Standard Webhooks and Senly metadata headers:",
		"",
		"| Header | Type | Required | Description |",
		"| --- | --- | --- | --- |",
		...headerRows,
		"",
		"## Event envelope (`snapshot` vs `thin`)",
		"",
		'- **`event_shape: "snapshot"` (default):** Delivers the full `data` object with the event snapshot. Nested arrays (`lines`, `items`, `line_items`) stop at 10 entries and include a `has_more_<name>` boolean flag.',
		'- **`event_shape: "thin"`:** When the event includes `object_type` and `object_id`, use the server SDK to retrieve that record. The event omits `data` in this case.',
		`- **\`api_version\`:** Endpoints store a shipped API version (such as \`${doc.info.version}\`). Deliveries carry the event's own \`api_version\` in the JSON body and in the \`senly-version\` header.`,
		"",
		"| Field | Type | Required | Description |",
		"| --- | --- | --- | --- |",
		...envelopeRows,
		"",
		...payloadTabs,
		"",
		"## Event categories",
		"",
		"| Category | Events | Resource groups |",
		"| --- | --- | --- |",
		...domainRows,
		"",
		"## All webhook events",
		"",
		"| Event | Category | Description |",
		"| --- | --- | --- |",
		...allEventRows,
		"",
	].join("\n");

	return [
		{
			path: `${REFERENCE_DIR}/webhook-events/meta.json`,
			content: `${JSON.stringify(
				{
					title: "Webhook Events",
					pages: subpageSlugs,
				},
				null,
				2,
			)}\n`,
		},
		{
			path: `${REFERENCE_DIR}/webhook-events/index.mdx`,
			content: indexContent,
		},
		...subpageFiles,
	];
};

const renderIndexPage = (
	doc: OpenApiDocument,
	tagGroups: Array<{ slug: string; title: string; endpoints: EndpointEntry[] }>,
	components: ReferenceComponents,
): string => {
	const operations = tagGroups.flatMap((group) => group.endpoints);
	const link = operations.find(
		(entry) =>
			entry.routeName === "paymentLinks.retrieveByPublicToken" &&
			!entry.serverOnly,
	);
	if (!link)
		throw new Error("The API overview requires a public payment link lookup");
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
				`| [${group.title}](${REFERENCE_URL}/${group.slug}) | ${group.endpoints.length} | ${escapeMdxText(desc)} |`,
			);
		}
		if (cat.title === "Agents & Operations") {
			rows.push(
				`| [Webhook Events](${REFERENCE_URL}/webhook-events) | ${Object.keys(doc.webhooks).length} events | A webhook event tells your application about a billing change, such as a paid invoice. |`,
			);
		}
		if (rows.length > 0) {
			categorySections.push(
				`### ${cat.title}`,
				"",
				"| Resource | Count | Summary |",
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
			"| Resource | Count | Summary |",
			"| --- | --- | --- |",
			...remaining.map(
				(g) =>
					`| [${g.title}](${REFERENCE_URL}/${g.slug}) | ${g.endpoints.length} | ${escapeMdxText(describeTag(g.title) ?? "")} |`,
			),
			"",
		);
	}

	return [
		"---",
		`title: "API Reference"`,
		'description: "Server SDK methods, HTTP routes and webhook events for billing integrations."',
		"---",
		"",
		"The Senly API includes a TypeScript SDK for server operations and HTTP routes for customer actions. For example, your server creates a [payment link](/docs/api/payment-links) with the SDK, and the customer opens that link over HTTP to start checkout.",
		"",
		`API version \`${doc.info.version}\` covers ${operations.length} operations in ${tagGroups.length} resource groups and [${Object.keys(doc.webhooks).length} webhook events](/docs/api/webhook-events).`,
		"",
		"## Base URL and conventions",
		"",
		"| Access | Where to use it |",
		"| --- | --- |",
		"| Server SDK | Call the method on `billing`, the object returned by [`createSenly`](/docs/manual-setup). Direct HTTP requests to these operations return `404` by default. |",
		"| HTTP | Send the request to the server running `billing.handler`. The default base path is `/api/billing`, and the examples use `http://localhost:3000`. |",
		"| Test HTTP | [Test clocks](/docs/test-clocks) require `NODE_ENV=development` and `testClocks: true`. |",
		"",
		"## Quick example",
		"",
		"Pass the customer’s name and email to [`customers.create`](/docs/api/customers#create-a-customer). An [idempotency key](/docs/concepts/idempotency) identifies this request, so retrying it with the same key returns the same customer.",
		"",
		'```ts title="src/create-customer.ts"',
		'import { billing } from "./billing";',
		"",
		"const customer = await billing.customers.create(",
		'  { first_name: "Elena", email: "elena@acme.test" },',
		'  { idempotencyKey: "create-customer-user-42" },',
		");",
		"console.log(customer.id);",
		"```",
		"",
		"Save `customer.id` with the user’s account. Choose a new key for each new customer, since reusing a key with a different request body returns `422 IDEMPOTENCY_KEY_REUSE`.",
		"",
		"For HTTP requests with a JSON body, set `Content-Type` to `application/json`. Where an operation accepts an idempotency key, send it in the `Idempotency-Key` header.",
		"",
		"### Read a payment link over HTTP",
		"",
		"To display a payment link before checkout, replace `:token` with the public token from an existing [payment link](/docs/api/payment-links#retrieve-a-link-by-token). The response includes the items the customer can buy.",
		"",
		renderRequestExamples(link, components),
		"",
		"### Reading results",
		"",
		"- **Lists** return up to `limit` records in `data`. When `has_more` is true, pass the last ID as `starting_after` for the next page. Use `ending_before` to page backwards.",
		'- **Amounts** use the currency’s minor units. For example, `{ amount: 150000, currency: "KES" }` represents KES 1,500.00.',
		"- **[Error codes](/docs/errors)** identify why a request failed and what to check before retrying.",
		"",
		"## Resource groups",
		"",
		...categorySections,
	].join("\n");
};

type BuildOpenApiCtx = Parameters<typeof buildOpenApiDocument>[0]["ctx"];

export const buildApiReference = async (
	version?: string,
): Promise<ApiReferenceFile[]> => {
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
		version,
		serverUrl: "https://app.example.com/api/billing",
	});

	// SAFETY: buildOpenApiDocument emits OpenAPI 3.1 path items keyed by path template.
	const docPaths = doc.paths as Record<string, OpenApiPathItem | undefined>;
	const componentSchemas: ReferenceComponents = {
		version: doc.info.version,
		// SAFETY: buildOpenApiDocument emits OpenAPI 3.1 schema definitions under components.schemas.
		schemas: doc.components.schemas as Record<string, OpenApiSchema>,
	};

	const router = new URL(
		"../../../packages/senly/src/api/index.ts",
		import.meta.url,
	);
	const { getRouterEndpoints }: OpenApiRouter = await import(router.href);
	const routes = new Map<string, { name: string; bodyValidator?: z.ZodType }>();
	const metadata = z.object({
		senly: z.object({ bodySchemaName: z.string().optional() }).optional(),
	});
	for (const [name, endpoint] of Object.entries(getRouterEndpoints(ctx))) {
		if (!endpoint.path) continue;
		const { template } = toOpenApiPathTemplate(endpoint.path);
		const options = endpoint.options;
		const methods = options?.method;
		const bodyName = metadata.safeParse(options?.metadata).data?.senly
			?.bodySchemaName;
		// SAFETY: The document builder resolves the version and the router registers body names from the same schema registry.
		const validator = bodyName
			? readVersionedSchema(
					doc.info.version as Parameters<typeof readVersionedSchema>[0],
					bodyName as Parameters<typeof readVersionedSchema>[1],
				)
			: options?.body;
		const bodyValidator =
			validator instanceof z.ZodType ? validator : undefined;
		for (const method of Array.isArray(methods) ? methods : [methods]) {
			routes.set(`${method} ${template}`, { name, bodyValidator });
		}
	}

	const byTag = new Map<string, EndpointEntry[]>();
	const sdkReferences = new Map<string, string>();

	for (const [pathTemplate, pathItem] of Object.entries(docPaths)) {
		if (!pathItem) continue;
		for (const method of METHOD_ORDER) {
			const op = pathItem[method];
			if (!op) continue;
			const tags = op.tags && op.tags.length > 0 ? op.tags : ["General"];
			const primaryTag = tags[0] ?? "General";

			const requestBodySchema =
				op.requestBody?.content?.["application/json"]?.schema ?? null;

			const responses: Record<string, OpenApiResponse> = op.responses ?? {};

			const list = byTag.get(primaryTag) ?? [];
			const route = `${method.toUpperCase()} ${pathTemplate}`;
			const registered = routes.get(route);
			if (!registered) throw new Error(`Missing route name for ${route}`);
			if (op["x-senly-server-only"]) sdkReferences.set(route, registered.name);
			if (EXCLUDED_TAGS.has(primaryTag)) continue;
			list.push({
				routeName: registered.name,
				bodyValidator: registered.bodyValidator,
				serverOnly: op["x-senly-server-only"] === true,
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

	const primaryObjects = new Map<
		string,
		{
			schema: OpenApiSchema;
			refName: string | null;
			heading: string;
			anchor: string;
		} | null
	>();
	const linkedSchemas = new Map<string, ResourceObjectLink>();

	for (const group of sortedTags) {
		const found = findPrimaryResourceSchema(group.endpoints, componentSchemas);
		if (found) {
			const singular = singularTitleOf(group.title);
			const heading = `The ${singular} object`;
			const anchor = slugify(heading);
			primaryObjects.set(group.slug, {
				schema: found.schema,
				refName: found.refName,
				heading,
				anchor,
			});
			if (found.refName !== null && !linkedSchemas.has(found.refName)) {
				linkedSchemas.set(found.refName, {
					schemaName: found.refName,
					slug: group.slug,
					anchor,
					label: singular,
				});
			}
		} else {
			primaryObjects.set(group.slug, null);
		}
	}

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
			content: renderIndexPage(doc, sortedTags, componentSchemas),
		},
		...renderWebhookEventFiles(doc, componentSchemas, linkedSchemas),
	];

	for (const group of sortedTags) {
		files.push({
			path: `${REFERENCE_DIR}/${group.slug}.mdx`,
			content: renderTagPage(
				group.title,
				group.endpoints,
				componentSchemas,
				primaryObjects.get(group.slug) ?? null,
			).replaceAll(
				/\b(GET|POST|PUT|PATCH|DELETE) (\/[\w/:{}\\-]+)/g,
				(text, verb: string, path: string) => {
					const template = toOpenApiPathTemplate(
						path.replaceAll("\\", ""),
					).template;
					const name = sdkReferences.get(`${verb} ${template}`);
					return name ? `\`billing.${name}\`` : text;
				},
			),
		});
	}

	return files;
};
