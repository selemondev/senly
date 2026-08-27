import { toSchemaIR } from "@/engine/compiler";
import type {
	Dialect,
	MutationGuardIR,
	MutationGuardOperation,
	PrintResult,
	SchemaInput,
	TableIR,
} from "@/engine/ir";
import {
	guardFunctionName,
	guardTriggerName,
} from "@/engine/validators/derived-names";
import { quoteIdentifier } from "@/engine/validators/identifiers";
import {
	assertDialect,
	requiredSessionSQL,
	scalarLiteral,
	stringLiteral,
} from "./literals";
import { renderMysqlTruncateGuard } from "./sql";

export interface GenerateTriggersInput {
	dialect: Dialect;
	schema: SchemaInput;
}

/** The single dedicated SQLSTATE every mutation guard raises with. */
export const MUTATION_GUARD_SQLSTATE = "ST001";

/** Stable machine-readable prefix of every mutation-guard MESSAGE_TEXT. */
export const MUTATION_GUARD_MESSAGE_PREFIX = "senly_immutability_violation";

type GuardKind = "immutable" | "undeletable" | "freeze";

const guardKind = (guard: MutationGuardIR): GuardKind => {
	if (guard.predicate.kind === "old_column_in") return "freeze";
	return guard.operations.includes("update") ? "immutable" : "undeletable";
};

/** Uppercased SQL keyword for a guard operation (matches Postgres `TG_OP`). */
const opKeyword = (operation: MutationGuardOperation): string =>
	operation === "update" ? "UPDATE" : "DELETE";

const messageText = (table: string, op: string, kind: GuardKind): string =>
	`${MUTATION_GUARD_MESSAGE_PREFIX}: table=${table} op=${op} guard=${kind}`;

/*
 * This file used to carry its own `sqlStringLiteral`, which escaped the single
 * quote and nothing else. `sql.ts` had already fixed backslash handling for its
 * own literals; a second implementation in a second file could not receive that
 * fix, so a `freezeWhen` value containing a backslash was emitted unescaped and
 * MySQL compared against a different string than the author declared — the
 * guard silently never fired. Both are now `./literals.ts`, which is dialect-
 * aware, so the emitter has to say WHICH dialect it is emitting for.
 */

/** Formulas live in `../validators/derived-names.ts`, which also validates them. */
const triggerNames = (table: string) => ({
	fn: guardFunctionName(table),
	update: guardTriggerName(table, "update"),
	delete: guardTriggerName(table, "delete"),
	truncate: guardTriggerName(table, "truncate"),
});

/**
 * Postgres: one `RAISE`-ing trigger function per guarded table (shared across
 * events; `TG_OP` supplies the operation in the message), plus `BEFORE`
 * triggers for each guarded operation. `old_column_in` guards attach a
 * `WHEN (OLD.<column> IN (...))` clause so the transition *into* a frozen state
 * still passes. Idempotent via `CREATE OR REPLACE FUNCTION` + `DROP TRIGGER IF
 * EXISTS` + `CREATE TRIGGER`.
 */
const renderPostgres = (guard: MutationGuardIR, table: TableIR): string[] => {
	const kind = guardKind(guard);
	const tableName = table.name;
	const names = triggerNames(tableName);
	const quotedTable = quoteIdentifier("postgres", tableName);
	// PL/pgSQL `RAISE` uses `%` (not `%s`) as the argument placeholder; `tg_op`
	// fills it with `UPDATE` / `DELETE` at runtime.
	const message = `${MUTATION_GUARD_MESSAGE_PREFIX}: table=${tableName} op=% guard=${kind}`;

	const statements: string[] = [
		[
			`create or replace function ${quoteIdentifier("postgres", names.fn)}()`,
			`  returns trigger`,
			`  language plpgsql`,
			`as $$`,
			`begin`,
			`  raise exception ${stringLiteral("postgres", message)}, tg_op`,
			`    using errcode = ${stringLiteral("postgres", MUTATION_GUARD_SQLSTATE)};`,
			`  return null;`,
			`end;`,
			`$$;`,
		].join("\n"),
	];

	let whenClause = "";
	if (guard.predicate.kind === "old_column_in") {
		const column = quoteIdentifier("postgres", guard.predicate.column);
		const values = guard.predicate.values
			.map((value) => scalarLiteral("postgres", value))
			.join(", ");
		whenClause = ` when (old.${column} in (${values}))`;
	}

	for (const operation of guard.operations) {
		const triggerName = operation === "update" ? names.update : names.delete;
		const quotedTrigger = quoteIdentifier("postgres", triggerName);
		statements.push(
			`drop trigger if exists ${quotedTrigger} on ${quotedTable};`,
			[
				`create trigger ${quotedTrigger}`,
				`  before ${operation} on ${quotedTable}`,
				`  for each row${whenClause}`,
				`  execute function ${quoteIdentifier("postgres", names.fn)}();`,
			].join("\n"),
			// ORIGIN triggers (the default) do NOT fire while a session sets
			// `session_replication_role = 'replica'` — the mode logical-replication
			// apply workers and several restore/ETL tools run in, and one any
			// superuser can set for their own session. A guard that any caller can
			// switch off is not a guarantee, so every guard is ENABLE ALWAYS.
			`alter table ${quotedTable} enable always trigger ${quotedTrigger};`,
		);
	}

	// TRUNCATE destroys every row without firing row-level DELETE triggers.
	// Refuse it for every delete guard. For freezeWhen this is deliberately
	// conservative: MySQL cannot inspect rows before TRUNCATE, so both targets
	// refuse the statement rather than silently deleting terminal rows.
	if (guard.operations.includes("delete")) {
		const quotedTruncateTrigger = quoteIdentifier("postgres", names.truncate);
		statements.push(
			`drop trigger if exists ${quotedTruncateTrigger} on ${quotedTable};`,
			[
				`create trigger ${quotedTruncateTrigger}`,
				`  before truncate on ${quotedTable}`,
				`  for each statement`,
				`  execute function ${quoteIdentifier("postgres", names.fn)}();`,
			].join("\n"),
			`alter table ${quotedTable} enable always trigger ${quotedTruncateTrigger};`,
		);
	}

	return statements;
};

