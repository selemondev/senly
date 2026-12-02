<script lang="ts">
	import type { WithoutChildrenOrChild } from "bits-ui";
	import { Accordion } from "bits-ui";
	import type { Snippet } from "svelte";

	import { getAccordionItemIds } from "./accordion-context.js";
	import { cn } from "./cn.js";
	import { trackHeight } from "./panel-height.js";

	type Props = Omit<WithoutChildrenOrChild<Accordion.ContentProps>, "style"> & {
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

	const ids = getAccordionItemIds();
	let height = $state(0);
</script>

<Accordion.Content
	bind:ref
	id={ids.content}
	style={`--accordion-panel-height: ${height}px;${style ? ` ${style}` : ""}`}
	{...rest}
>
	{#snippet child({ props, open })}
		{#if keepMounted || !props.hidden}
			<div
				{...props}
				role="region"
				aria-labelledby={ids.trigger}
				data-open={open ? "" : undefined}
				data-closed={open ? undefined : ""}
				data-slot="accordion-content"
				class="senly-accordion__panel"
			>
				<div
					{@attach trackHeight((next) => (height = next))}
					class={cn("senly-accordion__panel-inner", className)}
				>
					{@render children?.()}
				</div>
			</div>
		{/if}
	{/snippet}
</Accordion.Content>
