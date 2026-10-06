import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";

import { confirm, isCancel, multiselect, select, text } from "@clack/prompts";
import { defineCommand } from "citty";

import { CANDIDATES } from "../../core/config";
import { CliError, EXIT } from "../../core/errors";
import { run } from "../../core/exec";
import { sharedArgs } from "../../core/flags";
import { createOutput } from "../../core/output";
import {
	detectProject,
	exists,
	type FrameworkId,
	runCommand,
} from "../../core/project";
import {
	AGENT_IDS,
	AGENT_LABELS,
	type AgentId,
	detectAgents,
	isAgentId,
	readSavedAgents,
} from "../agents/targets";
import { applyPlan } from "../migrate";
import { renderPlan, withMigrationPlan } from "../migration";
import { detectDatabase, detectRedis } from "./detect-stack";
import { databaseUrlPlaceholder, type EnvAnswers, maskEnv } from "./env";
import {
	type FileStatus,
	inspectBilling,
	planInit,
	readDependencies,
	renderTree,
} from "./plan";
import {
	DATABASE_IDS,
	DATABASE_LABELS,
	type DatabaseId,
	isDatabaseId,
	isRedisId,
	REDIS_IDS,
	REDIS_LABELS,
	type RedisId,
} from "./stack";
import { FRAMEWORK_LABELS, TEMPLATES } from "./templates";

const BASE_PATH = "/api/billing";

const STATUS_LABELS: Record<FileStatus, string> = {
	create: "new",
	update: "edit",
	unchanged: "no changes",
	manual: "add by hand",
};

const NOT_DETECTED = "not detected";

const isFramework = (value: string): value is FrameworkId =>
	Object.hasOwn(TEMPLATES, value);

/** Throws when the user cancels a prompt (Ctrl+C or Esc); `rerun` is the fix line, `why` says what was left alone. */
const answer = <T>(
	value: T,
	rerun: string,
	why = "Nothing was written.",
): Exclude<T, symbol> => {
	if (isCancel(value)) {
		throw new CliError({
			code: "CANCELLED",
			message: "Setup cancelled",
			why,
			fix: rerun,
			exit: EXIT.refused,
		});
	}
	// SAFETY: the cancel symbol is the only symbol a clack prompt resolves to, and isCancel ruled it out.
	return value as Exclude<T, symbol>;
};

/** `--agents claude,codex` as ids; an empty value means no agents. */
const parseAgents = (value: string, fix: string): AgentId[] => {
	const ids = [
		...new Set(
			value
				.split(",")
				.map((id) => id.trim())
				.filter((id) => id !== ""),
		),
	];
	const unknown = ids.filter((id) => !isAgentId(id));
	if (unknown.length > 0) {
		throw new CliError({
			code: "UNKNOWN_AGENT",
			message: `Unknown agent: ${unknown.join(", ")}`,
			why: `--agents takes a comma-separated list of: ${AGENT_IDS.join(", ")}.`,
			fix,
			exit: EXIT.usage,
		});
	}
	return ids.filter(isAgentId);
};

interface MigrateReport {
	ran: boolean;
	statements: number;
	upToDate: boolean;
}

interface Migrated {
	/** Null when the migration didn't run: no URL, --no-migrate, declined, or the billing file doesn't load yet. */
	report: MigrateReport | null;
	/** Steps migrate leaves to the user, such as Better Auth's own migration. */
	next: string[];
}

