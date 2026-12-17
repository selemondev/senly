<script lang="ts">
	import type { Dialog } from "bits-ui";

	import ModalTrigger from "./modal-trigger.svelte";

	let { ref = $bindable(null), ...rest }: Dialog.TriggerProps = $props();
</script>

<ModalTrigger {...rest} part="alert-dialog-trigger" bind:ref />
