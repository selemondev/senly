<script lang="ts">
	import type { AlertVariant } from "../../../src/svelte/components/alert-variants.js";
	import Alert from "../../../src/svelte/components/alert.svelte";
	import AlertDescription from "../../../src/svelte/components/alert-description.svelte";
	import AlertTitle from "../../../src/svelte/components/alert-title.svelte";

	let { variant }: { variant?: AlertVariant } = $props();
</script>

<Alert {variant} class="consumer-class">
	<AlertTitle>Heads up</AlertTitle>
	<AlertDescription>Your trial ends soon.</AlertDescription>
</Alert>
