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
import { computed, onBeforeUpdate, onMounted, onUpdated, ref } from "vue";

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

// Like React's wrapper: measure before Vue patches and animate once the whole tree has updated,
// so layout shifts from sibling updates (a suffix that changes width) animate too.
const element = ref<NumberFlowElement>();
let applied = data.value;
let measured = false;
onMounted(() => {
	if (element.value) element.value.batched = true;
});
onBeforeUpdate(() => {
	if (!element.value || data.value === applied) return;
	element.value.willUpdate();
	measured = true;
});
onUpdated(() => {
	applied = data.value;
	if (!measured) return;
	measured = false;
	element.value?.didUpdate();
});
</script>

<template>
	<!-- A string `is` skips component resolution, so the custom element needs no compiler isCustomElement config. -->
	<component
		is="number-flow-vue"
		ref="element"
		class="tabular-nums"
		:innerHTML="serverHTML"
		:data.prop="data"
	/>
</template>
