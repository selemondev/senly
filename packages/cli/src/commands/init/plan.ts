import { readFile } from "node:fs/promises";
import { join } from "node:path";

import pkg from "../../../package.json" with { type: "json" };
import { CANDIDATES } from "../../core/config";
import { URL_ENV } from "../../core/dev-app";
import {
	exists,
	type FrameworkId,
	type PackageManager,
	type Project,
} from "../../core/project";
import {
	type AgentId,
	type FileChange,
	planAgentFiles,
} from "../agents/targets";
import {
	appendEnv,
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
import { DEV_PORTS, TEMPLATES } from "./templates";
import { addTunnelPlugin } from "./templates/shared";
import type { TemplateContext, TemplateFile } from "./templates/types";

export type FileStatus = "create" | "update" | "unchanged" | "manual";

export interface PlannedFile {
	path: string;
	before: string | null;
	after: string;
	status: FileStatus;
	manual: string;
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

const readText = async (path: string): Promise<string | null> => {
	try {
		return await readFile(path, "utf8");
	} catch {
		return null;
	}
};

interface Manifest {
	name?: string;
	dependencies?: Record<string, string>;
	devDependencies?: Record<string, string>;
}

const readManifest = async (path: string): Promise<Manifest> => {
	const text = await readText(path);
	if (text === null) return {};
	try {
		// SAFETY: every field is optional and only read through `?.`, `??` and Object.keys of a fallback object.
		return JSON.parse(text) as Manifest;
	} catch {
		return {};
	}
};

export const readDependencies = async (
	cwd: string,
): Promise<Record<string, string>> => {
	const pkg = await readManifest(join(cwd, "package.json"));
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
}): Promise<{
	ctx: TemplateContext;
	existing: { path: string; source: string } | null;
}> => {
	const { project, framework } = input;
	const { cwd } = project;
	const pkg = await readManifest(join(cwd, "package.json"));
	const srcDir =
		framework === "next"
			? (await exists(join(cwd, "src/app"), "dir")) ||
				(project.srcDir && !(await exists(join(cwd, "app"), "dir")))
			: framework === "nuxt"
				? await exists(join(cwd, "app"), "dir")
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
	if (input.config !== undefined) {
		const source = await readText(join(cwd, input.config));
		return {
			ctx: { ...ctx, billing: input.config },
			existing:
				source?.includes("createSenly") === true
					? { path: input.config, source }
					: null,
		};
	}
	const own = TEMPLATES[framework](ctx).files.find(
		(file) => file.role === "billing",
	)?.path;
	for (const path of [...(own === undefined ? [] : [own]), ...CANDIDATES]) {
		const source = await readText(join(cwd, path));
		if (source?.includes("createSenly")) {
			return { ctx: { ...ctx, billing: path }, existing: { path, source } };
		}
	}
	return { ctx, existing: null };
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
}): Promise<InitPlan> => {
	const { project, framework } = input;
	const { cwd } = project;
	const { ctx } = await inspectBilling(input);
	const template = TEMPLATES[framework](ctx);

	const files: PlannedFile[] = [];
	const dependencies: string[] = [...CORE_PACKAGES];
	for (const file of template.files) {
		const planned = planFile(
			file,
			await readText(join(cwd, file.path)),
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
	const hasEnv = await exists(join(cwd, ".env"), "file");
	const hasEnvLocal = await exists(join(cwd, ".env.local"), "file");
	const envPath = !hasEnv && hasEnvLocal ? ".env.local" : ".env";
	files.push(planGitignore(await readText(join(cwd, ".gitignore"))));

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
		planAgentsSecrets(agentFiles, await readText(join(cwd, AGENTS_FILE))),
	);
	if (input.agents.includes("claude")) {
		files.push(planClaudeSettings(await readText(join(cwd, CLAUDE_SETTINGS))));
	}
	if (input.agents.includes("cursor")) {
		const before = await readText(join(cwd, CURSORIGNORE));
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
	const envBefore = await readText(join(cwd, envPath));
	const env = appendEnv(envBefore, keys, present, blocks);
	const exampleBefore = await readText(join(cwd, ENV_EXAMPLE));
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

	const pkg = await readManifest(join(cwd, "package.json"));
	const installed = new Set([
		...Object.keys(pkg.dependencies ?? {}),
		...Object.keys(pkg.devDependencies ?? {}),
	]);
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
