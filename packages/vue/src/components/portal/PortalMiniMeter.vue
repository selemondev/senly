<script setup lang="ts">
import { formatNumber, meterView, type UsageMeter } from "@senly/billing-core";
import { computed } from "vue";

const props = defineProps<{ meter: UsageMeter }>();

const view = computed(() => meterView(props.meter, formatNumber));
</script>

<template>
	<li class="senly-customer-portal__mini" :data-tone="view.tone">
		<span class="senly-customer-portal__mini-head">
			<span class="senly-customer-portal__mini-name">{{ meter.name }}</span>
			<span class="senly-customer-portal__muted">{{
				view.used +
				(view.limit === undefined ? ` ${meter.unit}` : ` / ${view.limit}`)
			}}</span>
		</span>
		<span class="senly-customer-portal__mini-track" aria-hidden="true">
			<span
				class="senly-customer-portal__mini-fill"
				:style="{ transform: `scaleX(${Math.min(view.ratio ?? 0, 1)})` }"
			/>
		</span>
	</li>
</template>
