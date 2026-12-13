import {
	Checkout,
	type CheckoutClient,
	createCheckoutClient,
} from "@senlys/react";
import { useEffect, useState } from "react";

export function CheckoutPage({ token }: { token: string }) {
	const [client, setClient] = useState<CheckoutClient | null>(null);

	useEffect(() => {
		const next = createCheckoutClient({ apiURL: "/api/billing", token });
		setClient(next);
		return () => next.destroy();
	}, [token]);

	if (!client) return null;

	return (
		<Checkout
			client={client}
			merchant={{ name: "Acme" }}
			onContinue={() => window.location.assign("/dashboard")}
		/>
	);
}
