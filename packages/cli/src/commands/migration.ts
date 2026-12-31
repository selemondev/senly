import { createHash } from "node:crypto";
import { relative } from "node:path";

import {
	diffSchema,
	introspect,
	type LiveSchema,
	type MigrationPlan,
	type MigrationRefusal,
	type PlannedStatement,
	type QueryFn,
	REGISTRY_TABLE,
	RenameError,
} from "@senly/schema/engine";

import { discoverConfig, type LoadedConfig } from "../core/config";
import {
	type DatabaseTarget,
	describeTarget,
	nonLocalWarning,
	targetRows,
} from "../core/database-target";
import { canceled, CliError, type Row } from "../core/errors";
import type { Output } from "../core/output";
import { detectProject, runCommand } from "../core/project";
import type { Prompts } from "../core/prompt";
import { plain } from "../core/redact";
import { cli, quote } from "../core/runner";
import type { Warning } from "../framework/command";
import {
	pendingSteps,
	retiringFor,
	schemaScopeOf,
} from "../migrations/run-steps";
import { type MigratingRun, withMigratingRow } from "../migrations/state";
import { MIGRATION_STEPS } from "../migrations/steps";
import { providerReferences } from "../migrations/steps/2026-12-27-03-provider-references";
import {
	type Database,
	mysqlAuthFix,
	openDatabase,
	type SqlDialect,
} from "./database";
import { withMigrationLock } from "./migration-lock";

const connectionError = (message: string, error: Error): CliError => {
	const guidance = mysqlAuthFix(error);
	return new CliError({
		reason: "database_unreachable",
		message,
		rows: [["Cause", plain(error.message)]],
		fix: { text: guidance ?? "Check the setup with:", command: cli("doctor") },
		agent: guidance
			? { retry: "none", needs_customer: false, instruction: guidance }
			: undefined,
	});
};

export interface MigrationInput {
	cwd: string;
	config?: string | undefined;
	output: Output;
	dataLoss: "hold" | "include";
	rename?: string | undefined;
	effectsDigest?: string | undefined;
	beforeDiff?: (context: BeforeDiff) => Promise<void>;
	stepsBeforeDiff?: (context: BeforeDiff) => Promise<string[]>;
	migrating?: MigratingRun | undefined;
}

