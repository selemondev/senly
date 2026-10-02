import type { AsyncLocalStorage } from "../hooks";
import type { SenlyGlobal } from "../types/context";

const symbol = Symbol.for("senly:global");
let bind: SenlyGlobal | null = null;

const __context: Record<string, AsyncLocalStorage<unknown>> = {};
// `import.meta.env` is undefined under node (tsx, integration tests), so fall back to `process.env`.
const importMetaEnv = (
	import.meta as unknown as { env?: Record<string, string | undefined> }
).env;
const __senlyVersion: string =
	importMetaEnv?.SENLY_VERSION ?? process.env.SENLY_VERSION ?? "0.0.0";

/**
 * Lives on globalThis because bundlers can load several copies of Senly into one process.
 * @internal
 */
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
