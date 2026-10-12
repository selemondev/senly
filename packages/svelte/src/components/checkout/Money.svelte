<script lang="ts">
	import type { AnimatedNumberFormat } from "@senly/billing-core";

	import RenderNode, { type RenderableNode } from "../../internal/RenderNode.svelte";
	import AnimatedNumber from "../portal/AnimatedNumber.svelte";

	let {
		value,
		format,
		locales,
	}: {
		value: RenderableNode | null | undefined;
		format?: AnimatedNumberFormat;
		locales?: string;
	} = $props();
</script>

{#if typeof value === "number"}<AnimatedNumber {value} {format} {locales} />{:else}<RenderNode
		node={value}
	/>{/if}
