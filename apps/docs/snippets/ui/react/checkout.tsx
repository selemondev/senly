import {
	Checkout,
	type CheckoutClient,
	createCheckoutClient,
} from "@senly/react";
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
			product={{ name: "Acme Pro" }}
			mode="subscription"
			price={2500}
			priceNote="per month"
			total={2500}
			format={{ style: "currency", currency: "KES", maximumFractionDigits: 0 }}
			locales="en-KE"
			onContinue={() => window.location.assign("/dashboard")}
		/>
	);
}
