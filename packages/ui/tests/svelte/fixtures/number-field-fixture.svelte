<script lang="ts">
	import NumberField from "../../../src/svelte/components/number-field.svelte";

	let {
		value = $bindable(5),
		min = 0,
		max = 10,
		disabled = false,
		format,
		onValueCommitted,
	}: {
		value?: number | null;
		min?: number;
		max?: number;
		disabled?: boolean;
		format?: Intl.NumberFormatOptions;
		onValueCommitted?: (value: number | null) => void;
	} = $props();
</script>

<NumberField
	bind:value
	{min}
	{max}
	{disabled}
	{format}
	{onValueCommitted}
	aria-label="Seats"
	placeholder="Seats"
/>
<output data-testid="value">{value}</output>
