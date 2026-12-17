<script lang="ts">
	import type { HTMLAttributes } from "svelte/elements";

	import { cn } from "./cn.js";
	import { fieldStateAttributes, getField } from "./field-state.svelte.js";
	import Icon from "./icon.svelte";

	type Props = HTMLAttributes<HTMLDivElement> & {
		/** `true` always shows the error; leave unset to show it when the control fails native validation. */
		match?: boolean;
		ref?: HTMLDivElement | null;
	};

	const uid = $props.id();

	let {
		class: className,
		match,
		id: idProp,
		ref = $bindable(null),
		children,
		...rest
	}: Props = $props();

	const field = getField();
	const id = $derived(idProp ?? `${uid}-error`);
	const shown = $derived(match === true || (field?.nativeInvalid ?? false));

	$effect(() => {
		if (shown) return field?.describe(id);
	});
</script>

{#if shown}
	<div
		bind:this={ref}
		{...fieldStateAttributes(field)}
		{id}
		data-slot="field-error"
		class={cn("senly-field__error", className)}
		{...rest}
	>
		{#if children}<Icon name="error" class="senly-field__error-icon" /><span
				>{@render children()}</span
			>{:else}{field?.validationMessage}{/if}
	</div>
{/if}
