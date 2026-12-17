import { randomUUID } from "node:crypto";

import type { QueryFn } from "@senly/schema/engine";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { payerHash } from "@/core/security/instance-key";
import type { MigratedDatabase } from "@/test-support/migrated-database";
import {
	MIGRATED_ENGINES,
	startMigratedDatabase,
} from "@/test-support/migrated-database";
import { integrationUnavailableReason } from "@/test-support/mysql-harness";

import { rehashPayers } from "../../src/migrations/payer-hash";
import { runPendingSteps } from "../../src/migrations/run-steps";
import { payerIdentifiers } from "../../src/migrations/steps/2026-11-23-02-payer-identifiers";
import { payerHashes } from "../../src/migrations/steps/2026-11-24-04-payer-hashes";
import { schemaBeforePayerIdentifiers } from "./payer-before-schema";

const STEPS = [payerIdentifiers, payerHashes];
const WRITE = /^\s*(alter|update|insert|create|drop)\b/i;
const OLD_SECRET = "payer-hash-old-instance-secret-0123456789abcdef";
const NEW_SECRET = "payer-hash-new-instance-secret-fedcba9876543210";
const PHONE = "+254708374149";
const FOUR_BYTE_PHONE = "+2547😀1";
const ADDRESS = "0x52908400098527886E0F7030069857D2E4169EE7";
const BULK_ROWS = 2_001;
const NIL_UUID = "00000000-0000-0000-0000-000000000000";

describe.skipIf(integrationUnavailableReason() !== null).each(MIGRATED_ENGINES)(
	"the payer hash step and rehash on %s",
	(engine) => {
		let db: MigratedDatabase;
		const dialect = engine === "postgres:16" ? "postgres" : "mysql";
		const ids = {
			customer: randomUUID(),
			live: randomUUID(),
			deleted: randomUUID(),
			fourByte: randomUUID(),
			address: randomUUID(),
		};

		const run = (query: QueryFn, instanceSecret?: string) =>
			runPendingSteps(
				{
					query,
					dialect,
					steps: STEPS,
					schemaTables: new Set(STEPS.flatMap((step) => step.tables)),
					rerun: "npx @senly/cli migrate",
					instanceSecret,
				},
				"before_diff",
			);

		const unmatched = async (instanceSecret: string) =>
			(
				await db.query(
					"select id, payer_type, payer_identifier, payer_hash from payment_methods",
				)
			).rows.filter(
				(row) =>
					row.payer_hash !==
					payerHash(instanceSecret, {
						type: String(row.payer_type),
						value: String(row.payer_identifier),
					}),
			);

		const methodsHashed = async (
			instanceSecret: string,
			payer: { type: string; value: string },
		) =>
			(
				await db.select("payment_methods", {
					payer_hash: payerHash(instanceSecret, payer),
				})
			)
				.map((row) => String(row.id))
				.toSorted();

		beforeAll(async () => {
			db = await startMigratedDatabase(engine, schemaBeforePayerIdentifiers);
			await db.insert("customers", {
				id: ids.customer,
				first_name: "Amina",
				email: `${ids.customer}@example.com`,
			});
			await db.insert("payment_methods", {
				id: ids.live,
				customer_id: ids.customer,
				payment_provider: "DARAJA",
				phone_number: PHONE,
				is_default: true,
			});
			await db.insert("payment_methods", {
				id: ids.deleted,
				customer_id: ids.customer,
				payment_provider: "DARAJA",
				phone_number: PHONE,
				deleted: true,
				deleted_at: new Date("2026-11-20T09:00:00.000Z"),
			});
			await db.insert("payment_methods", {
				id: ids.fourByte,
				customer_id: ids.customer,
				payment_provider: "DARAJA",
				phone_number: FOUR_BYTE_PHONE,
			});
			const bulk = Array.from(
				{ length: BULK_ROWS },
				(_, index) =>
					`('${randomUUID()}', '${ids.customer}', 'DARAJA', '+2547${String(index).padStart(8, "0")}')`,
			);
			await db.query(
				`insert into payment_methods (id, customer_id, payment_provider, phone_number) values ${bulk.join(", ")}`,
			);
		}, 300_000);

		afterAll(async () => {
			await db?.teardown();
		}, 60_000);

		it("refuses to fill the hashes without the instance secret", async () => {
			await expect(run(db.query)).rejects.toMatchObject({
				reason: "missing_secret",
			});
			expect(await payerIdentifiers.isApplied(db.query, dialect)).toBe(true);
			expect(await payerHashes.isApplied(db.query, dialect)).toBe(false);
		}, 120_000);

		it("hashes every method saved before the payer columns after a kill following every statement, sending only ids and digests", async () => {
			let kills = 0;
			let failure = "";
			const sent: unknown[] = [];
			const killing: QueryFn = async (sql, params) => {
				sent.push(...(params ?? []));
				const result = await db.query(sql, params).catch((error: Error) => {
					failure = `${String(error)} while running ${sql}`;
					throw error;
				});
				if (WRITE.test(sql) && !sql.includes("senly_migrations")) {
					throw new Error("killed after the statement");
				}
				return result;
			};
			for (;;) {
				try {
					await run(killing, OLD_SECRET);
					break;
				} catch {
					kills += 1;
					expect(kills, failure).toBeLessThan(10);
				}
			}
			expect(kills).toBe(3);
			expect(await payerHashes.isApplied(db.query, dialect)).toBe(true);
			expect(await unmatched(OLD_SECRET)).toEqual([]);
			expect(await run(db.query, OLD_SECRET)).toEqual([]);
			const stored = (
				await db.query("select id, payer_hash from payment_methods")
			).rows.flatMap((row) => [String(row.id), String(row.payer_hash)]);
			const allowed = new Set([NIL_UUID, ...stored]);
			expect(sent.filter((param) => !allowed.has(String(param)))).toEqual([]);
		}, 300_000);

		it("finds every method by its new hash after the secret changes and rehash runs", async () => {
			await db.insert("payment_methods", {
				id: ids.address,
				customer_id: ids.customer,
				payment_provider: "DARAJA",
				payer_type: "address",
				payer_identifier: ADDRESS,
			});
			const killing: QueryFn = async (sql, params) => {
				const result = await db.query(sql, params);
				if (/^\s*update\b/i.test(sql)) throw new Error("killed after update");
				return result;
			};
			await expect(
				rehashPayers({ query: killing, dialect }, NEW_SECRET),
			).rejects.toThrow("killed after update");

			const total = BULK_ROWS + 4;
			const rehashed = await rehashPayers(
				{ query: db.query, dialect },
				NEW_SECRET,
			);
			expect(rehashed).toBeGreaterThan(0);
			expect(rehashed).toBeLessThan(total);

			expect(await unmatched(NEW_SECRET)).toEqual([]);
			expect(
				await methodsHashed(NEW_SECRET, { type: "phone", value: PHONE }),
			).toEqual([ids.live, ids.deleted].toSorted());
			expect(
				await methodsHashed(NEW_SECRET, {
					type: "phone",
					value: FOUR_BYTE_PHONE,
				}),
			).toEqual([ids.fourByte]);
			expect(
				await methodsHashed(NEW_SECRET, { type: "address", value: ADDRESS }),
			).toEqual([ids.address]);
			expect(
				await methodsHashed(OLD_SECRET, { type: "phone", value: PHONE }),
			).toEqual([]);
			expect(await rehashPayers({ query: db.query, dialect }, NEW_SECRET)).toBe(
				0,
			);
		}, 300_000);
	},
);
