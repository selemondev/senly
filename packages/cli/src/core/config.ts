import { join, relative, resolve } from "node:path";

import { createJiti } from "jiti";

import { CliError } from "./errors";
import { exists, readEnvFiles } from "./project";

export interface LoadedConfig {
	path: string;
	instance: {
		$schema: unknown;
		options: {
			basePath?: string;
			baseURL?: string;
			database?: unknown;
			plugins?: { id: string }[];
		};
	};
	basePath: string;
	baseURL: string | undefined;
}

const CANDIDATES = [
	"src/billing.ts",
	"lib/billing.ts",
	"billing.ts",
	"src/lib/billing.ts",
];
const DEFAULT_BASE_PATH = "/api/billing";

const findConfig = async (
	cwd: string,
	config: string | undefined,
): Promise<string> => {
	if (config !== undefined) {
		const path = resolve(cwd, config);
		if (await exists(path, "file")) return path;
		throw new CliError({
			code: "CONFIG_NOT_FOUND",
			message: "Billing config not found",
			why: `There's no file at ${path}.`,
			fix: "Pass the path to your billing file with --config, or run npx @senly/cli init",
		});
	}
	for (const candidate of CANDIDATES) {
		const path = join(cwd, candidate);
		if (await exists(path, "file")) return path;
	}
	throw new CliError({
		code: "CONFIG_NOT_FOUND",
		message: "Billing config not found",
		why: `Looked for ${CANDIDATES.join(", ")} in ${cwd}.`,
		fix: "npx @senly/cli init",
	});
};

const isInstance = (value: unknown): value is LoadedConfig["instance"] =>
	typeof value === "object" &&
	value !== null &&
	"$schema" in value &&
	"options" in value;

/** Finds the billing file, loads it (TypeScript and tsconfig paths) and returns the Senly instance it exports. */
export const discoverConfig = async (opts: {
	cwd: string;
	config?: string;
}): Promise<LoadedConfig> => {
	const cwd = resolve(opts.cwd);
	const path = await findConfig(cwd, opts.config);
	const shown = relative(cwd, path) || path;

	// Frameworks load .env before the config runs; existing variables still win.
	for (const [key, value] of Object.entries(await readEnvFiles(cwd))) {
		process.env[key] ??= value;
	}

	const tsconfig = join(cwd, "tsconfig.json");
	const jiti = createJiti(import.meta.url, {
		interopDefault: true,
		moduleCache: false,
		tsconfigPaths: (await exists(tsconfig, "file")) ? tsconfig : false,
	});

	// SENLY_INTROSPECT stops createSenly from connecting to Redis or starting workers while we only read the instance.
	const introspect = process.env.SENLY_INTROSPECT;
	process.env.SENLY_INTROSPECT = "1";
	let mod: Record<string, unknown>;
	try {
		mod = await jiti.import<Record<string, unknown>>(path);
	} catch (error) {
		throw new CliError({
			code: "CONFIG_LOAD_FAILED",
			message: `Couldn't load ${shown}`,
			why: error instanceof Error ? error.message : String(error),
			fix: `Fix the error in ${shown}, then run the command again`,
		});
	} finally {
		if (introspect === undefined) delete process.env.SENLY_INTROSPECT;
		else process.env.SENLY_INTROSPECT = introspect;
	}

	// The named `billing` export wins, then the default, then any other export that looks like an instance.
	const instance = [mod.billing, mod.default, ...Object.values(mod)].find(
		isInstance,
	);
	if (instance === undefined) {
		throw new CliError({
			code: "CONFIG_LOAD_FAILED",
			message: `${shown} doesn't export a Senly instance`,
			why: "Expected an export created with createSenly, named billing or default.",
			fix: `Add to ${shown}: export const billing = createSenly({ ... })`,
		});
	}

	return {
		path,
		instance,
		basePath: instance.options.basePath || DEFAULT_BASE_PATH,
		baseURL: instance.options.baseURL || undefined,
	};
};
