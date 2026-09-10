import { createDomainClient } from "../../lib/domain-client";
import type { DomainClient } from "../../lib/domain-client";
import { useSession } from "../../shell/session";

/**
 * The lane client is built per render rather than memoised: it is a closure
 * over the pairing, and every cache key it feeds is derived from `client.id`
 * (a string), so its identity is never load-bearing.
 */
export const useDomainClient = (): DomainClient => {
	const { session } = useSession();
	if (session === null) {
		throw new Error("studio: the domain lane requires a paired session");
	}
	return createDomainClient(session.client, session.pairing);
};
