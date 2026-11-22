import { readFile, stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

export type PackageManager = "npm" | "pnpm" | "yarn" | "bun";

export type FrameworkId =
	| "next"
	| "nuxt"
	| "sveltekit"
	| "astro"
	| "react-router"
	| "remix"
	| "solid-start"
	| "tanstack-start"
	| "waku"
	| "express"
	| "hono"
	| "elysia"
	| "nitro"
	| "node"
	| "bun";

export interface Project {
	cwd: string;
	packageManager: PackageManager;
	framework: FrameworkId | null;
	typescript: boolean;
	srcDir: boolean;
	env: Record<string, string>;
}

const LOCKFILES: [string, PackageManager][] = [
	["bun.lock", "bun"],
	["bun.lockb", "bun"],
	["pnpm-lock.yaml", "pnpm"],
	["yarn.lock", "yarn"],
	["package-lock.json", "npm"],
];

const FRAMEWORK_DEPS: [FrameworkId, string[]][] = [
	["next", ["next"]],
	["nuxt", ["nuxt"]],
	["sveltekit", ["@sveltejs/kit"]],
	["astro", ["astro"]],
	[
		"react-router",
		["@react-router/dev", "@react-router/node", "@react-router/serve"],
	],
	[
		"remix",
		[
			"@remix-run/dev",
			"@remix-run/node",
			"@remix-run/react",
			"@remix-run/serve",
		],
	],
	["solid-start", ["@solidjs/start"]],
	[
		"tanstack-start",
		["@tanstack/react-start", "@tanstack/solid-start", "@tanstack/start"],
	],
	["waku", ["waku"]],
	["elysia", ["elysia"]],
	["hono", ["hono"]],
	["express", ["express"]],
	["nitro", ["nitropack", "nitro"]],
];

export const ENV_FILES = [
	".env",
	".env.local",
	".env.development",
	".env.development.local",
];

export const exists = async (
	path: string,
	kind?: "file" | "dir",
): Promise<boolean> => {
	try {
		const info = await stat(path);
		if (kind === "dir") return info.isDirectory();
		if (kind === "file") return info.isFile();
		return true;
	} catch {
		return false;
	}
};

const readText = async (path: string): Promise<string | null> => {
	try {
		return await readFile(path, "utf8");
	} catch {
		return null;
	}
};

interface PackageJson {
	dependencies?: Record<string, string>;
	devDependencies?: Record<string, string>;
	packageManager?: string;
}

const readPackageJson = async (cwd: string): Promise<PackageJson> => {
	const text = await readText(join(cwd, "package.json"));
	if (text === null) return {};
	try {
		// SAFETY: every field is optional and read defensively (`in`, optional chaining, string split).
		return JSON.parse(text) as PackageJson;
	} catch {
		return {};
	}
};

export const PACKAGE_MANAGERS: readonly PackageManager[] = [
	"npm",
	"pnpm",
	"yarn",
	"bun",
];

export const isPackageManager = (value: unknown): value is PackageManager =>
	PACKAGE_MANAGERS.some((pm) => pm === value);

const managerOf = async (
	cwd: string,
	pkg: PackageJson,
): Promise<PackageManager | null> => {
	for (let dir = cwd; ; dir = dirname(dir)) {
		for (const [file, manager] of LOCKFILES) {
			if (await exists(join(dir, file), "file")) return manager;
		}
		if (dirname(dir) === dir) break;
	}
	const declared = pkg.packageManager?.split("@")[0];
	return isPackageManager(declared) ? declared : null;
};

export const detectPackageManager = async (
	cwd: string,
): Promise<PackageManager | null> => {
	const root = resolve(cwd);
	return managerOf(root, await readPackageJson(root));
};

export const detectFramework = (
	dependencies: Record<string, string>,
): FrameworkId | null => {
	for (const [framework, names] of FRAMEWORK_DEPS) {
		if (names.some((name) => name in dependencies)) return framework;
	}
	return null;
};

const unquote = (raw: string): string => {
	const value = raw.trim();
	const quote = value[0];
	if (quote === '"' || quote === "'" || quote === "`") {
		const end = value.indexOf(quote, 1);
		const inner = end === -1 ? value.slice(1) : value.slice(1, end);
		return quote === '"' ? inner.replaceAll("\\n", "\n") : inner;
	}
	const comment = value.search(/\s#/);
	return (comment === -1 ? value : value.slice(0, comment)).trim();
};

export const parseEnv = (text: string): Record<string, string> => {
	const env: Record<string, string> = {};
	for (const line of text.split(/\r?\n/)) {
		const match = /^\s*(?:export\s+)?([\w.-]+)\s*=(.*)$/.exec(line);
		if (match?.[1] !== undefined) env[match[1]] = unquote(match[2] ?? "");
	}
	return env;
};

export interface EnvEntry {
	value: string;
	file: string;
}

export const readEnvEntries = async (
	cwd: string,
): Promise<Record<string, EnvEntry>> => {
	const entries: Record<string, EnvEntry> = {};
	for (const file of ENV_FILES) {
		const text = await readText(join(cwd, file));
		if (text === null) continue;
		for (const [key, value] of Object.entries(parseEnv(text))) {
			entries[key] = { value, file };
		}
	}
	return entries;
};

export const readEnvFiles = async (
	cwd: string,
): Promise<Record<string, string>> =>
	Object.fromEntries(
		Object.entries(await readEnvEntries(cwd)).map(([key, entry]) => [
			key,
			entry.value,
		]),
	);

export const detectProject = async (cwd: string): Promise<Project> => {
	const root = resolve(cwd);
	const pkg = await readPackageJson(root);
	const [packageManager, hasTsconfig, srcDir, env] = await Promise.all([
		managerOf(root, pkg).then((manager) => manager ?? "npm"),
		exists(join(root, "tsconfig.json"), "file"),
		exists(join(root, "src"), "dir"),
		readEnvFiles(root),
	]);
	const deps = { ...pkg.devDependencies, ...pkg.dependencies };
	const framework = detectFramework(deps);
	const typescript = hasTsconfig || "typescript" in deps;
	return { cwd: root, packageManager, framework, typescript, srcDir, env };
};

export const runCommand = (
	pm: PackageManager,
	bin: string,
	args: string[],
): string[] => {
	switch (pm) {
		case "npm":
			return ["npx", bin, ...args];
		case "pnpm":
			return ["pnpm", "dlx", bin, ...args];
		case "yarn":
			return ["yarn", "dlx", bin, ...args];
		case "bun":
			return ["bunx", bin, ...args];
	}
};
