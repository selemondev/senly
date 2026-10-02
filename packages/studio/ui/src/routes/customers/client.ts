import { createDomainClient } from "../../lib/domain-client";
import type { DomainClient } from "../../lib/domain-client";
import { useSession } from "../../shell/session";

/** Built per render, not memoised: cache keys come from `client.id`, so its identity never matters. */
export const useDomainClient = (): DomainClient => {
	const { session } = useSession();
	if (session === null) {
		throw new Error("studio: the domain lane requires a paired session");
	}
	return createDomainClient(session.client, session.pairing);
};
