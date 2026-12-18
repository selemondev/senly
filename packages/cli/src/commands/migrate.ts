import type { PlannedStatement, QueryFn } from "@senly/schema/engine";

import { reportCancel } from "../core/abort";
import { instanceSecret, type LoadedConfig } from "../core/config";
import { CliError, nextStep } from "../core/errors";
import { plain } from "../core/redact";
import { cli } from "../core/runner";
import { defineCommand } from "../framework/command";
import { t } from "../framework/schema";
import {
	pendingSteps,
	recordCreatedSteps,
	runPendingSteps,
	type StepRun,
	schemaTablesOf,
	stepsBeforeDiff,
	stepsWithoutTables,
} from "../migrations/run-steps";
import type { MigrationStep } from "../migrations/step";
import { MIGRATION_STEPS } from "../migrations/steps";
import type { SqlDialect } from "./database";
import {
	type BeforeDiff,
	changeCount,
	confirmDamage,
	countChanges,
	renderDamage,
	renderPlan,
	withMigrationPlan,
} from "./migration";

const ADD_ENUM_LABEL = /^alter\s+type\b.*\badd\s+value\b/is;

const stepRunFor = (
	query: QueryFn,
	dialect: SqlDialect,
	loaded: LoadedConfig,
	rerun: string,
): StepRun => ({
	query,
	dialect,
	steps: MIGRATION_STEPS,
	schemaTables: schemaTablesOf(loaded),
	rerun,
	instanceSecret: instanceSecret(process.env, loaded) ?? undefined,
});

export const migrationSteps = () => {
	const ran: string[] = [];
	const created: MigrationStep[] = [];
	let changed = false;
	const onWrite = (): void => {
		changed = true;
	};
	const stepRun = (
		query: QueryFn,
		dialect: SqlDialect,
		loaded: LoadedConfig,
		rerun: string,
	): StepRun => ({ ...stepRunFor(query, dialect, loaded, rerun), onWrite });
	return {
		ran,
		onWrite,
		stepRun,
		migrating: {
			target: MIGRATION_STEPS.at(-1)?.id ?? null,
			changed: () => changed,
		},
		beforeDiff: async ({
			query,
			dialect,
			loaded,
			rerun,
		}: BeforeDiff): Promise<void> => {
			const run = stepRun(query, dialect, loaded, rerun);
			created.push(...(await stepsWithoutTables(run, "before_diff")));
			ran.push(...(await runPendingSteps(run, "before_diff")));
		},
		afterDiff: async (run: StepRun): Promise<void> => {
			ran.push(...(await recordCreatedSteps(run, created)));
			ran.push(...(await runPendingSteps(run, "after_diff")));
		},
	};
};

export const applyPlan = async (
	dialect: SqlDialect,
	query: QueryFn,
	session: string[],
	statements: PlannedStatement[],
	rerun: string,
	onCommit: () => void = () => {},
): Promise<void> => {
	const postgres = dialect === "postgres";
	const autocommit = postgres
		? statements.filter((statement) => ADD_ENUM_LABEL.test(statement.sql))
		: statements;
	const transaction = postgres
		? statements.filter((statement) => !ADD_ENUM_LABEL.test(statement.sql))
		: [];
	let saved = 0;
	const committed: string[] = [];
	const autocommitSql = new Set(autocommit.map((statement) => statement.sql));
	const reportState = (running: boolean): void => {
		const rows = committed.map((sql): [string, string] => [
			"Committed",
			plain(sql).replace(/\s+/g, " ").trim(),
		]);
		if (committed.length === 0 && !running) return reportCancel(undefined);
		const known =
			committed.length === 0
				? "No statement was committed."
				: `${committed.length} of ${statements.length} changes were committed.`;
		reportCancel({
			state: running
				? `${known} The running statement may have committed too, so check with migrate.`
				: `${known} Run migrate again to continue.`,
			rows,
			fix: { text: "Check what remains with:", command: rerun },
			data: { applied: committed.length, total: statements.length },
		});
	};
	const run = async (
		sql: string,
		table: string,
		inTransaction: boolean,
	): Promise<void> => {
		try {
			reportState(sql === "commit" || autocommitSql.has(sql));
			await query(sql);
		} catch (error) {
			if (inTransaction) {
				const rolledBack = await query("rollback").then(
					() => true,
					() => false,
				);
				if (sql === "commit" && !rolledBack) onCommit();
			}
			const cause = plain(
				error instanceof Error ? error.message : String(error),
			);
			const resume = `${saved} of ${statements.length} changes are in place; running migrate again continues from there.`;
			throw new CliError({
				reason: "migration_failed",
				message: `Failed to update ${table || "the database"}.`,
				rows: [
					["Cause", cause],
					[
						"State",
						saved === 0
							? "Nothing was changed."
							: postgres
								? resume
								: `MySQL saves each change as it runs, so ${resume}`,
					],
				],
				fix: { text: "Fix the error above, then run:", command: rerun },
				data: { applied: saved, total: statements.length },
			});
		}
	};

	for (const sql of session) await run(sql, "", false);
	for (const statement of autocommit) {
		await run(statement.sql, statement.table, false);
		onCommit();
		saved++;
		committed.push(statement.sql);
		reportState(false);
	}
	if (transaction.length === 0) return;
	await run("begin", "", false);
	for (const statement of transaction)
		await run(statement.sql, statement.table, true);
	await run("commit", "", true);
	onCommit();
	committed.push(...transaction.map((statement) => statement.sql));
	reportState(false);
};

