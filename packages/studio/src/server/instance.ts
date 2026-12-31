import { existsSync } from "node:fs";
import { join, resolve } from "node:path";

import {
	BILLING_FILE_CANDIDATES,
	type BillingModuleExports,
	resolveBillingConfig,
} from "@senly/shared";
import { createJiti } from "jiti";

import type { ReferenceRequestHandler } from "../lanes/reference";
import { StudioInstanceError } from "./instance-error";
import { studioCommand } from "./runner";

export type ResolvedInstance = {
	instance: {
		options: { appName?: string; version?: string; database?: unknown };
		handler?: ReferenceRequestHandler | undefined;
	};
	path: string;
};

export const resolveInstance = async (input: {
	cwd: string;
	instancePath?: string;
	env: NodeJS.ProcessEnv;
}): Promise<ResolvedInstance> => {
	const tried = (
		input.instancePath === undefined
			? BILLING_FILE_CANDIDATES
			: [input.instancePath]
	).map((candidate) => resolve(input.cwd, candidate));
	const path = tried.find((candidate) => existsSync(candidate));
	if (path === undefined) {
		throw new StudioInstanceError(
			input.instancePath === undefined
				? `Instance module not found. No instance path given; tried ${tried.join(", ")}. Pass the billing file, e.g. \`${studioCommand(input.env)} ./src/billing.ts\`.`
				: `Instance module not found: ${tried[0]}. Pass the billing file, e.g. \`${studioCommand(input.env)} ./src/billing.ts\`.`,
		);
	}

	input.env.SENLY_STUDIO = "1";

	const tsconfig = join(input.cwd, "tsconfig.json");
	const jiti = createJiti(import.meta.url, {
		interopDefault: false,
		moduleCache: false,
		tsconfigPaths: existsSync(tsconfig) ? tsconfig : false,
	});
	const module = await jiti.import<BillingModuleExports>(path);
	const instance =
		[module.billing, module.default, ...Object.values(module)].find(
			isSenlyInstance,
		) ?? (await resolveBillingConfig(module, isSenlyInstance));
	if (instance) return { instance, path };
	throw new StudioInstanceError(
		`"${path}" must export a Senly instance or a default configuration from defineSenlyConfig. Studio recognizes an instance when it has both \`handler\` and \`options.database\`.`,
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
