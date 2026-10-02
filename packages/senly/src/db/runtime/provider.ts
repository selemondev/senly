import type { DrizzleProvider } from "./compiler";

export type DetectedProvider = "pg" | "mysql" | null;

/** STRUCTURAL: the client is any driver object the app built, so it is sniffed before a driver type is known. */
export const detectProvider = (client: unknown): DetectedProvider => {
	if (typeof client !== "object" || client === null) return null;

	const obj = client as Record<string, unknown>;
	const ctorName = obj.constructor?.name;

	if ("totalCount" in obj || ctorName === "Pool" || ctorName === "BoundPool") {
		if ("totalCount" in obj || "idleCount" in obj || "waitingCount" in obj)
			return "pg";
		if (ctorName === "Client" && typeof obj.query === "function") return "pg";
	}

	if (
		ctorName === "Client" &&
		typeof obj.query === "function" &&
		!("execute" in obj)
	)
		return "pg";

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

/** STRUCTURAL: the client only goes to `detectProvider`, which accepts any driver object. */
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
