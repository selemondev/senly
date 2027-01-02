import type {
	CheckoutClient,
	CustomerPortalClient,
	StablecoinFamilyClient,
} from "@senly/billing-core";
import { Checkout, CustomerPortal } from "@senly/svelte";
import { mount, unmount } from "svelte";

import { balanceProps } from "./wallets";

export function mountSvelteCheckout(
	target: HTMLElement,
	client: CheckoutClient,
	wallets: readonly StablecoinFamilyClient[],
): () => void {
	const instance = mount(Checkout, {
		target,
		props: {
			client,
			merchant: { name: "Acme" },
			product: { name: "Pro Plan" },
			price: 1500,
			total: 1500,
			format: {
				style: "currency",
				currency: "KES",
				maximumFractionDigits: 0,
			},
			locales: "en-KE",
			wallets,
			...balanceProps,
		},
	});
	return () => {
		void unmount(instance);
	};
}

export function mountSveltePortal(
	target: HTMLElement,
	client: CustomerPortalClient,
	wallets: readonly StablecoinFamilyClient[],
): () => void {
	const instance = mount(CustomerPortal, {
		target,
		props: { client, locales: "en-KE", wallets, ...balanceProps },
	});
	return () => {
		void unmount(instance);
	};
}
