import type { PlannedStatement, QueryFn } from "@senly/schema/engine";

import { CliError, nextStep } from "../core/errors";
import { plain } from "../core/redact";
import { defineCommand } from "../framework/command";
import { t } from "../framework/schema";
import type { SqlDialect } from "./database";
import {
	changeCount,
	confirmChange,
	countChanges,
	effectsOf,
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
	const run = async (
		sql: string,
		table: string,
		inTransaction: boolean,
	): Promise<void> => {
		try {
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
	}
	if (transaction.length === 0) return;
	await run("begin", "", false);
	for (const statement of transaction)
		await run(statement.sql, statement.table, true);
	await run("commit", "", true);
};

export default defineCommand({
	name: "migrate",
	summary: "Apply billing file changes to the database",
	group: "Database",
	options: {
		yes: {
			type: "boolean",
			short: "y",
			summary: "Apply the changes without asking",
		},
		"dry-run": {
			type: "boolean",
			summary: "Show the changes without making them",
		},
		"accept-data-loss": {
			type: "boolean",
			summary: "Allow changes that delete or rewrite existing data",
		},
		rename: {
			type: "string",
			hint: "<VALUE>",
			summary: "Rename tables instead of refusing, written old=new,old2=new2",
		},
	},
	examples: [
		"migrate",
		"migrate --dry-run",
		"migrate --yes --accept-data-loss",
	],
	notes: [
		"Without --yes, a terminal asks before applying; any other mode fails with exit 2 and lists the changes.",
	],
	context: ["billing-file", "database"],
	result: t.object({
		migration: t.object({
			upToDate: t.boolean(),
			dryRun: t.boolean(),
			applied: t.integer("Changes applied"),
			statements: t.array(t.any(), "Planned SQL statements"),
		}),
		outcome: t.enum(["applied", "unchanged", "planned"]),
	}),
	run: async ({ options, cwd, output, prompts }) => {
		const passthrough = options["accept-data-loss"]
			? ["--accept-data-loss"]
			: [];
		return withMigrationPlan(
			"migrate",
			{
				cwd,
				config: options.config,
				output,
				acceptDataLoss: options["accept-data-loss"],
				rename: options.rename,
			},
			passthrough,
			async ({ database, query, plan, next, rerun }) => {
				const dryRun = options["dry-run"];
				const document = (applied: number) => ({
					upToDate: plan.upToDate,
					dryRun,
					applied,
					statements: plan.statements,
				});
				const steps = next.map((command) =>
					nextStep("Run the Better Auth migration", command),
				);
				if (plan.upToDate) {
					output.success("Database is up to date");
					return {
						json: { migration: document(0), outcome: "unchanged" },
						next: steps,
					};
				}

				renderPlan(output, plan);
				if (dryRun) {
					output.progress("Dry run. Nothing was changed.");
					return {
						json: { migration: document(0), outcome: "planned" },
						next: steps,
					};
				}
				const changes = changeCount(plan);
				await confirmChange(
					{ output, prompts, yes: options.yes },
					`Apply ${changes}?`,
					rerun("--yes"),
					effectsOf(plan),
				);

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
				};
			},
		);
	},
});
