<script lang="ts">
	import { Tooltip } from "bits-ui";

	import { setTooltipProvider } from "./tooltip-context.js";

	type Props = Omit<Tooltip.ProviderProps, "delayDuration" | "skipDelayDuration"> & {
		delay?: number;
		timeout?: number;
	};

	let { delay = 400, timeout = 400, children, ...rest }: Props = $props();

	setTooltipProvider(true);
</script>

<Tooltip.Provider delayDuration={delay} skipDelayDuration={timeout} {...rest}>
	{@render children?.()}
</Tooltip.Provider>
