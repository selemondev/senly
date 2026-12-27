import { readFile } from "node:fs/promises";
import { join } from "node:path";

import pkg from "../../../package.json" with { type: "json" };
import { CANDIDATES } from "../../core/config";
import { URL_ENV } from "../../core/dev-app";
import { CliError } from "../../core/errors";
import {
	exists,
	type FrameworkId,
	type PackageManager,
	parsePackageJson,
	type Project,
	readEnvEntries,
} from "../../core/project";
import {
	type AgentId,
	type FileChange,
	planAgentFiles,
} from "../agents/targets";
import { planDependencyOverrides } from "./dependency-overrides";
import {
	appendEnv,
	fillDatabaseUrl,
	type EnvAnswers,
	envKeys,
	namesOnly,
	providerBlocks,
} from "./env";
import {
	AGENTS_FILE,
	appendLines,
	CLAUDE_DENY,
	CLAUDE_SETTINGS,
	CURSORIGNORE,
	CURSORIGNORE_LINES,
	ENV_EXAMPLE,
	GITIGNORE_ENV_LINES,
	mergeClaudeSettings,
	upsertSecretsSection,
} from "./secrets";
import type { DatabaseId, RedisId } from "./stack";
import { type JsonValue } from "./starters/shared";
import { DEV_PORTS, TEMPLATES } from "./templates";
import { nuxtModuleConfig } from "./templates/nuxt-module";
import { addTunnelPlugin } from "./templates/shared";
import type { TemplateContext, TemplateFile } from "./templates/types";

export type FileStatus = "create" | "update" | "unchanged" | "manual";

export interface PlannedFile {
	path: string;
	before: string | null;
	after: string;
	status: FileStatus;
	manual: string;
	preview?: string;
}

export interface InitPlan {
	framework: FrameworkId;
	billing: string;
	files: PlannedFile[];
	env: {
		path: string;
		before: string | null;
		after: string;
		added: string[];
		empty: string[];
	};
	install: { packages: string[]; devPackages: string[]; commands: string[][] };
	agents: string[];
}

export const RUNTIME_ONLY_PACKAGES = ["bullmq"];

const CORE_PACKAGES = [
	"@senly/core",
	"@senly/schema",
	...RUNTIME_ONLY_PACKAGES,
];

export const projectChanged = (path: string) =>
	new CliError({
		reason: "project_changed",
		message:
			"Setup stopped because a project file changed or could not be read.",
		rows: [["File", path]],
		fix: {
			text: "Check the file and run init again to review the updated plan.",
		},
		data: { path },
	});

const readText = async (path: string): Promise<string | null> => {
	try {
		return await readFile(path, "utf8");
	} catch (error) {
		if (error instanceof Error && "code" in error && error.code === "ENOENT")
			return null;
		throw projectChanged(path);
	}
};

export const checkPlannedFiles = async (
	cwd: string,
	files: readonly Pick<PlannedFile, "path" | "before">[],
) => {
	for (const file of files) {
		const path = join(cwd, file.path);
		if ((await readText(path)) !== file.before) throw projectChanged(path);
	}
};

interface Manifest {
	name?: string;
	dependencies?: Record<string, string>;
	devDependencies?: Record<string, string>;
}

const readManifest = async (
	path: string,
	virtualText?: string | null,
): Promise<Manifest> => {
	const text = virtualText === undefined ? await readText(path) : virtualText;
	if (text === null) return {};
	const manifest = parsePackageJson(text);
	if (!manifest)
		throw new CliError({
			reason: "invalid_manifest",
			message: "Cannot read project settings from package.json.",
			rows: [["File", path]],
			fix: {
				text: "Check the JSON, name, packageManager and dependency versions, then run init again.",
			},
			data: { path },
		});
	return manifest;
};

const hasVirtualDir = (
	files: ReadonlyMap<string, string>,
	dirs: ReadonlySet<string> | undefined,
	dir: string,
): boolean => {
	const prefix = `${dir}/`;
	if (dirs?.has(dir) === true) return true;
	for (const path of files.keys()) {
		if (path.startsWith(prefix)) return true;
	}
	return false;
};

export const readDependencies = async (
	cwd: string,
	manifest?: string,
): Promise<Record<string, string>> => {
	const pkg = await readManifest(join(cwd, "package.json"), manifest);
	return { ...pkg.devDependencies, ...pkg.dependencies };
};

const appNameFrom = (name: string | undefined): string => {
	if (!name) return "My App";
	const words = (name.split("/").at(-1) ?? name)
		.split(/[-_.\s]+/)
		.filter(Boolean);
	return words.length === 0
		? "My App"
		: words.map((word) => word[0]?.toUpperCase() + word.slice(1)).join(" ");
};

