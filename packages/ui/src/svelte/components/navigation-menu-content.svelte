<script lang="ts">
	import type { WithoutChild } from "bits-ui";
	import { NavigationMenu } from "bits-ui";

	import { cn } from "./cn.js";
	import { openState } from "./popup-state.js";

	let {
		class: className,
		ref = $bindable(null),
		children,
		...rest
	}: WithoutChild<NavigationMenu.ContentProps> = $props();
</script>

<NavigationMenu.Content bind:ref {...rest}>
	{#snippet child({ props })}
		<div
			{...props}
			{...openState(props["data-state"] === "open")}
			data-orientation={undefined}
			data-slot="navigation-menu-content"
			class={cn("senly-nav-menu__content", className)}
		>
			{@render children?.()}
		</div>
	{/snippet}
</NavigationMenu.Content>
