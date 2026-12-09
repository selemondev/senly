import type {
	BenefitFileRow,
	BenefitFulfillmentRow,
	BenefitGrantRow,
	BenefitRow,
	DomainContext,
	DomainWhere,
	LicenseKeyRow,
	PriceRow,
	SdkUsageEvent,
} from "../read";
import {
	ARCHIVED_PRICE,
	BENEFIT_FILE_ID_PREFIX,
	BENEFIT_FULFILLMENT_ID_PREFIX,
	CHECKOUT_SESSION_ID_PREFIX,
	CUSTOMER_ID_PREFIX,
	INVOICE_ID_PREFIX,
	isoFromDate,
	isoFromUnix,
	LICENSE_KEY_ID_PREFIX,
	PRODUCT_ID_PREFIX,
	priceFromRow,
	readCustomerNames,
	SUBSCRIPTION_ID_PREFIX,
	toBenefitGrantSummaries,
	toBenefitSummaries,
	toDiscountRedemption,
	toPriceListRows,
	toUsageEventRows,
	unixFromDate,
} from "../read";
import type { RelatedKey, RelatedRow } from "./contract";
import type { RawRow, RelationDef } from "./read-shared";
import { eventsOf, ownedBy } from "./read-shared";

const USAGE_EVENT_ID_PREFIX = "uev_";
const DISCOUNT_REDEMPTION_ID_PREFIX = "dr_";
const UNCAPPED = Number.MAX_SAFE_INTEGER;

const priceStatus = (value: string): DomainWhere[] =>
	value === "archived"
		? [ARCHIVED_PRICE]
		: [
				{ field: "archived_at", value: null },
				{ field: "active", value: value === "active" },
			];

const priceRows = (ctx: DomainContext, raw: RawRow[]) => {
	// SAFETY: `priceRows` is only used by `prices` relations, whose rows conform to `PriceRow`.
	const rows = raw as PriceRow[];
	return toPriceListRows(ctx, rows.map(priceFromRow));
};

const linkedIds =
	(parentColumn: "product_id" | "benefit_id", targetColumn: string) =>
	async (
		ctx: DomainContext,
		parentId: string,
	): Promise<DomainWhere[] | null> => {
		const links = await ctx.adapter.findMany({
			model: "product_benefits",
			where: [{ field: parentColumn, value: parentId }],
			limit: UNCAPPED,
		});
		const ids = [
			...new Set(
				links.flatMap((link) => {
					const id =
						targetColumn === "benefit_id" ? link.benefit_id : link.product_id;
					return id === undefined ? [] : [id];
				}),
			),
		];
		if (ids.length === 0) return null;
		return [
			{ field: "id", value: ids, operator: "in" },
			{ field: "deleted", value: false },
		];
	};

type SubscriptionItemRaw = {
	id: string;
	subscription_id: string;
	quantity: number;
};

type LineItemRaw = RawRow & { session_id: string; quantity: number };

type JsonValue =
	| string
	| number
	| boolean
	| null
	| JsonValue[]
	| { [key: string]: JsonValue };

type JsonRecord = { [key: string]: JsonValue };

type UsageEventRaw = {
	id: string;
	external_customer_id: string;
	customer_id: string | null;
	name: string;
	properties: JsonRecord;
	idempotency_key: string;
	timestamp: Date;
	created_at: Date;
	canceled_at: Date | null;
};

type BenefitProductRaw = {
	id: string;
	name: string;
	active: boolean;
	created_at: Date;
};

type DiscountRedemptionRaw = {
	id: string;
	customer_id: string;
	invoice_id: string | null;
	subscription_id: string | null;
	discount_amount: number | string;
	created_at: Date;
};

const prefixedOrNull = (prefix: string, id: string | null): string | null =>
	id === null ? null : `${prefix}${id}`;

