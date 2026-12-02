<script lang="ts">
	import ToggleGroup from "../../../src/svelte/components/toggle-group.svelte";
	import ToggleGroupItem from "../../../src/svelte/components/toggle-group-item.svelte";

	let {
		value = $bindable([]),
		multiple = false,
	}: { value?: string[]; multiple?: boolean } = $props();
</script>

<ToggleGroup aria-label="Range" bind:value {multiple}>
	<ToggleGroupItem value="7d">7 days</ToggleGroupItem>
	<ToggleGroupItem value="30d">30 days</ToggleGroupItem>
	<ToggleGroupItem value="90d" disabled>90 days</ToggleGroupItem>
</ToggleGroup>
<output data-testid="selected">{value.join(",")}</output>
