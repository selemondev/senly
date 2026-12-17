<script lang="ts">
	import Slider from "../../../src/svelte/components/slider.svelte";

	let {
		value = $bindable(30),
		disabled = false,
	}: { value?: number | number[]; disabled?: boolean } = $props();
</script>

<Slider bind:value {disabled} aria-label="Volume" />
<output data-testid="value">{Array.isArray(value) ? value.join(",") : value}</output>
