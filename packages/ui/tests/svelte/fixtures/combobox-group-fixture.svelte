<script lang="ts">
	import Combobox from "../../../src/svelte/components/combobox.svelte";
	import ComboboxContent from "../../../src/svelte/components/combobox-content.svelte";
	import ComboboxGroup from "../../../src/svelte/components/combobox-group.svelte";
	import ComboboxGroupLabel from "../../../src/svelte/components/combobox-group-label.svelte";
	import ComboboxInput from "../../../src/svelte/components/combobox-input.svelte";
	import ComboboxItem from "../../../src/svelte/components/combobox-item.svelte";
	import ComboboxList from "../../../src/svelte/components/combobox-list.svelte";
	import ComboboxSeparator from "../../../src/svelte/components/combobox-separator.svelte";

	let {
		value = $bindable<string[]>([]),
	}: { value?: string[] } = $props();
</script>

<Combobox bind:value multiple open>
	<ComboboxInput aria-label="Fruit" />
	<ComboboxContent>
		<ComboboxList>
			<ComboboxGroup>
				<ComboboxGroupLabel>Fruit</ComboboxGroupLabel>
				<ComboboxItem value="Apple">Apple</ComboboxItem>
				<ComboboxItem value="Pear">Pear</ComboboxItem>
			</ComboboxGroup>
			<ComboboxSeparator />
		</ComboboxList>
	</ComboboxContent>
</Combobox>
<output data-testid="value">{value.join(",")}</output>
