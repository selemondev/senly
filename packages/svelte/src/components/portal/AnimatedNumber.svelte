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
	import { cn } from "../../ui/cn.js";

	let { value, locales, format, prefix, suffix, class: className }: AnimatedNumberProps = $props();

	const data = $derived(formatToData(value, formatterFor(locales, format), prefix, suffix));
</script>
<number-flow-svelte
	class={cn("tabular-nums", className)}
	style="font-variant-numeric: tabular-nums"
	{data}
	>{@html BROWSER ? "" : renderInnerHTML(data, { elementSuffix: "-svelte" })}</number-flow-svelte
>
