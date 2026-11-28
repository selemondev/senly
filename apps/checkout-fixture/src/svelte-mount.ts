import type {
	CheckoutClient,
	StablecoinFamilyClient,
} from "@senly/billing-core";
import { Checkout } from "@senly/svelte";
import { mount, unmount } from "svelte";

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
		},
	});
	return () => {
		void unmount(instance);
	};
}
