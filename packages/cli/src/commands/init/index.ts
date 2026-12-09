import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";

import { CANDIDATES } from "../../core/config";
import type { Reason } from "../../core/error-agents";
import { CliError, type NextStep, nextStep, type Row } from "../../core/errors";
import { run } from "../../core/exec";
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
import { plain } from "../../core/redact";
import { invokingRunner, quote } from "../../core/runner";
import { noteRun } from "../../core/telemetry";
import { defineCommand, type Warning } from "../../framework/command";
import { t } from "../../framework/schema";
import {
	AGENT_IDS,
	AGENT_LABELS,
	type AgentId,
	defaultAgentSelection,
	detectAgents,
	parseAgentList,
} from "../agents/targets";
import { applyPlan, migrationSteps } from "../migrate";
import { countChanges, summarizePlan, withMigrationPlan } from "../migration";
import { detectDatabase, detectRedis } from "./detect-stack";
import { databaseUrlPlaceholder, type EnvAnswers, maskEnv } from "./env";
import {
	type FileStatus,
	inspectBilling,
	planInit,
	readDependencies,
	renderTree,
	RUNTIME_ONLY_PACKAGES,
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

const count = (n: number, one: string, many = `${one}s`): string =>
	`${n} ${n === 1 ? one : many}`;

interface Scaffolded {
	framework: FrameworkId;
	name: string;
	dir: string;
}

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
	report: MigrateReport | null;
	next: string[];
}

const options = {
	framework: {
		type: "string",
		hint: "<FRAMEWORK>",
		summary: "Set the framework",
	},
	dialect: {
		type: "string",
		hint: "<DIALECT>",
		summary: "Set the dialect of the database the billing file connects to",
	},
	redis: {
		type: "string",
		hint: "<REDIS>",
		summary: "Set the Redis client the billing file uses",
	},
	agent: {
		type: "string",
		hint: "<AGENT>",
		summary: "Set the coding agents to teach Senly, comma-separated",
	},
	"package-manager": {
		type: "string",
		hint: "<NAME>",
		summary: "Set the package manager to install with",
	},
	name: {
		type: "string",
		hint: "<NAME>",
		summary: `Name the new app's folder and package (default ${DEFAULT_APP_NAME})`,
	},
	tunnel: {
		type: "boolean",
		summary: "Add the dev tunnel for payment callbacks",
	},
	install: {
		type: "boolean",
		default: true,
		negatable: true,
		summary: "Install the Senly packages",
	},
	migrate: {
		type: "boolean",
		default: true,
		negatable: true,
		summary: "Create the billing tables when DATABASE_URL is set",
	},
	yes: {
		type: "boolean",
		short: "y",
		summary: "Confirm writing files without asking",
	},
	"dry-run": {
		type: "boolean",
		summary: "Show the planned file changes without writing them",
	},
} as const;

const SCAFFOLDED_SCHEMA = t.object({
	framework: t.string("Framework the new app uses"),
	name: t.string("Folder and package name"),
	dir: t.string("Absolute path of the new app"),
});

