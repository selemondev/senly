<script lang="ts" module>
	import type { ButtonProps } from "./button.svelte";

	export type InputGroupButtonProps = Omit<ButtonProps, "size"> & {
		size?: "xs" | "sm" | "icon-xs" | "icon-sm";
	};
</script>

<script lang="ts">
	import Button from "./button.svelte";

	let {
		variant = "ghost",
		size = "xs",
		ref = $bindable(null),
		...rest
	}: InputGroupButtonProps = $props();
</script>

<Button bind:ref {variant} {size} {...rest} />
