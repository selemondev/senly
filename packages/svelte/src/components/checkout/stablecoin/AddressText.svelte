<script lang="ts">
	import { splitAddress } from "@senly/billing-core";

	let { address, short = false }: { address: string; short?: boolean } = $props();
	const parts = $derived(splitAddress(address));
</script>

<span
	class="senly-checkout__address"
	data-short={short ? "" : undefined}
	title={short ? address : undefined}
	translate="no"
	><span class="senly-checkout__address-edge">{parts.start}</span><span
		class="senly-checkout__address-middle">{short && parts.middle ? "…" : parts.middle}</span
	><span class="senly-checkout__address-edge">{parts.end}</span></span
>
