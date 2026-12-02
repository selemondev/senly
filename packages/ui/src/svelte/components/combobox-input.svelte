<script lang="ts">
	import type { WithoutChild } from "bits-ui";
	import { Combobox } from "bits-ui";

	import { cn } from "./cn.js";
	import { getCombobox } from "./combobox-state.svelte.js";
	import { getField } from "./field-state.svelte.js";

	type Props = WithoutChild<Combobox.InputProps>;

	let {
		class: className,
		ref = $bindable(null),
		oninput,
		onclick,
		...rest
	}: Props = $props();

	const combobox = getCombobox();
	const field = getField();

	function onInput(event: Event & { currentTarget: HTMLInputElement }) {
		combobox.input(event.currentTarget.value);
		oninput?.(event);
	}

	function onClick(event: MouseEvent & { currentTarget: HTMLInputElement }) {
		onclick?.(event);
		if (!event.defaultPrevented && !event.currentTarget.disabled) {
			combobox.open = true;
		}
	}
</script>

<Combobox.Input bind:ref oninput={onInput} onclick={onClick} {...rest}>
	{#snippet child({ props })}
		<input
			{...props}
			autocomplete="off"
			spellcheck="false"
			autocorrect="off"
			autocapitalize="none"
			aria-haspopup="listbox"
			aria-controls={combobox.open ? combobox.listId : undefined}
			aria-required={field?.required || undefined}
			data-popup-open={combobox.open ? "" : undefined}
			data-pressed={combobox.open ? "" : undefined}
			data-slot="combobox-input"
			class={cn("senly-input", className)}
		/>
	{/snippet}
</Combobox.Input>
