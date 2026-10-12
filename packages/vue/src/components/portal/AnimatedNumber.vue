<script lang="ts">
import NumberFlowLite, {
	BROWSER,
	define,
	formatToData,
	renderInnerHTML,
} from "@senly/billing-core/number-flow";

class NumberFlowElement extends NumberFlowLite {}

define("number-flow-vue", NumberFlowElement);

const formatters: Record<string, Intl.NumberFormat> = {};
</script>

<script setup lang="ts">
import type { AnimatedNumberFormat } from "@senly/billing-core";
import { computed } from "vue";

export type AnimatedNumberProps = {
	value: number;
	locales?: string;
	format?: AnimatedNumberFormat;
	prefix?: string;
	suffix?: string;
};

const props = defineProps<AnimatedNumberProps>();

const data = computed(() => {
	const key = `${props.locales ?? ""}:${props.format ? JSON.stringify(props.format) : ""}`;
	const formatter = (formatters[key] ??= new Intl.NumberFormat(
		props.locales,
		props.format,
	));
	return formatToData(props.value, formatter, props.prefix, props.suffix);
});

const serverHTML = computed(() =>
	BROWSER ? undefined : renderInnerHTML(data.value, { elementSuffix: "-vue" }),
);
</script>

<template>
	<!-- A string `is` skips component resolution, so the custom element needs no compiler isCustomElement config. -->
	<component
		is="number-flow-vue"
		class="tabular-nums"
		style="font-variant-numeric: tabular-nums"
		:innerHTML="serverHTML"
		:data.prop="data"
	/>
</template>
