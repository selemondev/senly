import { randomUUID } from "node:crypto";

import { column, defineTable } from "@senly/schema";
import type { QueryFn, TableIR } from "@senly/schema/engine";
import { buildSchema, diffSchema, introspect } from "@senly/schema/engine";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { SENLY_TABLES_VERSION } from "@/core/db/schema";
import { resolveSenlyTablesAtVersion } from "@/core/schema-registry";
import { openSecret, sealSecret } from "@/core/security/secret-box";
import { signingSecrets } from "@/core/security/webhook-signing";
import type { MigratedDatabase } from "@/test-support/migrated-database";
import {
	MIGRATED_ENGINES,
	startMigratedDatabase,
} from "@/test-support/migrated-database";
import { integrationUnavailableReason } from "@/test-support/mysql-harness";

import { runPendingSteps } from "../../src/migrations/run-steps";
import { endpointSecrets } from "../../src/migrations/steps/2026-11-28-15-endpoint-secrets";

const ROOT = "5f0c2a9e7b1d4c3a8e6f9b2d1c0a7e4f3b5d8c6a9e2f1b0d4c7a3e6f9b8d2c1a";
const OWN_SECRET = "whsec_c2VjcmV0c2VjcmV0c2VjcmV0c2VjcmV0";
const BULK_ROWS = 1_001;
const WRITE = /^\s*(alter|update|insert|create|drop)\b/i;

const nullableSecret = defineTable("before", {
	secretSealed: column.text("secret_sealed"),
}).columns.secretSealed;

const current = resolveSenlyTablesAtVersion(SENLY_TABLES_VERSION).tables;
const endpointsNow = current.webHookEndpointSchema;
if (endpointsNow === undefined || !("$ir" in endpointsNow)) {
	throw new Error("No webhook endpoint table builder");
}
const endpointsIr: TableIR = endpointsNow.$ir();

const schemaBeforeEndpointSecrets = buildSchema({
	schemaVersion: SENLY_TABLES_VERSION,
	tables: {
		...current,
		webHookEndpointSchema: {
			...endpointsIr,
			columns: Object.fromEntries(
				Object.entries(endpointsIr.columns).map(([key, value]) => [
					key,
					value.name === "secret_sealed" ? nullableSecret : value,
				]),
			),
		},
	},
	plugins: [],
});

