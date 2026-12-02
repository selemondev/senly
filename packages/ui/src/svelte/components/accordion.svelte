<script lang="ts">
	import { Accordion } from "bits-ui";
	import type { Snippet } from "svelte";
	import type { HTMLAttributes } from "svelte/elements";

	import { setAccordionRoot } from "./accordion-context.js";
	import { cn } from "./cn.js";

	type Props = Omit<HTMLAttributes<HTMLDivElement>, "children"> & {
		value?: string[];
		onValueChange?: (value: string[]) => void;
		/** Lets more than one item be open at once. */
		multiple?: boolean;
		disabled?: boolean;
		orientation?: "horizontal" | "vertical";
		/** Wraps arrow-key focus from the last trigger to the first. */
		loopFocus?: boolean;
		ref?: HTMLElement | null;
		children?: Snippet;
	};

	let {
		class: className,
		value = $bindable([]),
		onValueChange,
		multiple = false,
		disabled = false,
		orientation = "vertical",
		loopFocus = true,
		ref = $bindable(null),
		children,
		...rest
	}: Props = $props();

	setAccordionRoot({
		get disabled() {
			return disabled;
		},
	});

	// Runs bits-ui in multiple mode so the value stays an array like Base UI's, at the cost of enforcing single mode here.
	function select(next: string[]) {
		const resolved = multiple
			? next
			: next.filter((item) => !value.includes(item)).slice(-1);
		value = resolved;
		onValueChange?.(resolved);
	}
</script>

<Accordion.Root
	type="multiple"
	bind:value={() => value, select}
	bind:ref
	{disabled}
	{orientation}
	loop={loopFocus}
>
	{#snippet child({ props })}
		<div
			{...props}
			{...rest}
			data-slot="accordion"
			class={cn("senly-accordion", className)}
		>
			{@render children?.()}
		</div>
	{/snippet}
</Accordion.Root>
