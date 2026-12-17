<script setup lang="ts">
import type {
	CustomerPortalLabels,
	CustomerPortalStablecoinLines,
} from "@senly/billing-core";

defineProps<{
	lines: CustomerPortalStablecoinLines;
	labels: CustomerPortalLabels;
}>();
</script>

<template>
	<section
		class="senly-customer-portal__section"
		:aria-label="labels.stablecoins"
	>
		<h4 class="senly-customer-portal__group-title">
			{{ labels.stablecoins }}
			<span class="senly-customer-portal__muted">USD</span>
		</h4>
		<ul class="senly-customer-portal__methods">
			<li class="senly-customer-portal__method">
				<span class="senly-customer-portal__method-text">
					<span class="senly-customer-portal__method-label">{{
						lines.assets
					}}</span>
					<span v-if="lines.wallet" class="senly-customer-portal__muted">{{
						lines.wallet
					}}</span>
				</span>
			</li>
		</ul>
	</section>
</template>
