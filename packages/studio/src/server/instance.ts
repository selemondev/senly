import { existsSync } from "node:fs";
import { join, resolve } from "node:path";

import { createJiti } from "jiti";

import { StudioInstanceError } from "./instance-error";
import { studioCommand } from "./runner";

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
			`Instance module not found: ${path}${defaultNote}. Pass the senly module, e.g. \`${studioCommand(input.env)} ./src/app.ts\`.`,
		);
	}

	input.env.SENLY_STUDIO = "1";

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
	value instanceof Object &&
	"options" in value &&
	"handler" in value &&
	value.options instanceof Object &&
	"database" in value.options &&
	value.handler instanceof Function;
