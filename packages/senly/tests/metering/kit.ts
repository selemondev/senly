import { randomUUID } from "node:crypto";

import {
	CollectionMethod,
	Currency,
	Model,
	Price,
	Product,
	UsageAggregation,
} from "@senly/shared";
import type * as z from "zod";

import { stripPrefix } from "@/core/db/utils";
import {
	type MeterCreate,
	meterCreateSchema,
	priceCreateSchema,
	productCreateRequestSchema,
	type SubscriptionResponse,
	usageEventCreateSchema,
} from "@/core/schemas";
import type { TestDatabase } from "@/test-support/pg-harness";

export const HOUR_MS = 60 * 60 * 1000;
export const DAY_MS = 24 * HOUR_MS;

export type MeteringKit = Pick<TestDatabase, "pool" | "internalAdapter">;

export interface InvoiceLine {
	price_id: string;
	description: string;
	quantity: number;
	amount: number;
	period_start: Date;
	period_end: Date;
}

export const createMeteringKit = (kit: MeteringKit) => {
	let seq = 0;
	const next = () => {
		seq += 1;
		return `${Date.now()}_${seq}`;
	};

	const seedCustomer = () =>
		kit.internalAdapter.createCustomer({
			email: `metering-${next()}@example.com`,
			first_name: "Mwangi",
			phone_number: `+2547${String(seq).padStart(8, "0")}`,
			external_id: `user_${randomUUID()}`,
		});

	const seedProduct = () =>
		kit.internalAdapter.createProduct(
			productCreateRequestSchema.parse({
				name: `Plan ${next()}`,
				type: Product.SERVICE,
			}),
		);

	const seedMeter = (
		aggregation: UsageAggregation = UsageAggregation.SUM,
		property = "quantity",
	) => {
		const key = next();
		const input: MeterCreate = {
			name: `Calls ${key}`,
			slug: `calls_${key}`,
			event_name: `calls.${key}`,
			aggregation,
			active: true,
		};
		if (aggregation !== UsageAggregation.COUNT) {
			input.aggregation_property = property;
		}
		return kit.internalAdapter.createMeter(meterCreateSchema.parse(input));
	};

	const seedMeteredPrice = async (
		meterId: string,
		unitAmount: number,
		aggregation: UsageAggregation = UsageAggregation.SUM,
	) =>
		kit.internalAdapter.createPrice(
			priceCreateSchema.parse({
				product_id: (await seedProduct()).id,
				meter_id: meterId,
				unit_amount: unitAmount,
				currency: Currency.KES,
				type: Price.METERED,
				pricing_model: Model.PER_UNIT,
				usage_aggregation: aggregation,
				billing_interval: "MONTH",
				billing_interval_count: 1,
			}),
		);

	const seedLicensedPrice = async () =>
		kit.internalAdapter.createPrice(
			priceCreateSchema.parse({
				product_id: (await seedProduct()).id,
				unit_amount: 500,
				currency: Currency.KES,
				type: Price.RECURRING,
				billing_interval: "MONTH",
				billing_interval_count: 1,
			}),
		);

	const seedTieredPrice = async (
		aggregation: UsageAggregation = UsageAggregation.SUM,
	) => {
		const price = await kit.internalAdapter.createPrice(
			priceCreateSchema.parse({
				product_id: (await seedProduct()).id,
				currency: Currency.KES,
				type: Price.RECURRING,
				pricing_model: Model.TIERED,
				usage_aggregation: aggregation,
				billing_interval: "MONTH",
				billing_interval_count: 1,
			}),
		);
		await kit.internalAdapter.createPriceTiers(price.id, [
			{ up_to: null, unit_amount: 10, flat_amount: 0 },
		]);
		return price;
	};

	const subscribe = (customerId: string, priceIds: string[]) =>
		kit.internalAdapter.createSubscription({
			customer_id: customerId,
			items: priceIds.map((price_id) => ({ price_id, quantity: 1 })),
			collection_method: CollectionMethod.SEND_INVOICE,
			days_until_due: 7,
			cancel_at_period_end: false,
		});

	const itemOf = (subscription: SubscriptionResponse, priceId: string) => {
		const item = subscription.items.find((entry) => entry.price.id === priceId);
		if (!item) throw new Error(`No item on price ${priceId}`);
		return item;
	};

	const setPeriod = (subscriptionId: string, start: Date, end: Date) =>
		kit.pool.query(
			"update subscriptions set current_period_start = $2, current_period_end = $3, billing_cycle_anchor = least(billing_cycle_anchor, $2) where id = $1",
			[stripPrefix(subscriptionId), start, end],
		);

	const closePeriod = async (
		subscriptionId: string,
		period: { start: Date; end: Date },
	) => {
		await setPeriod(
			subscriptionId,
			period.end,
			new Date(period.end.getTime() + 30 * DAY_MS),
		);
		const invoice = await kit.internalAdapter.createRenewalInvoice(
			subscriptionId,
			period,
		);
		if (!invoice) throw new Error("renewal created no invoice");
		const { rows } = await kit.pool.query<{
			price_id: string | null;
			description: string;
			quantity: string;
			amount: string;
			period_start: Date;
			period_end: Date;
		}>(
			"select price_id, description, quantity, amount, period_start, period_end from invoice_line_items where invoice_id = $1 and period_start is not null and (meter_id is not null or description like '%reported units%') order by amount desc, id",
			[stripPrefix(invoice.id)],
		);
		const lines: InvoiceLine[] = rows.map((row) => ({
			price_id: row.price_id ?? "",
			description: row.description,
			quantity: Number(row.quantity),
			amount: Number(row.amount),
			period_start: row.period_start,
			period_end: row.period_end,
		}));
		return { invoice, lines };
	};

	const recordEvent = (
		externalId: string,
		eventName: string,
		properties: z.input<typeof usageEventCreateSchema>["properties"],
		timestamp: Date,
		idempotencyKey = `usage-${randomUUID()}`,
	) =>
		kit.internalAdapter.createUsageEvent({
			...usageEventCreateSchema.parse({
				external_customer_id: externalId,
				event_name: eventName,
				properties,
				idempotency_key: idempotencyKey,
			}),
			timestamp,
		});

	const period = () => {
		const end = new Date(Math.floor(Date.now() / 1000) * 1000 - 60_000);
		return { start: new Date(end.getTime() - 30 * DAY_MS), end };
	};

	const openPeriod = () => ({
		start: new Date(Math.floor(Date.now() / 1000) * 1000 - 30 * DAY_MS),
		end: new Date(Math.floor(Date.now() / 1000) * 1000 + 60 * 60 * 1000),
	});

	return {
		next,
		seedCustomer,
		seedProduct,
		seedMeter,
		seedMeteredPrice,
		seedLicensedPrice,
		seedTieredPrice,
		subscribe,
		itemOf,
		setPeriod,
		closePeriod,
		recordEvent,
		period,
		openPeriod,
	};
};

export type MeteringSeeds = ReturnType<typeof createMeteringKit>;
