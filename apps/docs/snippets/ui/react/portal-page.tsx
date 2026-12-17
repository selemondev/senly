import {
	CustomerPortal,
	type CustomerPortalClient,
	createCustomerPortalClient,
} from "@senlys/react";
import { useEffect, useState } from "react";

export function PortalPage({ token }: { token: string }) {
	const [client, setClient] = useState<CustomerPortalClient | null>(null);

	useEffect(() => {
		const next = createCustomerPortalClient({ apiURL: "/api/billing", token });
		setClient(next);
		return () => next.destroy();
	}, [token]);

	if (!client) return null;

	return <CustomerPortal client={client} />;
}
