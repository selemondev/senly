/**
 * Prove observable schema guarantees against live PostgreSQL and MySQL
 * databases. Mechanism-level tests can pass while a database still accepts a
 * write that the schema contract rejects.
 *
 * Each case runs a legal write and a violating write. The legal write prevents
 * an over-constrained schema from appearing correct because it rejects
 * everything.
 *
 * This suite covers checks, uniqueness, referential integrity, compound primary
 * keys, enum domains, and mutation guards. Structural equivalence and
 * deterministic output are covered by the oracle and relation suites.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { generateSQL } from "@/engine/generators/sql";
import {
	generateTriggers,
	MUTATION_GUARD_SQLSTATE,
} from "@/engine/generators/triggers";
import { oracleUnavailableReason } from "@/harness/oracle/docker";
import type { MysqlOracle } from "@/harness/oracle/mysql";
import { applyMysql, runMysql, startMysql } from "@/harness/oracle/mysql";
import type { PostgresOracle } from "@/harness/oracle/postgres";
import {
	applyPostgres,
	runPostgres,
	startPostgres,
} from "@/harness/oracle/postgres";
import type { SchemaSpec } from "@/harness/spec";
import { materialize } from "@/harness/spec";

const skip = oracleUnavailableReason();

/**
 * One schema carrying every guarantee under test, built through the real
 * builder API by `materialize`. Guarded foreign-key actions are covered
 * separately because MySQL lowers them through parent-trigger DML.
 */
const SCHEMA: SchemaSpec = {
	tables: [
		{
			key: "accounts",
			name: "accounts",
			columns: [
				{ property: "id", name: "id", type: "id" },
				{
					property: "email",
					name: "email",
					type: "string",
					length: 200,
					notNull: true,
				},
				{ property: "balance", name: "balance", type: "bigint", notNull: true },
				{
					property: "slug",
					name: "slug",
					type: "string",
					length: 64,
					notNull: true,
				},
				{
					property: "archived",
					name: "archived",
					type: "boolean",
					notNull: true,
				},
				{
					property: "tier",
					name: "tier",
					type: "enum",
					enumValues: ["FREE", "PRO"],
					notNull: true,
				},
			],
			checks: [
				{ name: "balance_positive", kind: "positive", column: "balance" },
			],
			indexes: [],
			uniques: [
				{ name: "accounts_email_key", columns: ["email"] },
				// Partial: MySQL gets a generated predicate column for this, so the case
				// exercises the emulation rather than the native form on both targets.
				{
					name: "accounts_live_slug_key",
					columns: ["slug"],
					where: { kind: "eq", column: "archived", value: false },
				},
			],
			foreignKeys: [],
		},
		{
			key: "orders",
			name: "orders",
			columns: [
				{ property: "id", name: "id", type: "id" },
				{
					property: "label",
					name: "label",
					type: "string",
					length: 64,
					notNull: true,
				},
			],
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
					name: "order_lines_order_fk",
					columns: ["orderId"],
					targetTable: "orders",
					targetColumns: ["id"],
					onDelete: "restrict",
					onUpdate: "restrict",
				},
			],
		},
		{
			key: "memberships",
			name: "memberships",
			columns: [
				{
					property: "userId",
					name: "user_id",
					type: "bigint",
					notNull: true,
					primaryKey: true,
				},
				{
					property: "groupId",
					name: "group_id",
					type: "bigint",
					notNull: true,
					primaryKey: true,
				},
				{
					property: "role",
					name: "role",
					type: "string",
					length: 32,
					notNull: true,
				},
			],
			checks: [],
			indexes: [],
			uniques: [],
			foreignKeys: [],
		},
		{
			key: "ledger_entries",
			name: "ledger_entries",
			columns: [
				{ property: "id", name: "id", type: "id" },
				{ property: "amount", name: "amount", type: "bigint", notNull: true },
			],
			checks: [],
			indexes: [],
			uniques: [],
			foreignKeys: [],
			guard: { kind: "immutable" },
		},
		{
			key: "payouts",
			name: "payouts",
			columns: [
				{ property: "id", name: "id", type: "id" },
				{
					property: "status",
					name: "status",
					type: "enum",
					enumValues: ["PENDING", "PAID", "FAILED"],
					notNull: true,
				},
				{
					property: "note",
					name: "note",
					type: "string",
					length: 64,
					notNull: true,
				},
			],
			checks: [],
			indexes: [],
			uniques: [],
			foreignKeys: [],
			guard: {
				kind: "freezeWhen",
				column: "status",
				values: ["PAID", "FAILED"],
			},
		},
	],
};

type Target = "postgres" | "mysql";

