<script lang="ts">
	import type { WithoutChild } from "bits-ui";
	import { Tabs } from "bits-ui";
	import { onDestroy } from "svelte";

	import { cn } from "./cn.js";
	import { getTabsRegistry } from "./tabs-context.js";

	type Props = WithoutChild<Tabs.TriggerProps>;

	let {
		class: className,
		value,
		disabled = false,
		ref = $bindable(null),
		children,
		...rest
	}: Props = $props();

	const registry = getTabsRegistry();
	onDestroy(
		registry.register({
			get value() {
				return value;
			},
			get disabled() {
				return Boolean(disabled);
			},
		}),
	);
</script>

<Tabs.Trigger bind:ref {value} {disabled} {...rest}>
	{#snippet child({ props })}
		{const active = $derived(registry.selected() === value)}
		{const blocked = $derived(props["data-disabled"] === "")}
		<button
			type="button"
			{...props}
			disabled={undefined}
			role="tab"
			aria-selected={active ? "true" : "false"}
			tabindex={active || registry.selected() === "" ? 0 : -1}
			aria-disabled={blocked ? "true" : "false"}
			aria-controls={active ? String(props["aria-controls"]) : undefined}
			data-active={active ? "" : undefined}
			data-slot="tabs-trigger"
			class={cn("senly-tabs__trigger", className)}
		>
			{@render children?.()}
		</button>
	{/snippet}
</Tabs.Trigger>