export const inspectBilling = async (input: {
	project: Project;
	framework: FrameworkId;
	basePath: string;
	tunnel: boolean;
	database: DatabaseId;
	redis: RedisId;
	config?: string;
	virtualFiles?: ReadonlyMap<string, string>;
	virtualDirs?: ReadonlySet<string>;
}): Promise<{
	ctx: TemplateContext;
	existing: { path: string; source: string } | null;
}> => {
	const { project, framework, virtualFiles, virtualDirs } = input;
	const { cwd } = project;
	const readProjectFile = (rel: string): Promise<string | null> =>
		virtualFiles !== undefined
			? Promise.resolve(virtualFiles.get(rel) ?? null)
			: readText(join(cwd, rel));
	const hasProjectDir = (rel: string): Promise<boolean> =>
		virtualFiles !== undefined
			? Promise.resolve(hasVirtualDir(virtualFiles, virtualDirs, rel))
			: exists(join(cwd, rel), "dir");
	const pkg = await readManifest(
		join(cwd, "package.json"),
		virtualFiles !== undefined
			? (virtualFiles.get("package.json") ?? null)
			: undefined,
	);
	const srcDir =
		framework === "next"
			? (await hasProjectDir("src/app")) ||
				(project.srcDir && !(await hasProjectDir("app")))
			: framework === "nuxt"
				? await hasProjectDir("app")
				: project.srcDir;
	const ctx: TemplateContext = {
		srcDir,
		basePath: input.basePath,
		ts: project.typescript,
		appName: appNameFrom(pkg.name),
		tunnel: input.tunnel,
		database: input.database,
		redis: input.redis,
		dependencies: { ...pkg.devDependencies, ...pkg.dependencies },
	};
	const own = TEMPLATES[framework](ctx).files.find(
		(file) => file.role === "billing",
	)?.path;
	const candidates =
		input.config !== undefined
			? [input.config]
			: [...new Set([own, ...CANDIDATES])];
	let existing = null;
	for (const path of candidates) {
		if (path === undefined) continue;
		const source = await readProjectFile(path);
		if (
			source?.includes("createSenly") ||
			(framework === "nuxt" && source?.includes("defineSenlyConfig"))
		) {
			existing = { path, source };
			break;
		}
	}
	ctx.billing = existing?.path ?? input.config;
	if (framework === "nuxt") {
		ctx.nuxtConfig = await nuxtModuleConfig(
			ctx,
			existing?.source ?? null,
			readProjectFile,
		);
	}
	return { ctx, existing };
};

const SENLY_PACKAGE_VERSIONS = new Map<string, string>([
	["bullmq", "^6.7.6"],
	["pg", "^8.23.1"],
	["@types/pg", "^8.23.1"],
	["mysql2", "^3.27.0"],
	["ioredis", "^6.0.0"],
	["@upstash/redis", "^1.41.1"],
	["@hono/node-server", "^2.1.11"],
]);

const packageVersion = (name: string): string => {
	if (name.startsWith("@senly/")) {
		if (pkg.version.includes("-")) return pkg.version;
		return pkg.version === "0.0.0" ? "latest" : `^${pkg.version}`;
	}
	return SENLY_PACKAGE_VERSIONS.get(name) ?? "latest";
};

const sortRecord = (entries: Record<string, string>): Record<string, string> =>
	Object.fromEntries(
		Object.entries(entries).toSorted(([a], [b]) => a.localeCompare(b)),
	);

interface StarterManifest extends Manifest {
	[key: string]: JsonValue | undefined;
}

export const mergeManifestPackages = (
	manifestText: string,
	packages: readonly string[],
	devPackages: readonly string[],
): string => {
	// SAFETY: starter package.json files are produced by json() from JsonValue objects; optional dependency maps are merged into new string records.
	const parsed = JSON.parse(manifestText) as StarterManifest;
	const deps = { ...parsed.dependencies };
	for (const name of packages) {
		if (!(name in deps)) deps[name] = packageVersion(name);
	}
	const devDeps = { ...parsed.devDependencies };
	for (const name of devPackages) {
		if (!(name in devDeps)) devDeps[name] = packageVersion(name);
	}
	const next: StarterManifest = { ...parsed };
	if (Object.keys(deps).length > 0) next.dependencies = sortRecord(deps);
	if (Object.keys(devDeps).length > 0)
		next.devDependencies = sortRecord(devDeps);
	return `${JSON.stringify(next, null, 2)}\n`;
};

export const installCommand = (
	pm: PackageManager,
	packages: string[],
): string[] => [
	pm,
	pm === "npm" ? "install" : "add",
	...packages.map((name) =>
		name.startsWith("@senly/") && pkg.version.includes("-")
			? `${name}@${pkg.version}`
			: name,
	),
];

