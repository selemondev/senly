import { createDomainClient } from "../../lib/domain-client";
import type { DomainClient } from "../../lib/domain-client";
import { useSession } from "../../shell/session";

export const useDomainClient = (): DomainClient => {
	const { session } = useSession();
	if (session === null) {
		throw new Error("studio: the domain pages require a paired session");
	}
	return createDomainClient(session.client, session.pairing);
};
