<script lang="ts">
	import type { WithoutChild } from "bits-ui";
	import { ContextMenu, DropdownMenu, Menubar } from "bits-ui";

	import { cn } from "./cn.js";
	import { floatingStyle, openState } from "./popup-state.js";

	type Props = WithoutChild<DropdownMenu.ContentProps> & {
		kind: "dropdown" | "context" | "menubar";
		part: string;
	};

	let {
		kind,
		part,
		class: className,
		ref = $bindable(null),
		children,
		...rest
	}: Props = $props();
</script>

{#snippet popup({
	props,
	wrapperProps,
	open,
}: {
	props: Record<string, unknown>;
	wrapperProps: Record<string, unknown>;
	open: boolean;
})}
	<div
		{...wrapperProps}
		{...openState(open)}
		role="presentation"
		data-side={props["data-side"]}
		data-align={props["data-align"]}
		class="senly-menu__positioner"
	>
		<div
			{...props}
			style={floatingStyle(props.style)}
			{...openState(open)}
			aria-orientation={undefined}
			data-slot={part}
			class={cn("senly-menu", className)}
		>
			{@render children?.()}
		</div>
	</div>
{/snippet}

<DropdownMenu.Portal>
	{#if kind === "context"}
		<ContextMenu.Content
			bind:ref
			{...rest}
			child={popup}
		/>
	{:else if kind === "menubar"}
		<Menubar.Content
			bind:ref
			{...rest}
			child={popup}
		/>
	{:else}
		<DropdownMenu.Content
			bind:ref
			{...rest}
			child={popup}
		/>
	{/if}
</DropdownMenu.Portal>
