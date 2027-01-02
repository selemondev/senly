<script lang="ts">
	import type { WithoutChild } from "bits-ui";
	import { NavigationMenu } from "bits-ui";

	import { cn } from "./cn.js";
	import { popupOpen } from "./popup-state.js";

	let {
		class: className,
		ref = $bindable(null),
		children,
		...rest
	}: WithoutChild<NavigationMenu.TriggerProps> = $props();
</script>

<NavigationMenu.Trigger bind:ref {...rest}>
	{#snippet child({ props })}
		{const open = $derived(popupOpen(props["data-state"]))}
		<button
			type="button"
			tabindex={0}
			{...props}
			aria-disabled={props.disabled ? "true" : "false"}
			data-popup-open={open}
			data-pressed={open}
			data-slot="navigation-menu-trigger"
			class={cn("senly-nav-menu__trigger", className)}
		>
			{@render children?.()}<svg
				viewBox="0 0 16 16"
				fill="none"
				aria-hidden="true"
				class="senly-nav-menu__icon"
			>
				<path
					d="m4 6 4 4 4-4"
					stroke="currentColor"
					stroke-width="1.5"
					stroke-linecap="round"
					stroke-linejoin="round"
				/>
			</svg>
		</button>
	{/snippet}
</NavigationMenu.Trigger>
