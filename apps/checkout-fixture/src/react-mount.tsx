import type {
	CheckoutClient,
	StablecoinFamilyClient,
} from "@senly/billing-core";
import { Checkout } from "@senly/react";
import { createRoot } from "react-dom/client";

export function mountReactCheckout(
	target: HTMLElement,
	client: CheckoutClient,
	wallets: readonly StablecoinFamilyClient[],
): () => void {
	const root = createRoot(target);
	root.render(
		<Checkout
			client={client}
			merchant={{ name: "Acme" }}
			product={{ name: "Pro Plan" }}
			price={1500}
			total={1500}
			format={{ style: "currency", currency: "KES", maximumFractionDigits: 0 }}
			locales="en-KE"
			wallets={wallets}
		/>,
	);
	return () => root.unmount();
}
