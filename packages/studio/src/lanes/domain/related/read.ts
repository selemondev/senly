import * as z from "zod";

import {
	benefitGrantIdSchema,
	benefitIdSchema,
	checkoutSessionIdSchema,
	creditNoteIdSchema,
	customerIdSchema,
	discountIdSchema,
	eventIdSchema,
	invoiceIdSchema,
	meterIdSchema,
	paymentIntentIdSchema,
	paymentMethodIdSchema,
	payoutIdSchema,
	priceIdSchema,
	productIdSchema,
	providerCallbackIdSchema,
	refundIdSchema,
	subscriptionIdSchema,
	webhookEndpointIdSchema,
} from "../contract";
import type { DomainErrorCode } from "../contract";
import { StudioDomainError } from "../errors";
import type { CountableModel, DomainContext, DomainWhere } from "../read";
import { RELATED } from "./contract";
import type {
	RelatedKey,
	RelatedPage,
	RelatedParent,
	RelatedQuery,
} from "./contract";
import { BILLING_RELATIONS } from "./read-billing";
import { CATALOG_RELATIONS } from "./read-catalog";
import { CUSTOMER_RELATIONS } from "./read-customers";
import { DELIVERY_RELATIONS } from "./read-delivery";
import type { RawRow, RelationDef } from "./read-shared";

const testClockIdSchema = z
	.string()
	.regex(
		/^clock_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
		"Expected a test clock id of the form clock_<uuid>",
	);

const PARENT_IDS: Record<
	RelatedParent,
	{ schema: z.ZodType<string>; code: DomainErrorCode; noun: string }
> = {
	customers: {
		schema: customerIdSchema,
		code: "unknown_customer",
		noun: "customer",
	},
	invoices: {
		schema: invoiceIdSchema,
		code: "unknown_invoice",
		noun: "invoice",
	},
	subscriptions: {
		schema: subscriptionIdSchema,
		code: "unknown_subscription",
		noun: "subscription",
	},
	"payment-intents": {
		schema: paymentIntentIdSchema,
		code: "unknown_payment_intent",
		noun: "payment intent",
	},
	"payment-methods": {
		schema: paymentMethodIdSchema,
		code: "unknown_payment_method",
		noun: "payment method",
	},
	payouts: { schema: payoutIdSchema, code: "unknown_payout", noun: "payout" },
	refunds: { schema: refundIdSchema, code: "unknown_refund", noun: "refund" },
	"credit-notes": {
		schema: creditNoteIdSchema,
		code: "unknown_credit_note",
		noun: "credit note",
	},
	"checkout-sessions": {
		schema: checkoutSessionIdSchema,
		code: "unknown_checkout_session",
		noun: "checkout session",
	},
	products: {
		schema: productIdSchema,
		code: "unknown_product",
		noun: "product",
	},
	prices: { schema: priceIdSchema, code: "unknown_price", noun: "price" },
	meters: { schema: meterIdSchema, code: "unknown_meter", noun: "meter" },
	benefits: {
		schema: benefitIdSchema,
		code: "unknown_benefit",
		noun: "benefit",
	},
	"benefit-grants": {
		schema: benefitGrantIdSchema,
		code: "unknown_benefit_grant",
		noun: "benefit grant",
	},
	discounts: {
		schema: discountIdSchema,
		code: "unknown_discount",
		noun: "discount",
	},
	webhooks: {
		schema: webhookEndpointIdSchema,
		code: "unknown_webhook_endpoint",
		noun: "webhook endpoint",
	},
	events: { schema: eventIdSchema, code: "unknown_event", noun: "event" },
	"test-clocks": {
		schema: testClockIdSchema,
		code: "unknown_test_clock",
		noun: "test clock",
	},
	callbacks: {
		schema: providerCallbackIdSchema,
		code: "unknown_provider_callback",
		noun: "callback",
	},
};

const UUID_TAIL =
	/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const UUID_ONLY = new RegExp(`^${UUID_TAIL.source}`, "i");

export type RelationRegistry = { [K in RelatedKey]: RelationDef<K> };

export const RELATIONS: RelationRegistry = {
	...CUSTOMER_RELATIONS,
	...BILLING_RELATIONS,
	...CATALOG_RELATIONS,
	...DELIVERY_RELATIONS,
};

export type RawAdapter = {
	count(data: { model: string; where?: DomainWhere[] }): Promise<number>;
	findMany(data: {
		model: string;
		where?: DomainWhere[];
		limit: number;
		offset: number;
		sortBy: { field: string; direction: "asc" | "desc" };
	}): Promise<RawRow[]>;
};

