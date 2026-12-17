<script lang="ts">
	import type { WithoutChild } from "bits-ui";
	import { NavigationMenu } from "bits-ui";

	import { cn } from "./cn.js";
	import { getNavigationMenuOpen } from "./navigation-menu-context.js";

	let {
		class: className,
		ref = $bindable(null),
		children,
		...rest
	}: WithoutChild<NavigationMenu.ListProps> = $props();

	const open = getNavigationMenuOpen();
</script>

<NavigationMenu.List bind:ref {...rest}>
	{#snippet child({ props })}
		<ul
			{...props}
			data-orientation={undefined}
			data-open={open() ? "" : undefined}
			data-slot="navigation-menu-list"
			class={cn("senly-nav-menu__list", className)}
		>
			{@render children?.()}
		</ul>
	{/snippet}
</NavigationMenu.List>
