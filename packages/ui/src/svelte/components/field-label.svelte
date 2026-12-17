<script lang="ts" module>
	import type { HTMLLabelAttributes } from "svelte/elements";

	export type FieldLabelProps = HTMLLabelAttributes & {
		required?: boolean;
		ref?: HTMLLabelElement | null;
	};
</script>

<script lang="ts">
	import { cn } from "./cn.js";
	import { fieldStateAttributes, getField } from "./field-state.svelte.js";

	let {
		class: className,
		required,
		ref = $bindable(null),
		children,
		...rest
	}: FieldLabelProps = $props();

	const field = getField();

	$effect(() => field?.label());
</script>

<label
	bind:this={ref}
	{...fieldStateAttributes(field)}
	id={field?.labelId}
	for={field?.controlId}
	data-slot="field-label"
	class={cn("senly-field__label", className)}
	{...rest}
	>{@render children?.()}{#if required ?? field?.required}<span
			class="senly-field__required"
			aria-hidden="true">*</span
		>{/if}</label
>