export default defineCommand({
	name: "init",
	summary: "Set up Senly in an app",
	group: "Set up",
	options,
	examples: [
		"npx @senly/cli init",
		"npx @senly/cli init --framework next --yes",
		"npx @senly/cli init --dialect mysql --redis upstash --no-install --yes",
		"npx @senly/cli init --agent claude --dry-run",
	],
	notes: [
		`Frameworks: ${Object.keys(TEMPLATES).join(", ")}.`,
		`Databases: ${DATABASE_IDS.join(", ")}. Redis clients: ${REDIS_IDS.join(", ")}.`,
		`Package managers: ${PACKAGE_MANAGERS.join(", ")}. Coding agents: ${AGENT_IDS.join(", ")}.`,
		"A folder without package.json gets a new app first; --framework picks which.",
	],
	context: ["project"],
	result: t.object({
		framework: t.string("Framework the billing route is mounted in"),
		database: t.string("Database dialect the billing file uses"),
		redis: t.string("Redis client the billing file uses"),
		billing: t.string("Billing file path, relative to the app"),
		scaffolded: t.nullable(SCAFFOLDED_SCHEMA),
		files: t.array(t.string(), "Files created or updated"),
		changes: t.array(
			t.object({
				path: t.string("File path, relative to the app"),
				status: t.enum(["create", "update", "unchanged", "manual"]),
			}),
			"Every file init plans, with its status",
		),
		manual: t.array(t.string(), "Files that need a hand edit"),
		env: t.object({
			added: t.array(t.string(), "Keys added to the env file"),
			empty: t.array(t.string(), "Keys that still need a value"),
		}),
		install: t.nullable(
			t.object({
				command: t.string("Install command"),
				ran: t.boolean("Whether the install ran"),
			}),
		),
		agents: t.array(t.string(), "Coding agent files written"),
		migration: t.nullable(
			t.object({
				ran: t.boolean("Whether changes were applied"),
				statements: t.integer("Changes applied"),
				upToDate: t.boolean("Whether the database already matched"),
			}),
		),
		outcome: t.enum(["created", "unchanged", "planned"]),
	}),
	run: async ({ options: opts, cwd: base, output, mode, prompts }) => {
		const ask = mode.interactive && !opts.yes;
		let asked = 0;
		const track = async <T>(pending: Promise<T>): Promise<T> => {
			const value = await pending;
			asked += 1;
			return value;
		};
		output.progress("Reading the project…");
		const basePm = await detectPackageManager(base);
		let packageManager: PackageManager = basePm ?? invokingRunner() ?? "npm";
		const cli = (argv: string[]) =>
			runCommand(packageManager, "@senly/cli", argv).join(" ");

		const flagged = opts["package-manager"];
		const flaggedPm =
			flagged !== undefined && isPackageManager(flagged) ? flagged : undefined;
		if (flaggedPm !== undefined) packageManager = flaggedPm;
		const invalid: CliError[] = [];
		const unknown = (
			reason: Reason,
			option: string,
			label: string,
			value: string,
			accepted: readonly string[],
			example: string,
		): void => {
			invalid.push(
				new CliError({
					reason,
					message: `Can't set up Senly. Unknown ${label} ${plain(value)}.`,
					rows: [
						["Option", `--${option}`],
						["Accepted", accepted.join(", ")],
					],
					fix: { text: "Run:", command: cli(["init", `--${option}`, example]) },
					data: { option: `--${option}`, value: plain(value) },
				}),
			);
		};
		if (flagged !== undefined && flaggedPm === undefined) {
			unknown(
				"unknown_package_manager",
				"package-manager",
				"package manager",
				flagged,
				PACKAGE_MANAGERS,
				packageManager,
			);
		}
		if (opts.framework !== undefined && !isFramework(opts.framework)) {
			unknown(
				"unknown_framework",
				"framework",
				"framework",
				opts.framework,
				Object.keys(TEMPLATES),
				"next",
			);
		}
		if (opts.dialect !== undefined && !isDatabaseId(opts.dialect)) {
			unknown(
				"unknown_dialect",
				"dialect",
				"dialect",
				opts.dialect,
				DATABASE_IDS,
				"postgres",
			);
		}
		if (opts.redis !== undefined && !isRedisId(opts.redis)) {
			unknown(
				"unknown_redis",
				"redis",
				"Redis client",
				opts.redis,
				REDIS_IDS,
				"ioredis",
			);
		}
		if (opts.name !== undefined && !isValidAppName(opts.name)) {
			invalid.push(
				new CliError({
					reason: "invalid_app_name",
					message: `Can't set up Senly. ${plain(opts.name)} isn't a valid app name.`,
					rows: [
						["Option", "--name"],
						["Rule", "A valid npm package name, like my-app"],
					],
					fix: {
						text: "Run:",
						command: cli(["init", "--name", DEFAULT_APP_NAME]),
					},
					data: { option: "--name", value: plain(opts.name) },
				}),
			);
		}
		let flaggedAgents: AgentId[] | undefined;
		if (opts.agent !== undefined) {
			try {
				flaggedAgents = parseAgentList(opts.agent, {
					allowEmpty: true,
					fix: cli(["init", "--agent", "claude,codex"]),
				});
			} catch (error) {
				if (!(error instanceof CliError)) throw error;
				invalid.push(error);
			}
		}
		const [firstInvalid] = invalid;
		if (firstInvalid !== undefined) {
			if (invalid.length === 1) throw firstInvalid;
			const rows: Row[] = invalid.map((error) => ["Invalid", error.message]);
			throw new CliError({
				reason: "invalid_arguments",
				message: `Can't set up Senly. ${count(invalid.length, "option has", "options have")} an invalid value.`,
				rows,
				fix: firstInvalid.fix,
				data: { options: invalid.map((error) => error.data.option ?? null) },
			});
		}

		const chosen: Choices = {
			packageManager: flaggedPm ?? basePm ?? undefined,
			framework:
				opts.framework !== undefined && isFramework(opts.framework)
					? opts.framework
					: undefined,
			name: opts.name,
			database:
				opts.dialect !== undefined && isDatabaseId(opts.dialect)
					? opts.dialect
					: undefined,
			redis:
				opts.redis !== undefined && isRedisId(opts.redis)
					? opts.redis
					: undefined,
			agents: flaggedAgents,
			tunnel: opts.tunnel,
		};
		let scaffolded: Scaffolded | null = null;
		let enter: string | null = null;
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
							"--agent",
							chosen.agents.length === 0 ? '""' : chosen.agents.join(","),
						]),
				...(chosen.database === undefined
					? []
					: ["--dialect", chosen.database]),
				...(chosen.redis === undefined ? [] : ["--redis", chosen.redis]),
				...(opts.install ? [] : ["--no-install"]),
				...(opts.migrate ? [] : ["--no-migrate"]),
				...(chosen.tunnel ? ["--tunnel"] : []),
				...(opts.config === undefined ? [] : ["--config", quote(opts.config)]),
			]);
		};
		const rerun = (): string =>
			enter === null ? initLine() : `${enter} && ${initLine({ name: null })}`;
		const askPackageManager = async (): Promise<PackageManager> =>
			track(
				prompts.select<PackageManager>({
					option: "--package-manager",
					message: "Package manager",
					options: PACKAGE_MANAGERS.map((value) => ({ value, label: value })),
					initialValue: packageManager,
				}),
			);

		if (await needsScaffold(base)) {
			if (opts["dry-run"]) {
				throw new CliError({
					reason: "invalid_arguments",
					message:
						"Can't plan a new app with --dry-run. The folder has no package.json.",
					rows: [["Folder", base]],
					fix: { text: "Run init without --dry-run to create the app first." },
					data: { option: "--dry-run" },
				});
			}
			let framework: ScaffoldFramework;
			if (chosen.framework === "remix") {
				throw new CliError({
					reason: "framework_not_scaffolded",
					message:
						"Can't create a Remix app. New Remix projects start on React Router.",
					rows: [["Option", "--framework remix"]],
					fix: {
						text: "Create a React Router app instead:",
						command: initLine({
							framework: "react-router",
							name: chosen.name ?? DEFAULT_APP_NAME,
						}),
					},
					data: { option: "--framework", value: "remix" },
				});
			}
			if (chosen.framework !== undefined) {
				framework = chosen.framework;
			} else if (mode.interactive) {
				framework = await track(
					prompts.select<ScaffoldFramework>({
						option: "--framework",
						message: "Framework for the new app",
						options: FRAMEWORK_OPTIONS.flatMap((option) =>
							option.value === "remix"
								? []
								: [{ value: option.value, label: option.label }],
						),
						maxItems: 7,
					}),
				);
			} else {
				throw new CliError({
					reason: "missing_framework",
					message:
						"Can't create a new app without --framework in non-interactive mode.",
					rows: [
						["Folder", base],
						[
							"Cause",
							"The folder has no package.json, so init creates an app first.",
						],
					],
					fix: {
						text: "Pass --framework, then run:",
						command: `${initLine({ framework: "hono", name: chosen.name ?? DEFAULT_APP_NAME })} --yes`,
					},
					data: { option: "--framework" },
				});
			}
			chosen.framework = framework;
			const name =
				chosen.name ??
				(ask
					? await track(
							prompts.text({
								option: "--name",
								message: "Project name",
								placeholder: DEFAULT_APP_NAME,
								defaultValue: DEFAULT_APP_NAME,
								validate: (value) =>
									isValidAppName(value || DEFAULT_APP_NAME)
										? undefined
										: "Use a valid npm package name, like my-app.",
							}),
						)
					: DEFAULT_APP_NAME);
			chosen.name = name;
			if (flaggedPm === undefined && basePm === null && ask) {
				packageManager = await askPackageManager();
			}
			chosen.packageManager = packageManager;
			if (!opts.yes && !mode.interactive) {
				throw new CliError({
					reason: "confirmation_required",
					message: "Can't create an app without --yes in non-interactive mode.",
					rows: [
						["Folder", join(base, name)],
						["Framework", FRAMEWORK_LABELS[framework]],
					],
					fix: { text: "Pass --yes, then run:", command: `${rerun()} --yes` },
					data: {
						option: "--yes",
						effects: { create: { framework, name, dir: join(base, name) } },
					},
				});
			}
			const dir = await scaffoldApp({
				cwd: base,
				name,
				framework,
				packageManager,
				output,
				skipInstall: !opts.install,
				fixes: {
					retry: (retryName) => initLine({ name: retryName }),
					inside: initLine({ name: null }),
				},
			});
			output.receipt("Created", name);
			scaffolded = { framework, name, dir };
			enter = `cd ${quote(relative(process.cwd(), dir) || ".")}`;
		}

		const cwd = scaffolded?.dir ?? base;
		const project = await detectProject(cwd);
		const detectedPm =
			scaffolded === null ? basePm : await detectPackageManager(cwd);
		if (flaggedPm === undefined) packageManager = detectedPm ?? packageManager;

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
		const found: Row[] = [
			[
				"Framework",
				opts.framework !== undefined && isFramework(opts.framework)
					? fromFlag(FRAMEWORK_LABELS[opts.framework], "framework")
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
					? fromFlag(DATABASE_LABELS[chosen.database], "dialect")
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
							"agent",
						)
					: detected.agents.length === 0
						? NOT_DETECTED
						: detected.agents.map((id) => AGENT_LABELS[id]).join(", "),
			],
		];
		output.rows(found);

		if (
			scaffolded === null &&
			flaggedPm === undefined &&
			detectedPm === null &&
			ask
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
		} else if (mode.interactive) {
			framework = await track(
				prompts.select<FrameworkId>({
					option: "--framework",
					message: "Which framework does this app use?",
					options: FRAMEWORK_OPTIONS,
					initialValue: packageManager === "bun" ? "bun" : "node",
					maxItems: 7,
				}),
			);
		} else {
			throw new CliError({
				reason: "missing_framework",
				message:
					"Can't set up Senly without --framework in non-interactive mode.",
				rows: [
					["Folder", cwd],
					["Cause", "None of the supported frameworks is in package.json."],
				],
				fix: {
					text: "Pass --framework, then run:",
					command: cli(["init", "--framework", "hono", "--yes"]),
				},
				data: { option: "--framework" },
			});
		}
		chosen.framework = framework;
		noteRun({ framework, packageManager });
		const answers: EnvAnswers = {};

		let database: DatabaseId;
		if (opts.dialect !== undefined && isDatabaseId(opts.dialect)) {
			database = opts.dialect;
		} else if (detected.database !== null) {
			database = detected.database;
		} else if (ask) {
			database = await track(
				prompts.select<DatabaseId>({
					option: "--dialect",
					message: "Which database does this app use?",
					options: DATABASE_IDS.map((value) => ({
						value,
						label: DATABASE_LABELS[value],
					})),
					initialValue: "postgres",
				}),
			);
		} else {
			database = "postgres";
		}
		chosen.database = database;
		noteRun({ database });
		if (
			ask &&
			!("DATABASE_URL" in project.env) &&
			!project.encryptedEnv.includes("DATABASE_URL")
		) {
			answers.databaseUrl = await track(
				prompts.password({
					option: "DATABASE_URL",
					message: `Database URL (e.g. ${databaseUrlPlaceholder(database)}; leave empty to set it later)`,
				}),
			);
		}

		let redis: RedisId;
		if (opts.redis !== undefined && isRedisId(opts.redis)) {
			redis = opts.redis;
		} else if (detected.redis !== null) {
			redis = detected.redis;
		} else if (ask) {
			redis = await track(
				prompts.select<RedisId>({
					option: "--redis",
					message: "Which Redis client should billing use?",
					options: REDIS_IDS.map((value) => ({
						value,
						label: REDIS_LABELS[value],
					})),
					initialValue: "ioredis",
				}),
			);
		} else {
			redis = "ioredis";
		}
		chosen.redis = redis;
		noteRun({ redis });

		const config =
			opts.config === undefined
				? undefined
				: relative(cwd, resolve(cwd, opts.config)).split(sep).join("/");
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
			opts.tunnel || (existing?.source.includes("cloudflare(") ?? false);
		if (ask && !tunnel) {
			tunnel = await track(
				prompts.confirm({
					option: "--tunnel",
					message:
						"Add the dev tunnel? It gives payment callbacks a public URL to this machine.",
					initialValue: false,
				}),
			);
		}
		chosen.tunnel = tunnel;

		let agents: AgentId[];
		if (flaggedAgents !== undefined) {
			agents = flaggedAgents;
		} else {
			const defaults = await defaultAgentSelection(cwd);
			if (ask) {
				const picked = await track(
					prompts.multiselect<AgentId>({
						option: "--agent",
						message: "Coding agents",
						options: AGENT_IDS.map((value) => ({
							value,
							label: AGENT_LABELS[value],
						})),
						initialValues: defaults,
						required: false,
					}),
				);
				agents = [
					...defaults.filter((id) => picked.includes(id)),
					...picked.filter((id) => !defaults.includes(id)),
				];
			} else {
				agents = defaults;
			}
		}
		chosen.agents = agents;
		noteRun({ agents });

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
		const envChanged = plan.env.after !== plan.env.before;
		const envStatus: FileStatus = !envChanged
			? "unchanged"
			: plan.env.before === null
				? "create"
				: "update";
		const changes = [
			...plan.files.map(({ path, status }) => ({ path, status })),
			{ path: plan.env.path, status: envStatus },
		];
		const showPlan = (): void => {
			output.note(
				renderTree(
					changes.map(({ path, status }) => ({
						path,
						label:
							path === plan.env.path && plan.env.added.length > 0
								? `${STATUS_LABELS[status]}: ${plan.env.added.length} keys`
								: STATUS_LABELS[status],
					})),
				),
				"Plan",
			);
		};
		const install = opts.install
			? [...plan.install.packages, ...plan.install.devPackages]
			: [];
		const commandLines = plan.install.commands.map((argv) => argv.join(" "));
		const command = commandLines.join(" && ");
		const installReport =
			command === "" ? null : { command, ran: install.length > 0 };
		const skippedInstall = opts.install ? [] : commandLines;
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
				: ["--config", quote(migrateConfig)]),
		]);
		const agentsStep = cli(["agents"]);
		const databaseUrl = project.env.DATABASE_URL || answers.databaseUrl || "";

		const warnings: Warning[] = [];
		const showManual = (): void => {
			for (const file of manual) {
				warnings.push({
					reason: "manual_edit_needed",
					message: `${file.path} exists, so add billing to it by hand.`,
				});
				output.note(file.manual, file.path);
			}
		};
		const remind = (): void => {
			if (plan.env.empty.length > 0) {
				warnings.push({
					reason: "env_incomplete",
					message: `Fill in ${plan.env.empty.join(", ")} in ${plan.env.path} before starting the app.`,
				});
			}
		};

		const migrate = async (): Promise<Migrated> => {
			const skipped: Migrated = { report: null, next: [] };
			if (!opts.migrate || databaseUrl === "") return skipped;
			if (!opts.install) {
				const from =
					plan.billing === "" ? cwd : dirname(resolve(cwd, plan.billing));
				const missing: string[] = [];
				for (const name of plan.install.packages) {
					if (RUNTIME_ONLY_PACKAGES.includes(name)) continue;
					if (!(await resolvable(from, name))) missing.push(name);
				}
				if (missing.length > 0) {
					output.info(
						`Skipped the migration until ${missing.join(", ")} ${missing.length === 1 ? "is" : "are"} installed.`,
					);
					return skipped;
				}
			}
			if (!opts.yes) {
				if (!mode.interactive) return skipped;
				const ok = await track(
					prompts.confirm({
						option: "--yes",
						message: "Run the database migration now?",
						initialValue: true,
					}),
				);
				if (!ok) return skipped;
			}
			const steps = migrationSteps();
			try {
				return await withMigrationPlan(
					"migrate",
					{
						cwd,
						config: migrateConfig,
						output,
						dataLoss: "hold",
						migrating: steps.migrating,
						beforeDiff: steps.beforeDiff,
					},
					[],
					async (context) => {
						const {
							database: db,
							loaded,
							query: locked,
							plan: migration,
							rerun: again,
						} = context;
						const runSteps = async (): Promise<void> => {
							await steps.afterDiff(
								steps.stepRun(locked, db.dialect, loaded, again()),
							);
							for (const id of steps.ran) output.receipt("Ran step", id);
						};
						if (migration.upToDate) {
							await runSteps();
							if (steps.ran.length === 0)
								output.info("The database is up to date.");
							return {
								report: {
									ran: steps.ran.length > 0,
									statements: 0,
									upToDate: true,
								},
								next: context.next,
							};
						}
						summarizePlan(output, migration);
						const changes = count(countChanges(migration), "change");
						const applying = output.spinner();
						applying.start(`Applying ${changes}…`);
						try {
							await applyPlan(
								db.dialect,
								locked,
								migration.session,
								migration.statements,
								again(),
								steps.onWrite,
							);
						} catch (error) {
							applying.clear();
							throw error;
						}
						applying.stop(`Applied ${changes}`);
						await runSteps();
						return {
							report: {
								ran: true,
								statements: countChanges(migration),
								upToDate: false,
							},
							next: context.next,
						};
					},
				);
			} catch (error) {
				if (
					error instanceof CliError &&
					(error.reason === "config_not_found" ||
						error.reason === "invalid_config")
				) {
					output.info(`The migration didn't run. ${plain(error.message)}`);
					return skipped;
				}
				throw error;
			}
		};
		const nextSteps = (migrated: Migrated): NextStep[] => [
			...(enter === null ? [] : [nextStep("Go to the new app", enter)]),
			...skippedInstall.map((line) =>
				nextStep("Install the Senly packages", line),
			),
			...(migrated.report === null
				? [nextStep("Create the billing tables", migrateStep)]
				: []),
			...(agents.length === 0
				? [nextStep("Teach coding agents to use Senly", agentsStep)]
				: []),
			...migrated.next.map((step) =>
				nextStep("Create Better Auth's tables", step),
			),
			...(asked >= 3
				? [nextStep("Run this again without prompts", `${initLine()} --yes`)]
				: []),
		];
		const document = (
			outcome: "created" | "unchanged" | "planned",
			written: string[],
			migrated: Migrated,
			envAdded: string[],
		) => ({
			framework,
			database,
			redis,
			billing: plan.billing,
			scaffolded,
			files: written,
			changes,
			manual: manual.map((file) => file.path),
			env: { added: envAdded, empty: plan.env.empty },
			install: installReport,
			agents: written.filter((path) => plan.agents.includes(path)),
			migration: migrated.report,
			outcome,
		});
		const notMigrated: Migrated = { report: null, next: [] };

		if (writes.length === 0 && !envChanged && install.length === 0) {
			showPlan();
			showManual();
			remind();
			const migrated = opts["dry-run"] ? notMigrated : await migrate();
			output.success(
				manual.length === 0 ? "Already set up" : "Nothing else to change",
			);
			return {
				json: document("unchanged", [], migrated, []),
				text: plan.billing === "" ? undefined : plan.billing,
				next: nextSteps(migrated),
				warnings,
			};
		}

		showPlan();
		for (const file of writes) output.diff(file.path, file.before, file.after);
		if (envChanged) {
			output.diff(
				plan.env.path,
				plan.env.before === null ? null : maskEnv(plan.env.before),
				maskEnv(plan.env.after),
			);
		}

		if (opts["dry-run"]) {
			showManual();
			output.info("Dry run. Nothing was written.");
			return {
				json: document("planned", [], notMigrated, plan.env.added),
				text: plan.billing === "" ? undefined : plan.billing,
				warnings,
			};
		}

		if (!opts.yes) {
			const fileCount = writes.length + (envChanged ? 1 : 0);
			const question = `Write ${count(fileCount, "file")}${install.length > 0 ? ` and install ${count(install.length, "package")}` : ""}?`;
			if (!mode.interactive) {
				throw new CliError({
					reason: "confirmation_required",
					message: "Can't write files without --yes in non-interactive mode.",
					rows: [
						["Files", String(fileCount)],
						["Install", install.length > 0 ? command : "none"],
					],
					fix: { text: "Pass --yes, then run:", command: `${rerun()} --yes` },
					data: {
						option: "--yes",
						effects: {
							write: [
								...writes.map((file) => ({
									path: file.path,
									action: file.status,
								})),
								...(envChanged
									? [
											{
												path: plan.env.path,
												action: plan.env.before === null ? "create" : "update",
											},
										]
									: []),
							],
							install: install.length > 0 ? command : null,
						},
					},
				});
			}
			const confirmed = await track(
				prompts.confirm({ option: "--yes", message: question }),
			);
			if (!confirmed) {
				noteRun({ outcome: "cancelled" });
				output.info("Nothing was written.");
				return {
					json: document("unchanged", [], { report: null, next: [] }, []),
				};
			}
		}

		const written: string[] = [];
		for (const file of writes) {
			const path = join(cwd, file.path);
			await mkdir(dirname(path), { recursive: true });
			await writeFile(path, file.after);
			written.push(file.path);
			output.receipt(
				file.status === "create" ? "Created" : "Updated",
				file.path,
			);
		}
		if (envChanged) {
			await writeFile(join(cwd, plan.env.path), plan.env.after);
			written.push(plan.env.path);
			output.receipt(
				plan.env.before === null ? "Created" : "Updated",
				plan.env.added.length === 0
					? plan.env.path
					: `${plan.env.path} (${plan.env.added.join(", ")})`,
			);
		}
		showManual();

		if (install.length > 0) {
			const spin = output.spinner();
			for (const argv of plan.install.commands) {
				const [bin = "npm", ...rest] = argv;
				const line = argv.join(" ");
				spin.start(`Running ${line}…`);
				const result = await run(bin, rest, { cwd });
				if (result.code !== 0) {
					spin.clear();
					const detail = plain(
						(result.stderr || result.stdout)
							.trim()
							.split("\n")
							.slice(-5)
							.join("\n"),
					);
					throw new CliError({
						reason: "install_failed",
						message: `Failed to install the Senly packages. ${bin} exited with code ${result.code}.`,
						rows: [
							["Command", line],
							["Files", "The Senly files are written."],
							["Detail", detail === "" ? "No output" : detail],
						],
						fix: { text: "Run:", command: line },
						data: { command: line, exitCode: result.code },
					});
				}
			}
			spin.stop(
				`Installed ${count(install.length, "package")} with ${plan.install.commands[0]?.[0] ?? "npm"}`,
			);
		}

		const migrated = await migrate();
		remind();
		output.success(`Billing is mounted at ${BASE_PATH}`);
		return {
			json: document("created", written, migrated, plan.env.added),
			text: plan.billing === "" ? undefined : plan.billing,
			next: nextSteps(migrated),
			warnings,
		};
	},
});
