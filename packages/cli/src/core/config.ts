import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { BILLING_FILE_CANDIDATES } from "@senly/shared";
import { createJiti } from "jiti";

import { CliError } from "./errors";
import { exists, readEnvEntries } from "./project";
import { cli } from "./runner";

export interface LoadedConfig {
	path: string;
	instance: {
		$schema: unknown;
		options: {
			basePath?: string;
			baseURL?: string;
			billingTimeZone?: string;
			database?: unknown;
			plugins?: { id: string }[];
			daraja?: { transactionType?: string; tillNumber?: string };
		};
	};
	basePath: string;
	baseURL: string | undefined;
	envOrigins: Record<string, string>;
}

export const CANDIDATES = BILLING_FILE_CANDIDATES;
const DEFAULT_BASE_PATH = "/api/billing";

const findConfig = async (
	cwd: string,
	config: string | undefined,
): Promise<string> => {
	if (config !== undefined) {
		const path = resolve(cwd, config);
		if (await exists(path, "file")) return path;
		throw new CliError({
			reason: "config_not_found",
			message: `Couldn't find the billing file ${path}.`,
			fix: { text: "Create a billing file with:", command: cli("init") },
			data: { path },
		});
	}
	for (const candidate of CANDIDATES) {
		const path = join(cwd, candidate);
		if (await exists(path, "file")) return path;
	}
	throw new CliError({
		reason: "config_not_found",
		message: `Couldn't find a billing file in ${cwd}.`,
		rows: [["Looked for", CANDIDATES.join(", ")]],
		fix: {
			text: "Create a billing file, or pass its path with --config. To create one, run:",
			command: cli("init"),
		},
		data: { cwd, candidates: [...CANDIDATES] },
	});
};

const isInstance = (value: unknown): value is LoadedConfig["instance"] =>
	typeof value === "object" &&
	value !== null &&
	"$schema" in value &&
	"options" in value;

export const discoverConfig = async (opts: {
	cwd: string;
	config?: string;
}): Promise<LoadedConfig> => {
	const cwd = resolve(opts.cwd);
	const path = await findConfig(cwd, opts.config);
	const shown = relative(cwd, path) || path;

	const envOrigins: Record<string, string> = {};
	for (const [key, entry] of Object.entries(await readEnvEntries(cwd))) {
		if (process.env[key] !== undefined) continue;
		process.env[key] = entry.value;
		envOrigins[key] = entry.file;
	}

	const tsconfig = join(cwd, "tsconfig.json");
	const load = async (file: string): Promise<Record<string, unknown>> => {
		if (process.versions.bun !== undefined) {
			return import(`${pathToFileURL(file).href}?senly=${performance.now()}`);
		}
		const jiti = createJiti(import.meta.url, {
			interopDefault: true,
			moduleCache: false,
			tsconfigPaths: (await exists(tsconfig, "file")) ? tsconfig : false,
		});
		return jiti.import<Record<string, unknown>>(file);
	};

	const introspect = process.env.SENLY_INTROSPECT;
	process.env.SENLY_INTROSPECT = "1";
	let mod: Record<string, unknown>;
	try {
		mod = await load(path);
	} catch (error) {
		throw new CliError({
			reason: "invalid_config",
			message: `Couldn't load ${shown}.`,
			why: error instanceof Error ? error.message : String(error),
			data: { path: shown },
		});
	} finally {
		if (introspect === undefined) delete process.env.SENLY_INTROSPECT;
		else process.env.SENLY_INTROSPECT = introspect;
	}

	const instance = [mod.billing, mod.default, ...Object.values(mod)].find(
		isInstance,
	);
	if (instance === undefined) {
		throw new CliError({
			reason: "invalid_config",
			message: `${shown} doesn't export a Senly instance.`,
			rows: [
				[
					"Expected",
					"an export named billing or default, created with createSenly",
				],
			],
			data: { path: shown },
		});
	}

	return {
		path,
		instance,
		basePath: instance.options.basePath || DEFAULT_BASE_PATH,
		baseURL: instance.options.baseURL || undefined,
		envOrigins,
	};
};
