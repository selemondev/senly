import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";

import type { MigrationPlan } from "@senly/schema/engine";

import { confirmDestructive } from "../core/confirm";
import { nextStep } from "../core/errors";
import { cli, quote } from "../core/runner";
import { defineCommand, type Warning } from "../framework/command";
import { t } from "../framework/schema";
import {
	pendingSteps,
	schemaTablesOf,
	stepsBeforeDiff,
} from "../migrations/run-steps";
import { MIGRATION_STEPS } from "../migrations/steps";
import type { SqlDialect } from "./database";
import {
	damageHeadline,
	renderDamage,
	renderPreview,
	withMigrationPlan,
} from "./migration";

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
		output: {
			type: "string",
			short: "o",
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
			summary: "Replace an existing migration file without asking",
		},
		rename: {
			type: "string",
			hint: "<VALUE>",
			summary: "Rename tables instead of refusing, written old=new,old2=new2",
		},
	},
	examples: [
		"npx @senly/cli generate",
		"npx @senly/cli generate --name add_invoices --yes",
		"npx @senly/cli generate --output senly/migrations/init.sql --yes",
	],
	notes: [
		"Prints the migration file path on stdout. Replacing an existing file asks first; any other mode needs --yes.",
		"Changes that drop or rewrite data are written to the file with a warning that lists each table and column.",
	],
	context: ["billing-file", "database"],
	result: t.object({
		migration: t.object({
			path: t.nullable(t.string("Migration file path")),
			statements: t.array(t.any(), "Planned SQL statements"),
			steps: t.array(
				t.string(),
				"Ids of the migration steps left out of the file; migrate runs them",
			),
		}),
		outcome: t.enum(["created", "unchanged", "pending"]),
	}),
	run: async ({ options, cwd, output, prompts }) => {
		const passthrough = [
			...(options.output === undefined ? [] : ["--output", options.output]),
			...(options.name === undefined ? [] : ["--name", options.name]),
		];
		return withMigrationPlan(
			"generate",
			{
				cwd,
				config: options.config,
				output,
				dataLoss: "include",
				rename: options.rename,
				stepsBeforeDiff: ({ query, dialect, loaded, rerun }) =>
					stepsBeforeDiff({
						query,
						dialect,
						steps: MIGRATION_STEPS,
						rerun,
						schemaTables: schemaTablesOf(loaded),
					}),
			},
			passthrough,
			async ({
				database,
				loaded,
				query,
				plan,
				damage,
				rerun,
				warnings,
				held,
			}) => {
				if (held.length > 0) {
					output.rows([["Pending steps", held.join(", ")]]);
					output.note(
						`${held.join(", ")} changes the tables before the other changes are planned. ${cli("migrate")} applies it together with every other change; ${cli("generate")} writes SQL again once it has run.`,
						"Pending steps",
					);
					return {
						json: {
							migration: { path: null, statements: [], steps: held },
							outcome: "pending",
						},
						next: [nextStep("Run the pending steps", cli("migrate"))],
						warnings,
					};
				}
				if (plan.upToDate) {
					output.success("Database is up to date");
					return {
						json: {
							migration: { path: null, statements: [], steps: [] },
							outcome: "unchanged",
						},
						warnings,
					};
				}
				const steps = (
					await pendingSteps({
						query,
						dialect: database.dialect,
						steps: MIGRATION_STEPS,
						rerun: rerun(),
						schemaTables: schemaTablesOf(loaded),
					})
				).map((step) => step.id);
				const notices: Warning[] = [
					...warnings,
					...steps.map((id) => ({
						reason: "migration_step_pending",
						message: `Migration step ${id} isn't in the SQL file. It runs only through ${cli("migrate")}.`,
					})),
				];
				if (damage.length > 0) {
					if (output.json) {
						notices.push({
							reason: "data_loss",
							message: damageHeadline(damage),
						});
					} else renderDamage(output, damage);
				}

				const out = resolve(cwd, options.output ?? DEFAULT_DIR);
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
							migration: {
								path: existing,
								statements: plan.statements,
								steps,
							},
							outcome: "unchanged",
						},
						text: existing,
						warnings: notices,
					};
				}

				if (output.mode.interactive) {
					renderPreview(output, plan);
					output.rows([["SQL file", file]]);
					output.info(
						"Review the SQL before applying it. This command leaves the database unchanged.",
					);
				}
				if (!output.mode.interactive || output.mode.debug || before !== null)
					output.diff(file, before, content);
				if (before !== null) {
					await confirmDestructive(
						{ output, prompts, yes: options.yes },
						{
							action: `replace ${file}`,
							question: `Replace ${file}?`,
							rerun: rerun("--yes"),
							effects: [file],
						},
					);
				}

				await mkdir(dirname(path), { recursive: true });
				await writeFile(path, content);
				output.receipt(before === null ? "Created" : "Replaced", file);
				return {
					json: {
						migration: { path: file, statements: plan.statements, steps },
						outcome: "created",
					},
					text: file,
					next: output.mode.interactive
						? [
								nextStep(
									"Preview database changes",
									cli(
										"migrate",
										"--dry-run",
										...(options.cwd ? ["--cwd", quote(cwd)] : []),
										...(options.config
											? ["--config", quote(options.config)]
											: []),
										...(options.rename
											? ["--rename", quote(options.rename)]
											: []),
									),
								),
							]
						: [nextStep("Apply the same changes", cli("migrate"))],
					warnings: notices,
				};
			},
		);
	},
});
