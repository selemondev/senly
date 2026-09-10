import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const DEFAULT_INSTANCE_PATH = "./src/senly.ts";

export class StudioInstanceError extends Error {}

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
			`Instance module not found: ${path}${defaultNote}. Pass your senly module, e.g. \`senly-studio ./src/app.ts\`.`,
		);
	}

	// The user's module boots createSenly at import; the studio flag makes that
	// boot worker/scheduler-free, so it must be set before importing.
	input.env.SENLY_STUDIO = "1";

	// The specifier is a runtime-selected app module path; a static import
	// cannot express it.
	const module = await import(pathToFileURL(path).href);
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
	// Discriminate at the value level: `in` throws on primitives, so
	// objectness comes from instanceof, the handler from its constructor, and
	// the database binding from a key-existence probe.
	value instanceof Object &&
	"options" in value &&
	"handler" in value &&
	value.options instanceof Object &&
	"database" in value.options &&
	value.handler instanceof Function;
