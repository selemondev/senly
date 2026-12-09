import { toSchemaIR } from "../compiler.js";
import type {
	Dialect,
	MutationGuardIR,
	MutationGuardOperation,
	PrintResult,
	SchemaInput,
	TableIR,
} from "../ir.js";
import {
	guardFunctionName,
	guardTriggerName,
	mysqlTruncateGuardTableName,
} from "../validators/derived-names.js";
import {
	quoteIdentifier,
	truncateIdentifier,
} from "../validators/identifiers.js";
import {
	assertDialect,
	requiredSessionSQL,
	scalarLiteral,
	stringLiteral,
} from "./literals.js";
import { renderMysqlTruncateGuard } from "./sql.js";

export interface GenerateTriggersInput {
	dialect: Dialect;
	schema: SchemaInput;
}

export const MUTATION_GUARD_SQLSTATE = "ST001";

/** Stable prefix callers can match in every mutation-guard message. */
export const MUTATION_GUARD_MESSAGE_PREFIX = "senly_immutability_violation";

type GuardKind = "immutable" | "undeletable" | "freeze";

const guardKind = (guard: MutationGuardIR): GuardKind => {
	if (guard.predicate.kind === "old_column_in") return "freeze";
	return guard.operations.includes("update") ? "immutable" : "undeletable";
};

// Uppercase to match Postgres `TG_OP`.
const opKeyword = (operation: MutationGuardOperation): string =>
	operation === "update" ? "UPDATE" : "DELETE";

const messageText = (table: string, op: string, kind: GuardKind): string =>
	`${MUTATION_GUARD_MESSAGE_PREFIX}: table=${table} op=${op} guard=${kind}`;

// Validation and generation share these formulas to prevent identifier drift.
const triggerNames = (table: string) => ({
	fn: guardFunctionName(table),
	update: guardTriggerName(table, "update"),
	delete: guardTriggerName(table, "delete"),
	truncate: guardTriggerName(table, "truncate"),
});

type FreezePredicate = Extract<
	MutationGuardIR["predicate"],
	{ kind: "old_column_in" }
>;

const frozenCondition = (
	dialect: Dialect,
	predicate: FreezePredicate,
): string => {
	const column = quoteIdentifier(dialect, predicate.column);
	const values = predicate.values
		.map((value) => scalarLiteral(dialect, value))
		.join(", ");
	return `old.${column} in (${values})`;
};

const lockedColumns = (
	table: TableIR,
	predicate: FreezePredicate,
): string[] => {
	const writable = new Set(predicate.writable ?? []);
	return Object.values(table.columns)
		.map((column) => column.name)
		.filter((name) => !writable.has(name));
};

// Checking the freeze in the function instead of a trigger WHEN costs a call per row but keeps it in `prosrc` for migrations to compare.
const postgresFunctionBody = (
	guard: MutationGuardIR,
	table: TableIR,
	message: string,
): string => {
	const raise = [
		`  raise exception ${stringLiteral("postgres", message)}, tg_op`,
		`    using errcode = ${stringLiteral("postgres", MUTATION_GUARD_SQLSTATE)};`,
		`  return null;`,
	];
	if (guard.predicate.kind !== "old_column_in") {
		return ["", "begin", ...raise, "end;", ""].join("\n");
	}
	const unchanged: string[] = [];
	if (guard.predicate.writable?.length) {
		const columns = lockedColumns(table, guard.predicate).map((name) =>
			quoteIdentifier("postgres", name),
		);
		const before = columns.map((column) => `old.${column}`).join(", ");
		const after = columns.map((column) => `new.${column}`).join(", ");
		unchanged.push(
			`    if tg_op = 'UPDATE' then`,
			`      if (${before}) is not distinct from (${after}) then`,
			`        return new;`,
			`      end if;`,
			`    end if;`,
		);
	}
	return [
		"",
		"begin",
		`  if tg_op <> 'TRUNCATE' then`,
		`    if (${frozenCondition("postgres", guard.predicate)}) is not true then`,
		`      if tg_op = 'DELETE' then`,
		`        return old;`,
		`      end if;`,
		`      return new;`,
		`    end if;`,
		...unchanged,
		`  end if;`,
		...raise,
		"end;",
		"",
	].join("\n");
};

