import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";

import {
	confirm,
	isCancel,
	multiselect,
	password,
	select,
	text,
} from "@clack/prompts";
import { defineCommand } from "citty";

import { CANDIDATES } from "../../core/config";
import { CliError, EXIT } from "../../core/errors";
import { run } from "../../core/exec";
import { sharedArgs } from "../../core/flags";
import { createOutput } from "../../core/output";
import {
	detectPackageManager,
	detectProject,
	exists,
	type FrameworkId,
	isPackageManager,
	PACKAGE_MANAGERS,
	type PackageManager,
	runCommand,
} from "../../core/project";
import { invokingRunner, quote } from "../../core/runner";
import {
	AGENT_IDS,
	AGENT_LABELS,
	type AgentId,
	defaultAgentSelection,
	detectAgents,
	parseAgentList,
} from "../agents/targets";
import { applyPlan } from "../migrate";
import { countChanges, summarizePlan, withMigrationPlan } from "../migration";
import { detectDatabase, detectRedis } from "./detect-stack";
import { databaseUrlPlaceholder, type EnvAnswers, maskEnv } from "./env";
import {
	type FileStatus,
	inspectBilling,
	planInit,
	readDependencies,
	renderTree,
} from "./plan";
import { isValidAppName, needsScaffold, scaffoldApp } from "./scaffold";
import type { ScaffoldFramework } from "./scaffold-commands";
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

const FRAMEWORK_OPTIONS = Object.entries(FRAMEWORK_LABELS).flatMap(
	([value, label]) => (isFramework(value) ? [{ value, label }] : []),
);

const DEFAULT_APP_NAME = "my-app";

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

// clack echoes a submitted answer under its question, so an empty answer would leave a blank row there.
const SKIPPED = "skipped";

/** An optional text answer: empty input comes back as "" but shows as `skipped`. */
const optionalText = async (
	ask: InitPrompts["text"],
	message: string,
): Promise<string | symbol> => {
	const value = await ask({ message, defaultValue: SKIPPED });
	return value === SKIPPED ? "" : value;
};

/** The clack prompts init asks with, injectable so tests can answer them. */
export interface InitPrompts {
	confirm: typeof confirm;
	multiselect: typeof multiselect;
	password: typeof password;
	select: typeof select;
	text: typeof text;
}

const CLACK_PROMPTS: InitPrompts = {
	confirm,
	multiselect,
	password,
	select,
	text,
};

/** What init reaches outside the project through; tests pass fakes for any of them. */
export interface InitDeps {
	prompts: InitPrompts;
	scaffoldApp: typeof scaffoldApp;
}

/** The app init created because the folder had no package.json. */
interface Scaffolded {
	framework: FrameworkId;
	name: string;
	dir: string;
}

/** Whether `name` is in a node_modules folder that imports from `from` resolve through. */
const resolvable = async (from: string, name: string): Promise<boolean> => {
	for (let dir = from; ; dir = dirname(dir)) {
		if (await exists(join(dir, "node_modules", name, "package.json"), "file"))
			return true;
		if (dirname(dir) === dir) return false;
	}
};

interface Choices {
	packageManager?: PackageManager;
	framework?: FrameworkId;
	name?: string;
	database?: DatabaseId;
	redis?: RedisId;
	agents?: AgentId[];
	tunnel: boolean;
}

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

