import { getEnvVar } from "@senly/std-env";
import * as z from "zod";

import type { SenlyGlobal } from "../types/context";

interface GlobalSenlyStore {
	[key: symbol]: SenlyGlobal | undefined;
}

const symbol = Symbol.for("senly:global");
let bind: SenlyGlobal | null = null;

const __context: SenlyGlobal["context"] = {};
const importMetaEnvSchema = z.object({
	env: z.object({ SENLY_VERSION: z.string().optional() }).optional(),
});
const parsedImportMeta = importMetaEnvSchema.safeParse(import.meta);
const __senlyVersion: string =
	parsedImportMeta.data?.env?.SENLY_VERSION ??
	getEnvVar("SENLY_VERSION", "0.0.0");

export const __getSenlyGlobal = (): SenlyGlobal => {
	// SAFETY: `symbol` is a process-wide Symbol.for key exclusively populated by `__getSenlyGlobal` with a `SenlyGlobal` record.
	const globalBind = globalThis as GlobalSenlyStore;

	let current = globalBind[symbol];
	if (!current) {
		current = {
			version: __senlyVersion,
			epoch: 1,
			context: __context,
		};
		globalBind[symbol] = current;
	}
	bind = current;
	if (bind.version !== __senlyVersion) {
		bind.version = __senlyVersion;
		bind.epoch++;
	}
	return current;
};

export const getSenlyVersion = (): string => __getSenlyGlobal().version;
