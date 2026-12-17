<script lang="ts">
	import UsageEvents, {
		type UsageEventsProps,
	} from "../../src/components/usage/UsageEvents.svelte";

	let {
		meterFilter = $bindable(null),
		search = $bindable(""),
		...rest
	}: UsageEventsProps = $props();
</script>

<UsageEvents bind:meterFilter bind:search {...rest} />
<output data-testid="meter">{meterFilter ?? "none"}</output>
<output data-testid="search">{search}</output>
