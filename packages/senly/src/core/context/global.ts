/**
 * Refactor notes:
 * - Reduced repeated global symbol lookups to one local binding.
 * - Collapsed the version getter to a single expression.
 * - Kept global-context behavior unchanged.
 */
import type { AsyncLocalStorage } from "../hooks";
import type { SenlyGlobal } from "../types/context";

const symbol = Symbol.for("senly:global");
let bind: SenlyGlobal | null = null;

const __context: Record<string, AsyncLocalStorage<unknown>> = {};
// `import.meta.env` is the bun/bundler path; fall back to `process.env` under
// node (tsx, integration tests) where `import.meta.env` is undefined, so the
// kernel can be imported and exercised outside the bun runtime.
const importMetaEnv = (
	import.meta as unknown as { env?: Record<string, string | undefined> }
).env;
const __senlyVersion: string =
	importMetaEnv?.SENLY_VERSION ?? process.env.SENLY_VERSION ?? "0.0.0";

/**
 * We store context instance in the globalThis.
 *
 * The reason we do this is that some bundlers, web framework, or package managers might
 * create multiple copies of Senly in the same process intentionally or unintentionally.
 *
 * For example, yarn v1, Next.js, SSR, Vite...
 *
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
		// Different versions of Senly are loaded in the same process.
		bind.epoch++;
	}
	return globalBind[symbol] as SenlyGlobal;
};

export const getSenlyVersion = (): string => __getSenlyGlobal().version;