/**
 * MySQL: one trigger per timing+event (no shared function, no `WHEN` clause).
 * `all_rows` guards `SIGNAL` unconditionally; `old_column_in` guards wrap the
 * `SIGNAL` in `IF OLD.<column> IN (...) THEN ... END IF`. Idempotent via `DROP
 * TRIGGER IF EXISTS` + `CREATE TRIGGER` — MySQL has never had
 * `CREATE OR REPLACE TRIGGER` (8.0.29 added `CREATE TRIGGER IF NOT EXISTS`;
 * the DROP+CREATE pair predates and outlives both). Trigger bodies are wrapped
 * in `BEGIN ... END` and emitted inside a `DELIMITER $$` region by the caller
 * so the inner `;` separators are not mis-parsed when the file is fed to the
 * `mysql` client.
 */
const renderMysql = (guard: MutationGuardIR, table: TableIR): string[] => {
	const kind = guardKind(guard);
	const tableName = table.name;
	const names = triggerNames(tableName);
	const quotedTable = quoteIdentifier("mysql", tableName);

	const statements: string[] = [];
	for (const operation of guard.operations) {
		const triggerName = operation === "update" ? names.update : names.delete;
		const quotedTrigger = quoteIdentifier("mysql", triggerName);
		const signal = [
			`    signal sqlstate ${stringLiteral("mysql", MUTATION_GUARD_SQLSTATE)}`,
			`      set message_text = ${stringLiteral("mysql", messageText(tableName, opKeyword(operation), kind))};`,
		].join("\n");

		let body: string;
		if (guard.predicate.kind === "old_column_in") {
			const column = quoteIdentifier("mysql", guard.predicate.column);
			const values = guard.predicate.values
				.map((value) => scalarLiteral("mysql", value))
				.join(", ");
			body = [
				`  if old.${column} in (${values}) then`,
				signal,
				`  end if;`,
			].join("\n");
		} else {
			body = signal;
		}

		// DROP is a single statement — safe under the default `;` delimiter, so it
		// is emitted outside the `$$` region. The CREATE body is wrapped for `$$`.
		statements.push(`drop trigger if exists ${quotedTrigger};`);
		statements.push(
			[
				`create trigger ${quotedTrigger}`,
				`before ${operation} on ${quotedTable}`,
				`for each row`,
				`begin`,
				body,
				`end$$`,
			].join("\n"),
		);
	}

	return statements;
};

const header = (dialect: Dialect): string =>
	[
		`-- Mutation-guard triggers (append-only / terminal-freeze enforcement).`,
		`-- GENERATED by @senly/schema — do not edit by hand.`,
		`--`,
		`-- Violation contract (Phase 3 maps on this — keep stable):`,
		`--   SQLSTATE     = ${MUTATION_GUARD_SQLSTATE}`,
		`--   MESSAGE_TEXT = ${MUTATION_GUARD_MESSAGE_PREFIX}: table=<table> op=<UPDATE|DELETE|TRUNCATE> guard=<immutable|undeletable|freeze>`,
		`--   (op=TRUNCATE only on PostgreSQL, whose BEFORE TRUNCATE trigger shares the guard function;`,
		`--`,
		`-- Applied idempotently OUTSIDE drizzle-kit and reconciled on every migrate.`,
		// This line used to read "MySQL: structural coverage only (no behavioral
		// harness in CI yet)", which describes the TEST scope and was read as a
		// statement about what the artifact enforces. Say which is which.
		dialect === "mysql"
			? [
					`-- MySQL: generated sentinel foreign keys make TRUNCATE fail before`,
					`-- row triggers can be bypassed. The empty sentinel tables are`,
					`-- reconciled with this artifact on every migration.`,
				].join("\n")
			: `-- Postgres: applied by apps/server/migrate.ts after drizzle-kit migrations.`,
	].join("\n");

/**
 * Emit the mutation-guard trigger DDL for the whole schema in dialect order.
 * Returns one string per top-level statement (Postgres) or a
 * `DELIMITER`-wrapped block (MySQL); the CLI joins them with blank lines.
 */
export const generateTriggers = (input: GenerateTriggersInput): PrintResult => {
	assertDialect(input.dialect);
	const schema = toSchemaIR(input.schema);
	const guarded = schema.tables.filter(
		(table): table is TableIR & { mutationGuard: MutationGuardIR } =>
			table.mutationGuard !== undefined,
	);

	const body: string[] = [];
	if (input.dialect === "postgres") {
		for (const table of guarded) {
			body.push(...renderPostgres(table.mutationGuard, table));
		}
	} else {
		const creates: string[] = [];
		const drops: string[] = [];
		body.push(...guarded.flatMap(renderMysqlTruncateGuard));
		for (const table of guarded) {
			for (const statement of renderMysql(table.mutationGuard, table)) {
				if (statement.startsWith("drop trigger")) drops.push(statement);
				else creates.push(statement);
			}
		}
		if (creates.length > 0) {
			body.push(...drops, "delimiter $$", ...creates, "delimiter ;");
		}
	}

	return {
		dialect: input.dialect,
		sql: [header(input.dialect), ...requiredSessionSQL(input.dialect), ...body],
	};
};
