<script lang="ts" module>
	import type { Snippet } from "svelte";

	import type { SelectItemData } from "./types.js";

	export type ComboboxProps = {
		/** A string in single mode, an array of strings when `multiple` is set. */
		value?: string | string[];
		onValueChange?: (value: string | string[]) => void;
		open?: boolean;
		onOpenChange?: (open: boolean) => void;
		onInputValueChange?: (inputValue: string) => void;
		/** The items ComboboxList renders and filters by the typed text. */
		items?: SelectItemData[];
		multiple?: boolean;
		disabled?: boolean;
		required?: boolean;
		name?: string;
		loop?: boolean;
		children?: Snippet;
	};
</script>

<script lang="ts">
	import { Combobox as ComboboxPrimitive } from "bits-ui";

	import { ComboboxState, setCombobox } from "./combobox-state.svelte.js";

	const uid = $props.id();

	let {
		value = $bindable(),
		onValueChange,
		open = $bindable(false),
		onOpenChange,
		onInputValueChange,
		items = [],
		multiple = false,
		disabled = false,
		required = false,
		name,
		loop = true,
		children,
	}: ComboboxProps = $props();

	const combobox = setCombobox(
		new ComboboxState(
			`${uid}-list`,
			() => items,
			() => open,
			(next) => {
				open = next;
				onOpenChange?.(next);
			},
			(text) => onInputValueChange?.(text),
		),
	);
	const single = $derived(Array.isArray(value) ? "" : (value ?? ""));
	const many = $derived(Array.isArray(value) ? value : []);
	const selectedLabel = $derived(
		items.find((item) => item.value === single)?.label ?? single,
	);

	$effect(() => {
		if (!open) combobox.query = "";
	});

	function change(next: string | string[]) {
		value = next;
		onValueChange?.(next);
	}
</script>

{#if multiple}
	<ComboboxPrimitive.Root
		type="multiple"
		bind:value={() => many, change}
		bind:open
		{onOpenChange}
		{items}
		{disabled}
		{required}
		{name}
		{loop}
	>
		{@render children?.()}
	</ComboboxPrimitive.Root>
{:else}
	<ComboboxPrimitive.Root
		type="single"
		bind:value={() => single, change}
		bind:open
		{onOpenChange}
		{items}
		inputValue={selectedLabel}
		{disabled}
		{required}
		{name}
		{loop}
	>
		{@render children?.()}
	</ComboboxPrimitive.Root>
{/if}
