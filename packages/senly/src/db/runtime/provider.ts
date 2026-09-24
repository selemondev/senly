import type { DrizzleProvider } from "./compiler";

export type DetectedProvider = "pg" | "mysql" | null;

/**
 * Best-effort detection of the database provider from a driver client, or null.
 *
 * STRUCTURAL: the client is whatever driver object the application already
 * constructed, so detection has to sniff it before any driver type is known.
 */
export const detectProvider = (client: unknown): DetectedProvider => {
	if (typeof client !== "object" || client === null) return null;

	const obj = client as Record<string, unknown>;
	const ctorName = obj.constructor?.name;

	// pg Pool has `totalCount`, `idleCount`, `waitingCount` properties
	if ("totalCount" in obj || ctorName === "Pool" || ctorName === "BoundPool") {
		// Distinguish pg Pool from mysql2 Pool by checking for pg-specific properties
		if ("totalCount" in obj || "idleCount" in obj || "waitingCount" in obj)
			return "pg";
		// pg Client has `connection` and `query` as function
		if (ctorName === "Client" && typeof obj.query === "function") return "pg";
	}

	if (
		ctorName === "Client" &&
		typeof obj.query === "function" &&
		!("execute" in obj)
	)
		return "pg";

	// mysql2 pool has `pool` property or its constructor is PoolNamespace
	if (ctorName === "PoolNamespace" || ctorName === "PoolConnection")
		return "mysql";
	if (
		"pool" in obj &&
		typeof (obj.pool as Record<string, unknown>)?.execute === "function"
	)
		return "mysql";

	const hasQuery = typeof obj.query === "function";
	const hasExecute = typeof obj.execute === "function";

	if (hasQuery && !hasExecute) return "pg";
	if (hasExecute && !hasQuery) return "mysql";

	return null;
};

/**
 * STRUCTURAL: the client is only forwarded to `detectProvider`, which sniffs an
 * arbitrary driver object, so no driver type can be required here either.
 */
export const resolveProvider = (
	client: unknown,
	explicit?: DrizzleProvider,
): DrizzleProvider => {
	if (explicit) return explicit;

	const detected = detectProvider(client);
	if (detected) return detected;

	throw new Error(
		"PROVIDER_DETECTION_FAILED: Could not auto-detect database provider from the client object. " +
			'Please pass provider: "pg" or provider: "mysql" explicitly in the adapter options.',
	);
};
