import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { introspect } from "@senly/schema/engine";
import { describe, expect, it } from "vitest";

import { SENLY_SCHEMA_VERSION, senlySchema } from "@/core/db/schema";
import { compileSenlySchemaAtVersion } from "@/core/schema-registry";
import {
	MIGRATED_ENGINES,
	startMigratedDatabase,
} from "@/test-support/migrated-database";
import { integrationUnavailableReason } from "@/test-support/mysql-harness";

import { readMigrationState } from "../../src/migrations/state";
import { MIGRATION_STEPS } from "../../src/migrations/steps";
import { runMain } from "../support/cli";

const released = compileSenlySchemaAtVersion("2026-11-26");
const previous = MIGRATION_STEPS.filter((step) => step.id < "2026-12-27");
const pending = MIGRATION_STEPS.slice(previous.length).map((step) => step.id);

describe.skipIf(integrationUnavailableReason() !== null).each(MIGRATED_ENGINES)(
	"senly migrate on %s",
	(engine) => {
		it("upgrades the last release without changing a payment or its pending retry", async () => {
			const db = await startMigratedDatabase(engine, released);
			const key = randomUUID();
			const cwd = await mkdtemp(join(tmpdir(), "senly-provider-upgrade-"));
			try {
				Object.assign(globalThis, {
					[key]: { pool: db.pool, schema: senlySchema },
				});
				await writeFile(
					join(cwd, "billing.ts"),
					`
const { pool, schema } = globalThis["${key}"];
const database = {
	query: pool.query.bind(pool),
	connect: pool.connect?.bind(pool),
	getConnection: pool.getConnection?.bind(pool),
};
export const billing = { $schema: schema, options: { database } };
`,
				);
				await db.query(
					"create table senly_migrations (id varchar(64) primary key, applied_at timestamp default current_timestamp)",
				);
				for (const { id } of previous)
					await db.insert("senly_migrations", { id });
				const customer = randomUUID();
				const intent = randomUUID();
				const id = randomUUID();
				const amount = { amount: 3_000_000_000, currency: "KES" };
				await db.insert("customers", {
					id: customer,
					first_name: "Buyer",
					email: customer + "@example.org",
				});
				await db.insert("payment_intents", {
					id: intent,
					customer_id: customer,
					...amount,
					status: "PROCESSING",
				});
				await db.insert("payment_attempts", {
					id,
					payment_intent_id: intent,
					provider: "DARAJA",
					network: "mpesa",
					account: "174379",
					provider_reference: "ws_CO_20261226143000",
					flow: "PUSH_PROMPT",
					status: "PENDING",
					...amount,
					asset_id: "KES",
					asset_symbol: "KES",
					asset_decimals: 2,
					asset_unit: "KES",
					asset_amount: String(amount.amount),
					next_check_at: new Date("2026-12-26T14:35:00Z"),
				});
				const receipt = {
					network: "mpesa",
					provider_transaction_id: "QLB1234XYZ",
					account: "174379",
				};
				await db.insert("payment_receipts", {
					id: randomUUID(),
					provider: "DARAJA",
					...receipt,
					payment_reference: "INV-123",
					...amount,
					provider_transaction_time: "20261226143000",
					payer_phone_number: "254700000001",
					status: "UNMATCHED",
					status_changes: "[]",
					asset_id: "KES",
					asset_amount: String(amount.amount),
					occurred_at: new Date("2026-12-26T14:30:00Z"),
					raw: "{}",
				});
				const payments = async () => ({
					receipts: await db.select("payment_receipts", receipt),
					intent: await db.select("payment_intents", { customer_id: customer }),
					attempts: await db.select("payment_attempts", {
						payment_intent_id: intent,
					}),
				});
				const original = await payments();
				const state = () => readMigrationState(db.query, db.dialect);
				const before = await state();
				const migrate = async (...flags: string[]) => {
					const result = await runMain([
						"migrate",
						"--cwd",
						cwd,
						"--config",
						"billing.ts",
						"--json",
						...flags,
					]);
					expect(result.code, result.stdout + result.stderr).toBe(0);
					return JSON.parse(result.stdout);
				};
				const preview = await migrate("--dry-run");
				expect(preview.warnings).toContainEqual(
					expect.objectContaining({ reason: "legacy_provider_activity" }),
				);
				expect(preview).toMatchObject({
					outcome: "planned",
					migration: { dryRun: true, applied: 0, steps: pending, damage: [] },
				});
				expect(await state()).toEqual(before);
				expect(await payments()).toEqual(original);
				expect(
					await migrate(
						"--yes",
						"--effects-digest",
						preview.migration.effectsDigest,
					),
				).toMatchObject({
					outcome: "applied",
					migration: { steps: pending },
					warnings: expect.arrayContaining([
						expect.objectContaining({ reason: "legacy_provider_activity" }),
					]),
				});
				expect(await state()).toMatchObject({
					version: SENLY_SCHEMA_VERSION,
					migrating: null,
				});
				expect(await payments()).toEqual(original);
				const again = await migrate("--yes");
				expect(again.warnings ?? []).not.toContainEqual(
					expect.objectContaining({ reason: "legacy_provider_activity" }),
				);
				expect(again).toMatchObject({
					outcome: "unchanged",
					migration: { applied: 0, steps: [] },
				});
				expect(await payments()).toEqual(original);
				expect((await db.plan()).upToDate).toBe(true);
				const live = await introspect(db);
				const receipts = live.tables.find(
					(table) => table.name === "payment_receipts",
				);
				expect(receipts?.indexes).toContainEqual(
					expect.objectContaining({
						columns: ["network", "provider_transaction_id", "account"],
						unique: false,
					}),
				);
				await expect(
					db.update("payment_attempts", { currency: "ZZZ" }, { id }),
				).rejects.toThrow();
			} finally {
				Reflect.deleteProperty(globalThis, key);
				await db.teardown();
				await rm(cwd, { recursive: true, force: true });
			}
		}, 300_000);
	},
);
