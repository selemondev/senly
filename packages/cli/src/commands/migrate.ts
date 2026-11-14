import type { PlannedStatement, QueryFn } from "@senly/schema/engine";

import { reportCancel } from "../core/abort";
import { CliError, nextStep } from "../core/errors";
import { plain } from "../core/redact";
import { defineCommand } from "../framework/command";
import { t } from "../framework/schema";
import type { SqlDialect } from "./database";
import {
	changeCount,
	confirmDamage,
	countChanges,
	renderDamage,
	renderPlan,
	withMigrationPlan,
} from "./migration";

const ADD_ENUM_LABEL = /^alter\s+type\b.*\badd\s+value\b/is;

export const applyPlan = async (
	dialect: SqlDialect,
	query: QueryFn,
	session: string[],
	statements: PlannedStatement[],
	rerun: string,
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
				await query("rollback").catch(() => undefined);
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
		saved++;
		committed.push(statement.sql);
		reportState(false);
	}
	if (transaction.length === 0) return;
	await run("begin", "", false);
	for (const statement of transaction)
		await run(statement.sql, statement.table, true);
	await run("commit", "", true);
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
		}),
		outcome: t.enum(["applied", "unchanged", "planned"]),
	}),
	run: async ({ options, cwd, output, prompts }) =>
		withMigrationPlan(
			"migrate",
			{
				cwd,
				config: options.config,
				output,
				dataLoss: "include",
				rename: options.rename,
				effectsDigest: options["effects-digest"],
			},
			[],
			async ({
				database,
				query,
				plan,
				damage,
				databaseName,
				digest,
				next,
				rerun,
				warnings,
			}) => {
				const dryRun = options["dry-run"];
				const document = (applied: number) => ({
					upToDate: plan.upToDate,
					dryRun,
					applied,
					statements: plan.statements,
					damage,
					effectsDigest: digest,
				});
				const steps = next.map((command) =>
					nextStep("Run the Better Auth migration", command),
				);
				if (plan.upToDate) {
					output.success("Database is up to date");
					return {
						json: { migration: document(0), outcome: "unchanged" },
						next: steps,
						warnings,
					};
				}

				renderPlan(output, plan);
				renderDamage(output, damage);
				output.rows([["Effects digest", digest]]);
				if (dryRun) {
					output.progress("Dry run. Nothing was changed.");
					return {
						json: { migration: document(0), outcome: "planned" },
						next: steps,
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
				await applyPlan(
					database.dialect,
					query,
					plan.session,
					plan.statements,
					rerun(),
				).catch((error: unknown) => {
					applying.error("Migration stopped");
					throw error;
				});
				applying.clear();
				output.receipt("Applied", changes);
				return {
					json: {
						migration: document(countChanges(plan)),
						outcome: "applied",
					},
					next: steps,
					warnings,
				};
			},
		),
});
