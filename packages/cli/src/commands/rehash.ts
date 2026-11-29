import { relative, resolve } from "node:path";

import { discoverConfig, instanceSecret } from "../core/config";
import {
	describeTarget,
	nonLocalWarning,
	targetRows,
} from "../core/database-target";
import { CliError } from "../core/errors";
import { plain } from "../core/redact";
import { cli, quote } from "../core/runner";
import { defineCommand, type Warning } from "../framework/command";
import { t } from "../framework/schema";
import { PAYMENT_METHODS, rehashPayers } from "../migrations/payer-hash";
import {
	missingInstanceSecret,
	withReadCommitted,
} from "../migrations/run-steps";
import { tableExists } from "../migrations/tables";
import { openDatabase } from "./database";
import { withMigrationLock } from "./migration-lock";

export default defineCommand({
	name: "rehash",
	summary: "Recompute payer hashes after the instance secret changes",
	group: "Database",
	context: ["billing-file", "database"],
	examples: ["npx @senly/cli rehash"],
	notes: [
		"Payment methods store a hash of the payer keyed by SENLY_SECRET. Run rehash after changing that secret, once every server runs with the new one.",
		"It reads the payment methods 1,000 at a time and rewrites only the hashes that differ, so running it again after a stop continues where it left off.",
	],
	result: t.object({
		rehash: t.object({
			rehashed: t.integer("Payment methods whose payer hash was rewritten"),
		}),
	}),
	run: async ({ options, cwd, output }) => {
		const root = resolve(cwd);
		const rerun = cli(
			"rehash",
			...(root === process.cwd() ? [] : ["--cwd", quote(root)]),
			...(options.config === undefined
				? []
				: ["--config", quote(options.config)]),
		);
		const loaded = await discoverConfig({ cwd: root, config: options.config });
		const secret = instanceSecret(process.env, loaded);
		if (secret === null)
			throw missingInstanceSecret(rerun, "hash payment method payers");
		const shown = relative(root, loaded.path) || loaded.path;
		const database = await openDatabase(
			loaded.instance.options.database,
			shown,
		);
		const target = describeTarget(
			loaded.instance.options.database,
			database.dialect,
			loaded.envOrigins,
		);
		output.rows(targetRows(shown, database.dialect, target));
		const warnings: Warning[] = [];
		const nonLocal = nonLocalWarning(target, "rehash changes it.");
		if (nonLocal !== null) {
			if (output.json)
				warnings.push({ reason: "database_not_local", message: nonLocal });
			else output.warn(nonLocal);
		}
		const { dialect } = database;
		try {
			const rehashed = await database.withConnection((query) =>
				withMigrationLock(dialect, query, rerun, async () =>
					(await tableExists(query, dialect, PAYMENT_METHODS))
						? withReadCommitted({ query, dialect }, () =>
								rehashPayers({ query, dialect }, secret),
							)
						: 0,
				),
			);
			output.success(
				`Rewrote the payer hash of ${rehashed} payment method${rehashed === 1 ? "" : "s"}.`,
			);
			return { json: { rehash: { rehashed } }, warnings };
		} catch (error) {
			if (error instanceof CliError) throw error;
			throw new CliError({
				reason: "migration_failed",
				message: "Failed to rehash the payment methods.",
				rows: [
					[
						"Cause",
						plain(error instanceof Error ? error.message : String(error)),
					],
					[
						"State",
						"Every rewritten hash is saved; running rehash again continues from there.",
					],
				],
				fix: { text: "Fix the error above, then run:", command: rerun },
			});
		} finally {
			await database.close().catch(() => undefined);
		}
	},
});
