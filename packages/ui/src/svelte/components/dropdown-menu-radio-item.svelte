<script lang="ts">
	import type { WithoutChildrenOrChild } from "bits-ui";
	import { DropdownMenu } from "bits-ui";
	import type { Snippet } from "svelte";

	import { cn } from "./cn.js";
	import Icon from "./icon.svelte";

	type Props = WithoutChildrenOrChild<DropdownMenu.RadioItemProps> & {
		children?: Snippet;
	};

	let {
		class: className,
		ref = $bindable(null),
		children,
		...rest
	}: Props = $props();
</script>

<DropdownMenu.RadioItem bind:ref {...rest}>
	{#snippet child({ props, checked })}
		{const state = $derived({
			"data-checked": checked ? "" : undefined,
			"data-unchecked": checked ? undefined : "",
		})}
		<div
			{...props}
			{...state}
			aria-disabled={props["data-disabled"] === undefined ? undefined : "true"}
			data-slot="dropdown-menu-radio-item"
			class={cn("senly-menu__item", className)}
		>
			{@render children?.()}
			{#if checked}
				<span {...state} aria-hidden="true" class="senly-menu__indicator">
					<Icon name="check" />
				</span>
			{/if}
		</div>
	{/snippet}
</DropdownMenu.RadioItem>
