<script lang="ts">
	import Combobox from "../../../src/svelte/components/combobox.svelte";
	import ComboboxContent from "../../../src/svelte/components/combobox-content.svelte";
	import ComboboxEmpty from "../../../src/svelte/components/combobox-empty.svelte";
	import ComboboxInput from "../../../src/svelte/components/combobox-input.svelte";
	import ComboboxItem from "../../../src/svelte/components/combobox-item.svelte";
	import ComboboxList from "../../../src/svelte/components/combobox-list.svelte";

	let {
		value = $bindable(""),
		open = $bindable(false),
	}: { value?: string | string[]; open?: boolean } = $props();
</script>

<Combobox
	bind:value
	bind:open
	items={[
		{ value: "Apple", label: "Apple" },
		{ value: "Banana", label: "Banana" },
		{ value: "Cherry", label: "Cherry" },
	]}
>
	<ComboboxInput placeholder="Search" aria-label="Fruit" />
	<ComboboxContent>
		<ComboboxEmpty>No fruit found.</ComboboxEmpty>
		<ComboboxList>
			{#snippet item(data)}
				<ComboboxItem value={data.value} label={data.label}>{data.label}</ComboboxItem>
			{/snippet}
		</ComboboxList>
	</ComboboxContent>
</Combobox>
<output data-testid="value">{value}</output>
