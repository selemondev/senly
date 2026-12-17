<script lang="ts">
	import type { Dialog } from "bits-ui";

	import ModalClose from "./modal-close.svelte";

	let { ref = $bindable(null), ...rest }: Dialog.CloseProps = $props();
</script>

<ModalClose {...rest} part="dialog-close" bind:ref />
