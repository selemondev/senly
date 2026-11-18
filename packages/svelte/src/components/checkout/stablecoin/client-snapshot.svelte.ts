import type {
	CheckoutClient,
	CheckoutClientSnapshot,
} from "@senly/billing-core";

export function useClientSnapshot(getClient: () => CheckoutClient | undefined) {
	let snapshot = $state.raw<CheckoutClientSnapshot | null>(
		getClient()?.getSnapshot() ?? null,
	);
	$effect.pre(() => {
		const client = getClient();
		if (!client) {
			snapshot = null;
			return;
		}
		snapshot = client.getSnapshot();
		return client.subscribe(() => {
			snapshot = client.getSnapshot();
		});
	});
	return {
		get current() {
			return snapshot;
		},
	};
}