interface GuaranteeCase {
	/** Observable rule that this case proves. */
	guarantee: string;
	/** Rows the case needs, run before the attack. Each must succeed. */
	setup: string[];
	/** The write that violates the guarantee. Both targets must refuse it. */
	attack: string;
	/**
	 * How the refusal is expected to arrive.
	 *
	 *  - `"constraint"` — SQLSTATE class 23, plus MySQL's CHECK violation, which
	 *    it reports as `3819`/HY000 rather than in class 23.
	 *  - `"domain"` — the value is outside the column's TYPE, so the rejection
	 *    comes from the type system rather than a constraint: PostgreSQL raises
	 *    `22P02` (invalid_text_representation) for an unknown enum label, MySQL
	 *    truncates-or-errors on an out-of-list ENUM under strict mode. Kept
	 *    separate from `"constraint"` deliberately — accepting class 22 for a
	 *    CHECK case would let a type coercion error pass as a proof that the
	 *    CHECK fired.
	 *  - `"guard"` — the package's own `ST001`.
	 */
	refusal: "constraint" | "domain" | "guard";
	/**
	 * The nearest LEGAL write. Must succeed — without it the case cannot tell a
	 * guarantee from a schema that rejects everything.
	 */
	legal: string;
	/** Targets to skip, with the reason. Empty for every case here. */
	skipOn?: Partial<Record<Target, string>>;
}

const CASES: readonly GuaranteeCase[] = [
	{
		guarantee: "CHECK constraints (same-row predicates)",
		setup: [],
		attack:
			"insert into accounts (email, balance, slug, archived, tier) values ('check@x.test', 0, 'chk', false, 'FREE')",
		refusal: "constraint",
		legal:
			"insert into accounts (email, balance, slug, archived, tier) values ('check-ok@x.test', 1, 'chk-ok', false, 'FREE')",
	},
	{
		guarantee: "Uniqueness (full)",
		setup: [
			"insert into accounts (email, balance, slug, archived, tier) values ('dup@x.test', 5, 'uq1', false, 'FREE')",
		],
		attack:
			"insert into accounts (email, balance, slug, archived, tier) values ('dup@x.test', 5, 'uq2', false, 'FREE')",
		refusal: "constraint",
		legal:
			"insert into accounts (email, balance, slug, archived, tier) values ('dup2@x.test', 5, 'uq3', false, 'FREE')",
	},
	{
		guarantee: "Uniqueness (partial)",
		setup: [
			"insert into accounts (email, balance, slug, archived, tier) values ('p1@x.test', 5, 'shared', false, 'FREE')",
		],
		attack:
			"insert into accounts (email, balance, slug, archived, tier) values ('p2@x.test', 5, 'shared', false, 'FREE')",
		refusal: "constraint",
		// The SAME slug outside the predicate must be accepted — that is what makes
		// it a PARTIAL unique rather than a full one, and the half a test asserting
		// only the rejection cannot distinguish.
		legal:
			"insert into accounts (email, balance, slug, archived, tier) values ('p3@x.test', 5, 'shared', true, 'PRO')",
	},
	{
		guarantee: "Enum domain restriction (EXP-013 — enforced on BOTH targets)",
		setup: [],
		attack:
			"insert into accounts (email, balance, slug, archived, tier) values ('enum@x.test', 5, 'enum1', false, 'ENTERPRISE')",
		refusal: "domain",
		legal:
			"insert into accounts (email, balance, slug, archived, tier) values ('enum-ok@x.test', 5, 'enum2', false, 'PRO')",
	},
	{
		guarantee: "Referential integrity — no orphan child",
		setup: [],
		attack: "insert into order_lines (order_id) values (999999)",
		refusal: "constraint",
		legal:
			"insert into orders (id, label) values (4001, 'legal') /* then */ insert into order_lines (order_id) values (4001)",
	},
	{
		guarantee: "Referential integrity — on delete restrict",
		setup: [
			"insert into orders (id, label) values (4100, 'parent')",
			"insert into order_lines (order_id) values (4100)",
		],
		attack: "delete from orders where id = 4100",
		refusal: "constraint",
		legal:
			"insert into orders (id, label) values (4101, 'childless') /* then */ delete from orders where id = 4101",
	},
	{
		guarantee: "Composite primary key (EXP-009)",
		setup: [
			"insert into memberships (user_id, group_id, role) values (1, 1, 'owner')",
		],
		attack:
			"insert into memberships (user_id, group_id, role) values (1, 1, 'member')",
		refusal: "constraint",
		// Differing in ONE part must be accepted: a composite key that rejects this
		// is really two single-column keys, which is EXP-009's failure shape.
		legal:
			"insert into memberships (user_id, group_id, role) values (1, 2, 'member')",
	},
	{
		guarantee: "immutable() — reject UPDATE",
		setup: ["insert into ledger_entries (id, amount) values (5001, 100)"],
		attack: "update ledger_entries set amount = 1 where id = 5001",
		refusal: "guard",
		legal: "insert into ledger_entries (id, amount) values (5002, 200)",
	},
	{
		guarantee: "immutable() — reject DELETE",
		setup: ["insert into ledger_entries (id, amount) values (5100, 100)"],
		attack: "delete from ledger_entries where id = 5100",
		refusal: "guard",
		legal: "insert into ledger_entries (id, amount) values (5101, 300)",
	},
	{
		guarantee: "freezeWhen() — terminal rows are frozen",
		setup: [
			"insert into payouts (id, status, note) values (6001, 'PAID', 'settled')",
		],
		attack: "update payouts set note = 'tampered' where id = 6001",
		refusal: "guard",
		// A NON-terminal row must still be writable, or `freezeWhen` is just
		// `immutable` and the predicate is doing nothing.
		legal:
			"insert into payouts (id, status, note) values (6002, 'PENDING', 'open') /* then */ update payouts set note = 'edited' where id = 6002",
	},
];

