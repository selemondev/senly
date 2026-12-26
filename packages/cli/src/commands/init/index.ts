import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, dirname, join, relative, resolve, sep } from "node:path";

import { reportCancel } from "../../core/abort";
import { CANDIDATES } from "../../core/config";
import { formatDuration } from "../../core/duration";
import type { Reason } from "../../core/error-agents";
import {
	canceled,
	CliError,
	type NextStep,
	nextStep,
	type Row,
} from "../../core/errors";
import {
	detectPackageManager,
	detectProject,
	exists,
	type FrameworkId,
	isPackageManager,
	PACKAGE_MANAGERS,
	type PackageManager,
	type Project,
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
import {
	isDependencyFile,
	planDependencyOverrides,
	replaceDependencyFile,
} from "./dependency-overrides";
import { detectDatabase, detectRedis } from "./detect-stack";
import { databaseUrlPlaceholder, type EnvAnswers, maskEnv } from "./env";
import { installDependencies } from "./install";
import {
	checkPlannedFiles,
	type FileStatus,
	inspectBilling,
	mergeManifestPackages,
	planInit,
	projectChanged,
	readDependencies,
	renderTree,
	RUNTIME_ONLY_PACKAGES,
} from "./plan";
import {
	alternateAppName,
	buildStarterFiles,
	initGitRepo,
	isCurrentDirInput,
	isFolderAvailable,
	isInsideGitRepo,
	isValidAppName,
	needsScaffold,
	packageNameFromDir,
	scaffoldApp,
} from "./scaffold";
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
import type { ScaffoldFramework } from "./starters";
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

const FRAMEWORK_HINTS: Record<FrameworkId, string> = {
	next: "App Router · hosted pages",
	nuxt: "Vue · hosted pages",
	sveltekit: "Svelte · hosted pages",
	astro: "Node SSR",
	"react-router": "Framework mode · hosted pages",
	remix: "hosted pages",
	"solid-start": "Solid · Nitro",
	"tanstack-start": "React · hosted pages",
	waku: "React RSC · hosted pages",
	express: "Node server",
	hono: "Web standard server",
	elysia: "Bun or Node server",
	nitro: "Universal server",
	node: "Plain HTTP server",
	bun: "Bun.serve",
};

const FRAMEWORK_OPTIONS = Object.entries(FRAMEWORK_LABELS).flatMap(
	([value, label]) =>
		isFramework(value) ? [{ value, label, hint: FRAMEWORK_HINTS[value] }] : [],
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

interface PendingScaffold {
	framework: ScaffoldFramework;
	name: string;
	dir: string;
	starter: { files: Map<string, string>; dirs: Set<string> };
}

interface Choices {
	packageManager?: PackageManager;
	framework?: FrameworkId;
	name?: string;
	database?: DatabaseId;
	redis?: RedisId;
	agents?: AgentId[];
	tunnel: boolean;
	git: boolean;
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

interface SessionClose {
	next: NextStep[];
	warnings: Warning[];
}

const args = {
	dir: {
		summary: "Folder for a new app, or an existing app to set up",
		variadic: false,
	},
} as const;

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
	git: {
		type: "boolean",
		negatable: true,
		summary: "Initialize a git repository for a new app",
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
	args,
	options,
	examples: [
		"npx @senly/cli init",
		"npx @senly/cli init my-app",
		"npx @senly/cli init --framework next --yes",
		"npx @senly/cli init --dialect mysql --redis upstash --no-install --yes",
		"npx @senly/cli init --agent claude --dry-run",
	],
	notes: [
		`Frameworks: ${Object.keys(TEMPLATES).join(", ")}.`,
		`Databases: ${DATABASE_IDS.join(", ")}. Redis clients: ${REDIS_IDS.join(", ")}.`,
		`Package managers: ${PACKAGE_MANAGERS.join(", ")}. Coding agents: ${AGENT_IDS.join(", ")}.`,
		"Pass a folder (e.g. init my-app or init .) to create a new app, or run inside an existing app.",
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
	run: async ({
		startedAt,
		args: parsedArgs,
		options: opts,
		argv,
		cwd: base,
		output,
		mode,
		prompts,
	}) => {
		const elapsed = () => formatDuration(performance.now() - startedAt);
		const ask = mode.interactive && !opts.yes;
		const dirArg = parsedArgs.dir?.trim();
		const initialDir =
			dirArg !== undefined && dirArg !== "" ? resolve(base, dirArg) : base;
		const currentPm = invokingRunner();
		const basePm = await detectPackageManager(initialDir);
		let packageManager: PackageManager = basePm ?? currentPm ?? "npm";
		const cli = (args: string[]) =>
			runCommand(packageManager, "@senly/cli", args).join(" ");

		const flagged = opts["package-manager"];
		const flaggedPm =
			flagged !== undefined && isPackageManager(flagged) ? flagged : undefined;
		if (flaggedPm !== undefined) packageManager = flaggedPm;
		const skipTunnel = argv.includes("--no-tunnel") && !opts.tunnel;
		const gitFlagged = argv.includes("--git") || argv.includes("--no-git");
		const retryBase = (keepDir = true) => [
			"init",
			...(dirArg && keepDir ? [quote(dirArg)] : []),
			...(opts.cwd ? ["--cwd", quote(opts.cwd)] : []),
			...(opts["dry-run"] ? ["--dry-run"] : []),
			...(opts["non-interactive"] ? ["--non-interactive"] : []),
		];
		const retryFlags = [
			...(skipTunnel ? ["--no-tunnel"] : []),
			...(opts.install ? [] : ["--no-install"]),
			...(opts.migrate ? [] : ["--no-migrate"]),
			...(gitFlagged && !opts.git ? ["--no-git"] : []),
			...(opts.config === undefined ? [] : ["--config", quote(opts.config)]),
		];
		const corrected = (flag: string, value: string) =>
			cli([...retryBase(), flag, value, ...retryFlags]);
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
					fix: { text: "Run:", command: corrected(`--${option}`, example) },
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
						command: corrected("--name", DEFAULT_APP_NAME),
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
					fix: corrected("--agent", "claude,codex"),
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
			git: opts.git,
		};

		let scaffolded: Scaffolded | null = null;
		const cd = (dir: string) => {
			const target = relative(process.cwd(), dir);
			return !target
				? null
				: "cd " + quote(/^[-~]/.test(target) ? "./" + target : target);
		};
		let enter =
			dirArg || (mode.interactive && opts.cwd) ? cd(initialDir) : null;
		const initLine = (
			over: { framework?: FrameworkId; name?: string } = {},
		): string => {
			const framework = over.framework ?? chosen.framework;
			const name = over.name ?? chosen.name;
			return cli([
				...retryBase(over.name === undefined),
				...(framework === undefined ? [] : ["--framework", framework]),
				...(name === undefined ? [] : ["--name", name]),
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
				...retryFlags,
				...(chosen.tunnel ? ["--tunnel"] : []),
				...(chosen.git ? ["--git"] : []),
			]);
		};

		const chooseFramework = (initialValue?: ScaffoldFramework) =>
			prompts.autocomplete<ScaffoldFramework>({
				option: "--framework",
				message: "Framework for the new app",
				placeholder: "Type to filter…",
				options: FRAMEWORK_OPTIONS.flatMap((option) =>
					option.value === "remix"
						? []
						: [
								{
									value: option.value,
									label: option.label,
									hint: option.hint,
								},
							],
				),
				initialValue,
				maxItems: 7,
			});
		const askPackageManager = async (
			initialValue = currentPm ?? basePm ?? packageManager,
		): Promise<PackageManager> =>
			prompts.select<PackageManager>({
				option: "--package-manager",
				message: "Which package manager would you like to use?",
				options: PACKAGE_MANAGERS.map((value) => ({
					value,
					label: value,
					hint: currentPm === value ? "current" : undefined,
				})),
				initialValue,
			});

		output.intro("Set up Senly");
		if (!mode.interactive) output.progress("Reading the project…");

		let pendingScaffold: PendingScaffold | null = null;
		if (await needsScaffold(initialDir)) {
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
			const baseEmpty = await isFolderAvailable(base);
			const validateProjectTarget = (
				raw: string | undefined,
				fallback: string,
			): string | undefined => {
				const value = (raw ?? "").trim() || fallback;
				if (isCurrentDirInput(value)) {
					return baseEmpty
						? undefined
						: "This folder isn't empty. Enter a new folder name.";
				}
				const targetName = basename(resolve(base, value));
				return isValidAppName(targetName)
					? undefined
					: "Use a valid npm package name, like my-app.";
			};
			let dir: string;
			let name: string;
			if (dirArg !== undefined && dirArg !== "") {
				dir = initialDir;
				name = chosen.name ?? packageNameFromDir(dir, DEFAULT_APP_NAME);
			} else if (chosen.name !== undefined) {
				name = chosen.name;
				dir = resolve(base, name);
			} else if (ask) {
				const defaultTarget = baseEmpty ? "." : DEFAULT_APP_NAME;
				const entered = await prompts.text({
					option: "--name",
					message: "Where would you like to create your project?",
					placeholder: defaultTarget,
					defaultValue: defaultTarget,
					validate: (value) => validateProjectTarget(value, defaultTarget),
				});
				const trimmed = entered.trim() || defaultTarget;
				if (isCurrentDirInput(trimmed)) {
					dir = base;
					name = packageNameFromDir(base, DEFAULT_APP_NAME);
				} else {
					dir = resolve(base, trimmed);
					name = packageNameFromDir(dir, DEFAULT_APP_NAME);
				}
			} else {
				name = DEFAULT_APP_NAME;
				dir = resolve(base, name);
			}
			while (ask && !(await isFolderAvailable(dir))) {
				const display = relative(base, dir) || ".";
				const action = await prompts.select<"different" | "cancel">({
					option: "--name",
					message: `The folder ${display} isn't empty. What would you like to do?`,
					options: [
						{ value: "different", label: "Choose a different folder" },
						{ value: "cancel", label: "Cancel" },
					],
				});
				if (action === "cancel") throw canceled("Nothing was created.");
				const suggested = alternateAppName(name);
				const nextTarget = await prompts.text({
					option: "--name",
					message: "Where would you like to create your project?",
					placeholder: suggested,
					defaultValue: suggested,
					validate: (value) => validateProjectTarget(value, suggested),
				});
				const trimmed = nextTarget.trim() || suggested;
				if (isCurrentDirInput(trimmed)) {
					dir = base;
					name = packageNameFromDir(base, DEFAULT_APP_NAME);
				} else {
					dir = resolve(base, trimmed);
					name = packageNameFromDir(dir, DEFAULT_APP_NAME);
				}
			}
			chosen.name = name;
			let framework: ScaffoldFramework;
			if (chosen.framework !== undefined) {
				framework = chosen.framework;
			} else if (mode.interactive) {
				framework = await chooseFramework();
			} else {
				throw new CliError({
					reason: "missing_framework",
					message:
						"Can't create a new app without --framework in non-interactive mode.",
					rows: [
						["Folder", initialDir],
						[
							"Cause",
							"The folder has no package.json, so init creates an app first.",
						],
					],
					fix: {
						text: "Pass --framework, then run:",
						command: initLine({ framework: "hono" }),
					},
					data: { option: "--framework" },
				});
			}
			chosen.framework = framework;
			if (flaggedPm === undefined && ask) {
				packageManager = await askPackageManager();
			}
			chosen.packageManager = packageManager;
			if (!opts.yes && !mode.interactive && !opts["dry-run"]) {
				throw new CliError({
					reason: "confirmation_required",
					message: "Can't create an app without --yes in non-interactive mode.",
					rows: [
						["Folder", dir],
						["Framework", FRAMEWORK_LABELS[framework]],
					],
					fix: {
						text: "Pass --yes, then run:",
						command: `${initLine()} --yes`,
					},
					data: {
						option: "--yes",
						effects: { create: { framework, name, dir } },
					},
				});
			}
			if (!(await isFolderAvailable(dir))) {
				throw new CliError({
					reason: "file_exists",
					message: `Can't create ${name}. The folder isn't empty.`,
					rows: [["Folder", dir]],
					fix: {
						text: "Pick another name, then run:",
						command: initLine({ name: alternateAppName(name) }),
					},
					data: { path: dir },
				});
			}
			const starter = buildStarterFiles(framework, name, packageManager);
			pendingScaffold = { framework, name, dir, starter };
			enter = resolve(dir) === resolve(base) ? null : cd(dir);
		}

		const cwd = pendingScaffold?.dir ?? initialDir;
		const manifestBefore =
			pendingScaffold === null
				? await readFile(join(cwd, "package.json"), "utf8")
				: null;
		const project: Project =
			pendingScaffold !== null
				? {
						cwd,
						packageManager,
						framework: pendingScaffold.framework,
						typescript: true,
						srcDir: pendingScaffold.starter.dirs.has("src"),
						env: {},
						encryptedEnv: [],
					}
				: await detectProject(cwd);
		const detectedPm = pendingScaffold === null ? basePm : packageManager;
		if (flaggedPm === undefined) packageManager = detectedPm ?? packageManager;

		const dependencies =
			manifestBefore !== null
				? await readDependencies(cwd, manifestBefore)
				: {};
		const hasDependencyRules =
			!!dependencies.nuxt ||
			!!dependencies["@senly/nuxt"] ||
			!!dependencies["@walletconnect/universal-provider"];
		if (
			ask &&
			opts.install &&
			!opts["dry-run"] &&
			dependencies["@senly/core"] &&
			!(await resolvable(cwd, "@senly/core")) &&
			manifestBefore !== null &&
			!(await planDependencyOverrides(
				cwd,
				packageManager,
				manifestBefore,
				new Set(Object.keys(dependencies)),
			))
		) {
			if (!flaggedPm && !detectedPm) packageManager = await askPackageManager();
			const action = await prompts.select({
				option: "--install",
				message:
					"Senly is listed in package.json but is missing from node_modules",
				options: [
					{
						value: "resume",
						label: "Resume installation",
						hint: `${packageManager} install · keep project files`,
					},
					{ value: "setup", label: "Review setup from the start" },
					{ value: "cancel", label: "Cancel" },
				],
			});
			if (action === "cancel") throw canceled();
			if (action === "resume") {
				const result = await installDependencies({
					cwd,
					folder: cd(cwd),
					commands: [[packageManager, "install"]],
					manager: packageManager,
					interactive: true,
					packageCount: 0,
					starter: true,
					fixedManager: hasDependencyRules,
					prompts,
					output,
				});
				packageManager = result.manager;
				noteRun({ packageManager });
				output.nextSteps([
					...(enter ? [nextStep("Go to the app", enter)] : []),
					...result.remaining.map((args) =>
						nextStep("Install dependencies", args.join(" ")),
					),
					nextStep("Check the setup", cli(["doctor"])),
				]);
				output.outro(`Finished in ${elapsed()}`);
				return;
			}
		}
		const detected = {
			database:
				pendingScaffold === null
					? detectDatabase({
							dependencies,
							databaseUrl: project.env.DATABASE_URL,
						})
					: null,
			redis: pendingScaffold === null ? detectRedis(dependencies) : null,
			agents: pendingScaffold === null ? detectAgents(cwd) : [],
		};
		const fromFlag = (value: string, flag: string): string =>
			`${value} (from --${flag})`;
		if (pendingScaffold === null) {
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
			const shown = mode.interactive
				? found.filter(([, value]) => value !== NOT_DETECTED)
				: found;
			output.rows(shown);
		}

		if (
			pendingScaffold === null &&
			flaggedPm === undefined &&
			detectedPm === null &&
			ask
		) {
			packageManager = await askPackageManager();
		}
		project.packageManager = packageManager;
		chosen.packageManager = packageManager;

		let framework: FrameworkId;
		if (pendingScaffold !== null) {
			framework = pendingScaffold.framework;
		} else if (chosen.framework !== undefined) {
			framework = chosen.framework;
		} else if (project.framework !== null) {
			framework = project.framework;
		} else if (mode.interactive) {
			framework = await prompts.autocomplete<FrameworkId>({
				option: "--framework",
				message: "Which framework does this app use?",
				placeholder: "Type to filter…",
				options: FRAMEWORK_OPTIONS,
				initialValue: packageManager === "bun" ? "bun" : "node",
				maxItems: 7,
			});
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
					command: initLine({ framework: "hono" }),
				},
				data: { option: "--framework" },
			});
		}
		chosen.framework = framework;
		noteRun({ framework, packageManager });
		const answers: EnvAnswers = {};

		const chooseDatabase = (initialValue: DatabaseId = "postgres") =>
			prompts.select<DatabaseId>({
				option: "--dialect",
				message: "Database",
				options: DATABASE_IDS.map((value) => ({
					value,
					label: DATABASE_LABELS[value],
					hint: value === "postgres" ? "recommended" : undefined,
				})),
				initialValue,
			});
		const chooseRedis = (initialValue: RedisId = "ioredis") =>
			prompts.select<RedisId>({
				option: "--redis",
				message: "Redis client",
				options: REDIS_IDS.map((value) => ({
					value,
					label: REDIS_LABELS[value],
					hint: value === "ioredis" ? "recommended" : "REST + TCP queue",
				})),
				initialValue,
			});
		const enterUrl = () =>
			prompts.password({
				option: "DATABASE_URL",
				validate: (value) =>
					value && /[\r\n]/.test(value)
						? "Enter a single-line database URL."
						: undefined,
				message: `Database URL (e.g. ${databaseUrlPlaceholder(database)}; leave empty to set later)`,
			});
		const chooseAgents = (initialValues: AgentId[]) =>
			prompts.multiselect<AgentId>({
				option: "--agent",
				message: "Coding agents",
				options: AGENT_IDS.map((value) => ({
					value,
					label: AGENT_LABELS[value],
				})),
				initialValues,
				required: false,
			});
		let database: DatabaseId;
		if (opts.dialect !== undefined && isDatabaseId(opts.dialect)) {
			database = opts.dialect;
		} else if (detected.database !== null) {
			database = detected.database;
		} else if (ask) {
			database = await chooseDatabase();
		} else {
			database = "postgres";
		}
		chosen.database = database;
		noteRun({ database });
		if (
			ask &&
			!opts["dry-run"] &&
			!project.env.DATABASE_URL &&
			!process.env.DATABASE_URL &&
			!project.encryptedEnv.includes("DATABASE_URL")
		) {
			answers.databaseUrl = await enterUrl();
		}

		let redis: RedisId;
		if (opts.redis !== undefined && isRedisId(opts.redis)) {
			redis = opts.redis;
		} else if (detected.redis !== null) {
			redis = detected.redis;
		} else if (ask) {
			redis = await chooseRedis();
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
			virtualFiles: pendingScaffold?.starter.files,
			virtualDirs: pendingScaffold?.starter.dirs,
		});
		let tunnel =
			opts.tunnel || (existing?.source.includes("cloudflare(") ?? false);
		if (ask && !tunnel && !skipTunnel) {
			tunnel = await prompts.confirm({
				option: "--tunnel",
				message:
					"Add the dev tunnel? It gives payment callbacks a public URL to this machine.",
				initialValue: false,
			});
		}
		chosen.tunnel = tunnel;

		let agents: AgentId[];
		let askedAgents = false;
		if (flaggedAgents !== undefined) {
			agents = flaggedAgents;
		} else {
			const defaults =
				pendingScaffold !== null ? [] : await defaultAgentSelection(cwd);
			if (ask) {
				askedAgents = true;
				const picked = await chooseAgents(defaults);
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

		const askGit =
			pendingScaffold !== null &&
			!gitFlagged &&
			ask &&
			!(await isInsideGitRepo(pendingScaffold.dir));
		if (askGit) {
			chosen.git = await prompts.confirm({
				option: "--git",
				message: "Initialize a git repository?",
				initialValue: true,
			});
		}

		if (ask && !opts["dry-run"]) {
			const fields = new Map<string, () => Promise<void>>();
			const starter = pendingScaffold;
			if (starter && !opts.framework)
				fields.set("Framework", async () => {
					starter.framework = await chooseFramework(starter.framework);
					framework = starter.framework;
				});
			if (!starter && !opts.framework && !project.framework && !existing)
				fields.set("Framework", async () => {
					framework = await prompts.autocomplete<FrameworkId>({
						option: "--framework",
						message: "Which framework does this app use?",
						options: FRAMEWORK_OPTIONS,
						initialValue: framework,
						maxItems: 7,
					});
				});
			if (!flaggedPm && (starter || !detectedPm))
				fields.set("Package manager", async () => {
					packageManager = await askPackageManager(packageManager);
				});
			if (!opts.dialect && !detected.database)
				fields.set("Database", async () => {
					const before = database;
					database = await chooseDatabase(database);
					if (before !== database && answers.databaseUrl !== undefined)
						answers.databaseUrl = await enterUrl();
				});
			if (answers.databaseUrl !== undefined)
				fields.set("Database URL", async () => {
					answers.databaseUrl = await enterUrl();
				});
			if (!opts.redis && !detected.redis)
				fields.set("Redis client", async () => {
					redis = await chooseRedis(redis);
				});
			if (
				!skipTunnel &&
				!opts.tunnel &&
				!existing?.source.includes("cloudflare(")
			)
				fields.set("Dev tunnel", async () => {
					tunnel = !tunnel;
				});
			if (!flaggedAgents)
				fields.set("Coding agents", async () => {
					agents = await chooseAgents(agents);
				});
			if (askGit)
				fields.set("Git", async () => {
					chosen.git = !chosen.git;
				});
			for (;;) {
				const summary: Row[] = [
					["Project", plain(relative(process.cwd(), cwd) || ".")],
					["Framework", FRAMEWORK_LABELS[framework]],
					["Package manager", packageManager],
					["Database", DATABASE_LABELS[database]],
					[
						"Database URL",
						answers.databaseUrl ||
						project.env.DATABASE_URL ||
						project.encryptedEnv.includes("DATABASE_URL")
							? "Configured"
							: "Set later",
					],
					["Redis client", REDIS_LABELS[redis]],
					["Dev tunnel", tunnel ? "On" : "Off"],
					[
						"Coding agents",
						agents.map((id) => AGENT_LABELS[id]).join(", ") || "None",
					],
				];
				if (starter) summary.push(["Git", chosen.git ? "Initialize" : "Skip"]);
				output.rows(summary);
				const review = await prompts.select({
					option: "--yes",
					message: "Review setup",
					options: [
						{
							value: "continue",
							label: starter
								? opts.install
									? "Create app and install dependencies"
									: "Create app"
								: "Preview file changes",
						},
						...(fields.size
							? [{ value: "edit", label: "Change a selection" }]
							: []),
						{ value: "cancel", label: "Cancel" },
					],
				});
				if (review === "continue") break;
				if (review === "cancel") throw canceled("Nothing was written.");
				const field = await prompts.select({
					option: "--yes",
					message: "Change a selection",
					options: [
						...summary.flatMap(([value, hint]) =>
							fields.has(value) ? [{ value, label: value, hint }] : [],
						),
						{ value: "back", label: "Back to review" },
					],
				});
				await fields.get(field)?.();
			}
			if (
				starter &&
				(starter.framework !== project.framework ||
					packageManager !== project.packageManager)
			) {
				starter.starter = buildStarterFiles(
					starter.framework,
					starter.name,
					packageManager,
				);
				project.srcDir = starter.starter.dirs.has("src");
				project.framework = starter.framework;
			}
			project.packageManager = packageManager;
			Object.assign(chosen, {
				framework,
				packageManager,
				database,
				redis,
				tunnel,
				agents,
			});
			noteRun({ framework, packageManager, database, redis, agents });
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
			virtualFiles: pendingScaffold?.starter.files,
			virtualDirs: pendingScaffold?.starter.dirs,
		});
		if (pendingScaffold) {
			const pkg = plan.files.find(
				(file) => file.path === "package.json" && file.status === "update",
			);
			if (pkg) pendingScaffold.starter.files.set(pkg.path, pkg.after);
		}
		const writes = plan.files.filter(
			(file) =>
				file.status === "create" ||
				(file.status === "update" &&
					!(pendingScaffold && file.path === "package.json")),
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
		const starterEntries =
			pendingScaffold === null
				? []
				: [...pendingScaffold.starter.files.keys()].flatMap((path) =>
						changes.some((change) => change.path === path)
							? []
							: [{ path, label: STATUS_LABELS.create }],
					);
		const treeEntries = [
			...starterEntries,
			...changes.map(({ path, status }) => ({
				path,
				label:
					path === plan.env.path && plan.env.added.length > 0
						? `${pendingScaffold !== null ? STATUS_LABELS.create : STATUS_LABELS[status]}: ${plan.env.added.length} keys`
						: pendingScaffold !== null && status !== "manual"
							? STATUS_LABELS.create
							: STATUS_LABELS[status],
			})),
		];
		const showPlan = (): void => {
			if (pendingScaffold)
				output.rows([["Target", plain(pendingScaffold.dir)]]);
			output.note(renderTree(treeEntries), "Plan");
			for (const file of plan.files)
				if (file.preview) output.note(file.preview, file.path);
		};
		if (pendingScaffold !== null) {
			const rawManifest = pendingScaffold.starter.files.get("package.json");
			if (rawManifest !== undefined) {
				pendingScaffold.starter.files.set(
					"package.json",
					mergeManifestPackages(
						rawManifest,
						plan.install.packages,
						plan.install.devPackages,
					),
				);
			}
		}
		const installCommands =
			pendingScaffold !== null
				? [[packageManager, "install"]]
				: plan.install.commands;
		const install = opts.install
			? [...plan.install.packages, ...plan.install.devPackages]
			: [];
		const willInstall = opts.install && installCommands.length > 0;
		const commandLines = installCommands.map((argv) => argv.join(" "));
		const command = commandLines.join(" && ");
		const installReport = command === "" ? null : { command, ran: false };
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
		const migrateStep = () =>
			cli([
				"migrate",
				...(migrateConfig === undefined
					? []
					: ["--config", quote(migrateConfig)]),
			]);

		const databaseUrl =
			project.env.DATABASE_URL ||
			(!plan.env.empty.includes("DATABASE_URL") && answers.databaseUrl) ||
			"";

		const warnings: Warning[] = [];
		const showManual = (): void => {
			for (const file of manual) {
				warnings.push({
					reason: "manual_edit_needed",
					message: isDependencyFile(file.path)
						? file.manual
						: `${file.path} exists, so add billing to it by hand.`,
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

		const shouldMigrate = async (): Promise<boolean> => {
			if (!opts.migrate || databaseUrl === "") return false;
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
					return false;
				}
			}
			if (!opts.yes) {
				if (!mode.interactive) return false;
				const enteredNow =
					pendingScaffold !== null &&
					answers.databaseUrl !== undefined &&
					answers.databaseUrl !== "";
				if (!enteredNow) {
					const ok = await prompts.confirm({
						option: "--yes",
						message: willInstall
							? "Run the database migration after installation?"
							: "Run the database migration now?",
						initialValue: true,
					});
					if (!ok) return false;
				}
			}
			return true;
		};
		const migrate = async (): Promise<Migrated> => {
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
						const applying = output.spinner({ indicator: "timer" });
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
					return notMigrated;
				}
				throw error;
			}
		};
		const nextSteps = (migrated: Migrated): NextStep[] => [
			...(enter === null
				? []
				: [
						nextStep(scaffolded ? "Go to the new app" : "Go to the app", enter),
					]),
			...skippedInstall.map((line) =>
				nextStep(
					scaffolded !== null
						? "Install dependencies"
						: line.includes(" -D ")
							? "Install TypeScript types"
							: "Install the Senly packages",
					line,
				),
			),
			...(migrated.report === null
				? [nextStep("Create the billing tables", migrateStep())]
				: []),
			...(scaffolded !== null
				? [nextStep("Start the app", `${packageManager} run dev`)]
				: []),
			...(agents.length === 0 && !askedAgents
				? [nextStep("Teach coding agents to use Senly", cli(["agents"]))]
				: []),
			...migrated.next.map((step) =>
				nextStep("Create Better Auth's tables", step),
			),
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
			changes: [
				...starterEntries.map(({ path }) => ({ path, status: "create" })),
				...changes.map((change) =>
					pendingScaffold && change.status !== "manual"
						? { path: change.path, status: "create" }
						: change,
				),
			],
			manual: manual.map((file) => file.path),
			env: { added: envAdded, empty: plan.env.empty },
			install: installReport,
			agents: written.filter((path) => plan.agents.includes(path)),
			migration: migrated.report,
			outcome,
		});
		const billingPath =
			plan.billing && !(mode.interactive && mode.stdout.tty)
				? plan.billing
				: undefined;
		const notMigrated: Migrated = { report: null, next: [] };

		const finishSession = (
			headline: string,
			steps: NextStep[],
		): SessionClose => {
			if (mode.interactive && !mode.json) {
				for (const warning of warnings) output.warn(warning.message);
				output.success(headline);
				if (plan.billing) output.rows([["Billing file", plan.billing]]);
				output.nextSteps(steps);
				output.outro(`Finished in ${elapsed()}`);
				return { next: [], warnings: [] };
			}
			output.outro(`${headline} · ${elapsed()}`);
			return { next: steps, warnings };
		};

		if (writes.length === 0 && !envChanged && !willInstall) {
			showPlan();
			showManual();
			remind();
			const migrated =
				!opts["dry-run"] && (await shouldMigrate())
					? await migrate()
					: notMigrated;
			const done = finishSession(
				manual.length === 0 ? "Already set up" : "Nothing else to change",
				nextSteps(migrated),
			);
			return {
				json: document("unchanged", [], migrated, []),
				text: billingPath,
				next: done.next,
				warnings: done.warnings,
			};
		}

		if (pendingScaffold === null || !mode.interactive || opts["dry-run"]) {
			showPlan();
		}
		if (
			pendingScaffold === null &&
			(!mode.interactive || opts["dry-run"] || mode.debug)
		) {
			for (const file of writes) {
				if (!file.preview) output.diff(file.path, file.before, file.after);
			}
			if (envChanged) {
				output.diff(
					plan.env.path,
					plan.env.before === null ? null : maskEnv(plan.env.before),
					maskEnv(plan.env.after),
				);
			}
		}

		if (opts["dry-run"]) {
			showManual();
			if (willInstall) output.info(`Planned install: ${command}`);
			output.outro(`Dry run. Nothing was written. ${elapsed()}`);
			return {
				json: document("planned", [], notMigrated, plan.env.added),
				text: billingPath,
				warnings,
			};
		}

		if (!opts.yes && (pendingScaffold === null || !mode.interactive)) {
			const fileCount =
				pendingScaffold !== null
					? treeEntries.length
					: writes.length + (envChanged ? 1 : 0);
			const question = `Write ${count(fileCount, "file")}${install.length > 0 ? ` and install ${count(install.length, "package")}` : willInstall ? ` and run ${command}` : ""}?`;
			if (!mode.interactive) {
				throw new CliError({
					reason: "confirmation_required",
					message: "Can't write files without --yes in non-interactive mode.",
					rows: [
						["Files", String(fileCount)],
						["Install", willInstall ? command : "none"],
					],
					fix: {
						text: "Pass --yes, then run:",
						command: `${initLine()} --yes`,
					},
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
							install: willInstall ? command : null,
						},
					},
				});
			}
			const confirmed = await prompts.confirm({
				option: "--yes",
				message: question,
			});
			if (!confirmed) {
				noteRun({ outcome: "cancelled" });
				output.cancel("Nothing was written.");
				return {
					json: document("unchanged", [], { report: null, next: [] }, []),
				};
			}
		}

		const written: string[] = [];
		const quietReceipts = mode.interactive && pendingScaffold !== null;
		const runMigration = await shouldMigrate();
		if (pendingScaffold === null) {
			await checkPlannedFiles(cwd, [
				{ path: "package.json", before: manifestBefore },
				...writes,
				...(envChanged ? [plan.env] : []),
			]);
		} else {
			const dir = await scaffoldApp({
				cwd: base,
				dir: pendingScaffold.dir,
				name: pendingScaffold.name,
				framework: pendingScaffold.framework,
				packageManager,
				files: pendingScaffold.starter.files,
				dirs: pendingScaffold.starter.dirs,
				fixes: {
					retry: (retryName) => initLine({ name: retryName }),
				},
			});
			scaffolded = {
				framework: pendingScaffold.framework,
				name: pendingScaffold.name,
				dir,
			};
			if (!mode.interactive) output.receipt("Created", pendingScaffold.name);
		}

		for (const file of writes) {
			const path = join(cwd, file.path);
			await mkdir(dirname(path), { recursive: true });
			if (isDependencyFile(file.path) && file.before !== null)
				await replaceDependencyFile(cwd, file, () => projectChanged(file.path));
			else
				await writeFile(path, file.after, {
					flag: file.before === null ? "wx" : "w",
				});
			written.push(file.path);
			if (!quietReceipts) {
				output.receipt(
					file.status === "create" ? "Created" : "Updated",
					file.path,
				);
			}
		}
		if (envChanged) {
			await writeFile(join(cwd, plan.env.path), plan.env.after, {
				flag: plan.env.before === null ? "wx" : "w",
			});
			written.push(plan.env.path);
			if (!quietReceipts) {
				output.receipt(
					plan.env.before === null ? "Created" : "Updated",
					plan.env.added.length === 0
						? plan.env.path
						: `${plan.env.path} (${plan.env.added.join(", ")})`,
				);
			}
		}
		if (quietReceipts && scaffolded !== null) {
			output.step(
				`Created ${scaffolded.name} (${FRAMEWORK_LABELS[scaffolded.framework]}, ${count(treeEntries.length, "file")})`,
			);
		}
		reportCancel({ state: "The project files were written." });
		showManual();

		if (scaffolded !== null && chosen.git) {
			const git = await initGitRepo(cwd);
			if (git.ok) {
				output.step("Initialized Git repository");
			} else {
				const detail = plain(git.stderr);
				warnings.push({
					reason: "git_init_failed",
					message:
						detail === ""
							? "Couldn't initialize a git repository."
							: `Couldn't initialize a git repository: ${detail}`,
				});
			}
		}

		if (willInstall) {
			const target = relative(process.cwd(), cwd);
			if (mode.interactive && target)
				output.rows([["Working folder", plain(target)]]);
			const result = await installDependencies({
				cwd,
				folder: cd(cwd),
				commands: installCommands,
				manager: packageManager,
				interactive: ask,
				packageCount: install.length,
				starter: scaffolded !== null,
				fixedManager:
					hasDependencyRules ||
					plan.files.some((file) => isDependencyFile(file.path)),
				prompts,
				output,
			});
			packageManager = result.manager;
			noteRun({ packageManager });
			if (installReport) installReport.ran = result.remaining.length === 0;
			for (const args of result.remaining) skippedInstall.push(args.join(" "));
		}
		const deferred = willInstall && skippedInstall.length > 0;
		const migrated = runMigration && !deferred ? await migrate() : notMigrated;
		remind();
		const done = finishSession(
			deferred
				? "Files ready. Installation deferred."
				: `Billing is mounted at ${BASE_PATH}`,
			nextSteps(migrated),
		);
		return {
			json: document("created", written, migrated, plan.env.added),
			text: billingPath,
			next: done.next,
			warnings: done.warnings,
		};
	},
});
