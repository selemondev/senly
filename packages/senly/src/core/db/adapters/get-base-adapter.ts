import type { DBAdapter } from "@/core/types/db/adapter";
import type { SenlyOptions } from "@/core/types/init";

export const getBaseAdapter = async (
	options: SenlyOptions,
	handleDirectDatabase: (
		options: SenlyOptions,
	) => Promise<DBAdapter<SenlyOptions>>,
): Promise<DBAdapter<SenlyOptions>> => {
	let adapter: DBAdapter<SenlyOptions>;

	if (typeof options.database === "function") {
		adapter = options.database(options);
	} else {
		adapter = await handleDirectDatabase(options);
	}

	// Fail closed: transaction() is a required part of the adapter contract. A
	// non-atomic passthrough would let a settlement's status change, ledger post, and
	// event row commit independently — silently breaking the atomicity the money paths
	// depend on. A misconfigured adapter must stop the process at boot, not degrade.
	if (!adapter.transaction) {
		throw new Error(
			`Database adapter "${adapter.id}" does not implement transaction(). Senly requires atomic transactions for money-safe writes (settlement, ledger posting, idempotency); running without them would corrupt state under partial failure. Provide a transaction() implementation.`,
		);
	}

	return adapter;
};
