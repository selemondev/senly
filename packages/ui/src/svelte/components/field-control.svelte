<script lang="ts">
	import type { InputProps } from "./input.svelte";
	import { cn } from "./cn.js";
	import { fieldStateAttributes, getField } from "./field-state.svelte.js";

	let {
		class: className,
		value = $bindable(),
		ref = $bindable(null),
		oninvalid,
		oninput,
		...rest
	}: InputProps = $props();

	const field = getField();

	function onInvalid(event: Event & { currentTarget: HTMLInputElement }) {
		field?.validate(event.currentTarget);
		oninvalid?.(event);
	}

	function onInput(event: Event & { currentTarget: HTMLInputElement }) {
		if (field?.nativeValid === false) field.validate(event.currentTarget);
		oninput?.(event);
	}
</script>

<input
	bind:this={ref}
	bind:value
	{...fieldStateAttributes(field)}
	id={field?.controlId}
	name={field?.name}
	disabled={field?.disabled || undefined}
	data-slot="field-control"
	aria-required={field?.required || undefined}
	aria-labelledby={field?.labelled ? field.labelId : undefined}
	aria-describedby={field?.describedById}
	aria-invalid={field?.invalid && !field.disabled ? "true" : undefined}
	oninvalid={onInvalid}
	oninput={onInput}
	class={cn("senly-input", className)}
	{...rest}
/>
