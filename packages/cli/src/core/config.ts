import { createRequire } from "node:module";
import { dirname, join, relative, resolve, sep } from "node:path";

import type { inspectProviders, SenlyOptions } from "@senly/core";
import type {
	CloudflarePluginOptions,
	RelayCallback,
} from "@senly/core/plugins";
import {
	BILLING_FILE_CANDIDATES,
	type BillingModuleExports,
	resolveBillingConfig,
} from "@senly/shared";
import { createJiti } from "jiti";

import { resolveEncryptedEnv } from "./encrypted-env";
import { CliError } from "./errors";
import { exists, isEncrypted, readEnvEntries } from "./project";
import { cli } from "./runner";

export interface LoadedConfig {
	path: string;
	instance: {
		$schema: unknown;
		options: Pick<
			SenlyOptions,
			"baseURL" | "basePath" | "providers" | "mode" | "testClocks"
		> & {
			appName?: string;
			billingTimeZone?: string;
			database?: unknown;
			plugins?: readonly {
				id: string;
				cloudflare?: CloudflarePluginOptions;
				prepareCallbacks?: (
					options: LoadedConfig["instance"]["options"],
				) => Promise<readonly RelayCallback[]>;
				deployCallbacks?: (
					options: LoadedConfig["instance"]["options"],
				) => Promise<{ url: string; workerName: string; uploaded: boolean }>;
			}[];
			tax?: { vatBasis?: "cash" | "accrual" };
		};
	};
	basePath: string;
	baseURL: string | undefined;
	envOrigins: Record<string, string>;
}

type Inspection = NonNullable<Parameters<typeof inspectProviders>[0]>;
type ProviderSettings = {
	[K in Exclude<keyof Inspection, "storedMode">]: Inspection[K];
};

export const providerSettings = (
	config: LoadedConfig | null,
): ProviderSettings => {
	const { providers, mode, plugins, testClocks } =
		config?.instance.options ?? {};
	return {
		baseURL: config?.baseURL,
		basePath: config?.basePath,
		providers,
		mode,
		testClocks,
		plugins: plugins?.map(({ id, cloudflare }) =>
			cloudflare ? { id, cloudflare } : { id },
		),
	};
};

export const instanceSecret = (
	env: Record<string, string | undefined>,
	_config?: LoadedConfig,
): string | null => {
	return env.SENLY_SECRET || null;
};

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
	value instanceof Object &&
	!(value instanceof Function) &&
	"$schema" in value &&
	"options" in value;

export const discoverConfig = async (opts: {
	cwd: string;
	config?: string;
	production?: boolean;
}): Promise<LoadedConfig> => {
	const cwd = resolve(opts.cwd);
	const path = await findConfig(cwd, opts.config);
	const shown = relative(cwd, path) || path;

	const entries = await readEnvEntries(cwd, opts.production);
	const decrypted = resolveEncryptedEnv(cwd, entries);
	const envOrigins: Record<string, string> = {};
	for (const [key, entry] of Object.entries(entries)) {
		const current = process.env[key];
		if (current !== undefined && !isEncrypted(current)) continue;
		const value = isEncrypted(entry.value) ? decrypted[key] : entry.value;
		if (value === undefined) continue;
		process.env[key] = value;
		envOrigins[key] = entry.file;
	}

	const tsconfig = join(cwd, "tsconfig.json");
	const load = async (file: string): Promise<BillingModuleExports> => {
		if (process.versions.bun !== undefined) {
			const { cache } = createRequire(import.meta.url);
			const roots = [cwd, dirname(file)].map((root) => `${root}${sep}`);
			for (const loaded of Object.keys(cache)) {
				if (
					roots.some((root) => loaded.startsWith(root)) &&
					!loaded.includes(`${sep}node_modules${sep}`)
				)
					delete cache[loaded];
			}
			return import(file);
		}
		const jiti = createJiti(import.meta.url, {
			interopDefault: true,
			moduleCache: false,
			tsconfigPaths: (await exists(tsconfig, "file")) ? tsconfig : false,
		});
		return jiti.import<BillingModuleExports>(file);
	};

	const introspect = process.env.SENLY_INTROSPECT;
	process.env.SENLY_INTROSPECT = "1";
	let instance: LoadedConfig["instance"] | undefined;
	try {
		const mod = await load(path);
		instance =
			[mod.billing, mod.default, ...Object.values(mod)].find(isInstance) ??
			(await resolveBillingConfig(mod, isInstance));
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

	if (instance === undefined) {
		throw new CliError({
			reason: "invalid_config",
			message: `${shown} doesn't export a Senly instance.`,
			rows: [
				[
					"Expected",
					"an instance created with createSenly or a default export from defineSenlyConfig",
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
