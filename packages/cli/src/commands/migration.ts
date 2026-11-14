import { relative, resolve } from "node:path";

import { confirm, isCancel } from "@clack/prompts";
import {
	diffSchema,
	introspect,
	type MigrationPlan,
	type MigrationRefusal,
	type PlannedStatement,
	type QueryFn,
	REGISTRY_TABLE,
	RenameError,
} from "@senly/schema/engine";

import { discoverConfig, type LoadedConfig } from "../core/config";
import { CliError, EXIT } from "../core/errors";
import type { Output } from "../core/output";
import { detectProject, runCommand } from "../core/project";
import { cli, quote } from "../core/runner";
import { noteRun } from "../core/telemetry";
import { type Database, openDatabase } from "./database";
import { withMigrationLock } from "./migration-lock";

export interface MigrationArgs {
	json: boolean;
	yes: boolean;
	cwd?: string | undefined;
	config?: string | undefined;
	"accept-data-loss": boolean;
	rename?: string | string[] | undefined;
}

export interface TableRename {
	from: string;
	to: string;
}

export const parseRenames = (
	value: string | string[] | undefined,
): TableRename[] =>
	(value === undefined ? [] : [value].flat()).map((pair) => {
		const at = pair.indexOf("=");
		const from = pair.slice(0, at).trim();
		const to = pair.slice(at + 1).trim();
		if (at === -1 || from === "" || to === "") {
			throw new CliError({
				code: "INVALID_RENAME",
				message: `Can't read --rename ${pair}`,
				why: "A rename is written as old=new, with the old table name on the left and the new one on the right.",
				fix: "run the command again with --rename old_table=new_table",
				exit: EXIT.usage,
			});
		}
		return { from, to };
	});

export const renameFlags = (renames: readonly TableRename[]): string[] =>
	renames.map((rename) => `--rename=${rename.from}=${rename.to}`);

export interface MigrationContext {
	cwd: string;
	loaded: LoadedConfig;
	database: Database;
	query: QueryFn;
	plan: MigrationPlan;
	next: string[];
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

export const summarizePlan = (output: Output, plan: MigrationPlan): void => {
	output.step(headline(plan));
	for (const refusal of plan.refusals) output.info(describeRefusal(refusal));
};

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
		noteRun({ outcome: "cancelled" });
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

export const withMigrationPlan = async <T>(
	command: "migrate" | "generate",
	args: MigrationArgs,
	output: Output,
	passthrough: string[],
	fn: (context: MigrationContext) => Promise<T>,
): Promise<T> => {
	const cwd = resolve(args.cwd ?? process.cwd());
	const renames = parseRenames(args.rename);
	const rerun = (...extra: string[]): string =>
		cli(
			command,
			...(args.cwd === undefined ? [] : ["--cwd", quote(args.cwd)]),
			...(args.config === undefined ? [] : ["--config", quote(args.config)]),
			...[...passthrough, ...renameFlags(renames)].map((arg) => quote(arg)),
			...extra,
		);

	const loaded = await discoverConfig({ cwd, config: args.config });
	const shown = relative(cwd, loaded.path) || loaded.path;

	const next: string[] = [];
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
	const plan = async (query: QueryFn): Promise<T> => {
		const reading = output.spinner();
		reading.start("Reading the database");
		const live = await introspect({
			dialect: database.dialect,
			query,
		}).catch((error: unknown) => {
			reading.clear();
			throw new CliError({
				code: "DATABASE_UNREACHABLE",
				message: "Couldn't read the database",
				why: error instanceof Error ? error.message : String(error),
				fix: cli("doctor"),
			});
		});
		reading.stop("Read the database");
		const diff = (acceptDataLoss: boolean): MigrationPlan =>
			diffSchema({
				schema: loaded.instance.$schema,
				live,
				dialect: database.dialect,
				acceptDataLoss,
				renames,
			});
		const acceptDataLoss = args["accept-data-loss"];
		const planned = (() => {
			try {
				return diff(acceptDataLoss);
			} catch (error) {
				if (!(error instanceof RenameError)) throw error;
				throw new CliError({
					code: "RENAME_NOT_MATCHED",
					message: `--rename ${error.from}=${error.to} matches no table to rename`,
					why: `${error.message} Nothing was changed.`,
					fix: `check the table names against the plan, then run ${rerun()}`,
					exit: EXIT.refused,
				});
			}
		})();
		if (planned.refusals.length > 0) {
			const acceptable = !acceptDataLoss && diff(true).refusals.length === 0;
			throw refuse(output, planned.refusals, acceptable, shown, rerun);
		}
		return await fn({
			cwd,
			loaded,
			database,
			query,
			plan: planned,
			next,
			rerun,
		});
	};
	try {
		if (command !== "migrate") return await plan(database.query);
		return await database.withConnection((query) =>
			withMigrationLock(database.dialect, query, rerun(), () => plan(query)),
		);
	} finally {
		await database.close().catch(() => undefined);
	}
};