interface RenderedPostgresGuard {
	statements: string[];
	body: string;
}

// DROP IF EXISTS + CREATE keeps it idempotent.
const renderPostgres = (
	guard: MutationGuardIR,
	table: TableIR,
): RenderedPostgresGuard => {
	const kind = guardKind(guard);
	const tableName = table.name;
	const names = triggerNames(tableName);
	const quotedTable = quoteIdentifier("postgres", tableName);
	// PL/pgSQL `RAISE` uses `%`, not `%s`, as its placeholder.
	const message = `${MUTATION_GUARD_MESSAGE_PREFIX}: table=${tableName} op=% guard=${kind}`;
	const body = postgresFunctionBody(guard, table, message);

	const statements: string[] = [
		[
			`create or replace function ${quoteIdentifier("postgres", names.fn)}()`,
			`  returns trigger`,
			`  language plpgsql`,
			`as $$${body}$$;`,
		].join("\n"),
	];

	for (const operation of guard.operations) {
		const triggerName = operation === "update" ? names.update : names.delete;
		const quotedTrigger = quoteIdentifier("postgres", triggerName);
		statements.push(
			`drop trigger if exists ${quotedTrigger} on ${quotedTable};`,
			[
				`create trigger ${quotedTrigger}`,
				`  before ${operation} on ${quotedTable}`,
				`  for each row`,
				`  execute function ${quoteIdentifier("postgres", names.fn)}();`,
			].join("\n"),
			// ORIGIN triggers stop firing under `session_replication_role = 'replica'`, which any superuser can set.
			`alter table ${quotedTable} enable always trigger ${quotedTrigger};`,
		);
	}

	// TRUNCATE skips row DELETE triggers, so delete guards refuse it; freezeWhen too, since MySQL can't inspect rows first.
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

	return { statements, body };
};

interface RenderedMysqlGuard {
	statements: string[];
	bodies: Record<string, string>;
}

// MySQL has no `CREATE OR REPLACE TRIGGER`, so this is DROP IF EXISTS + CREATE; `generateTriggers` wraps bodies in `DELIMITER $$`.
const renderMysql = (
	guard: MutationGuardIR,
	table: TableIR,
): RenderedMysqlGuard => {
	const kind = guardKind(guard);
	const tableName = table.name;
	const names = triggerNames(tableName);
	const quotedTable = quoteIdentifier("mysql", tableName);

	const statements: string[] = [];
	const bodies: Record<string, string> = {};
	for (const operation of guard.operations) {
		const triggerName = operation === "update" ? names.update : names.delete;
		const quotedTrigger = quoteIdentifier("mysql", triggerName);
		const signal = [
			`    signal sqlstate ${stringLiteral("mysql", MUTATION_GUARD_SQLSTATE)}`,
			`      set message_text = ${stringLiteral("mysql", messageText(tableName, opKeyword(operation), kind))};`,
		].join("\n");

		let condition: string[] = [];
		if (guard.predicate.kind === "old_column_in") {
			condition = [frozenCondition("mysql", guard.predicate)];
			if (operation === "update" && guard.predicate.writable?.length) {
				const unchanged = lockedColumns(table, guard.predicate)
					.map((name) => {
						const column = quoteIdentifier("mysql", name);
						return `old.${column} <=> new.${column}`;
					})
					.join("\n      and ");
				condition.push(`not (\n      ${unchanged}\n    )`);
			}
		}
		const body = [
			`begin`,
			condition.length > 0
				? [
						`  if ${condition.join("\n    and ")} then`,
						signal,
						`  end if;`,
					].join("\n")
				: signal,
			`end`,
		].join("\n");

		// DROP is one statement, so it stays outside the `$$` region.
		statements.push(`drop trigger if exists ${quotedTrigger};`);
		statements.push(
			[
				`create trigger ${quotedTrigger}`,
				`before ${operation} on ${quotedTable}`,
				`for each row`,
				body,
			].join("\n"),
		);
		bodies[truncateIdentifier(triggerName)] = body;
	}

	return { statements, bodies };
};

