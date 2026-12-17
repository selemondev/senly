<script lang="ts">
	import Checkbox from "../../../src/svelte/components/checkbox.svelte";
	import RadioGroup from "../../../src/svelte/components/radio-group.svelte";
	import RadioGroupItem from "../../../src/svelte/components/radio-group-item.svelte";
	import Switch from "../../../src/svelte/components/switch.svelte";

	let alerts = $state(false);
	let terms = $state(false);
	let plan = $state("monthly");
</script>

<form data-testid="form">
	<label><Switch bind:checked={alerts} name="alerts" />Alerts</label>
	<label><Checkbox bind:checked={terms} name="terms" value="yes" />Terms</label>
	<RadioGroup bind:value={plan} aria-label="Plan">
		<label><RadioGroupItem value="monthly" />Monthly</label>
		<label><RadioGroupItem value="yearly" />Yearly</label>
	</RadioGroup>
</form>
<output data-testid="state">{alerts},{terms},{plan}</output>
