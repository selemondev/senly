<script lang="ts" module>
	import type { TooltipTriggerPropsWithoutHTML } from "bits-ui";
	import type { HTMLButtonAttributes } from "svelte/elements";

	export type SidebarMenuButtonProps = HTMLButtonAttributes & {
		isActive?: boolean;
		/** Label shown in a tooltip, and used as the accessible name, while the sidebar is collapsed to icons. */
		tooltip?: string;
		/** Renders your own element (for example a link) with the button's attributes. */
		child?: TooltipTriggerPropsWithoutHTML["child"];
		ref?: HTMLElement | null;
	};
</script>

<script lang="ts">
	import { cn } from "./cn.js";
	import { mergeProps } from "./merge-props.js";
	import { hasSidebar, useSidebar } from "./sidebar-context.js";
	import Tooltip from "./tooltip.svelte";
	import TooltipContent from "./tooltip-content.svelte";
	import TooltipTrigger from "./tooltip-trigger.svelte";

	let {
		class: className,
		isActive = false,
		tooltip,
		child: render,
		ref = $bindable(null),
		children,
		...rest
	}: SidebarMenuButtonProps = $props();

	const sidebar = hasSidebar() ? useSidebar() : undefined;
	const iconOnly = $derived(sidebar?.open === false && tooltip !== undefined);
	const attributes = $derived({
		type: render ? undefined : ("button" as const),
		class: cn("senly-sidebar__menu-button", className),
		"data-slot": "sidebar-menu-button",
		"data-active": isActive ? "true" : undefined,
		"aria-label": iconOnly ? tooltip : undefined,
		...rest,
	});
</script>

{#if iconOnly}
	<Tooltip>
		<TooltipTrigger bind:ref>
			{#snippet child({ props })}
				{const merged = $derived({ ...mergeProps(props, attributes), tabindex: rest.tabindex })}
				{#if render}
					{@render render({ props: merged })}
				{:else}
					<button {...merged}>{@render children?.()}</button>
				{/if}
			{/snippet}
		</TooltipTrigger>
		<TooltipContent side="right">{tooltip}</TooltipContent>
	</Tooltip>
{:else if render}
	{@render render({ props: attributes })}
{:else}
	<button bind:this={ref} {...attributes}>{@render children?.()}</button>
{/if}
