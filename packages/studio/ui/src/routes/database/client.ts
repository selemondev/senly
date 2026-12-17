import { createDatabaseClient } from "../../lib/database-client";
import type { DatabaseClient } from "../../lib/database-client";
import { useSession } from "../../shell/session";

export const useDatabaseClient = (): DatabaseClient => {
	const { session } = useSession();
	if (session === null) {
		throw new Error("studio: the database pages require a paired session");
	}
	return createDatabaseClient(session.client, session.pairing);
};
