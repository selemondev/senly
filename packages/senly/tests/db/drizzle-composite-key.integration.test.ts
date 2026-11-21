import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { MigratedDatabase } from "@/test-support/migrated-database";
import {
	MIGRATED_ENGINES,
	schemaWithout,
	startMigratedDatabase,
} from "@/test-support/migrated-database";
import { integrationUnavailableReason } from "@/test-support/mysql-harness";

const CREATED = new Date("2026-11-20T09:00:00.000Z");
const MOVED = new Date("2026-11-20T10:00:00.000Z");

const groupWhere = (account: string, stepAmount: string) => [
	{ field: "provider", value: "DARAJA" },
	{ field: "network", value: "mpesa" },
	{ field: "account", value: account },
	{ field: "asset_id", value: "KES" },
	{ field: "step_amount", value: stepAmount },
];

describe.skipIf(integrationUnavailableReason() !== null).each(MIGRATED_ENGINES)(
	"drizzle adapter on a composite primary key on %s",
	(engine) => {
		let db: MigratedDatabase;

		beforeAll(async () => {
			db = await startMigratedDatabase(engine, schemaWithout([]), {
				caseInvariants: false,
			});
		}, 300_000);

		afterAll(async () => {
			await db?.teardown();
		}, 60_000);

		const createGroup = (account: string, stepAmount: string) =>
			db.adapter.create({
				model: "payment_reservation_groups",
				data: {
					provider: "DARAJA",
					network: "mpesa",
					account,
					asset_id: "KES",
					step_amount: stepAmount,
					created_at: CREATED,
				},
			});

		it("reads back the inserted group, not another group sharing its provider", async () => {
			await createGroup("600100", "100");
			const second = await createGroup("600100", "200");
			const [stored] = await db.select("payment_reservation_groups", {
				account: "600100",
				step_amount: "200",
			});

			expect(second).toMatchObject({ account: "600100", id: stored?.id });
			expect(String(second.step_amount)).toBe("200");
		});

		it("updates one group and leaves the group sharing its provider unchanged", async () => {
			await createGroup("600200", "100");
			await createGroup("600200", "200");

			const updated = await db.adapter.update({
				model: "payment_reservation_groups",
				where: groupWhere("600200", "100"),
				update: { created_at: MOVED },
			});

			expect(String(updated?.step_amount)).toBe("100");
			const rows = await db.adapter.findMany({
				model: "payment_reservation_groups",
				where: [{ field: "account", value: "600200" }],
				sortBy: { field: "step_amount", direction: "asc" },
			});
			expect(
				rows.map((row) => [
					String(row.step_amount),
					new Date(row.created_at).toISOString(),
				]),
			).toEqual([
				["100", MOVED.toISOString()],
				["200", CREATED.toISOString()],
			]);
		});
	},
);
