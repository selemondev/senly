import { Kysely, PostgresDialect } from "kysely";
import { uuidv7 } from "uuidv7";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { kyselyAdapter } from "@/core/db/adapters/kysely-adapter/kysely-adapter";
import { getAdapterOperations } from "@/core/db/hooks";
import type { DBAdapter } from "@/core/types/db/adapter";
import type { SenlyOptions } from "@/core/types/init";
import { partialFake } from "@/test-support/partial-fake";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const options = partialFake<SenlyOptions>({ version: "2026-11-26" });

describe.skipIf(integrationUnavailableReason() !== null)(
	"prefixed ids are stripped only from id columns",
	() => {
		let pg: TestDatabase;
		let kysely: DBAdapter<SenlyOptions>;

		const adapters: Array<[string, () => DBAdapter<SenlyOptions>]> = [
			["drizzle pg", () => pg.adapter],
			["kysely pg", () => kysely],
		];

		beforeAll(async () => {
			pg = await createTestDatabase();
			kysely = kyselyAdapter(
				new Kysely({ dialect: new PostgresDialect({ pool: pg.pool }) }),
			)(options);
		}, 240_000);

		afterAll(async () => {
			await pg?.teardown();
		}, 60_000);

		describe.each(adapters)("%s", (_name, adapterOf) => {
			it("stores external_id verbatim and strips the prefix from id", async () => {
				const db = getAdapterOperations(adapterOf());
				const externalId = `cus_${uuidv7()}`;
				const id = uuidv7();

				const created = await db.create("customers", {
					id: `cus_${id}`,
					email: `${uuidv7()}@example.com`,
					first_name: "Wanjiku",
					external_id: externalId,
				});

				expect(created.id).toBe(id);
				expect(created.external_id).toBe(externalId);
				const found = await db.findOne("customers", [
					{ field: "external_id", value: externalId, operator: "eq" },
				]);
				expect(found?.id).toBe(id);
				const byPrefixedId = await db.findOne("customers", [
					{ field: "id", value: `cus_${id}`, operator: "eq" },
				]);
				expect(byPrefixedId?.external_id).toBe(externalId);
			});
		});
	},
);