const header = (dialect: Dialect): string =>
	[
		`-- Mutation-guard triggers (append-only / terminal-freeze enforcement).`,
		`-- GENERATED by @senly/schema — do not edit by hand.`,
		`--`,
		`-- Violation contract (stable for callers):`,
		`--   SQLSTATE     = ${MUTATION_GUARD_SQLSTATE}`,
		`--   MESSAGE_TEXT = ${MUTATION_GUARD_MESSAGE_PREFIX}: table=<table> op=<UPDATE|DELETE|TRUNCATE> guard=<immutable|undeletable|freeze>`,
		`--   op=TRUNCATE is PostgreSQL-only. Its BEFORE TRUNCATE trigger shares the guard function.`,
		`--`,
		`-- Apply after schema DDL.`,
		dialect === "mysql"
			? [
					`-- MySQL: generated sentinel foreign keys make TRUNCATE fail before`,
					`-- row triggers can be bypassed.`,
				].join("\n")
			: `-- PostgreSQL: one guard function serves UPDATE, DELETE, and TRUNCATE triggers.`,
	].join("\n");

export interface MutationGuardSQL {
	/** Triggers the guard installs on its own table. */
	triggers: string[];
	/** Each trigger's body as the database stores it: the PostgreSQL function source or the MySQL `BEGIN … END` block. */
	bodies: Record<string, string>;
	/** MySQL sentinel tables that make TRUNCATE fail. */
	tables: string[];
	/** One driver-executable statement each (no MySQL `DELIMITER`); safe to re-run. */
	statements: string[];
}

/** One table's mutation-guard DDL and the objects it creates, so a migration can tell an installed guard apart. */
export const renderMutationGuard = (
	dialect: Dialect,
	table: TableIR,
): MutationGuardSQL => {
	const guard = table.mutationGuard;
	if (!guard) return { triggers: [], bodies: {}, tables: [], statements: [] };
	const deletes = guard.operations.includes("delete");
	const operations: ("update" | "delete" | "truncate")[] = [
		...guard.operations,
		...(deletes && dialect === "postgres" ? (["truncate"] as const) : []),
	];
	const triggers = operations.map((operation) =>
		truncateIdentifier(guardTriggerName(table.name, operation)),
	);
	const tables =
		deletes && dialect === "mysql"
			? [truncateIdentifier(mysqlTruncateGuardTableName(table.name))]
			: [];
	if (dialect === "postgres") {
		const { statements, body } = renderPostgres(guard, table);
		return {
			triggers,
			bodies: Object.fromEntries(triggers.map((trigger) => [trigger, body])),
			tables,
			statements,
		};
	}
	const { statements, bodies } = renderMysql(guard, table);
	return {
		triggers,
		bodies,
		tables,
		statements: [...renderMysqlTruncateGuard(table), ...statements],
	};
};

/** Emits mutation-guard DDL: one string per PostgreSQL statement or per delimiter-wrapped MySQL block. */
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
			body.push(...renderPostgres(table.mutationGuard, table).statements);
		}
	} else {
		const creates: string[] = [];
		const drops: string[] = [];
		body.push(...guarded.flatMap(renderMysqlTruncateGuard));
		for (const table of guarded) {
			for (const statement of renderMysql(table.mutationGuard, table)
				.statements) {
				if (statement.startsWith("drop trigger")) drops.push(statement);
				else creates.push(`${statement}$$`);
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
