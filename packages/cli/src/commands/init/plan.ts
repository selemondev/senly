import { readFile } from "node:fs/promises";
import { join } from "node:path";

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
import { appendEnv, type EnvAnswers, envKeys } from "./env";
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
	/** What to add by hand when status is "manual". */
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
	/** The packages to add and the command that adds them; empty when everything is installed. */
	install: { packages: string[]; command: string[] };
	/** The coding agent files among `files`, `senly.json` included. */
	agents: string[];
}

const CORE_PACKAGES = ["@senly/core", "@senly/schema"];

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
	/** deno.json's import map, where `deno add` records packages. */
	imports?: Record<string, string>;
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

/** The app's dependencies and devDependencies from package.json; dependencies win on a clash. */
export const readDependencies = async (
	cwd: string,
): Promise<Record<string, string>> => {
	const pkg = await readManifest(join(cwd, "package.json"));
	return { ...pkg.devDependencies, ...pkg.dependencies };
};

/** `acme-shop` or `@acme/shop` -> `Acme Shop`. */
const appNameFrom = (name: string | undefined): string => {
	if (!name) return "My App";
	const words = (name.split("/").at(-1) ?? name)
		.split(/[-_.\s]+/)
		.filter(Boolean);
	return words.length === 0
		? "My App"
		: words.map((word) => word[0]?.toUpperCase() + word.slice(1)).join(" ");
};

/**
 * The template settings for this project, pointed at its billing file: `config` (where the user keeps it, existing or
 * not), else an existing one at the template's own path or a path config discovery searches.
 */
export const inspectBilling = async (input: {
	project: Project;
	framework: FrameworkId;
	basePath: string;
	tunnel: boolean;
	database: DatabaseId;
	redis: RedisId;
	/** Project-relative billing file from --config. */
	config?: string;
}): Promise<{
	ctx: TemplateContext;
	existing: { path: string; source: string } | null;
}> => {
	const { project, framework } = input;
	const { cwd } = project;
	const pkg = await readManifest(join(cwd, "package.json"));
	// Next.js serves a root app/ over src/app, so the layout follows whichever router folder is there.
	const srcDir =
		framework === "next"
			? (await exists(join(cwd, "src/app"), "dir")) ||
				(project.srcDir && !(await exists(join(cwd, "app"), "dir")))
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
	framework: FrameworkId,
	packages: string[],
): string[] => {
	if (framework === "deno")
		return ["deno", "add", ...packages.map((name) => `npm:${name}`)];
	return [pm, pm === "npm" ? "install" : "add", ...packages];
};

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

const planAgentFile = (change: FileChange): PlannedFile => ({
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

/** Whether a `.gitignore` line ignores the root file `name`; negations and folder-only patterns never match. */
const ignores = (line: string, name: string): boolean => {
	const pattern = line
		.trim()
		.replace(/^\//, "")
		.replace(/^(\*\*\/)+/, "");
	if (pattern === "" || pattern.startsWith("#") || pattern.startsWith("!"))
		return false;
	if (pattern.endsWith("/") || pattern.includes("/")) return false;
	const source = pattern
		.split("")
		.map((char) =>
			char === "*"
				? "[^/]*"
				: char === "?"
					? "[^/]"
					: char.replace(/[.+^${}()|[\]\\]/g, "\\$&"),
		)
		.join("");
	return new RegExp(`^${source}$`).test(name);
};

/** Keeps the env file out of git: appends it to `.gitignore`, or creates one that also ignores node_modules. */
const planGitignore = (before: string | null, envPath: string): PlannedFile => {
	const ignored =
		before?.split("\n").some((line) => ignores(line, envPath)) ?? false;
	const after =
		before === null
			? `node_modules\n${envPath}\n`
			: ignored
				? before
				: `${before}${before === "" || before.endsWith("\n") ? "" : "\n"}${envPath}\n`;
	return {
		path: ".gitignore",
		before,
		after,
		status: before === null ? "create" : ignored ? "unchanged" : "update",
		manual: "",
	};
};

/** Works out every change init would make, without writing anything. */
export const planInit = async (input: {
	project: Project;
	framework: FrameworkId;
	basePath: string;
	tunnel: boolean;
	database: DatabaseId;
	redis: RedisId;
	answers: EnvAnswers;
	/** Coding agents to write Senly instructions for; none leaves agent files and senly.json alone. */
	agents: readonly AgentId[];
	/** Project-relative billing file from --config. */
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
		// By what the file ends up importing, so a re-run still installs what an earlier --no-install run skipped, and a
		// user's own billing file (say, on MySQL) doesn't pull in pg.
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
	files.push(planGitignore(await readText(join(cwd, ".gitignore")), envPath));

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
				).map(planAgentFile);
	files.push(...agentFiles);

	const envBefore = await readText(join(cwd, envPath));
	const env = appendEnv(
		envBefore,
		envKeys({
			answers: input.answers,
			tunnel: input.tunnel,
			database: input.database,
			redis: input.redis,
			appUrl: URL_ENV.some((key) => Object.hasOwn(project.env, key))
				? null
				: `http://localhost:${DEV_PORTS[framework]}`,
		}),
		project.env,
	);

	const pkg = await readManifest(join(cwd, "package.json"));
	const deno = await readManifest(join(cwd, "deno.json"));
	const installed = new Set([
		...Object.keys(pkg.dependencies ?? {}),
		...Object.keys(pkg.devDependencies ?? {}),
		...Object.keys(deno.imports ?? {}),
	]);
	const packages = [...new Set(dependencies)].filter(
		(name) => !installed.has(name),
	);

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
			command:
				packages.length === 0
					? []
					: installCommand(project.packageManager, framework, packages),
		},
		agents: agentFiles.map((file) => file.path),
	};
};

interface TreeNode {
	children: Map<string, TreeNode>;
	label?: string;
}

/** Draws project-relative paths as a tree, with a label after each file. */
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
