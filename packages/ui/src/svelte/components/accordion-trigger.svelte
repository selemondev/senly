<script lang="ts">
	import type { WithoutChild } from "bits-ui";
	import { Accordion } from "bits-ui";

	import { getAccordionItemIds } from "./accordion-context.js";
	import { cn } from "./cn.js";

	type Props = WithoutChild<Accordion.TriggerProps>;

	let {
		class: className,
		ref = $bindable(null),
		children,
		...rest
	}: Props = $props();

	const ids = getAccordionItemIds();
</script>

<Accordion.Header>
	{#snippet child({ props: headerProps })}
		{const headerOpen = $derived(headerProps["data-state"] === "open")}
		<h3
			{...headerProps}
			role={undefined}
			aria-level={undefined}
			data-open={headerOpen ? "" : undefined}
			data-closed={headerOpen ? undefined : ""}
			data-disabled={ids.disabled ? "" : undefined}
			class="senly-accordion__header"
		>
			<Accordion.Trigger bind:ref id={ids.trigger} {...rest}>
				{#snippet child({ props })}
					{const open = $derived(props["aria-expanded"] === "true")}
					<button
						type="button"
						{...props}
						aria-disabled={undefined}
						aria-controls={open ? ids.content : undefined}
						data-panel-open={open ? "" : undefined}
						data-slot="accordion-trigger"
						class={cn("senly-accordion__trigger", className)}
					>
						{@render children?.()}<span class="senly-accordion__icon"
							><svg viewBox="0 0 16 16" fill="none" aria-hidden="true"
								><path
									d="m4 6 4 4 4-4"
									stroke="currentColor"
									stroke-width="1.5"
									stroke-linecap="round"
									stroke-linejoin="round"
								/></svg
							></span
						>
					</button>
				{/snippet}
			</Accordion.Trigger>
		</h3>
	{/snippet}
</Accordion.Header>
