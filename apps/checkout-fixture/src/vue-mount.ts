import type {
	CheckoutClient,
	CustomerPortalClient,
	StablecoinFamilyClient,
} from "@senly/billing-core";
import { Checkout, CustomerPortal } from "@senly/vue";
import { createApp, h } from "vue";

export function mountVueCheckout(
	target: HTMLElement,
	client: CheckoutClient,
	wallets: readonly StablecoinFamilyClient[],
): () => void {
	const app = createApp({
		render() {
			return h(Checkout, {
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
			});
		},
	});
	app.mount(target);
	return () => app.unmount();
}

export function mountVuePortal(
	target: HTMLElement,
	client: CustomerPortalClient,
): () => void {
	const app = createApp({
		render() {
			return h(CustomerPortal, { client, locales: "en-KE" });
		},
	});
	app.mount(target);
	return () => app.unmount();
}
