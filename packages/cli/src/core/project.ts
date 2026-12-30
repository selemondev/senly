import { readFile, stat } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";

import type * as Dotenvx from "@dotenvx/dotenvx";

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
	encryptedEnv: string[];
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

const PRODUCTION_ENV_FILES = [
	".env",
	".env.local",
	".env.production",
	".env.production.local",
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
	name?: string;
	dependencies?: Record<string, string>;
	devDependencies?: Record<string, string>;
	packageManager?: string;
}

const isString = (value: unknown): value is string =>
	Object.prototype.toString.call(value) === "[object String]";

const isDependencies = (value: unknown): value is Record<string, string> =>
	value instanceof Object &&
	!Array.isArray(value) &&
	Object.values(value).every(isString);

const isPackageJson = (value: unknown): value is PackageJson =>
	value instanceof Object &&
	!Array.isArray(value) &&
	(!("name" in value) || isString(value.name)) &&
	(!("packageManager" in value) || isString(value.packageManager)) &&
	(!("dependencies" in value) || isDependencies(value.dependencies)) &&
	(!("devDependencies" in value) || isDependencies(value.devDependencies));

export const parsePackageJson = (text: string): PackageJson | null => {
	try {
		const value: unknown = JSON.parse(text);
		return isPackageJson(value) ? value : null;
	} catch {
		return null;
	}
};

const readPackageJson = async (cwd: string): Promise<PackageJson> => {
	const text = await readText(join(cwd, "package.json"));
	return text === null ? {} : (parsePackageJson(text) ?? {});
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
	if (isPackageManager(declared)) return declared;
	return (await exists(join(cwd, "pnpm-workspace.yaml"), "file"))
		? "pnpm"
		: null;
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

export interface EnvLine {
	key: string;
	value: string;
	line: number;
}

export const parseEnvLines = (text: string): EnvLine[] =>
	text.split(/\r?\n/).flatMap((line, index) => {
		const match = /^\s*(?:export\s+)?([\w.-]+)\s*=(.*)$/.exec(line);
		return match?.[1] === undefined
			? []
			: [{ key: match[1], value: unquote(match[2] ?? ""), line: index + 1 }];
	});

export const parseEnv = (text: string): Record<string, string> =>
	Object.fromEntries(parseEnvLines(text).map(({ key, value }) => [key, value]));

export interface EnvEntry {
	value: string;
	file: string;
}

export const readEnvEntries = async (
	cwd: string,
	production = false,
): Promise<Record<string, EnvEntry>> => {
	const entries: Record<string, EnvEntry> = {};
	for (const file of production ? PRODUCTION_ENV_FILES : ENV_FILES) {
		const text = await readText(join(cwd, file));
		if (text === null) continue;
		for (const [key, value] of Object.entries(parseEnv(text))) {
			entries[key] = { value, file };
		}
	}
	return entries;
};

export const isEncrypted = (value: string | undefined): boolean =>
	value?.startsWith("encrypted:") === true;

const isDecrypted = (value: string | undefined): value is string =>
	value !== undefined && !isEncrypted(value);

const DECRYPT_ERRORS = [
	"MISSING_ENV_FILE",
	"MISSING_PRIVATE_KEY",
	"INVALID_PRIVATE_KEY",
	"WRONG_PRIVATE_KEY",
	"MISPAIRED_PRIVATE_KEY",
	"DECRYPTION_FAILED",
	"MALFORMED_ENCRYPTED_DATA",
];

const projectDotenvx = (cwd: string): typeof Dotenvx | undefined => {
	const requireFromApp = createRequire(join(cwd, "package.json"));
	try {
		requireFromApp.resolve("@dotenvx/dotenvx");
	} catch {
		return undefined;
	}
	return requireFromApp("@dotenvx/dotenvx");
};

export const hasProjectDotenvx = (cwd: string): boolean =>
	projectDotenvx(cwd) !== undefined;

const decryptWithDotenvx = (cwd: string, files: string[]) => {
	const dotenvx = projectDotenvx(cwd);
	if (dotenvx === undefined) return {};
	const processEnv: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) {
		if (key.startsWith("DOTENV_PRIVATE_KEY") && value !== undefined) {
			processEnv[key] = value;
		}
	}
	try {
		dotenvx.config({
			path: files.map((file) => join(cwd, file)),
			processEnv,
			overload: true,
			quiet: true,
			ignore: DECRYPT_ERRORS,
		});
	} catch {
		return {};
	}
	return processEnv;
};

export type Decryption = "none" | "process environment" | "dotenvx (project)";

export interface DecryptedEnv {
	resolved: Record<string, string>;
	missing: [string, EnvEntry][];
	decryption: Decryption;
}

export const decryptEnvEntries = (
	cwd: string,
	entries: Record<string, EnvEntry>,
): DecryptedEnv => {
	const encrypted = Object.entries(entries).filter(([, entry]) =>
		isEncrypted(entry.value),
	);
	const resolved: Record<string, string> = {};
	const pending: [string, EnvEntry][] = [];
	for (const [key, entry] of encrypted) {
		const current = process.env[key];
		if (isDecrypted(current)) resolved[key] = current;
		else pending.push([key, entry]);
	}
	if (pending.length === 0) {
		return {
			resolved,
			missing: [],
			decryption: encrypted.length === 0 ? "none" : "process environment",
		};
	}
	const present = new Set(Object.values(entries).map((entry) => entry.file));
	const decrypted = decryptWithDotenvx(
		cwd,
		[...new Set([...ENV_FILES, ...PRODUCTION_ENV_FILES])].filter((file) =>
			present.has(file),
		),
	);
	const missing: [string, EnvEntry][] = [];
	for (const [key, entry] of pending) {
		const value = decrypted[key];
		if (isDecrypted(value)) resolved[key] = value;
		else missing.push([key, entry]);
	}
	return {
		resolved,
		missing,
		decryption: missing.length < pending.length ? "dotenvx (project)" : "none",
	};
};

export interface ProjectEnv {
	values: Record<string, string>;
	encrypted: string[];
	files: string[];
	decryption: Decryption;
}

export const readProjectEnv = async (cwd: string): Promise<ProjectEnv> => {
	const entries = await readEnvEntries(cwd);
	const { resolved, missing, decryption } = decryptEnvEntries(cwd, entries);
	const values: Record<string, string> = {};
	for (const [key, entry] of Object.entries(entries)) {
		const value = isEncrypted(entry.value) ? resolved[key] : entry.value;
		if (value !== undefined) values[key] = value;
	}
	const present = new Set(Object.values(entries).map((entry) => entry.file));
	return {
		values,
		encrypted: missing.map(([key]) => key),
		files: ENV_FILES.filter((file) => present.has(file)),
		decryption,
	};
};

export const detectProject = async (cwd: string): Promise<Project> => {
	const root = resolve(cwd);
	const pkg = await readPackageJson(root);
	const [packageManager, hasTsconfig, srcDir, env] = await Promise.all([
		managerOf(root, pkg).then((manager) => manager ?? "npm"),
		exists(join(root, "tsconfig.json"), "file"),
		exists(join(root, "src"), "dir"),
		readProjectEnv(root),
	]);
	const deps = { ...pkg.devDependencies, ...pkg.dependencies };
	const framework = detectFramework(deps);
	const typescript = hasTsconfig || "typescript" in deps;
	return {
		cwd: root,
		packageManager,
		framework,
		typescript,
		srcDir,
		env: env.values,
		encryptedEnv: env.encrypted,
	};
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
