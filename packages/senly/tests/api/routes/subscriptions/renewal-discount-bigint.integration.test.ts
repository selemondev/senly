import { generateSQL, generateTriggers } from "@senly/schema/engine";
import {
	CollectionMethod,
	Currency,
	Discount,
	Price,
	Product,
} from "@senly/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { drizzleAdapter } from "@/core/db/adapters/drizzle-adapter/adapter";
import { createInternalAdapter } from "@/core/db/adapters/internal-adapter";
import type { DatabaseRuntime } from "@/core/db/runtime";
import { createMySqlRuntime, createPostgresRuntime } from "@/core/db/runtime";
import { senlySchema } from "@/core/db/schema";
import { stripPrefix } from "@/core/db/utils";
import {
	discountCreateRequestSchema,
	discountRedemptionResponseSchema,
	priceCreateSchema,
	productCreateRequestSchema,
} from "@/core/schemas";
import type { InternalAdapter } from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";
import type { SenlyOptions } from "@/core/types/init";
import { DEFAULT_VERSION } from "@/core/utils/version";
import type { MySQLHarness } from "@/test-support/mysql-harness";
import {
	createMySQLHarness,
	integrationUnavailableReason as mysqlUnavailableReason,
} from "@/test-support/mysql-harness";
import { partialFake } from "@/test-support/partial-fake";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason as pgUnavailableReason,
} from "@/test-support/pg-harness";

const DAY_MS = 24 * 60 * 60 * 1000;
const INT32_MAX = 2_147_483_647;
const DIALECTS = ["postgres", "mysql"] as const;
type Dialect = (typeof DIALECTS)[number];

interface Backend {
	adapter: DBAdapter<SenlyOptions>;
	internal: InternalAdapter;
}

const bind = (runtime: DatabaseRuntime): Backend => {
	const options = partialFake<SenlyOptions>({ version: DEFAULT_VERSION });
	// SAFETY: the drizzle factory returns the adapter for these options.
	const adapter = drizzleAdapter(runtime)(options) as DBAdapter<SenlyOptions>;
	return { adapter, internal: createInternalAdapter(adapter) };
};