export const rawAdapter = (ctx: DomainContext): RawAdapter => ({
	count: (data) => {
		// SAFETY: The runtime database adapter counts any Senly table; `CountableModel` only enumerates top-level lane models.
		const model = data.model as CountableModel;
		return data.where === undefined
			? ctx.adapter.count({ model })
			: ctx.adapter.count({ model, where: data.where });
	},
	findMany: async (data) => {
		// SAFETY: The runtime database adapter queries any Senly table; the `"products"` overload carries the `offset` signature.
		const model = data.model as "products";
		const query = {
			model,
			limit: data.limit,
			offset: data.offset,
			sortBy: data.sortBy,
		};
		const rows = await ctx.adapter.findMany(
			data.where === undefined ? query : { ...query, where: data.where },
		);
		// SAFETY: Every queried Senly table returns rows carrying a string `id` primary key.
		return rows as RawRow[];
	},
});

const escapeLike = (text: string): string => text.replace(/[\\%_]/g, "\\$&");

const caseVariants = (term: string): string[] => [
	...new Set([
		term,
		term.toLowerCase(),
		term.toUpperCase(),
		term.charAt(0).toUpperCase() + term.slice(1).toLowerCase(),
	]),
];

const searchClauses = (
	columns: readonly string[],
	term: string,
	byId: boolean,
): DomainWhere[] => {
	const clauses: DomainWhere[] = [];
	const bare = term.replace(/^[a-z]+_/i, "");
	if (byId && UUID_ONLY.test(bare)) {
		clauses.push({
			field: "id",
			value: bare.toLowerCase(),
			operator: "eq",
			connector: "OR",
		});
	}
	for (const column of columns) {
		for (const variant of caseVariants(escapeLike(term))) {
			clauses.push({
				field: column,
				value: variant,
				operator: "contains",
				connector: "OR",
			});
		}
	}
	return clauses;
};

export const physicalParentId = (
	parent: RelatedParent,
	parentId: string,
): string => {
	const { schema, code, noun } = PARENT_IDS[parent];
	const tail = schema.safeParse(parentId).success
		? UUID_TAIL.exec(parentId)?.[0]
		: undefined;
	if (tail === undefined) {
		throw new StudioDomainError(code, `"${parentId}" is not a ${noun} id.`);
	}
	return tail.toLowerCase();
};

const filterValueSchema = z.string();

export const readRelated = async <K extends RelatedKey>(
	ctx: DomainContext,
	key: K,
	parentId: string,
	query: RelatedQuery<K>,
	now: Date,
): Promise<RelatedPage<K>> => {
	const def: RelationDef<K> = RELATIONS[key];
	const meta = RELATED[key];
	const physical = physicalParentId(meta.parent, parentId);

	const scope = await def.scope(ctx, physical);
	if (scope === null) return { data: [], hasMore: false, total: 0 };

	const where: DomainWhere[] = [...scope];
	// SAFETY: Every relation's `filters` map associates filter names with either a SQL column name or a predicate builder.
	const filterMap = def.filters as Readonly<
		Record<string, string | ((value: string) => DomainWhere[])>
	>;
	for (const [name, value] of Object.entries(query.filters)) {
		const parsedValue = filterValueSchema.safeParse(value);
		if (!parsedValue.success) continue;
		const filter = filterMap[name];
		if (filter === undefined) continue;
		where.push(
			...(filter instanceof Function
				? filter(parsedValue.data)
				: [{ field: filter, value: parsedValue.data }]),
		);
	}
	if (query.q !== undefined) {
		const clauses = [
			...searchClauses(def.search, query.q, def.idSearch !== false),
			...(def.searchExtra ? await def.searchExtra(ctx, query.q, scope) : []),
		];
		if (clauses.length === 0) return { data: [], hasMore: false, total: 0 };
		where.push(...clauses);
	}

	const adapter = rawAdapter(ctx);
	const total = await adapter.count({ model: def.model, where });
	if (total === 0 || query.offset >= total) {
		return { data: [], hasMore: false, total };
	}

	// SAFETY: Every relation's `columns` map associates sort keys with SQL column names.
	const columnMap = def.columns as Readonly<Record<string, string>>;
	const column = query.sort === undefined ? "id" : columnMap[query.sort];
	if (column === undefined) {
		throw new StudioDomainError("invalid_query", "sort: not sortable");
	}
	const raw = await adapter.findMany({
		model: def.model,
		where,
		limit: query.limit,
		offset: query.offset,
		sortBy: { field: column, direction: query.order ?? "desc" },
	});
	return {
		data: await def.rows(ctx, raw, now),
		hasMore: query.offset + raw.length < total,
		total,
	};
};
