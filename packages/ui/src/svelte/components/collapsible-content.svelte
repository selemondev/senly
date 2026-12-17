<script lang="ts">
	import type { WithoutChildrenOrChild } from "bits-ui";
	import { Collapsible } from "bits-ui";
	import type { Snippet } from "svelte";

	import { cn } from "./cn.js";
	import { trackHeight } from "./panel-height.js";

	type Props = Omit<WithoutChildrenOrChild<Collapsible.ContentProps>, "style"> & {
		style?: string;
		/** Keeps the closed panel in the DOM, hidden. */
		keepMounted?: boolean;
		children?: Snippet;
	};

	let {
		class: className,
		keepMounted = false,
		style,
		ref = $bindable(null),
		children,
		...rest
	}: Props = $props();

	let height = $state(0);
</script>

<Collapsible.Content
	bind:ref
	style={`--collapsible-panel-height: ${height}px;${style ? ` ${style}` : ""}`}
	{...rest}
>
	{#snippet child({ props, open })}
		{#if keepMounted || !props.hidden}
			<div
				{...props}
				data-open={open ? "" : undefined}
				data-closed={open ? undefined : ""}
				data-slot="collapsible-content"
				class="senly-collapsible__panel"
			>
				<div
					{@attach trackHeight((next) => (height = next))}
					class={cn("senly-collapsible__panel-inner", className)}
				>
					{@render children?.()}
				</div>
			</div>
		{/if}
	{/snippet}
</Collapsible.Content>
