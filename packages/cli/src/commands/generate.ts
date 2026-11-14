import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";

import type { MigrationPlan } from "@senly/schema/engine";

import { nextStep } from "../core/errors";
import { cli } from "../core/runner";
import { defineCommand } from "../framework/command";
import { t } from "../framework/schema";
import type { SqlDialect } from "./database";
import { confirmChange, withMigrationPlan } from "./migration";

const DEFAULT_DIR = "senly/migrations";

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
	name: "generate",
	summary: "Write billing file changes to a migration file",
	group: "Database",
	options: {
		out: {
			type: "string",
			hint: "<PATH>",
			summary: `Set the migration folder or .sql file (default ${DEFAULT_DIR})`,
		},
		name: {
			type: "string",
			hint: "<NAME>",
			summary: "Set the file name, such as add_invoices",
		},
		yes: {
			type: "boolean",
			short: "y",
			summary: "Write the file without asking",
		},
		"accept-data-loss": {
			type: "boolean",
			summary: "Include changes that delete or rewrite existing data",
		},
		rename: {
			type: "string",
			hint: "<VALUE>",
			summary: "Rename tables instead of refusing, written old=new,old2=new2",
		},
	},
	examples: [
		"generate",
		"generate --name add_invoices --yes",
		"generate --out senly/migrations/init.sql --yes",
	],
	notes: [
		"Prints the migration file path on stdout. Without --yes, a terminal asks before writing; any other mode fails with exit 2.",
	],
	context: ["billing-file", "database"],
	result: t.object({
		migration: t.object({
			path: t.nullable(t.string("Migration file path")),
			statements: t.array(t.any(), "Planned SQL statements"),
		}),
		outcome: t.enum(["created", "unchanged"]),
	}),
	run: async ({ options, cwd, output, prompts }) => {
		const passthrough = [
			...(options.out === undefined ? [] : ["--out", options.out]),
			...(options.name === undefined ? [] : ["--name", options.name]),
			...(options["accept-data-loss"] ? ["--accept-data-loss"] : []),
		];
		return withMigrationPlan(
			"generate",
			{
				cwd,
				config: options.config,
				output,
				acceptDataLoss: options["accept-data-loss"],
				rename: options.rename,
			},
			passthrough,
			async ({ database, plan, rerun }) => {
				if (plan.upToDate) {
					output.success("Database is up to date");
					return {
						json: {
							migration: { path: null, statements: [] },
							outcome: "unchanged",
						},
					};
				}

				const out = resolve(cwd, options.out ?? DEFAULT_DIR);
				const stamp = new Date().toISOString().replace(/\D/g, "").slice(0, 14);
				const path = out.endsWith(".sql")
					? out
					: join(out, `${stamp}_${slugFor(plan, options.name)}.sql`);
				const file = relative(cwd, path) || path;
				const content = renderMigrationSQL(plan, database.dialect);
				const before = await readFile(path, "utf8").catch(() => null);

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
					output.rows([["Already written", existing]], "ok");
					return {
						json: {
							migration: { path: existing, statements: plan.statements },
							outcome: "unchanged",
						},
						text: existing,
					};
				}

				output.diff(file, before, content);
				await confirmChange(
					{ output, prompts, yes: options.yes },
					`Write ${file}?`,
					rerun("--yes"),
					[file],
				);

				await mkdir(dirname(path), { recursive: true });
				await writeFile(path, content);
				output.receipt("Created", file);
				return {
					json: {
						migration: { path: file, statements: plan.statements },
						outcome: "created",
					},
					text: file,
					next: [nextStep("Apply the same changes", cli("migrate"))],
				};
			},
		);
	},
});
