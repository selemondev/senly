<script lang="ts">
	import type { WithoutChild } from "bits-ui";
	import { Tabs } from "bits-ui";

	import { cn } from "./cn.js";
	import { getTabsRegistry } from "./tabs-context.js";

	type Props = WithoutChild<Tabs.ContentProps> & {
		/** Keeps an inactive panel in the DOM, hidden. */
		keepMounted?: boolean;
	};

	let {
		class: className,
		value,
		keepMounted = false,
		ref = $bindable(null),
		children,
		...rest
	}: Props = $props();

	const registry = getTabsRegistry();
	const active = $derived(registry.selected() === value);
</script>

<Tabs.Content bind:ref {value} {...rest}>
	{#snippet child({ props })}
		{#if keepMounted || active}
			<div
				{...props}
				hidden={!active}
				role="tabpanel"
				tabindex={typeof props.tabindex === "number" ? props.tabindex : 0}
				data-slot="tabs-content"
				class={cn("senly-tabs__panel", className)}
			>
				{@render children?.()}
			</div>
		{/if}
	{/snippet}
</Tabs.Content>
