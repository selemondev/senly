import type { Endpoint } from "better-call";
/**
 * Drops endpoints with `metadata.scope: "http"` (webhook and provider callbacks),
 * which are served only over HTTP, not via `billing.xyz()`.
 */
export type FilteredAPI<API> = Omit<
	API,
	API extends { [key in infer K]: Endpoint }
		? K extends string
			? API[K]["options"]["metadata"] extends { scope: "http" }
				? K
				: never
			: never
		: never
>;

/** Infers the typed programmatic API surface from endpoint definitions. */
export type InferAPI<API> = FilteredAPI<API>;
