import { Section } from "@/components/landing/kit";

import { BillingShowcase } from "./showcase";

export function Billing() {
	return (
		<Section
			id="billing"
			label="Billing"
			title="Charge any way you like."
			lede="One-time payments, subscriptions, usage and seats from one API. Access unlocks the moment a payment clears."
			action={{ label: "Read the quickstart", href: "/docs" }}
		>
			<BillingShowcase />
		</Section>
	);
}
