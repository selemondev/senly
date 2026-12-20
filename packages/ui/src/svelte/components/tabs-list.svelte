<script lang="ts">
	import type { WithoutChild } from "bits-ui";
	import { Tabs } from "bits-ui";

	import { trackTabIndicator } from "../../lib/tabs-indicator.js";
	import { cn } from "./cn.js";
	import { getTabsListSettings } from "./tabs-context.js";

	type Props = WithoutChild<Tabs.ListProps> & {
		/** Selects a tab as soon as arrow keys move focus to it. */
		activateOnFocus?: boolean;
		/** Wraps arrow-key focus from the last tab to the first. */
		loopFocus?: boolean;
	};

	let {
		class: className,
		activateOnFocus = false,
		loopFocus = true,
		ref = $bindable(null),
		children,
		...rest
	}: Props = $props();

	const settings = getTabsListSettings();
	$effect.pre(() => {
		settings.activateOnFocus = activateOnFocus;
		settings.loopFocus = loopFocus;
	});
</script>

<Tabs.List bind:ref {...rest}>
	{#snippet child({ props })}
		<div
			{...props}
			aria-orientation={props["aria-orientation"] === "vertical" ? "vertical" : undefined}
			data-slot="tabs-list"
			class={cn("senly-tabs__list", className)}
		>
			<span
				{@attach trackTabIndicator}
				role="presentation"
				data-slot="tabs-indicator"
				data-orientation={props["data-orientation"]}
				class="senly-tabs__indicator"
			></span>
			{@render children?.()}
		</div>
	{/snippet}
</Tabs.List>
