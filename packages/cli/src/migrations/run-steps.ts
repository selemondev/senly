import {
	canTransitionMigrationStep,
	transitionMigrationStep,
} from "@senly/machines";
import {
	type QueryFn,
	type SchemaInput,
	toSchemaIR,
} from "@senly/schema/engine";

import type { SqlDialect } from "../commands/database";
import type { LoadedConfig } from "../core/config";
import { CliError } from "../core/errors";
import { plain } from "../core/redact";
import type {
	MigrationStep,
	StepColumn,
	StepPosition,
	StepWindow,
	StepWrite,
} from "./step";
import { tableExists } from "./tables";

export const MIGRATIONS_TABLE = "senly_migrations";

const CREATE_MIGRATIONS_TABLE: Record<SqlDialect, string> = {
	postgres: `create table if not exists ${MIGRATIONS_TABLE} (id varchar(64) primary key, applied_at timestamp(6) with time zone not null default now())`,
	mysql: `create table if not exists ${MIGRATIONS_TABLE} (id varchar(64) character set ascii collate ascii_bin not null primary key, applied_at datetime(6) not null default current_timestamp(6))`,
};

const NIL_UUID = "00000000-0000-0000-0000-000000000000";

const MYSQL_ISOLATION_LEVELS = new Map<string, string>([
	["READ-UNCOMMITTED", "read uncommitted"],
	["READ-COMMITTED", "read committed"],
	["REPEATABLE-READ", "repeatable read"],
	["SERIALIZABLE", "serializable"],
]);

export const schemaScopeOf = (loaded: LoadedConfig) => {
	// SAFETY: withMigrationPlan passes the same schema to diffSchema.
	const { tables } = toSchemaIR(loaded.instance.$schema as SchemaInput);
	return {
		schemaTables: new Set(tables.map((table) => table.name)),
		currencyColumns: new Set(
			tables.flatMap((table) =>
				table.foreignKeys
					.filter((key) => key.references.table === "currencies")
					.flatMap((key) =>
						key.columns.map((column) => `${table.name}.${column.name}`),
					),
			),
		),
	};
};

export interface StepConnection {
	query: QueryFn;
	dialect: SqlDialect;
}

export interface StepRun extends StepConnection {
	steps: readonly MigrationStep[];
	schemaTables: ReadonlySet<string>;
	currencyColumns?: ReadonlySet<string>;
	rerun: string;
	instanceSecret?: string | undefined;
	onWrite?: () => void;
}

const unrecordedSteps = async ({
	query,
	dialect,
	steps,
}: StepRun): Promise<MigrationStep[]> => {
	if (!(await tableExists(query, dialect, MIGRATIONS_TABLE))) return [...steps];
	const applied = new Set(
		(await query(`select id from ${MIGRATIONS_TABLE}`)).rows.map((row) =>
			String(row.id),
		),
	);
	return steps.filter((step) => !applied.has(step.id));
};

export class UndeclaredStepTablesError extends CliError {
	readonly step: string;
	readonly tables: string[];

	constructor(step: string, tables: string[]) {
		super({
			reason: "internal_error",
			message: `Can't run the migration step ${step}. It names tables the billing file does not declare.`,
			rows: [
				["Undeclared", tables.join(", ")],
				["State", "Nothing was changed."],
			],
			data: { step, tables },
		});
		this.step = step;
		this.tables = tables;
	}
}

export const pendingSteps = async (run: StepRun): Promise<MigrationStep[]> => {
	const pending: MigrationStep[] = [];
	for (const step of await unrecordedSteps(run)) {
		const undeclared = step.tables.filter(
			(table) => !run.schemaTables.has(table),
		);
		if (undeclared.length === step.tables.length) continue;
		if (undeclared.length > 0) {
			throw new UndeclaredStepTablesError(step.id, undeclared);
		}
		pending.push(step);
	}
	return pending;
};