describe.skipIf((pgUnavailableReason() ?? mysqlUnavailableReason()) !== null)(
	"renewal with a first-time percentage discount above 2^31 minor units",
	() => {
		let pg: TestDatabase;
		let mysql: MySQLHarness;
		// SAFETY: beforeAll populates every Dialect key before any test executes.
		const backends = {} as Record<Dialect, Backend>;
		let seq = 0;

		beforeAll(async () => {
			[pg, mysql] = await Promise.all([
				createTestDatabase(),
				createMySQLHarness(),
			]);
			await mysql.apply(
				generateSQL({ dialect: "mysql", schema: senlySchema }).sql,
			);
			await mysql.apply(
				generateTriggers({ dialect: "mysql", schema: senlySchema }).sql,
			);
			backends.postgres = bind(
				await createPostgresRuntime(pg.pool, { portableSchema: senlySchema }),
			);
			backends.mysql = bind(
				await createMySqlRuntime(mysql.pool, {
					portableSchema: senlySchema,
				}),
			);
		}, 240_000);

		afterAll(async () => {
			await Promise.allSettled([pg?.teardown(), mysql?.teardown()]);
		}, 60_000);

		const seedRenewalDue = async (backend: Backend) => {
			seq += 1;
			const { adapter, internal } = backend;
			const customer = await internal.createCustomer({
				email: `renewal-bigint-${Date.now()}-${seq}@example.com`,
				first_name: "Mwajuma",
				phone_number: `+2547${String(seq).padStart(8, "0")}`,
			});
			const product = await internal.createProduct(
				productCreateRequestSchema.parse({
					name: `Bulk plan ${seq}`,
					type: Product.SERVICE,
				}),
			);
			const price = await internal.createPrice(
				priceCreateSchema.parse({
					product_id: product.id,
					unit_amount: INT32_MAX,
					currency: Currency.KES,
					type: Price.RECURRING,
					billing_interval: "MONTH",
					billing_interval_count: 1,
				}),
			);
			const subscription = await internal.createSubscription({
				customer_id: customer.id,
				items: [{ price_id: price.id, quantity: 3 }],
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
				cancel_at_period_end: false,
			});
			const discount = await internal.createDiscount(
				discountCreateRequestSchema.parse({
					code: `BIG${Date.now()}${seq}`,
					type: Discount.PERCENTAGE,
					percent_off: 100,
					minimum_amount: 0,
					maximum_discount_amount: 0,
					max_uses_per_customer: 10,
				}),
			);
			const key = stripPrefix(subscription.id);
			const periodStart = new Date(
				Math.floor((Date.now() - 40 * DAY_MS) / 1000) * 1000,
			);
			const periodEnd = new Date(
				Math.floor((Date.now() - 10 * DAY_MS) / 1000) * 1000,
			);
			await adapter.update({
				model: "subscriptions",
				where: [{ field: "id", value: key }],
				update: {
					status: "ACTIVE",
					discount_id: stripPrefix(discount.id),
					current_period_start: periodStart,
					current_period_end: periodEnd,
				},
			});
			await adapter.update({
				model: "invoices",
				where: [{ field: "subscription_id", value: key }],
				update: {
					period_start: new Date(periodStart.getTime() - 30 * DAY_MS),
					period_end: periodStart,
				},
			});
			return { subscription, discount, customer };
		};

		it.each(DIALECTS)(
			"%s: inserts the redemption and creates the renewal invoice",
			async (dialect) => {
				const backend = backends[dialect];
				const { subscription, discount } = await seedRenewalDue(backend);

				const invoice = await backend.internal.createRenewalInvoice(
					subscription.id,
				);

				const expected = 3 * INT32_MAX;
				expect(expected).toBeGreaterThan(INT32_MAX);
				expect(invoice).toMatchObject({
					subtotal: expected,
					discount: expected,
					total: 0,
				});
				const redemptions = await backend.internal.listDiscountRedemptions(
					10,
					undefined,
					undefined,
					{ discount_id: discount.id },
				);
				expect(redemptions.data).toHaveLength(1);
				expect(redemptions.data[0]).toMatchObject({
					invoice_id: invoice!.id,
					subscription_id: subscription.id,
				});
			},
		);

		it.each(DIALECTS)(
			"%s: the redemption amount reads back as a JS number equal to the invoice discount",
			async (dialect) => {
				const backend = backends[dialect];
				const { subscription, discount } = await seedRenewalDue(backend);
				const invoice = await backend.internal.createRenewalInvoice(
					subscription.id,
				);

				const listed = await backend.internal.listDiscountRedemptions(
					10,
					undefined,
					undefined,
					{ discount_id: discount.id },
				);
				const redemption = listed.data[0]!;
				const found = await backend.internal.findDiscountRedemptionById(
					redemption.id,
				);

				for (const read of [redemption, found!]) {
					expect(read.discount_amount).toEqual(expect.any(Number));
					expect(read.discount_amount).toBe(invoice!.discount);
				}
			},
		);

		it.each(DIALECTS)(
			"%s: the discount redemption response is an integer above 2^31",
			async (dialect) => {
				const backend = backends[dialect];
				const { subscription, discount } = await seedRenewalDue(backend);
				await backend.internal.createRenewalInvoice(subscription.id);

				const listed = await backend.internal.listDiscountRedemptions(
					10,
					undefined,
					undefined,
					{ discount_id: discount.id },
				);

				const parsed = discountRedemptionResponseSchema.parse(listed.data[0]);
				expect(Number.isInteger(parsed.discount_amount)).toBe(true);
				expect(parsed.discount_amount).toBeGreaterThan(INT32_MAX);
			},
		);
	},
);
