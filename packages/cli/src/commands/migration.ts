import { relative } from "node:path";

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
import { canceled, CliError, type Row } from "../core/errors";
import type { Output } from "../core/output";
import { detectProject, runCommand } from "../core/project";
import type { Prompts } from "../core/prompt";
import { plain } from "../core/redact";
import { cli, quote } from "../core/runner";
import { type Database, openDatabase } from "./database";
import { withMigrationLock } from "./migration-lock";

export interface MigrationInput {
	cwd: string;
	config?: string | undefined;
	output: Output;
	acceptDataLoss: boolean;
	rename?: string | undefined;
}

export interface TableRename {
	from: string;
	to: string;
}

export const parseRenames = (
	value: string | undefined,
	command: "migrate" | "generate",
): TableRename[] =>
	(value === undefined ? [] : value.split(",")).map((pair) => {
		const at = pair.indexOf("=");
		const from = pair.slice(0, at).trim();
		const to = pair.slice(at + 1).trim();
		if (at === -1 || from === "" || to === "") {
			throw new CliError({
				reason: "invalid_rename",
				message: `Can't read --rename ${pair}.`,
				rows: [["Expected", "old=new, naming the old table, then the new one"]],
				fix: {
					text: "Run the command again with a rename such as:",
					command: cli(command, "--rename", "old_table=new_table"),
				},
			});
		}
		return { from, to };
	});

export const renameFlags = (renames: readonly TableRename[]): string[] =>
	renames.length === 0
		? []
		: [`--rename=${renames.map((r) => `${r.from}=${r.to}`).join(",")}`];

export interface MigrationContext {
	cwd: string;
	loaded: LoadedConfig;
	database: Database;
	query: QueryFn;
	plan: MigrationPlan;
	next: string[];
	rerun: (...extra: string[]) => string;
}

const refusalTarget = (refusal: MigrationRefusal): string =>
	refusal.column ? `${refusal.table}.${refusal.column}` : refusal.table;

const refusalRows = (refusals: MigrationRefusal[]): Row[] =>
	refusals.map((refusal) => [refusalTarget(refusal), refusal.reason]);

const onTables = (plan: MigrationPlan): PlannedStatement[] =>
	plan.statements.filter((statement) => statement.kind !== "registry");

export const countChanges = (plan: MigrationPlan): number => {
	const changes = onTables(plan).length;
	return changes === plan.statements.length ? changes : changes + 1;
};

export const changeCount = (plan: MigrationPlan): string => {
	const count = countChanges(plan);
	return `${count} ${count === 1 ? "change" : "changes"}`;
};

const headline = (plan: MigrationPlan): string => {
	const tables = new Set(onTables(plan).map((statement) => statement.table))
		.size;
	return `${changeCount(plan)}${tables > 0 ? ` across ${tables} ${tables === 1 ? "table" : "tables"}` : ""}`;
};

export const effectsOf = (plan: MigrationPlan): string[] =>
	plan.statements.map((statement) => statement.sql);

export const renderPlan = (output: Output, plan: MigrationPlan): void => {
	const groups = new Map<string, string[]>();
	for (const statement of onTables(plan)) {
		const sql = statement.sql.split("\n").map((line) => `  ${line}`);
		groups.set(statement.table, [
			...(groups.get(statement.table) ?? []),
			...sql,
		]);
	}
	output.progress(headline(plan));
	for (const [table, lines] of groups) {
		output.info(table || "shared types");
		for (const line of lines) output.info(line);
	}
	if (onTables(plan).length < plan.statements.length)
		output.info(`Record Senly's tables in ${REGISTRY_TABLE}`);
};

export const summarizePlan = (output: Output, plan: MigrationPlan): void => {
	output.progress(headline(plan));
	for (const refusal of plan.refusals)
		output.info(`${refusalTarget(refusal)}: ${refusal.reason}`);
};

export const confirmChange = async (
	ctx: { output: Output; prompts: Prompts; yes: boolean },
	message: string,
	rerun: string,
	effects: string[],
): Promise<void> => {
	if (ctx.yes) return;
	if (!ctx.output.mode.interactive) {
		throw new CliError({
			reason: "confirmation_required",
			message: "Can't change anything without --yes in non-interactive mode.",
			why: "Nothing was changed.",
			fix: { text: "Pass --yes, then run:", command: rerun },
			data: { option: "--yes", effects },
		});
	}
	const ok = await ctx.prompts.confirm({ option: "--yes", message });
	if (!ok) throw canceled();
};

const refuse = (
	refusals: MigrationRefusal[],
	acceptable: boolean,
	shown: string,
	rerun: MigrationContext["rerun"],
): CliError => {
	const data = {
		refusals: refusals.map((refusal) => ({
			table: refusal.table,
			column: refusal.column ?? null,
			reason: refusal.reason,
		})),
	};
	return acceptable
		? new CliError({
				reason: "confirmation_required",
				message: "Can't migrate without confirming data loss.",
				why: `${refusals.length === 1 ? "This change" : "These changes"} can delete or rewrite existing data. Nothing was changed.`,
				rows: refusalRows(refusals),
				fix: {
					text: "Pass --accept-data-loss, then run:",
					command: rerun("--accept-data-loss"),
				},
				data: { option: "--accept-data-loss", ...data },
			})
		: new CliError({
				reason: "migration_blocked",
				message: "Can't migrate. The database needs a change made by hand.",
				rows: refusalRows(refusals),
				fix: {
					text: `Make the change in the database or in ${shown}, then run:`,
					command: rerun(),
				},
				data,
			});
};

export const withMigrationPlan = async <T>(
	command: "migrate" | "generate",
	input: MigrationInput,
	passthrough: string[],
	fn: (context: MigrationContext) => Promise<T>,
): Promise<T> => {
	const { cwd, output } = input;
	const renames = parseRenames(input.rename, command);
	const rerun = (...extra: string[]): string =>
		cli(
			command,
			...(cwd === process.cwd() ? [] : ["--cwd", quote(cwd)]),
			...(input.config === undefined ? [] : ["--config", quote(input.config)]),
			...[...passthrough, ...renameFlags(renames)].map((arg) => quote(arg)),
			...extra,
		);

	const loaded = await discoverConfig({ cwd, config: input.config });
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
		reading.start("Reading the database…");
		const live = await introspect({
			dialect: database.dialect,
			query,
		}).catch((error: unknown) => {
			reading.clear();
			throw new CliError({
				reason: "database_unreachable",
				message: "Couldn't read the database.",
				rows: [
					[
						"Cause",
						plain(error instanceof Error ? error.message : String(error)),
					],
				],
				fix: { text: "Check the setup with:", command: cli("doctor") },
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
		const planned = ((): MigrationPlan => {
			try {
				return diff(input.acceptDataLoss);
			} catch (error) {
				if (!(error instanceof RenameError)) throw error;
				throw new CliError({
					reason: "rename_not_matched",
					message: `Can't rename ${error.from} to ${error.to}. No refused rename matches.`,
					rows: [
						["Cause", plain(error.message)],
						["State", "Nothing was changed."],
					],
					fix: {
						text: "Check the table names against the plan, then run:",
						command: rerun(),
					},
					data: { from: error.from, to: error.to },
				});
			}
		})();
		if (planned.refusals.length > 0) {
			const acceptable =
				!input.acceptDataLoss && diff(true).refusals.length === 0;
			throw refuse(planned.refusals, acceptable, shown, rerun);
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
