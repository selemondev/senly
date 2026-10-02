import type { Endpoint } from "better-call";
/** Drops HTTP-only endpoints (`metadata.scope: "http"`, e.g. webhooks) from the programmatic API. */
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
