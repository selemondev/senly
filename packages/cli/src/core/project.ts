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
	| "bun"
	| "deno";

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

// Full-stack frameworks come first: they often pull in a server library too, and their integration file is the one to write.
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

const ENV_FILES = [".env", ".env.local"];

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
	// Walk up so a package inside a monorepo uses the workspace's lockfile.
	for (let dir = cwd; ; dir = dirname(dir)) {
		for (const [file, manager] of LOCKFILES) {
			if (await exists(join(dir, file), "file")) return manager;
		}
		if (dirname(dir) === dir) break;
	}
	const declared = pkg.packageManager?.split("@")[0];
	return isPackageManager(declared) ? declared : null;
};

/** The project's package manager from a lockfile here or above, else package.json's `packageManager`; null when neither. */
export const detectPackageManager = async (
	cwd: string,
): Promise<PackageManager | null> => {
	const root = resolve(cwd);
	return managerOf(root, await readPackageJson(root));
};

const detectFramework = async (
	cwd: string,
	pkg: PackageJson,
): Promise<FrameworkId | null> => {
	const deps = { ...pkg.devDependencies, ...pkg.dependencies };
	for (const [framework, names] of FRAMEWORK_DEPS) {
		if (names.some((name) => name in deps)) return framework;
	}
	if (
		(await exists(join(cwd, "deno.json"))) ||
		(await exists(join(cwd, "deno.jsonc")))
	)
		return "deno";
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

/** Parses dotenv syntax: `KEY=value`, optional `export`, quotes, and `#` comments. */
export const parseEnv = (text: string): Record<string, string> => {
	const env: Record<string, string> = {};
	for (const line of text.split(/\r?\n/)) {
		const match = /^\s*(?:export\s+)?([\w.-]+)\s*=(.*)$/.exec(line);
		if (match?.[1] !== undefined) env[match[1]] = unquote(match[2] ?? "");
	}
	return env;
};

/** Reads `.env` then `.env.local`; later files win. */
export const readEnvFiles = async (
	cwd: string,
): Promise<Record<string, string>> => {
	const env: Record<string, string> = {};
	for (const file of ENV_FILES) {
		const text = await readText(join(cwd, file));
		if (text !== null) Object.assign(env, parseEnv(text));
	}
	return env;
};

export const detectProject = async (cwd: string): Promise<Project> => {
	const root = resolve(cwd);
	const pkg = await readPackageJson(root);
	const [packageManager, framework, hasTsconfig, srcDir, env] =
		await Promise.all([
			managerOf(root, pkg).then((manager) => manager ?? "npm"),
			detectFramework(root, pkg),
			exists(join(root, "tsconfig.json"), "file"),
			exists(join(root, "src"), "dir"),
			readEnvFiles(root),
		]);
	const typescript =
		hasTsconfig ||
		"typescript" in { ...pkg.devDependencies, ...pkg.dependencies };
	return { cwd: root, packageManager, framework, typescript, srcDir, env };
};

/** The argv that runs a package's bin once, without installing it: npx, pnpm dlx, yarn dlx or bunx. */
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
