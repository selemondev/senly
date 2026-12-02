<script lang="ts" module>
	import type { AnimatedNumberFormat } from "@senly/billing-core";
	import NumberFlowLite, {
		BROWSER,
		define,
		formatToData,
		renderInnerHTML,
	} from "@senly/billing-core/number-flow";

	export type { AnimatedNumberFormat };

	export type AnimatedNumberProps = {
		value: number;
		locales?: string;
		format?: AnimatedNumberFormat;
		prefix?: string;
		suffix?: string;
		nonce?: string;
		class?: string;
	};

	class NumberFlowElement extends NumberFlowLite {}

	define("number-flow-svelte", NumberFlowElement);

	const formatters: Record<string, Intl.NumberFormat> = {};

	function formatterFor(locales: string | undefined, format: AnimatedNumberFormat | undefined) {
		const key = `${locales ?? ""}:${format ? JSON.stringify(format) : ""}`;
		return (formatters[key] ??= new Intl.NumberFormat(locales, format));
	}
</script>

<script lang="ts">
	import { untrack } from "svelte";

	import { cn } from "@senly/ui/svelte";

	let {
		value,
		locales,
		format,
		prefix,
		suffix,
		nonce,
		class: className,
	}: AnimatedNumberProps = $props();

	const data = $derived(formatToData(value, formatterFor(locales, format), prefix, suffix));

	let element: NumberFlowElement | undefined = $state();
	let applied: typeof data | undefined;
	let measured = false;

	$effect.pre(() => {
		const next = data;
		untrack(() => {
			if (!element || !applied || next === applied) return;
			element.willUpdate();
			measured = true;
		});
	});

	$effect(() => {
		const next = data;
		untrack(() => {
			if (element) element.batched = true;
			applied = next;
			if (!measured) return;
			measured = false;
			element?.didUpdate();
		});
	});
</script>
<number-flow-svelte
	bind:this={element}
	class={cn("tabular-nums", className)}
	{nonce}
	{data}
	>{@html BROWSER ? "" : renderInnerHTML(data, { nonce, elementSuffix: "-svelte" })}</number-flow-svelte
>