export const createInit = ({
	prompts = CLACK_PROMPTS,
	scaffoldApp: scaffold = scaffoldApp,
}: Partial<InitDeps> = {}) =>
	defineCommand({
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
			"package-manager": {
				type: "string",
				description: `Package manager to install with (${PACKAGE_MANAGERS.join(", ")})`,
				valueHint: "name",
			},
			name: {
				type: "string",
				description: `Folder and package name for a new app, when there's no package.json yet (default ${DEFAULT_APP_NAME})`,
				valueHint: "name",
			},
			tunnel: {
				type: "boolean",
				description:
					"Add the dev tunnel so payment callbacks reach your machine",
				default: false,
			},
			install: {
				type: "boolean",
				description: "Install the Senly packages with your package manager",
				negativeDescription:
					"Write the files only and print the install command",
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
			const base = resolve(args.cwd ?? process.cwd());
			const interactive =
				!args.json &&
				!args.yes &&
				process.stdin.isTTY === true &&
				process.stdout.isTTY === true;
			output.intro("Set up Senly billing");
			const basePm = await detectPackageManager(base);
			let packageManager: PackageManager = basePm ?? invokingRunner() ?? "npm";
			const cli = (argv: string[]) =>
				runCommand(packageManager, "@senly/cli", argv).join(" ");

			const flaggedPm = args["package-manager"];
			if (flaggedPm !== undefined && !isPackageManager(flaggedPm)) {
				throw new CliError({
					code: "UNKNOWN_PACKAGE_MANAGER",
					message: `Unknown package manager: ${flaggedPm}`,
					why: `--package-manager takes one of: ${PACKAGE_MANAGERS.join(", ")}.`,
					fix: cli(["init", "--package-manager", packageManager]),
					exit: EXIT.usage,
				});
			}
			if (flaggedPm !== undefined) packageManager = flaggedPm;
			if (args.framework !== undefined && !isFramework(args.framework)) {
				throw new CliError({
					code: "UNKNOWN_FRAMEWORK",
					message: `Unknown framework: ${args.framework}`,
					why: `--framework takes one of: ${Object.keys(TEMPLATES).join(", ")}.`,
					fix: cli(["init", "--framework", "next"]),
					exit: EXIT.usage,
				});
			}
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
			if (args.name !== undefined && !isValidAppName(args.name)) {
				throw new CliError({
					code: "INVALID_APP_NAME",
					message: `Invalid app name: ${args.name}`,
					why: "--name becomes the new app's folder and package name, so it has to be a valid npm package name.",
					fix: cli(["init", "--name", DEFAULT_APP_NAME]),
					exit: EXIT.usage,
				});
			}
			const flaggedAgents =
				args.agents === undefined
					? undefined
					: parseAgentList(args.agents, {
							allowEmpty: true,
							fix: cli(["init", "--agents", "claude,codex"]),
						});

			const chosen: Choices = {
				packageManager: flaggedPm ?? basePm ?? undefined,
				framework:
					args.framework !== undefined && isFramework(args.framework)
						? args.framework
						: undefined,
				name: args.name,
				database:
					args.database !== undefined && isDatabaseId(args.database)
						? args.database
						: undefined,
				redis:
					args.redis !== undefined && isRedisId(args.redis)
						? args.redis
						: undefined,
				agents: flaggedAgents,
				tunnel: args.tunnel,
			};
			let scaffolded: Scaffolded | null = null;
			// `cd` into the app init created, for next steps and fix lines; null when it set up an existing app.
			let enter: string | null = null;
			/** This run's init line with its flags and answers; `over` swaps the framework or name in fix lines. */
			const initLine = (
				over: { framework?: FrameworkId; name?: string | null } = {},
			): string => {
				const framework = over.framework ?? chosen.framework;
				const name = over.name === undefined ? chosen.name : over.name;
				return cli([
					"init",
					...(framework === undefined ? [] : ["--framework", framework]),
					...(name === undefined || name === null ? [] : ["--name", name]),
					...(chosen.packageManager === undefined
						? []
						: ["--package-manager", chosen.packageManager]),
					...(chosen.agents === undefined
						? []
						: [
								"--agents",
								chosen.agents.length === 0 ? '""' : chosen.agents.join(","),
							]),
					...(chosen.database === undefined
						? []
						: ["--database", chosen.database]),
					...(chosen.redis === undefined ? [] : ["--redis", chosen.redis]),
					...(args.install ? [] : ["--no-install"]),
					...(args.migrate ? [] : ["--no-migrate"]),
					...(chosen.tunnel ? ["--tunnel"] : []),
				]);
			};
			/** The command that repeats this run's answers, for cancel and confirmation fix lines. */
			const rerun = (): string =>
				enter === null ? initLine() : `${enter} && ${initLine({ name: null })}`;
			const askPackageManager = async (): Promise<PackageManager> =>
				answer(
					await prompts.select<PackageManager>({
						message: "Which package manager do you use?",
						options: PACKAGE_MANAGERS.map((value) => ({ value, label: value })),
						initialValue: packageManager,
					}),
					rerun(),
				);

			if (await needsScaffold(base)) {
				let framework: ScaffoldFramework;
				if (chosen.framework === "remix") {
					// Remix v2's docs send new projects to React Router, and a new app is detected as one anyway.
					throw new CliError({
						code: "FRAMEWORK_NOT_SCAFFOLDED",
						message: "init doesn't create new Remix apps",
						why: "New Remix projects start on React Router, which init can create.",
						fix: initLine({
							framework: "react-router",
							name: chosen.name ?? DEFAULT_APP_NAME,
						}),
						exit: EXIT.usage,
					});
				}
				if (chosen.framework !== undefined) {
					framework = chosen.framework;
				} else if (interactive) {
					framework = answer(
						await prompts.select<ScaffoldFramework>({
							message: "Which framework do you want to start with?",
							options: FRAMEWORK_OPTIONS.flatMap((option) =>
								option.value === "remix"
									? []
									: [{ value: option.value, label: option.label }],
							),
							maxItems: 7,
						}),
						rerun(),
					);
				} else {
					throw new CliError({
						code: "FRAMEWORK_REQUIRED",
						message: "There's no app here to set up",
						why: `${base} has no package.json, so init creates a new app first, and it needs --framework for that.`,
						fix: `${initLine({ framework: "hono", name: chosen.name ?? DEFAULT_APP_NAME })} --yes`,
						exit: EXIT.usage,
					});
				}
				chosen.framework = framework;
				const name =
					chosen.name ??
					(interactive
						? answer(
								await prompts.text({
									message: "Project name",
									placeholder: DEFAULT_APP_NAME,
									defaultValue: DEFAULT_APP_NAME,
									validate: (value) =>
										isValidAppName(value || DEFAULT_APP_NAME)
											? undefined
											: "Use a valid npm package name, like my-app.",
								}),
								rerun(),
							)
						: DEFAULT_APP_NAME);
				chosen.name = name;
				if (flaggedPm === undefined && basePm === null && interactive) {
					packageManager = await askPackageManager();
				}
				chosen.packageManager = packageManager;
				if (!args.yes && !interactive) {
					throw new CliError({
						code: "CONFIRM_REQUIRED",
						message: "Not creating an app without confirmation",
						why: "There's no terminal to ask in and --yes wasn't passed.",
						fix: `${rerun()} --yes`,
						exit: EXIT.refused,
					});
				}
				const dir = await scaffold({
					cwd: base,
					name,
					framework,
					packageManager,
					output,
					skipInstall: !args.install,
					fixes: {
						retry: (retryName) => initLine({ name: retryName }),
						inside: initLine({ name: null }),
					},
				});
				scaffolded = { framework, name, dir };
				enter = `cd ${quote(relative(process.cwd(), dir) || ".")}`;
			}

			const cwd = scaffolded?.dir ?? base;
			const project = await detectProject(cwd);
			// The new app's lockfile, when its create command wrote one, beats the answer that picked the manager.
			const detectedPm =
				scaffolded === null ? basePm : await detectPackageManager(cwd);
			if (flaggedPm === undefined)
				packageManager = detectedPm ?? packageManager;

			const dependencies = await readDependencies(cwd);
			const detected = {
				database: detectDatabase({
					dependencies,
					databaseUrl: project.env.DATABASE_URL,
				}),
				redis: detectRedis(dependencies),
				agents: detectAgents(cwd),
			};
			const fromFlag = (value: string, flag: string): string =>
				`${value} (from --${flag})`;
			const found: [string, string][] = [
				[
					"Framework",
					args.framework !== undefined && isFramework(args.framework)
						? fromFlag(FRAMEWORK_LABELS[args.framework], "framework")
						: project.framework === null
							? NOT_DETECTED
							: FRAMEWORK_LABELS[project.framework],
				],
				[
					"Package manager",
					flaggedPm === undefined
						? (detectedPm ?? NOT_DETECTED)
						: fromFlag(flaggedPm, "package-manager"),
				],
				["Language", project.typescript ? "TypeScript" : "JavaScript"],
				[
					"Database",
					chosen.database !== undefined
						? fromFlag(DATABASE_LABELS[chosen.database], "database")
						: detected.database === null
							? NOT_DETECTED
							: DATABASE_LABELS[detected.database],
				],
				[
					"Redis client",
					chosen.redis !== undefined
						? fromFlag(REDIS_LABELS[chosen.redis], "redis")
						: detected.redis === null
							? NOT_DETECTED
							: REDIS_LABELS[detected.redis],
				],
				[
					"Agent files",
					flaggedAgents !== undefined
						? fromFlag(
								flaggedAgents.length === 0
									? "none"
									: flaggedAgents.map((id) => AGENT_LABELS[id]).join(", "),
								"agents",
							)
						: detected.agents.length === 0
							? NOT_DETECTED
							: detected.agents.map((id) => AGENT_LABELS[id]).join(", "),
				],
			];
			output.note(
				found
					.map(([label, value]) => `${label.padEnd(15)}  ${value}`)
					.join("\n"),
				"Detected",
			);

			if (
				scaffolded === null &&
				flaggedPm === undefined &&
				detectedPm === null &&
				interactive
			) {
				packageManager = await askPackageManager();
			}
			project.packageManager = packageManager;
			chosen.packageManager = packageManager;

			let framework: FrameworkId;
			if (scaffolded !== null) {
				framework = project.framework ?? scaffolded.framework;
			} else if (chosen.framework !== undefined) {
				framework = chosen.framework;
			} else if (project.framework !== null) {
				framework = project.framework;
			} else if (interactive) {
				framework = answer(
					await prompts.select<FrameworkId>({
						message: "Which framework does this app use?",
						options: FRAMEWORK_OPTIONS,
						initialValue: packageManager === "bun" ? "bun" : "node",
						maxItems: 7,
					}),
					rerun(),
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
			chosen.framework = framework;
			const answers: EnvAnswers = {};

			let database: DatabaseId;
			if (args.database !== undefined && isDatabaseId(args.database)) {
				database = args.database;
			} else if (detected.database !== null) {
				database = detected.database;
			} else if (interactive) {
				database = answer(
					await prompts.select<DatabaseId>({
						message: "Which database does this app use?",
						options: DATABASE_IDS.map((value) => ({
							value,
							label: DATABASE_LABELS[value],
						})),
						initialValue: "postgres",
					}),
					rerun(),
				);
			} else {
				database = "postgres";
			}
			chosen.database = database;
			if (interactive && !("DATABASE_URL" in project.env)) {
				answers.databaseUrl = answer(
					await prompts.password({
						message: `Database URL (e.g. ${databaseUrlPlaceholder(database)}; leave empty to set it later)`,
						mask: "•",
					}),
					rerun(),
				);
			}

			let redis: RedisId;
			if (args.redis !== undefined && isRedisId(args.redis)) {
				redis = args.redis;
			} else if (detected.redis !== null) {
				redis = detected.redis;
			} else if (interactive) {
				redis = answer(
					await prompts.select<RedisId>({
						message: "Which Redis client should billing use?",
						options: REDIS_IDS.map((value) => ({
							value,
							label: REDIS_LABELS[value],
						})),
						initialValue: "ioredis",
					}),
					rerun(),
				);
			} else {
				redis = "ioredis";
			}
			chosen.redis = redis;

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
						await optionalText(
							prompts.text,
							"Payment provider sandbox consumer key (leave empty to skip)",
						),
						rerun(),
					);
				}
				if (answers.consumerKey && !("DARAJA_CONSUMER_SECRET" in project.env)) {
					answers.consumerSecret = answer(
						await optionalText(
							prompts.text,
							"Sandbox consumer secret (leave empty to skip)",
						),
						rerun(),
					);
				}
				if (!tunnel) {
					tunnel = answer(
						await prompts.confirm({
							message:
								"Add the dev tunnel? It gives payment callbacks a public URL to your machine.",
							initialValue: false,
						}),
						rerun(),
					);
				}
			}
			chosen.tunnel = tunnel;

			let agents: AgentId[];
			if (flaggedAgents !== undefined) {
				agents = flaggedAgents;
			} else {
				const defaults = await defaultAgentSelection(cwd);
				if (interactive) {
					const picked = answer(
						await prompts.multiselect<AgentId>({
							message: "Which coding agents do you use?",
							options: AGENT_IDS.map((value) => ({
								value,
								label: AGENT_LABELS[value],
							})),
							initialValues: defaults,
							required: false,
						}),
						rerun(),
					);
					// Saved order first, so keeping the same picks leaves senly.json untouched.
					agents = [
						...defaults.filter((id) => picked.includes(id)),
						...picked.filter((id) => !defaults.includes(id)),
					];
				} else {
					agents = defaults;
				}
			}
			chosen.agents = agents;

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
				if (!args.install) {
					// The billing file imports these, so loading it before they're installed can only fail.
					const from =
						plan.billing === "" ? cwd : dirname(resolve(cwd, plan.billing));
					const missing: string[] = [];
					for (const name of plan.install.packages) {
						if (!(await resolvable(from, name))) missing.push(name);
					}
					if (missing.length > 0) {
						output.info(
							`Skipped the migration until ${missing.join(", ")} ${missing.length === 1 ? "is" : "are"} installed.`,
						);
						return skipped;
					}
				}
				if (!args.yes) {
					if (!interactive) return skipped;
					const ok = answer(
						await prompts.confirm({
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
							cwd: scaffolded === null ? args.cwd : cwd,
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
							summarizePlan(output, migration);
							const count = countChanges(migration);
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
					// A billing file that still won't load leaves migrate for later; say why so the user can fix it.
					if (
						error instanceof CliError &&
						(error.code === "CONFIG_LOAD_FAILED" ||
							error.code === "CONFIG_NOT_FOUND")
					) {
						output.info(
							`The migration didn't run: ${error.message}. ${error.why}`,
						);
						return skipped;
					}
					throw error;
				}
			};
			const nextSteps = (migrated: Migrated): string[] => [
				...(enter === null ? [] : [enter]),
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
					scaffolded,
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
			for (const file of writes)
				output.diff(file.path, file.before, file.after);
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
						fix: `${rerun()} --yes`,
						exit: EXIT.refused,
					});
				}
				if (
					!answer(
						await prompts.confirm({ message: "Apply these changes?" }),
						rerun(),
					)
				) {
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
				const [bin = "npm", ...rest] = command;
				spin.start(command.join(" "));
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
				spin.stop(
					`Installed ${install.length} ${install.length === 1 ? "package" : "packages"} with ${bin}`,
				);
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
									step === enter
										? "Go to your new app"
										: step === migrateStep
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
				scaffolded,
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

export default createInit();
