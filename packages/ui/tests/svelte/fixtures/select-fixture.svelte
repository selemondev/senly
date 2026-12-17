<script lang="ts">
	import Select from "../../../src/svelte/components/select.svelte";
	import SelectContent from "../../../src/svelte/components/select-content.svelte";
	import SelectItem from "../../../src/svelte/components/select-item.svelte";
	import SelectTrigger from "../../../src/svelte/components/select-trigger.svelte";
	import SelectValue from "../../../src/svelte/components/select-value.svelte";

	let {
		value = $bindable(""),
		disabled = false,
		size = "default",
	}: { value?: string; disabled?: boolean; size?: "default" | "sm" } = $props();

	const items = [
		{ value: "mpesa", label: "M-Pesa" },
		{ value: "t-kash", label: "T-Kash" },
	];
</script>

<Select bind:value {items} {disabled}>
	<SelectTrigger aria-label="Network" {size} class="consumer-class">
		<SelectValue placeholder="Choose a network" />
	</SelectTrigger>
	<SelectContent>
		{#each items as item (item.value)}
			<SelectItem value={item.value} label={item.label}>{item.label}</SelectItem>
		{/each}
	</SelectContent>
</Select>
<output data-testid="selected">{value}</output>
