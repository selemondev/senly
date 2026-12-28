import { randomUUID } from "node:crypto";

import { describe, expect, it } from "vitest";

import { computeCheckoutAlternateCurrencies } from "@/core/checkout/alternate-currencies";
import { getAdapterOperations } from "@/core/db/hooks";
import { senlySchema } from "@/core/db/schema";
import {
	findPriceAmountIn,
	findPriceAmountsIn,
} from "@/core/prices/currency-options";
import { PUBLISHED_CURRENCIES } from "@/core/schemas/versions/2026-12-27/api/published-currency";
import type {
	DbCheckoutSession,
	DbCheckoutSessionLineItem,
} from "@/core/types/db/schema/db";
import {
	MIGRATED_ENGINES,
	refusalOf,
	startMigratedDatabase,
} from "@/test-support/migrated-database";
import { integrationUnavailableReason } from "@/test-support/mysql-harness";
import { partialFake } from "@/test-support/partial-fake";

it("every financial currency column references the registry, including optional settlement currencies", () => {
	for (const table of senlySchema.tables) {
		for (const column of Object.values(table.columns)) {
			if (!/(^|_)currency$/.test(column.name)) continue;
			const key = table.foreignKeys.find(
				(key) =>
					key.columns.length === 1 &&
					key.columns[0]?.name === column.name &&
					key.references.table === "currencies",
			);
			expect(key, `${table.name}.${column.name}`).toMatchObject({
				references: { columns: ["code"] },
				onUpdate: "restrict",
				onDelete: "restrict",
			});
		}
	}
});