const windowEnd = async (
	{ query, dialect }: StepConnection,
	{ table, size }: { table: string; size: number },
	after: string,
): Promise<string | null> => {
	const param = dialect === "postgres" ? "$1" : "?";
	const full = await query(
		`select id from ${table} where id > ${param} order by id limit 1 offset ${size - 1}`,
		[after],
	);
	if (full.rows[0]) return String(full.rows[0].id);
	const last = await query(
		`select id from ${table} where id > ${param} order by id desc limit 1`,
		[after],
	);
	return last.rows[0] ? String(last.rows[0].id) : null;
};

export const windowsOf = async function* (
	connection: StepConnection,
	window: MigrationStep["window"],
): AsyncGenerator<StepWindow | null> {
	if (window === undefined) {
		yield null;
		return;
	}
	let after = NIL_UUID;
	for (;;) {
		const upTo = await windowEnd(connection, window, after);
		if (upTo === null) return;
		yield { after, upTo };
		after = upTo;
	}
};

export const withReadCommitted = async <T>(
	{ query, dialect }: StepConnection,
	fn: () => Promise<T>,
): Promise<T> => {
	if (dialect !== "mysql") return fn();
	const level = String(
		(await query("select @@session.transaction_isolation as level")).rows[0]
			?.level ?? "",
	);
	await query("set session transaction isolation level read committed");
	try {
		return await fn();
	} finally {
		const restore = MYSQL_ISOLATION_LEVELS.get(level);
		if (restore !== undefined) {
			await query(`set session transaction isolation level ${restore}`);
		}
	}
};

const runStatements = async (
	run: StepRun,
	step: MigrationStep,
): Promise<void> => {
	for await (const window of windowsOf(run, step.window)) {
		const writes: StepWrite[] = [
			...step.statements(run.dialect, window).map((statement) => ({
				done: async (query: QueryFn) =>
					(await statement.done?.(query)) ?? false,
				run: async (query: QueryFn) => {
					await query(statement.sql, statement.params ?? []);
				},
			})),
			...(step.writes?.(run.dialect, window) ?? []),
			...(run.instanceSecret === undefined
				? []
				: (step.keyedWrites?.(run.dialect, window, run.instanceSecret) ?? [])),
		];
		for (const write of writes) {
			try {
				if (await write.done(run.query)) continue;
				await write.run(run.query);
			} catch (error) {
				throw new CliError({
					reason: "migration_failed",
					message: `Failed to run the migration step ${step.id}.`,
					rows: [
						[
							"Cause",
							plain(error instanceof Error ? error.message : String(error)),
						],
						[
							"State",
							"The schema changes and the finished statements of this step are saved; running migrate again finishes the step.",
						],
					],
					fix: { text: "Fix the error above, then run:", command: run.rerun },
					data: { step: step.id },
				});
			}
		}
	}
};

const allTablesExist = async (
	{ query, dialect }: StepRun,
	tables: readonly string[],
): Promise<boolean> => {
	for (const table of tables) {
		if (!(await tableExists(query, dialect, table))) return false;
	}
	return true;
};

const anyTableExists = async (
	{ query, dialect }: StepRun,
	tables: readonly string[],
): Promise<boolean> => {
	for (const table of tables) {
		if (await tableExists(query, dialect, table)) return true;
	}
	return false;
};

const recordStep = async (run: StepRun, id: string): Promise<void> => {
	run.onWrite?.();
	await run.query(CREATE_MIGRATIONS_TABLE[run.dialect]);
	await run.query(
		`insert into ${MIGRATIONS_TABLE} (id) select '${id}' from (select 1 as one) as pending where not exists (select 1 from ${MIGRATIONS_TABLE} where id = '${id}')`,
	);
};

export interface Retiring {
	retiring: string[];
	retiringColumns: StepColumn[];
}

export const retiringOf = async (run: StepRun): Promise<Retiring> =>
	retiringFor(await pendingSteps(run));

export const retiringFor = (pending: readonly MigrationStep[]): Retiring => {
	return {
		retiring: pending.flatMap((step) => step.retires ?? []),
		retiringColumns: pending.flatMap((step) => step.retiresColumns ?? []),
	};
};