const planFile = (
	file: TemplateFile,
	before: string | null,
	tunnel: boolean,
): PlannedFile => {
	const planned = (after: string | null): PlannedFile =>
		after === null
			? {
					path: file.path,
					before,
					after: before ?? "",
					status: "manual",
					manual: file.manual,
				}
			: {
					path: file.path,
					before,
					after,
					status: before === after ? "unchanged" : "update",
					manual: file.manual,
				};
	if (before === null && file.patchOnly) return planned(null);
	if (before === null) {
		return {
			path: file.path,
			before,
			after: file.content,
			status: "create",
			manual: file.manual,
		};
	}
	if (before === file.content) return planned(before);
	const done =
		file.done ?? ((text: string) => text.includes("billing.handler"));
	if (done(before)) {
		return planned(
			file.role === "billing" && tunnel ? addTunnelPlugin(before) : before,
		);
	}
	return planned(file.patch?.(before) ?? null);
};

const planChange = (change: FileChange): PlannedFile => ({
	path: change.path,
	before: change.before,
	after: change.after,
	status:
		change.before === null
			? "create"
			: change.before === change.after
				? "unchanged"
				: "update",
	manual: "",
});

const STUDIO_DIR = ".senly";

const ignoresDirectory = (line: string, name: string): boolean => {
	const pattern = line
		.trim()
		.replace(/^\//, "")
		.replace(/^(\*\*\/)+/, "")
		.replace(/\/+$/, "");
	return pattern === name;
};

const planGitignore = (before: string | null): PlannedFile => {
	const studioIgnored = (before ?? "")
		.split("\n")
		.some((line) => ignoresDirectory(line, STUDIO_DIR));
	return planChange({
		path: ".gitignore",
		before,
		after: appendLines(before ?? "node_modules\n", [
			...GITIGNORE_ENV_LINES,
			...(studioIgnored ? [] : [`${STUDIO_DIR}/`]),
		]),
	});
};

const planAgentsSecrets = (
	agentFiles: PlannedFile[],
	before: string | null,
): PlannedFile => {
	const planned = agentFiles.find((file) => file.path === AGENTS_FILE);
	return planChange({
		path: AGENTS_FILE,
		before,
		after: upsertSecretsSection(planned?.after ?? before),
	});
};

const planClaudeSettings = (before: string | null): PlannedFile => {
	const after = mergeClaudeSettings(before);
	if (after !== null)
		return planChange({ path: CLAUDE_SETTINGS, before, after });
	return {
		path: CLAUDE_SETTINGS,
		before,
		after: before ?? "",
		status: "manual",
		manual: `Add these entries to permissions.deny:\n${CLAUDE_DENY.map((rule) => `  "${rule}"`).join(",\n")}`,
	};
};

export const planInit = async (input: {
	project: Project;
	framework: FrameworkId;
	basePath: string;
	tunnel: boolean;
	database: DatabaseId;
	redis: RedisId;
	answers: EnvAnswers;
	agents: readonly AgentId[];
	config?: string;
	virtualFiles?: ReadonlyMap<string, string>;
	virtualDirs?: ReadonlySet<string>;
}): Promise<InitPlan> => {
	const { project, framework, virtualFiles } = input;
	const { cwd } = project;
	const readProjectFile = (rel: string): Promise<string | null> =>
		virtualFiles !== undefined
			? Promise.resolve(virtualFiles.get(rel) ?? null)
			: readText(join(cwd, rel));
	const hasProjectFile = (rel: string): Promise<boolean> =>
		virtualFiles !== undefined
			? Promise.resolve(virtualFiles.has(rel))
			: exists(join(cwd, rel), "file");
	const { ctx } = await inspectBilling(input);
	const template = TEMPLATES[framework](ctx);

	const files: PlannedFile[] = [];
	const dependencies: string[] = [
		...CORE_PACKAGES,
		...(template.runtimeDependencies ?? []),
	];
	for (const file of template.files) {
		const planned = planFile(
			file,
			await readProjectFile(file.path),
			input.tunnel,
		);
		files.push(planned);
		dependencies.push(
			...file.dependencies.filter(
				(name) =>
					planned.after.includes(`"${name}"`) ||
					planned.after.includes(`"${name}/`),
			),
		);
	}
	const billing =
		template.files.find((file) => file.role === "billing")?.path ?? "";
	const hasEnv = await hasProjectFile(".env");
	const hasEnvLocal = await hasProjectFile(".env.local");
	const envPath = !hasEnv && hasEnvLocal ? ".env.local" : ".env";
	files.push(planGitignore(await readProjectFile(".gitignore")));

	const agentFiles =
		input.agents.length === 0
			? []
			: (
					await planAgentFiles(
						cwd,
						input.agents,
						project.packageManager,
						billing || undefined,
					)
				).map(planChange);
	files.push(
		...agentFiles.filter((file) => file.path !== AGENTS_FILE),
		planAgentsSecrets(agentFiles, await readProjectFile(AGENTS_FILE)),
	);
	if (input.agents.includes("claude")) {
		files.push(planClaudeSettings(await readProjectFile(CLAUDE_SETTINGS)));
	}
	if (input.agents.includes("cursor")) {
		const before = await readProjectFile(CURSORIGNORE);
		files.push(
			planChange({
				path: CURSORIGNORE,
				before,
				after: appendLines(before, CURSORIGNORE_LINES),
			}),
		);
	}

	const present = {
		...project.env,
		...Object.fromEntries(
			project.encryptedEnv.map((name) => [name, "encrypted:"]),
		),
	};
	const keys = envKeys({
		answers: input.answers,
		tunnel: input.tunnel,
		database: input.database,
		redis: input.redis,
		appUrl: URL_ENV.some((key) => Object.hasOwn(present, key))
			? null
			: `http://localhost:${DEV_PORTS[framework]}`,
	});
	const blocks = providerBlocks();
	if (input.database === "mysql") {
		blocks.unshift({
			title:
				"MySQL without TLS (optional). Paste the trusted public PEM with \\n between lines.",
			keys: [{ key: "MYSQL_SERVER_PUBLIC_KEY", value: "" }],
		});
	}
	const envBefore = await readProjectFile(envPath);
	let initial = envBefore;
	const url = input.answers.databaseUrl;
	if (
		url &&
		envBefore &&
		present.DATABASE_URL === "" &&
		(await readEnvEntries(project.cwd)).DATABASE_URL?.file === envPath
	) {
		initial = fillDatabaseUrl(envBefore, url);
		if (initial !== envBefore) present.DATABASE_URL = url;
	}
	const env = appendEnv(initial, keys, present, blocks);
	const exampleBefore = await readProjectFile(ENV_EXAMPLE);
	files.push(
		planChange({
			path: ENV_EXAMPLE,
			before: exampleBefore,
			after: appendEnv(
				exampleBefore,
				namesOnly(keys),
				{},
				blocks.map((block) => ({ ...block, keys: namesOnly(block.keys) })),
			).content,
		}),
	);

	const manifest = await readProjectFile("package.json");
	const pkg = await readManifest(join(cwd, "package.json"), manifest);
	const installed = new Set([
		...Object.keys(pkg.dependencies ?? {}),
		...Object.keys(pkg.devDependencies ?? {}),
	]);
	const overrides = manifest
		? await planDependencyOverrides(
				cwd,
				project.packageManager,
				manifest,
				new Set([...installed, ...dependencies]),
			)
		: undefined;
	if (overrides) files.push(overrides);
	const refresh =
		overrides?.status === "create" || overrides?.status === "update";
	const wanted = [...new Set(dependencies)];
	const packages = wanted.filter((name) => !installed.has(name));
	const devPackages =
		ctx.ts && wanted.includes("pg") && !installed.has("@types/pg")
			? ["@types/pg"]
			: [];

	return {
		framework,
		billing,
		files,
		env: {
			path: envPath,
			before: envBefore,
			after: env.content,
			added: env.added,
			empty: env.empty,
		},
		install: {
			packages,
			devPackages,
			commands: [
				...(refresh && !packages.length && !devPackages.length
					? [[project.packageManager, "install"]]
					: []),
				...(packages.length === 0
					? []
					: [installCommand(project.packageManager, packages)]),
				...(devPackages.length === 0
					? []
					: [installCommand(project.packageManager, ["-D", ...devPackages])]),
			],
		},
		agents: agentFiles.map((file) => file.path),
	};
};

interface TreeNode {
	children: Map<string, TreeNode>;
	label?: string;
}

export const renderTree = (
	entries: { path: string; label: string }[],
): string => {
	const root: TreeNode = { children: new Map() };
	for (const { path, label } of entries) {
		let node = root;
		for (const part of path.split("/")) {
			let child = node.children.get(part);
			if (child === undefined) {
				child = { children: new Map() };
				node.children.set(part, child);
			}
			node = child;
		}
		node.label = label;
	}
	const lines: string[] = [];
	const walk = (node: TreeNode, prefix: string): void => {
		const children = [...node.children];
		children.forEach(([name, child], index) => {
			const last = index === children.length - 1;
			const isDir = child.children.size > 0;
			lines.push(
				`${prefix}${last ? "└─ " : "├─ "}${name}${isDir ? "/" : ""}${child.label === undefined ? "" : `  ${child.label}`}`,
			);
			walk(child, `${prefix}${last ? "   " : "│  "}`);
		});
	};
	walk(root, "");
	return lines.join("\n");
};
