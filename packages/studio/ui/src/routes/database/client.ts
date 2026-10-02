import { createDatabaseClient } from "../../lib/database-client";
import type { DatabaseClient } from "../../lib/database-client";
import { useSession } from "../../shell/session";

/** Built per render: every cache key uses `client.id`, so the client's identity never matters. */
export const useDatabaseClient = (): DatabaseClient => {
	const { session } = useSession();
	if (session === null) {
		throw new Error("studio: the database lane requires a paired session");
	}
	return createDatabaseClient(session.client, session.pairing);
};
