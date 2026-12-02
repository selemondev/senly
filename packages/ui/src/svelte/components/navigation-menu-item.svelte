<script lang="ts">
	import type { WithoutChild } from "bits-ui";
	import { NavigationMenu } from "bits-ui";

	import { cn } from "./cn.js";

	let {
		class: className,
		ref = $bindable(null),
		children,
		...rest
	}: WithoutChild<NavigationMenu.ItemProps> = $props();
</script>

<NavigationMenu.Item bind:ref {...rest}>
	{#snippet child({ props })}
		<li
			{...props}
			data-slot="navigation-menu-item"
			class={cn("senly-nav-menu__item", className)}
		>
			{@render children?.()}
		</li>
	{/snippet}
</NavigationMenu.Item>
