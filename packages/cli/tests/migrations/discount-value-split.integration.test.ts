import { randomUUID } from "node:crypto";

import { and, check, column, defineTable, or } from "@senly/schema";
import type { ColumnIR, TableIR } from "@senly/schema/engine";
import { buildSchema } from "@senly/schema/engine";
import { CollectionMethod, Currency, TaxBehavior } from "@senly/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { SENLY_TABLES_VERSION } from "@/core/db/schema";
import { addPrefix } from "@/core/db/utils";
import { setDiscountCurrencyOption } from "@/core/discounts/currency-options";
import {
	findPriceAmountIn,
	setPriceCurrencyOption,
	setPriceTierCurrencyOption,
} from "@/core/prices/currency-options";
import { resolveSenlyTablesAtVersion } from "@/core/schema-registry";
import type { MigratedDatabase } from "@/test-support/migrated-database";
import {
	MIGRATED_ENGINES,
	refusalOf,
	startMigratedDatabase,
} from "@/test-support/migrated-database";
import { integrationUnavailableReason } from "@/test-support/mysql-harness";
import { PRO_PLAN_KES_SAVE10_VECTOR } from "@/test-support/pricing-order-vectors";

import { runPendingSteps } from "../../src/migrations/run-steps";
import { currencyColumns } from "../../src/migrations/steps/2026-11-24-07-currency-columns";
import { discountValueSplit } from "../../src/migrations/steps/2026-11-26-01-discount-value-split";

const NEW_TABLES = new Set([
	"discount_currency_options",
	"price_currency_options",
	"price_tier_currency_options",
]);
const NEW_DISCOUNT_COLUMNS = new Set(["percent_off", "amount_off", "currency"]);
const NEW_DISCOUNT_CHECKS = new Set([
	"discounts_currency_check",
	"discounts_value_by_type_check",
	"discounts_currency_required_for_amounts_check",
]);
const RELEASED_KES_ONLY = new Set([
	"prices",
	"price_tiers",
	"invoices",
	"invoice_line_items",
	"discount_redemptions",
]);

const releasedCurrency: ColumnIR = defineTable("before", {
	currency: column
		.enum("currency", ["KES"] as const, { enumName: "currency_type" })
		.default("KES")
		.notNull(),
}).columns.currency;

const current = resolveSenlyTablesAtVersion(SENLY_TABLES_VERSION).tables;

const oldPercentageRangeCheck = defineTable(
	"discounts",
	{
		type: column
			.enum("type", ["PERCENTAGE", "FIXED_AMOUNT"] as const, {
				enumName: "discount_type",
			})
			.notNull(),
		value: column.bigint("value").notNull(),
	},
	(table) => ({
		discountsPercentageRangeCheck: check(
			"discounts_percentage_range_check",
			or(
				and(
					table.type.eq("PERCENTAGE"),
					table.value.gt(0n),
					table.value.lte(100n),
				),
				table.type.eq("FIXED_AMOUNT"),
			),
		),
	}),
).checks[0]!;

const releasedDiscounts = (table: TableIR): TableIR => {
	const columns = Object.fromEntries(
		Object.entries(table.columns).filter(
			([, entry]) => !NEW_DISCOUNT_COLUMNS.has(entry.name),
		),
	);
	return {
		...table,
		columns,
		checks: [
			...table.checks.filter(({ name }) => !NEW_DISCOUNT_CHECKS.has(name)),
			oldPercentageRangeCheck,
		],
	};
};

const releasedKesOnly = (table: TableIR): TableIR => ({
	...table,
	columns: Object.fromEntries(
		Object.entries(table.columns).map(([field, entry]) => [
			field,
			entry.name === "currency" ? releasedCurrency : entry,
		]),
	),
	checks: table.checks.filter(
		({ name }) => name !== `${table.name}_currency_check`,
	),
});

const released = (table: TableIR): TableIR => {
	if (table.name === "discounts") return releasedDiscounts(table);
	if (RELEASED_KES_ONLY.has(table.name)) return releasedKesOnly(table);
	return table;
};

const releasedSchema = buildSchema({
	schemaVersion: SENLY_TABLES_VERSION,
	tables: Object.fromEntries(
		Object.entries(current)
			.filter(([, builder]) => !NEW_TABLES.has(builder.name))
			.map(([key, builder]) => {
				if (!("$ir" in builder)) return [key, builder];
				return [key, released(builder.$ir())];
			}),
	),
	plugins: [],
});

