import { existsSync } from "node:fs";
import { join, resolve } from "node:path";

import { createJiti } from "jiti";

import { StudioInstanceError } from "./instance-error";

export const DEFAULT_INSTANCE_PATH = "./src/senly.ts";

export type ResolvedInstance = {
	instance: {
		options: { appName?: string; version?: string; database?: unknown };
		handler?: unknown;
	};
	path: string;
};

export const resolveInstance = async (input: {
	cwd: string;
	instancePath?: string;
	env: NodeJS.ProcessEnv;
}): Promise<ResolvedInstance> => {
	const path = resolve(input.cwd, input.instancePath ?? DEFAULT_INSTANCE_PATH);
	if (!existsSync(path)) {
		const defaultNote =
			input.instancePath === undefined
				? ` (no instance path given; tried the default ${DEFAULT_INSTANCE_PATH})`
				: "";
		throw new StudioInstanceError(
			`Instance module not found: ${path}${defaultNote}. Pass your senly module, e.g. \`bunx @senly/studio ./src/app.ts\`.`,
		);
	}

	// The studio flag makes createSenly boot without workers or schedulers, so set it before importing.
	input.env.SENLY_STUDIO = "1";

	// jiti transpiles TypeScript under Node as well as Bun, so every package manager's runner can start Studio.
	// interopDefault stays off so the namespace keeps `default` beside the named exports scanned below.
	const tsconfig = join(input.cwd, "tsconfig.json");
	const jiti = createJiti(import.meta.url, {
		interopDefault: false,
		moduleCache: false,
		tsconfigPaths: existsSync(tsconfig) ? tsconfig : false,
	});
	const module = await jiti.import<object>(path);
	for (const value of Object.values(module)) {
		if (isSenlyInstance(value)) {
			return { instance: value, path };
		}
	}
	throw new StudioInstanceError(
		`"${path}" does not export a senly instance (an object created by createSenly — it has both \`handler\` and \`options.database\`).`,
	);
};

const isSenlyInstance = (
	value: unknown,
): value is ResolvedInstance["instance"] =>
	// `in` throws on primitives, so check objectness first.
	value instanceof Object &&
	"options" in value &&
	"handler" in value &&
	value.options instanceof Object &&
	"database" in value.options &&
	value.handler instanceof Function;
