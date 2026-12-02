<script lang="ts">
	import type { WithoutChild } from "bits-ui";
	import { NavigationMenu } from "bits-ui";

	import { cn } from "./cn.js";

	let {
		class: className,
		tabindex,
		ref = $bindable(null),
		children,
		...rest
	}: WithoutChild<NavigationMenu.LinkProps> = $props();
</script>

<NavigationMenu.Link bind:ref {...rest}>
	{#snippet child({ props })}
		<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
		<a
			{...props}
			{tabindex}
			data-slot="navigation-menu-link"
			class={cn("senly-nav-menu__link", className)}
		>
			{@render children?.()}
		</a>
	{/snippet}
</NavigationMenu.Link>
