<script lang="ts" module>
	export type MenuItemVariant = "default" | "destructive";
</script>

<script lang="ts">
	import type { WithoutChild } from "bits-ui";
	import { DropdownMenu } from "bits-ui";

	import { cn } from "./cn.js";

	type Props = WithoutChild<DropdownMenu.ItemProps> & {
		part: string;
		variant?: MenuItemVariant;
	};

	let {
		part,
		variant = "default",
		class: className,
		ref = $bindable(null),
		children,
		...rest
	}: Props = $props();
</script>

<DropdownMenu.Item bind:ref {...rest}>
	{#snippet child({ props })}
		<div
			{...props}
			aria-disabled={props["data-disabled"] === undefined ? undefined : "true"}
			data-slot={part}
			data-variant={variant}
			class={cn(
				"senly-menu__item",
				variant === "destructive" && "senly-menu__item--destructive",
				className,
			)}
		>
			{@render children?.()}
		</div>
	{/snippet}
</DropdownMenu.Item>
