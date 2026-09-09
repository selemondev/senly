import { existsSync, readFileSync } from "node:fs";
import { dirname, join, parse } from "node:path";
import { pathToFileURL } from "node:url";

import type { SenlyOptions } from "@senly/core";

const CONFIG_BASENAMES = [
	"senly.config.ts",
	"senly.config.js",
	"senly.config.json",
] as const;

export class StudioConfigError extends Error {
	readonly searched: string[];
	constructor(message: string, searched: string[] = []) {
		super(message);
		this.searched = searched;
	}
}

export type StudioConfigKind = "ts" | "js" | "json";

export const discoverConfigFile = async (
	startDir: string,
	explicitPath?: string,
): Promise<{ path: string; kind: StudioConfigKind }> => {
	if (explicitPath !== undefined) {
		if (!existsSync(explicitPath)) {
			throw new StudioConfigError(`Config file not found: ${explicitPath}`);
		}
		return { path: explicitPath, kind: kindOf(explicitPath) };
	}

	const searched: string[] = [];
	let dir = startDir;
	// Walk to the filesystem root; configs are project-level files.
	for (;;) {
		for (const basename of CONFIG_BASENAMES) {
			const candidate = join(dir, basename);
			searched.push(candidate);
			if (existsSync(candidate)) {
				return { path: candidate, kind: kindOf(basename) };
			}
		}
		const parent = dirname(dir);
		if (parent === dir) break;
		dir = parent;
	}
	throw new StudioConfigError(
		`No senly.config.{ts,js,json} found. Searched:\n${searched.map((p) => `  ${p}`).join("\n")}`,
		searched,
	);
};

export const loadConfigFile = async (
	path: string,
	kind: StudioConfigKind,
): Promise<Partial<SenlyOptions>> => {
	// SAFETY: A JSON config file is authored by the user as a SenlyOptions
	// subset; the required-key validation below enforces the contract at
	// runtime.
	const config =
		kind === "json"
			? (JSON.parse(readFileSync(path, "utf8")) as Partial<SenlyOptions>)
			: await importFileConfig(path);

	const missing = (["database", "redis"] as const).filter(
		(key) => config[key] === undefined,
	);
	if (missing.length > 0) {
		throw new StudioConfigError(
			`Config ${path} is missing required keys: ${missing.join(", ")}.`,
		);
	}
	return config;
};

const importFileConfig = async (
	path: string,
): Promise<Partial<SenlyOptions>> => {
	// The specifier is a runtime-discovered config file path; a static import
	// cannot express it. Config files may use `export default` or bare
	// named-less exports.
	const module = await import(pathToFileURL(path).href);
	const resolved = module.default ?? module;
	if (typeof resolved !== "object" || resolved === null) {
		throw new StudioConfigError(
			`Config ${path} must export an options object.`,
		);
	}
	// SAFETY: The guard above established a non-null object export.
	return resolved as Partial<SenlyOptions>;
};

const kindOf = (path: string): StudioConfigKind => {
	const ext = parse(path).ext.slice(1);
	if (ext === "ts" || ext === "js" || ext === "json") return ext;
	throw new StudioConfigError(`Unsupported config extension: ${path}`);
};