let postgres: PostgresOracle;
let mysql: MysqlOracle;

const run = async (target: Target, statement: string) =>
	target === "postgres"
		? runPostgres(postgres, statement)
		: runMysql(mysql, statement);

/** A `legal` entry may be a short sequence, written with a `/* then *\/` join. */
const runAll = async (target: Target, script: string) => {
	const statements = script.split("/* then */");
	let last = await run(target, statements[0]!);
	for (const statement of statements.slice(1)) {
		if (!last.ok) return last;
		last = await run(target, statement);
	}
	return last;
};

/**
 * Is this the shape of refusal the guarantee promises?
 *
 * Deliberately narrow. "The statement failed" is not proof a guarantee held —
 * a typo fails too. A constraint violation is SQLSTATE class 23 on both targets,
 * except MySQL's CHECK violation which is `3819`/HY000, and a guard is the
 * package's own `ST001`.
 */
const refused = (
	kind: GuaranteeCase["refusal"],
	result: { ok: boolean; sqlstate?: string; message?: string },
): boolean => {
	if (result.ok) return false;
	const state = result.sqlstate ?? "";
	if (kind === "guard") return state === MUTATION_GUARD_SQLSTATE;
	if (kind === "domain") {
		return (
			// PostgreSQL: invalid_text_representation for an unknown enum label.
			state.startsWith("22") ||
			// MySQL strict mode: ER_DATA_TOO_LONG / ER_TRUNCATED_WRONG_VALUE_FOR_FIELD.
			/Data truncated|Incorrect .* value/i.test(result.message ?? "")
		);
	}
	return (
		state.startsWith("23") ||
		// ER_CHECK_CONSTRAINT_VIOLATED: MySQL reports it as 3819/HY000, outside
		// class 23.
		/check constraint/i.test(result.message ?? "")
	);
};

beforeAll(async () => {
	if (skip) return;
	const schema = materialize(SCHEMA);
	const statements = (dialect: Target) => [
		...generateSQL({ dialect, schema }).sql,
		...generateTriggers({ dialect, schema }).sql,
	];

	[postgres, mysql] = await Promise.all([startPostgres(), startMysql()]);

	const appliedPg = await applyPostgres(postgres, statements("postgres"));
	expect(
		appliedPg.error,
		`the guarantee schema must apply to PostgreSQL: ${appliedPg.error?.message}`,
	).toBeUndefined();

	const appliedMysql = await applyMysql(mysql, statements("mysql"));
	expect(
		appliedMysql.error,
		`the guarantee schema must apply to MySQL: ${appliedMysql.error?.message}`,
	).toBeUndefined();
}, 600_000);

afterAll(async () => {
	await Promise.all([postgres?.teardown(), mysql?.teardown()]);
});

