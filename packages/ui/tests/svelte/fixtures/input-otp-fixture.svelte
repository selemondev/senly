<script lang="ts">
	import InputOTP from "../../../src/svelte/components/input-otp.svelte";

	let {
		value = $bindable(""),
		length = 4,
	}: { value?: string; length?: number } = $props();
</script>

<InputOTP bind:value {length} aria-label="Code" />
<output data-testid="value">{value}</output>
