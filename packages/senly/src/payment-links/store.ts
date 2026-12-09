import { ApiError } from "@senly/errors";
import {
	CheckoutSessionStatus,
	type Currency,
	parseCurrency,
} from "@senly/shared";

import { createCheckoutSessionForVisitor } from "@/core/checkout/visitor-session";
import { nowUnix, realClock } from "@/core/context/clock";
import { getAdapterOperations } from "@/core/db/hooks";
import { addPrefix, stripPrefix } from "@/core/db/utils";
import type {
	PaymentLinkListResponse,
	PaymentLinkResponse,
} from "@/core/schemas";
import type { DBAdapter } from "@/core/types/db/adapter";
import type { DbPaymentLink } from "@/core/types/db/schema/db";
import type { Metadata } from "@/core/utils/metadata";

type PaymentLinkLineItem = PaymentLinkResponse["line_items"][number];
type StoredLineItem = { price_id: string; quantity: number };
type PaymentLinkMode = "PAYMENT" | "SUBSCRIPTION";

export const paymentLinkLineItems = (row: DbPaymentLink): StoredLineItem[] =>
	// SAFETY: line_items is written only by paymentLinkStore.create, as this array shape.
	row.line_items as StoredLineItem[];

export const paymentLinkResponse = (
	row: DbPaymentLink,
): PaymentLinkResponse => ({
	id: addPrefix("payment_links", row.id),
	object: "payment_link",
	// SAFETY: payment_links.mode is persisted only from PaymentLinkMode values.
	mode: row.mode as PaymentLinkMode,
	currency: parseCurrency(row.currency),
	active: row.active,
	token: row.public_token,
	url: row.url,
	line_items: paymentLinkLineItems(row).map((item) => ({
		price_id: addPrefix("prices", item.price_id),
		quantity: item.quantity,
	})),
	success_url: row.success_url,
	cancel_url: row.cancel_url,
	allow_promotion_codes: row.allow_promotion_codes,
	trial_period_days: row.trial_period_days ?? null,
	purchase_limit: row.purchase_limit ?? null,
	ends_at: row.ends_at ? Math.floor(row.ends_at.getTime() / 1000) : null,
	test_clock_id: row.test_clock_id
		? addPrefix("test_clocks", row.test_clock_id)
		: null,
	// SAFETY: metadata is written only from a validated Metadata object.
	metadata: (row.metadata ?? {}) as Metadata,
	created_at: Math.floor(row.created_at.getTime() / 1000),
	updated_at: Math.floor(row.updated_at.getTime() / 1000),
});

export const paymentLinkStore = (adapter: DBAdapter) => {
	const { create, findOne, findMany, update } = getAdapterOperations(adapter);
	return {
		create: async (link: {
			public_token: string;
			mode: PaymentLinkMode;
			line_items: PaymentLinkLineItem[];
			currency: Currency;
			success_url: string;
			cancel_url: string;
			checkout_base_url: string;
			checkout_path: string | null;
			url: string;
			allow_promotion_codes: boolean;
			trial_period_days: number | null;
			purchase_limit: number | null;
			ends_at: Date | null;
			test_clock_id: string | null;
			metadata: Metadata;
		}) => {
			const at = realClock.now();
			return paymentLinkResponse(
				await create("payment_links", {
					...link,
					active: true,
					line_items: link.line_items.map((item) => ({
						price_id: stripPrefix(item.price_id),
						quantity: item.quantity,
					})),
					test_clock_id: link.test_clock_id
						? stripPrefix(link.test_clock_id)
						: null,
					created_at: at,
					updated_at: at,
				}),
			);
		},
		findById: async (id: string) =>
			(await findOne("payment_links", [
				{ field: "id", value: stripPrefix(id) },
			])) ?? null,
		findByToken: async (token: string) =>
			(await findOne("payment_links", [
				{ field: "public_token", value: token },
			])) ?? null,
		update: async (
			id: string,
			patch: {
				active?: boolean;
				allow_promotion_codes?: boolean;
				metadata?: Metadata;
			},
		) => {
			const row = await update(
				"payment_links",
				[{ field: "id", value: stripPrefix(id) }],
				{
					...(patch.active !== undefined && { active: patch.active }),
					...(patch.allow_promotion_codes !== undefined && {
						allow_promotion_codes: patch.allow_promotion_codes,
					}),
					...(patch.metadata !== undefined && { metadata: patch.metadata }),
					updated_at: realClock.now(),
				},
			);
			return row ? paymentLinkResponse(row) : null;
		},
		list: async (options: {
			limit: number;
			active?: boolean;
			startingAfter?: string;
		}): Promise<PaymentLinkListResponse> => {
			const rows = await findMany(
				"payment_links",
				[
					...(options.active === undefined
						? []
						: [{ field: "active", value: options.active }]),
					...(options.startingAfter
						? [
								{
									field: "id",
									value: stripPrefix(options.startingAfter),
									operator: "lt" as const,
								},
							]
						: []),
				],
				{
					limit: options.limit + 1,
					sortBy: { field: "id", direction: "desc" },
				},
			);
			return {
				object: "list",
				data: rows.slice(0, options.limit).map(paymentLinkResponse),
				has_more: rows.length > options.limit,
				url: "/v1/payment_links",
			};
		},
	};
};

export const refuseWhenSoldOut = async (
	adapter: DBAdapter,
	link: DbPaymentLink,
): Promise<void> => {
	if (link.purchase_limit === null) return;
	const { findMany, count } = getAdapterOperations(adapter);
	await findMany("payment_links", [{ field: "id", value: link.id }], {
		limit: 1,
		lock: "update",
	});
	const owned = [{ field: "payment_link_id", value: link.id }];
	const held =
		(await count("checkout_sessions", [
			...owned,
			{ field: "status", value: CheckoutSessionStatus.COMPLETE },
		])) +
		(await count("checkout_sessions", [
			...owned,
			{ field: "status", value: CheckoutSessionStatus.OPEN },
			{
				field: "expires_at",
				value: new Date(nowUnix() * 1000),
				operator: "gt",
			},
		]));
	if (held >= link.purchase_limit) {
		throw new ApiError(
			"This payment link reached its purchase limit and opens no new checkout sessions.",
			"PAYMENT_LINK_SOLD_OUT",
			409,
		);
	}
};

export const openPaymentLinkCheckoutSession = (
	context: Parameters<typeof createCheckoutSessionForVisitor>[0],
	link: DbPaymentLink,
	visitor: { email: string; name?: string | null },
) =>
	createCheckoutSessionForVisitor(context, {
		// SAFETY: payment_links.mode is persisted only from PaymentLinkMode values.
		mode: link.mode as PaymentLinkMode,
		email: visitor.email,
		name: visitor.name ?? null,
		line_items: paymentLinkLineItems(link).map((item) => ({
			price_id: addPrefix("prices", item.price_id),
			quantity: item.quantity,
		})),
		currency: link.currency,
		success_url: link.success_url,
		cancel_url: link.cancel_url,
		checkout: {
			base_url: link.checkout_base_url,
			...(link.checkout_path !== null && { path: link.checkout_path }),
		},
		allow_promotion_codes: link.allow_promotion_codes,
		trial_period_days: link.trial_period_days ?? null,
		payment_link_id: addPrefix("payment_links", link.id),
		beforeCreate: () => refuseWhenSoldOut(context.context.adapter, link),
		test_clock_id: link.test_clock_id,
		// SAFETY: metadata is written only from a validated Metadata object.
		metadata: (link.metadata ?? null) as Metadata | null,
	});
