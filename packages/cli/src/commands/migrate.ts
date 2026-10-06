import type { PlannedStatement, QueryFn } from "@senly/schema/engine";
import { defineCommand } from "citty";

import { CliError } from "../core/errors";
import { sharedArgs } from "../core/flags";
import { createOutput } from "../core/output";
import type { SqlDialect } from "./database";
import { confirmChange, renderPlan, withMigrationPlan } from "./migration";

// PostgreSQL can't use an enum label in the transaction that added it ("unsafe use of new value").
const ADD_ENUM_LABEL = /^alter\s+type\b.*\badd\s+value\b/is;

/**
 * PostgreSQL commits new enum labels first, then applies the rest in one transaction. MySQL commits each DDL statement on
 * its own, so it runs them in order. Either way the plan is recomputed from the live schema, so a re-run resumes.
 */
const apply = async (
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
		statement: PlannedStatement,
		inTransaction: boolean,
	): Promise<void> => {
		try {
			await query(statement.sql);
		} catch (error) {
			if (inTransaction) {
				// The statement's error is the one to report; a failed rollback just means the connection is gone too.
				await query("rollback").catch(() => undefined);
			}
			const cause = error instanceof Error ? error.message : String(error);
			const resume = `${saved} of ${statements.length} changes are in place; running migrate again continues from there.`;
			throw new CliError({
				code: "MIGRATION_FAILED",
				message: `Couldn't update ${statement.table || "the database"}`,
				why:
					saved === 0 && postgres
						? `${cause}. Nothing was changed.`
						: postgres
							? `${cause}. ${resume}`
							: `${cause}. MySQL saves each change as it runs, so ${resume}`,
				fix: `fix the error above, then run ${rerun}`,
			});
		}
	};

	for (const sql of session) await query(sql);
	for (const statement of autocommit) {
		await run(statement, false);
		saved++;
	}
	if (transaction.length === 0) return;
	await query("begin");
	for (const statement of transaction) await run(statement, true);
	await query("commit");
};

export default defineCommand({
	meta: {
		name: "migrate",
		description: "Update your database to match your billing schema",
	},
	args: {
		...sharedArgs,
		"dry-run": {
			type: "boolean",
			description: "Show the changes without making them",
			default: false,
		},
		"accept-data-loss": {
			type: "boolean",
			description: "Allow changes that delete or rewrite existing data",
			default: false,
		},
	},
	run: async ({ args }) => {
		const output = createOutput({ json: args.json });
		output.intro("Migrate your database");
		const passthrough = args["accept-data-loss"] ? ["--accept-data-loss"] : [];
		await withMigrationPlan(
			"migrate",
			args,
			output,
			passthrough,
			async ({ database, plan, next, rerun }) => {
				const dryRun = args["dry-run"];
				const summary = (applied: number) => ({
					upToDate: plan.upToDate,
					dryRun,
					applied,
					statements: plan.statements,
					next,
				});
				if (plan.upToDate) {
					output.result(summary(0));
					output.outro("Already up to date");
					return;
				}

				renderPlan(output, plan);
				if (dryRun) {
					output.result(summary(0));
					output.outro("Dry run: nothing was changed.");
					return;
				}
				const count = plan.statements.length;
				const ok = await confirmChange(
					output,
					args,
					`Apply ${count} ${count === 1 ? "change" : "changes"}?`,
					rerun("--yes"),
				);
				if (!ok) {
					output.result(summary(0));
					return;
				}

				const applying = output.spinner();
				applying.start(
					`Applying ${count} ${count === 1 ? "change" : "changes"}`,
				);
				await database
					.withConnection((query) =>
						apply(
							database.dialect,
							query,
							plan.session,
							plan.statements,
							rerun(),
						),
					)
					.catch((error: unknown) => {
						applying.error("Migration stopped");
						throw error;
					});
				applying.stop(`${count} ${count === 1 ? "change" : "changes"} applied`);
				output.result(summary(count));
				output.outro("Database updated");
			},
		);
	},
});