describe.skipIf(integrationUnavailableReason() !== null).each(MIGRATED_ENGINES)(
	"currency integrity on %s",
	(engine) => {
		it("offers a currency only when every volume tier has a price, including the final open tier", async () => {
			const db = await startMigratedDatabase(engine, senlySchema);
			try {
				const product = randomUUID();
				const id = randomUUID();
				await db.insert("products", {
					id: product,
					name: "Bulk",
					normalized_name: "bulk",
				});
				await db.insert("prices", {
					id,
					product_id: product,
					model: "VOLUME",
					currency: "KES",
					usage_aggregation: "SUM",
				});
				const price = await getAdapterOperations(db.adapter).findOne("prices", [
					{ field: "id", value: id },
				]);
				if (!price) throw new Error("Missing volume price");
				for (let i = 1; i <= 501; i++) {
					await db.insert("price_tiers", {
						id: i,
						price_id: id,
						up_to: i === 501 ? null : i,
						currency: "KES",
						unit_amount: i * 100,
					});
					if (i <= 500)
						await db.insert("price_tier_currency_options", {
							id: randomUUID(),
							price_tier_id: i,
							currency: "JPY",
							unit_amount: i,
						});
				}
				const checkout = () =>
					computeCheckoutAlternateCurrencies(
						db.adapter,
						partialFake<DbCheckoutSession>({
							status: "OPEN",
							currency: "KES",
							expires_at: new Date(Date.now() + 60_000),
						}),
						[
							partialFake<DbCheckoutSessionLineItem>({
								price_id: id,
								quantity: 700,
							}),
						],
					);
				const batch = async () =>
					(await findPriceAmountsIn(db.adapter, [price], "JPY")).get(id);
				expect(await findPriceAmountIn(db.adapter, id, "JPY")).toBeNull();
				expect(await batch()).toBeNull();
				expect(await checkout()).toEqual([]);
				await db.insert("price_tier_currency_options", {
					id: randomUUID(),
					price_tier_id: 501,
					currency: "JPY",
					unit_amount: 999,
				});
				for (const result of [
					await findPriceAmountIn(db.adapter, id, "JPY"),
					await batch(),
				]) {
					if (result?.kind !== "tiered") throw new Error("Missing JPY tiers");
					expect(result.tiers).toHaveLength(501);
					expect(result.tiers.at(-1)).toMatchObject({
						up_to: null,
						unit_amount: 999,
						currency: "JPY",
					});
				}
				const tiers = await db.internal.findPriceTiersByPrice(id);
				expect(tiers.data).toHaveLength(501);
				expect(tiers.data.at(-1)).toMatchObject({
					up_to: null,
					unit_amount: 50100,
					currency_options: { JPY: { unit_amount: 999 } },
				});
				expect(await checkout()).toEqual(["JPY"]);
			} finally {
				await db.teardown();
			}
		}, 300_000);

		it("protects the registry and stores every published currency independently", async () => {
			const db = await startMigratedDatabase(engine, senlySchema);
			try {
				const { rows } = await db.query(
					"select code, exponent, active from currencies order by code",
				);
				expect(rows.map((row) => row.code)).toEqual(
					[...PUBLISHED_CURRENCIES].sort(),
				);
				expect(rows).toHaveLength(165);
				expect(rows.every((row) => Number(row.active) === 1)).toBe(true);
				expect(
					Object.fromEntries(rows.map((row) => [row.code, row.exponent])),
				).toMatchObject({ KES: 2, JPY: 0, KWD: 3, CLF: 4 });
				for (const write of [
					() =>
						db.insert("currencies", { code: "ZZZ", exponent: 2, active: true }),
					() => db.update("currencies", { exponent: 2 }, { code: "KWD" }),
					() => db.update("currencies", { active: false }, { code: "JPY" }),
					() => db.query("delete from currencies where code = 'KES'"),
				]) {
					expect((await refusalOf(write())).kind).toBe("guard");
				}
				await expect(db.query("truncate table currencies")).rejects.toThrow();
				const id = randomUUID();
				await db.insert("customers", {
					id,
					email: "buyer@example.org",
					first_name: "Buyer",
				});
				const owner = db.dialect === "postgres" ? "$1" : "?";
				const mixed = db.query(
					`insert into customer_balances (customer_id, currency, balance)
					 values (${owner}, 'KES', 2500), (${owner}, 'ZZZ', 500)`,
					db.dialect === "postgres" ? [id] : [id, id],
				);
				expect((await refusalOf(mixed)).kind).toBe("foreign_key");
				expect(
					await db.select("customer_balances", { customer_id: id }),
				).toEqual([]);
				const expected = new Map(
					PUBLISHED_CURRENCIES.map((code, i) => [code, 3_000_000_000 + i]),
				);
				for (const [currency, balance] of expected) {
					await db.insert("customer_balances", {
						customer_id: id,
						currency,
						balance,
					});
				}
				expect(
					(
						await refusalOf(
							db.insert("customer_balances", {
								customer_id: id,
								currency: "ZZZ",
								balance: 33,
							}),
						)
					).kind,
				).toBe("foreign_key");
				expect((await db.internal.findCustomerById(id))?.balances).toEqual(
					Object.fromEntries(expected),
				);
				const other = randomUUID();
				await db.insert("customers", {
					id: other,
					email: "second@example.org",
					first_name: "Another",
				});
				await db.insert("customer_balances", {
					customer_id: other,
					currency: "ZWG",
					balance: 27,
				});
				const listed = await db.internal.listCustomers(10);
				expect(listed.data.map((customer) => customer.balances)).toEqual(
					expect.arrayContaining([Object.fromEntries(expected), { ZWG: 27 }]),
				);
				const identity = await db.internal.createAgentIdentity({
					name: "Buyer",
					external_id: randomUUID(),
				});
				const limits = PUBLISHED_CURRENCIES.map((currency, i) => ({
					currency,
					max_amount: 100 + i,
				}));
				const policy = await db.internal.createAgentAuthorizationPolicy({
					agent_identity_id: identity.id,
					name: "Currency limits",
					allowed_providers: ["wallet"],
					limits,
					required_approvals: 1,
					approval_window_minutes: 60,
				});
				expect(
					await db.internal.findAgentAuthorizationPolicyLimits(policy.id),
				).toEqual(limits);
				expect(
					(await db.internal.findAgentAuthorizationPolicyById(policy.id))
						?.limits,
				).toEqual(limits);
				expect((await db.plan()).upToDate).toBe(true);
			} finally {
				await db.teardown();
			}
		}, 300_000);
	},
);
