<script lang="ts">
	import type {
		CustomerPortalLabels,
		CustomerPortalStablecoinLines,
	} from "@senly/billing-core";

	let {
		lines,
		labels,
	}: {
		lines: CustomerPortalStablecoinLines;
		labels: CustomerPortalLabels;
	} = $props();
</script>

<section class="senly-customer-portal__section" aria-label={labels.stablecoins}>
	<h4 class="senly-customer-portal__group-title">
		{labels.stablecoins}
		<span class="senly-customer-portal__muted">USD</span>
	</h4>
	<ul class="senly-customer-portal__methods">
		<li class="senly-customer-portal__method">
			<span class="senly-customer-portal__method-text">
				<span class="senly-customer-portal__method-label">{lines.assets}</span>
				{#if lines.wallet}
					<span class="senly-customer-portal__muted">{lines.wallet}</span>
				{/if}
			</span>
		</li>
	</ul>
</section>
