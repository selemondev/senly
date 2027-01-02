<script lang="ts">
	import type { WithoutChild } from "bits-ui";
	import { Accordion } from "bits-ui";

	import {
		getAccordionRoot,
		setAccordionItemIds,
	} from "./accordion-context.js";
	import { cn } from "./cn.js";

	type Props = WithoutChild<Accordion.ItemProps>;

	let {
		class: className,
		disabled = false,
		ref = $bindable(null),
		children,
		...rest
	}: Props = $props();

	const uid = $props.id();
	const root = getAccordionRoot();
	setAccordionItemIds({
		trigger: `${uid}-trigger`,
		content: `${uid}-content`,
		get disabled() {
			return root.disabled || disabled;
		},
	});
</script>

<Accordion.Item bind:ref {disabled} {...rest}>
	{#snippet child({ props })}
		{const open = $derived(props["data-state"] === "open")}
		<div
			{...props}
			data-open={open ? "" : undefined}
			data-closed={open ? undefined : ""}
			data-slot="accordion-item"
			class={cn("senly-accordion__item", className)}
		>
			{@render children?.()}
		</div>
	{/snippet}
</Accordion.Item>
