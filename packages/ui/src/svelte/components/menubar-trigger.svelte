<script lang="ts">
	import { Menubar } from "bits-ui";

	import { cn } from "./cn.js";
	import { popupOpen } from "./popup-state.js";

	let {
		class: className,
		ref = $bindable(null),
		child: render,
		children,
		...rest
	}: Menubar.TriggerProps = $props();
</script>

<Menubar.Trigger bind:ref {...rest}>
	{#snippet child({ props })}
		{const open = $derived(popupOpen(props["data-state"]))}
		{const merged = $derived({
			...props,
			"aria-disabled": props.disabled ? ("true" as const) : ("false" as const),
			"data-highlighted": undefined,
			"data-slot": "menubar-trigger",
			"data-popup-open": open,
			"data-pressed": open,
			class: cn("senly-menubar__trigger", className),
		})}
		{#if render}
			{@render render({ props: merged })}
		{:else}
			<button {...merged}>{@render children?.()}</button>
		{/if}
	{/snippet}
</Menubar.Trigger>
