import { useConnection } from "../shell/connection";
import { billingCurrencies } from "./billing-currencies";
import type { DomainClient } from "./domain-client";
import { useProviderReport } from "./queries";

export const useBillingCurrencies = (client: DomainClient) => {
	const { handshake } = useConnection();
	const { data } = useProviderReport(client);
	return billingCurrencies(handshake.apiVersion, data?.currencies ?? []);
};