export interface BeforeDiff {
	query: QueryFn;
	dialect: SqlDialect;
	loaded: LoadedConfig;
	rerun: string;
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

export interface Damage {
	table: string;
	column: string | null;
	reason: string;
	rows: number | null;
}

export interface MigrationContext {
	cwd: string;
	loaded: LoadedConfig;
	database: Database;
	query: QueryFn;
	plan: MigrationPlan;
	damage: Damage[];
	databaseName: string;
	target: DatabaseTarget;
	digest: string;
	next: string[];
	rerun: (...extra: string[]) => string;
	warnings: Warning[];
	held: string[];
}

const refusalTarget = (refusal: {
	table: string;
	column?: string | null;
}): string =>
	refusal.column ? `${refusal.table}.${refusal.column}` : refusal.table;

const refusalRows = (refusals: MigrationRefusal[]): Row[] =>
	refusals.map((refusal) => [refusalTarget(refusal), refusal.reason]);

const rowCount = (rows: number): string =>
	`${rows.toLocaleString("en-US")} ${rows === 1 ? "row" : "rows"}`;

export const damageRows = (damage: Damage[]): Row[] =>
	damage.map((entry) => [
		refusalTarget(entry),
		entry.rows === null
			? entry.reason
			: `${rowCount(entry.rows)} in the table. ${entry.reason}`,
	]);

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

export const effectsDigestOf = (plan: MigrationPlan): string =>
	createHash("sha256")
		.update(JSON.stringify({ session: plan.session, effects: effectsOf(plan) }))
		.digest("hex")
		.slice(0, 16);

const operations: Record<PlannedStatement["kind"], string> = {
	create: "Create",
	"add-column": "Add column",
	"add-index": "Add index",
	alter: "Alter",
	drop: "Drop",
	registry: "Record ownership",
};

export const renderPreview = (output: Output, plan: MigrationPlan): void => {
	const groups = new Map<string, Map<string, number>>();
	for (const { table, kind } of onTables(plan)) {
		const name = table || "Shared types";
		const counts = groups.get(name) ?? new Map<string, number>();
		const label = operations[kind];
		counts.set(label, (counts.get(label) ?? 0) + 1);
		groups.set(name, counts);
	}
	output.step(headline(plan));
	output.rows(
		Array.from(groups, ([name, counts]) => [
			name,
			Array.from(counts, ([label, count]) =>
				count === 1 ? label : `${label} × ${count}`,
			).join(", "),
		]),
	);
	if (plan.statements.some((s) => s.kind === "registry"))
		output.info(`Record Senly's tables in ${REGISTRY_TABLE}`);
};

export const renderPlan = (
	output: Output,
	plan: MigrationPlan,
	verbose = false,
): void => {
	if (output.mode.interactive && !verbose) return renderPreview(output, plan);
	const groups = new Map<string, string[]>();
	for (const statement of onTables(plan))
		groups.set(statement.table, [
			...(groups.get(statement.table) ?? []),
			statement.sql,
		]);
	output.progress(headline(plan));
	for (const [table, statements] of groups) {
		const name = table || "shared types";
		if (!verbose) {
			output.info(
				`${name}: ${statements.length} ${statements.length === 1 ? "change" : "changes"}`,
			);
			continue;
		}
		output.info(name);
		for (const sql of statements)
			for (const line of sql.split("\n")) output.info(`  ${line}`);
	}
	if (onTables(plan).length < plan.statements.length)
		output.info(`Record Senly's tables in ${REGISTRY_TABLE}`);
};

export const summarizePlan = (output: Output, plan: MigrationPlan): void => {
	output.progress(headline(plan));
	for (const refusal of plan.refusals)
		output.info(`${refusalTarget(refusal)}: ${refusal.reason}`);
};

export const damageHeadline = (damage: Damage[]): string =>
	`${damage.length} ${damage.length === 1 ? "change drops or rewrites" : "changes drop or rewrite"} existing data`;

export const renderDamage = (output: Output, damage: Damage[]): void => {
	if (damage.length === 0 || output.json) return;
	output.warn(damageHeadline(damage));
	output.rows(damageRows(damage));
};

export const confirmDamage = async (
	ctx: {
		output: Output;
		prompts: Prompts;
		yes: boolean;
		database: string | undefined;
	},
	ask: {
		name: string;
		damage: Damage[];
		digest: string;
		changes: string;
		rerun: MigrationContext["rerun"];
	},
): Promise<void> => {
	const { name } = ask;
	const rerun = ask.rerun(
		"--database",
		quote(name),
		"--yes",
		"--effects-digest",
		ask.digest,
	);
	if (ctx.database !== undefined && ctx.database !== name) {
		throw new CliError({
			reason: "invalid_arguments",
			message: `Can't use --database ${ctx.database}. The database is named ${name}.`,
			rows: [["Expected", name]],
			fix: {
				text: "Run it again with the name of this database:",
				command: rerun,
			},
			data: { option: "--database", expected: name },
		});
	}
	if (ctx.yes && ctx.database === name) return;
	if (!ctx.output.mode.interactive) {
		throw new CliError({
			reason: "confirmation_required",
			message: `Can't apply ${ask.changes} without --database and --yes in non-interactive mode.`,
			why: `${damageHeadline(ask.damage)}. Nothing was changed.`,
			fix: {
				text: `Pass --database ${name} and --yes, then run:`,
				command: rerun,
			},
			data: {
				option: "--database",
				database: name,
				digest: ask.digest,
				effects: ask.damage,
			},
		});
	}
	ctx.output.progress("This cannot be undone.");
	const typed = await ctx.prompts.text({
		option: "--database",
		hint: "<DATABASE>",
		message: `Type the database name to apply ${ask.changes}`,
		validate: (value) =>
			value === name ? undefined : `Type ${name} to confirm.`,
	});
	if (typed !== name) throw canceled();
};

const refuse = (
	refusals: MigrationRefusal[],
	shown: string,
	rerun: MigrationContext["rerun"],
): CliError =>
	new CliError({
		reason: "migration_blocked",
		message: "Can't migrate. The database needs a change made by hand.",
		rows: refusalRows(refusals),
		fix: {
			text: `Make the change in the database or in ${shown}, then run:`,
			command: rerun(),
		},
		data: {
			refusals: refusals.map((refusal) => ({
				table: refusal.table,
				column: refusal.column ?? null,
				reason: refusal.reason,
			})),
		},
	});

const quoteTable = (dialect: SqlDialect, table: string): string =>
	dialect === "postgres"
		? `"${table.replaceAll('"', '""')}"`
		: `\`${table.replaceAll("`", "``")}\``;

const isNonEmptyString = (value: unknown): value is string =>
	Object.prototype.toString.call(value) === "[object String]" && value !== "";

const liveDatabaseName = async (
	dialect: SqlDialect,
	query: QueryFn,
): Promise<string | null> => {
	const sql =
		dialect === "postgres"
			? "select current_database() as name"
			: "select database() as name";
	const name = (await query(sql).catch(() => null))?.rows[0]?.name;
	return isNonEmptyString(name) ? name : null;
};

const countRows = async (
	dialect: SqlDialect,
	query: QueryFn,
	table: string,
): Promise<number | null> => {
	if (table === "") return null;
	const result = await query(
		`select count(*) as n from ${quoteTable(dialect, table)}`,
	).catch(() => null);
	const n = Number(result?.rows[0]?.n);
	return Number.isFinite(n) ? n : null;
};

const damageOf = async (
	dialect: SqlDialect,
	query: QueryFn,
	refusals: MigrationRefusal[],
): Promise<Damage[]> => {
	const counts = new Map<string, number | null>();
	for (const table of new Set(refusals.map((refusal) => refusal.table))) {
		counts.set(table, await countRows(dialect, query, table));
	}
	return refusals.map((refusal) => ({
		table: refusal.table,
		column: refusal.column ?? null,
		reason: refusal.reason,
		rows: counts.get(refusal.table) ?? null,
	}));
};

const legacyProviderWarning = async (
	query: QueryFn,
	live: LiveSchema,
	tables: ReadonlySet<string>,
): Promise<Warning | null> => {
	const provider =
		live.dialect === "postgres" ? "provider::text" : "cast(provider as binary)";
	const scans = [
		"payment_attempts",
		"payment_receipts",
		"refunds",
		"payouts",
		"transactions",
	].flatMap((table) => {
		if (
			!tables.has(table) ||
			!live.tables
				.find((entry) => entry.name === table)
				?.columns.some((column) => column.name === "provider")
		)
			return [];
		return [`exists(select 1 from ${table} where ${provider} = 'DARAJA')`];
	});
	if (
		!scans.length ||
		!(await query("select 1 where " + scans.join(" or "))).rows.length
	)
		return null;
	return {
		reason: "legacy_provider_activity",
		message:
			"Senly preserves earlier Daraja records. Reconcile outstanding payments, refunds and payouts in Daraja before switching providers. The new provider cannot resume these requests or issue automatic refunds for earlier charges.",
	};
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
	const database = await openDatabase(loaded.instance.options.database, shown);
	const target = describeTarget(
		loaded.instance.options.database,
		database.dialect,
		loaded.envOrigins,
	);
	output.rows(targetRows(shown, database.dialect, target));
	const nonLocal = nonLocalWarning(
		target,
		command === "migrate" ? "migrate changes it." : "generate reads it.",
	);
	const warnings: Warning[] = [];
	if (nonLocal !== null) {
		if (output.json)
			warnings.push({ reason: "database_not_local", message: nonLocal });
		else output.warn(nonLocal);
	}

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

	const plan = async (query: QueryFn): Promise<T> => {
		const context = {
			query,
			dialect: database.dialect,
			loaded,
			rerun: rerun(),
		};
		await input.beforeDiff?.(context);
		const held = (await input.stepsBeforeDiff?.(context)) ?? [];
		if (held.length > 0) {
			const empty: MigrationPlan = {
				statements: [],
				refusals: [],
				session: [],
				upToDate: false,
			};
			return await fn({
				cwd,
				loaded,
				database,
				query,
				plan: empty,
				damage: [],
				databaseName: target.name ?? database.dialect,
				target,
				digest: effectsDigestOf(empty),
				next,
				rerun,
				warnings,
				held,
			});
		}
		const reading = output.spinner();
		reading.start("Reading the database…");
		let live: Awaited<ReturnType<typeof introspect>>;
		try {
			live = await introspect({
				dialect: database.dialect,
				query,
			});
		} catch (error) {
			reading.clear();
			throw connectionError(
				"Couldn't read the database.",
				error instanceof Error ? error : new Error(String(error)),
			);
		}
		reading.stop("Read the database");
		const scope = schemaScopeOf(loaded);
		const pending = await pendingSteps({
			...context,
			steps: MIGRATION_STEPS,
			...scope,
		});
		if (pending.includes(providerReferences)) {
			const warning = await legacyProviderWarning(
				query,
				live,
				scope.schemaTables,
			);
			if (warning) {
				if (output.json) warnings.push(warning);
				else output.warn(warning.message);
			}
		}
		const retiring = retiringFor(pending);
		const diff = (acceptDataLoss: boolean): MigrationPlan => {
			try {
				return diffSchema({
					schema: loaded.instance.$schema,
					live,
					dialect: database.dialect,
					acceptDataLoss,
					renames,
					...retiring,
				});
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
		};
		const cautious = diff(false);
		let planned = cautious;
		let damage: Damage[] = [];
		if (cautious.refusals.length > 0) {
			planned = diff(true);
			if (planned.refusals.length > 0) {
				throw refuse(planned.refusals, shown, rerun);
			}
			damage = await damageOf(database.dialect, query, cautious.refusals);
			if (input.dataLoss === "hold") {
				throw new CliError({
					reason: "confirmation_required",
					message: "Can't migrate without confirming data loss.",
					why: `${damageHeadline(damage)}. Nothing was changed.`,
					rows: damageRows(damage),
					fix: {
						text: "Review the changes and apply them with:",
						command: rerun(),
					},
					data: { option: "--database", effects: damage },
				});
			}
		}
		const digest = effectsDigestOf(planned);
		if (input.effectsDigest !== undefined && input.effectsDigest !== digest) {
			throw new CliError({
				reason: "effects_changed",
				message: `Can't ${command}. The changes moved since they were shown.`,
				rows: [
					["Expected", input.effectsDigest],
					["Now", digest],
					["State", "Nothing was changed."],
				],
				fix: {
					text: "Review the current changes, then run:",
					command: rerun(),
				},
				data: {
					expected: input.effectsDigest,
					digest,
					effects: effectsOf(planned),
				},
			});
		}
		const databaseName =
			(await liveDatabaseName(database.dialect, query)) ??
			target.name ??
			database.dialect;
		return await fn({
			cwd,
			loaded,
			database,
			query,
			plan: planned,
			damage,
			databaseName,
			target,
			digest,
			next,
			rerun,
			warnings,
			held,
		});
	};
	try {
		if (command !== "migrate") return await plan(database.query);
		let connected = false;
		try {
			return await database.withConnection((query) => {
				connected = true;
				return withMigrationLock(database.dialect, query, rerun(), () =>
					input.migrating
						? withMigratingRow(
								database.dialect,
								query,
								input.migrating,
								rerun(),
								() => plan(query),
							)
						: plan(query),
				);
			});
		} catch (error) {
			if (connected || error instanceof CliError) throw error;
			throw connectionError(
				"Couldn't connect to the database.",
				error instanceof Error ? error : new Error(String(error)),
			);
		}
	} finally {
		await database.close().catch(() => undefined);
	}
};