describe.skipIf(integrationUnavailableReason() !== null).each(MIGRATED_ENGINES)(
	"the discount value split and currency options migration on %s",
	(engine) => {
		let db: MigratedDatabase;
		const dialect = engine === "postgres:16" ? "postgres" : "mysql";
		const ids = {
			save10: randomUUID(),
			percentCapped: randomUUID(),
			percentFractional: randomUUID(),
			fixedKes500: randomUUID(),
			customer: randomUUID(),
			product: randomUUID(),
			price: randomUUID(),
			invoice: randomUUID(),
		};
		const releasedMoneyRows = (
			currency: string,
		): Parameters<MigratedDatabase["insert"]>[] => [
			[
				"prices",
				{
					id: randomUUID(),
					product_id: ids.product,
					unit_amount: 1_500,
					currency,
				},
			],
			["price_tiers", { price_id: ids.price, unit_amount: 1_500, currency }],
			["invoices", { id: randomUUID(), customer_id: ids.customer, currency }],
			[
				"invoice_line_items",
				{
					invoice_id: ids.invoice,
					description: "Pro plan",
					quantity: 1,
					unit_amount: 1_500,
					amount: 1_500,
					currency,
				},
			],
			[
				"discount_redemptions",
				{
					id: randomUUID(),
					discount_id: ids.fixedKes500,
					customer_id: ids.customer,
					discount_amount: 1_500,
					currency,
				},
			],
		];

		beforeAll(async () => {
			db = await startMigratedDatabase(engine, releasedSchema);
			const rows: Parameters<MigratedDatabase["insert"]>[] = [
				[
					"discounts",
					{
						id: ids.save10,
						code: "SAVE10",
						normalized_code: "SAVE10",
						max_uses_per_customer: 2,
						type: "PERCENTAGE",
						value: 10,
						percent_basis_points: 1_000,
						minimum_amount: 0,
						maximum_discount_amount: 0,
						applies_to_all_products: true,
						applies_to_all_prices: true,
					},
				],
				[
					"discounts",
					{
						id: ids.percentCapped,
						code: "CAPPED20",
						normalized_code: "CAPPED20",
						type: "PERCENTAGE",
						value: 20,
						percent_basis_points: null,
						minimum_amount: 10_000,
						maximum_discount_amount: 25_000,
						applies_to_all_products: true,
						applies_to_all_prices: true,
					},
				],
				[
					"discounts",
					{
						id: ids.percentFractional,
						code: "FRAC125",
						normalized_code: "FRAC125",
						type: "PERCENTAGE",
						value: 13,
						percent_basis_points: 1_250,
						minimum_amount: 0,
						maximum_discount_amount: 5_000,
						applies_to_all_products: true,
						applies_to_all_prices: true,
					},
				],
				[
					"discounts",
					{
						id: ids.fixedKes500,
						code: "KES500",
						normalized_code: "KES500",
						type: "FIXED_AMOUNT",
						value: 50_000,
						percent_basis_points: null,
						minimum_amount: 0,
						maximum_discount_amount: 0,
						applies_to_all_products: true,
						applies_to_all_prices: true,
					},
				],
			];
			for (const [table, row] of rows) await db.insert(table, row);
		}, 600_000);

		afterAll(async () => {
			await db?.teardown();
		}, 60_000);

		it("refuses USD on every released price, tier, invoice and redemption, so a fixed-amount discount could only move KES", async () => {
			const parents: Parameters<MigratedDatabase["insert"]>[] = [
				[
					"customers",
					{
						id: ids.customer,
						first_name: "Amina",
						email: `${ids.customer}@example.com`,
					},
				],
				["products", { id: ids.product, name: "Pro", normalized_name: "pro" }],
				[
					"prices",
					{ id: ids.price, product_id: ids.product, unit_amount: 150_000 },
				],
				["invoices", { id: ids.invoice, customer_id: ids.customer }],
			];
			for (const [table, row] of parents) await db.insert(table, row);

			for (const [table, row] of releasedMoneyRows(Currency.USD)) {
				expect((await refusalOf(db.insert(table, row))).text, table).toMatch(
					/currency/,
				);
			}
			for (const [table, row] of releasedMoneyRows(Currency.KES)) {
				await db.insert(table, row);
			}

			expect(
				await runPendingSteps(
					{
						query: db.query,
						dialect,
						steps: [currencyColumns],
						schemaTables: new Set(currencyColumns.tables),
						rerun: "npx @senly/cli migrate",
					},
					"before_diff",
				),
			).toEqual([currencyColumns.id]);
		}, 120_000);

		it("survives a kill after each statement, backfills by type and serves identical discount reads", async () => {
			const statements = discountValueSplit.statements(dialect, null);
			expect(await discountValueSplit.isApplied(db.query, dialect)).toBe(false);

			for (const [index, statement] of statements.slice(0, -1).entries()) {
				await db.query(statement.sql);
				const done = await Promise.all(
					statements.map((entry) => entry.done?.(db.query)),
				);
				expect(done, statement.sql).toEqual(
					statements.map((_, position) => position <= index),
				);
			}

			expect(
				await runPendingSteps(
					{
						query: db.query,
						dialect,
						steps: [discountValueSplit],
						schemaTables: new Set(["discounts"]),
						rerun: "npx @senly/cli migrate",
					},
					"before_diff",
				),
			).toEqual([discountValueSplit.id]);
			expect(await discountValueSplit.isApplied(db.query, dialect)).toBe(true);
			await db.apply(await db.plan());

			const [save10Row] = await db.select("discounts", { id: ids.save10 });
			expect(save10Row).toMatchObject({
				percent_off: 10,
				amount_off: null,
				currency: null,
			});

			const [cappedRow] = await db.select("discounts", {
				id: ids.percentCapped,
			});
			expect(cappedRow).toMatchObject({
				percent_off: 20,
				amount_off: null,
				currency: "KES",
			});

			const [fractionalRow] = await db.select("discounts", {
				id: ids.percentFractional,
			});
			expect(fractionalRow).toMatchObject({
				percent_off: 13,
				amount_off: null,
				currency: "KES",
			});

			const [fixedRow] = await db.select("discounts", { id: ids.fixedKes500 });
			expect(Number(fixedRow?.amount_off)).toBe(50_000);
			expect(fixedRow?.percent_off).toBeNull();
			expect(fixedRow?.currency).toBe("KES");

			expect(await db.internal.findDiscountById(ids.save10)).toMatchObject({
				code: "SAVE10",
				type: "PERCENTAGE",
				percent_off: 10,
				amount_off: null,
				currency: null,
				minimum_amount: 0,
				maximum_discount_amount: 0,
			});
			expect(
				await db.internal.findDiscountById(ids.percentCapped),
			).toMatchObject({
				code: "CAPPED20",
				type: "PERCENTAGE",
				percent_off: 20,
				amount_off: null,
				currency: "KES",
				minimum_amount: 10_000,
				maximum_discount_amount: 25_000,
			});
			expect(
				await db.internal.findDiscountById(ids.percentFractional),
			).toMatchObject({
				code: "FRAC125",
				type: "PERCENTAGE",
				percent_off: 12.5,
				amount_off: null,
				currency: "KES",
				minimum_amount: 0,
				maximum_discount_amount: 5_000,
			});
			expect(await db.internal.findDiscountById(ids.fixedKes500)).toMatchObject(
				{
					code: "KES500",
					type: "FIXED_AMOUNT",
					percent_off: null,
					amount_off: 50_000,
					currency: "KES",
					minimum_amount: 0,
					maximum_discount_amount: 0,
				},
			);

			await db.update("discounts", { value: 1 }, { id: ids.fixedKes500 });
			expect(await db.internal.findDiscountById(ids.fixedKes500)).toMatchObject(
				{ amount_off: 50_000 },
			);
			await db.update("discounts", { value: 50_000 }, { id: ids.fixedKes500 });
		}, 600_000);

		it("leaves nothing for a second migrate to plan and starts option tables empty", async () => {
			expect(
				(await db.plan()).statements.filter(
					(entry) => entry.kind !== "registry",
				),
			).toEqual([]);

			for (const table of NEW_TABLES) {
				const count = Number(
					(await db.query(`select count(*) as total from ${table}`)).rows[0]
						?.total ?? -1,
				);
				expect(count, table).toBe(0);
			}
		}, 120_000);

		it("refuses direct inserts that hold both percent_off and amount_off or break type/currency checks", async () => {
			const bothPercentage = await refusalOf(
				db.insert("discounts", {
					id: randomUUID(),
					code: "BOTH_PCT",
					normalized_code: "BOTH_PCT",
					type: "PERCENTAGE",
					value: 10,
					percent_off: 10,
					amount_off: 500,
					currency: "KES",
					minimum_amount: 0,
					maximum_discount_amount: 0,
				}),
			);
			expect(bothPercentage.kind).toBe("check");

			const bothFixed = await refusalOf(
				db.insert("discounts", {
					id: randomUUID(),
					code: "BOTH_FIX",
					normalized_code: "BOTH_FIX",
					type: "FIXED_AMOUNT",
					value: 500,
					percent_off: 10,
					amount_off: 500,
					currency: "KES",
					minimum_amount: 0,
					maximum_discount_amount: 0,
				}),
			);
			expect(bothFixed.kind).toBe("check");

			const fixedWithoutCurrency = await refusalOf(
				db.insert("discounts", {
					id: randomUUID(),
					code: "NO_CUR",
					normalized_code: "NO_CUR",
					type: "FIXED_AMOUNT",
					value: 500,
					percent_off: null,
					amount_off: 500,
					currency: null,
					minimum_amount: 0,
					maximum_discount_amount: 0,
				}),
			);
			expect(fixedWithoutCurrency.kind).toBe("check");

			const percentWithMinimumWithoutCurrency = await refusalOf(
				db.insert("discounts", {
					id: randomUUID(),
					code: "MIN_NO_CUR",
					normalized_code: "MIN_NO_CUR",
					type: "PERCENTAGE",
					value: 10,
					percent_off: 10,
					amount_off: null,
					currency: null,
					minimum_amount: 1_000,
					maximum_discount_amount: 0,
				}),
			);
			expect(percentWithMinimumWithoutCurrency.kind).toBe("check");

			const percentOutOfRange = await refusalOf(
				db.insert("discounts", {
					id: randomUUID(),
					code: "PCT_101",
					normalized_code: "PCT_101",
					type: "PERCENTAGE",
					value: 10,
					percent_off: 101,
					amount_off: null,
					currency: null,
					minimum_amount: 0,
					maximum_discount_amount: 0,
				}),
			);
			expect(percentOutOfRange.kind).toBe("check");
		}, 120_000);

		it("applies SAVE10 to KES and USD invoices, refuses KES 500 on USD with CURRENCY_MISMATCH, and matches the Pro plan frozen fixture", async () => {
			const customer = await db.internal.createCustomer({
				first_name: "Amina",
				email: `amina-${randomUUID()}@example.com`,
			});
			const product = await db.internal.createProduct({
				name: `Pro Plan ${randomUUID()}`,
				type: "service",
				active: true,
				tax: 16,
			});
			const proPrice = await db.internal.createPrice({
				product_id: product.id,
				unit_amount: 150_000,
				currency: Currency.KES,
				type: "ONE_TIME",
				pricing_model: "FLAT",
				tax_behavior: TaxBehavior.EXCLUSIVE,
				active: true,
			});

			const kesInvoice = await db.internal.createInvoice({
				customer_id: customer.id,
				currency: Currency.KES,
				collection_method: CollectionMethod.SEND_INVOICE,
			});
			await db.internal.createInvoiceItem({
				invoice_id: kesInvoice.id,
				price_id: proPrice.id,
				discount_id: addPrefix("discounts", ids.save10),
				description: "Pro plan",
				quantity: 1,
				unit_amount: 150_000,
				currency: Currency.KES,
			});
			const pricedKes = await db.internal.findInvoiceById(kesInvoice.id);
			expect(pricedKes).toMatchObject({
				subtotal: PRO_PLAN_KES_SAVE10_VECTOR.expected.subtotal,
				discount: PRO_PLAN_KES_SAVE10_VECTOR.expected.discount,
				tax: PRO_PLAN_KES_SAVE10_VECTOR.expected.tax,
				total: PRO_PLAN_KES_SAVE10_VECTOR.expected.total,
			});

			const usdInvoice = await db.internal.createInvoice({
				customer_id: customer.id,
				currency: Currency.USD,
				collection_method: CollectionMethod.SEND_INVOICE,
			});
			await db.internal.createInvoiceItem({
				invoice_id: usdInvoice.id,
				discount_id: addPrefix("discounts", ids.save10),
				description: "Pro plan (USD)",
				quantity: 1,
				unit_amount: 1_500,
				currency: Currency.USD,
			});
			const pricedUsd = await db.internal.findInvoiceById(usdInvoice.id);
			expect(pricedUsd).toMatchObject({
				subtotal: 1_500,
				discount: 150,
				total: 1_350,
			});

			await expect(
				db.internal.createInvoiceItem({
					invoice_id: usdInvoice.id,
					discount_id: addPrefix("discounts", ids.fixedKes500),
					description: "KES fixed on USD",
					quantity: 1,
					unit_amount: 1_500,
					currency: Currency.USD,
				}),
			).rejects.toMatchObject({ errorCode: "CURRENCY_MISMATCH" });

			await expect(
				setDiscountCurrencyOption(db.adapter, {
					discount_id: ids.fixedKes500,
					currency: "KES",
					amount_off: 50_000,
				}),
			).rejects.toMatchObject({ errorCode: "VALIDATION_ERROR" });

			await setDiscountCurrencyOption(db.adapter, {
				discount_id: ids.fixedKes500,
				currency: "USD",
				amount_off: 500,
			});
			const usdFixedLine = await db.internal.createInvoiceItem({
				invoice_id: usdInvoice.id,
				discount_id: addPrefix("discounts", ids.fixedKes500),
				description: "Fixed with USD option",
				quantity: 1,
				unit_amount: 1_500,
				currency: Currency.USD,
			});
			expect(usdFixedLine.discount_amount).toBe(500);

			await expect(
				setPriceCurrencyOption(db.adapter, {
					price_id: proPrice.id,
					currency: "KES",
					unit_amount: 150_000,
				}),
			).rejects.toMatchObject({ errorCode: "VALIDATION_ERROR" });

			await setPriceCurrencyOption(db.adapter, {
				price_id: proPrice.id,
				currency: "USD",
				unit_amount: 1_500,
			});
			expect(await findPriceAmountIn(db.adapter, proPrice.id, "KES")).toEqual({
				kind: "unit",
				currency: "KES",
				unit_amount: 150_000,
				billing_threshold_amount_gte: null,
			});
			expect(await findPriceAmountIn(db.adapter, proPrice.id, "USD")).toEqual({
				kind: "unit",
				currency: "USD",
				unit_amount: 1_500,
				billing_threshold_amount_gte: null,
			});
			expect(
				await findPriceAmountIn(db.adapter, proPrice.id, "EUR"),
			).toBeNull();

			const tieredPrice = await db.internal.createPrice({
				product_id: product.id,
				currency: Currency.KES,
				type: "ONE_TIME",
				pricing_model: "TIERED",
				usage_aggregation: "SUM",
				tax_behavior: TaxBehavior.EXCLUSIVE,
				active: true,
			});
			const tiers = await db.internal.createPriceTiers(tieredPrice.id, [
				{ up_to: 100, unit_amount: 1_000, flat_amount: 0 },
				{ up_to: null, unit_amount: 800, flat_amount: 5_000 },
			]);
			await expect(
				setPriceTierCurrencyOption(db.adapter, {
					price_tier_id: tiers[0]!.id,
					currency: "KES",
					unit_amount: 1_000,
				}),
			).rejects.toMatchObject({ errorCode: "VALIDATION_ERROR" });

			await setPriceTierCurrencyOption(db.adapter, {
				price_tier_id: tiers[0]!.id,
				currency: "USD",
				unit_amount: 10,
				flat_amount: 0,
			});
			expect(
				await findPriceAmountIn(db.adapter, tieredPrice.id, "USD"),
			).toBeNull();

			await setPriceTierCurrencyOption(db.adapter, {
				price_tier_id: tiers[1]!.id,
				currency: "USD",
				unit_amount: 8,
				flat_amount: 50,
			});
			expect(
				await findPriceAmountIn(db.adapter, tieredPrice.id, "USD"),
			).toEqual({
				kind: "tiered",
				currency: "USD",
				billing_threshold_amount_gte: null,
				tiers: [
					{
						id: tiers[0]!.id,
						up_to: 100,
						unit_amount: 10,
						flat_amount: 0,
						currency: "USD",
					},
					{
						id: tiers[1]!.id,
						up_to: null,
						unit_amount: 8,
						flat_amount: 50,
						currency: "USD",
					},
				],
			});
		}, 120_000);
	},
);
