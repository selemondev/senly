import { relative, resolve } from "node:path";

import { confirm, isCancel } from "@clack/prompts";
import {
	diffSchema,
	introspect,
	type MigrationPlan,
	type MigrationRefusal,
	type PlannedStatement,
	REGISTRY_TABLE,
} from "@senly/schema/engine";

import { discoverConfig, type LoadedConfig } from "../core/config";
import { CliError, EXIT } from "../core/errors";
import type { Output } from "../core/output";
import { detectProject, runCommand } from "../core/project";
import { cli, quote } from "../core/runner";
import { type Database, openDatabase } from "./database";

export interface MigrationArgs {
	json: boolean;
	yes: boolean;
	cwd?: string | undefined;
	config?: string | undefined;
	"accept-data-loss": boolean;
}

export interface MigrationContext {
	cwd: string;
	loaded: LoadedConfig;
	database: Database;
	plan: MigrationPlan;
	/** Commands the user still has to run themselves, e.g. Better Auth's own migration. */
	next: string[];
	/** The command as typed, for fixes: `rerun("--yes")`. */
	rerun: (...extra: string[]) => string;
}

const describeRefusal = (refusal: MigrationRefusal): string =>
	`${refusal.column ? `${refusal.table}.${refusal.column}` : refusal.table}: ${refusal.reason}`;

const onTables = (plan: MigrationPlan): PlannedStatement[] =>
	plan.statements.filter((statement) => statement.kind !== "registry");

export const countChanges = (plan: MigrationPlan): number => {
	const changes = onTables(plan).length;
	return changes === plan.statements.length ? changes : changes + 1;
};

const headline = (plan: MigrationPlan): string => {
	const changes = countChanges(plan);
	const tables = new Set(onTables(plan).map((statement) => statement.table))
		.size;
	return `${changes} ${changes === 1 ? "change" : "changes"}${tables > 0 ? ` across ${tables} ${tables === 1 ? "table" : "tables"}` : ""}`;
};

/** Prints the statements grouped by table, in the order each table first appears in the plan. */
export const renderPlan = (output: Output, plan: MigrationPlan): void => {
	const groups = new Map<string, string[]>();
	for (const statement of onTables(plan)) {
		const sql = statement.sql.split("\n").map((line) => `  ${line}`);
		groups.set(statement.table, [
			...(groups.get(statement.table) ?? []),
			...sql,
		]);
	}
	output.step(headline(plan));
	for (const [table, lines] of groups) {
		output.info(table || "shared types");
		for (const line of lines) output.info(line);
	}
	if (onTables(plan).length < plan.statements.length)
		output.info(`Record Senly's tables in ${REGISTRY_TABLE}`);
};

/** One line for the whole plan, plus one per refused change; for flows that don't show the SQL. */
export const summarizePlan = (output: Output, plan: MigrationPlan): void => {
	output.step(headline(plan));
	for (const refusal of plan.refusals) output.info(describeRefusal(refusal));
};

/** Asks before a change unless `--yes`; without a terminal to ask in, refuses with the `--yes` fix. */
export const confirmChange = async (
	output: Output,
	args: MigrationArgs,
	message: string,
	rerun: string,
): Promise<boolean> => {
	if (args.yes) return true;
	if (args.json || !process.stdin.isTTY || !process.stdout.isTTY) {
		throw new CliError({
			code: "CONFIRM_REQUIRED",
			message: "Not changing anything without confirmation",
			why: "There's no terminal to ask in and --yes wasn't passed.",
			fix: rerun,
			exit: EXIT.refused,
		});
	}
	const ok = await confirm({ message });
	if (isCancel(ok) || !ok) {
		output.outro("Nothing changed.");
		return false;
	}
	return true;
};

const refuse = (
	output: Output,
	refusals: MigrationRefusal[],
	acceptable: boolean,
	shown: string,
	rerun: MigrationContext["rerun"],
): CliError => {
	output.step("Held back");
	for (const refusal of refusals) output.info(describeRefusal(refusal));
	const what = refusals
		.map((refusal) =>
			refusal.column ? `${refusal.table}.${refusal.column}` : refusal.table,
		)
		.join(", ");
	return acceptable
		? new CliError({
				code: "DATA_LOSS_REFUSED",
				message: "The migration would delete or rewrite existing data",
				why: `${refusals.length === 1 ? "This change" : "These changes"} can lose data: ${what}. Nothing was changed.`,
				fix: rerun("--accept-data-loss"),
				exit: EXIT.refused,
			})
		: new CliError({
				code: "MIGRATION_BLOCKED",
				message: "The migration needs a change made by hand",
				why: refusals.map(describeRefusal).join(" "),
				fix: `make the change above in the database or in ${shown}, then run ${rerun()}`,
				exit: EXIT.refused,
			});
};

/**
 * Loads the billing file, reads the live database and plans the migration to `billing.$schema`, then hands the plan to
 * `fn` and closes the database. Refused changes throw before `fn` runs.
 */
export const withMigrationPlan = async <T>(
	command: "migrate" | "generate",
	args: MigrationArgs,
	output: Output,
	passthrough: string[],
	fn: (context: MigrationContext) => Promise<T>,
): Promise<T> => {
	const cwd = resolve(args.cwd ?? process.cwd());
	const rerun = (...extra: string[]): string =>
		cli(
			command,
			...(args.cwd === undefined ? [] : ["--cwd", quote(args.cwd)]),
			...(args.config === undefined ? [] : ["--config", quote(args.config)]),
			...passthrough.map((arg) => quote(arg)),
			...extra,
		);

	const loaded = await discoverConfig({ cwd, config: args.config });
	const shown = relative(cwd, loaded.path) || loaded.path;

	const next: string[] = [];
	// The plugin keeps the app's auth instance private, so Better Auth's options (and its getMigrations) are out of reach.
	if (
		loaded.instance.options.plugins?.some(
			(plugin) => plugin.id === "better-auth",
		)
	) {
		const { packageManager } = await detectProject(cwd);
		const auth = runCommand(packageManager, "auth@latest", [
			command === "migrate" ? "migrate" : "generate",
		]).join(" ");
		next.push(auth);
		output.note(
			command === "migrate"
				? `Better Auth manages its own tables. Run its migration too:\n${auth}`
				: `Better Auth's tables aren't in this file. Generate them with:\n${auth}`,
			"Better Auth",
		);
	}

	const database = await openDatabase(loaded.instance.options.database, shown);
	try {
		const reading = output.spinner();
		reading.start("Reading your database");
		const live = await introspect({
			dialect: database.dialect,
			query: database.query,
		}).catch((error: unknown) => {
			reading.clear();
			throw new CliError({
				code: "DATABASE_UNREACHABLE",
				message: "Couldn't read the database",
				why: error instanceof Error ? error.message : String(error),
				fix: cli("doctor"),
			});
		});
		reading.stop("Read your database");
		const plan = (acceptDataLoss: boolean): MigrationPlan =>
			diffSchema({
				schema: loaded.instance.$schema,
				live,
				dialect: database.dialect,
				acceptDataLoss,
			});
		const acceptDataLoss = args["accept-data-loss"];
		const planned = plan(acceptDataLoss);
		if (planned.refusals.length > 0) {
			const acceptable = !acceptDataLoss && plan(true).refusals.length === 0;
			throw refuse(output, planned.refusals, acceptable, shown, rerun);
		}
		return await fn({ cwd, loaded, database, plan: planned, next, rerun });
	} finally {
		// The command's own result or error is what matters; the process exits right after, so a failed close is moot.
		await database.close().catch(() => undefined);
	}
};
