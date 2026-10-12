<script lang="ts">
	import Select from "../../src/ui/select.svelte";
	import SelectContent from "../../src/ui/select-content.svelte";
	import SelectItem from "../../src/ui/select-item.svelte";
	import SelectTrigger from "../../src/ui/select-trigger.svelte";
	import SelectValue from "../../src/ui/select-value.svelte";

	let {
		value = $bindable(""),
		disabled = false,
		size = "default",
	}: { value?: string; disabled?: boolean; size?: "default" | "sm" } = $props();

	const items = [
		{ value: "mpesa", label: "M-Pesa" },
		{ value: "airtel", label: "Airtel Money" },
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
