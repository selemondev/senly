import type { DrizzleProvider } from "./compiler";

export type DetectedProvider = "pg" | "mysql" | null;

interface DriverProbe {
	readonly constructor?: { readonly name?: string };
	readonly totalCount?: number;
	readonly idleCount?: number;
	readonly waitingCount?: number;
	readonly query?: (...args: never[]) => void;
	readonly execute?: (...args: never[]) => void;
	readonly pool?: { readonly execute?: (...args: never[]) => void } | null;
}

/** STRUCTURAL: the client is any driver object the app built, so it is sniffed before a driver type is known. */
export const detectProvider = (client: unknown): DetectedProvider => {
	if (!(client instanceof Object)) return null;

	// SAFETY: client is verified to be a non-null Object above; DriverProbe reads only optional duck-typed driver fields.
	const obj = client as DriverProbe;
	const ctorName = obj.constructor?.name;

	if ("totalCount" in obj || ctorName === "Pool" || ctorName === "BoundPool") {
		if ("totalCount" in obj || "idleCount" in obj || "waitingCount" in obj)
			return "pg";
		if (ctorName === "Client" && obj.query instanceof Function) return "pg";
	}

	if (
		ctorName === "Client" &&
		obj.query instanceof Function &&
		!("execute" in obj)
	)
		return "pg";

	if (ctorName === "PoolNamespace" || ctorName === "PoolConnection")
		return "mysql";
	if (
		"pool" in obj &&
		obj.pool instanceof Object &&
		obj.pool.execute instanceof Function
	)
		return "mysql";

	const hasQuery = obj.query instanceof Function;
	const hasExecute = obj.execute instanceof Function;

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
