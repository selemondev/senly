import { generateSQL, generateTriggers } from "@senly/schema/engine";
import { Kysely, PostgresDialect } from "kysely";
import { uuidv7 } from "uuidv7";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { drizzleAdapter } from "@/core/db/adapters/drizzle-adapter/adapter";
import { kyselyAdapter } from "@/core/db/adapters/kysely-adapter/kysely-adapter";
import type { MySqlPool } from "@/core/db/runtime";
import { createMySqlRuntime, createPostgresRuntime } from "@/core/db/runtime";
import { senlySchema } from "@/core/db/schema";
import type { DBAdapter } from "@/core/types/db/adapter";
import type { SenlyOptions } from "@/core/types/init";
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

const describeIntegration =
	(pgUnavailableReason() ?? mysqlUnavailableReason())
		? describe.skip
		: describe;

const options = partialFake<SenlyOptions>({ version: "2026-11-26" });
const STALE = new Date("2020-01-01T00:00:00.000Z");

describeIntegration("adapter increment", () => {
	let pg: TestDatabase;
	let mysql: MySQLHarness;
	const built = {} as Record<
		"compiledPg" | "mysql" | "kysely",
		DBAdapter<SenlyOptions>
	>;

	const adapters: Array<[string, () => DBAdapter<SenlyOptions>]> = [
		["drizzle pg (generated schema)", () => pg.adapter],
		["drizzle pg (compiled schema)", () => built.compiledPg],
		["drizzle mysql (compiled schema)", () => built.mysql],
		["kysely pg", () => built.kysely],
	];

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
		built.compiledPg = drizzleAdapter(
			await createPostgresRuntime(pg.pool, { portableSchema: senlySchema }),
		)(options) as DBAdapter<SenlyOptions>;
		built.mysql = drizzleAdapter(
			await createMySqlRuntime(mysql.pool as unknown as MySqlPool, {
				portableSchema: senlySchema,
			}),
		)(options) as DBAdapter<SenlyOptions>;
		built.kysely = kyselyAdapter(
			new Kysely({ dialect: new PostgresDialect({ pool: pg.pool }) }),
		)(options);
	}, 240_000);

	afterAll(async () => {
		await Promise.allSettled([pg?.teardown(), mysql?.teardown()]);
	}, 60_000);

	const seedLicenseKey = async (adapter: DBAdapter<SenlyOptions>) => {
		const customerId = uuidv7();
		const benefitId = uuidv7();
		const grantId = uuidv7();
		const licenseKeyId = uuidv7();
		await adapter.create({
			model: "customers",
			data: {
				id: customerId,
				first_name: "Ada",
				email: `${customerId}@example.com`,
				updated_at: STALE,
			},
			forceAllowId: true,
		});
		await adapter.create({
			model: "benefits",
			data: {
				id: benefitId,
				type: "LICENSE_KEYS",
				name: "Pro license",
				slug: `pro-${benefitId}`,
				updated_at: STALE,
			},
			forceAllowId: true,
		});
		await adapter.create({
			model: "benefit_grants",
			data: {
				id: grantId,
				benefit_id: benefitId,
				customer_id: customerId,
				updated_at: STALE,
			},
			forceAllowId: true,
		});
		await adapter.create({
			model: "license_keys",
			data: {
				id: licenseKeyId,
				benefit_grant_id: grantId,
				customer_id: customerId,
				key: `key-${licenseKeyId}`,
				display_key: `****-${licenseKeyId.slice(-4)}`,
				updated_at: STALE,
			},
			forceAllowId: true,
		});
		return licenseKeyId;
	};

	describe.each(adapters)("%s", (_name, adapterOf) => {
		it("increments and returns the new value", async () => {
			const adapter = adapterOf();
			const id = await seedLicenseKey(adapter);
			const where = [{ field: "id", value: id }];

			await expect(
				adapter.increment({
					model: "license_keys",
					where,
					field: "usage",
					by: 1,
				}),
			).resolves.toBe(1);
			await expect(
				adapter.increment({
					model: "license_keys",
					where,
					field: "usage",
					by: 1,
				}),
			).resolves.toBe(2);
			const row = await adapter.findOne({ model: "license_keys", where });
			expect(row?.usage).toBe(2);
		}, 30_000);

		it("returns null when nothing matches", async () => {
			const adapter = adapterOf();
			await seedLicenseKey(adapter);

			await expect(
				adapter.increment({
					model: "license_keys",
					where: [{ field: "id", value: uuidv7() }],
					field: "usage",
					by: 1,
				}),
			).resolves.toBeNull();
		}, 30_000);

		it("leaves updated_at unchanged", async () => {
			const adapter = adapterOf();
			const id = await seedLicenseKey(adapter);
			const where = [{ field: "id", value: id }];
			const before = await adapter.findOne({ model: "license_keys", where });

			await adapter.increment({
				model: "license_keys",
				where,
				field: "usage",
				by: 3,
			});

			const after = await adapter.findOne({ model: "license_keys", where });
			expect(after?.usage).toBe(3);
			expect(after?.updated_at).toEqual(before?.updated_at);
			expect(new Date(after!.updated_at).getTime()).toBe(STALE.getTime());
		}, 30_000);

		it("is atomic under concurrency", async () => {
			const adapter = adapterOf();
			const id = await seedLicenseKey(adapter);
			const where = [{ field: "id", value: id }];

			await Promise.all(
				Array.from({ length: 20 }, () =>
					adapter.increment({
						model: "license_keys",
						where,
						field: "usage",
						by: 1,
					}),
				),
			);

			const row = await adapter.findOne({ model: "license_keys", where });
			expect(row?.usage).toBe(20);
		}, 60_000);
	});
});
