<script lang="ts">
	import { ToggleGroup } from "bits-ui";
	import type { Snippet } from "svelte";
	import type { HTMLAttributes } from "svelte/elements";

	import { cn } from "./cn.js";

	type Props = Omit<HTMLAttributes<HTMLDivElement>, "children" | "id"> & {
		id?: string;
		value?: string[];
		onValueChange?: (value: string[]) => void;
		multiple?: boolean;
		disabled?: boolean;
		loop?: boolean;
		orientation?: "horizontal" | "vertical";
		ref?: HTMLElement | null;
		children?: Snippet;
	};

	let {
		class: className,
		value = $bindable([]),
		onValueChange,
		multiple = false,
		disabled = false,
		loop = true,
		orientation = "horizontal",
		ref = $bindable(null),
		children,
		...rest
	}: Props = $props();

	// Runs bits-ui in multiple mode to keep Base UI's aria-pressed toggle buttons, at the cost of enforcing single mode here.
	function select(next: string[]) {
		const resolved = multiple
			? next
			: next.filter((item) => !value.includes(item)).slice(-1);
		value = resolved;
		onValueChange?.(resolved);
	}
</script>

<ToggleGroup.Root
	type="multiple"
	bind:value={() => value, select}
	bind:ref
	{disabled}
	{loop}
	{orientation}
	data-slot="toggle-group"
	class={cn("senly-toggle-group", className)}
	{...rest}
>
	{@render children?.()}
</ToggleGroup.Root>