describe.skipIf(skip !== undefined)(
	"every declared guarantee is proven against a live server",
	() => {
		it("says which servers proved it", () => {
			// A guarantee suite that skipped silently would be indistinguishable from
			// one that passed, which is the failure this whole file exists to prevent.
			expect(postgres, "PostgreSQL 18 must be running").toBeDefined();
			expect(mysql, "MySQL 9.7 must be running").toBeDefined();
		});

		/**
		 * The enum domain, attacked from a session that has turned strict mode OFF.
		 *
		 * Every other case in this file runs at the server's default `sql_mode`,
		 * which means each is a proof "under strict mode" and none of them said so.
		 * That was a real blind spot: measured on mysql:9.7 (9.7.2), a native ENUM
		 * under `set session sql_mode=''` silently coerces an out-of-list value to
		 * `''` instead of rejecting it. `sql_mode` is a SESSION variable, so this
		 * is not a server misconfiguration an operator can be told to avoid — any
		 * application connection can do it to itself at any time, long after the
		 * migration ran.
		 *
		 * The generated schema now carries a `senly_enum_*` CHECK alongside the
		 * ENUM for exactly this. CHECK is not sql_mode-dependent. This test is the
		 * proof, and it is MySQL-only because PostgreSQL has no equivalent switch.
		 *
		 * If this fails, the CHECK was lost — do not relax it to green. The whole
		 * point is that the domain must hold against a hostile session.
		 */
		it("MySQL: the enum domain holds even under a relaxed sql_mode", async () => {
			const relaxed = await run("mysql", "set session sql_mode=''");
			expect(
				relaxed.ok,
				`could not relax sql_mode: ${relaxed.sqlstate} ${relaxed.message}`,
			).toBe(true);

			try {
				const attack = await run(
					"mysql",
					"insert into accounts (email, balance, slug, archived, tier) values ('enum-relaxed@x.test', 5, 'enumrx', false, 'ENTERPRISE')",
				);
				expect(
					attack.ok,
					[
						"THE ENUM DOMAIN WAS NOT ENFORCED under a relaxed sql_mode.",
						`  the server accepted 'ENTERPRISE', which is not in the column's list.`,
						"  Native ENUM alone cannot hold this — it coerces to '' when strict",
						"  mode is off. The senly_enum_* CHECK is what does, so if this fails",
						"  the CHECK is missing from the generated DDL.",
					].join("\n"),
				).toBe(false);
				// Proven by the CHECK specifically, not by a coercion warning or by
				// some other constraint on the same row. `runMysql` surfaces only
				// `sqlState` and `message` — MySQL's 3819 is an errno, not a SQLSTATE,
				// and is not exposed — so the assertion is on the SQLSTATE plus the
				// constraint NAME in the message. That is stronger than matching 3819
				// would have been: it proves which constraint fired.
				expect(
					attack.sqlstate,
					`refused, but not as a CHECK violation: ${attack.sqlstate} ${attack.message}`,
				).toBe("HY000");
				expect(
					attack.message,
					`refused by something other than the enum CHECK: ${attack.message}`,
				).toContain("senly_enum_accounts_tier");

				const legal = await run(
					"mysql",
					"insert into accounts (email, balance, slug, archived, tier) values ('enum-relaxed-ok@x.test', 5, 'enumrxok', false, 'PRO')",
				);
				expect(
					legal.ok,
					`the legal write was refused under a relaxed sql_mode: ${legal.sqlstate} ${legal.message}`,
				).toBe(true);
			} finally {
				// Restore, so this test cannot leak its session state into the cases
				// that follow and quietly weaken them.
				await run("mysql", "set session sql_mode=default");
			}
		}, 120_000);

		for (const target of ["postgres", "mysql"] as const) {
			describe(target, () => {
				for (const testCase of CASES) {
					const reason = testCase.skipOn?.[target];
					it.skipIf(reason !== undefined)(
						`${testCase.guarantee}: the violating write is REFUSED`,
						async () => {
							for (const statement of testCase.setup) {
								const result = await run(target, statement);
								expect(
									result.ok,
									`setup failed on ${target}: ${statement}\n  ${result.sqlstate} ${result.message}`,
								).toBe(true);
							}

							const attack = await run(target, testCase.attack);
							expect(
								refused(testCase.refusal, attack),
								[
									`GUARANTEE NOT ENFORCED on ${target}.`,
									`  declared guarantee: ${testCase.guarantee}`,
									`  the violating write: ${testCase.attack}`,
									attack.ok
										? "  the server ACCEPTED it."
										: `  the server refused it, but not as a ${testCase.refusal}: ${attack.sqlstate} ${attack.message}`,
									"",
									"  Either enforcement regressed or this case no longer describes",
									"  the package contract. Do not weaken the assertion.",
								].join("\n"),
							).toBe(true);

							const legal = await runAll(target, testCase.legal);
							expect(
								legal.ok,
								[
									`THE GUARANTEE OVER-REJECTS on ${target}.`,
									`  ${testCase.guarantee}`,
									`  the legal write:      ${testCase.legal}`,
									`  was refused:          ${legal.sqlstate} ${legal.message}`,
									"",
									"  A schema that rejects everything satisfies every rejection test",
									"  and is an outage, not a guarantee.",
								].join("\n"),
							).toBe(true);
						},
						120_000,
					);
				}
			});
		}
	},
);