export const stepsWithoutTables = async (
	run: StepRun,
	position: StepPosition,
): Promise<MigrationStep[]> => {
	const absent: MigrationStep[] = [];
	for (const step of await pendingSteps(run)) {
		if (step.position !== position) continue;
		if (await anyTableExists(run, step.tables)) continue;
		absent.push(step);
	}
	return absent;
};

export const recordCreatedSteps = async (
	run: StepRun,
	steps: readonly MigrationStep[],
): Promise<string[]> => {
	const recorded: string[] = [];
	for (const step of steps) {
		if (!(await allTablesExist(run, step.tables))) continue;
		transitionMigrationStep("pending", { type: "ALREADY_APPLIED" });
		await recordStep(run, step.id);
		recorded.push(step.id);
	}
	return recorded;
};

const preflight = async (
	run: StepRun,
	pending: readonly MigrationStep[],
	apply: boolean,
): Promise<string[]> => {
	const held: string[] = [];
	for (const step of run.steps) {
		if (
			!step.preflight ||
			!step.tables.every((name) => run.schemaTables.has(name))
		)
			continue;
		const write = step.preflight({
			dialect: run.dialect,
			schemaTables: run.schemaTables,
			currencyColumns: run.currencyColumns,
			recorded: !pending.includes(step),
		});
		if (await write.done(run.query)) continue;
		if (!apply) {
			held.push(step.id);
			continue;
		}
		run.onWrite?.();
		await write.run(run.query);
	}
	return held;
};

export const stepsBeforeDiff = async (run: StepRun): Promise<string[]> => {
	const held: string[] = [];
	const pending = await pendingSteps(run);
	for (const step of pending) {
		if (step.position !== "before_diff") continue;
		if (!(await allTablesExist(run, step.tables))) continue;
		if (await step.isApplied(run.query, run.dialect)) continue;
		held.push(step.id);
	}
	return held.length > 0 ? held : preflight(run, pending, false);
};

export const runPendingSteps = async (
	run: StepRun,
	position: StepPosition,
): Promise<string[]> => {
	const { query, dialect } = run;
	const applied: string[] = [];
	const left: string[] = [];
	const pending = await pendingSteps(run);
	for (const step of pending) {
		if (step.position !== position) continue;
		if (!(await allTablesExist(run, step.tables))) {
			left.push(step.id);
			continue;
		}
		const start = { type: "START", earlierPending: left.length } as const;
		if (await step.isApplied(query, dialect)) {
			transitionMigrationStep("pending", { type: "ALREADY_APPLIED" });
		} else if (!canTransitionMigrationStep("pending", start)) {
			throw new CliError({
				reason: "migration_step_out_of_order",
				message: `Can't run the migration step ${step.id} before ${left.join(", ")}.`,
				rows: [
					["Pending", left.join(", ")],
					["Cause", "The tables of the earlier steps don't exist yet."],
					["State", "This step changed nothing."],
				],
				fix: {
					text: "Create the missing tables, then run:",
					command: run.rerun,
				},
				data: { step: step.id, pending: left },
			});
		} else {
			if (step.keyedWrites !== undefined && run.instanceSecret === undefined) {
				throw missingInstanceSecret(
					run.rerun,
					`run the migration step ${step.id}`,
				);
			}
			const running = transitionMigrationStep("pending", start);
			run.onWrite?.();
			try {
				await withReadCommitted(run, () => runStatements(run, step));
			} catch (error) {
				transitionMigrationStep(running, { type: "INTERRUPT" });
				throw error;
			}
			transitionMigrationStep(running, { type: "FINISH" });
		}
		await recordStep(run, step.id);
		applied.push(step.id);
	}
	if (position === "before_diff") await preflight(run, pending, true);
	return applied;
};

export const missingInstanceSecret = (rerun: string, task: string): CliError =>
	new CliError({
		reason: "missing_secret",
		message: `Can't ${task}. No instance secret found.`,
		rows: [
			["Looked in", "SENLY_SECRET"],
			["State", "Nothing was changed."],
		],
		fix: {
			text: "Add SENLY_SECRET to .env with the secret the app runs with, then run:",
			command: rerun,
		},
	});
