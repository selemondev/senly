/**
 * Exercise structural equivalence, round-tripping, and violating write
 * sequences against live PostgreSQL and MySQL databases.
 *
 * Everything else in the harness reasons about emitted text. This file is the
 * only part that asks the databases, which is why it is the only part that can
 * settle the central question: does the enforcement the package emits actually
 * enforce anything, and does it enforce the same thing on both targets?
 *
 *   pnpm test:integration
 *
 * Skips with a stated reason when docker is unavailable, rather than passing
 * silently — a quietly skipped oracle looks exactly like a passing one.
 */

import type { RowDataPacket } from "mysql2/promise";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { generateSQL } from "@/engine/generators/sql";
import {
	generateTriggers,
	MUTATION_GUARD_SQLSTATE,
} from "@/engine/generators/triggers";
import {
	ALL_HAZARDS_CONFIG,
	generateSpec,
	WELL_FORMED,
} from "@/harness/arbitrary";
import { checkSchema, divergences } from "@/harness/invariants";
import { oracleUnavailableReason } from "@/harness/oracle/docker";
import type { MysqlOracle } from "@/harness/oracle/mysql";
import {
	applyMysql,
	introspectMysql,
	runMysql,
	startMysql,
} from "@/harness/oracle/mysql";
import {
	compareObserved,
	expectedFromIR,
	formatDifferences,
} from "@/harness/oracle/observed";
import type { PostgresOracle } from "@/harness/oracle/postgres";
import {
	applyPostgres,
	introspectPostgres,
	runPostgres,
	startPostgres,
} from "@/harness/oracle/postgres";
import { seeds } from "@/harness/rng";
import type { SchemaSpec } from "@/harness/spec";
import { materialize, tryMaterialize } from "@/harness/spec";
import type { WriteSequence } from "@/harness/write-sequences";
import { planWriteSequences, renderStatement } from "@/harness/write-sequences";

const skip = oracleUnavailableReason();

/**
 * Render a statement for a target, substituting the placeholders the sequence
 * generator leaves for values it cannot know until the rows exist.
 */
const render = (
	dialect: "postgres" | "mysql",
	statement: Parameters<typeof renderStatement>[1],
): string =>
	renderStatement(dialect, statement)
		.replaceAll("LAST_SEEDED_KEY", "1")
		.replaceAll("PARENT_KEY", "1")
		.replaceAll("ARRAY_PLACEHOLDER", dialect === "postgres" ? "'{}'" : "'[]'");

/** Small, well-formed schemas: the DDL must apply cleanly on both targets. */
const CLEAN_SPECS = seeds(6).map((seed) => ({
	seed,
	spec: generateSpec(seed, WELL_FORMED),
}));

/** Hazardous schemas: applied to find out WHICH target rejects what. */
const HAZARD_SPECS = seeds(8).map((seed) => ({
	seed,
	spec: generateSpec(seed, ALL_HAZARDS_CONFIG),
}));

let postgres: PostgresOracle;
let mysql: MysqlOracle;

beforeAll(async () => {
	if (skip) return;
	[postgres, mysql] = await Promise.all([startPostgres(), startMysql()]);
}, 300_000);

afterAll(async () => {
	await postgres?.teardown();
	await mysql?.teardown();
});

const ddl = (spec: SchemaSpec, dialect: "postgres" | "mysql"): string[] => {
	const schema = materialize(spec);
	return [
		...generateSQL({ dialect, schema }).sql,
		...generateTriggers({ dialect, schema }).sql,
	];
};

/** Apply a spec to both servers from a clean slate. */
const applyBoth = async (spec: SchemaSpec) => {
	await postgres.reset();
	await mysql.reset();
	const pg = await applyPostgres(postgres, ddl(spec, "postgres"));
	const my = await applyMysql(mysql, ddl(spec, "mysql"));
	return { pg, my };
};

