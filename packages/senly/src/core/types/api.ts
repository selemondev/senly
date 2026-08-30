import type { Endpoint } from "better-call";
/**
 * Filters out endpoints that are HTTP-only (webhooks callbacks,
 * provider callbacks) from the programmatic API.
 *
 * Endpoints with `metadata.scope: "http"` are only accessible
 * via the HTTP handler, not via `billing.xyz()`.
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

/**
 * Infers the full typed API surface from endpoint definitions.
 *
 * ```ts
 * const billing = createSenly({ ... });
 *
 * // These are typed:
 * await billing.customers.create({ body: { name: "Acme" } });
 * await billing.invoices.finalize({ params: { invoice_id: "inv_..." } });
 * ```
 */
export type InferAPI<API> = FilteredAPI<API>;