export default defineCommand({
	name: "migrate",
	summary: "Apply billing file changes to the database",
	group: "Database",
	options: {
		"dry-run": {
			type: "boolean",
			summary: "Show the changes without making them",
		},
		verbose: {
			type: "boolean",
			summary: "Print every SQL statement instead of one line per table",
		},
		database: {
			type: "string",
			hint: "<DATABASE>",
			summary:
				"Confirm changes that drop or rewrite data by naming the database",
		},
		yes: {
			type: "boolean",
			short: "y",
			summary: "Confirm changes that drop or rewrite data, with --database",
		},
		"effects-digest": {
			type: "string",
			hint: "<DIGEST>",
			summary: "Fail if the changes differ from the ones that were shown",
		},
		rename: {
			type: "string",
			hint: "<VALUE>",
			summary: "Rename tables instead of refusing, written old=new,old2=new2",
		},
	},
	examples: [
		"npx @senly/cli migrate",
		"npx @senly/cli migrate --dry-run",
		"npx @senly/cli migrate --dry-run --verbose",
		"npx @senly/cli migrate --database app --yes --effects-digest 1a2b3c4d5e6f7a8b",
	],
	notes: [
		"Changes that only add tables, columns or indexes run without a question.",
		"Changes that drop or rewrite data list each table and column with its row count. A terminal asks for the database name; any other mode needs --database <name> --yes and fails with exit 2 until both are given.",
	],
	context: ["billing-file", "database"],
	result: t.object({
		migration: t.object({
			upToDate: t.boolean(),
			dryRun: t.boolean(),
			applied: t.integer("Changes applied"),
			statements: t.array(t.any(), "Planned SQL statements"),
			damage: t.array(t.any(), "Changes that drop or rewrite data"),
			effectsDigest: t.string("Digest of the planned statements"),
			steps: t.array(
				t.string(),
				"Ids of the migration steps run, or pending on a dry run",
			),
		}),
		outcome: t.enum(["applied", "unchanged", "planned"]),
	}),
	run: async ({ options, cwd, output, prompts }) => {
		const dryRun = options["dry-run"];
		const steps = migrationSteps();
		const { ran } = steps;
		return withMigrationPlan(
			"migrate",
			{
				cwd,
				config: options.config,
				output,
				dataLoss: "include",
				rename: options.rename,
				effectsDigest: options["effects-digest"],
				migrating: dryRun ? undefined : steps.migrating,
				beforeDiff: dryRun ? undefined : steps.beforeDiff,
				stepsBeforeDiff: dryRun
					? ({ query, dialect, loaded, rerun }) =>
							stepsBeforeDiff(stepRunFor(query, dialect, loaded, rerun))
					: undefined,
			},
			[],
			async ({
				database,
				loaded,
				query,
				plan,
				damage,
				databaseName,
				digest,
				next,
				rerun,
				warnings,
				held,
			}) => {
				const run = steps.stepRun(query, database.dialect, loaded, rerun());
				const pending = dryRun
					? (await pendingSteps(run)).map((step) => step.id)
					: [];
				const document = (applied: number) => ({
					upToDate: plan.upToDate,
					dryRun,
					applied,
					statements: plan.statements,
					damage,
					effectsDigest: digest,
					steps: dryRun ? pending : ran,
				});
				const betterAuth = next.map((command) =>
					nextStep("Run the Better Auth migration", command),
				);
				const runAfterDiff = async () => {
					await steps.afterDiff(run);
					if (options.verbose)
						for (const id of ran) output.receipt("Ran step", id);
					else if (ran.length > 0)
						output.receipt(
							"Ran",
							`${ran.length} migration ${ran.length === 1 ? "step" : "steps"}`,
						);
				};
				if (plan.upToDate && !(dryRun && pending.length > 0)) {
					if (!dryRun) await runAfterDiff();
					if (ran.length === 0) output.success("Database is up to date");
					return {
						json: {
							migration: document(0),
							outcome: ran.length === 0 ? "unchanged" : "applied",
						},
						next: betterAuth,
						warnings,
					};
				}

				if (!plan.upToDate && held.length === 0) {
					if (output.mode.interactive) renderDamage(output, damage);
					renderPlan(output, plan, options.verbose);
					if (!output.mode.interactive) renderDamage(output, damage);
					output.rows([["Effects digest", digest]]);
				}
				if (dryRun) {
					if (pending.length > 0)
						output.rows([["Pending steps", pending.join(", ")]]);
					if (held.length > 0)
						output.note(
							`${held.join(", ")} changes the tables before the other changes are planned. Run ${cli("migrate")} to apply it, then ${cli("migrate", "--dry-run")} to see what remains.`,
							"Pending steps",
						);
					output.progress("Dry run. Nothing was changed.");
					if (
						output.mode.interactive &&
						held.length === 0 &&
						pending.length === 0 &&
						!plan.upToDate
					) {
						betterAuth.unshift(
							nextStep(
								"Apply this schema plan",
								rerun("--effects-digest", digest),
							),
						);
					}
					return {
						json: { migration: document(0), outcome: "planned" },
						next: betterAuth,
						warnings,
					};
				}
				const changes = changeCount(plan);
				if (damage.length > 0) {
					await confirmDamage(
						{ output, prompts, yes: options.yes, database: options.database },
						{ name: databaseName, damage, digest, changes, rerun },
					);
				}

				const applying = output.spinner();
				applying.start(`Applying ${changes}…`);
				try {
					await applyPlan(
						database.dialect,
						query,
						plan.session,
						plan.statements,
						rerun(),
						steps.onWrite,
					);
				} catch (error) {
					applying.error("Migration stopped");
					throw error;
				}
				applying.clear();
				output.receipt("Applied", changes);
				await runAfterDiff();
				return {
					json: {
						migration: document(countChanges(plan)),
						outcome: "applied",
					},
					next: betterAuth,
					warnings,
				};
			},
		);
	},
});