export default defineCommand({
	meta: {
		name: "init",
		description:
			"Add Senly billing to this app: billing file, route, env and packages",
	},
	args: {
		...sharedArgs,
		framework: {
			type: "string",
			description: `Framework to set up (${Object.keys(TEMPLATES).join(", ")})`,
			valueHint: "id",
		},
		database: {
			type: "string",
			description: `Database the billing file connects to (${DATABASE_IDS.join(", ")})`,
			valueHint: "id",
		},
		redis: {
			type: "string",
			description: `Redis client the billing file uses (${REDIS_IDS.join(", ")})`,
			valueHint: "id",
		},
		agents: {
			type: "string",
			description: `Coding agents to teach Senly, comma-separated (${AGENT_IDS.join(", ")})`,
			valueHint: "ids",
		},
		tunnel: {
			type: "boolean",
			description: "Add the dev tunnel so payment callbacks reach your machine",
			default: false,
		},
		install: {
			type: "boolean",
			description: "Install the Senly packages with your package manager",
			negativeDescription: "Write the files only and print the install command",
			default: true,
		},
		migrate: {
			type: "boolean",
			description: "Create the billing tables when DATABASE_URL is set",
			negativeDescription:
				"Leave the database alone and print the migrate command",
			default: true,
		},
	},
	run: async ({ args }) => {
		const output = createOutput({ json: args.json });
		const cwd = resolve(args.cwd ?? process.cwd());
		const interactive =
			!args.json &&
			!args.yes &&
			process.stdin.isTTY === true &&
			process.stdout.isTTY === true;
		output.intro("Set up Senly billing");
		const project = await detectProject(cwd);
		const cli = (argv: string[]) =>
			runCommand(project.packageManager, "@senly/cli", argv).join(" ");

		if (args.database !== undefined && !isDatabaseId(args.database)) {
			throw new CliError({
				code: "UNKNOWN_DATABASE",
				message: `Unknown database: ${args.database}`,
				why: `--database takes one of: ${DATABASE_IDS.join(", ")}.`,
				fix: cli(["init", "--database", "postgres"]),
				exit: EXIT.usage,
			});
		}
		if (args.redis !== undefined && !isRedisId(args.redis)) {
			throw new CliError({
				code: "UNKNOWN_REDIS",
				message: `Unknown Redis client: ${args.redis}`,
				why: `--redis takes one of: ${REDIS_IDS.join(", ")}.`,
				fix: cli(["init", "--redis", "ioredis"]),
				exit: EXIT.usage,
			});
		}
		const flaggedAgents =
			args.agents === undefined
				? undefined
				: parseAgents(args.agents, cli(["init", "--agents", "claude,codex"]));

		const dependencies = await readDependencies(cwd);
		const detected = {
			database: detectDatabase({
				dependencies,
				databaseUrl: project.env.DATABASE_URL,
			}),
			redis: detectRedis(dependencies),
			agents: detectAgents(cwd),
		};
		const found: [string, string][] = [
			[
				"Framework",
				project.framework === null
					? NOT_DETECTED
					: FRAMEWORK_LABELS[project.framework],
			],
			["Package manager", project.packageManager],
			["Language", project.typescript ? "TypeScript" : "JavaScript"],
			[
				"Database",
				detected.database === null
					? NOT_DETECTED
					: DATABASE_LABELS[detected.database],
			],
			[
				"Redis client",
				detected.redis === null ? NOT_DETECTED : REDIS_LABELS[detected.redis],
			],
			[
				"Agent files",
				detected.agents.length === 0
					? NOT_DETECTED
					: detected.agents.map((id) => AGENT_LABELS[id]).join(", "),
			],
		];
		output.note(
			found.map(([label, value]) => `${label.padEnd(15)}  ${value}`).join("\n"),
			"Detected",
		);

		let framework: FrameworkId;
		if (args.framework !== undefined) {
			if (!isFramework(args.framework)) {
				throw new CliError({
					code: "UNKNOWN_FRAMEWORK",
					message: `Unknown framework: ${args.framework}`,
					why: `--framework takes one of: ${Object.keys(TEMPLATES).join(", ")}.`,
					fix: cli(["init", "--framework", "next"]),
					exit: EXIT.usage,
				});
			}
			framework = args.framework;
		} else if (project.framework !== null) {
			framework = project.framework;
		} else if (interactive) {
			framework = answer(
				await select<FrameworkId>({
					message: "Which framework does this app use?",
					options: Object.entries(FRAMEWORK_LABELS).flatMap(([value, label]) =>
						isFramework(value) ? [{ value, label }] : [],
					),
					initialValue: project.packageManager === "bun" ? "bun" : "node",
				}),
				cli(["init"]),
			);
		} else {
			throw new CliError({
				code: "FRAMEWORK_UNKNOWN",
				message: "Couldn't tell which framework this app uses",
				why: "None of the supported frameworks is in package.json.",
				fix: cli(["init", "--framework", "hono", "--yes"]),
				exit: EXIT.usage,
			});
		}
		const rerun = cli(["init", "--framework", framework]);
		const answers: EnvAnswers = {};

		let database: DatabaseId;
		if (args.database !== undefined && isDatabaseId(args.database)) {
			database = args.database;
		} else if (detected.database !== null) {
			database = detected.database;
		} else if (interactive) {
			database = answer(
				await select<DatabaseId>({
					message: "Which database does this app use?",
					options: DATABASE_IDS.map((value) => ({
						value,
						label: DATABASE_LABELS[value],
					})),
					initialValue: "postgres",
				}),
				rerun,
			);
		} else {
			database = "postgres";
		}
		if (interactive && !("DATABASE_URL" in project.env)) {
			answers.databaseUrl = answer(
				await text({
					message: "Database URL (leave empty to set it later)",
					placeholder: databaseUrlPlaceholder(database),
					defaultValue: "",
				}),
				rerun,
			);
		}

		let redis: RedisId;
		if (args.redis !== undefined && isRedisId(args.redis)) {
			redis = args.redis;
		} else if (detected.redis !== null) {
			redis = detected.redis;
		} else if (interactive) {
			redis = answer(
				await select<RedisId>({
					message: "Which Redis client should billing use?",
					options: REDIS_IDS.map((value) => ({
						value,
						label: REDIS_LABELS[value],
					})),
					initialValue: "ioredis",
				}),
				rerun,
			);
		} else {
			redis = "ioredis";
		}

		const config =
			args.config === undefined
				? undefined
				: relative(cwd, resolve(cwd, args.config)).split(sep).join("/");
		const { existing } = await inspectBilling({
			project,
			framework,
			basePath: BASE_PATH,
			tunnel: false,
			database,
			redis,
			config,
		});
		let tunnel =
			args.tunnel || (existing?.source.includes("cloudflare(") ?? false);
		if (interactive) {
			if (!("DARAJA_CONSUMER_KEY" in project.env)) {
				answers.consumerKey = answer(
					await text({
						message:
							"Payment provider sandbox consumer key (leave empty to skip)",
						defaultValue: "",
					}),
					rerun,
				);
			}
			if (answers.consumerKey && !("DARAJA_CONSUMER_SECRET" in project.env)) {
				answers.consumerSecret = answer(
					await text({ message: "Sandbox consumer secret", defaultValue: "" }),
					rerun,
				);
			}
			if (!tunnel) {
				tunnel = answer(
					await confirm({
						message:
							"Add the dev tunnel? It gives payment callbacks a public URL to your machine.",
						initialValue: false,
					}),
					rerun,
				);
			}
		}

		let agents: AgentId[];
		if (flaggedAgents !== undefined) {
			agents = flaggedAgents;
		} else {
			const saved = await readSavedAgents(cwd);
			const defaults = AGENT_IDS.filter(
				(id) => detected.agents.includes(id) || saved.includes(id),
			);
			agents = interactive
				? answer(
						await multiselect<AgentId>({
							message: "Which coding agents should know about Senly?",
							options: AGENT_IDS.map((value) => ({
								value,
								label: AGENT_LABELS[value],
							})),
							initialValues: defaults,
							required: false,
						}),
						rerun,
					)
				: defaults;
		}

		const plan = await planInit({
			project,
			framework,
			basePath: BASE_PATH,
			tunnel,
			database,
			redis,
			answers,
			agents,
			config,
		});
		const writes = plan.files.filter(
			(file) => file.status === "create" || file.status === "update",
		);
		const manual = plan.files.filter((file) => file.status === "manual");
		const envChanged = plan.env.added.length > 0;
		const install = args.install ? plan.install.packages : [];
		const command = plan.install.command;
		const installReport =
			command.length === 0
				? null
				: { command: command.join(" "), ran: install.length > 0 };
		const skippedInstall =
			!args.install && command.length > 0 ? command.join(" ") : null;
		// Discovery takes the first candidate that exists, so migrate needs --config for any other billing file.
		let discovered: string | undefined;
		for (const candidate of CANDIDATES) {
			if (
				writes.some((file) => file.path === candidate) ||
				(await exists(join(cwd, candidate), "file"))
			) {
				discovered = candidate;
				break;
			}
		}
		const migrateConfig = config === discovered ? undefined : config;
		const migrateStep = cli([
			"migrate",
			...(migrateConfig === undefined
				? []
				: [
						"--config",
						/^[\w@%+=:,./-]+$/.test(migrateConfig)
							? migrateConfig
							: `'${migrateConfig}'`,
					]),
		]);
		const agentsStep = cli(["agents"]);
		const databaseUrl = project.env.DATABASE_URL || answers.databaseUrl || "";

		const showManual = (): void => {
			for (const file of manual) {
				output.warn(`${file.path} exists, so add billing to it by hand.`);
				output.note(file.manual, file.path);
			}
		};
		const remind = (): void => {
			if (plan.env.empty.length > 0) {
				output.warn(
					`Fill in ${plan.env.empty.join(", ")} in ${plan.env.path} before you start the app.`,
				);
			}
			if (skippedInstall !== null)
				output.info(`Install the Senly packages: ${skippedInstall}`);
		};

		/** Creates the billing tables like `migrate` does, when there's a database URL and the user agrees. */
		const migrate = async (): Promise<Migrated> => {
			const skipped: Migrated = { report: null, next: [] };
			if (!args.migrate || databaseUrl === "") return skipped;
			if (!args.yes) {
				if (!interactive) return skipped;
				const ok = answer(
					await confirm({
						message: "Run the database migration now?",
						initialValue: true,
					}),
					migrateStep,
					"The database wasn't changed.",
				);
				if (!ok) return skipped;
			}
			try {
				return await withMigrationPlan(
					"migrate",
					{
						json: args.json,
						yes: true,
						cwd: args.cwd,
						config: migrateConfig,
						"accept-data-loss": false,
					},
					output,
					[],
					async (context) => {
						const { database: db, plan: migration, rerun: again } = context;
						if (migration.upToDate) {
							output.info("The database is up to date.");
							return {
								report: { ran: false, statements: 0, upToDate: true },
								next: context.next,
							};
						}
						renderPlan(output, migration);
						const count = migration.statements.length;
						const changes = `${count} ${count === 1 ? "change" : "changes"}`;
						const applying = output.spinner();
						applying.start(`Applying ${changes}`);
						await db
							.withConnection((query) =>
								applyPlan(
									db.dialect,
									query,
									migration.session,
									migration.statements,
									again(),
								),
							)
							.catch((error: unknown) => {
								applying.error("Migration stopped");
								throw error;
							});
						applying.stop(`${changes} applied`);
						return {
							report: { ran: true, statements: count, upToDate: false },
							next: context.next,
						};
					},
				);
			} catch (error) {
				// Before the packages are installed the billing file can't import them; migrate can run once they are.
				if (
					error instanceof CliError &&
					(error.code === "CONFIG_LOAD_FAILED" ||
						error.code === "CONFIG_NOT_FOUND")
				) {
					output.info(
						`Couldn't load ${plan.billing || "the billing file"} yet, so the migration didn't run.`,
					);
					return skipped;
				}
				throw error;
			}
		};
		const nextSteps = (migrated: Migrated): string[] => [
			...(migrated.report === null ? [migrateStep] : []),
			...(agents.length === 0 ? [agentsStep] : []),
			...migrated.next,
		];

		if (writes.length === 0 && !envChanged && install.length === 0) {
			showManual();
			remind();
			const migrated = await migrate();
			output.outro(
				manual.length === 0 ? "Already set up" : "Nothing else to change",
			);
			output.result({
				framework,
				database,
				redis,
				billing: plan.billing,
				written: [],
				manual: manual.map((file) => file.path),
				env: { added: [], empty: plan.env.empty },
				install: installReport,
				agents: [],
				migrate: migrated.report,
				next: nextSteps(migrated),
			});
			return;
		}

		output.note(
			renderTree([
				...plan.files.map((file) => ({
					path: file.path,
					label: STATUS_LABELS[file.status],
				})),
				...(envChanged
					? [
							{
								path: plan.env.path,
								label: `${plan.env.before === null ? "new" : "edit"}: ${plan.env.added.length} keys`,
							},
						]
					: []),
			]),
			"Plan",
		);
		for (const file of writes) output.diff(file.path, file.before, file.after);
		if (envChanged) {
			output.diff(
				plan.env.path,
				plan.env.before === null ? null : maskEnv(plan.env.before),
				maskEnv(plan.env.after),
			);
		}
		if (install.length > 0)
			output.info(`Then run: ${plan.install.command.join(" ")}`);

		if (!args.yes) {
			if (!interactive) {
				throw new CliError({
					code: "CONFIRM_REQUIRED",
					message: "Not writing files without confirmation",
					why: "There's no terminal to ask in and --yes wasn't passed.",
					fix: `${rerun} --yes`,
					exit: EXIT.refused,
				});
			}
			if (!answer(await confirm({ message: "Apply these changes?" }), rerun)) {
				output.outro("Nothing written.");
				return;
			}
		}

		const written: string[] = [];
		for (const file of writes) {
			const path = join(cwd, file.path);
			await mkdir(dirname(path), { recursive: true });
			await writeFile(path, file.after);
			written.push(file.path);
			output.success(file.path);
		}
		if (envChanged) {
			await writeFile(join(cwd, plan.env.path), plan.env.after);
			written.push(plan.env.path);
			output.success(`${plan.env.path} (${plan.env.added.join(", ")})`);
		}
		showManual();

		if (install.length > 0) {
			const spin = output.spinner();
			spin.start(`Installing ${install.join(", ")}`);
			const [bin = "npm", ...rest] = command;
			const result = await run(bin, rest, { cwd });
			if (result.code !== 0) {
				spin.error("Install failed");
				const detail = (result.stderr || result.stdout)
					.trim()
					.split("\n")
					.slice(-5)
					.join("\n");
				throw new CliError({
					code: "INSTALL_FAILED",
					message: "Couldn't install the Senly packages",
					why: `${command.join(" ")} exited with code ${result.code}. Your files are written.${detail === "" ? "" : `\n${detail}`}`,
					fix: command.join(" "),
				});
			}
			spin.stop(`Installed ${install.join(", ")}`);
		}

		const migrated = await migrate();
		remind();
		const next = nextSteps(migrated);
		if (next.length > 0) {
			const width = Math.max(...next.map((step) => step.length));
			output.note(
				next
					.map(
						(step) =>
							`${step.padEnd(width)}   ${
								step === migrateStep
									? "Create the billing tables"
									: step === agentsStep
										? "Teach your coding agents to use Senly"
										: "Create Better Auth's tables"
							}`,
					)
					.join("\n"),
				"Next",
			);
		}
		output.outro(
			next[0] === undefined
				? `Billing is mounted at ${BASE_PATH}.`
				: `Billing is mounted at ${BASE_PATH}. Next: ${next[0]}`,
		);
		output.result({
			framework,
			database,
			redis,
			billing: plan.billing,
			written,
			manual: manual.map((file) => file.path),
			env: { added: plan.env.added, empty: plan.env.empty },
			install: installReport,
			agents: written.filter((path) => plan.agents.includes(path)),
			migrate: migrated.report,
			next,
		});
	},
});
