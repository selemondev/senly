import { createDatabaseClient } from "../../lib/database-client";
import type { DatabaseClient } from "../../lib/database-client";
import { useSession } from "../../shell/session";

/**
 * The lane client is built per render rather than memoised: it is a closure
 * over the pairing, and every cache key it feeds is derived from `client.id`
 * (a string), so its identity is never load-bearing.
 */
export const useDatabaseClient = (): DatabaseClient => {
	const { session } = useSession();
	if (session === null) {
		throw new Error("studio: the database lane requires a paired session");
	}
	return createDatabaseClient(session.client, session.pairing);
};
