<script lang="ts">
	import Checkbox from "../../../src/svelte/components/checkbox.svelte";
	import RadioGroup from "../../../src/svelte/components/radio-group.svelte";
	import RadioGroupItem from "../../../src/svelte/components/radio-group-item.svelte";
	import Switch from "../../../src/svelte/components/switch.svelte";

	let alerts = $state(false);
	let terms = $state(false);
	let plan = $state("monthly");
</script>

<Switch id="alerts" bind:checked={alerts} />
<label for="alerts">Alerts</label>
<Checkbox id="terms" bind:checked={terms} />
<label for="terms">Terms</label>
<RadioGroup bind:value={plan} aria-label="Plan">
	<RadioGroupItem id="monthly" value="monthly" />
	<label for="monthly">Monthly</label>
	<RadioGroupItem id="yearly" value="yearly" />
	<label for="yearly">Yearly</label>
</RadioGroup>
<output data-testid="state">{alerts},{terms},{plan}</output>
