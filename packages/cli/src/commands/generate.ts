import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";

import type { MigrationPlan } from "@senly/schema/engine";
import { defineCommand } from "citty";

import { sharedArgs } from "../core/flags";
import { createOutput } from "../core/output";
import { cli } from "../core/runner";
import type { SqlDialect } from "./database";
import { confirmChange, withMigrationPlan } from "./migration";

const DEFAULT_DIR = "senly/migrations";

/**
 * The plan as a SQL file, run top to bottom on one connection. MySQL trigger bodies contain `;`, so statements like that
 * sit in a `delimiter $$` block, as `generateTriggers` writes them.
 */
export const renderMigrationSQL = (
	plan: MigrationPlan,
	dialect: SqlDialect,
): string => {
	const lines = [
		`-- Senly schema migration for ${dialect === "postgres" ? "PostgreSQL" : "MySQL"}, from npx @senly/cli generate.`,
		"-- Run it top to bottom on one connection: the settings below apply to every statement after them.",
		"",
		...plan.session,
	];
	let delimited = false;
	for (const { sql } of plan.statements) {
		const body = sql.trimEnd();
		const needsDelimiter =
			dialect === "mysql" && body.slice(0, -1).includes(";");
		if (needsDelimiter !== delimited) {
			lines.push("", needsDelimiter ? "delimiter $$" : "delimiter ;");
			delimited = needsDelimiter;
		}
		lines.push("", needsDelimiter ? `${body}$$` : body);
	}
	if (delimited) lines.push("", "delimiter ;");
	return `${lines.join("\n")}\n`;
};

/** `--name`, or a name from what the plan touches: create_<table>, create_tables, update_<table> or update_schema. */
const slugFor = (plan: MigrationPlan, name: string | undefined): string => {
	if (name !== undefined) {
		const slug = name
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, "_")
			.replace(/^_+|_+$/g, "");
		if (slug !== "") return slug;
	}
	const changes = plan.statements.filter(
		(statement) => statement.kind !== "registry",
	);
	const tables = [...new Set(changes.map((statement) => statement.table))];
	const verb =
		changes.length > 0 &&
		changes.every((statement) => statement.kind === "create")
			? "create"
			: "update";
	return tables.length === 1 && tables[0]
		? `${verb}_${tables[0]}`
		: verb === "create"
			? "create_tables"
			: "update_schema";
};

export default defineCommand({
	meta: {
		name: "generate",
		description:
			"Write the SQL that updates your database to a migration file, without running it",
	},
	args: {
		...sharedArgs,
		out: {
			type: "string",
			description: `Folder for the migration, or a .sql file path (default: ${DEFAULT_DIR})`,
			valueHint: "path",
		},
		name: {
			type: "string",
			description: "Name for the file, e.g. add_invoices",
			valueHint: "name",
		},
		"accept-data-loss": {
			type: "boolean",
			description: "Include changes that delete or rewrite existing data",
			default: false,
		},
	},
	run: async ({ args }) => {
		const output = createOutput({ json: args.json });
		output.intro("Generate a migration");
		const passthrough = [
			...(args.out === undefined ? [] : ["--out", args.out]),
			...(args.name === undefined ? [] : ["--name", args.name]),
			...(args["accept-data-loss"] ? ["--accept-data-loss"] : []),
		];
		await withMigrationPlan(
			"generate",
			args,
			output,
			passthrough,
			async ({ cwd, database, plan, rerun }) => {
				if (plan.upToDate) {
					output.result({ file: null, statements: [], existing: false });
					output.outro("Already up to date");
					return;
				}

				const out = resolve(cwd, args.out ?? DEFAULT_DIR);
				// UTC, so files sort in the order they were generated whichever machine wrote them.
				const stamp = new Date().toISOString().replace(/\D/g, "").slice(0, 14);
				const path = out.endsWith(".sql")
					? out
					: join(out, `${stamp}_${slugFor(plan, args.name)}.sql`);
				const file = relative(cwd, path) || path;
				const content = renderMigrationSQL(plan, database.dialect);
				const before = await readFile(path, "utf8").catch(() => null);

				// Until the plan is applied, a re-run would plan the same SQL; point at the file already written instead.
				const candidates = out.endsWith(".sql")
					? [out]
					: (await readdir(out).catch(() => []))
							.toSorted()
							.flatMap((name) =>
								name.endsWith(".sql") ? [join(out, name)] : [],
							);
				for (const candidate of candidates) {
					if ((await readFile(candidate, "utf8").catch(() => null)) !== content)
						continue;
					const existing = relative(cwd, candidate) || candidate;
					output.result({
						file: existing,
						statements: plan.statements,
						existing: true,
					});
					output.outro(`Already generated: ${existing}`);
					return;
				}

				output.step("Migration file");
				output.diff(file, before, content);
				const ok = await confirmChange(
					output,
					args,
					`Write ${file}?`,
					rerun("--yes"),
				);
				if (!ok) {
					output.result({
						file: null,
						statements: plan.statements,
						existing: false,
					});
					return;
				}

				await mkdir(dirname(path), { recursive: true });
				await writeFile(path, content);
				output.note(
					`Apply it with your migration tool, or run\n${cli("migrate")} to apply the same changes.`,
					"Next",
				);
				output.result({ file, statements: plan.statements, existing: false });
				output.outro(`Migration written to ${file}`);
			},
		);
	},
});
