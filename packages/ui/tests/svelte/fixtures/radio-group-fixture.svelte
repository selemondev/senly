<script lang="ts">
	import RadioGroup from "../../../src/svelte/components/radio-group.svelte";
	import RadioGroupItem from "../../../src/svelte/components/radio-group-item.svelte";

	let { value = $bindable("card") }: { value?: string } = $props();
</script>

<RadioGroup bind:value aria-label="Payment">
	<RadioGroupItem value="card" aria-label="Card" />
	<RadioGroupItem value="mpesa" aria-label="M-Pesa" />
	<RadioGroupItem value="bank" aria-label="Bank" disabled />
</RadioGroup>
<output data-testid="value">{value}</output>