export const CATALOG_RELATIONS = {
	"products.prices": {
		model: "prices",
		scope: ownedBy("product_id"),
		columns: { created: "created_at", amount: "unit_amount", type: "type" },
		search: [],
		filters: { status: priceStatus },
		rows: priceRows,
	},
	"products.benefits": {
		model: "benefits",
		scope: linkedIds("product_id", "benefit_id"),
		columns: { created: "created_at", name: "name" },
		search: ["name", "slug"],
		filters: {},
		rows: (ctx, raw) => {
			// SAFETY: `products.benefits` queries `benefits`, whose rows conform to `BenefitRow`.
			const rows = raw as BenefitRow[];
			return toBenefitSummaries(ctx, rows);
		},
	},
	"products.events": eventsOf("product"),

	"prices.subscriptions": {
		model: "subscription_items",
		scope: (_ctx, parentId) =>
			Promise.resolve([
				{ field: "price_id", value: parentId },
				{ field: "ended_at", value: null },
			]),
		columns: { created: "created_at" },
		search: [],
		filters: {},
		rows: async (ctx, raw) => {
			// SAFETY: `prices.subscriptions` queries `subscription_items`, whose rows conform to `SubscriptionItemRaw`.
			const items = raw as SubscriptionItemRaw[];
			if (items.length === 0) return [];
			const ids = [...new Set(items.map((item) => item.subscription_id))];
			const found = await ctx.adapter.findMany({
				model: "subscriptions",
				where: [{ field: "id", value: ids, operator: "in" }],
				limit: ids.length,
			});
			const byId = new Map(
				found.flatMap((row) =>
					row.id === undefined ? [] : [[row.id, row] as const],
				),
			);
			const names = await readCustomerNames(
				ctx,
				found.flatMap((row) =>
					row.customer_id === undefined
						? []
						: [`${CUSTOMER_ID_PREFIX}${row.customer_id}`],
				),
			);
			return items.flatMap((item): RelatedRow<"prices.subscriptions">[] => {
				const row = byId.get(item.subscription_id);
				if (
					row === undefined ||
					row.customer_id === undefined ||
					row.status === undefined ||
					row.created_at === undefined
				) {
					return [];
				}
				const customerId = `${CUSTOMER_ID_PREFIX}${row.customer_id}`;
				// SAFETY: The `subscriptions.status` database column stores valid `SubscriptionStatus` enum values.
				const status =
					row.status as RelatedRow<"prices.subscriptions">["status"];
				return [
					{
						id: `${SUBSCRIPTION_ID_PREFIX}${row.id}`,
						customerId,
						customerName: names.get(customerId) ?? null,
						status,
						quantity: item.quantity,
						currentPeriodEnd: isoFromDate(row.current_period_end ?? null),
						createdAt: isoFromUnix(unixFromDate(row.created_at)),
					},
				];
			});
		},
	},
	"prices.checkout-sessions": {
		model: "checkout_session_line_items",
		scope: ownedBy("price_id"),
		columns: { created: "created_at" },
		search: [],
		idSearch: false,
		filters: {},
		rows: async (ctx, raw) => {
			// SAFETY: `prices.checkout-sessions` queries `checkout_session_line_items`, whose rows conform to `LineItemRaw`.
			const lines = raw as LineItemRaw[];
			if (lines.length === 0) return [];
			const ids = [...new Set(lines.map((line) => line.session_id))];
			const found = await ctx.adapter.findMany({
				model: "checkout_sessions",
				where: [{ field: "id", value: ids, operator: "in" }],
				limit: ids.length,
			});
			const byId = new Map(
				found.flatMap((row) =>
					row.id === undefined ? [] : [[row.id, row] as const],
				),
			);
			const names = await readCustomerNames(
				ctx,
				found.flatMap((row) =>
					row.customer_id === undefined
						? []
						: [`${CUSTOMER_ID_PREFIX}${row.customer_id}`],
				),
			);
			return lines.flatMap((line): RelatedRow<"prices.checkout-sessions">[] => {
				const row = byId.get(line.session_id);
				if (
					row === undefined ||
					row.customer_id === undefined ||
					row.status === undefined ||
					row.created_at === undefined
				) {
					return [];
				}
				const customerId = `${CUSTOMER_ID_PREFIX}${row.customer_id}`;
				// SAFETY: The `checkout_sessions.status` database column stores valid `CheckoutSessionStatus` enum values.
				const status =
					row.status as RelatedRow<"prices.checkout-sessions">["status"];
				return [
					{
						id: `${CHECKOUT_SESSION_ID_PREFIX}${row.id}`,
						customerId,
						customerName: names.get(customerId) ?? null,
						status,
						quantity: line.quantity,
						createdAt: isoFromUnix(unixFromDate(row.created_at)),
					},
				];
			});
		},
	},
	"prices.events": eventsOf("price"),

	"meters.events": {
		model: "usage_events",
		scope: async (ctx, parentId) => {
			const meter = await ctx.internalAdapter.findMeterById(parentId);
			if (meter === null) return null;
			return [
				{ field: "name", value: meter.event_name },
				{ field: "canceled_at", value: null },
			];
		},
		columns: { timestamp: "timestamp", created: "created_at" },
		search: ["external_customer_id", "idempotency_key"],
		filters: {},
		rows: (ctx, raw) => {
			// SAFETY: `meters.events` queries `usage_events`, whose rows conform to `UsageEventRaw`.
			const events = raw as UsageEventRaw[];
			return toUsageEventRows(
				ctx,
				events.map((row): SdkUsageEvent => ({
					id: `${USAGE_EVENT_ID_PREFIX}${row.id}`,
					external_customer_id: row.external_customer_id,
					customer_id: prefixedOrNull(CUSTOMER_ID_PREFIX, row.customer_id),
					event_name: row.name,
					properties: row.properties,
					idempotency_key: row.idempotency_key,
					timestamp: unixFromDate(row.timestamp),
					created_at: unixFromDate(row.created_at),
					canceled_at:
						row.canceled_at === null ? null : unixFromDate(row.canceled_at),
				})),
			);
		},
	},
	"meters.prices": {
		model: "prices",
		scope: ownedBy("meter_id"),
		columns: { created: "created_at", amount: "unit_amount" },
		search: [],
		filters: {},
		rows: priceRows,
	},

	"benefits.products": {
		model: "products",
		scope: linkedIds("benefit_id", "product_id"),
		columns: { created: "created_at", name: "name" },
		search: ["name"],
		filters: {},
		rows: (_ctx, raw) => {
			// SAFETY: `benefits.products` queries `products`, whose rows conform to `BenefitProductRaw`.
			const products = raw as BenefitProductRaw[];
			return Promise.resolve(
				products.map((product) => ({
					id: `${PRODUCT_ID_PREFIX}${product.id}`,
					name: product.name,
					active: product.active,
					createdAt: isoFromUnix(unixFromDate(product.created_at)),
				})),
			);
		},
	},
	"benefits.grants": {
		model: "benefit_grants",
		scope: ownedBy("benefit_id"),
		columns: {
			created: "created_at",
			grantedAt: "granted_at",
			status: "status",
		},
		search: [],
		filters: { status: "status" },
		rows: (ctx, raw) => {
			// SAFETY: `benefits.grants` queries `benefit_grants`, whose rows conform to `BenefitGrantRow`.
			const rows = raw as BenefitGrantRow[];
			return toBenefitGrantSummaries(ctx, rows);
		},
	},
	"benefits.files": {
		model: "benefit_files",
		scope: ownedBy("benefit_id"),
		columns: { created: "created_at", filename: "filename", size: "size" },
		search: ["filename", "content_type"],
		filters: {},
		rows: (_ctx, raw) => {
			// SAFETY: `benefits.files` queries `benefit_files`, whose rows conform to `BenefitFileRow`.
			const files = raw as BenefitFileRow[];
			return Promise.resolve(
				files.map((file) => ({
					id: `${BENEFIT_FILE_ID_PREFIX}${file.id}`,
					filename: file.filename,
					size: Number(file.size),
					contentType: file.content_type,
					createdAt: isoFromUnix(unixFromDate(file.created_at)),
				})),
			);
		},
	},
	"benefits.events": eventsOf("benefit"),

	"benefit-grants.fulfillments": {
		model: "benefit_fulfillments",
		scope: ownedBy("benefit_grant_id"),
		columns: {
			created: "created_at",
			status: "status",
			attempts: "attempts",
		},
		search: ["external_ref"],
		filters: { status: "status" },
		rows: (_ctx, raw) => {
			// SAFETY: `benefit-grants.fulfillments` queries `benefit_fulfillments`, whose rows conform to `BenefitFulfillmentRow`.
			const fulfillments = raw as BenefitFulfillmentRow[];
			return Promise.resolve(
				fulfillments.map(
					(fulfillment): RelatedRow<"benefit-grants.fulfillments"> => {
						// SAFETY: The `benefit_fulfillments.status` database column stores valid `BenefitFulfillmentStatus` enum values.
						const status =
							fulfillment.status as RelatedRow<"benefit-grants.fulfillments">["status"];
						return {
							id: `${BENEFIT_FULFILLMENT_ID_PREFIX}${fulfillment.id}`,
							provider: fulfillment.provider,
							status,
							attempts: fulfillment.attempts,
							lastError: fulfillment.last_error,
							externalRef: fulfillment.external_ref,
							deliveredAt: isoFromDate(fulfillment.delivered_at),
							createdAt: isoFromUnix(unixFromDate(fulfillment.created_at)),
							updatedAt: isoFromDate(fulfillment.updated_at),
						};
					},
				),
			);
		},
	},
	"benefit-grants.license-keys": {
		model: "license_keys",
		scope: ownedBy("benefit_grant_id"),
		columns: { created: "created_at", status: "status" },
		search: ["display_key"],
		filters: {},
		rows: (_ctx, raw) => {
			// SAFETY: `benefit-grants.license-keys` queries `license_keys`, whose rows conform to `LicenseKeyRow`.
			const keys = raw as LicenseKeyRow[];
			return Promise.resolve(
				keys.map((key) => ({
					id: `${LICENSE_KEY_ID_PREFIX}${key.id}`,
					displayKey: key.display_key,
					status: key.status,
					expiresAt: isoFromDate(key.expires_at),
					createdAt: isoFromUnix(unixFromDate(key.created_at)),
				})),
			);
		},
	},
	"benefit-grants.events": eventsOf("benefit_grant"),

	"discounts.redemptions": {
		model: "discount_redemptions",
		scope: ownedBy("discount_id"),
		columns: { created: "created_at", amount: "discount_amount" },
		search: [],
		filters: {},
		rows: async (ctx, raw) => {
			// SAFETY: `discounts.redemptions` queries `discount_redemptions`, whose rows conform to `DiscountRedemptionRaw`.
			const redemptions = raw as DiscountRedemptionRaw[];
			const names = await readCustomerNames(
				ctx,
				redemptions.map(
					(redemption) => `${CUSTOMER_ID_PREFIX}${redemption.customer_id}`,
				),
			);
			return redemptions.map((redemption) => {
				const customerId = `${CUSTOMER_ID_PREFIX}${redemption.customer_id}`;
				return toDiscountRedemption(
					{
						id: `${DISCOUNT_REDEMPTION_ID_PREFIX}${redemption.id}`,
						customer_id: customerId,
						invoice_id: prefixedOrNull(
							INVOICE_ID_PREFIX,
							redemption.invoice_id,
						),
						subscription_id: prefixedOrNull(
							SUBSCRIPTION_ID_PREFIX,
							redemption.subscription_id,
						),
						discount_amount: Number(redemption.discount_amount),
						created_at: unixFromDate(redemption.created_at),
					},
					names.get(customerId) ?? null,
				);
			});
		},
	},
	"discounts.events": eventsOf("discount"),
} satisfies {
	[
		K in Extract<
			RelatedKey,
			| `products.${string}`
			| `prices.${string}`
			| `meters.${string}`
			| `benefits.${string}`
			| `benefit-grants.${string}`
			| `discounts.${string}`
		>
	]: RelationDef<K>;
};
