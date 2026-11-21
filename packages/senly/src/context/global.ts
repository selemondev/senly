import { getEnvVar } from "@senly/std-env";

import type { SenlyGlobal } from "../types/context";

const symbol = Symbol.for("senly:global");
let bind: SenlyGlobal | null = null;

const __context: SenlyGlobal["context"] = {};
const importMetaEnv = (
	import.meta as unknown as { env?: Record<string, string | undefined> }
).env;
const __senlyVersion: string =
	importMetaEnv?.SENLY_VERSION ?? getEnvVar("SENLY_VERSION", "0.0.0");

export const __getSenlyGlobal = (): SenlyGlobal => {
	const globalBind = globalThis as Record<symbol, unknown>;

	if (!globalBind[symbol]) {
		globalBind[symbol] = {
			version: __senlyVersion,
			epoch: 1,
			context: __context,
		};
		bind = globalBind[symbol] as SenlyGlobal;
	}
	bind = globalBind[symbol] as SenlyGlobal;
	if (bind.version !== __senlyVersion) {
		bind.version = __senlyVersion;
		bind.epoch++;
	}
	return globalBind[symbol] as SenlyGlobal;
};

export const getSenlyVersion = (): string => __getSenlyGlobal().version;
