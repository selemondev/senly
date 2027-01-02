<script lang="ts">
	import type { WithoutChildrenOrChild } from "bits-ui";
	import { DropdownMenu } from "bits-ui";
	import type { Snippet } from "svelte";

	import { cn } from "./cn.js";
	import Icon from "./icon.svelte";

	type Props = WithoutChildrenOrChild<DropdownMenu.CheckboxItemProps> & {
		children?: Snippet;
	};

	let {
		checked = $bindable(false),
		class: className,
		ref = $bindable(null),
		children,
		...rest
	}: Props = $props();
</script>

<DropdownMenu.CheckboxItem bind:checked bind:ref {...rest}>
	{#snippet child({ props, checked: on })}
		{const state = $derived({
			"data-checked": on ? "" : undefined,
			"data-unchecked": on ? undefined : "",
		})}
		<div
			{...props}
			{...state}
			aria-disabled={props["data-disabled"] === undefined ? undefined : "true"}
			data-slot="dropdown-menu-checkbox-item"
			class={cn("senly-menu__item", className)}
		>
			<span {...state} aria-hidden="true" class="senly-menu__checkbox">
				<Icon name="check" />
			</span>
			{@render children?.()}
		</div>
	{/snippet}
</DropdownMenu.CheckboxItem>