describe.skipIf(integrationUnavailableReason() !== null).each(MIGRATED_ENGINES)(
	"the endpoint secret step on %s",
	(engine) => {
		let db: MigratedDatabase;
		const dialect = engine === "postgres:16" ? "postgres" : "mysql";
		const ids = {
			shared: randomUUID(),
			withPrevious: randomUUID(),
			deleted: randomUUID(),
			own: randomUUID(),
			rootWindow: randomUUID(),
		};
		const ownSealed = sealSecret(OWN_SECRET, ROOT);
		const rotatedFromShared = sealSecret(
			"whsec_cm90YXRlZGZyb21zaGFyZWRyb3RhdGVkZnJvbQ==",
			ROOT,
		);

		const run = (query: QueryFn, instanceSecret?: string) =>
			runPendingSteps(
				{
					query,
					dialect,
					steps: [endpointSecrets],
					schemaTables: new Set(endpointSecrets.tables),
					rerun: "npx @senly/cli migrate",
					instanceSecret,
				},
				"before_diff",
			);

		const endpoint = (
			id: string,
			fields: {
				secret_sealed?: string;
				previous_secret_sealed?: string;
				previous_secret_expires_at?: Date;
				deleted?: boolean;
				deleted_at?: Date;
			} = {},
		) =>
			db.insert("webhook_endpoints", {
				id,
				url: `https://hooks.example.com/${id}`,
				enabled_events: JSON.stringify(["invoice.paid"]),
				api_version: "2026-11-26",
				...fields,
			});

		const unsealed = async () =>
			Number(
				(
					await db.query(
						"select count(*) as total from webhook_endpoints where secret_sealed is null",
					)
				).rows[0]?.total ?? 0,
			);

		beforeAll(async () => {
			db = await startMigratedDatabase(engine, schemaBeforeEndpointSecrets);
			await endpoint(ids.shared);
			await endpoint(ids.withPrevious, {
				previous_secret_sealed: ownSealed,
				previous_secret_expires_at: new Date(Date.now() + 3_600_000),
			});
			await endpoint(ids.deleted, {
				deleted: true,
				deleted_at: new Date("2026-11-20T09:00:00.000Z"),
			});
			await endpoint(ids.own, { secret_sealed: ownSealed });
			await endpoint(ids.rootWindow, {
				secret_sealed: rotatedFromShared,
				previous_secret_expires_at: new Date(Date.now() + 3_600_000),
			});
			const bulk = Array.from({ length: BULK_ROWS }, () => {
				const id = randomUUID();
				return `('${id}', 'https://hooks.example.com/bulk/${id}', '["invoice.paid"]', '2026-11-26')`;
			});
			await db.query(
				`insert into webhook_endpoints (id, url, enabled_events, api_version) values ${bulk.join(", ")}`,
			);
		}, 300_000);

		afterAll(async () => {
			await db?.teardown();
		}, 60_000);

		it("refuses without SENLY_SECRET and changes nothing", async () => {
			await expect(run(db.query)).rejects.toMatchObject({
				reason: "missing_secret",
			});
			expect(await endpointSecrets.isApplied(db.query, dialect)).toBe(false);
			expect(await unsealed()).toBe(BULK_ROWS + 3);
		}, 120_000);

		it("seals a fresh own secret on every endpoint after a kill following every write, never storing or sending the root", async () => {
			let kills = 0;
			const sent: unknown[] = [];
			const killing: QueryFn = async (sql, params) => {
				sent.push(...(params ?? []));
				const result = await db.query(sql, params);
				if (WRITE.test(sql) && !sql.includes("senly_migrations")) {
					throw new Error("killed after the statement");
				}
				return result;
			};
			for (;;) {
				try {
					await run(killing, ROOT);
					break;
				} catch {
					kills += 1;
					expect(kills).toBeLessThan(10);
				}
			}

			expect(kills).toBeGreaterThan(1);
			expect(await endpointSecrets.isApplied(db.query, dialect)).toBe(true);
			expect(await unsealed()).toBe(0);
			expect(
				sent.filter(
					(param) => param === ROOT || String(param).startsWith("whsec_"),
				),
			).toEqual([]);

			const rows = (
				await db.query(
					"select id, secret_sealed, previous_secret_sealed, previous_secret_expires_at from webhook_endpoints",
				)
			).rows;
			const opened = new Set<string>();
			for (const row of rows) {
				const sealed = String(row.secret_sealed);
				expect(sealed).not.toContain(ROOT);
				const secret = openSecret(sealed, ROOT);
				expect(secret).toMatch(/^whsec_/);
				expect(secret).not.toBe(ROOT);
				opened.add(secret);
				expect(
					signingSecrets(
						{
							secret_sealed: sealed,
							previous_secret_sealed:
								row.previous_secret_sealed === null
									? null
									: String(row.previous_secret_sealed),
							previous_secret_expires_at:
								row.previous_secret_expires_at === null
									? null
									: new Date(String(row.previous_secret_expires_at)),
						},
						ROOT,
						new Date(),
					).secrets,
				).toEqual([secret]);
			}
			expect(opened.size).toBe(rows.length);

			const [own] = await db.select("webhook_endpoints", { id: ids.own });
			expect(own?.secret_sealed).toBe(ownSealed);
			const [withPrevious] = await db.select("webhook_endpoints", {
				id: ids.withPrevious,
			});
			expect(withPrevious).toMatchObject({
				previous_secret_sealed: null,
				previous_secret_expires_at: null,
			});
			const [rootWindow] = await db.select("webhook_endpoints", {
				id: ids.rootWindow,
			});
			expect(rootWindow).toMatchObject({
				secret_sealed: rotatedFromShared,
				previous_secret_sealed: null,
				previous_secret_expires_at: null,
			});
			expect(await run(db.query, ROOT)).toEqual([]);
		}, 300_000);

		it("makes secret_sealed NOT NULL itself, so the next migrate plans nothing and asks nothing", async () => {
			const plan = diffSchema({
				schema: buildSchema({
					schemaVersion: SENLY_TABLES_VERSION,
					tables: current,
					plugins: [],
				}),
				live: await introspect({ dialect, query: db.query }),
				dialect,
				acceptDataLoss: false,
			});
			expect(plan.refusals).toEqual([]);
			expect(plan.statements).toEqual([]);

			const schema = dialect === "postgres" ? "current_schema()" : "database()";
			const { rows } = await db.query(
				`select is_nullable from information_schema.columns where table_schema = ${schema} and table_name = 'webhook_endpoints' and column_name = 'secret_sealed'`,
			);
			expect(
				rows.map((row) => String(row.is_nullable ?? row.IS_NULLABLE)),
			).toEqual(["NO"]);
		}, 120_000);
	},
);