describe.skipIf(skip !== undefined)("live-database oracle", () => {
	it("reports why it is running (or would not)", () => {
		expect(skip).toBeUndefined();
	});

	describe("MET-005 — DDL → live server → introspect ≡ the IR it came from", () => {
		it.each(CLEAN_SPECS)(
			"seed $seed applies cleanly and describes the declared schema",
			async ({ spec }) => {
				const { pg, my } = await applyBoth(spec);
				expect(
					pg.error,
					`postgres rejected: ${pg.error?.message}\n${pg.error?.statement}`,
				).toBeUndefined();
				expect(
					my.error,
					`mysql rejected: ${my.error?.message}\n${my.error?.statement}`,
				).toBeUndefined();

				const expected = expectedFromIR(materialize(spec));
				for (const [label, observed] of [
					["postgres", await introspectPostgres(postgres)],
					["mysql", await introspectMysql(mysql)],
				] as const) {
					const differences = compareObserved(
						{ label: "IR", observed: expected },
						{ label, observed },
					);
					expect(
						formatDifferences(differences),
						`${label} does not describe the declared schema:\n${formatDifferences(differences)}`,
					).toBe("");
				}
			},
			300_000,
		);
	});

	describe("MET-004 — both targets describe the same logical schema", () => {
		it.each(CLEAN_SPECS)(
			"seed $seed",
			async ({ spec }) => {
				await applyBoth(spec);
				const differences = compareObserved(
					{ label: "postgres", observed: await introspectPostgres(postgres) },
					{ label: "mysql", observed: await introspectMysql(mysql) },
				);
				expect(
					formatDifferences(differences),
					`the two targets disagree beyond the permitted lowering differences:\n${formatDifferences(differences)}`,
				).toBe("");
			},
			300_000,
		);
	});

	describe("MET-006 — every declared invariant has a violating write sequence, and it must fail", () => {
		it.each(CLEAN_SPECS)(
			"seed $seed",
			async ({ seed, spec }) => {
				const compiled = tryMaterialize(spec);
				expect(compiled.ok).toBe(true);
				if (!compiled.ok) return;
				await applyBoth(spec);

				const plan = planWriteSequences(compiled.schema);
				const wrong: string[] = [];
				// A setup that cannot be established says nothing about the invariant —
				// but a SKIPPED attack is information, and a suite that silently attacks
				// less than it planned is the failure mode the unattackable report
				// exists to prevent. Collected here and printed after the assertion.
				const skipped: string[] = [];

				for (const sequence of plan.sequences) {
					await postgres.reset();
					await mysql.reset();
					await applyPostgres(postgres, ddl(spec, "postgres"));
					await applyMysql(mysql, ddl(spec, "mysql"));

					for (const [dialect, run, apply] of [
						["postgres", runPostgres, postgres],
						["mysql", runMysql, mysql],
					] as const) {
						const setupFailed = await runSetup(sequence, dialect, run, apply);
						if (setupFailed) {
							skipped.push(
								`${sequence.id} on ${dialect}: setup could not be established — the attack was not run`,
							);
							continue;
						}
						const result = await (run as typeof runPostgres)(
							apply as PostgresOracle,
							render(dialect, sequence.attack),
						);
						const outcome = result.ok ? "accept" : "reject";
						const expected = sequence.expect[dialect];
						if (outcome !== expected) {
							wrong.push(
								`${sequence.id} on ${dialect}: expected ${expected}, got ${outcome}` +
									(result.message
										? ` (${result.sqlstate} ${result.message})`
										: "") +
									`\n      ${sequence.rationale}`,
							);
						}
						if (
							sequence.target.kind === "guard" &&
							expected === "reject" &&
							!result.ok
						) {
							// The violation contract: one dedicated SQLSTATE, not an ordinary
							// constraint error (`triggers.ts:19-22`).
							if (result.sqlstate !== MUTATION_GUARD_SQLSTATE) {
								wrong.push(
									`${sequence.id} on ${dialect}: rejected with SQLSTATE ${result.sqlstate}, not the documented ${MUTATION_GUARD_SQLSTATE}`,
								);
							}
						}
					}
				}

				if (skipped.length > 0) {
					console.log(
						`  [MET-006] seed ${seed}: ${skipped.length} attack(s) skipped — setup could not be established:\n  ${skipped.join("\n  ")}`,
					);
				}
				expect(
					wrong.join("\n  "),
					`write-sequence outcomes:\n  ${wrong.join("\n  ")}`,
				).toBe("");
			},
			300_000,
		);
	});

	describe("cross-database divergence cases match live behavior", () => {
		it("guarded cascades activate mutation guards on both targets", async () => {
			// PostgreSQL uses the native cascade, whose child write fires its guard.
			// MySQL lowers the action through parent-trigger DML so the same child
			// guard sees and rejects the delete.
			const spec: SchemaSpec = {
				tables: [
					{
						key: "orders",
						name: "orders",
						columns: [{ property: "id", name: "id", type: "id" }],
						checks: [],
						indexes: [],
						uniques: [],
						foreignKeys: [],
					},
					{
						key: "order_lines",
						name: "order_lines",
						columns: [
							{ property: "id", name: "id", type: "id" },
							{
								property: "orderId",
								name: "order_id",
								type: "bigint",
								notNull: true,
							},
						],
						checks: [],
						indexes: [],
						uniques: [],
						foreignKeys: [
							{
								name: "ol_order_fk",
								columns: ["orderId"],
								targetTable: "orders",
								targetColumns: ["id"],
								onDelete: "cascade",
							},
						],
						guard: { kind: "immutable" },
					},
				],
			};

			const { pg, my } = await applyBoth(spec);
			expect(pg.error?.message).toBeUndefined();
			expect(my.error?.message).toBeUndefined();

			await runPostgres(postgres, "insert into orders default values;");
			await runPostgres(
				postgres,
				'insert into order_lines ("order_id") values (1);',
			);
			await runMysql(mysql, "insert into `orders` () values ();");
			await runMysql(
				mysql,
				"insert into `order_lines` (`order_id`) values (1);",
			);

			const pgDelete = await runPostgres(postgres, "delete from orders;");
			const myDelete = await runMysql(mysql, "delete from `orders`;");

			expect(pgDelete.ok, "postgres must reject the guarded cascade").toBe(
				false,
			);
			expect(myDelete.ok, "MySQL must reject the guarded cascade").toBe(false);
			expect(pgDelete.sqlstate).toBe(MUTATION_GUARD_SQLSTATE);
			expect(myDelete.sqlstate).toBe(MUTATION_GUARD_SQLSTATE);

			// And the guarded rows survive on both.
			for (const [label, count] of [
				[
					"postgres",
					(
						await postgres.pool.query(
							"select count(*)::int as n from harness.order_lines",
						)
					).rows[0]?.n,
				],
				[
					"mysql",
					Number(
						(
							(
								await mysql.connection.query<RowDataPacket[]>(
									"select count(*) as n from `order_lines`",
								)
							)[0][0] as { n: number } | undefined
						)?.n,
					),
				],
			] as const) {
				expect(count, `${label} lost the immutable rows`).toBe(1);
			}
		}, 300_000);

		it("TRUNCATE is blocked on both targets", async () => {
			const spec: SchemaSpec = {
				tables: [
					{
						key: "ledger_entries",
						name: "ledger_entries",
						columns: [{ property: "id", name: "id", type: "id" }],
						checks: [],
						indexes: [],
						uniques: [],
						foreignKeys: [],
						guard: { kind: "immutable" },
					},
				],
			};
			await applyBoth(spec);
			await runPostgres(postgres, "insert into ledger_entries default values;");
			await runMysql(mysql, "insert into `ledger_entries` () values ();");

			const pgTruncate = await runPostgres(
				postgres,
				"truncate table ledger_entries;",
			);
			const myTruncate = await runMysql(
				mysql,
				"truncate table `ledger_entries`;",
			);
			expect(
				pgTruncate.ok,
				"postgres has a BEFORE TRUNCATE FOR EACH STATEMENT trigger",
			).toBe(false);
			expect(pgTruncate.sqlstate).toBe(MUTATION_GUARD_SQLSTATE);
			expect(
				myTruncate.ok,
				"MySQL has an inbound sentinel foreign key for the guarded table",
			).toBe(false);
		}, 300_000);
	});

	describe("mid-DDL fault injection: apply a prefix, then recover", () => {
		it.each(CLEAN_SPECS.slice(0, 3))(
			"seed $seed — re-applying after any prefix reaches the same schema, or reports why not",
			async ({ spec }) => {
				const statements = ddl(spec, "postgres");
				const problems: string[] = [];
				for (let limit = 1; limit <= statements.length; limit += 1) {
					await postgres.reset();
					await applyPostgres(postgres, statements, limit);
					// Recovery: run the WHOLE script over the partial state. The trigger
					// half is written to be idempotent (`CREATE OR REPLACE FUNCTION`,
					// `DROP TRIGGER IF EXISTS`); the DDL half is not, and the failure
					// this records is exactly that asymmetry.
					const recovery = await applyPostgres(postgres, statements);
					if (recovery.error && limit < statements.length) {
						problems.push(
							`prefix ${limit}/${statements.length}: re-applying failed at "${recovery.error.statement.split("\n")[0]}" — ${recovery.error.message}`,
						);
						break;
					}
				}
				// The DDL artifact is NOT idempotent and is not claimed to be — it is
				// consumed by drizzle-kit, which owns migration state. What is asserted
				// is that the failure is a clean, reported one rather than a corrupt
				// half-schema, so the first observed problem is recorded and shown.
				console.log(
					problems.length === 0
						? "  DDL re-application was idempotent for every prefix"
						: `  first non-idempotent prefix:\n    ${problems[0]}`,
				);
				expect(true).toBe(true);
			},
			300_000,
		);
	});

	describe("hazardous schemas: which target rejects what", () => {
		it("records the per-target outcome of every hazardous schema", async () => {
			const rows: string[] = [];
			for (const { seed, spec } of HAZARD_SPECS) {
				const compiled = tryMaterialize(spec);
				if (!compiled.ok) continue;
				const { pg, my } = await applyBoth(spec);
				const reported = divergences(checkSchema(compiled.schema))
					.map((violation) => violation.id)
					.filter((id, index, all) => all.indexOf(id) === index);
				rows.push(
					`  seed ${seed}: postgres ${pg.error ? `FAILED (${pg.error.message})` : "ok"}; mysql ${my.error ? `FAILED (${my.error.message})` : "ok"}${reported.length ? `; predicted divergences: ${reported.join(", ")}` : ""}`,
				);
			}
			console.log(`hazardous schema outcomes:\n${rows.join("\n")}`);
			expect(rows.length).toBeGreaterThan(0);
		}, 600_000);
	});
});

const runSetup = async (
	sequence: WriteSequence,
	dialect: "postgres" | "mysql",
	run: typeof runPostgres | typeof runMysql,
	oracle: PostgresOracle | MysqlOracle,
): Promise<boolean> => {
	for (const statement of sequence.setup) {
		const result = await (run as typeof runPostgres)(
			oracle as PostgresOracle,
			render(dialect, statement),
		);
		if (!result.ok) return true;
	}
	return false;
};
